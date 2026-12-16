import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import type { Entry } from "@/api/types";
import { AuthProvider } from "@/auth/AuthContext";
import { TextEditor } from "@/components/editor/TextEditor";
import { useTextDocument } from "@/hooks/use-text-document";
import { listing, ME, mockFetch, setViewport } from "./helpers";

// Spec 006 Story 2: FR-015–FR-017, SC-004; research R6; contract §4 "conflict";
// data-model.md "Editor state".

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  setViewport("wide");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function entry(name: string): Entry {
  return { name, path: `/Notes/${name}`, kind: "file", size: 10, modified: "2026-01-01T00:00:00Z", etag: `e-${name}` };
}

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: unknown) => new TextDecoder().decode(b as Uint8Array);
const jsonBytes = (status: number, body: unknown, etag?: string) => ({
  status,
  bytes: enc(JSON.stringify(body)),
  headers: { "Content-Type": "application/json", ...(etag ? { ETag: `"${etag}"` } : {}) },
});
const preconditionFailed = () => jsonBytes(412, { code: "precondition_failed", message: "The file has changed." });

/**
 * An in-memory folder `/Notes` whose files have versions, enforcing `If-Match` and
 * `conflict=keep_both` like the server does (contract §1).
 */
class FakeFolder {
  exists = true;
  files = new Map<string, { text: string; version: number; author: "local" | "remote" }>();
  /** Versions the editor was shown: loaded by it, written by it, or listed to it after a conflict. */
  seen = new Set<number>();
  /** Every time a write replaced a version the editor was never shown (must stay empty, SC-004). */
  overwrittenUnseen: { replaced: string; withText: string }[] = [];
  private nextVersion = 1;

  write(name: string, text: string, author: "local" | "remote") {
    this.files.set(name, { text, version: this.nextVersion++, author });
  }
  etag(name: string) {
    return `v${this.files.get(name)!.version}`;
  }
  handler = (url: string, init: RequestInit) => {
    if (url.endsWith("/me")) return { status: 200, body: ME };
    if (url.endsWith("/tree/Notes")) {
      if (!this.exists) return { status: 404, body: { code: "not_found", message: "Not found." } };
      const items = [...this.files.keys()].map((name) => ({ name }));
      const body = listing("/Notes", items);
      body.entries = body.entries.map((e) => ({ ...e, etag: this.etag(e.name) }));
      for (const f of this.files.values()) this.seen.add(f.version);
      return { status: 200, body };
    }
    const m = url.match(/\/content\/Notes\/([^?]+)(\?.*)?$/);
    if (!m) return undefined;
    const name = decodeURIComponent(m[1]);
    const query = m[2] ?? "";
    const headers = new Headers(init.headers);
    if (init.method !== "PUT") {
      const f = this.files.get(name);
      if (!f) return { status: 404, body: { code: "not_found", message: "Not found." } };
      this.seen.add(f.version);
      return { status: 200, bytes: enc(f.text), headers: { ETag: `"${this.etag(name)}"` } };
    }
    const text = dec(init.body);
    if (query.includes("conflict=keep_both")) {
      let target = name;
      for (let n = 1; this.files.has(target); n++) target = name.replace(/(\.[^.]*)?$/, (ext) => ` (${n})${ext}`);
      this.exists = true;
      this.write(target, text, "local");
      this.seen.add(this.files.get(target)!.version);
      return jsonBytes(201, { ...entry(target), etag: this.etag(target) }, this.etag(target));
    }
    const ifMatch = headers.get("If-Match")?.replace(/"/g, "");
    const current = this.files.get(name);
    if (!current || ifMatch !== this.etag(name)) return preconditionFailed();
    if (!this.seen.has(current.version)) this.overwrittenUnseen.push({ replaced: current.text, withText: text });
    this.write(name, text, "local");
    this.seen.add(this.files.get(name)!.version);
    return jsonBytes(200, { ...entry(name), etag: this.etag(name) }, this.etag(name));
  };
}

function renderEditor(folder: FakeFolder, name = "todo.md") {
  const fetch = mockFetch(folder.handler);
  const onSwitchFile = vi.fn();
  const onSaved = vi.fn();
  render(
    <MemoryRouter>
      <AuthProvider>
        <TextEditor name={name} entry={entry(name)} dir="/Notes" onClose={vi.fn()} onDownload={vi.fn()} onSaved={onSaved} onSwitchFile={onSwitchFile} />
      </AuthProvider>
    </MemoryRouter>,
  );
  return { fetch, onSwitchFile, onSaved };
}

async function field() {
  return (await within(await screen.findByRole("dialog")).findByRole("textbox")) as HTMLTextAreaElement;
}

async function editAndSave(text: string) {
  const el = await field();
  await userEvent.clear(el);
  await userEvent.type(el, text);
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
}

describe("Conflicts (Story 2)", () => {
  it("refuses a save over a newer version and keeps both texts (FR-015)", async () => {
    const folder = new FakeFolder();
    folder.write("todo.md", "milk", "local");
    renderEditor(folder);
    await field();
    folder.write("todo.md", "milk, from the phone", "remote");
    await editAndSave("milk, from the laptop");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("todo.md was changed somewhere else after you opened it. Your text has not been saved.");
    expect(within(alert).getByRole("button", { name: "Save as copy" })).toBeInTheDocument();
    expect(within(alert).getByRole("button", { name: "Replace" })).toBeInTheDocument();
    expect(within(alert).getByRole("button", { name: "Discard and reload" })).toBeInTheDocument();
    expect(folder.files.get("todo.md")!.text).toBe("milk, from the phone");
    const el = await field();
    expect(el.value).toBe("milk, from the laptop");
    expect(el).not.toHaveAttribute("readonly");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  });

  it("Replace overwrites with If-Match of the version it was told about, and conflicts again if that changed too", async () => {
    const folder = new FakeFolder();
    folder.write("todo.md", "v1", "local");
    const { fetch } = renderEditor(folder);
    await field();
    folder.write("todo.md", "phone A", "remote");
    await editAndSave("laptop");
    await screen.findByRole("button", { name: "Replace" });
    // Before choosing, the file changes yet again.
    folder.write("todo.md", "phone B", "remote");
    await userEvent.click(screen.getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("was changed somewhere else"));
    expect(folder.files.get("todo.md")!.text).toBe("phone B");
    const replaces = fetch.mock.calls.filter(([u, i]) => i?.method === "PUT" && !String(u).includes("conflict="));
    expect(replaces.every(([, i]) => new Headers(i!.headers).has("If-Match"))).toBe(true);

    await userEvent.click(await screen.findByRole("button", { name: "Replace" }));
    await waitFor(() => expect(folder.files.get("todo.md")!.text).toBe("laptop"));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.getByText("Saved")).toBeInTheDocument();
    expect(fetch.mock.calls.some(([u]) => String(u).includes("conflict=replace"))).toBe(false);
  });

  it("Discard and reload shows the newer text with no unsaved changes", async () => {
    const folder = new FakeFolder();
    folder.write("todo.md", "v1", "local");
    renderEditor(folder);
    await field();
    folder.write("todo.md", "newer", "remote");
    await editAndSave("mine");
    await userEvent.click(await screen.findByRole("button", { name: "Discard and reload" }));
    await waitFor(async () => expect((await field()).value).toBe("newer"));
    expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("Save as copy writes a numbered copy next to the original and switches to it (FR-016)", async () => {
    const folder = new FakeFolder();
    folder.write("todo.md", "v1", "local");
    const { fetch, onSwitchFile } = renderEditor(folder);
    await field();
    folder.write("todo.md", "phone", "remote");
    await editAndSave("laptop");
    await userEvent.click(await screen.findByRole("button", { name: "Save as copy" }));
    await waitFor(() => expect(onSwitchFile).toHaveBeenCalledWith("todo (1).md"));
    expect(folder.files.get("todo.md")!.text).toBe("phone");
    expect(folder.files.get("todo (1).md")!.text).toBe("laptop");
    const copyCall = fetch.mock.calls.find(([u]) => String(u).includes("conflict=keep_both"))!;
    expect(String(copyCall[0])).toBe("/api/v1/content/Notes/todo.md?conflict=keep_both");
    expect(new Headers(copyCall[1]!.headers).has("If-Match")).toBe(false);
    expect(screen.getByTestId("editor-live")).toHaveTextContent("Saved as todo (1).md");
    expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();

    // From now on, saves go to the copy with the copy's ETag.
    const el = await field();
    await userEvent.type(el, "!");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(folder.files.get("todo (1).md")!.text).toBe("laptop!"));
    expect(folder.files.get("todo.md")!.text).toBe("phone");
  });

  it("a deleted file is not recreated: Save as copy and Copy text only (FR-017)", async () => {
    const folder = new FakeFolder();
    folder.write("todo.md", "v1", "local");
    renderEditor(folder);
    await field();
    folder.files.delete("todo.md");
    await editAndSave("mine");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("todo.md was deleted or moved somewhere else. Your text has not been saved.");
    expect(within(alert).queryByRole("button", { name: "Replace" })).not.toBeInTheDocument();
    expect(within(alert).getByRole("button", { name: "Save as copy" })).toBeInTheDocument();
    expect(within(alert).getByRole("button", { name: "Copy text" })).toBeInTheDocument();
    expect(folder.files.has("todo.md")).toBe(false);
  });

  it("a deleted folder leaves only Copy text, which copies the whole text", async () => {
    const folder = new FakeFolder();
    folder.write("todo.md", "v1", "local");
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    renderEditor(folder);
    await field();
    folder.files.clear();
    folder.exists = false;
    await editAndSave("all of my text");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The folder this file was in no longer exists. Your text has not been saved.");
    expect(within(alert).queryByRole("button", { name: "Save as copy" })).not.toBeInTheDocument();
    await userEvent.click(within(alert).getByRole("button", { name: "Copy text" }));
    expect(writeText).toHaveBeenCalledWith("all of my text");
    expect(screen.getByTestId("editor-live")).toHaveTextContent("Text copied");
  });

  it("Copy text falls back to selecting the text when the clipboard is refused", async () => {
    const folder = new FakeFolder();
    folder.write("todo.md", "v1", "local");
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
    renderEditor(folder);
    await field();
    folder.files.delete("todo.md");
    await editAndSave("select me");
    await userEvent.click(await screen.findByRole("button", { name: "Copy text" }));
    const el = await field();
    await waitFor(() => expect([el.selectionStart, el.selectionEnd]).toEqual([0, "select me".length]));
    expect(el).toHaveFocus();
  });
});

describe("SC-004: 100 conflicting save sequences never lose a version silently", () => {
  it("never overwrites a version the person was not shown, whatever they choose", async () => {
    // A small deterministic generator, so a failure can be replayed.
    let seed = 6006;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = <T,>(items: T[]) => items[Math.floor(random() * items.length)];

    const made = { conflicts: 0, replace: 0, copy: 0, discard: 0 };
    for (let run = 0; run < 100; run++) {
      const folder = new FakeFolder();
      folder.write("todo.md", `start ${run}`, "local");
      mockFetch(folder.handler);
      const { result, unmount } = renderHook(() =>
        useTextDocument({ entry: entry("todo.md"), dir: "/Notes", owner: { id: ME.id, username: ME.username }, onSaved: () => {} }),
      );
      await waitFor(() => expect(result.current.state.status).toBe("ready"));
      for (let step = 0; step < 6; step++) {
        if (random() < 0.5 && folder.files.has("todo.md")) folder.write("todo.md", `remote ${run}.${step}`, "remote");
        const text = `local ${run}.${step}`;
        await act(() => result.current.save(text));
        if (result.current.state.status === "conflict") {
          const choice = pick(["replace", "copy", "discard"] as const);
          made.conflicts++;
          made[choice]++;
          if (choice === "replace") await act(() => result.current.replace(text));
          else if (choice === "copy") await act(() => result.current.saveAsCopy(text));
          else {
            act(() => result.current.discardAndReload());
            await waitFor(() => expect(result.current.state.status).toBe("ready"));
          }
          if (choice === "copy") expect([...folder.files.values()].some((f) => f.text === text && f.author === "local")).toBe(true);
          if (result.current.state.status === "conflict") {
            // The file changed yet again: still nothing lost; reload and carry on.
            act(() => result.current.discardAndReload());
            await waitFor(() => expect(result.current.state.status).toBe("ready"));
          }
        }
        // No write ever replaced a version the editor was not shown (by loading it, or by the
        // conflict check that Replace acts on).
        expect(folder.overwrittenUnseen).toEqual([]);
      }
      unmount();
    }
    // The sequences really exercised every choice.
    expect(made.conflicts).toBeGreaterThan(50);
    for (const choice of ["replace", "copy", "discard"] as const) expect(made[choice]).toBeGreaterThan(10);
  }, 60_000);
});

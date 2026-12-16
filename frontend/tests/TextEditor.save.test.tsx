import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { api, setUnauthorizedHandler } from "@/api/client";
import type { Entry } from "@/api/types";
import { AuthProvider } from "@/auth/AuthContext";
import { TextEditor } from "@/components/editor/TextEditor";
import { ME, mockFetch, setViewport } from "./helpers";

// Spec 006 FR-008–FR-012, FR-014; research R5; contract §3–§4; data-model.md "Editor state",
// "Loaded document.etag", ".baseline".

const FIXTURES = join(__dirname, "fixtures", "editor-text");
const fixture = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  setViewport("wide");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function entry(name: string, size = 100): Entry {
  return { name, path: `/Notes/${name}`, kind: "file", size, modified: "2026-01-01T00:00:00Z", etag: `e-${name}` };
}

type PutReply = { status: number; etag?: string; body?: unknown } | "network" | Promise<never>;

interface Fake {
  files: Record<string, Uint8Array>;
  /** What each PUT answers, in order; the last one repeats. */
  puts: PutReply[];
}

/** A fake server: `GET /content` serves `files` with `ETag "e-<name>"`; `PUT` answers from `puts`. */
function fakeServer(fake: Fake) {
  let n = 0;
  return mockFetch(async (url, init) => {
    if (url.endsWith("/me")) return { status: 200, body: ME };
    const m = url.match(/\/content\/Notes\/([^?]+)/);
    if (!m) return undefined;
    const name = decodeURIComponent(m[1]);
    if (init.method === "PUT") {
      const reply = fake.puts[Math.min(n++, fake.puts.length - 1)];
      if (reply === "network") throw new TypeError("Failed to fetch");
      if (reply instanceof Promise) return reply;
      const etag = reply.etag ?? `e-saved-${n}`;
      const json = reply.body ?? { ...entry(name), etag };
      return {
        status: reply.status,
        bytes: new TextEncoder().encode(JSON.stringify(json)),
        headers: { "Content-Type": "application/json", ETag: `"${etag}"` },
      };
    }
    return { status: 200, bytes: fake.files[name] ?? new Uint8Array(0), headers: { ETag: `"e-${name}"` } };
  });
}

const puts = (fetch: ReturnType<typeof mockFetch>) => fetch.mock.calls.filter(([, init]) => init?.method === "PUT");
const bodyOf = (call: unknown[]) => Buffer.from((call[1] as RequestInit).body as Uint8Array);
const header = (call: unknown[], name: string) => new Headers((call[1] as RequestInit).headers).get(name);

function renderEditor(name: string, props: { onSaved?: () => void } = {}) {
  const onClose = vi.fn();
  render(
    <MemoryRouter>
      <AuthProvider>
        <TextEditor name={name} entry={entry(name)} dir="/Notes" onClose={onClose} onDownload={vi.fn()} onSaved={props.onSaved ?? vi.fn()} />
      </AuthProvider>
    </MemoryRouter>,
  );
  return { onClose };
}

async function field() {
  const dialog = await screen.findByRole("dialog");
  return (await within(dialog).findByRole("textbox")) as HTMLTextAreaElement;
}
const saveButton = () => screen.getByRole("button", { name: "Save" });

describe("Saving (Story 1)", () => {
  it("Save is disabled and Ctrl+S sends nothing until the text changes (FR-009)", async () => {
    const fetch = fakeServer({ files: { "a.txt": fixture("a-notes.txt") }, puts: [{ status: 200 }] });
    renderEditor("a.txt");
    const text = await field();
    expect(saveButton()).toBeDisabled();
    const notPrevented = fireEvent.keyDown(text, { key: "s", ctrlKey: true });
    expect(notPrevented).toBe(false); // the browser's "Save page" never opens
    expect(puts(fetch)).toHaveLength(0);
  });

  it.each([
    ["Ctrl+S", { ctrlKey: true }],
    ["Cmd+S", { metaKey: true }],
  ])("%s saves with If-Match of the loaded version, keeping CRLF (FR-010, FR-011)", async (_, mod) => {
    const fetch = fakeServer({ files: { "c.txt": fixture("c-windows.txt") }, puts: [{ status: 200 }] });
    const onSaved = vi.fn();
    renderEditor("c.txt", { onSaved });
    const text = await field();
    await userEvent.type(text, "zero{Enter}");
    expect(saveButton()).toBeEnabled();
    expect(fireEvent.keyDown(text, { key: "s", ...mod })).toBe(false);
    await waitFor(() => expect(puts(fetch)).toHaveLength(1));
    const call = puts(fetch)[0];
    expect(String(call[0])).toBe("/api/v1/content/Notes/c.txt");
    expect(header(call, "If-Match")).toBe('"e-c.txt"');
    expect(bodyOf(call).toString("latin1")).toBe("line one\r\nline two\r\nline three\r\nzero\r\n");
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  it("keeps the BOM when saving (FR-011)", async () => {
    const fetch = fakeServer({ files: { "d.md": fixture("d-bom.md") }, puts: [{ status: 200 }] });
    renderEditor("d.md");
    const text = await field();
    expect(text.value.startsWith("# Title")).toBe(true);
    await userEvent.type(text, "!");
    await userEvent.click(saveButton());
    await waitFor(() => expect(puts(fetch)).toHaveLength(1));
    const body = bodyOf(puts(fetch)[0]);
    expect([...body.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(body.subarray(3).toString("utf8")).toBe("# Title\r\n\r\nBody text\r\n!");
  });

  it("is read-only while saving, then shows and announces Saved and uses the new ETag next time", async () => {
    let finish!: (v: unknown) => void;
    const held = new Promise<unknown>((r) => (finish = r)) as Promise<never>;
    const fetch = fakeServer({ files: { "a.txt": fixture("a-notes.txt") }, puts: [held, { status: 200, etag: "e-third" }] });
    renderEditor("a.txt");
    const text = await field();
    await userEvent.type(text, "x");
    await userEvent.click(saveButton());
    await waitFor(() => expect(text).toHaveAttribute("readonly"));
    expect(screen.getByText("Saving…")).toBeInTheDocument();
    finish({ status: 200, bytes: new TextEncoder().encode(JSON.stringify(entry("a.txt"))), headers: { ETag: '"e-second"' } });
    await waitFor(() => expect(text).not.toHaveAttribute("readonly"));
    expect(screen.getByText("Saved")).toBeInTheDocument();
    expect(screen.getByTestId("editor-live")).toHaveTextContent("Saved");
    expect(saveButton()).toBeDisabled();

    await userEvent.type(text, "y");
    await userEvent.click(saveButton());
    await waitFor(() => expect(puts(fetch)).toHaveLength(2));
    expect(header(puts(fetch)[1], "If-Match")).toBe('"e-second"');
  });

  it("shows Unsaved changes while dirty and clears it when the text is back to the loaded text (Loaded document.baseline)", async () => {
    fakeServer({ files: { "a.txt": fixture("a-notes.txt") }, puts: [{ status: 200 }] });
    renderEditor("a.txt");
    const text = await field();
    await userEvent.type(text, "x");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    await userEvent.type(text, "{Backspace}");
    await waitFor(() => expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument(), { timeout: 2000 });
    expect(saveButton()).toBeDisabled();
  });

  it("a lost connection keeps the text and the unsaved state, and Save retries (FR-014)", async () => {
    const fetch = fakeServer({ files: { "a.txt": fixture("a-notes.txt") }, puts: ["network", { status: 200 }] });
    renderEditor("a.txt");
    const text = await field();
    await userEvent.type(text, "x");
    await userEvent.click(saveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("The connection was lost. Your text is still here. Try saving again.");
    expect(text.value).toBe("Milk\nEggs\nBread\nx");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    await userEvent.click(saveButton());
    await waitFor(() => expect(puts(fetch)).toHaveLength(2));
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("a server error shows its message and keeps the text (FR-014)", async () => {
    fakeServer({
      files: { "a.txt": fixture("a-notes.txt") },
      puts: [{ status: 500, body: { code: "internal", message: "Something broke on the server." } }],
    });
    renderEditor("a.txt");
    const text = await field();
    await userEvent.type(text, "x");
    await userEvent.click(saveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("Something broke on the server.");
    expect(text.value).toBe("Milk\nEggs\nBread\nx");
    expect(text).not.toHaveAttribute("readonly");
  });
});

describe("Save errors and an expired session (Story 2, FR-014, research R5, R8)", () => {
  const jsonReply = (status: number, body: unknown) => ({
    status,
    bytes: new TextEncoder().encode(JSON.stringify(body)),
    headers: { "Content-Type": "application/json" },
  });

  it("a full storage limit shows the usage and what to do, and keeps the text", async () => {
    fakeServer({
      files: { "a.txt": fixture("a-notes.txt") },
      puts: [{ status: 413, body: { code: "quota_exceeded", message: "9.8 GB of 10 GB used." } }],
    });
    renderEditor("a.txt");
    const text = await field();
    await userEvent.type(text, "x");
    await userEvent.click(saveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("9.8 GB of 10 GB used. Free some space or empty the trash, then save again.");
    expect(text.value).toBe("Milk\nEggs\nBread\nx");
  });

  it("a full server disk says to ask the administrator", async () => {
    fakeServer({
      files: { "a.txt": fixture("a-notes.txt") },
      puts: [{ status: 507, body: { code: "insufficient_storage", message: "Disk full." } }],
    });
    renderEditor("a.txt");
    await userEvent.type(await field(), "x");
    await userEvent.click(saveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("The server is out of disk space. Ask the administrator to free some space.");
  });

  /** A server whose session can expire and come back as `alice` or as `bob`. */
  function sessionServer() {
    const session = { who: ME as typeof ME | null, meCalls: 0 };
    const fetch = mockFetch((url, init) => {
      if (url.endsWith("/me")) {
        session.meCalls++;
        return session.who ? { status: 200, body: session.who } : { status: 401, body: { code: "unauthenticated", message: "Sign in." } };
      }
      if (url.endsWith("/tree/Notes")) return session.who ? { status: 200, body: { entries: [] } } : jsonReply(401, { code: "unauthenticated", message: "Sign in." });
      if (!url.includes("/content/Notes/a.txt")) return undefined;
      if (init.method !== "PUT") return { status: 200, bytes: fixture("a-notes.txt"), headers: { ETag: '"e-a.txt"' } };
      if (!session.who) return jsonReply(401, { code: "unauthenticated", message: "Sign in." });
      return { ...jsonReply(200, entry("a.txt")), headers: { "Content-Type": "application/json", ETag: '"e-new"' } };
    });
    return { session, fetch };
  }

  it("an expired session keeps the text, offers sign-in in a new tab, and saves after signing in again", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    const { session, fetch } = sessionServer();
    renderEditor("a.txt");
    const text = await field();
    await userEvent.type(text, "x");
    session.who = null;
    await userEvent.click(saveButton());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended. Sign in again in a new tab, then come back and save.");
    const link = within(alert).getByRole("link", { name: /Sign in again/ });
    expect(link).toHaveAttribute("href", "/login?next=%2Ffiles%2FNotes");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener");
    expect(handler).not.toHaveBeenCalled();
    expect(text.value).toBe("Milk\nEggs\nBread\nx");

    // Still signed out: the /me check fails and nothing is sent.
    const putsBefore = puts(fetch).length;
    await userEvent.click(saveButton());
    await waitFor(() => expect(session.meCalls).toBeGreaterThan(1));
    expect(puts(fetch)).toHaveLength(putsBefore);
    expect(screen.getByRole("alert")).toHaveTextContent("Your session ended.");

    // Signed in again as the same person: the save goes through with the original If-Match.
    session.who = ME;
    await userEvent.click(saveButton());
    await waitFor(() => expect(puts(fetch)).toHaveLength(putsBefore + 1));
    expect(header(puts(fetch).at(-1)!, "If-Match")).toBe('"e-a.txt"');
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument());
    expect(handler).not.toHaveBeenCalled();
  });

  it("refuses to save into another account after signing in as someone else (Loaded document.ownerId)", async () => {
    setUnauthorizedHandler(vi.fn());
    const { session, fetch } = sessionServer();
    renderEditor("a.txt");
    await userEvent.type(await field(), "x");
    session.who = null;
    await userEvent.click(saveButton());
    await screen.findByText(/Your session ended/);
    const putsBefore = puts(fetch).length;
    session.who = { ...ME, id: 2, username: "bob" };
    await userEvent.click(saveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("You are signed in as a different account. Sign in as alice to save.");
    expect(puts(fetch)).toHaveLength(putsBefore);
  });

  it("while there are unsaved changes, a 401 elsewhere on the page does not redirect", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    const { session } = sessionServer();
    renderEditor("a.txt");
    await userEvent.type(await field(), "x");
    session.who = null;
    await api.get("/tree/Notes").catch(() => {});
    expect(handler).not.toHaveBeenCalled();
  });
});

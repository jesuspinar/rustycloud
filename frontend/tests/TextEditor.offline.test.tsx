import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IDBObjectStore } from "fake-indexeddb";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Entry } from "@/api/types";
import { AuthProvider } from "@/auth/AuthContext";
import { TextEditor } from "@/components/editor/TextEditor";
import { probeNow } from "@/offline/connection";
import { closeDb } from "@/offline/db";
import { OfflineProvider } from "@/offline/OfflineContext";
import { getMeta, getOfflineCopy, getPendingSave, listPendingSaves, putOfflineCopy, setMeta } from "@/offline/store";
import { createFakeServer, type FakeServer } from "./fake-server";
import { installOfflineEnv, setViewport } from "./helpers";

// Spec 007 Story 1 (scenarios 1–7), FR-001–FR-008, research R13, contract §5 "Editor statuses",
// data-model.md "Editor additions".

const ALICE = "1:alice";
const PATH = "/Notes/a.txt";

let server: FakeServer;
let env: ReturnType<typeof installOfflineEnv>;

beforeEach(() => {
  env = installOfflineEnv();
  setViewport("wide");
  window.history.replaceState(null, "", "/");
  server = createFakeServer({ files: { [PATH]: "Milk\nEggs\n", "/Notes/w.txt": "one\r\ntwo\r\n" } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function entry(name: string): Entry {
  return { name, path: `/Notes/${name}`, kind: "file", size: 100, modified: "2026-01-01T00:00:00Z", etag: "listed" };
}

function Providers({ children, offline = true }: { children: ReactNode; offline?: boolean }) {
  return (
    <MemoryRouter>
      <AuthProvider>{offline ? <OfflineProvider>{children}</OfflineProvider> : children}</AuthProvider>
    </MemoryRouter>
  );
}

function renderEditor(name = "a.txt", { provider = true }: { provider?: boolean } = {}) {
  const onSaved = vi.fn();
  const utils = render(
    <Providers offline={provider}>
      <TextEditor name={name} entry={entry(name)} dir="/Notes" onClose={vi.fn()} onDownload={vi.fn()} onSaved={onSaved} />
    </Providers>,
  );
  return { ...utils, onSaved };
}

async function field(dialog?: HTMLElement) {
  const scope = dialog ?? (await screen.findByRole("dialog"));
  const el = (await within(scope).findByRole("textbox", { hidden: true })) as HTMLTextAreaElement;
  await waitFor(() => expect(el.value).not.toBe(""));
  return el;
}

const save = (el: HTMLElement) => fireEvent.keyDown(el, { key: "s", ctrlKey: true });
const live = () => screen.getByTestId("editor-live").textContent;
/** The toolbar's save status: the dialog's description (spec 006 FR-028). */
function status(dialog?: HTMLElement) {
  const d = dialog ?? screen.getByRole("dialog");
  return document.getElementById(d.getAttribute("aria-describedby")!)?.textContent ?? "";
}
const isPending = (dialog?: HTMLElement) => expect(status(dialog)).toMatch(/^Saved on this device/);
const waitPending = (dialog?: HTMLElement) => waitFor(() => isPending(dialog));

describe("Story 1: save while offline, upload later", () => {
  it("keeps a save made while the server is unreachable as a pending save (scenario 1, FR-001, FR-003)", async () => {
    renderEditor();
    const text = await field();
    const loadedEtag = server.etag(PATH);
    await userEvent.type(text, "Bread{Enter}");
    server.down();
    save(text);
    await waitPending();
    expect(screen.queryByText("Unsaved changes")).toBeNull();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await waitFor(() => expect(live()).toBe("Saved on this device"));
    const rec = await getPendingSave(ALICE, PATH);
    expect(rec).toMatchObject({ text: "Milk\nEggs\nBread\n", revision: 1, baseEtag: loadedEtag, status: "waiting", reason: "offline" });
    expect(server.text(PATH)).toBe("Milk\nEggs\n");
  });

  it("uploads it by itself when the server answers again, and shows Saved (scenario 2, FR-009, FR-012)", async () => {
    const { onSaved } = renderEditor();
    const text = await field();
    await userEvent.type(text, "Bread{Enter}");
    server.down();
    save(text);
    await waitPending();
    server.up();
    await act(() => probeNow());
    await waitFor(() => expect(server.text(PATH)).toBe("Milk\nEggs\nBread\n"));
    await waitFor(() => expect(status()).toBe("Saved"));
    expect(await getPendingSave(ALICE, PATH)).toBeNull();
    expect(onSaved).toHaveBeenCalled();
    // The next save is a normal one, based on the uploaded version.
    await userEvent.type(text, "Jam");
    save(text);
    await waitFor(() => expect(server.text(PATH)).toBe("Milk\nEggs\nBread\nJam"));
    expect(server.writesTo(PATH)).toHaveLength(2);
  });

  it("survives a reload: the record is still there for a new page (scenario 3, FR-004)", async () => {
    const { unmount } = renderEditor();
    const text = await field();
    await userEvent.type(text, "Bread{Enter}");
    server.down();
    save(text);
    await waitPending();
    unmount();
    closeDb(); // a new page opens its own connection
    expect(await getPendingSave(ALICE, PATH)).toMatchObject({ text: "Milk\nEggs\nBread\n" });
  });

  it("shows the pending text when the file is opened again, and says it is not uploaded (scenario 4, FR-006)", async () => {
    const first = renderEditor("a.txt", { provider: false });
    const text = await field();
    await userEvent.type(text, "Bread{Enter}");
    server.down();
    save(text);
    await waitPending();
    first.unmount();
    server.up();
    renderEditor("a.txt", { provider: false });
    const again = await field();
    expect(again.value).toBe("Milk\nEggs\nBread\n");
    isPending();
  });

  it("a second offline save replaces the first; only the newest text is uploaded, once (scenario 5, FR-005)", async () => {
    renderEditor();
    const text = await field();
    server.down();
    await userEvent.type(text, "1");
    save(text);
    await waitPending();
    await userEvent.type(text, "2");
    save(text);
    await waitFor(async () => expect(await getPendingSave(ALICE, PATH)).toMatchObject({ revision: 2, text: "Milk\nEggs\n12" }));
    server.up();
    await act(() => probeNow());
    await waitFor(() => expect(server.text(PATH)).toBe("Milk\nEggs\n12"));
    expect(server.writesTo(PATH)).toHaveLength(1);
  });

  it("a save cut off by a lost connection becomes a pending save; the stored file is unchanged (scenario 6)", async () => {
    renderEditor();
    const text = await field();
    await userEvent.type(text, "Bread");
    server.cutNextBody();
    server.down(); // the connection stays down after the cut
    save(text);
    await waitPending();
    expect(server.text(PATH)).toBe("Milk\nEggs\n");
    expect(await getPendingSave(ALICE, PATH)).toMatchObject({ text: "Milk\nEggs\nBread" });
  });

  it("keeps line endings: the pending upload of a CRLF file is CRLF", async () => {
    renderEditor("w.txt");
    const text = await field();
    await userEvent.type(text, "three");
    server.down();
    save(text);
    await waitPending();
    server.up();
    await act(() => probeNow());
    await waitFor(() => expect(server.text("/Notes/w.txt")).toBe("one\r\ntwo\r\nthree"));
  });

  it("an online save is exactly spec 006: nothing is kept on the device (scenario 7, FR-027)", async () => {
    renderEditor();
    const text = await field();
    await userEvent.type(text, "Bread");
    save(text);
    await waitFor(() => expect(server.text(PATH)).toBe("Milk\nEggs\nBread"));
    await waitFor(() => expect(status()).toBe("Saved"));
    expect(await listPendingSaves(ALICE)).toEqual([]);
  });

  it("refuses to replace another tab's offline save it was not based on (FR-005)", async () => {
    renderEditor();
    renderEditor();
    const [one, two] = await waitFor(() => {
      const dialogs = screen.getAllByRole("dialog", { hidden: true });
      expect(dialogs).toHaveLength(2);
      return dialogs;
    });
    const a = await field(one);
    const b = await field(two);
    // Two modal editors at once stand for two tabs: type without pointer checks.
    fireEvent.input(a, { target: { value: "Milk\nEggs\nfrom one" } });
    fireEvent.input(b, { target: { value: "Milk\nEggs\nfrom two" } });
    await waitFor(() => expect(status(two)).toBe("Unsaved changes"));
    server.down();
    save(a);
    await waitFor(async () => expect(await getPendingSave(ALICE, PATH)).toMatchObject({ revision: 1 }));
    save(b);
    expect(await within(two).findByText("This file was saved in another tab after you opened it.", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(await getPendingSave(ALICE, PATH)).toMatchObject({ revision: 1, text: "Milk\nEggs\nfrom one" });
    expect(b.value).toBe("Milk\nEggs\nfrom two");
  });

  it("says so, and keeps the text, when the device cannot keep the save (FR-007)", async () => {
    renderEditor();
    const text = await field();
    await userEvent.type(text, "Bread");
    const original = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore["put"]>) {
      if (this.name === "pending") throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      return original.apply(this, args);
    });
    server.down();
    save(text);
    expect(await screen.findByText("The connection was lost. Your text is still here. Try saving again.")).toBeInTheDocument();
    expect(status()).toBe("Unsaved changes");
    expect(text.value).toBe("Milk\nEggs\nBread");
  });

  it("tells the person once that the change is kept only in this browser (FR-008)", async () => {
    const first = renderEditor();
    const text = await field();
    await userEvent.type(text, "1");
    server.down();
    save(text);
    const notice = await screen.findByRole("note");
    expect(notice).toHaveTextContent("saved in this browser only until they upload");
    expect(env.persist).toHaveBeenCalledTimes(1);
    await userEvent.click(within(notice).getByRole("button", { name: "Got it" }));
    expect(screen.queryByRole("note")).toBeNull();
    await waitFor(async () => expect(await getMeta(`notice:${ALICE}`)).toBe(true));
    first.unmount();

    server.up();
    renderEditor("w.txt", { provider: false });
    const other = await field();
    await userEvent.type(other, "x");
    server.down();
    save(other);
    await waitPending();
    expect(screen.queryByRole("note")).toBeNull();
    expect(env.persist).toHaveBeenCalledTimes(1);
  });

  it("refuses to keep a text over 5 MB on the device", async () => {
    renderEditor();
    const text = await field();
    server.down();
    fireEvent.input(text, { target: { value: "x".repeat(5_000_001) } });
    await waitFor(() => expect(screen.getByText("Unsaved changes")).toBeInTheDocument());
    save(text);
    expect(
      await screen.findByText("This file is now larger than 5 MB and can't be kept on this device. Keep the page open and save again when you're back online."),
    ).toBeInTheDocument();
    expect(await listPendingSaves(ALICE)).toEqual([]);
  });
});

describe("Story 2: a pending save in conflict (contract §5 'Conflict')", () => {
  /** Saves "mine" offline, lets `elsewhere` happen on the server, then brings the server back. */
  async function conflictIn(elsewhere: (s: FakeServer) => void, props: { onSwitchFile?: (n: string) => void } = {}) {
    const onSaved = vi.fn();
    render(
      <Providers>
        <TextEditor name="a.txt" entry={entry("a.txt")} dir="/Notes" onClose={vi.fn()} onDownload={vi.fn()} onSaved={onSaved} onSwitchFile={props.onSwitchFile} />
      </Providers>,
    );
    const text = await field();
    fireEvent.input(text, { target: { value: "mine\n" } });
    server.down();
    save(text);
    await waitPending();
    server.up();
    elsewhere(server);
    await act(() => probeNow());
    return text;
  }

  const panel = () => screen.getByRole("alert");
  const buttons = () => within(panel()).getAllByRole("button").map((b) => b.textContent);

  it("changed elsewhere: explains, offers Save as copy, Replace and Discard, and announces it", async () => {
    await conflictIn((s) => s.setFile(PATH, "theirs\n"));
    expect(await screen.findByText("a.txt was changed somewhere else after you saved your changes on this device. Your changes have not been uploaded.")).toBeInTheDocument();
    expect(buttons()).toEqual(["Save as copy", "Replace", "Discard"]);
    await waitFor(() => expect(live()).toBe("a.txt needs your attention"));
    expect(server.text(PATH)).toBe("theirs\n");
  });

  it("Replace uploads the pending text over the newer version and shows Saved", async () => {
    await conflictIn((s) => s.setFile(PATH, "theirs\n"));
    await userEvent.click(await screen.findByRole("button", { name: "Replace" }));
    await waitFor(() => expect(server.text(PATH)).toBe("mine\n"));
    await waitFor(() => expect(status()).toBe("Saved"));
    expect(await getPendingSave(ALICE, PATH)).toBeNull();
  });

  it("Save as copy stores the text next to the original and edits the copy", async () => {
    const onSwitchFile = vi.fn();
    await conflictIn((s) => s.setFile(PATH, "theirs\n"), { onSwitchFile });
    await userEvent.click(await screen.findByRole("button", { name: "Save as copy" }));
    await waitFor(() => expect(server.text("/Notes/a (1).txt")).toBe("mine\n"));
    await waitFor(() => expect(onSwitchFile).toHaveBeenCalledWith("a (1).txt"));
    expect(server.text(PATH)).toBe("theirs\n");
    expect(await getPendingSave(ALICE, PATH)).toBeNull();
  });

  it("Discard asks first, then shows the stored version", async () => {
    const text = await conflictIn((s) => s.setFile(PATH, "theirs\n"));
    await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(within(confirm).getByRole("heading")).toHaveTextContent("Discard your changes to a.txt?");
    expect(confirm).toHaveTextContent("They have not been uploaded.");
    expect(within(confirm).getByRole("button", { name: "Keep" })).toHaveFocus();
    await userEvent.click(within(confirm).getByRole("button", { name: "Discard" }));
    await waitFor(async () => expect(await getPendingSave(ALICE, PATH)).toBeNull());
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("theirs\n"));
    expect(text).toBeTruthy();
  });

  it("deleted elsewhere: offers Save as copy, Download and Discard", async () => {
    await conflictIn((s) => s.deleteFile(PATH));
    expect(await screen.findByText("a.txt was deleted or moved somewhere else. Your changes have not been uploaded.")).toBeInTheDocument();
    expect(buttons()).toEqual(["Save as copy", "Download", "Discard"]);
  });

  it("folder gone: offers only Download and Discard", async () => {
    await conflictIn((s) => s.deleteFolder("/Notes"));
    expect(await screen.findByText("The folder a.txt was in no longer exists. Your changes have not been uploaded.")).toBeInTheDocument();
    expect(buttons()).toEqual(["Download", "Discard"]);
  });
});

describe("Story 4: offline copies (FR-021, FR-023, data-model.md 'Offline copy')", () => {
  it("keeps a copy of what was loaded, and of each save, with its version", async () => {
    renderEditor();
    const text = await field();
    await waitFor(async () => expect(await getOfflineCopy(ALICE, PATH)).toMatchObject({ text: "Milk\nEggs\n", etag: server.etag(PATH), name: "a.txt", dir: "/Notes" }));
    await userEvent.type(text, "Jam");
    save(text);
    await waitFor(() => expect(server.text(PATH)).toBe("Milk\nEggs\nJam"));
    await waitFor(async () => expect(await getOfflineCopy(ALICE, PATH)).toMatchObject({ text: "Milk\nEggs\nJam", etag: server.etag(PATH) }));
  });

  it("updates the copy when a pending save is uploaded", async () => {
    renderEditor();
    const text = await field();
    await userEvent.type(text, "Bread");
    server.down();
    save(text);
    await waitPending();
    server.up();
    await act(() => probeNow());
    await waitFor(() => expect(server.text(PATH)).toBe("Milk\nEggs\nBread"));
    await waitFor(async () => expect(await getOfflineCopy(ALICE, PATH)).toMatchObject({ text: "Milk\nEggs\nBread", etag: server.etag(PATH) }));
  });

  it("opens from the copy while offline, says so, and a save is based on the copy's version", async () => {
    await setMeta("account", { id: 1, username: "alice", role: "user" });
    await putOfflineCopy({ accountKey: ALICE, path: PATH, dir: "/Notes", name: "a.txt", text: "from copy\n", meta: { bom: false, lineEnding: "\n" }, etag: '"e-copy"' });
    server.down();
    renderEditor();
    const text = await field();
    expect(text.value).toBe("from copy\n");
    expect(screen.getByText(/^Offline copy from .*\. It may be out of date\.$/)).toBeInTheDocument();
    await userEvent.type(text, "more");
    save(text);
    await waitPending();
    expect(await getPendingSave(ALICE, PATH)).toMatchObject({ text: "from copy\nmore", baseEtag: '"e-copy"', revision: 1 });
  });

  it("never reads the copy while the server answers", async () => {
    await putOfflineCopy({ accountKey: ALICE, path: PATH, dir: "/Notes", name: "a.txt", text: "stale copy\n", meta: { bom: false, lineEnding: "\n" }, etag: '"e-copy"' });
    renderEditor();
    const text = await field();
    expect(text.value).toBe("Milk\nEggs\n");
    expect(screen.queryByText(/Offline copy from/)).toBeNull();
  });

  it("says a file is not available offline when there is neither a copy nor a pending save", async () => {
    await setMeta("account", { id: 1, username: "alice", role: "user" });
    server.down();
    renderEditor();
    expect(await screen.findByText("This file isn't available offline.")).toBeInTheDocument();
  });
});

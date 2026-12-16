import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeText, type TextMeta } from "@/lib/text-codec";
import { connectionState } from "@/offline/connection";
import { env, setEnv } from "@/offline/env";
import { deletePendingSave, getPendingSave, listPendingSaves, putPendingSave } from "@/offline/store";
import { discardPending, downloadPending, replacePending, saveAsCopyPending } from "@/offline/resolve";
import { BACKOFF_MS, runPass } from "@/offline/sync";
import { createFakeServer, equalBytes, type FakeServer } from "./fake-server";
import { blobUrls, installOfflineEnv } from "./helpers";

// Spec 007 research R6, R7, R12; contract §4; data-model.md "Pending save state machine";
// FR-009–FR-014, SC-004.

const ALICE = "1:alice";
const LF: TextMeta = { bom: false, lineEnding: "\n" };
const PATH = "/Notes/a.txt";

let server: FakeServer;

beforeEach(() => {
  installOfflineEnv();
  server = createFakeServer({ files: { [PATH]: "old\n", "/Notes/b.txt": "b old\n" } });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** An offline save of `path` based on the version the server holds now. */
async function seed(text: string, path = PATH, meta: TextMeta = LF, baseRevision = 0) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dir = path.slice(0, path.lastIndexOf("/")) || "/";
  const res = await putPendingSave({ accountKey: ALICE, path, dir, name, text, meta, baseEtag: server.etag(path) ?? '"none"' }, baseRevision);
  if (!res.ok) throw new Error(res.reason);
  return res.record;
}

const puts = () => server.fetch.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "PUT");

describe("uploading (Story 1)", () => {
  it("uploads with If-Match of the base version, encoded like a save, and removes the record", async () => {
    const meta: TextMeta = { bom: true, lineEnding: "\r\n" };
    const before = server.etag(PATH);
    await seed("new\nlines\n", PATH, meta);
    await runPass(ALICE);
    expect(puts()).toHaveLength(1);
    expect(new Headers((puts()[0][1] as RequestInit).headers).get("If-Match")).toBe(before);
    expect(equalBytes(server.file(PATH)!, encodeText("new\nlines\n", meta))).toBe(true);
    expect(await getPendingSave(ALICE, PATH)).toBeNull();
  });

  it.each([
    ["the server cannot be reached", (s: FakeServer) => s.down()],
    ["a gateway answers 502", (s: FakeServer) => s.gateway(502)],
    ["a gateway answers 504", (s: FakeServer) => s.gateway(504)],
  ])("keeps the record waiting for a connection when %s", async (_, fault) => {
    await seed("new\n");
    fault(server);
    await runPass(ALICE);
    expect(await getPendingSave(ALICE, PATH)).toMatchObject({ status: "waiting", reason: "offline" });
    expect(connectionState()).toBe("offline");
    expect(server.text(PATH)).toBe("old\n");
  });

  it("recognizes an upload whose response was lost: one write, no conflict (FR-011)", async () => {
    await seed("new\n");
    server.dropNextResponseAfterCommit();
    await runPass(ALICE);
    expect(server.text(PATH)).toBe("new\n");
    expect(await getPendingSave(ALICE, PATH)).toMatchObject({ status: "waiting", reason: "offline" });
    await runPass(ALICE);
    expect(await getPendingSave(ALICE, PATH)).toBeNull();
    expect(server.writesTo(PATH)).toHaveLength(1);
  });

  it("leaves the stored file unchanged when the body is cut", async () => {
    await seed("new\n");
    server.cutNextBody();
    await runPass(ALICE);
    expect(server.text(PATH)).toBe("old\n");
    expect(await getPendingSave(ALICE, PATH)).toMatchObject({ status: "waiting" });
    await runPass(ALICE);
    expect(server.text(PATH)).toBe("new\n");
  });

  it("rebases a newer save made while the upload was in flight", async () => {
    await seed("one\n");
    const original = server.fetch.getMockImplementation()!;
    let injected = false;
    server.fetch.mockImplementation(async (input, init) => {
      if (!injected && init?.method === "PUT") {
        injected = true;
        await seed("two\n", PATH, LF, 1);
      }
      return original(input, init);
    });
    await runPass(ALICE);
    expect(server.text(PATH)).toBe("one\n");
    const rec = await getPendingSave(ALICE, PATH);
    expect(rec).toMatchObject({ revision: 2, text: "two\n", baseEtag: server.etag(PATH), status: "waiting" });
    await runPass(ALICE);
    expect(server.text(PATH)).toBe("two\n");
    expect(await getPendingSave(ALICE, PATH)).toBeNull();
    expect(server.writesTo(PATH)).toHaveLength(2);
  });

  it("stops at a 401 and marks every waiting record as needing a sign-in", async () => {
    await seed("a\n");
    await seed("b\n", "/Notes/b.txt");
    server.expireSession();
    await runPass(ALICE);
    expect(puts()).toHaveLength(0);
    for (const rec of await listPendingSaves(ALICE)) expect(rec).toMatchObject({ status: "waiting", reason: "sign-in" });
    server.signInAs({ id: 1, username: "alice" });
    await runPass(ALICE);
    expect(await listPendingSaves(ALICE)).toEqual([]);
  });

  it("never uploads while another account is signed in (FR-025)", async () => {
    await seed("new\n");
    server.signInAs({ id: 2, username: "bob" });
    await runPass(ALICE);
    expect(puts()).toHaveLength(0);
    expect(await getPendingSave(ALICE, PATH)).toMatchObject({ status: "waiting" });
  });

  it.each([
    ["storage-limit", (s: FakeServer) => s.quota(0), "This would exceed your storage limit."],
    ["disk-full", (s: FakeServer) => s.diskFull(), null],
  ] as const)("backs off on %s: 1, 2, 4, 8, 15, 15 minutes, with no request before the time", async (reason, fault, message) => {
    let now = 1_000_000;
    setEnv({ now: () => now });
    await seed("a longer text\n"); // grows the file, so a full quota refuses it
    fault(server);
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      await runPass(ALICE);
      const rec = (await getPendingSave(ALICE, PATH))!;
      expect(rec).toMatchObject({ status: "waiting", reason, attempts: i + 1 });
      if (message) expect(rec.message).toBe(message);
      delays.push(rec.nextAttemptAt! - now);
      const count = puts().length;
      await runPass(ALICE); // too early: nothing is sent
      expect(puts()).toHaveLength(count);
      now = rec.nextAttemptAt!;
    }
    expect(delays).toEqual([1, 2, 4, 8, 15, 15].map((m) => m * 60_000));
    expect(BACKOFF_MS.at(-1)).toBe(15 * 60_000);
  });

  it("backs off on other server errors with the server's message", async () => {
    await seed("new\n");
    const original = server.fetch.getMockImplementation()!;
    server.fetch.mockImplementation(async (input, init) =>
      init?.method === "PUT" ? new Response(JSON.stringify({ code: "internal", message: "Boom." }), { status: 500 }) : original(input, init),
    );
    await runPass(ALICE);
    expect(await getPendingSave(ALICE, PATH)).toMatchObject({ status: "waiting", reason: "error", message: "Boom.", attempts: 1 });
  });

  describe("marks conflicts without writing (resolution is Story 2)", () => {
    it("changed elsewhere", async () => {
      await seed("mine\n");
      server.setFile(PATH, "theirs\n");
      await runPass(ALICE);
      expect(server.text(PATH)).toBe("theirs\n");
      expect(await getPendingSave(ALICE, PATH)).toMatchObject({ status: "conflict", conflict: "changed", latestEtag: server.etag(PATH), reason: null });
    });

    it("deleted or moved", async () => {
      await seed("mine\n");
      server.deleteFile(PATH);
      await runPass(ALICE);
      expect(server.paths()).not.toContain(PATH);
      expect(await getPendingSave(ALICE, PATH)).toMatchObject({ status: "conflict", conflict: "deleted" });
    });

    it("folder gone", async () => {
      await seed("mine\n");
      server.deleteFolder("/Notes");
      await runPass(ALICE);
      expect(await getPendingSave(ALICE, PATH)).toMatchObject({ status: "conflict", conflict: "folder-gone" });
    });

    it("no conflict when the stored file already holds the same text", async () => {
      await seed("same\n");
      server.setFile(PATH, "same\n");
      await runPass(ALICE);
      expect(await getPendingSave(ALICE, PATH)).toBeNull();
    });
  });

  it.each([
    ["with Web Locks", true],
    ["without Web Locks (plain HTTP)", false],
  ])("two tabs uploading at once write once %s (R7)", async (_, withLocks) => {
    installOfflineEnv({ withLocks });
    server = createFakeServer({ files: { [PATH]: "old\n" } });
    await seed("new\n");
    // A second tab: its own copy of the offline modules, on the same database.
    vi.resetModules();
    const other = await import("@/offline/sync");
    if (withLocks) {
      // Both tabs share the browser's lock manager.
      const { setEnv: setOtherEnv } = await import("@/offline/env");
      setOtherEnv({ locks: env().locks });
    }
    await Promise.all([runPass(ALICE), other.runPass(ALICE)]);
    expect(server.writesTo(PATH)).toHaveLength(1);
    expect(server.text(PATH)).toBe("new\n");
    expect(await getPendingSave(ALICE, PATH)).toBeNull();
  });
});

describe("SC-004: 50 interrupted uploads", () => {
  /** A small seeded generator, so a failure can be replayed. */
  function rng(seed: number) {
    let s = seed;
    return () => {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      return s / 0x7fffffff;
    };
  }

  it("ends every file as the old or the newest text, each revision written at most once", async () => {
    const random = rng(7);
    const files: Record<string, string> = {};
    for (let i = 0; i < 50; i++) files[`/Load/f${i}.txt`] = `old ${i}\n`;
    server = createFakeServer({ files });
    for (let i = 0; i < 50; i++) {
      const path = `/Load/f${i}.txt`;
      await seed(`new ${i}\n`, path);
      const fault = Math.floor(random() * 4);
      if (fault === 1) server.dropNextResponseAfterCommit();
      if (fault === 2) server.cutNextBody();
      if (fault === 3) server.down();
      for (let attempt = 0; attempt < 4 && (await getPendingSave(ALICE, path)); attempt++) {
        await runPass(ALICE);
        expect([`old ${i}\n`, `new ${i}\n`]).toContain(server.text(path));
        server.up();
      }
      expect(await getPendingSave(ALICE, path)).toBeNull();
      expect(server.text(path)).toBe(`new ${i}\n`);
      expect(server.writesTo(path).length).toBeLessThanOrEqual(1);
    }
  });
});

describe("resolving conflicts (Story 2)", () => {
  async function conflicted(kind: "changed" | "deleted" | "folder-gone", mine = "mine\n") {
    await seed(mine);
    if (kind === "changed") server.setFile(PATH, "theirs\n");
    if (kind === "deleted") server.deleteFile(PATH);
    if (kind === "folder-gone") server.deleteFolder("/Notes");
    await runPass(ALICE);
    const rec = (await getPendingSave(ALICE, PATH))!;
    expect(rec).toMatchObject({ status: "conflict", conflict: kind });
    return rec;
  }

  it("Replace overwrites the newer version found by the check, and only that one", async () => {
    await conflicted("changed");
    expect(await replacePending(ALICE, PATH)).toMatchObject({ ok: true });
    expect(server.text(PATH)).toBe("mine\n");
    expect(await getPendingSave(ALICE, PATH)).toBeNull();
  });

  it("Replace is refused again if the file changed once more; the other text stays", async () => {
    await conflicted("changed");
    server.setFile(PATH, "theirs, again\n");
    expect(await replacePending(ALICE, PATH)).toMatchObject({ ok: false, reason: "conflict" });
    expect(server.text(PATH)).toBe("theirs, again\n");
    expect(await getPendingSave(ALICE, PATH)).toMatchObject({ status: "conflict", conflict: "changed", latestEtag: server.etag(PATH) });
  });

  it("Replace after a lost response counts as done", async () => {
    await conflicted("changed");
    server.dropNextResponseAfterCommit();
    expect(await replacePending(ALICE, PATH)).toMatchObject({ ok: false, reason: "offline" });
    expect(await replacePending(ALICE, PATH)).toMatchObject({ ok: true });
    expect(server.writesTo(PATH).filter((w) => new TextDecoder().decode(w.bytes) === "mine\n")).toHaveLength(1);
  });

  it("Save as copy names the copy like keep both, records the name first, and never makes two", async () => {
    await conflicted("changed");
    server.dropNextResponseAfterCommit();
    expect(await saveAsCopyPending(ALICE, PATH)).toMatchObject({ ok: false, reason: "offline" });
    expect(await getPendingSave(ALICE, PATH)).toMatchObject({ copyName: "a (1).txt" });
    expect(await saveAsCopyPending(ALICE, PATH)).toMatchObject({ ok: true, name: "a (1).txt", path: "/Notes/a (1).txt" });
    expect(server.paths().filter((p) => p.startsWith("/Notes/a ("))).toEqual(["/Notes/a (1).txt"]);
    expect(server.text("/Notes/a (1).txt")).toBe("mine\n");
    expect(server.text(PATH)).toBe("theirs\n");
    expect(await getPendingSave(ALICE, PATH)).toBeNull();
    const copyPuts = puts().filter(([u]) => String(u).includes("a%20(1).txt"));
    for (const [u] of copyPuts) expect(String(u)).toContain("conflict=fail");
  });

  it("Save as copy takes the next name when its chosen name was taken by other text meanwhile", async () => {
    await conflicted("changed");
    server.setFile("/Notes/a (1).txt", "someone else\n");
    expect(await saveAsCopyPending(ALICE, PATH)).toMatchObject({ ok: true, name: "a (2).txt" });
    expect(server.text("/Notes/a (1).txt")).toBe("someone else\n");
    expect(server.text("/Notes/a (2).txt")).toBe("mine\n");
  });

  it("Save as copy of a deleted file goes to the original folder", async () => {
    await conflicted("deleted");
    expect(await saveAsCopyPending(ALICE, PATH)).toMatchObject({ ok: true, name: "a.txt", path: PATH });
    expect(server.text(PATH)).toBe("mine\n");
  });

  it("Save as copy is not possible when the folder is gone", async () => {
    await conflicted("folder-gone");
    expect(await saveAsCopyPending(ALICE, PATH)).toMatchObject({ ok: false, reason: "folder-gone" });
    expect(server.paths()).toEqual([]);
    expect(await getPendingSave(ALICE, PATH)).toMatchObject({ status: "conflict" });
  });

  it("Discard removes the record; Download gives the pending text encoded like a save", async () => {
    await conflicted("deleted", "line\n");
    const clicks: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push(this.download);
    });
    expect(await downloadPending(ALICE, PATH)).toBe(true);
    expect(clicks).toEqual(["a.txt"]);
    const blob = [...blobUrls.created.values()].at(-1)!;
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(encodeText("line\n", LF));
    expect(await getPendingSave(ALICE, PATH)).toMatchObject({ status: "conflict" });
    expect(await discardPending(ALICE, PATH)).toBe(true);
    expect(await getPendingSave(ALICE, PATH)).toBeNull();
  });

  it("a new offline save clears the conflict and waits again", async () => {
    const rec = await conflicted("changed");
    await seed("mine, edited\n", PATH, LF, rec.revision);
    expect(await getPendingSave(ALICE, PATH)).toMatchObject({ revision: rec.revision + 1, status: "waiting", conflict: null, latestEtag: null });
  });

  it("SC-003: 100 random conflicts never lose a text unless Replace or Discard was chosen", async () => {
    let s = 11;
    const random = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff), s / 0x7fffffff);
    const kinds = ["changed", "deleted", "folder-gone"] as const;
    for (let i = 0; i < 100; i++) {
      server = createFakeServer({ files: { [PATH]: "old\n" } });
      await deletePendingSave(ALICE, PATH); // a Download leaves the last round's save pending
      const kind = kinds[Math.floor(random() * 3)];
      await conflicted(kind, `mine ${i}\n`);
      const choices = ["discard", "download", ...(kind === "changed" ? ["replace"] : []), ...(kind !== "folder-gone" ? ["copy"] : [])];
      const choice = choices[Math.floor(random() * choices.length)];
      if (choice === "replace") await replacePending(ALICE, PATH);
      if (choice === "copy") await saveAsCopyPending(ALICE, PATH);
      if (choice === "discard") await discardPending(ALICE, PATH);
      if (choice === "download") await downloadPending(ALICE, PATH);
      const stored = server.paths().map((p) => server.text(p));
      const pending = await getPendingSave(ALICE, PATH);
      const mineKept = stored.includes(`mine ${i}\n`) || pending?.text === `mine ${i}\n`;
      if (choice !== "discard") expect(mineKept).toBe(true);
      if (kind === "changed" && choice !== "replace") expect(server.text(PATH)).toBe("theirs\n");
    }
  });
});

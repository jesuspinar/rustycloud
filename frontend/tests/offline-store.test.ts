import { beforeEach, describe, expect, it } from "vitest";
import { subscribe, type OfflineMessage } from "@/offline/channel";
import { closeDb, openDb } from "@/offline/db";
import { env, setEnv } from "@/offline/env";
import {
  accountKey,
  deleteMeta,
  getMeta,
  getOfflineCopy,
  getPendingSave,
  listAvailableOffline,
  listPendingSaves,
  putOfflineCopy,
  putPendingSave,
  setMeta,
  wipeAccount,
  type PendingInput,
} from "@/offline/store";
import { installOfflineEnv } from "./helpers";

// Spec 007 data-model.md "IndexedDB schema", "Account key", "meta records", "Pending save";
// research R1, R7; FR-005, FR-025, FR-026, FR-027.

const ALICE = "1:alice";
const BOB = "2:bob";
const META = { bom: false, lineEnding: "\n" as const };

function input(over: Partial<PendingInput> = {}): PendingInput {
  return { accountKey: ALICE, path: "/Notes/a.txt", dir: "/Notes", name: "a.txt", text: "hello", meta: META, baseEtag: '"e1"', ...over };
}

let setup: ReturnType<typeof installOfflineEnv>;
beforeEach(() => {
  setup = installOfflineEnv();
});

describe("schema", () => {
  it("opens rustycloud-offline v1 with the stores and indexes of the data model", async () => {
    const db = await openDb();
    expect(db.name).toBe("rustycloud-offline");
    expect(db.version).toBe(1);
    expect([...db.objectStoreNames].sort()).toEqual(["copies", "meta", "pending"]);
    const t = db.transaction(["pending", "copies"], "readonly");
    const pending = t.objectStore("pending");
    expect(pending.keyPath).toEqual(["accountKey", "path"]);
    expect([...pending.indexNames]).toEqual(["byAccount"]);
    const copies = t.objectStore("copies");
    expect(copies.keyPath).toEqual(["accountKey", "path"]);
    expect([...copies.indexNames].sort()).toEqual(["byAccount", "byAccountOpened"]);
    expect(copies.index("byAccountOpened").keyPath).toEqual(["accountKey", "openedAt"]);
  });

  it("closes and reloads when another tab opens a newer version", async () => {
    await openDb();
    await new Promise<void>((resolve, reject) => {
      const req = env().indexedDB!.open("rustycloud-offline", 2);
      req.onsuccess = () => {
        req.result.close();
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
    expect(setup.reload).toHaveBeenCalled();
  });
});

describe("account key", () => {
  it("is id:username", () => {
    expect(accountKey({ id: 1, username: "alice" })).toBe("1:alice");
  });
});

describe("pending saves", () => {
  it("starts at revision 1 from the server version, waiting for a connection", async () => {
    const res = await putPendingSave(input(), 0);
    expect(res.ok).toBe(true);
    const rec = await getPendingSave(ALICE, "/Notes/a.txt");
    expect(rec).toMatchObject({
      accountKey: ALICE,
      path: "/Notes/a.txt",
      dir: "/Notes",
      name: "a.txt",
      text: "hello",
      meta: META,
      baseEtag: '"e1"',
      revision: 1,
      status: "waiting",
      reason: "offline",
      conflict: null,
      latestEtag: null,
      copyName: null,
      nextAttemptAt: null,
      attempts: 0,
    });
    expect(typeof rec!.savedAt).toBe("number");
  });

  it("replaces only the revision the text was based on (FR-005)", async () => {
    await putPendingSave(input({ text: "one" }), 0);
    const second = await putPendingSave(input({ text: "two", baseEtag: '"ignored"' }), 1);
    expect(second.ok).toBe(true);
    let rec = await getPendingSave(ALICE, "/Notes/a.txt");
    expect(rec).toMatchObject({ text: "two", revision: 2, baseEtag: '"e1"' });

    const stale = await putPendingSave(input({ text: "from another tab" }), 1);
    expect(stale).toEqual({ ok: false, reason: "local-conflict" });
    rec = await getPendingSave(ALICE, "/Notes/a.txt");
    expect(rec).toMatchObject({ text: "two", revision: 2 });

    const fromServer = await putPendingSave(input({ text: "based on the server" }), 0);
    expect(fromServer).toEqual({ ok: false, reason: "local-conflict" });
  });

  it("refuses a base revision whose record no longer exists", async () => {
    expect(await putPendingSave(input(), 3)).toEqual({ ok: false, reason: "local-conflict" });
    expect(await getPendingSave(ALICE, "/Notes/a.txt")).toBeNull();
  });

  it("refuses more than 5,000,000 encoded bytes and stores nothing", async () => {
    const res = await putPendingSave(input({ text: "x".repeat(5_000_001) }), 0);
    expect(res).toEqual({ ok: false, reason: "too-large" });
    expect(await getPendingSave(ALICE, "/Notes/a.txt")).toBeNull();
    // The limit is on the encoded size: CRLF line endings count twice.
    const crlf = await putPendingSave(input({ text: "\n".repeat(2_500_001), meta: { bom: false, lineEnding: "\r\n" } }), 0);
    expect(crlf).toEqual({ ok: false, reason: "too-large" });
  });

  it("never lists another account's saves (FR-025)", async () => {
    await putPendingSave(input(), 0);
    await putPendingSave(input({ accountKey: BOB, path: "/b.txt", dir: "/", name: "b.txt" }), 0);
    expect((await listPendingSaves(BOB)).map((r) => r.path)).toEqual(["/b.txt"]);
    expect((await listPendingSaves(ALICE)).map((r) => r.path)).toEqual(["/Notes/a.txt"]);
    expect(await getPendingSave(BOB, "/Notes/a.txt")).toBeNull();
  });

  it("posts a notice for every committed write", async () => {
    const seen: OfflineMessage[] = [];
    const off = subscribe((m) => seen.push(m));
    await putPendingSave(input(), 0);
    await new Promise((r) => setTimeout(r, 0));
    off();
    expect(seen).toContainEqual({ type: "changed", accountKey: ALICE, path: "/Notes/a.txt" });
  });
});

describe("meta", () => {
  it("gets, sets and deletes records", async () => {
    expect(await getMeta("account")).toBeUndefined();
    await setMeta("account", { id: 1, username: "alice", role: "user" });
    await setMeta("signOutPending", true);
    await setMeta(`notice:${ALICE}`, true);
    expect(await getMeta("account")).toEqual({ id: 1, username: "alice", role: "user" });
    expect(await getMeta("signOutPending")).toBe(true);
    await deleteMeta("signOutPending");
    expect(await getMeta("signOutPending")).toBeUndefined();
  });
});

describe("wipeAccount", () => {
  it("removes the account's saves, copies, notice flag and remembered account, and nothing else", async () => {
    await putPendingSave(input(), 0);
    await putPendingSave(input({ accountKey: BOB, path: "/b.txt", dir: "/", name: "b.txt" }), 0);
    await setMeta("account", { id: 1, username: "alice", role: "user" });
    await setMeta(`notice:${ALICE}`, true);
    await setMeta(`notice:${BOB}`, true);
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction("copies", "readwrite");
      t.objectStore("copies").put({ accountKey: ALICE, path: "/c.txt", dir: "/", name: "c.txt", text: "c", meta: META, etag: '"e"', size: 1, openedAt: 1 });
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });

    await wipeAccount(ALICE);

    expect(await listPendingSaves(ALICE)).toEqual([]);
    expect(await listPendingSaves(BOB)).toHaveLength(1);
    expect(await getMeta("account")).toBeUndefined();
    expect(await getMeta(`notice:${ALICE}`)).toBeUndefined();
    expect(await getMeta(`notice:${BOB}`)).toBe(true);
    const copies = await new Promise<unknown[]>((resolve) => {
      const r = db.transaction("copies").objectStore("copies").getAll();
      r.onsuccess = () => resolve(r.result);
    });
    expect(copies).toEqual([]);
  });

  it("keeps the remembered account when it is someone else", async () => {
    await setMeta("account", { id: 2, username: "bob", role: "user" });
    await wipeAccount(ALICE);
    expect(await getMeta("account")).toEqual({ id: 2, username: "bob", role: "user" });
  });
});

describe("offline copies (data-model.md 'Offline copy', R10, FR-021)", () => {
  const copy = (path: string, text = "t", etag = '"e"') => ({
    accountKey: ALICE,
    path,
    dir: path.slice(0, path.lastIndexOf("/")) || "/",
    name: path.slice(path.lastIndexOf("/") + 1),
    text,
    meta: META,
    etag,
  });

  it("stores the UTF-8 size and when it was opened", async () => {
    setEnv({ now: () => 1234 });
    await putOfflineCopy(copy("/n/é.txt", "héllo"));
    expect(await getOfflineCopy(ALICE, "/n/é.txt")).toMatchObject({ text: "héllo", size: 6, openedAt: 1234, etag: '"e"' });
    expect(await getOfflineCopy(BOB, "/n/é.txt")).toBeNull();
  });

  it("keeps at most 50 copies, dropping the least recently opened", async () => {
    let t = 0;
    setEnv({ now: () => ++t });
    for (let i = 0; i < 51; i++) await putOfflineCopy(copy(`/n/${i}.txt`));
    expect(await getOfflineCopy(ALICE, "/n/0.txt")).toBeNull();
    expect(await getOfflineCopy(ALICE, "/n/1.txt")).not.toBeNull();
    expect(await getOfflineCopy(ALICE, "/n/50.txt")).not.toBeNull();
    expect(await listAvailableOffline(ALICE)).toHaveLength(50);
  });

  it("keeps at most 50,000,000 bytes, dropping the oldest first", async () => {
    let t = 0;
    setEnv({ now: () => ++t });
    const big = "x".repeat(4_600_000);
    for (let i = 0; i < 11; i++) await putOfflineCopy(copy(`/big/${i}.txt`, big + i));
    expect(await getOfflineCopy(ALICE, "/big/0.txt")).toBeNull();
    expect(await getOfflineCopy(ALICE, "/big/10.txt")).not.toBeNull();
    const total = (await listAvailableOffline(ALICE)).length;
    expect(total).toBe(10);
  });

  it("never drops pending saves to make room", async () => {
    let t = 0;
    setEnv({ now: () => ++t });
    await putPendingSave(input(), 0);
    for (let i = 0; i < 60; i++) await putOfflineCopy(copy(`/n/${i}.txt`));
    expect(await getPendingSave(ALICE, "/Notes/a.txt")).not.toBeNull();
  });

  it("a failing write is ignored", async () => {
    setEnv({ indexedDB: null });
    closeDb();
    await expect(putOfflineCopy(copy("/n/a.txt"))).resolves.toBeUndefined();
  });

  it("lists copies and pending saves together, newest first, without duplicates", async () => {
    let t = 0;
    setEnv({ now: () => (t += 10) });
    await putOfflineCopy(copy("/Notes/a.txt")); // 10
    await putOfflineCopy(copy("/n/b.txt")); // 20
    await putPendingSave(input(), 0); // /Notes/a.txt saved at 30
    await putPendingSave(input({ path: "/n/c.txt", dir: "/n", name: "c.txt" }), 0); // 40
    const list = await listAvailableOffline(ALICE);
    expect(list.map((e) => [e.path, e.pending])).toEqual([
      ["/n/c.txt", true],
      ["/Notes/a.txt", true],
      ["/n/b.txt", false],
    ]);
    expect(await listAvailableOffline(BOB)).toEqual([]);
  });
});

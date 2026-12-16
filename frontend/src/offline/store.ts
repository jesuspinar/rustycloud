import type { ConflictKind } from "@/hooks/use-text-document";
import { MAX_EDITABLE_BYTES } from "@/lib/editable";
import { encodeText, type TextMeta } from "@/lib/text-codec";
import { notify } from "./channel";
import { getAllByIndex, req, tx } from "./db";
import { env } from "./env";

/**
 * Pending saves, offline copies and small markers kept on this device (spec 007 data-model.md).
 * Every read is filtered by account key, so one account never sees another's records (FR-025).
 * File text is only ever stored here, never in other browser storage (contract §3).
 */

/** Why a pending save is still on the device (data-model.md "Pending save.reason"). */
export type PendingReason = "offline" | "sign-in" | "storage-limit" | "disk-full" | "error";

/** data-model.md "Pending save". */
export interface PendingSave {
  accountKey: string;
  path: string;
  dir: string;
  name: string;
  text: string;
  meta: TextMeta;
  baseEtag: string;
  revision: number;
  savedAt: number;
  status: "waiting" | "conflict";
  reason: PendingReason | null;
  message: string | null;
  conflict: ConflictKind | null;
  latestEtag: string | null;
  copyName: string | null;
  nextAttemptAt: number | null;
  /** Consecutive backed-off attempts (storage limit, disk full, other errors; research R12). */
  attempts: number;
}

/** What the editor hands over for an offline save. */
export type PendingInput = Pick<PendingSave, "accountKey" | "path" | "dir" | "name" | "text" | "meta" | "baseEtag">;

export type PutPendingResult =
  | { ok: true; record: PendingSave }
  | { ok: false; reason: "local-conflict" | "too-large" | "quota" | "unavailable" };

/** data-model.md "Offline copy". */
export interface OfflineCopy {
  accountKey: string;
  path: string;
  dir: string;
  name: string;
  text: string;
  meta: TextMeta;
  etag: string;
  size: number;
  openedAt: number;
}

/** data-model.md "meta records.account". */
export interface RememberedAccount {
  id: number;
  username: string;
  role: string;
}

/** data-model.md "Account key.accountKey". */
export function accountKey(me: { id: number; username: string }): string {
  return `${me.id}:${me.username}`;
}

const isQuotaError = (err: unknown) => err instanceof DOMException && (err.name === "QuotaExceededError" || err.code === 22);

// ---------------------------------------------------------------------------------------------
// meta

export async function getMeta<T = unknown>(key: string): Promise<T | undefined> {
  return tx(["meta"], "readonly", (t) => req(t.objectStore("meta").get(key)) as Promise<T | undefined>);
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await tx(["meta"], "readwrite", (t) => req(t.objectStore("meta").put(value, key)));
}

export async function deleteMeta(key: string): Promise<void> {
  await tx(["meta"], "readwrite", (t) => req(t.objectStore("meta").delete(key)));
}

// ---------------------------------------------------------------------------------------------
// pending saves

export async function getPendingSave(account: string, path: string): Promise<PendingSave | null> {
  const rec = await tx(["pending"], "readonly", (t) => req(t.objectStore("pending").get([account, path])) as Promise<PendingSave | undefined>);
  return rec ?? null;
}

/** The account's pending saves, newest first. */
export async function listPendingSaves(account: string): Promise<PendingSave[]> {
  const all = await tx(["pending"], "readonly", (t) => getAllByIndex<PendingSave>(t, "pending", "byAccount", account));
  return all.sort((a, b) => b.savedAt - a.savedAt);
}

/**
 * Keeps an offline save (FR-001, FR-005). `baseRevision` is the pending revision the editor's
 * text is based on (0: the stored version). The write succeeds only if that is still the
 * current revision, in one transaction, so two tabs can never silently replace each other's
 * text (data-model.md "Pending save.revision").
 */
export async function putPendingSave(input: PendingInput, baseRevision: number): Promise<PutPendingResult> {
  if (encodeText(input.text, input.meta).length > MAX_EDITABLE_BYTES) return { ok: false, reason: "too-large" };
  const attempt = () =>
    tx(["pending"], "readwrite", async (t): Promise<PutPendingResult> => {
      const store = t.objectStore("pending");
      const current = (await req(store.get([input.accountKey, input.path]))) as PendingSave | undefined;
      const currentRevision = current?.revision ?? 0;
      if (currentRevision !== baseRevision) return { ok: false, reason: "local-conflict" };
      const record: PendingSave = {
        ...input,
        // A newer save of a chain keeps the stored version the chain started from.
        baseEtag: current ? current.baseEtag : input.baseEtag,
        revision: currentRevision + 1,
        savedAt: env().now(),
        status: "waiting",
        reason: "offline",
        message: null,
        conflict: null,
        latestEtag: null,
        copyName: null,
        nextAttemptAt: null,
        attempts: 0,
      };
      await req(store.put(record));
      return { ok: true, record };
    });
  let result: PutPendingResult;
  try {
    result = await attempt();
  } catch (err) {
    if (!isQuotaError(err)) return { ok: false, reason: "unavailable" };
    // Offline copies are only a cache: make room with them, then try once more (research R11).
    try {
      await deleteCopies(input.accountKey);
      result = await attempt();
    } catch (again) {
      return { ok: false, reason: isQuotaError(again) ? "quota" : "unavailable" };
    }
  }
  if (result.ok) notify({ type: "changed", accountKey: input.accountKey, path: input.path });
  return result;
}

/**
 * Changes fields of a pending save, but only while it is still `revision`: a newer save made
 * meanwhile always wins. Resolves with what happened.
 */
export async function updatePendingSave(
  account: string,
  path: string,
  revision: number,
  patch: Partial<Omit<PendingSave, "accountKey" | "path" | "revision" | "text">>,
): Promise<"ok" | "stale" | "missing"> {
  const outcome = await tx(["pending"], "readwrite", async (t) => {
    const store = t.objectStore("pending");
    const current = (await req(store.get([account, path]))) as PendingSave | undefined;
    if (!current) return "missing" as const;
    if (current.revision !== revision) return "stale" as const;
    await req(store.put({ ...current, ...patch }));
    return "ok" as const;
  });
  if (outcome === "ok") notify({ type: "changed", accountKey: account, path });
  return outcome;
}

/**
 * The pending save `revision` reached the server as `etag` (research R6 step 4). If no newer
 * save was made meanwhile, the record is removed; otherwise the newer save is now based on the
 * uploaded version and stays pending.
 */
export async function settleUploaded(account: string, path: string, revision: number, etag: string): Promise<"deleted" | "rebased" | "missing"> {
  const outcome = await tx(["pending"], "readwrite", async (t) => {
    const store = t.objectStore("pending");
    const current = (await req(store.get([account, path]))) as PendingSave | undefined;
    if (!current) return "missing" as const;
    if (current.revision === revision) {
      await req(store.delete([account, path]));
      return "deleted" as const;
    }
    await req(
      store.put({
        ...current,
        baseEtag: etag,
        status: "waiting",
        conflict: null,
        latestEtag: null,
        copyName: null,
        nextAttemptAt: null,
        attempts: 0,
      } satisfies PendingSave),
    );
    return "rebased" as const;
  });
  notify({ type: "uploaded", accountKey: account, path, revision, etag });
  return outcome;
}

/** Removes a pending save (only `revision`, when given). Resolves `true` if it was removed. */
export async function deletePendingSave(account: string, path: string, revision?: number): Promise<boolean> {
  const removed = await tx(["pending"], "readwrite", async (t) => {
    const store = t.objectStore("pending");
    const current = (await req(store.get([account, path]))) as PendingSave | undefined;
    if (!current || (revision !== undefined && current.revision !== revision)) return false;
    await req(store.delete([account, path]));
    return true;
  });
  if (removed) notify({ type: "changed", accountKey: account, path });
  return removed;
}

// ---------------------------------------------------------------------------------------------
// account

async function deleteCopies(account: string) {
  await tx(["copies"], "readwrite", async (t) => {
    const store = t.objectStore("copies");
    const keys = await req(store.index("byAccount").getAllKeys(account));
    for (const k of keys) await req(store.delete(k));
  });
}

/**
 * Removes everything this device keeps for `account`: pending saves, offline copies, its
 * one-time notice flag, and the remembered account if it is this one (FR-020, FR-027, R9).
 */
export async function wipeAccount(account: string): Promise<void> {
  const paths = await tx(["pending", "copies", "meta"], "readwrite", async (t) => {
    const removed: string[] = [];
    for (const name of ["pending", "copies"] as const) {
      const store = t.objectStore(name);
      const records = (await req(store.index("byAccount").getAll(account))) as { path: string }[];
      for (const r of records) {
        await req(store.delete([account, r.path]));
        if (name === "pending") removed.push(r.path);
      }
    }
    const meta = t.objectStore("meta");
    await req(meta.delete(`notice:${account}`));
    const remembered = (await req(meta.get("account"))) as RememberedAccount | undefined;
    if (remembered && accountKey(remembered) === account) await req(meta.delete("account"));
    return removed;
  });
  for (const path of paths) notify({ type: "changed", accountKey: account, path });
}

// ---------------------------------------------------------------------------------------------
// offline copies (data-model.md "Offline copy", research R10, FR-021)

/** At most this many offline copies per account. */
export const MAX_COPIES = 50;
/** At most this many bytes (UTF-8) of offline copies per account. */
export const MAX_COPY_BYTES = 50_000_000;

export type CopyInput = Pick<OfflineCopy, "accountKey" | "path" | "dir" | "name" | "text" | "meta" | "etag">;

const utf8Length = (text: string) => new TextEncoder().encode(text).length;

/**
 * Keeps the text as last loaded from or saved to the server, so the file can be opened while
 * offline. The least recently opened copies go first once the account passes 50 files or 50 MB;
 * pending saves live in their own store and are never touched. A failed write is ignored: this
 * is only a cache.
 */
export async function putOfflineCopy(input: CopyInput): Promise<void> {
  try {
    await tx(["copies"], "readwrite", async (t) => {
      const store = t.objectStore("copies");
      const record: OfflineCopy = { ...input, size: utf8Length(input.text), openedAt: env().now() };
      await req(store.put(record));
      const range = IDBKeyRange.bound([input.accountKey, -Infinity], [input.accountKey, Infinity]);
      // Newest first: keep while within both limits, then drop the rest.
      const all = ((await req(store.index("byAccountOpened").getAll(range))) as OfflineCopy[]).reverse();
      let count = 0;
      let bytes = 0;
      for (const c of all) {
        count++;
        bytes += c.size;
        if (count > MAX_COPIES || bytes > MAX_COPY_BYTES) await req(store.delete([c.accountKey, c.path]));
      }
    });
  } catch {
    // Only a cache.
  }
}

export async function getOfflineCopy(account: string, path: string): Promise<OfflineCopy | null> {
  const rec = await tx(["copies"], "readonly", (t) => req(t.objectStore("copies").get([account, path])) as Promise<OfflineCopy | undefined>);
  return rec ?? null;
}

/** One file that can be opened offline (contract §5 "Files page while offline"). */
export interface AvailableOffline {
  path: string;
  dir: string;
  name: string;
  /** When it was last opened (copy) or saved (pending save). */
  at: number;
  /** It has a save that is not uploaded yet. */
  pending: boolean;
}

/** The account's offline copies and pending saves, as one list without duplicates, newest first. */
export async function listAvailableOffline(account: string): Promise<AvailableOffline[]> {
  const [copies, pending] = await tx(["copies", "pending"], "readonly", async (t) => [
    await getAllByIndex<OfflineCopy>(t, "copies", "byAccount", account),
    await getAllByIndex<PendingSave>(t, "pending", "byAccount", account),
  ] as const);
  const byPath = new Map<string, AvailableOffline>();
  for (const c of copies) byPath.set(c.path, { path: c.path, dir: c.dir, name: c.name, at: c.openedAt, pending: false });
  for (const p of pending) {
    const prev = byPath.get(p.path);
    byPath.set(p.path, { path: p.path, dir: p.dir, name: p.name, at: Math.max(prev?.at ?? 0, p.savedAt), pending: true });
  }
  return [...byPath.values()].sort((a, b) => b.at - a.at);
}

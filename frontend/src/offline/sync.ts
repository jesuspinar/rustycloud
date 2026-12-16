import { contentUrl, encodePath, errorFrom } from "@/api/client";
import type { Entry, Me } from "@/api/types";
import type { ConflictKind } from "@/hooks/use-text-document";
import { encodeText } from "@/lib/text-codec";
import { classify, reportFetchOutcome } from "./connection";
import { env } from "./env";
import {
  accountKey as keyOf,
  listPendingSaves,
  putOfflineCopy,
  settleUploaded,
  updatePendingSave,
  type PendingReason,
  type PendingSave,
} from "./store";

/**
 * Uploads pending saves (spec 007 research R6, R12, contract §4). Every write is the existing
 * conditional `PUT … If-Match`, so nothing newer is ever overwritten. A 412 is looked into by
 * comparing bytes: identical means an earlier attempt landed and only its response was lost,
 * so each save is applied exactly once without any help from the server.
 */

export type SyncEvent =
  | { type: "pass-start" }
  | { type: "pass-end" }
  | { type: "uploaded"; accountKey: string; path: string; name: string; dir: string; revision: number; etag: string; text: string; meta: PendingSave["meta"] }
  | { type: "conflict"; accountKey: string; path: string; name: string; kind: ConflictKind }
  | { type: "copied"; accountKey: string; path: string; copyPath: string; name: string; etag: string; text: string; meta: PendingSave["meta"] };

/** Waits before retrying a save the server refused for a reason that may last (R12). */
export const BACKOFF_MS = [1, 2, 4, 8, 15].map((m) => m * 60_000);

type Step = "next" | "stop";

const listeners = new Set<(e: SyncEvent) => void>();
let running: Promise<void> | null = null;

/** Calls `fn` for each event of this tab's passes; returns the unsubscribe function. */
export function onSyncEvent(fn: (e: SyncEvent) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Tells this tab's listeners (also used by `resolve.ts`). */
export function emit(e: SyncEvent) {
  for (const fn of [...listeners]) {
    try {
      fn(e);
    } catch {
      // A failing listener must not break uploading.
    }
  }
}

/**
 * Uploads the account's waiting saves whose time has come. One pass at a time per tab; across
 * tabs, Web Locks (where available) keep it to one, and correctness never depends on it (R7).
 */
export function runPass(account: string, options: { force?: boolean } = {}): Promise<void> {
  if (running) return options.force ? running.then(() => runPass(account, options)) : running;
  const p = (async () => {
    emit({ type: "pass-start" });
    try {
      const locks = env().locks;
      if (locks) {
        await locks.request("rustycloud-upload", { ifAvailable: true }, async (lock) => {
          if (lock) await pass(account, options.force ?? false);
        });
      } else {
        await pass(account, options.force ?? false);
      }
    } catch {
      // Storage or network trouble: the records stay as they are and the next pass retries.
    } finally {
      emit({ type: "pass-end" });
    }
  })();
  running = p;
  void p.finally(() => {
    if (running === p) running = null;
  });
  return p;
}

/** One pass. `force` (the person's "Try again now") also retries saves that are backing off. */
async function pass(account: string, force: boolean) {
  const now = env().now();
  const due = (await listPendingSaves(account)).filter((r) => r.status === "waiting" && (force || r.nextAttemptAt === null || r.nextAttemptAt <= now));
  if (due.length === 0) return;
  const who = await checkAccount(account);
  if (who === "sign-in") return markSignIn(due);
  if (who !== "ok") return;
  // Oldest first, so saves reach the server in the order they were made.
  for (const rec of due.reverse()) {
    if ((await upload(rec)) === "stop") break;
  }
}

/** The session must belong to the account that made the saves (FR-025, FR-029). */
async function checkAccount(account: string): Promise<"ok" | "offline" | "sign-in" | "other"> {
  let res: Response;
  try {
    res = await fetch("/api/v1/me", { credentials: "same-origin" });
  } catch (err) {
    reportFetchOutcome(err);
    return "offline";
  }
  reportFetchOutcome(res);
  if (classify(res) === "gateway") return "offline";
  if (res.status === 401) return "sign-in";
  if (!res.ok) return "other";
  try {
    return keyOf((await res.json()) as Me) === account ? "ok" : "other";
  } catch {
    return "other";
  }
}

async function markSignIn(records: PendingSave[]) {
  for (const rec of records) if (rec.reason !== "sign-in") await setReason(rec, "sign-in");
}

async function setReason(rec: PendingSave, reason: PendingReason) {
  if (rec.reason === reason && rec.message === null) return;
  await updatePendingSave(rec.accountKey, rec.path, rec.revision, { reason, message: null });
}

async function backoff(rec: PendingSave, reason: PendingReason, message: string | null) {
  const attempts = rec.attempts + 1;
  const delay = BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length) - 1];
  await updatePendingSave(rec.accountKey, rec.path, rec.revision, { reason, message, attempts, nextAttemptAt: env().now() + delay });
}

export async function conflict(rec: PendingSave, kind: ConflictKind, latestEtag: string | null) {
  const outcome = await updatePendingSave(rec.accountKey, rec.path, rec.revision, {
    status: "conflict",
    conflict: kind,
    latestEtag,
    reason: null,
    message: null,
    nextAttemptAt: null,
  });
  if (outcome === "ok") emit({ type: "conflict", accountKey: rec.accountKey, path: rec.path, name: rec.name, kind });
}

export async function uploaded(rec: PendingSave, etag: string) {
  await settleUploaded(rec.accountKey, rec.path, rec.revision, etag);
  // The uploaded text is now the stored version: keep it for offline use (FR-021).
  await putOfflineCopy({ accountKey: rec.accountKey, path: rec.path, dir: rec.dir, name: rec.name, text: rec.text, meta: rec.meta, etag });
  emit({ type: "uploaded", accountKey: rec.accountKey, path: rec.path, name: rec.name, dir: rec.dir, revision: rec.revision, etag, text: rec.text, meta: rec.meta });
}

/** The quoted ETag of a committed write: the header, else the returned Entry. */
export async function etagOf(res: Response): Promise<string> {
  const header = res.headers.get("ETag");
  if (header) return header;
  try {
    const entry = (await res.json()) as Entry;
    return entry.etag ? `"${entry.etag}"` : "";
  } catch {
    return "";
  }
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Sends one save (research R6 steps 1–4). */
async function upload(rec: PendingSave): Promise<Step> {
  const body = encodeText(rec.text, rec.meta);
  let res: Response;
  try {
    res = await fetch(contentUrl(rec.path), {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/octet-stream", "If-Match": rec.baseEtag },
      body: body as BodyInit,
    });
  } catch (err) {
    reportFetchOutcome(err);
    await setReason(rec, "offline");
    return "stop";
  }
  reportFetchOutcome(res);
  if (classify(res) === "gateway") {
    await setReason(rec, "offline");
    return "stop";
  }
  if (res.ok) {
    await uploaded(rec, await etagOf(res));
    return "next";
  }
  if (res.status === 412) return verify(rec, body);
  if (res.status === 401) {
    await markSignIn(await listPendingSaves(rec.accountKey).then((all) => all.filter((r) => r.status === "waiting")));
    return "stop";
  }
  const err = await errorFrom(res);
  if (res.status === 413 || err.code === "quota_exceeded") await backoff(rec, "storage-limit", err.message);
  else if (res.status === 507 || err.code === "insufficient_storage") await backoff(rec, "disk-full", null);
  else await backoff(rec, "error", err.message);
  return "next";
}

/**
 * After a 412: has this very text already been stored (a lost response), or did someone else
 * change, delete or move the file, or remove its folder? (R6 step 3.)
 */
export async function verify(rec: PendingSave, body: Uint8Array): Promise<Step> {
  let res: Response;
  try {
    res = await fetch(contentUrl(rec.path), { credentials: "same-origin", cache: "no-store" });
  } catch (err) {
    reportFetchOutcome(err);
    await setReason(rec, "offline");
    return "stop";
  }
  reportFetchOutcome(res);
  if (classify(res) === "gateway") {
    await setReason(rec, "offline");
    return "stop";
  }
  if (res.status === 401) {
    await setReason(rec, "sign-in");
    return "stop";
  }
  if (res.ok) {
    const stored = new Uint8Array(await res.arrayBuffer());
    const etag = res.headers.get("ETag") ?? "";
    if (sameBytes(stored, body)) await uploaded(rec, etag);
    else await conflict(rec, "changed", etag);
    return "next";
  }
  if (res.status === 404) {
    let tree: Response;
    try {
      tree = await fetch(`/api/v1/tree/${encodePath(rec.dir)}`, { credentials: "same-origin" });
    } catch (err) {
      reportFetchOutcome(err);
      await setReason(rec, "offline");
      return "stop";
    }
    reportFetchOutcome(tree);
    if (tree.status === 404) await conflict(rec, "folder-gone", null);
    else if (tree.ok) await conflict(rec, "deleted", null);
    else await backoff(rec, "error", (await errorFrom(tree)).message);
    return "next";
  }
  await backoff(rec, "error", (await errorFrom(res)).message);
  return "next";
}

/** Resolves once no pass of this tab is running. */
export function passFinished(): Promise<void> {
  return running ?? Promise.resolve();
}

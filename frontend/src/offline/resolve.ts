import { contentUrl, encodePath, errorFrom } from "@/api/client";
import type { Entry } from "@/api/types";
import { encodeText } from "@/lib/text-codec";
import { classify, reportFetchOutcome } from "./connection";
import { downloadText } from "./download";
import { env } from "./env";
import { deletePendingSave, listPendingSaves, putOfflineCopy, updatePendingSave, type PendingSave } from "./store";
import { conflict, emit, etagOf, passFinished, sameBytes, uploaded, verify } from "./sync";

/**
 * Resolving a pending save in conflict (spec 007 Story 2, FR-015, FR-016, research R6). Kept apart
 * from `sync.ts` because only the editor and the pending list use it, and both are loaded on
 * demand.
 */

export type ResolveResult =
  | { ok: true; name: string; path: string; etag: string }
  | { ok: false; reason: "offline" | "sign-in" | "conflict" | "folder-gone" | "missing" | "error"; message?: string };

/** Runs `fn` while no pass or other resolution of this browser is writing (waits for its turn). */
async function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const locks = env().locks;
  if (locks) return locks.request("rustycloud-upload", {}, fn);
  const before = queue;
  let release!: () => void;
  queue = new Promise<void>((r) => (release = r));
  try {
    await before;
    await passFinished();
    return await fn();
  } finally {
    release();
  }
}
let queue: Promise<void> = Promise.resolve();

async function current(account: string, path: string): Promise<PendingSave | null> {
  const all = await listPendingSaves(account);
  return all.find((r) => r.path === path) ?? null;
}

const failure = (reason: Extract<ResolveResult, { ok: false }>["reason"], message?: string): ResolveResult => ({ ok: false, reason, message });

/** Overwrites the newer stored version the conflict check found, and only that one. */
export function replacePending(account: string, path: string): Promise<ResolveResult> {
  return exclusive(async () => {
    const rec = await current(account, path);
    if (!rec) return failure("missing");
    if (rec.status !== "conflict" || rec.conflict !== "changed" || !rec.latestEtag) return failure("conflict");
    const body = encodeText(rec.text, rec.meta);
    let res: Response;
    try {
      res = await fetch(contentUrl(rec.path), {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/octet-stream", "If-Match": rec.latestEtag },
        body: body as BodyInit,
      });
    } catch (err) {
      reportFetchOutcome(err);
      return failure("offline");
    }
    reportFetchOutcome(res);
    if (classify(res) === "gateway") return failure("offline");
    if (res.ok) {
      const etag = await etagOf(res);
      await uploaded(rec, etag);
      return { ok: true, name: rec.name, path: rec.path, etag };
    }
    if (res.status === 401) return failure("sign-in");
    if (res.status === 412) {
      // Same bytes stored: an earlier Replace landed. Otherwise it changed again: a new conflict.
      const step = await verify(rec, body);
      if (step === "stop") return failure("offline");
      const after = await current(account, path);
      if (!after) return { ok: true, name: rec.name, path: rec.path, etag: "" };
      return failure(after.status === "conflict" && after.conflict === "folder-gone" ? "folder-gone" : "conflict");
    }
    return failure("error", (await errorFrom(res)).message);
  });
}

function splitName(name: string): [string, string] {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
}

/** The first of `name`, `name (1).ext`, `name (2).ext`, … not in `taken` (feature 001 "keep both"). */
export function freeName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  const [stem, ext] = splitName(name);
  for (let n = 1; ; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

const joinDir = (dir: string, name: string) => (dir === "/" ? `/${name}` : `${dir}/${name}`);

/**
 * Saves the pending text as a new file in the original folder. The name is chosen from the
 * folder listing and stored in the record before sending (`?conflict=fail`), so a retry after a
 * lost response finds its own copy instead of making a second one.
 */
export function saveAsCopyPending(account: string, path: string): Promise<ResolveResult> {
  return exclusive(async () => {
    let rec = await current(account, path);
    if (!rec) return failure("missing");
    if (rec.conflict === "folder-gone") return failure("folder-gone");
    const body = encodeText(rec.text, rec.meta);
    for (let attempt = 0; attempt < 20; attempt++) {
      if (rec.copyName === null) {
        let list: Response;
        try {
          list = await fetch(`/api/v1/tree/${encodePath(rec.dir)}`, { credentials: "same-origin" });
        } catch (err) {
          reportFetchOutcome(err);
          return failure("offline");
        }
        reportFetchOutcome(list);
        if (classify(list) === "gateway") return failure("offline");
        if (list.status === 401) return failure("sign-in");
        if (list.status === 404) {
          await conflict(rec, "folder-gone", null);
          return failure("folder-gone");
        }
        if (!list.ok) return failure("error", (await errorFrom(list)).message);
        const listing = (await list.json()) as { entries?: Entry[] };
        const taken = new Set((listing.entries ?? []).map((e) => e.name));
        const copyName = freeName(rec.name, taken);
        await updatePendingSave(account, path, rec.revision, { copyName });
        rec = { ...rec, copyName };
      }
      const copyPath = joinDir(rec.dir, rec.copyName!);
      let res: Response;
      try {
        res = await fetch(`${contentUrl(copyPath)}?conflict=fail`, {
          method: "PUT",
          credentials: "same-origin",
          headers: { "Content-Type": "application/octet-stream" },
          body: body as BodyInit,
        });
      } catch (err) {
        reportFetchOutcome(err);
        return failure("offline");
      }
      reportFetchOutcome(res);
      if (classify(res) === "gateway") return failure("offline");
      if (res.ok) return copied(rec, copyPath, await etagOf(res));
      if (res.status === 401) return failure("sign-in");
      if (res.status === 404) {
        await conflict(rec, "folder-gone", null);
        return failure("folder-gone");
      }
      if (res.status === 409) {
        // Taken: by our own earlier attempt (same bytes), or by someone else (next name).
        let existing: Response;
        try {
          existing = await fetch(contentUrl(copyPath), { credentials: "same-origin", cache: "no-store" });
        } catch (err) {
          reportFetchOutcome(err);
          return failure("offline");
        }
        if (existing.ok && sameBytes(new Uint8Array(await existing.arrayBuffer()), body)) {
          return copied(rec, copyPath, existing.headers.get("ETag") ?? "");
        }
        await updatePendingSave(account, path, rec.revision, { copyName: null });
        rec = { ...rec, copyName: null };
        continue;
      }
      return failure("error", (await errorFrom(res)).message);
    }
    return failure("error", "No free name was found for the copy.");
  });
}

async function copied(rec: PendingSave, copyPath: string, etag: string): Promise<ResolveResult> {
  await deletePendingSave(rec.accountKey, rec.path, rec.revision);
  const name = copyPath.slice(copyPath.lastIndexOf("/") + 1);
  await putOfflineCopy({ accountKey: rec.accountKey, path: copyPath, dir: rec.dir, name, text: rec.text, meta: rec.meta, etag });
  emit({ type: "copied", accountKey: rec.accountKey, path: rec.path, copyPath, name, etag, text: rec.text, meta: rec.meta });
  return { ok: true, name, path: copyPath, etag };
}

/** Removes the pending save from this device (after the person confirmed). */
export async function discardPending(account: string, path: string): Promise<boolean> {
  return deletePendingSave(account, path);
}

/** Saves the pending text to the device's downloads, encoded like a save (FR-019). */
export async function downloadPending(account: string, path: string): Promise<boolean> {
  const rec = await current(account, path);
  if (!rec) return false;
  downloadText(rec.name, rec.text, rec.meta);
  return true;
}

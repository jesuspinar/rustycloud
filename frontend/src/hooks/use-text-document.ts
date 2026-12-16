import { useCallback, useEffect, useRef, useState } from "react";
import { contentUrl, encodePath, errorFrom, notifyUnauthorized, reportFetchOutcome } from "@/api/client";
import type { Entry, Listing, Me } from "@/api/types";
import { MAX_EDITABLE_BYTES } from "@/lib/editable";
import { decodeText, encodeText, type TextMeta } from "@/lib/text-codec";
import { subscribe } from "@/offline/channel";
import { classify, connectionState } from "@/offline/connection";
import { accountKey as keyOf, getOfflineCopy, getPendingSave, putOfflineCopy, putPendingSave, type PendingSave } from "@/offline/store";

/** Why the editor shows a message instead of text (contract §4; spec 007 adds `not-offline`). */
export type Unavailable = "too-large" | "not-text" | "gone" | "failed" | "not-offline";

/** Why a save did not land (research R5, contract §4; spec 007 adds `too-large`). */
export type SaveErrorReason = "network" | "quota" | "disk" | "signed-out" | "other-account" | "too-large" | "other";

/** Why a save was refused as stale (research R6). */
export type ConflictKind = "changed" | "deleted" | "folder-gone";

/** data-model.md "Editor state". */
export type DocState =
  | { status: "loading" }
  | { status: "unavailable"; reason: Unavailable; message?: string }
  | { status: "ready" }
  | { status: "saving" }
  | { status: "checking" }
  | { status: "conflict"; kind: ConflictKind }
  | { status: "saving-copy" }
  | { status: "save-error"; reason: SaveErrorReason; message: string }
  // Spec 007 (data-model.md "Editor additions"): the text is kept on this device until it uploads.
  | { status: "pending" }
  | { status: "pending-conflict"; kind: ConflictKind }
  | { status: "local-conflict" };

/** Where the editor's text came from (spec 007 data-model.md "Editor additions.source"). */
export type TextSource = "server" | "pending" | "copy";

/** What a save did: reached the server, was kept on this device, or did neither. */
export type SaveOutcome = "saved" | "pending" | null;

/** data-model.md "Loaded document". */
export interface LoadedDocument {
  path: string;
  /** Who opened the file (research R8): a retried save checks it is still them. */
  ownerId: number | null;
  /** The quoted `ETag` of the version the text is based on. */
  etag: string;
  meta: TextMeta;
  /** The text as loaded or last saved, `\n` line endings only. */
  baseline: string;
  /** Changes on every (re)load, so the text field can start over from `baseline`. */
  generation: number;
  /** Spec 007 "Editor additions.source". */
  source: TextSource;
  /** The pending revision the text is based on; 0 for the stored version ("Editor additions.baseRevision"). */
  baseRevision: number;
  /** For text from an offline copy: when it was last loaded from the server. */
  copiedAt?: number;
}

export interface TextDocumentOptions {
  /** The file as listed, or `null` when it is not in the folder. */
  entry: Entry | null;
  /** The folder the file is in, listed again to find out why a save was refused. */
  dir: string;
  /** The signed-in account when the file was opened. */
  owner: Pick<Me, "id" | "username"> | null;
  /** A save landed (the page reloads its listing, FR-010). */
  onSaved: () => void;
  /** Whether the session check has finished; loading waits for it, so a pending save is found. */
  ready?: boolean;
  /** Whether the text field differs from the baseline (a newer pending save never replaces typed text). */
  isDirty?: () => boolean;
  /** A pending save of this text reached the server (spec 007 FR-012). */
  onPendingUploaded?: () => void;
  /** A save was kept on this device (spec 007): start uploading if possible. */
  onPending?: () => void;
  /** Why the file cannot be opened when `entry` is `null` (spec 007: `not-offline` while offline). */
  missingReason?: Unavailable;
}

const MESSAGES = {
  network: "The connection was lost. Your text is still here. Try saving again.",
  quota: "Free some space or empty the trash, then save again.",
  disk: "The server is out of disk space. Ask the administrator to free some space.",
  signedOut: "Your session ended. Sign in again in a new tab, then come back and save.",
  tooLarge: "This file is now larger than 5 MB and can't be kept on this device. Keep the page open and save again when you're back online.",
} as const;

class SaveFailed extends Error {
  constructor(readonly next: DocState) {
    super("save failed");
  }
}

/**
 * Loads one text file and saves it back (spec 006 FR-008–FR-017, research R3, R5, R6, R8).
 * Requests use `fetch` directly, not `api`, so a 401 while saving never sends the page to the
 * sign-in screen and discards the text. Every write is conditional: a normal save and Replace
 * send `If-Match`; Save as copy asks the server for a new name. Nothing ever overwrites a
 * version the person has not been told about.
 */
export function useTextDocument({ entry, dir, owner, onSaved, ready = true, isDirty, onPendingUploaded, onPending, missingReason = "gone" }: TextDocumentOptions) {
  const [first] = useState(() => ({
    path: entry?.path ?? null,
    tooLarge: entry !== null && (entry.size ?? 0) > MAX_EDITABLE_BYTES,
  }));
  const [state, setState] = useState<DocState>(() =>
    first.path === null ? { status: "unavailable", reason: missingReason } : first.tooLarge ? { status: "unavailable", reason: "too-large" } : { status: "loading" },
  );
  const [doc, setDoc] = useState<LoadedDocument | null>(null);
  const [loadKey, setLoadKey] = useState(0);
  const docRef = useRef<LoadedDocument | null>(null);
  const ownerRef = useRef(owner);
  const onSavedRef = useRef(onSaved);
  const isDirtyRef = useRef(isDirty);
  const onPendingUploadedRef = useRef(onPendingUploaded);
  const onPendingRef = useRef(onPending);
  const stateRef = useRef(state);
  const busy = useRef(false);
  /** The ETag of the newer version a conflict check found, for Replace (research R6). */
  const latestEtag = useRef<string | null>(null);
  /** A 401 happened: check the account before writing again (research R8). */
  const checkAccount = useRef(false);

  useEffect(() => {
    onSavedRef.current = onSaved;
    isDirtyRef.current = isDirty;
    onPendingUploadedRef.current = onPendingUploaded;
    onPendingRef.current = onPending;
    stateRef.current = state;
    // The account that opened the file: the first one known (the session may still be loading).
    if (ownerRef.current === null && owner !== null) ownerRef.current = owner;
  });
  const account = owner ? keyOf(owner) : null;

  const commit = useCallback((next: LoadedDocument) => {
    docRef.current = next;
    setDoc(next);
  }, []);

  // Loads the file: once when opened, and again on "Discard and reload". A refreshed listing
  // (a new etag after our own save) never reloads over the person's text.
  useEffect(() => {
    const path = docRef.current?.path ?? first.path;
    if (path === null || first.tooLarge || !ready) return;
    const controller = new AbortController();
    const fail = (next: DocState) => {
      if (!controller.signal.aborted) setState(next);
    };
    void (async () => {
      setState({ status: "loading" });
      // A save kept on this device wins over the stored version (spec 007 FR-006).
      const key = ownerRef.current ? keyOf(ownerRef.current) : null;
      const pending = key ? await getPendingSave(key, path).catch(() => null) : null;
      if (controller.signal.aborted) return;
      if (pending) {
        commit(fromPending(path, ownerRef.current?.id ?? null, pending, (docRef.current?.generation ?? 0) + 1));
        latestEtag.current = null;
        setState(pendingState(pending));
        return;
      }
      // Offline: the copy kept the last time the file was opened, if any (spec 007 FR-022).
      // Online, the copy is never read, so it can never hide a newer version.
      const fromCopy = async (): Promise<boolean> => {
        const copy = key ? await getOfflineCopy(key, path).catch(() => null) : null;
        if (controller.signal.aborted || !copy) return false;
        commit({
          path,
          ownerId: ownerRef.current?.id ?? null,
          etag: copy.etag,
          meta: copy.meta,
          baseline: copy.text,
          generation: (docRef.current?.generation ?? 0) + 1,
          source: "copy",
          baseRevision: 0,
          copiedAt: copy.openedAt,
        });
        latestEtag.current = null;
        setState({ status: "ready" });
        return true;
      };
      if (connectionState() === "offline") {
        if (!(await fromCopy())) fail({ status: "unavailable", reason: "not-offline" });
        return;
      }
      let res: Response;
      let bytes: Uint8Array;
      try {
        res = await fetch(contentUrl(path), { credentials: "same-origin", signal: controller.signal });
        reportFetchOutcome(res);
        if (res.status === 404) return fail({ status: "unavailable", reason: "gone" });
        if (res.status === 401) {
          // Nothing typed yet (or just discarded): the usual sign-in redirect is safe.
          notifyUnauthorized();
          return fail({ status: "unavailable", reason: "failed", message: "Your session ended." });
        }
        if (!res.ok) return fail({ status: "unavailable", reason: "failed", message: (await errorFrom(res)).message });
        bytes = new Uint8Array(await res.arrayBuffer());
      } catch (err) {
        if (controller.signal.aborted) return;
        reportFetchOutcome(err);
        if (await fromCopy()) return;
        return fail({ status: "unavailable", reason: "failed", message: "Cannot reach the server." });
      }
      if (controller.signal.aborted) return;
      // The listing's size may be stale: check the bytes too (data-model.md "Editable file.size").
      if (bytes.length > MAX_EDITABLE_BYTES) return fail({ status: "unavailable", reason: "too-large" });
      const decoded = decodeText(bytes);
      if (!decoded.ok) return fail({ status: "unavailable", reason: "not-text" });
      const etag = res.headers.get("ETag") ?? "";
      if (key) void keepCopy(key, path, decoded.text, decoded.meta, etag);
      commit({
        path,
        ownerId: ownerRef.current?.id ?? null,
        etag,
        meta: decoded.meta,
        baseline: decoded.text,
        generation: (docRef.current?.generation ?? 0) + 1,
        source: "server",
        baseRevision: 0,
      });
      latestEtag.current = null;
      setState({ status: "ready" });
    })();
    return () => controller.abort();
  }, [first, loadKey, commit, ready]);

  // Follows this file's pending save, whatever tab or pass changes it (spec 007 research R7, R13).
  useEffect(() => {
    if (account === null) return;
    return subscribe((m) => {
      const cur = docRef.current;
      if (!cur || m.type === "signed-out" || m.accountKey !== account || m.path !== cur.path) return;
      if (m.type === "uploaded") {
        if (cur.baseRevision !== m.revision) return;
        // The text the editor is based on is now the stored version.
        commit({ ...cur, etag: m.etag, baseRevision: 0, source: "server" });
        const s = stateRef.current.status;
        if (s === "pending" || s === "pending-conflict") setState({ status: "ready" });
        onPendingUploadedRef.current?.();
        onSavedRef.current();
        return;
      }
      if (busy.current) return;
      void getPendingSave(account, cur.path)
        .catch(() => null)
        .then((rec) => {
          const now = docRef.current;
          if (!now || now.path !== cur.path) return;
          const s = stateRef.current.status;
          if (rec && rec.revision === now.baseRevision) {
            if (s === "pending" || s === "pending-conflict") setState(pendingState(rec));
          } else if (rec && rec.revision > now.baseRevision && !isDirtyRef.current?.()) {
            // Another tab saved newer text and nothing was typed here: show it.
            commit(fromPending(now.path, now.ownerId, rec, now.generation + 1));
            setState(pendingState(rec));
          } else if (!rec && now.baseRevision > 0 && !isDirtyRef.current?.()) {
            // Discarded elsewhere: show the stored version again.
            setLoadKey((k) => k + 1);
          }
        });
    });
  }, [account, commit]);

  /**
   * Runs one write. `request` performs the PUT; on success the new version becomes the
   * baseline. Every failure becomes a state (research R5); a 412 is looked into (R6).
   * Resolves with the path of the committed file, or `null`.
   */
  const write = useCallback(
    async (
      text: string,
      during: DocState,
      request: (current: LoadedDocument) => Promise<Response>,
      onUnreachable?: () => Promise<SaveOutcome>,
    ): Promise<string | null | { kept: SaveOutcome }> => {
      const current = docRef.current;
      if (!current || busy.current) return null;
      busy.current = true;
      setState(during);
      let unreachable = false;
      try {
        await ensureSameAccount(checkAccount, ownerRef.current);
        let res: Response;
        try {
          res = await request(current);
        } catch (err) {
          reportFetchOutcome(err);
          unreachable = true;
          throw new SaveFailed({ status: "save-error", reason: "network", message: MESSAGES.network });
        }
        reportFetchOutcome(res);
        if (classify(res) === "gateway") {
          unreachable = true;
          throw new SaveFailed({ status: "save-error", reason: "network", message: MESSAGES.network });
        }
        if (res.status === 412) throw new SaveFailed(await whyStale(current.path, dir, latestEtag));
        if (!res.ok) throw new SaveFailed(await saveError(res, checkAccount));
        const saved = await savedVersion(res);
        const path = saved.path ?? current.path;
        commit({ ...current, path, etag: saved.etag, baseline: text, source: "server", baseRevision: 0 });
        if (ownerRef.current) void keepCopy(keyOf(ownerRef.current), path, text, current.meta, saved.etag);
        latestEtag.current = null;
        setState({ status: "ready" });
        onSavedRef.current();
        return path;
      } catch (err) {
        if (unreachable && onUnreachable) {
          // The server could not be reached: keep the text on this device instead (spec 007 FR-001).
          busy.current = false;
          return { kept: await onUnreachable() };
        }
        setState(err instanceof SaveFailed ? err.next : { status: "save-error", reason: "other", message: "The file could not be saved." });
        return null;
      } finally {
        busy.current = false;
      }
    },
    [commit, dir],
  );

  /** Keeps `text` on this device as a pending save (spec 007 FR-001, FR-005, FR-007). */
  const keepPending = useCallback(
    async (text: string): Promise<SaveOutcome> => {
      const current = docRef.current;
      if (!current || busy.current) return null;
      const key = ownerRef.current ? keyOf(ownerRef.current) : null;
      if (key === null) {
        setState({ status: "save-error", reason: "network", message: MESSAGES.network });
        return null;
      }
      busy.current = true;
      setState({ status: "saving" });
      try {
        const name = current.path.slice(current.path.lastIndexOf("/") + 1);
        const res = await putPendingSave({ accountKey: key, path: current.path, dir, name, text, meta: current.meta, baseEtag: current.etag }, current.baseRevision);
        if (res.ok) {
          commit({ ...current, baseline: text, baseRevision: res.record.revision, source: "pending" });
          setState({ status: "pending" });
          onPendingRef.current?.();
          return "pending";
        }
        if (res.reason === "local-conflict") setState({ status: "local-conflict" });
        else if (res.reason === "too-large") setState({ status: "save-error", reason: "too-large", message: MESSAGES.tooLarge });
        else setState({ status: "save-error", reason: "network", message: MESSAGES.network });
        return null;
      } finally {
        busy.current = false;
      }
    },
    [commit, dir],
  );

  const put = (url: string, text: string, current: LoadedDocument, ifMatch: string | null) =>
    fetch(url, {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/octet-stream", ...(ifMatch !== null ? { "If-Match": ifMatch } : {}) },
      body: encodeText(text, current.meta) as BodyInit,
    });

  /**
   * Saves over the version the text is based on (FR-009, FR-015). Offline, or when the text is
   * based on a pending save, it is kept on this device instead (spec 007 research R13).
   */
  const save = useCallback(
    async (text: string): Promise<SaveOutcome> => {
      const cur = docRef.current;
      if (!cur) return null;
      // Based on a pending save: the newer text joins it. Otherwise the server is always tried
      // first (it may be back), and only an unreachable server keeps the text on the device.
      if (cur.baseRevision > 0) return keepPending(text);
      const result = await write(text, { status: "saving" }, (c) => put(contentUrl(c.path), text, c, c.etag), () => keepPending(text));
      if (result === null) return null;
      return typeof result === "string" ? "saved" : result.kept;
    },
    [write, keepPending],
  );

  /** After a conflict: overwrites the newer version found by the check, and only that one (FR-016). */
  const replace = useCallback(
    async (text: string) => {
      const etag = latestEtag.current;
      if (etag === null) return false;
      return typeof (await write(text, { status: "saving" }, (cur) => put(contentUrl(cur.path), text, cur, etag))) === "string";
    },
    [write],
  );

  /**
   * After a conflict: saves the text as a new file next to the original, named by the server
   * like upload's "keep both" (FR-016). The editor then edits the copy. Resolves with its name.
   */
  const saveAsCopy = useCallback(
    async (text: string) => {
      const path = await write(text, { status: "saving-copy" }, (cur) => put(`${contentUrl(cur.path)}?conflict=keep_both`, text, cur, null));
      return typeof path === "string" ? path.slice(path.lastIndexOf("/") + 1) : null;
    },
    [write],
  );

  /** Loads the file again from the server, dropping the text in the editor. */
  const discardAndReload = useCallback(() => setLoadKey((k) => k + 1), []);

  return { state, doc, save, replace, saveAsCopy, discardAndReload, account, commit, setState };
}

/** Keeps the stored version as an offline copy (spec 007 FR-021): only a cache, so never awaited. */
function keepCopy(account: string, path: string, text: string, meta: TextMeta, etag: string) {
  const slash = path.lastIndexOf("/");
  return putOfflineCopy({ accountKey: account, path, dir: slash <= 0 ? "/" : path.slice(0, slash), name: path.slice(slash + 1), text, meta, etag });
}

/** The editor's document for a pending save (spec 007 data-model.md "Editor additions"). */
function fromPending(path: string, ownerId: number | null, rec: PendingSave, generation: number): LoadedDocument {
  return { path, ownerId, etag: rec.baseEtag, meta: rec.meta, baseline: rec.text, generation, source: "pending", baseRevision: rec.revision };
}

function pendingState(rec: PendingSave): DocState {
  return rec.status === "conflict" && rec.conflict ? { status: "pending-conflict", kind: rec.conflict } : { status: "pending" };
}

/** Before writing after a 401, checks the session belongs to the person who opened the file. */
async function ensureSameAccount(check: { current: boolean }, owner: Pick<Me, "id" | "username"> | null) {
  if (!check.current) return;
  let res: Response;
  try {
    res = await fetch("/api/v1/me", { credentials: "same-origin" });
  } catch {
    throw new SaveFailed({ status: "save-error", reason: "network", message: MESSAGES.network });
  }
  if (res.status === 401) throw new SaveFailed({ status: "save-error", reason: "signed-out", message: MESSAGES.signedOut });
  if (!res.ok) throw new SaveFailed({ status: "save-error", reason: "other", message: (await errorFrom(res)).message });
  const me = (await res.json()) as Me;
  if (owner !== null && me.id !== owner.id) {
    throw new SaveFailed({
      status: "save-error",
      reason: "other-account",
      message: `You are signed in as a different account. Sign in as ${owner.username} to save.`,
    });
  }
  check.current = false;
}

/** A 412: lists the folder to tell "changed" from "deleted" from "folder gone" (research R6). */
async function whyStale(path: string, dir: string, latestEtag: { current: string | null }): Promise<DocState> {
  latestEtag.current = null;
  let res: Response;
  try {
    res = await fetch(`/api/v1/tree/${encodePath(dir)}`, { credentials: "same-origin" });
  } catch {
    return { status: "save-error", reason: "network", message: MESSAGES.network };
  }
  if (res.status === 404) return { status: "conflict", kind: "folder-gone" };
  if (res.status === 401) return { status: "save-error", reason: "signed-out", message: MESSAGES.signedOut };
  if (!res.ok) return { status: "save-error", reason: "other", message: (await errorFrom(res)).message };
  const listing = (await res.json()) as Listing | Entry;
  const found = "entries" in listing ? listing.entries.find((e) => e.path === path && e.kind === "file") : undefined;
  if (!found) return { status: "conflict", kind: "deleted" };
  latestEtag.current = `"${found.etag}"`;
  return { status: "conflict", kind: "changed" };
}

/** Maps a failed write to what the editor shows (research R5, contract §4). */
async function saveError(res: Response, checkAccount: { current: boolean }): Promise<DocState> {
  if (res.status === 401) {
    checkAccount.current = true;
    return { status: "save-error", reason: "signed-out", message: MESSAGES.signedOut };
  }
  const err = await errorFrom(res);
  if (err.code === "quota_exceeded") return { status: "save-error", reason: "quota", message: `${err.message} ${MESSAGES.quota}` };
  if (err.code === "insufficient_storage" || res.status === 507) return { status: "save-error", reason: "disk", message: MESSAGES.disk };
  return { status: "save-error", reason: "other", message: err.message };
}

/** The version a write committed: its quoted ETag (header, else Entry) and its path. */
async function savedVersion(res: Response): Promise<{ etag: string; path: string | null }> {
  let entry: Entry | null = null;
  try {
    entry = (await res.json()) as Entry;
  } catch {
    // No body: the header is enough for a normal save.
  }
  const etag = res.headers.get("ETag") ?? (entry?.etag ? `"${entry.etag}"` : "");
  return { etag, path: entry?.path ?? null };
}

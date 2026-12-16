import { useCallback, useEffect, useRef, useState } from "react";
import { contentUrl, encodePath, errorFrom, notifyUnauthorized } from "@/api/client";
import type { Entry, Listing, Me } from "@/api/types";
import { MAX_EDITABLE_BYTES } from "@/lib/editable";
import { decodeText, encodeText, type TextMeta } from "@/lib/text-codec";

/** Why the editor shows a message instead of text (contract §4). */
export type Unavailable = "too-large" | "not-text" | "gone" | "failed";

/** Why a save did not land (research R5, contract §4). */
export type SaveErrorReason = "network" | "quota" | "disk" | "signed-out" | "other-account" | "other";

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
  | { status: "save-error"; reason: SaveErrorReason; message: string };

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
}

const MESSAGES = {
  network: "The connection was lost. Your text is still here. Try saving again.",
  quota: "Free some space or empty the trash, then save again.",
  disk: "The server is out of disk space. Ask the administrator to free some space.",
  signedOut: "Your session ended. Sign in again in a new tab, then come back and save.",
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
export function useTextDocument({ entry, dir, owner, onSaved }: TextDocumentOptions) {
  const [first] = useState(() => ({
    path: entry?.path ?? null,
    tooLarge: entry !== null && (entry.size ?? 0) > MAX_EDITABLE_BYTES,
  }));
  const [state, setState] = useState<DocState>(() =>
    first.path === null ? { status: "unavailable", reason: "gone" } : first.tooLarge ? { status: "unavailable", reason: "too-large" } : { status: "loading" },
  );
  const [doc, setDoc] = useState<LoadedDocument | null>(null);
  const [loadKey, setLoadKey] = useState(0);
  const docRef = useRef<LoadedDocument | null>(null);
  const ownerRef = useRef(owner);
  const onSavedRef = useRef(onSaved);
  const busy = useRef(false);
  /** The ETag of the newer version a conflict check found, for Replace (research R6). */
  const latestEtag = useRef<string | null>(null);
  /** A 401 happened: check the account before writing again (research R8). */
  const checkAccount = useRef(false);

  useEffect(() => {
    onSavedRef.current = onSaved;
    // The account that opened the file: the first one known (the session may still be loading).
    if (ownerRef.current === null && owner !== null) ownerRef.current = owner;
  });

  const commit = useCallback((next: LoadedDocument) => {
    docRef.current = next;
    setDoc(next);
  }, []);

  // Loads the file: once when opened, and again on "Discard and reload". A refreshed listing
  // (a new etag after our own save) never reloads over the person's text.
  useEffect(() => {
    const path = docRef.current?.path ?? first.path;
    if (path === null || first.tooLarge) return;
    const controller = new AbortController();
    const fail = (next: DocState) => {
      if (!controller.signal.aborted) setState(next);
    };
    void (async () => {
      setState({ status: "loading" });
      let res: Response;
      let bytes: Uint8Array;
      try {
        res = await fetch(contentUrl(path), { credentials: "same-origin", signal: controller.signal });
        if (res.status === 404) return fail({ status: "unavailable", reason: "gone" });
        if (res.status === 401) {
          // Nothing typed yet (or just discarded): the usual sign-in redirect is safe.
          notifyUnauthorized();
          return fail({ status: "unavailable", reason: "failed", message: "Your session ended." });
        }
        if (!res.ok) return fail({ status: "unavailable", reason: "failed", message: (await errorFrom(res)).message });
        bytes = new Uint8Array(await res.arrayBuffer());
      } catch {
        return fail({ status: "unavailable", reason: "failed", message: "Cannot reach the server." });
      }
      if (controller.signal.aborted) return;
      // The listing's size may be stale: check the bytes too (data-model.md "Editable file.size").
      if (bytes.length > MAX_EDITABLE_BYTES) return fail({ status: "unavailable", reason: "too-large" });
      const decoded = decodeText(bytes);
      if (!decoded.ok) return fail({ status: "unavailable", reason: "not-text" });
      commit({
        path,
        ownerId: ownerRef.current?.id ?? null,
        etag: res.headers.get("ETag") ?? "",
        meta: decoded.meta,
        baseline: decoded.text,
        generation: (docRef.current?.generation ?? 0) + 1,
      });
      latestEtag.current = null;
      setState({ status: "ready" });
    })();
    return () => controller.abort();
  }, [first, loadKey, commit]);

  /**
   * Runs one write. `request` performs the PUT; on success the new version becomes the
   * baseline. Every failure becomes a state (research R5); a 412 is looked into (R6).
   * Resolves with the path of the committed file, or `null`.
   */
  const write = useCallback(
    async (text: string, during: DocState, request: (current: LoadedDocument) => Promise<Response>): Promise<string | null> => {
      const current = docRef.current;
      if (!current || busy.current) return null;
      busy.current = true;
      setState(during);
      try {
        await ensureSameAccount(checkAccount, ownerRef.current);
        let res: Response;
        try {
          res = await request(current);
        } catch {
          throw new SaveFailed({ status: "save-error", reason: "network", message: MESSAGES.network });
        }
        if (res.status === 412) throw new SaveFailed(await whyStale(current.path, dir, latestEtag));
        if (!res.ok) throw new SaveFailed(await saveError(res, checkAccount));
        const saved = await savedVersion(res);
        const path = saved.path ?? current.path;
        commit({ ...current, path, etag: saved.etag, baseline: text });
        latestEtag.current = null;
        setState({ status: "ready" });
        onSavedRef.current();
        return path;
      } catch (err) {
        setState(err instanceof SaveFailed ? err.next : { status: "save-error", reason: "other", message: "The file could not be saved." });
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

  /** Saves over the version the text is based on (FR-009, FR-015). Resolves `true` when it landed. */
  const save = useCallback(
    async (text: string) => (await write(text, { status: "saving" }, (cur) => put(contentUrl(cur.path), text, cur, cur.etag))) !== null,
    [write],
  );

  /** After a conflict: overwrites the newer version found by the check, and only that one (FR-016). */
  const replace = useCallback(
    async (text: string) => {
      const etag = latestEtag.current;
      if (etag === null) return false;
      return (await write(text, { status: "saving" }, (cur) => put(contentUrl(cur.path), text, cur, etag))) !== null;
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
      return path === null ? null : path.slice(path.lastIndexOf("/") + 1);
    },
    [write],
  );

  /** Loads the file again from the server, dropping the text in the editor. */
  const discardAndReload = useCallback(() => setLoadKey((k) => k + 1), []);

  return { state, doc, save, replace, saveAsCopy, discardAndReload };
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

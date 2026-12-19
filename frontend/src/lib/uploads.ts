import { ApiError, contentUrl } from "@/api/client";
import type { Conflict, Entry, ErrorCode } from "@/api/types";

/** A file picked or dropped, with its path relative to the folder it is uploaded into. */
export interface UploadSource {
  file: File;
  /** `a.txt`, or `Holiday/day 1/a.jpg` for a file inside an uploaded folder. */
  relPath: string;
}

export type UploadStatus = "queued" | "uploading" | "done" | "skipped" | "error";

/** One row of the upload queue. */
export interface UploadItem {
  id: number;
  /** The relative path shown to the user. */
  name: string;
  status: UploadStatus;
  loaded: number;
  total: number;
  error?: string;
  /** Something the person should know about a finished upload, e.g. its new name (spec 008). */
  note?: string;
}

/**
 * The first free `name (n)` for a folder among `taken`. Folders have no extension, so the number
 * goes at the end, as the server names files it keeps both of (data-model.md Entry.name).
 */
export function freeFolderName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  for (let n = 1; ; n++) {
    const candidate = `${name} (${n})`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Uploads one file with `PUT /content/{path}`. XMLHttpRequest instead of fetch, because only
 * XHR reports upload progress (research R9). `url` replaces the owner's address, for visitor
 * uploads through a share link, which always keep both and take no `conflict` (spec 008).
 */
export function putFile(path: string, file: File, conflict: Conflict, onProgress: (loaded: number, total: number) => void, url?: string): Promise<Entry> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url ?? `${contentUrl(path)}?conflict=${conflict}`);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded, e.total);
    };
    xhr.onload = () => {
      let body: Record<string, unknown> = {};
      try {
        body = xhr.responseText ? JSON.parse(xhr.responseText) : {};
      } catch {
        // Not JSON (e.g. a proxy error page).
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(body as unknown as Entry);
        return;
      }
      const code = (typeof body.code === "string" ? body.code : "internal") as ErrorCode;
      const message = typeof body.message === "string" ? body.message : `Upload failed (${xhr.status})`;
      reject(new ApiError(xhr.status, code, message, body));
    };
    xhr.onerror = () => reject(new ApiError(0, "network", "The connection was lost."));
    xhr.onabort = () => reject(new ApiError(0, "network", "The upload was cancelled."));
    xhr.send(file);
  });
}

/** A message for a failed upload that tells the user what to do next. */
export function uploadErrorMessage(err: unknown): string {
  if (!(err instanceof ApiError)) return "The upload failed.";
  switch (err.code) {
    case "quota_exceeded":
      // The server's message states usage and limit, e.g. "9.8 GB of 10 GB used".
      return `${err.message} Free some space or empty the trash.`;
    case "insufficient_storage":
      return "The server is out of disk space. Ask the administrator to free some space.";
    case "network":
      return "The connection was lost. Try again.";
    case "unauthenticated":
      return "Your session ended. Sign in again.";
    case "already_exists":
      return "An item with this name already exists.";
    case "no_room":
      // Visitors never see the owner's usage or limit (spec 008 FR-028).
      return "This folder has no room left.";
    case "uploads_not_allowed":
      return "Uploads are no longer allowed through this link.";
    default:
      return err.message;
  }
}

/** Reads every file below a dropped directory entry, with paths relative to the drop. */
async function readEntry(entry: FileSystemEntry, prefix: string): Promise<UploadSource[]> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    return [{ file, relPath: `${prefix}${entry.name}` }];
  }
  if (!entry.isDirectory) return [];
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const children: FileSystemEntry[] = [];
  // readEntries returns results in chunks until it returns an empty list.
  for (;;) {
    const chunk = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (chunk.length === 0) break;
    children.push(...chunk);
  }
  const nested = await Promise.all(children.map((c) => readEntry(c, `${prefix}${entry.name}/`)));
  return nested.flat();
}

/** The files in a drop, walking dropped folders where the browser supports it. */
export async function sourcesFromDrop(data: DataTransfer): Promise<UploadSource[]> {
  const entries = Array.from(data.items ?? [])
    .filter((i) => i.kind === "file")
    .map((i) => i.webkitGetAsEntry?.())
    .filter((e): e is FileSystemEntry => !!e);
  if (entries.length > 0) {
    return (await Promise.all(entries.map((e) => readEntry(e, "")))).flat();
  }
  return Array.from(data.files).map((file) => ({ file, relPath: file.name }));
}

/** The files chosen in a file input; folder pickers (`webkitdirectory`) give relative paths. */
export function sourcesFromInput(files: FileList | null): UploadSource[] {
  return Array.from(files ?? []).map((file) => ({ file, relPath: file.webkitRelativePath || file.name }));
}

import { vi } from "vitest";

/**
 * An in-memory rustycloud API behind a mocked `fetch` (spec 007 tasks T003). It follows the
 * server's real rules that offline saving relies on (contract §1): ETags change on every write,
 * `If-Match` refuses stale writes with 412 and never creates a file, `?conflict=fail` never
 * overwrites, and a cut body stores nothing. Faults simulate an unreachable server, a gateway in
 * front of a stopped server, and responses lost after the write was committed.
 */

export interface FakeUser {
  id: number;
  username: string;
}

interface StoredFile {
  bytes: Uint8Array;
  etag: string;
}

export interface FakeServerOptions {
  /** The signed-in account; `null` means no session. */
  user?: FakeUser | null;
  files?: Record<string, string | Uint8Array>;
  /** Extra empty folders (parents of `files` exist automatically). */
  folders?: string[];
}

const encoder = new TextEncoder();
const toBytes = (v: string | Uint8Array) => (typeof v === "string" ? encoder.encode(v) : v);

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

function apiError(status: number, code: string, message: string): Response {
  return json(status, { code, message });
}

function parent(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function decodePath(rest: string): string {
  const segs = rest
    .split("/")
    .filter((s) => s !== "")
    .map(decodeURIComponent);
  return `/${segs.join("/")}`;
}

async function bodyBytes(body: BodyInit | null | undefined): Promise<Uint8Array> {
  if (body == null) return new Uint8Array(0);
  if (body instanceof Uint8Array) return new Uint8Array(body);
  if (typeof body === "string") return encoder.encode(body);
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  return new Uint8Array(0);
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function createFakeServer(options: FakeServerOptions = {}) {
  let user: FakeUser | null = options.user === undefined ? { id: 1, username: "alice" } : options.user;
  const files = new Map<string, StoredFile>();
  const folders = new Set<string>(["/"]);
  let etagCounter = 0;
  let down = false;
  let gatewayStatus: number | null = null;
  let dropNext = false;
  let cutNext = false;
  let bytesLeft: number | null = null;
  let diskFull = false;
  const writes: { path: string; bytes: Uint8Array }[] = [];

  const nextEtag = () => `e${++etagCounter}`;
  const addFolders = (path: string) => {
    for (let p = path; p !== "/"; p = parent(p)) folders.add(p);
  };
  const store = (path: string, bytes: Uint8Array) => {
    addFolders(parent(path));
    files.set(path, { bytes, etag: nextEtag() });
  };
  for (const [path, content] of Object.entries(options.files ?? {})) store(path, toBytes(content));
  for (const f of options.folders ?? []) addFolders(f);

  const entryOf = (path: string, f: StoredFile) => ({
    name: baseName(path),
    path,
    kind: "file" as const,
    size: f.bytes.length,
    modified: "2026-12-16T00:00:00Z",
    etag: f.etag,
  });

  function freeCopyName(dir: string, name: string): string {
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    for (let n = 1; ; n++) {
      const candidate = `${stem} (${n})${ext}`;
      if (!files.has(dir === "/" ? `/${candidate}` : `${dir}/${candidate}`)) return candidate;
    }
  }

  async function handle(url: URL, init: RequestInit): Promise<Response> {
    const method = (init.method ?? "GET").toUpperCase();
    const path = url.pathname;

    if (path === "/healthz") return gatewayStatus !== null ? new Response("", { status: gatewayStatus }) : new Response("ok", { status: 200 });
    if (gatewayStatus !== null) return new Response("<html>Bad gateway</html>", { status: gatewayStatus });

    if (path === "/api/v1/me") {
      return user ? json(200, { ...user, role: "user", quota_bytes: null, used_bytes: 0 }) : apiError(401, "unauthorized", "Sign in first.");
    }
    if (path === "/api/v1/session" && method === "DELETE") {
      user = null;
      return json(204, null);
    }
    if (!user) return apiError(401, "unauthorized", "Sign in first.");

    if (path.startsWith("/api/v1/tree")) {
      const dir = decodePath(path.slice("/api/v1/tree".length));
      if (!folders.has(dir)) return apiError(404, "not_found", "Not found.");
      const entries = [...files.entries()].filter(([p]) => parent(p) === dir).map(([p, f]) => entryOf(p, f));
      for (const f of folders) {
        if (f !== "/" && parent(f) === dir) entries.push({ name: baseName(f), path: f, kind: "folder", size: 0, modified: "2026-12-16T00:00:00Z", etag: "dir" } as never);
      }
      return json(200, { folder: { name: baseName(dir), path: dir, kind: "folder", modified: "2026-12-16T00:00:00Z", etag: "dir" }, entries });
    }

    if (path.startsWith("/api/v1/content")) {
      const target = decodePath(path.slice("/api/v1/content".length));
      if (method === "GET") {
        const f = files.get(target);
        if (!f) return apiError(404, "not_found", "Not found.");
        return new Response(new Uint8Array(f.bytes), { status: 200, headers: { "Content-Type": "application/octet-stream", ETag: `"${f.etag}"` } });
      }
      if (method === "PUT") {
        if (cutNext) {
          cutNext = false;
          throw new TypeError("Failed to fetch");
        }
        const body = await bodyBytes(init.body);
        const ifMatch = new Headers(init.headers).get("If-Match");
        const conflict = url.searchParams.get("conflict");
        const existing = files.get(target);
        if (diskFull) return apiError(507, "insufficient_storage", "The server is out of disk space.");
        if (bytesLeft !== null && body.length - (existing?.bytes.length ?? 0) > bytesLeft) {
          return apiError(413, "quota_exceeded", "This would exceed your storage limit.");
        }
        let finalPath = target;
        let status = 200;
        if (ifMatch !== null) {
          if (!existing || `"${existing.etag}"` !== ifMatch) return apiError(412, "precondition_failed", "The file has changed.");
        } else if (conflict === "fail") {
          if (!folders.has(parent(target))) return apiError(404, "not_found", "Not found.");
          if (existing || folders.has(target)) return apiError(409, "already_exists", "An item with this name already exists.");
          status = 201;
        } else if (conflict === "keep_both") {
          if (!folders.has(parent(target))) return apiError(404, "not_found", "Not found.");
          if (existing) finalPath = `${parent(target) === "/" ? "" : parent(target)}/${freeCopyName(parent(target), baseName(target))}`;
          status = 201;
        } else {
          if (!folders.has(parent(target))) return apiError(404, "not_found", "Not found.");
          status = existing ? 200 : 201;
        }
        store(finalPath, body);
        writes.push({ path: finalPath, bytes: body });
        if (dropNext) {
          dropNext = false;
          throw new TypeError("Failed to fetch");
        }
        const f = files.get(finalPath)!;
        return json(status, entryOf(finalPath, f), { ETag: `"${f.etag}"` });
      }
    }
    return apiError(404, "not_found", "Not found.");
  }

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://localhost");
    if (down) throw new TypeError("Failed to fetch");
    return handle(url, init);
  });
  vi.stubGlobal("fetch", fetchMock);

  return {
    fetch: fetchMock,
    writes,
    /** The server becomes unreachable (`fetch` rejects). */
    down() {
      down = true;
    },
    /** The server is reachable again. */
    up() {
      down = false;
      gatewayStatus = null;
    },
    /** A reverse proxy answers every request with this status. */
    gateway(status: 502 | 503 | 504) {
      gatewayStatus = status;
    },
    /** The next PUT is committed, then its response is lost. */
    dropNextResponseAfterCommit() {
      dropNext = true;
    },
    /** The next PUT's body is cut: nothing is stored and the request fails. */
    cutNextBody() {
      cutNext = true;
    },
    quota(left: number | null) {
      bytesLeft = left;
    },
    diskFull(full = true) {
      diskFull = full;
    },
    expireSession() {
      user = null;
    },
    signInAs(next: FakeUser) {
      user = next;
    },
    /** The stored file, or `undefined`. */
    file(path: string): Uint8Array | undefined {
      return files.get(path)?.bytes;
    },
    text(path: string): string | undefined {
      const f = files.get(path);
      return f && new TextDecoder().decode(f.bytes);
    },
    etag(path: string): string | undefined {
      const f = files.get(path);
      return f && `"${f.etag}"`;
    },
    /** Someone else (another device, WebDAV) writes the file. */
    setFile(path: string, content: string | Uint8Array) {
      store(path, toBytes(content));
    },
    deleteFile(path: string) {
      files.delete(path);
    },
    deleteFolder(path: string) {
      for (const p of [...files.keys()]) if (p === path || p.startsWith(`${path}/`)) files.delete(p);
      for (const f of [...folders]) if (f === path || f.startsWith(`${path}/`)) folders.delete(f);
    },
    paths(): string[] {
      return [...files.keys()].sort();
    },
    /** Committed writes to `path`. */
    writesTo(path: string) {
      return writes.filter((w) => w.path === path);
    },
  };
}

export type FakeServer = ReturnType<typeof createFakeServer>;

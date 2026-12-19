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
  /** Share links (spec 008). */
  shares?: FakeShareInit[];
  /** `Me.public_links` and `sharing_enabled` (spec 008 Story 5). */
  publicLinks?: boolean;
  /** `Me.quota_bytes`. */
  quotaBytes?: number | null;
}

/** A share link in the fake server (spec 008). `password` makes it locked until unlocked. */
export interface FakeShareInit {
  id?: number;
  token: string;
  path: string;
  kind?: "file" | "folder";
  password?: string;
  allow_upload?: boolean;
  expires_at?: string | null;
  state?: "active" | "expired" | "unavailable";
  created_at?: string;
  last_opened_at?: string | null;
}

export interface FakeShare {
  id: number;
  token: string;
  path: string;
  kind: "file" | "folder";
  password: string | null;
  allow_upload: boolean;
  expires_at: string | null;
  state: "active" | "expired" | "unavailable";
  created_at: string;
  last_opened_at: string | null;
  unlocked: boolean;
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
  /** Every request, as `METHOD /path?query`, for asserting what was (not) called. */
  const requests: string[] = [];
  let publicLinks = options.publicLinks ?? true;
  let rateLimited: number | null = null;
  let nextShareId = 1;
  const shares: FakeShare[] = [];
  const addShare = (init: FakeShareInit): FakeShare => {
    const id = init.id ?? nextShareId;
    nextShareId = Math.max(nextShareId, id + 1);
    const share: FakeShare = {
      id,
      token: init.token,
      path: init.path,
      kind: init.kind ?? "folder",
      password: init.password ?? null,
      allow_upload: init.allow_upload ?? false,
      expires_at: init.expires_at ?? null,
      state: init.state ?? "active",
      created_at: init.created_at ?? "2026-12-19T10:00:00Z",
      last_opened_at: init.last_opened_at ?? null,
      unlocked: false,
    };
    shares.push(share);
    return share;
  };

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
  for (const sh of options.shares ?? []) addShare(sh);

  const shareJson = (sh: FakeShare) => ({
    id: sh.id,
    url: `/s/${sh.token}`,
    path: sh.path,
    name: baseName(sh.path),
    kind: sh.kind,
    state: sh.state,
    has_password: sh.password !== null,
    allow_upload: sh.allow_upload,
    expires_at: sh.expires_at,
    created_at: sh.created_at,
    last_opened_at: sh.last_opened_at,
  });
  const join = (root: string, rel: string) => (rel === "/" ? root : `${root === "/" ? "" : root}${rel}`);
  const relOf = (root: string, full: string) => (full === root ? "/" : full.slice(root.length));
  const unavailable = () => apiError(404, "link_unavailable", "This link is not available.");

  async function handlePublic(url: URL, init: RequestInit, method: string): Promise<Response> {
    const m = /^\/api\/v1\/public\/s\/([^/]+)(\/.*)?$/.exec(url.pathname);
    if (!m) return apiError(404, "not_found", "Not found.");
    if (rateLimited !== null) return json(429, { code: "rate_limited", message: "Too many attempts." }, { "Retry-After": String(rateLimited) });
    const [, token, tail = ""] = m;
    const sh = shares.find((x) => x.token === token);
    if (!sh || sh.state !== "active" || !publicLinks) return unavailable();
    if (tail === "/unlock" && method === "POST") {
      const { password } = JSON.parse(String(init.body ?? "{}")) as { password?: string };
      if (password !== sh.password) return apiError(401, "wrong_password", "That password is not right.");
      sh.unlocked = true;
      return json(204, null);
    }
    if (sh.password !== null && !sh.unlocked) return apiError(401, "link_locked", "This link is protected.");
    const root = sh.path;
    if (tail === "" || tail === "/") {
      if (sh.kind === "file") {
        const file = files.get(root);
        if (!file) return unavailable();
        return json(200, { name: baseName(root), kind: "file", size: file.bytes.length, modified: "2026-12-16T00:00:00Z", etag: file.etag, allow_upload: false });
      }
      return json(200, { name: baseName(root), kind: "folder", modified: "2026-12-16T00:00:00Z", allow_upload: sh.allow_upload });
    }
    if (tail.startsWith("/tree")) {
      if (sh.kind !== "folder") return apiError(409, "invalid_destination", "This is a file.");
      const rel = decodePath(tail.slice("/tree".length));
      const dir = join(root, rel);
      if (!folders.has(dir)) return apiError(404, "not_found", "Not found.");
      const entries: unknown[] = [...files.entries()].filter(([p]) => parent(p) === dir).map(([p, file]) => entryOf(relOf(root, p), file));
      for (const folder of folders) {
        if (folder !== "/" && parent(folder) === dir) {
          entries.push({ name: baseName(folder), path: relOf(root, folder), kind: "folder", modified: "2026-12-16T00:00:00Z", etag: "dir" });
        }
      }
      const folderName = rel === "/" ? baseName(root) : baseName(dir);
      return json(200, { folder: { name: folderName, path: rel, kind: "folder", modified: "2026-12-16T00:00:00Z", etag: "dir" }, entries });
    }
    if (tail.startsWith("/content")) {
      const rel = decodePath(tail.slice("/content".length));
      if (method === "GET") {
        const full = sh.kind === "file" ? (rel === "/" ? root : "") : join(root, rel);
        const file = files.get(full);
        if (!file) return apiError(404, "not_found", "Not found.");
        return new Response(new Uint8Array(file.bytes), { status: 200, headers: { "Content-Type": "application/octet-stream", ETag: `"${file.etag}"` } });
      }
      if (method === "PUT") {
        if (sh.kind !== "folder" || !sh.allow_upload) return apiError(403, "uploads_not_allowed", "Uploads are not allowed.");
        const body = await bodyBytes(init.body);
        if (diskFull || (bytesLeft !== null && body.length > bytesLeft)) return apiError(507, "no_room", "This folder has no room left.");
        let full = join(root, rel);
        if (files.has(full)) full = `${parent(full) === "/" ? "" : parent(full)}/${freeCopyName(parent(full), baseName(full))}`;
        store(full, body);
        writes.push({ path: full, bytes: body });
        return json(201, entryOf(relOf(root, full), files.get(full)!));
      }
    }
    if (tail === "/folders" && method === "POST") {
      if (sh.kind !== "folder" || !sh.allow_upload) return apiError(403, "uploads_not_allowed", "Uploads are not allowed.");
      const { path: rel } = JSON.parse(String(init.body ?? "{}")) as { path: string };
      const full = join(root, rel);
      const existed = folders.has(full);
      addFolders(full);
      return json(existed ? 200 : 201, { name: baseName(full), path: rel, kind: "folder", modified: "2026-12-16T00:00:00Z", etag: "dir" });
    }
    return apiError(404, "not_found", "Not found.");
  }

  function handleShares(url: URL, init: RequestInit, method: string): Response {
    if (url.pathname === "/api/v1/shares" && method === "GET") {
      return json(200, { sharing_enabled: publicLinks, shares: [...shares].reverse().map(shareJson) });
    }
    if (url.pathname === "/api/v1/shares" && method === "POST") {
      if (!publicLinks) return apiError(403, "sharing_disabled", "Public links are turned off on this server.");
      const body = JSON.parse(String(init.body ?? "{}")) as { path: string; password?: string; expires_at?: string | null; allow_upload?: boolean };
      const kind = files.has(body.path) ? "file" : folders.has(body.path) ? "folder" : null;
      if (!kind) return apiError(404, "not_found", "Not found.");
      const token = `t${String(nextShareId).padStart(42, "0")}`;
      const sh = addShare({ token, path: body.path, kind, password: body.password, expires_at: body.expires_at ?? null, allow_upload: body.allow_upload });
      return json(201, shareJson(sh));
    }
    const id = Number(url.pathname.split("/")[4]);
    const sh = shares.find((x) => x.id === id);
    if (!sh) return apiError(404, "not_found", "Not found.");
    if (method === "DELETE") {
      shares.splice(shares.indexOf(sh), 1);
      return json(204, null);
    }
    if (method === "PATCH") {
      const body = JSON.parse(String(init.body ?? "{}")) as { password?: string | null; expires_at?: string | null; allow_upload?: boolean };
      if (body.allow_upload !== undefined) {
        if (sh.kind === "file" && body.allow_upload) return apiError(400, "invalid_request", "allow_upload: only folder links can allow uploads");
        sh.allow_upload = body.allow_upload;
      }
      if (body.expires_at !== undefined) {
        if (body.expires_at !== null && Date.parse(body.expires_at) <= Date.now()) return apiError(400, "invalid_request", "expires_at: must be in the future");
        sh.expires_at = body.expires_at;
        if (sh.state === "expired" && body.expires_at === null) sh.state = "active";
      }
      if (body.password !== undefined) {
        if (body.password !== null && body.password.length < 10) return apiError(400, "invalid_request", "password: must be at least 10 characters long");
        sh.password = body.password;
        sh.unlocked = false;
      }
      return json(200, shareJson(sh));
    }
    return apiError(404, "not_found", "Not found.");
  }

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
    requests.push(`${method} ${path}${url.search}`);

    if (path === "/healthz") return gatewayStatus !== null ? new Response("", { status: gatewayStatus }) : new Response("ok", { status: 200 });
    if (gatewayStatus !== null) return new Response("<html>Bad gateway</html>", { status: gatewayStatus });

    if (path.startsWith("/api/v1/public/")) return handlePublic(url, init, method);
    if (path === "/api/v1/me") {
      return user
        ? json(200, { ...user, role: "user", quota_bytes: options.quotaBytes ?? null, used_bytes: 0, public_links: publicLinks })
        : apiError(401, "unauthorized", "Sign in first.");
    }
    if (path === "/api/v1/session" && method === "DELETE") {
      user = null;
      return json(204, null);
    }
    if (!user) return apiError(401, "unauthorized", "Sign in first.");
    if (path === "/api/v1/shares" || path.startsWith("/api/v1/shares/")) return handleShares(url, init, method);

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
    requests,
    /** Share links (spec 008), live: tests may inspect or change them. */
    shares,
    addShare,
    /** Turns public links on or off (spec 008 Story 5). */
    setPublicLinks(on: boolean) {
      publicLinks = on;
    },
    /** Every public share request answers 429 with this `Retry-After` (seconds); `null` stops. */
    rateLimit(seconds: number | null) {
      rateLimited = seconds;
    },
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

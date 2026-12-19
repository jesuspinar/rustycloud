import { render } from "@testing-library/react";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import type { ReactElement } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { vi } from "vitest";
import { AuthProvider } from "@/auth/AuthContext";
import { resetChannel } from "@/offline/channel";
import { resetConnection } from "@/offline/connection";
import { closeDb } from "@/offline/db";
import { setEnv, type LocksLike } from "@/offline/env";

/** An in-process Web Locks stand-in: `ifAvailable` gets `null` while the lock is held, otherwise it waits. */
function fakeLocks(): LocksLike {
  const held = new Map<string, Promise<void>>();
  return {
    async request(name, options, callback) {
      if (held.has(name) && options.ifAvailable) return callback(null);
      while (held.has(name)) await held.get(name);
      let release!: () => void;
      held.set(name, new Promise<void>((r) => (release = r)));
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
        release();
      }
    },
  };
}

/**
 * Gives a test its own empty offline storage (spec 007 research R14): a fresh in-memory
 * IndexedDB, no cross-tab channel (every consumer in the test shares the module's local
 * delivery, which is how "two tabs" are simulated), optional Web Locks, a spy for
 * `persistStorage`, and a fresh connection state. Call it in `beforeEach`.
 */
export function installOfflineEnv(options: { withLocks?: boolean; secure?: boolean } = {}) {
  closeDb();
  resetChannel();
  resetConnection();
  const indexedDB = new IDBFactory();
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const persist = vi.fn(async () => true);
  const reload = vi.fn();
  setEnv({
    indexedDB,
    createChannel: () => null,
    locks: options.withLocks ? fakeLocks() : null,
    persistStorage: persist,
    isSecureContext: options.secure ?? true,
    reload,
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  });
  return { indexedDB, persist, reload };
}

/** Sets `document.visibilityState` and fires `visibilitychange`. */
export function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

/** Sets `navigator.onLine` and fires `online` / `offline` on `window`. */
export function setNavigatorOnline(online: boolean) {
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => online });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

type JsonReply = { status: number; body?: unknown };
/** A binary reply, streamed in 64 KiB chunks so download progress can be observed. */
type BytesReply = { status: number; bytes: Uint8Array; headers?: Record<string, string> };
type Reply = JsonReply | BytesReply;
type Handler = (url: string, init: RequestInit) => Reply | Promise<Reply | undefined> | undefined;

function abortError() {
  return new DOMException("The operation was aborted.", "AbortError");
}

function bytesResponse(r: BytesReply): Response {
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < r.bytes.length; i += 65536) chunks.push(r.bytes.subarray(i, i + 65536));
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    },
  });
  return new Response(body, {
    status: r.status,
    headers: { "Content-Type": "application/octet-stream", "Content-Length": String(r.bytes.length), ...r.headers },
  });
}

/**
 * Replaces `fetch` with a router of canned responses: JSON (`{ status, body }`) or bytes
 * (`{ status, bytes, headers }`). A handler may return a promise to hold a request in flight;
 * an aborted `signal` rejects it with an `AbortError`. Returns the mock to inspect calls.
 */
export function mockFetch(handler: Handler) {
  const fn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input.toString();
    const signal = init.signal;
    if (signal?.aborted) throw abortError();
    const pending = Promise.resolve(handler(url, { method: "GET", ...init }));
    const reply = signal
      ? await new Promise<Reply | undefined>((resolve, reject) => {
          signal.addEventListener("abort", () => reject(abortError()), { once: true });
          pending.then(resolve, reject);
        })
      : await pending;
    const r = reply ?? { status: 404, body: { code: "not_found", message: "Not found." } };
    if ("bytes" in r) return bytesResponse(r);
    const text = r.body === undefined ? "" : JSON.stringify(r.body);
    return new Response(r.status === 204 ? null : text, { status: r.status, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

/** A `/tree` folder listing for `dir`, from `{ name, kind?, size? }` shorthands. */
export function listing(dir: string, items: { name: string; kind?: "file" | "folder"; size?: number }[]) {
  const join = (name: string) => (dir === "/" ? `/${name}` : `${dir}/${name}`);
  const folderName = dir === "/" ? "" : dir.split("/").pop()!;
  return {
    folder: { name: folderName, path: dir, kind: "folder", modified: "2026-01-01T00:00:00Z", etag: "dir" },
    entries: items.map(({ name, kind = "file", size = 1000 }) => ({
      name,
      path: join(name),
      kind,
      size: kind === "file" ? size : undefined,
      modified: "2026-01-01T00:00:00Z",
      etag: `e-${name}`,
    })),
  };
}

/**
 * Records object URLs, since jsdom has no `URL.createObjectURL`. Installed for every test by
 * `setup.ts`; `blobUrls` answers which URLs exist, their blob types, and which were revoked.
 */
export const blobUrls = {
  created: new Map<string, Blob>(),
  revoked: new Set<string>(),
  /** URLs created and not yet revoked. */
  live(): string[] {
    return [...this.created.keys()].filter((u) => !this.revoked.has(u));
  },
  typeOf(url: string): string | undefined {
    return this.created.get(url)?.type;
  },
  reset() {
    this.created.clear();
    this.revoked.clear();
  },
};

let nextBlob = 0;
export function installBlobUrls() {
  blobUrls.reset();
  URL.createObjectURL = (obj: Blob | MediaSource) => {
    const url = `blob:http://localhost/${++nextBlob}`;
    blobUrls.created.set(url, obj as Blob);
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    blobUrls.revoked.add(url);
  };
}

/** Pretends an `<img>` decoded an image of `width` × `height` and fires `load`. */
export function fireImageLoad(img: HTMLImageElement, width: number, height: number) {
  Object.defineProperty(img, "naturalWidth", { configurable: true, value: width });
  Object.defineProperty(img, "naturalHeight", { configurable: true, value: height });
  img.dispatchEvent(new Event("load"));
}

/** Pretends an `<img>` could not decode its source. */
export function fireImageError(img: HTMLImageElement) {
  img.dispatchEvent(new Event("error"));
}

/** Renders `ui` at `path` inside the auth provider, with stand-in pages for redirect targets. */
export function renderAt(path: string, routePath: string, ui: ReactElement) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <Routes>
          <Route path={routePath} element={ui} />
          <Route path="/files/*" element={<p>Files page</p>} />
          <Route path="/login" element={<p>Login page</p>} />
          <Route path="/setup" element={<p>Setup page</p>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

export const ME = { id: 1, username: "alice", role: "admin", quota_bytes: null, used_bytes: 0, public_links: true };

type Viewport = "narrow" | "wide";
const listeners = new Set<() => void>();
const schemeListeners = new Set<() => void>();
let current: Viewport = "wide";
let deviceDark = false;

const SCHEME_QUERY = "prefers-color-scheme: dark";

function matches(query: string): boolean {
  if (query.includes(SCHEME_QUERY)) return deviceDark;
  if (query.includes("max-width")) return current === "narrow";
  if (query.includes("pointer: coarse")) return current === "narrow";
  return false;
}

/** Stubs `matchMedia`: viewport queries follow `setViewport`, the color-scheme query `setDeviceDark`. */
function stubMatchMedia() {
  vi.stubGlobal("matchMedia", (query: string) => {
    const set = query.includes(SCHEME_QUERY) ? schemeListeners : listeners;
    return {
      get matches() {
        return matches(query);
      },
      media: query,
      addEventListener: (_: string, fn: () => void) => set.add(fn),
      removeEventListener: (_: string, fn: () => void) => set.delete(fn),
    };
  });
}

/**
 * Pretends the window is a phone (390 px, coarse pointer) or a desktop (1280 px, fine pointer).
 * Stubs `matchMedia` and `innerWidth`, which `useIsMobile()` reads (research R1, R10).
 */
export function setViewport(kind: Viewport) {
  current = kind;
  listeners.clear();
  vi.stubGlobal("innerWidth", kind === "narrow" ? 390 : 1280);
  stubMatchMedia();
}

/** Switches the stubbed viewport and notifies every viewport `matchMedia` listener (rotation or resize). */
export function fireViewportChange(kind: Viewport) {
  current = kind;
  vi.stubGlobal("innerWidth", kind === "narrow" ? 390 : 1280);
  for (const fn of [...listeners]) fn();
}

/** Pretends the device reports a dark (or light) preference (feature 003, research R8). */
export function setDeviceDark(dark: boolean) {
  deviceDark = dark;
  schemeListeners.clear();
  stubMatchMedia();
}

/** Switches the device's light/dark preference and notifies the color-scheme listeners only. */
export function fireDeviceChange(dark: boolean) {
  deviceDark = dark;
  for (const fn of [...schemeListeners]) fn();
}

/** Removes every trace of an applied appearance and the stored choice (feature 003). */
export function resetAppearanceDom() {
  try {
    localStorage.clear();
  } catch {
    // Storage may be stubbed to throw by a test.
  }
  const html = document.documentElement;
  html.classList.remove("dark");
  html.style.colorScheme = "";
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.remove());
}

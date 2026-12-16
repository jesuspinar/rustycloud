import { reportFetchOutcome } from "@/offline/connection";
import type { ErrorCode } from "./types";

export { reportFetchOutcome };

/** An error response from the API, with its stable machine-readable `code`. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode | "network";
  readonly body: Record<string, unknown>;

  constructor(status: number, code: ErrorCode | "network", message: string, body: Record<string, unknown> = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

const BASE = "/api/v1";

/**
 * The session is gone: reload into the sign-in page, which brings the person back to this
 * exact address afterwards (`?next=`, checked by `safeNext`), e.g. the same file in the viewer.
 */
let onUnauthorized: () => void = () => {
  const { pathname, search } = window.location;
  if (pathname === "/login" || pathname === "/setup") return;
  const here = pathname + search;
  window.location.assign(here === "/" ? "/login" : `/login?next=${encodeURIComponent(here)}`);
};

/** Replaces what happens when a request comes back 401 (tests use this). */
export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

/** How many open editors hold unsaved text (spec 006 research R8). */
let holds = 0;

/**
 * While held, a 401 still fails the request but does not redirect to the sign-in page, which
 * would discard text the person has not saved yet (spec 006 FR-014). Each `true` must be
 * matched by a `false`.
 */
export function holdUnauthorized(hold: boolean) {
  holds = Math.max(0, holds + (hold ? 1 : -1));
}

function unauthorized() {
  if (holds === 0) onUnauthorized();
}

/** Whether an open editor holds unsaved text (spec 007: a sign-out elsewhere must not drop it). */
export function isUnauthorizedHeld(): boolean {
  return holds > 0;
}

/** For requests made outside `api` (viewer downloads, the PDF reader) that got a 401. */
export function notifyUnauthorized() {
  unauthorized();
}

/**
 * `next` if it is an address in this app (`/files…`), else `null`: never another site
 * (`//host`, `/\host`, `https:`), so `?next=` cannot be used as an open redirect.
 */
export function safeNext(next: string | null | undefined): string | null {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return null;
  if (next.startsWith("/login") || next.startsWith("/setup")) return null;
  return next;
}

/** Percent-encodes each segment of a `/`-separated path for a URL. */
export function encodePath(path: string): string {
  return path
    .split("/")
    .filter((s) => s !== "")
    .map(encodeURIComponent)
    .join("/");
}

/** Turns a non-2xx response into an ApiError. */
export async function errorFrom(res: Response): Promise<ApiError> {
  let body: Record<string, unknown> = {};
  try {
    body = await res.json();
  } catch {
    // Not JSON (e.g. a proxy error page).
  }
  const code = (typeof body.code === "string" ? body.code : "internal") as ErrorCode;
  const message = typeof body.message === "string" ? body.message : `Request failed (${res.status})`;
  return new ApiError(res.status, code, message, body);
}

interface RequestOptions {
  /** Do not redirect to /login on 401 (sign-in and the auth check use this). */
  allowUnauthorized?: boolean;
  headers?: Record<string, string>;
}

async function request<T>(method: string, path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method,
      credentials: "same-origin",
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...opts.headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    reportFetchOutcome(err);
    throw new ApiError(0, "network", "Cannot reach the server.");
  }
  // Every response tells whether the server can be reached (spec 007 research R5).
  reportFetchOutcome(res);
  if (!res.ok) {
    const err = await errorFrom(res);
    if (res.status === 401 && !opts.allowUnauthorized) unauthorized();
    throw err;
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export const api = {
  get: <T>(path: string, opts?: RequestOptions) => request<T>("GET", path, undefined, opts),
  post: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>("POST", path, body ?? {}, opts),
  put: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>("PUT", path, body ?? {}, opts),
  patch: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>("PATCH", path, body ?? {}, opts),
  delete: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>("DELETE", path, body, opts),
};

/** URL for downloading a file. */
export function contentUrl(path: string): string {
  return `${BASE}/content/${encodePath(path)}`;
}

/** URL for downloading a folder or a selection as a ZIP. */
export function archiveUrl(dir: string, names: string[] = []): string {
  const q = new URLSearchParams({ dir });
  for (const n of names) q.append("name", n);
  return `${BASE}/archive?${q.toString()}`;
}

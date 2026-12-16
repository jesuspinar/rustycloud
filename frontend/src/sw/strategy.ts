/**
 * What the service worker does with a request (spec 007 contract §2, research R3). Pure, so it
 * is tested as a table. Everything the worker does not explicitly handle passes through
 * untouched: API, WebDAV and health requests (including file downloads) are never answered
 * from a cache, so no user data can be served stale or kept there.
 */

export type Strategy = "pass" | "cache-first" | "network-first";

export interface RequestLike {
  url: string;
  method: string;
  mode: string;
}

export function strategy(request: RequestLike, { origin, precache }: { origin: string; precache: ReadonlySet<string> }): Strategy {
  if (request.method !== "GET") return "pass";
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return "pass";
  }
  if (url.origin !== origin) return "pass";
  const path = url.pathname;
  if (path === "/api" || path.startsWith("/api/") || path === "/dav" || path.startsWith("/dav/") || path === "/healthz") return "pass";
  if (precache.has(path)) return "cache-first";
  if (request.mode === "navigate") return "network-first";
  return "pass";
}

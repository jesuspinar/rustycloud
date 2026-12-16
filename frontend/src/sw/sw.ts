/// <reference lib="webworker" />
import { strategy } from "./strategy";

/**
 * The offline shell (spec 007 Story 4, contract §2, research R2–R4). It keeps exactly the
 * files of this build that the interface needs, so rustycloud opens without a connection, and
 * nothing else: no API response and no file content is ever put in a cache. Built as a classic
 * script by `scripts/vite-plugin-offline-shell.ts`, which replaces `self.__SHELL__` with this
 * build's file list and version.
 */

interface Shell {
  version: string;
  files: string[];
}

declare const self: ServiceWorkerGlobalScope & { __SHELL__: Shell };

const SHELL = self.__SHELL__;
const CACHE = `rustycloud-shell-${SHELL.version}`;
const PRECACHE = new Set(SHELL.files);
/** Past this, a navigation falls back to the kept shell (SC-009: the interface within 3 s). */
const NAVIGATION_TIMEOUT_MS = 2500;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      // All or nothing: a failed fetch fails the install and the previous worker stays.
      const cache = await caches.open(CACHE);
      await cache.addAll(SHELL.files);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith("rustycloud-shell-") && key !== CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const decision = strategy(event.request, { origin: self.location.origin, precache: PRECACHE });
  if (decision === "pass") return;
  event.respondWith(decision === "cache-first" ? cacheFirst(event.request) : networkFirst(event.request));
});

async function cacheFirst(request: Request): Promise<Response> {
  const kept = await caches.match(request, { cacheName: CACHE, ignoreSearch: true });
  return kept ?? fetch(request);
}

/** Online, exactly as without the worker; offline (or too slow), the kept `index.html`. */
async function networkFirst(request: Request): Promise<Response> {
  const network = fetch(request);
  network.catch(() => undefined);
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), NAVIGATION_TIMEOUT_MS));
  try {
    const response = await Promise.race([network, timeout]);
    if (response) return response;
  } catch {
    // No connection: fall back below.
  }
  const shell = await caches.match("/index.html", { cacheName: CACHE });
  return shell ?? network;
}

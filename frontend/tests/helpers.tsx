import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { vi } from "vitest";
import { AuthProvider } from "@/auth/AuthContext";

type Handler = (url: string, init: RequestInit) => { status: number; body?: unknown } | undefined;

/** Replaces `fetch` with a router of canned JSON responses. Returns the mock to inspect calls. */
export function mockFetch(handler: Handler) {
  const fn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input.toString();
    const r = handler(url, { method: "GET", ...init }) ?? { status: 404, body: { code: "not_found", message: "Not found." } };
    const text = r.body === undefined ? "" : JSON.stringify(r.body);
    return new Response(r.status === 204 ? null : text, { status: r.status, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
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

export const ME = { id: 1, username: "alice", role: "admin", quota_bytes: null, used_bytes: 0 };

type Viewport = "narrow" | "wide";
const listeners = new Set<() => void>();
let current: Viewport = "wide";

function matches(query: string): boolean {
  if (query.includes("max-width")) return current === "narrow";
  if (query.includes("pointer: coarse")) return current === "narrow";
  return false;
}

/**
 * Pretends the window is a phone (390 px, coarse pointer) or a desktop (1280 px, fine pointer).
 * Stubs `matchMedia` and `innerWidth`, which `useIsMobile()` reads (research R1, R10).
 */
export function setViewport(kind: Viewport) {
  current = kind;
  listeners.clear();
  vi.stubGlobal("innerWidth", kind === "narrow" ? 390 : 1280);
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return matches(query);
    },
    media: query,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  }));
}

/** Switches the stubbed viewport and notifies every `matchMedia` listener (rotation or resize). */
export function fireViewportChange(kind: Viewport) {
  current = kind;
  vi.stubGlobal("innerWidth", kind === "narrow" ? 390 : 1280);
  for (const fn of [...listeners]) fn();
}

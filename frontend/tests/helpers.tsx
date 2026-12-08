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

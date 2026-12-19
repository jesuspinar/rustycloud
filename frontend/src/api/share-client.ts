import { ApiError, encodePath, errorFrom } from "@/api/client";
import type { Entry, Listing, ShareInfo } from "@/api/types";

/**
 * The visitor's API for one link (spec 008 research R15): `/api/v1/public/s/<token>…` only.
 * Unlike `api` in `client.ts`, a 401 here means "this link is protected" and never sends the
 * visitor to the sign-in page, and nothing from a signed-in account is used.
 */

/** What opening a link can give. */
export type InfoResult = { ok: ShareInfo } | "locked" | "unavailable" | { rateLimited: number };

export interface ShareClient {
  info(): Promise<InfoResult>;
  unlock(password: string): Promise<void>;
  tree(path: string): Promise<Listing>;
  mkdir(path: string): Promise<Entry>;
  contentUrl(path: string): string;
  archiveUrl(dir: string, names?: string[]): string;
}

/** `Retry-After` in seconds, or a minute when missing. */
function retryAfter(res: Response): number {
  const n = Number(res.headers.get("Retry-After"));
  return Number.isFinite(n) && n > 0 ? n : 60;
}

export function shareClient(token: string): ShareClient {
  const base = `/api/v1/public/s/${encodeURIComponent(token)}`;

  async function call(method: string, tail: string, body?: unknown): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(base + tail, {
        method,
        credentials: "same-origin",
        headers: body !== undefined ? { "Content-Type": "application/json" } : {},
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new ApiError(0, "network", "Cannot reach the server.");
    }
    if (!res.ok) throw await errorFrom(res);
    return res;
  }

  return {
    async info() {
      let res: Response;
      try {
        res = await fetch(base, { credentials: "same-origin" });
      } catch {
        throw new ApiError(0, "network", "Cannot reach the server.");
      }
      if (res.ok) return { ok: (await res.json()) as ShareInfo };
      if (res.status === 429) return { rateLimited: retryAfter(res) };
      const err = await errorFrom(res);
      if (err.code === "link_locked") return "locked";
      if (err.code === "link_unavailable") return "unavailable";
      throw err;
    },
    async unlock(password) {
      await call("POST", "/unlock", { password });
    },
    async tree(path) {
      const res = await call("GET", `/tree/${encodePath(path)}`);
      return (await res.json()) as Listing;
    },
    async mkdir(path) {
      const res = await call("POST", "/folders", { path });
      return (await res.json()) as Entry;
    },
    contentUrl(path) {
      return `${base}/content/${encodePath(path)}`;
    },
    archiveUrl(dir, names = []) {
      const q = new URLSearchParams({ dir });
      for (const n of names) q.append("name", n);
      return `${base}/archive?${q.toString()}`;
    },
  };
}

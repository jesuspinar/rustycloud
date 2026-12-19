import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, setUnauthorizedHandler } from "@/api/client";
import { shareClient } from "@/api/share-client";
import { createFakeServer } from "./fake-server";

// Spec 008 research R15: the share page talks only to /api/v1/public/s/<token>, and a 401 from
// it (a locked link) never sends the visitor to the sign-in page.

const TOKEN = "A".repeat(43);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("shareClient", () => {
  it("builds addresses under the link's public prefix", () => {
    const c = shareClient(TOKEN);
    expect(c.contentUrl("/Day 2/a b.jpg")).toBe(`/api/v1/public/s/${TOKEN}/content/Day%202/a%20b.jpg`);
    expect(c.contentUrl("/")).toBe(`/api/v1/public/s/${TOKEN}/content/`);
    expect(c.archiveUrl("/Day 2")).toBe(`/api/v1/public/s/${TOKEN}/archive?dir=%2FDay+2`);
    expect(c.archiveUrl("/", ["a.jpg"])).toBe(`/api/v1/public/s/${TOKEN}/archive?dir=%2F&name=a.jpg`);
  });

  it("maps the link's answers to states", async () => {
    const server = createFakeServer({
      user: null,
      files: { "/Holiday/a.jpg": "a" },
      shares: [{ token: TOKEN, path: "/Holiday", kind: "folder" }],
    });
    const c = shareClient(TOKEN);
    const info = await c.info();
    expect(info).toEqual({ ok: expect.objectContaining({ name: "Holiday", kind: "folder" }) });
    const listing = await c.tree("/");
    expect(listing.entries.map((e) => e.path)).toEqual(["/a.jpg"]);
    for (const call of server.fetch.mock.calls) {
      expect((call[1] as RequestInit | undefined)?.credentials).toBe("same-origin");
    }

    server.shares[0].password = "correct horse battery";
    expect(await c.info()).toBe("locked");
    await expect(c.unlock("wrong-password")).rejects.toMatchObject({ code: "wrong_password" });
    await c.unlock("correct horse battery");
    expect(await c.info()).toHaveProperty("ok");

    server.rateLimit(120);
    expect(await c.info()).toEqual({ rateLimited: 120 });
    server.rateLimit(null);

    server.shares[0].state = "expired";
    expect(await c.info()).toBe("unavailable");
    expect(await shareClient("not-a-token").info()).toBe("unavailable");
  });

  it("never calls the owner's sign-in redirect", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    createFakeServer({
      user: null,
      files: { "/Holiday/a.jpg": "a" },
      shares: [{ token: TOKEN, path: "/Holiday", password: "correct horse battery" }],
    });
    const c = shareClient(TOKEN);
    expect(await c.info()).toBe("locked");
    const err = await c.tree("/").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("link_locked");
    expect(handler).not.toHaveBeenCalled();
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, holdUnauthorized, setUnauthorizedHandler } from "@/api/client";
import { mockFetch } from "./helpers";

// Spec 006 FR-014, research R8: while the editor holds unsaved text, a 401 must not send the
// page to the sign-in screen (which would discard the text).

const unauthorized = () => mockFetch(() => ({ status: 401, body: { code: "unauthenticated", message: "Sign in." } }));

describe("holdUnauthorized", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("redirects on 401 when nothing holds it", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    unauthorized();
    await expect(api.get("/tree/")).rejects.toBeInstanceOf(ApiError);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("still throws but does not redirect while held, and redirects again once released", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    unauthorized();
    holdUnauthorized(true);
    const err = await api.get("/tree/").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(401);
    expect(handler).not.toHaveBeenCalled();

    holdUnauthorized(false);
    await api.get("/tree/").catch(() => {});
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("counts holders, so every holder must release before redirects resume", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    unauthorized();
    holdUnauthorized(true);
    holdUnauthorized(true);
    holdUnauthorized(false);
    await api.get("/tree/").catch(() => {});
    expect(handler).not.toHaveBeenCalled();
    holdUnauthorized(false);
    await api.get("/tree/").catch(() => {});
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("never goes below zero holders", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    unauthorized();
    holdUnauthorized(false);
    holdUnauthorized(false);
    holdUnauthorized(true);
    await api.get("/tree/").catch(() => {});
    expect(handler).not.toHaveBeenCalled();
    holdUnauthorized(false);
  });
});

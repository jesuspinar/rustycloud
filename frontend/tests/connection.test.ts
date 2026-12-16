import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api/client";
import { classify, connectionState, probeNow, reportOutcome, setProbeWanted, startConnection, subscribeConnection } from "@/offline/connection";
import { createFakeServer } from "./fake-server";
import { installOfflineEnv, setNavigatorOnline, setVisibility } from "./helpers";

// Spec 007 research R5, data-model.md "Connection state.value", contract §1.

beforeEach(() => {
  installOfflineEnv();
  setVisibility("visible");
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const probes = (fetch: ReturnType<typeof createFakeServer>["fetch"]) => fetch.mock.calls.filter(([u]) => String(u).endsWith("/healthz")).length;

describe("classify", () => {
  it("treats network failures and gateway errors as unreachable, everything else as reachable", () => {
    expect(classify(new TypeError("Failed to fetch"))).toBe("network");
    for (const status of [502, 503, 504]) expect(classify(new Response("", { status }))).toBe("gateway");
    for (const status of [200, 401, 404, 412, 413, 500, 507]) expect(classify(new Response(null, { status: status === 200 ? 200 : status }))).toBe("ok");
  });
});

describe("state", () => {
  it("follows reported outcomes and notifies subscribers", () => {
    const seen: string[] = [];
    const off = subscribeConnection((s) => seen.push(s));
    expect(connectionState()).toBe("online");
    reportOutcome("network");
    expect(connectionState()).toBe("offline");
    reportOutcome("ok");
    reportOutcome("gateway");
    off();
    expect(seen).toEqual(["offline", "online", "offline"]);
  });

  it("is reported by every api request", async () => {
    const server = createFakeServer({ files: { "/a.txt": "a" } });
    server.down();
    await expect(api.get("/tree/")).rejects.toMatchObject({ code: "network" });
    expect(connectionState()).toBe("offline");
    server.up();
    await api.get("/tree/");
    expect(connectionState()).toBe("online");
    server.gateway(502);
    await expect(api.get("/tree/")).rejects.toBeTruthy();
    expect(connectionState()).toBe("offline");
    server.up();
    await expect(api.get("/tree/missing")).rejects.toMatchObject({ code: "not_found" });
    expect(connectionState()).toBe("online");
  });
});

describe("probe", () => {
  it("probes /healthz every 10 s while offline and visible, and goes online on 200", async () => {
    vi.useFakeTimers();
    const server = createFakeServer();
    startConnection();
    reportOutcome("network");
    server.down();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(probes(server.fetch)).toBe(1);
    expect(connectionState()).toBe("offline");

    setVisibility("hidden");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(probes(server.fetch)).toBe(1);

    server.up();
    setVisibility("visible"); // an immediate probe
    await vi.advanceTimersByTimeAsync(0);
    expect(probes(server.fetch)).toBe(2);
    expect(connectionState()).toBe("online");

    // Online and nothing pending: no more probes.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(probes(server.fetch)).toBe(2);
  });

  it("keeps probing while pending saves exist, even online", async () => {
    vi.useFakeTimers();
    const server = createFakeServer();
    startConnection();
    setProbeWanted(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(probes(server.fetch)).toBe(2);
    setProbeWanted(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(probes(server.fetch)).toBe(2);
  });

  it("stays offline on 503 from /healthz", async () => {
    const server = createFakeServer();
    server.gateway(503);
    await probeNow();
    expect(connectionState()).toBe("offline");
  });

  it("probes at once on the online event and on focus", async () => {
    const server = createFakeServer();
    startConnection();
    reportOutcome("network");
    setNavigatorOnline(true);
    await vi.waitFor(() => expect(connectionState()).toBe("online"));
    expect(probes(server.fetch)).toBe(1);
    reportOutcome("network");
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(probes(server.fetch)).toBe(2));
  });

  it("skips the request when the browser says it has no network", async () => {
    const server = createFakeServer();
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    await probeNow();
    expect(probes(server.fetch)).toBe(0);
    expect(connectionState()).toBe("offline");
  });
});

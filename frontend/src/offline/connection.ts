import { env } from "./env";

/**
 * Whether this tab can reach its rustycloud server (spec 007 research R5, data-model.md
 * "Connection state"). "Offline" means the server cannot be reached, which includes a working
 * network and a stopped server, so the state follows real request outcomes and a `/healthz`
 * probe; `navigator.onLine` is only trusted when it says there is no network at all.
 */

export type ConnectionState = "online" | "offline";
export type Outcome = "ok" | "network" | "gateway";

/** How often to probe while offline or while pending saves wait (SC-002: ≤ 30 s). */
export const PROBE_INTERVAL_MS = 10_000;

type Listener = (state: ConnectionState) => void;

let state: ConnectionState = "online";
let probeWanted = false;
let started = false;
let timer: unknown = null;
let probing: Promise<void> | null = null;
const listeners = new Set<Listener>();
const cleanups: (() => void)[] = [];

/** Sorts a `fetch` result: a rejection or a gateway error means the server is unreachable. */
export function classify(result: Response | unknown): Outcome {
  if (result instanceof Response) return result.status === 502 || result.status === 503 || result.status === 504 ? "gateway" : "ok";
  return "network";
}

export function connectionState(): ConnectionState {
  return state;
}

export function subscribeConnection(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function setState(next: ConnectionState) {
  if (next === state) return;
  state = next;
  for (const fn of [...listeners]) fn(next);
  schedule();
}

/** Every request to the server reports its outcome here. */
export function reportOutcome(outcome: Outcome) {
  setState(outcome === "ok" ? "online" : "offline");
}

/** Reports a `fetch` result or error (code that calls `fetch` directly). */
export function reportFetchOutcome(result: Response | unknown) {
  reportOutcome(classify(result));
}

const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";

/** Checks `/healthz` now (public, tiny, reveals nothing). */
export function probeNow(): Promise<void> {
  if (probing) return probing;
  probing = (async () => {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setState("offline");
      return;
    }
    try {
      const res = await fetch("/healthz", { cache: "no-store", credentials: "omit" });
      setState(res.ok ? "online" : classify(res) === "gateway" ? "offline" : "online");
    } catch {
      setState("offline");
    }
  })().finally(() => {
    probing = null;
    schedule();
  });
  return probing;
}

function schedule() {
  if (timer !== null) {
    env().clearTimer(timer);
    timer = null;
  }
  if (!started || !visible() || (state === "online" && !probeWanted)) return;
  timer = env().setTimer(() => {
    timer = null;
    void probeNow();
  }, PROBE_INTERVAL_MS);
}

/** Pending saves are waiting: keep probing even while online (research R12). */
export function setProbeWanted(wanted: boolean) {
  if (probeWanted === wanted) return;
  probeWanted = wanted;
  schedule();
}

/** Listens to the browser's hints and starts the probe loop (once per page). */
export function startConnection() {
  if (started) return;
  started = true;
  const now = () => {
    if (visible()) void probeNow();
    else schedule();
  };
  const onVisibility = () => (visible() ? void probeNow() : schedule());
  const onOffline = () => setState("offline");
  window.addEventListener("online", now);
  window.addEventListener("offline", onOffline);
  window.addEventListener("focus", now);
  document.addEventListener("visibilitychange", onVisibility);
  cleanups.push(
    () => window.removeEventListener("online", now),
    () => window.removeEventListener("offline", onOffline),
    () => window.removeEventListener("focus", now),
    () => document.removeEventListener("visibilitychange", onVisibility),
  );
  schedule();
}

/** Back to the start state (tests). */
export function resetConnection() {
  for (const c of cleanups.splice(0)) c();
  if (timer !== null) env().clearTimer(timer);
  timer = null;
  started = false;
  probeWanted = false;
  probing = null;
  state = "online";
  listeners.clear();
}

/**
 * The browser parts offline editing depends on, in one replaceable object (spec 007 research
 * R14), so tests can swap in an in-memory IndexedDB, fake locks and a controllable clock.
 * Production uses the real globals; nothing here is persisted or configurable.
 */

export interface ChannelLike {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  close(): void;
}

export interface LocksLike {
  request<T>(name: string, options: { ifAvailable?: boolean }, callback: (lock: unknown) => Promise<T>): Promise<T>;
}

export interface OfflineEnv {
  indexedDB: IDBFactory | null;
  /** A cross-tab channel, or `null` where there is none (each tab then works on its own). */
  createChannel(name: string): ChannelLike | null;
  /** Web Locks, or `null` (insecure contexts and older browsers): only an optimization (R7). */
  locks: LocksLike | null;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(id: unknown): void;
  /** Asks the browser to keep this site's storage (research R11). */
  persistStorage(): Promise<boolean>;
  /** Service workers need a secure context (research R4). */
  isSecureContext: boolean;
  /** Reloads the page (a newer database version was opened by another tab). */
  reload(): void;
}

function browserEnv(): OfflineEnv {
  const g = globalThis as typeof globalThis & { indexedDB?: IDBFactory };
  const nav = typeof navigator !== "undefined" ? (navigator as Navigator & { locks?: LocksLike }) : undefined;
  return {
    indexedDB: g.indexedDB ?? null,
    createChannel: (name) => (typeof BroadcastChannel === "function" ? (new BroadcastChannel(name) as ChannelLike) : null),
    locks: nav?.locks ?? null,
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    persistStorage: async () => {
      try {
        return (await nav?.storage?.persist?.()) ?? false;
      } catch {
        return false;
      }
    },
    isSecureContext: typeof window !== "undefined" ? window.isSecureContext : false,
    reload: () => window.location.reload(),
  };
}

let current: OfflineEnv | null = null;

export function env(): OfflineEnv {
  current ??= browserEnv();
  return current;
}

/** Replaces parts of the environment (tests). */
export function setEnv(parts: Partial<OfflineEnv>) {
  current = { ...env(), ...parts };
}

/** Back to the real browser globals (tests). */
export function resetEnv() {
  current = null;
}

import { env, type ChannelLike } from "./env";

/**
 * Change notices between the tabs of one browser (spec 007 research R7). A tab also delivers
 * its own notices to its own subscribers, so the UI follows one code path whatever tab made a
 * change. Notices carry no file text.
 */

export type OfflineMessage =
  /** A pending save or offline copy of `path` was written or removed. */
  | { type: "changed"; accountKey: string; path: string }
  /** The pending save `revision` of `path` was uploaded; the stored file now has `etag`. */
  | { type: "uploaded"; accountKey: string; path: string; revision: number; etag: string }
  /** The account signed out in some tab (research R9). */
  | { type: "signed-out"; accountKey: string };

type Listener = (message: OfflineMessage) => void;

const NAME = "rustycloud-offline";
const listeners = new Set<Listener>();
let channel: ChannelLike | null | undefined;

function deliver(message: OfflineMessage) {
  for (const fn of [...listeners]) {
    try {
      fn(message);
    } catch {
      // One failing subscriber must not stop the others.
    }
  }
}

function ensureChannel(): ChannelLike | null {
  if (channel !== undefined) return channel;
  try {
    channel = env().createChannel(NAME);
  } catch {
    channel = null;
  }
  channel?.addEventListener("message", (e) => {
    const m = e.data as OfflineMessage | undefined;
    if (m && typeof m === "object" && typeof m.type === "string") deliver(m);
  });
  return channel;
}

/** Tells this tab (asynchronously) and every other tab. */
export function notify(message: OfflineMessage) {
  queueMicrotask(() => deliver(message));
  try {
    ensureChannel()?.postMessage(message);
  } catch {
    // A closed channel: other tabs catch up at their next read.
  }
}

/** Calls `fn` for every notice; returns the unsubscribe function. */
export function subscribe(fn: Listener): () => void {
  ensureChannel();
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Drops subscribers and the channel (tests). */
export function resetChannel() {
  listeners.clear();
  try {
    channel?.close();
  } catch {
    // Already closed.
  }
  channel = undefined;
}

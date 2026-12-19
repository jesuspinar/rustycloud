import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { OWNER_CONTENT, useContentSource, type ContentSource } from "@/lib/content-source";
import type { Entry } from "@/api/types";
import { viewableKind, viewableMime } from "@/lib/viewable";

/** Why an image could not be fetched (contract §4); decoding failures are the `<img>`'s own. */
export type FetchFailure = "gone" | "network";

export type ImageLoad =
  | { status: "loading"; received: number; total: number | null }
  | { status: "ready"; url: string }
  | { status: "error"; reason: FetchFailure };

/** Images above this many bytes are never fetched without asking (FR-010a; decimal MB). */
export const LARGE_IMAGE_BYTES = 25_000_000;

interface Item {
  load: ImageLoad;
  controller: AbortController;
  url: string | null;
  /** The URL was revoked after an SVG was shown; the next viewer of it fetches it again. */
  released: boolean;
}

const LOADING: ImageLoad = { status: "loading", received: 0, total: null };

function keyOf(entry: Entry): string {
  return `${entry.path}\n${entry.etag}`;
}

/**
 * The images of one viewer session in memory (research R3, data-model.md "Image cache").
 *
 * Each image is downloaded once into a blob whose type comes only from the file name
 * (`viewableMime`), never from the response, so no file can make the browser treat it as
 * anything but that image type (FR-025). The viewer keeps the current image and its
 * neighbours (`retain`), prefetches the neighbours (`prefetch`), and `clear`s everything when it
 * closes; dropping an entry aborts its download and revokes its object URL.
 */
export class ImageCache {
  private items = new Map<string, Item>();

  /** `source`: where bytes come from (the owner's files, or a share link; spec 008). */
  constructor(private readonly source: ContentSource = OWNER_CONTENT) {}
  private listeners = new Map<string, Set<() => void>>();

  /** The current state of `entry`'s download; `loading` before it starts. */
  snapshot(entry: Entry): ImageLoad {
    return this.items.get(keyOf(entry))?.load ?? LOADING;
  }

  /** Watches `entry`, downloading it if it is not in memory (or was released). */
  subscribe(entry: Entry, listener: () => void): () => void {
    const key = keyOf(entry);
    const set = this.listeners.get(key) ?? new Set();
    set.add(listener);
    this.listeners.set(key, set);
    const item = this.items.get(key);
    if (!item || item.released) this.start(entry);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(key);
    };
  }

  /**
   * Downloads a neighbour ahead of time, unless it is not an image, is an SVG (never kept, R3),
   * or is over 25 MB (only fetched when asked for, FR-010a).
   */
  prefetch(entry: Entry) {
    if (entry.kind !== "file" || viewableKind(entry.name) !== "image") return;
    if (viewableMime(entry.name) === "image/svg+xml" || (entry.size ?? 0) > LARGE_IMAGE_BYTES) return;
    if (!this.items.has(keyOf(entry))) this.start(entry);
  }

  /** Starts `entry` over, e.g. after a network failure ("Try again"). */
  reload(entry: Entry) {
    this.evict(keyOf(entry));
    this.start(entry);
  }

  /** Revokes the URL of an image that is on screen and must not be kept (SVG, research R3). */
  release(entry: Entry) {
    const item = this.items.get(keyOf(entry));
    if (!item || !item.url) return;
    URL.revokeObjectURL(item.url);
    item.released = true;
  }

  /** Drops every image except `keep`: aborts their downloads and revokes their URLs. */
  retain(keep: Entry[]) {
    const keys = new Set(keep.map(keyOf));
    for (const key of [...this.items.keys()]) if (!keys.has(key)) this.evict(key);
  }

  /** Drops everything (the viewer closed). */
  clear() {
    for (const key of [...this.items.keys()]) this.evict(key);
  }

  private evict(key: string) {
    const item = this.items.get(key);
    if (!item) return;
    item.controller.abort();
    if (item.url && !item.released) URL.revokeObjectURL(item.url);
    this.items.delete(key);
  }

  private start(entry: Entry) {
    const key = keyOf(entry);
    this.evict(key);
    const item: Item = {
      load: { status: "loading", received: 0, total: entry.size ?? null },
      controller: new AbortController(),
      url: null,
      released: false,
    };
    this.items.set(key, item);
    const update = (load: ImageLoad) => {
      if (item.controller.signal.aborted) return;
      item.load = load;
      for (const fn of [...(this.listeners.get(key) ?? [])]) fn();
    };
    void this.download(entry, item, update);
  }

  private async download(entry: Entry, item: Item, update: (load: ImageLoad) => void) {
    const { signal } = item.controller;
    let res: Response;
    try {
      res = await fetch(this.source.contentUrl(entry.path), { credentials: "same-origin", signal });
    } catch {
      return update({ status: "error", reason: "network" });
    }
    if (res.status === 401) this.source.onUnauthorized();
    if (res.status === 404) return update({ status: "error", reason: "gone" });
    if (!res.ok) return update({ status: "error", reason: "network" });

    const header = Number(res.headers.get("Content-Length"));
    const total = Number.isFinite(header) && header > 0 ? header : (entry.size ?? null);
    const chunks: Uint8Array[] = [];
    let received = 0;
    try {
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          received += value.byteLength;
          update({ status: "loading", received, total });
        }
      } else {
        chunks.push(new Uint8Array(await res.arrayBuffer()));
      }
    } catch {
      return update({ status: "error", reason: "network" });
    }
    if (signal.aborted) return;
    const blob = new Blob(chunks as BlobPart[], { type: viewableMime(entry.name) ?? "application/octet-stream" });
    item.url = URL.createObjectURL(blob);
    update({ status: "ready", url: item.url });
  }
}

/**
 * One image from `cache`, or from a cache of its own (dropped when the component goes away)
 * when none is given.
 */
export function useImageBlob(entry: Entry, cache?: ImageCache): { load: ImageLoad; retry: () => void; release: () => void } {
  const source = useContentSource();
  const [own] = useState(() => (cache ? null : new ImageCache(source)));
  const store = cache ?? own!;
  useEffect(() => (own ? () => own.clear() : undefined), [own]);

  const key = keyOf(entry);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` identifies `entry`
  const subscribe = useCallback((listener: () => void) => store.subscribe(entry, listener), [store, key]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` identifies `entry`
  const getSnapshot = useCallback(() => store.snapshot(entry), [store, key]);
  const load = useSyncExternalStore(subscribe, getSnapshot);

  const shown: ImageLoad = load.status === "loading" && load.total === null ? { status: "loading", received: load.received, total: entry.size ?? null } : load;
  return {
    load: shown,
    retry: () => store.reload(entry),
    release: () => store.release(entry),
  };
}

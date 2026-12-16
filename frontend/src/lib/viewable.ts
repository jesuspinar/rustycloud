import type { Entry } from "@/api/types";

/** What the viewer can show (spec FR-002, data-model.md "Viewable kind"). */
export type ViewableKind = "image" | "pdf";

/**
 * The only file types the viewer shows, by lower-cased extension (research R2). An image's blob
 * type always comes from this table, never from the file or the server, so nothing a viewed
 * file contains can make the browser treat it as a page or a script (FR-025).
 */
const TYPES: Record<string, { kind: ViewableKind; mime: string | null }> = {
  jpg: { kind: "image", mime: "image/jpeg" },
  jpeg: { kind: "image", mime: "image/jpeg" },
  jpe: { kind: "image", mime: "image/jpeg" },
  jfif: { kind: "image", mime: "image/jpeg" },
  png: { kind: "image", mime: "image/png" },
  gif: { kind: "image", mime: "image/gif" },
  webp: { kind: "image", mime: "image/webp" },
  avif: { kind: "image", mime: "image/avif" },
  bmp: { kind: "image", mime: "image/bmp" },
  svg: { kind: "image", mime: "image/svg+xml" },
  pdf: { kind: "pdf", mime: null },
};

/** The lower-cased text after the last dot, or `null` for no dot, a trailing dot, or a hidden file such as `.pdf`. */
export function extension(name: string): string | null {
  const dot = name.lastIndexOf(".");
  // No dot, a trailing dot, or only a leading dot (".pdf" is a hidden file named "pdf").
  if (dot <= 0 || dot === name.length - 1) return null;
  return name.slice(dot + 1).toLowerCase();
}

function lookup(name: string) {
  const ext = extension(name);
  return ext !== null && Object.hasOwn(TYPES, ext) ? TYPES[ext] : null;
}

/** `"image"`, `"pdf"`, or `null` when a file with this name is not viewable. */
export function viewableKind(name: string): ViewableKind | null {
  return lookup(name)?.kind ?? null;
}

/** The fixed blob type for a viewable image; `null` for PDFs and anything not viewable. */
export function viewableMime(name: string): string | null {
  return lookup(name)?.mime ?? null;
}

/** Whether opening this entry shows the viewer (files only; folders never). */
export function isViewable(entry: Entry): boolean {
  return entry.kind === "file" && viewableKind(entry.name) !== null;
}

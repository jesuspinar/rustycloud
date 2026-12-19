import { encodePath } from "@/api/client";
import { searchParam } from "@/lib/routes";

/**
 * Addresses of share pages (spec 008 contract §1): `/s/<token>` is the shared item,
 * `/s/<token>/<folder path>` a folder inside a folder link (segments encoded like `/files/…`),
 * and `?view=<name>` the viewer, as in spec 004.
 */

export interface ShareLocation {
  token: string;
  /** The shown folder, relative to the shared folder (`/` is the shared folder itself). */
  folderPath: string;
  /** The file name in `?view=`, or `null`. */
  view: string | null;
}

/** The address of a folder inside a link. */
export function shareRoute(token: string, folderPath = "/"): string {
  const encoded = encodePath(folderPath);
  return encoded ? `/s/${token}/${encoded}` : `/s/${token}`;
}

/** The address of the viewer showing `name` in `folderPath` of a link. */
export function shareViewerRoute(token: string, folderPath: string, name: string): string {
  return `${shareRoute(token, folderPath)}?view=${encodeURIComponent(name)}`;
}

/** Reads a share page address, or `null` when it is not one. Malformed segments make it `null`. */
export function parseShareLocation(pathname: string, search: string): ShareLocation | null {
  const m = /^\/s\/([^/]*)(\/.*)?$/.exec(pathname);
  if (!m) return null;
  const [, token, rest = ""] = m;
  try {
    const segs = rest
      .split("/")
      .filter((s) => s !== "")
      .map((s) => decodeURIComponent(s));
    if (segs.some((s) => s === "." || s === ".." || s.includes("/"))) return null;
    return { token: decodeURIComponent(token), folderPath: `/${segs.join("/")}`, view: searchParam(search, "view") };
  } catch {
    return null;
  }
}

import { encodePath } from "@/api/client";

/** The route of a folder in the file browser. */
export function folderRoute(path: string): string {
  const encoded = encodePath(path);
  return encoded ? `/files/${encoded}` : "/files";
}

/**
 * The address of the viewer showing `name` in folder `dir` (research R6, contract §2):
 * the folder route plus `?view=<file name>`.
 */
export function viewerRoute(dir: string, name: string): string {
  return `${folderRoute(dir)}?view=${encodeURIComponent(name)}`;
}

/**
 * The file name in a `?view=` query, or `null`. It is only a name to look up in the folder
 * listing, never a path (data-model.md "Viewer route.view").
 */
export function viewParam(search: string): string | null {
  const raw = search
    .replace(/^\?/, "")
    .split("&")
    .find((p) => p.startsWith("view="));
  if (raw === undefined) return null;
  try {
    const name = decodeURIComponent(raw.slice("view=".length).replace(/\+/g, " "));
    return name === "" ? null : name;
  } catch {
    return null;
  }
}

/** The folder path for the raw, still percent-encoded part of the URL after `/files/`. */
export function folderFromRoute(splat: string | undefined): string {
  const segments = (splat ?? "")
    .split("/")
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
  return `/${segments.join("/")}`;
}

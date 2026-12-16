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
 * The address of the editor showing `name` in folder `dir` (spec 006 research R7, contract §2):
 * the folder route (data-model.md "Editor route.folder") plus `?edit=<file name>`.
 */
export function editorRoute(dir: string, name: string): string {
  return `${folderRoute(dir)}?edit=${encodeURIComponent(name)}`;
}

/** The decoded value of `key` in a query string, or `null` when missing, empty or malformed. */
export function searchParam(search: string, key: string): string | null {
  const prefix = `${key}=`;
  const raw = search
    .replace(/^\?/, "")
    .split("&")
    .find((p) => p.startsWith(prefix));
  if (raw === undefined) return null;
  try {
    const value = decodeURIComponent(raw.slice(prefix.length).replace(/\+/g, " "));
    return value === "" ? null : value;
  } catch {
    return null;
  }
}

/**
 * The file name in a `?view=` query, or `null`. It is only a name to look up in the folder
 * listing, never a path (data-model.md "Viewer route.view").
 */
export function viewParam(search: string): string | null {
  return searchParam(search, "view");
}

/**
 * Which overlay the address asks for: the editor (`?edit=`, data-model.md "Editor route.edit")
 * or the viewer (`?view=`). `edit` wins when both are present. Either is only a name to look up
 * in the folder listing, never a path.
 */
export function openTarget(search: string): { kind: "edit" | "view"; name: string } | null {
  const edit = searchParam(search, "edit");
  if (edit !== null) return { kind: "edit", name: edit };
  const view = viewParam(search);
  return view === null ? null : { kind: "view", name: view };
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

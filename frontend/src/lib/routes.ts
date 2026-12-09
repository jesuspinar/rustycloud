import { encodePath } from "@/api/client";

/** The route of a folder in the file browser. */
export function folderRoute(path: string): string {
  const encoded = encodePath(path);
  return encoded ? `/files/${encoded}` : "/files";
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

/** Decimal units, matching the server's messages: "9.8 GB", "100 MB". */
export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return "";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  if (n < 1000) return `${n} B`;
  let v = n;
  let u = 0;
  while (v >= 1000 && u < units.length - 1) {
    v /= 1000;
    u++;
  }
  const text = v < 10 ? v.toFixed(1).replace(/\.0$/, "") : v.toFixed(0);
  return `${text} ${units[u]}`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** The parent of a `/`-separated path ("/" for top-level items). */
export function parentPath(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

export function joinPath(dir: string, name: string): string {
  return dir === "/" ? `/${name}` : `${dir}/${name}`;
}

const SIZE_UNITS: Record<string, number> = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12 };

/**
 * Reads a storage limit typed by a person: "500 MB", "10gb", "1.5 TB" (decimal units, as
 * `formatBytes` writes them; a bare number means GB). Empty means no limit (`null`).
 * Returns `undefined` when the text is not a positive size.
 */
export function parseSize(text: string): number | null | undefined {
  const t = text.trim().toLowerCase().replace(",", ".");
  if (t === "") return null;
  const m = t.match(/^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb|tb)?$/);
  if (!m) return undefined;
  const bytes = Math.round(Number(m[1]) * SIZE_UNITS[m[2] ?? "gb"]);
  return bytes >= 1 && Number.isSafeInteger(bytes) ? bytes : undefined;
}

/** "just now", "3 minutes ago", "1 hour ago", "2 days ago" (spec 007 contract §5 "Pending list"). */
export function formatRelative(ms: number, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - ms) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

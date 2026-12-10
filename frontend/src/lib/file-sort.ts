import type { Entry } from "@/api/types";

export type SortKey = "name" | "size" | "modified";

/** How a file list is ordered (data-model.md `SortState.key`, `SortState.dir`). */
export interface SortState {
  key: SortKey;
  dir: 1 | -1;
}

export const DEFAULT_SORT: SortState = { key: "name", dir: 1 };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Folders first, then by the chosen key; ties are broken by name. */
export function compare(a: Entry, b: Entry, sort: SortState): number {
  if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
  const byName = collator.compare(a.name, b.name);
  const primary =
    sort.key === "size"
      ? (a.size ?? 0) - (b.size ?? 0)
      : sort.key === "modified"
        ? Date.parse(a.modified) - Date.parse(b.modified)
        : byName;
  return primary !== 0 ? primary * sort.dir : byName;
}

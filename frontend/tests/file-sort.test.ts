import { describe, expect, it } from "vitest";
import type { Entry } from "@/api/types";
import { compare, DEFAULT_SORT, type SortState } from "@/lib/file-sort";

function entry(name: string, kind: "file" | "folder", size: number | undefined, modified: string): Entry {
  return { name, path: `/${name}`, kind, size, modified, etag: name };
}

const ENTRIES: Entry[] = [
  entry("file-10.txt", "file", 50, "2026-03-01T00:00:00Z"),
  entry("Zeta", "folder", undefined, "2026-01-01T00:00:00Z"),
  entry("file-2.txt", "file", 500, "2026-01-15T00:00:00Z"),
  entry("alpha", "folder", undefined, "2026-02-01T00:00:00Z"),
  entry("same.txt", "file", 50, "2026-02-01T00:00:00Z"),
];

const sorted = (sort: SortState) => [...ENTRIES].sort((a, b) => compare(a, b, sort)).map((e) => e.name);

describe("file-sort", () => {
  it("defaults to name, ascending", () => {
    expect(DEFAULT_SORT).toEqual({ key: "name", dir: 1 });
  });

  it("puts folders first and collates numbers naturally", () => {
    expect(sorted({ key: "name", dir: 1 })).toEqual(["alpha", "Zeta", "file-2.txt", "file-10.txt", "same.txt"]);
  });

  it("keeps folders first when descending", () => {
    expect(sorted({ key: "name", dir: -1 })).toEqual(["Zeta", "alpha", "same.txt", "file-10.txt", "file-2.txt"]);
  });

  it("sorts by size both ways, breaking ties by name", () => {
    expect(sorted({ key: "size", dir: 1 })).toEqual(["alpha", "Zeta", "file-10.txt", "same.txt", "file-2.txt"]);
    expect(sorted({ key: "size", dir: -1 })).toEqual(["alpha", "Zeta", "file-2.txt", "file-10.txt", "same.txt"]);
  });

  it("sorts by modified both ways", () => {
    expect(sorted({ key: "modified", dir: 1 })).toEqual(["Zeta", "alpha", "file-2.txt", "same.txt", "file-10.txt"]);
    expect(sorted({ key: "modified", dir: -1 })).toEqual(["alpha", "Zeta", "file-10.txt", "same.txt", "file-2.txt"]);
  });
});

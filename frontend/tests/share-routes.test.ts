import { describe, expect, it } from "vitest";
import { parseShareLocation, shareRoute, shareViewerRoute } from "@/lib/share-routes";

const T = "A".repeat(43);

describe("share routes (spec 008 contract §1)", () => {
  it.each([
    ["/", `/s/${T}`],
    ["/Day 2", `/s/${T}/Day%202`],
    ["/a/b#c", `/s/${T}/a/b%23c`],
  ])("shareRoute(%s)", (path, expected) => {
    expect(shareRoute(T, path)).toBe(expected);
  });

  it("builds viewer addresses", () => {
    expect(shareViewerRoute(T, "/Day 2", "a b.jpg")).toBe(`/s/${T}/Day%202?view=a%20b.jpg`);
  });

  it.each([
    [`/s/${T}`, "", { token: T, folderPath: "/", view: null }],
    [`/s/${T}/`, "", { token: T, folderPath: "/", view: null }],
    [`/s/${T}/Day%202/x`, "?view=a%20b.jpg", { token: T, folderPath: "/Day 2/x", view: "a b.jpg" }],
  ])("parses %s%s", (pathname, search, expected) => {
    expect(parseShareLocation(pathname, search)).toEqual(expected);
  });

  it.each([`/files/x`, `/s`, `/s/${T}/..`, `/s/${T}/a%2Fb`, `/s/${T}/%E0%A4%A`])("rejects %s", (pathname) => {
    expect(parseShareLocation(pathname, "")).toBeNull();
  });

  it("round-trips", () => {
    for (const p of ["/", "/a", "/Ünï cödé/😀 x", "/50%_off"]) {
      expect(parseShareLocation(shareRoute(T, p), "")?.folderPath).toBe(p);
    }
  });
});

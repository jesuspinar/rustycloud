import { describe, expect, it } from "vitest";
import { editorRoute, openTarget, searchParam, viewParam } from "@/lib/routes";

// Spec 006 FR-007; research R7; contract §2; data-model.md "Editor route.folder", ".edit".
describe("editor routes", () => {
  it("adds the file name as ?edit= to the folder route (Editor route.folder)", () => {
    expect(editorRoute("/", "a.txt")).toBe("/files?edit=a.txt");
    expect(editorRoute("/A B", "x#1.md")).toBe("/files/A%20B?edit=x%231.md");
    expect(editorRoute("/Notes/2026", "todo.md")).toBe("/files/Notes/2026?edit=todo.md");
  });

  it.each(["my notes.txt", "a#b.md", "what?.txt", "100%.md", "a&b=c.txt", "1+1.md", "café ☕.txt", "日本.md"])("round-trips %s", (name) => {
    const route = editorRoute("/Notes", name);
    const search = route.slice(route.indexOf("?"));
    expect(search).not.toContain("#");
    expect(searchParam(search, "edit")).toBe(name);
  });

  it("reads nothing from a missing, empty or malformed parameter (Editor route.edit)", () => {
    expect(searchParam("", "edit")).toBeNull();
    expect(searchParam("?view=a.jpg", "edit")).toBeNull();
    expect(searchParam("?edit=", "edit")).toBeNull();
    expect(searchParam("?edit=%E0%A4%A", "edit")).toBeNull();
  });

  it("does not confuse keys that share a prefix", () => {
    expect(searchParam("?editor=x&edit=a.txt", "edit")).toBe("a.txt");
    expect(searchParam("?reedit=x", "edit")).toBeNull();
  });

  it("returns path-like values unchanged; matching against the listing happens elsewhere", () => {
    expect(searchParam("?edit=..%2Fx.txt", "edit")).toBe("../x.txt");
  });

  it("keeps viewParam working on top of searchParam", () => {
    expect(viewParam("?view=a.jpg")).toBe("a.jpg");
    expect(viewParam("?edit=a.txt")).toBeNull();
  });
});

describe("openTarget", () => {
  it("returns the editor or the viewer target", () => {
    expect(openTarget("?edit=a.txt")).toEqual({ kind: "edit", name: "a.txt" });
    expect(openTarget("?view=a.jpg")).toEqual({ kind: "view", name: "a.jpg" });
    expect(openTarget("")).toBeNull();
  });

  it("prefers ?edit= when both are present", () => {
    expect(openTarget("?view=a.jpg&edit=b.txt")).toEqual({ kind: "edit", name: "b.txt" });
    expect(openTarget("?edit=b.txt&view=a.jpg")).toEqual({ kind: "edit", name: "b.txt" });
  });
});

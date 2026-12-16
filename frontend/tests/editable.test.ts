import { describe, expect, it } from "vitest";
import type { Entry } from "@/api/types";
import { defaultNewName, isEditable, isMarkdown, MAX_EDITABLE_BYTES, newTextFileName } from "@/lib/editable";
import { isViewable } from "@/lib/viewable";

// Spec 006 FR-002, FR-003; data-model.md "Editable file.name", ".size", ".markdown"; research R2.

function file(name: string, size = 100): Entry {
  return { name, path: `/Notes/${name}`, kind: "file", size, modified: "2026-01-01T00:00:00Z", etag: "e" };
}

describe("isEditable (Editable file.name)", () => {
  it.each(["notes.txt", "readme.md", "NOTES.TXT", "Readme.Md", "a.b.txt", "with space.md"])("%s is editable", (name) => {
    expect(isEditable(file(name))).toBe(true);
  });

  it.each([".md", ".txt", "notes.", "README", "LICENSE", "x.markdown", "x.csv", "x.log", "x.json", "x.txt.zip", "x.pdf", "x.jpg"])(
    "%s is not editable",
    (name) => {
      expect(isEditable(file(name))).toBe(false);
    },
  );

  it("never treats folders as editable", () => {
    expect(isEditable({ ...file("notes.txt"), kind: "folder", size: undefined })).toBe(false);
  });
});

describe("the size limit (Editable file.size)", () => {
  it("is 5 MB in the decimal units the file list shows", () => {
    expect(MAX_EDITABLE_BYTES).toBe(5_000_000);
  });

  it("allows a file of exactly the limit and refuses one byte more", () => {
    expect(isEditable(file("a.txt", 5_000_000))).toBe(true);
    expect(isEditable(file("a.txt", 5_000_001))).toBe(false);
  });

  it("treats a file without a known size as editable (the fetched size is checked again)", () => {
    expect(isEditable({ ...file("a.txt"), size: undefined })).toBe(true);
  });
});

describe("isMarkdown (Editable file.markdown)", () => {
  it("is true only for .md, in any case", () => {
    expect(isMarkdown("a.md")).toBe(true);
    expect(isMarkdown("A.MD")).toBe(true);
    expect(isMarkdown("a.txt")).toBe(false);
    expect(isMarkdown("a.markdown")).toBe(false);
    expect(isMarkdown(".md")).toBe(false);
  });
});

describe("editable and viewable never overlap", () => {
  it.each(["a.txt", "a.md", "a.jpg", "a.pdf", "a.svg", "a.png", "a.TXT", "a.MD"])("%s is at most one of them", (name) => {
    expect(isEditable(file(name)) && isViewable(file(name))).toBe(false);
  });
});

// Spec 006 Story 3, FR-018–FR-019; data-model.md "New file name"; research R11.
describe("newTextFileName (New file name)", () => {
  const taken = ["ideas.md", "Untitled.txt", "Photos"];

  it.each([
    ["ideas.txt", "ideas.txt"],
    ["IDEAS.MD", "IDEAS.MD"],
    ["Notes.Txt", "Notes.Txt"],
    ["notes", "notes.txt"],
    ["meeting 2026-12-16", "meeting 2026-12-16.txt"],
    ["  spaced.md  ", "spaced.md"],
  ])("%j becomes %j", (input, name) => {
    expect(newTextFileName(input, taken)).toEqual({ ok: true, name });
  });

  it.each([
    ["", "Enter a name."],
    ["   ", "Enter a name."],
    ["a/b.txt", "Names cannot contain “/”."],
    ["../x.txt", "Names cannot contain “/”."],
    ["notes.doc", "Text files must end in .txt or .md."],
    ["notes.markdown", "Text files must end in .txt or .md."],
    ["ideas.md", "An item with this name already exists."],
  ])("refuses %j: %s", (input, error) => {
    expect(newTextFileName(input, taken)).toEqual({ ok: false, error });
  });

  it("refuses a name that only becomes taken once .txt is added", () => {
    expect(newTextFileName("Untitled", taken)).toEqual({ ok: false, error: "An item with this name already exists." });
  });
});

describe("defaultNewName", () => {
  it("is Untitled.txt, then the first free Untitled (n).txt, like the server's keep-both names", () => {
    expect(defaultNewName([])).toBe("Untitled.txt");
    expect(defaultNewName(["Untitled.txt"])).toBe("Untitled (1).txt");
    expect(defaultNewName(["Untitled.txt", "Untitled (1).txt"])).toBe("Untitled (2).txt");
    expect(defaultNewName(["Untitled.txt", "Untitled (2).txt"])).toBe("Untitled (1).txt");
  });
});

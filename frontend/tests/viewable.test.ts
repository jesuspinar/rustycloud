import { describe, expect, it } from "vitest";
import type { Entry } from "@/api/types";
import { isViewable, viewableKind, viewableMime } from "@/lib/viewable";

// data-model.md "Viewable kind" (kind, mime), research R2.
const IMAGES: [string, string][] = [
  ["photo.jpg", "image/jpeg"],
  ["photo.jpeg", "image/jpeg"],
  ["photo.jpe", "image/jpeg"],
  ["photo.jfif", "image/jpeg"],
  ["shot.png", "image/png"],
  ["anim.gif", "image/gif"],
  ["anim.webp", "image/webp"],
  ["new.avif", "image/avif"],
  ["old.bmp", "image/bmp"],
  ["logo.svg", "image/svg+xml"],
];

function entry(name: string, kind: "file" | "folder" = "file"): Entry {
  return { name, path: `/${name}`, kind, size: 1, modified: "2026-01-01T00:00:00Z", etag: "e" };
}

describe("viewable files (FR-002)", () => {
  it.each(IMAGES)("%s is an image shown as %s", (name, mime) => {
    expect(viewableKind(name)).toBe("image");
    expect(viewableMime(name)).toBe(mime);
  });

  it("PDFs are viewable and have no blob type of their own", () => {
    expect(viewableKind("invoice.pdf")).toBe("pdf");
    expect(viewableMime("invoice.pdf")).toBeNull();
    expect(viewableKind("archive.tar.pdf")).toBe("pdf");
  });

  it("ignores the case of the extension", () => {
    expect(viewableKind("PHOTO.JPG")).toBe("image");
    expect(viewableMime("PHOTO.JPG")).toBe("image/jpeg");
    expect(viewableKind("Scan.Pdf")).toBe("pdf");
    expect(viewableMime("Logo.SVG")).toBe("image/svg+xml");
  });

  it.each(["IMG_0042.HEIC", "photo.heif", "scan.tif", "scan.tiff", "raw.cr2", "a.zip", "page.html", "notes.txt", "x.svgz"])(
    "%s is not viewable",
    (name) => {
      expect(viewableKind(name)).toBeNull();
      expect(viewableMime(name)).toBeNull();
    },
  );

  it("names without an extension, or only a leading dot, are not viewable", () => {
    expect(viewableKind("README")).toBeNull();
    expect(viewableKind(".pdf")).toBeNull();
    expect(viewableKind(".jpg")).toBeNull();
    expect(viewableKind("photo.")).toBeNull();
    expect(viewableKind(".hidden.png")).toBe("image");
  });

  it("folders are never viewable, whatever their name", () => {
    expect(isViewable(entry("Holiday.jpg", "folder"))).toBe(false);
    expect(isViewable(entry("Holiday.jpg"))).toBe(true);
    expect(isViewable(entry("a.zip"))).toBe(false);
  });
});

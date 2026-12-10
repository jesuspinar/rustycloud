import { render, screen, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Entry, TrashEntry } from "@/api/types";
import { FileListNarrow } from "@/components/FileListNarrow";
import { DEFAULT_SORT } from "@/lib/file-sort";
import { Files } from "@/pages/Files";
import { Trash } from "@/pages/Trash";
import { ME, mockFetch, renderAt, setViewport } from "./helpers";

// jsdom does no layout, so these tests check the size tokens from research R8, which map to
// rem: text-base = 16 px, size-6 = 24 px, min-h-14 = 56 px, size-11 = 44 px (contract §9).
const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 64 });
});
afterAll(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
});
afterEach(() => vi.unstubAllGlobals());

const ENTRIES: Entry[] = [
  { name: "Photos", path: "/Photos", kind: "folder", modified: "2026-01-01T00:00:00Z", etag: "p" },
  { name: "a.txt", path: "/a.txt", kind: "file", size: 3, modified: "2026-01-01T00:00:00Z", etag: "a" },
];

/** No inline style may set a pixel font size: text must follow the user's text size (FR-010). */
function expectNoPixelFontSizes(root: HTMLElement) {
  for (const el of root.querySelectorAll<HTMLElement>("[style]")) expect(el.style.fontSize).not.toMatch(/px$/);
}

describe("narrow sizes (Story 2, FR-008, FR-009, FR-010)", () => {
  it("file rows: 16 px names, 24 px icons, 56 px rows, 44 px actions buttons", () => {
    const { container } = render(
      <FileListNarrow entries={ENTRIES} selected={new Set()} onSelectedChange={vi.fn()} onOpen={vi.fn()} onAction={vi.fn()} sort={DEFAULT_SORT} />,
    );
    for (const row of screen.getAllByRole("row")) {
      const [main] = within(row).getAllByRole("gridcell");
      expect(main).toHaveClass("min-h-14");
      expect(main.querySelector("[data-name]")).toHaveClass("text-base");
      expect(main.querySelector("svg")).toHaveClass("size-6");
      expect(within(row).getByRole("button", { name: /^Actions for/ })).toHaveClass("size-11");
    }
    expectNoPixelFontSizes(container);
  });

  it("trash rows: 16 px names, 24 px icons, 44 px buttons", async () => {
    setViewport("narrow");
    const item: TrashEntry = { id: "1", name: "old.txt", original_path: "/old.txt", kind: "file", size: 1, deleted_at: "2026-12-01T00:00:00Z", expires_at: "2026-12-31T00:00:00Z" };
    mockFetch((url) => (url.endsWith("/me") ? { status: 200, body: ME } : url.endsWith("/trash") ? { status: 200, body: [item] } : undefined));
    const { container } = renderAt("/trash", "/trash", <Trash />);
    const li = within(await screen.findByRole("list", { name: "Trash" })).getByRole("listitem");
    expect(within(li).getByTitle("old.txt")).toHaveClass("text-base");
    expect(li.querySelector("svg")).toHaveClass("size-6");
    expect(within(li).getByRole("button", { name: "Restore old.txt" })).toHaveClass("size-11");
    expect(within(li).getByRole("button", { name: "Delete old.txt permanently" })).toHaveClass("size-11");
    expectNoPixelFontSizes(container);
  });

  it("narrow toolbar buttons are 44 px", async () => {
    setViewport("narrow");
    mockFetch((url) =>
      url.endsWith("/me")
        ? { status: 200, body: ME }
        : url.endsWith("/tree/")
          ? { status: 200, body: { folder: { name: "", path: "/", kind: "folder", modified: "2026-01-01T00:00:00Z", etag: "r" }, entries: ENTRIES } }
          : undefined,
    );
    renderAt("/files/", "/files/*", <Files />);
    await screen.findByText("a.txt");
    for (const name of ["New folder", "Upload", /^Sort:/, "More actions"]) expect(screen.getByRole("button", { name })).toHaveClass("size-11");
  });
});

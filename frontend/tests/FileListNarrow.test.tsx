import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Entry } from "@/api/types";
import { FileListNarrow } from "@/components/FileListNarrow";
import { DEFAULT_SORT, type SortState } from "@/lib/file-sort";

// jsdom has no layout: give the scroll container a size and every row a height,
// so the virtualizer renders a window of rows (research R3).
const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 390 });
  // The virtualizer measures rows with offsetHeight, which jsdom reports as 0.
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 64 });
});
afterAll(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
});

function entry(name: string, kind: "file" | "folder", size: number | undefined, modified: string): Entry {
  return { name, path: `/${name}`, kind, size, modified, etag: `${name}-tag` };
}

const LONG = "a-very-long-file-name-that-will-not-fit-on-a-phone-screen-at-all.txt";
const ENTRIES: Entry[] = [
  entry("beta.txt", "file", 300, "2026-03-01T10:00:00Z"),
  entry("Photos", "folder", undefined, "2026-01-01T10:00:00Z"),
  entry("alpha.pdf", "file", 2_000_000, "2026-02-01T10:00:00Z"),
  entry(LONG, "file", 10, "2026-04-01T10:00:00Z"),
];

function renderList(overrides: Partial<Parameters<typeof FileListNarrow>[0]> = {}) {
  const props = {
    entries: ENTRIES,
    selected: new Set<string>(),
    onSelectedChange: vi.fn(),
    onOpen: vi.fn(),
    onAction: vi.fn(),
    sort: DEFAULT_SORT as SortState,
    ...overrides,
  };
  render(<FileListNarrow {...props} />);
  return props;
}

const row = (name: string) => screen.getAllByRole("row").find((r) => r.textContent?.includes(name))!;
const mainCell = (name: string) => within(row(name)).getAllByRole("gridcell")[0];
const names = () => screen.getAllByRole("row").map((r) => within(r).getAllByRole("gridcell")[0].querySelector("[data-name]")?.textContent);

async function openActions(name: string) {
  await userEvent.click(screen.getByRole("button", { name: `Actions for ${name}` }));
  return screen.findByRole("menu");
}

describe("FileListNarrow (Story 1)", () => {
  it("shows one-column rows with name, size and date, folders first, and no column headers", () => {
    renderList();
    expect(screen.getByRole("grid", { name: "Files" })).toHaveAttribute("aria-multiselectable", "true");
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
    // Natural collation ignores the hyphen: "a-very-…" sorts before "alpha".
    expect(names()).toEqual(["Photos", LONG, "alpha.pdf", "beta.txt"]);
    expect(row("alpha.pdf")).toHaveTextContent("2 MB");
    // Folders show only their date on the second line.
    expect(row("Photos")).not.toHaveTextContent("—");
    expect(row("Photos")).toHaveTextContent("2026");
  });

  it("follows the given sort order", () => {
    renderList({ sort: { key: "size", dir: -1 } });
    expect(names()).toEqual(["Photos", "alpha.pdf", "beta.txt", LONG]);
  });

  it("opens a folder or downloads a file on tap (FR-005)", () => {
    const props = renderList();
    fireEvent.click(mainCell("Photos"));
    expect(props.onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Photos" }));
    fireEvent.click(mainCell("beta.txt"));
    expect(props.onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ name: "beta.txt" }));
    expect(props.onSelectedChange).not.toHaveBeenCalled();
  });

  it("offers the desktop actions from each item's actions button", async () => {
    const props = renderList();
    let menu = await openActions("Photos");
    expect(within(menu).getAllByRole("menuitem").map((m) => m.textContent)).toEqual([
      "Open",
      "Download as ZIP",
      "Select",
      "Rename",
      "Move to…",
      "Copy to…",
      "Move to trash",
    ]);
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Download as ZIP" }));
    expect(props.onAction).toHaveBeenLastCalledWith("download", [expect.objectContaining({ name: "Photos" })]);

    // A .txt file opens in the editor (spec 006), so it gets Open and Download.
    menu = await openActions("beta.txt");
    expect(within(menu).getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Open", "Download", "Select", "Rename", "Move to…", "Copy to…", "Move to trash"]);
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Open" }));
    expect(props.onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ name: "beta.txt" }));
    menu = await openActions("beta.txt");
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Download" }));
    expect(props.onAction).toHaveBeenLastCalledWith("download", [expect.objectContaining({ name: "beta.txt" })]);

    for (const [label, action] of [
      ["Rename", "rename"],
      ["Move to…", "move"],
      ["Copy to…", "copy"],
      ["Move to trash", "delete"],
    ] as const) {
      menu = await openActions("alpha.pdf");
      await userEvent.click(within(menu).getByRole("menuitem", { name: label }));
      expect(props.onAction).toHaveBeenLastCalledWith(action, [expect.objectContaining({ name: "alpha.pdf" })]);
    }
  });

  it("shows a long name in full in its actions menu", async () => {
    renderList();
    expect(within(row(LONG)).getByTitle(LONG)).toBeInTheDocument();
    const menu = await openActions(LONG);
    expect(within(menu).getByText(LONG)).toBeInTheDocument();
  });

  it("keeps the desktop keyboard keys (FR-015)", () => {
    const props = renderList({ selected: new Set(["beta.txt"]) });
    const grid = screen.getByRole("grid");
    grid.focus();
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    expect(props.onSelectedChange).toHaveBeenLastCalledWith(new Set(["Photos"]));
    fireEvent.keyDown(grid, { key: "Enter" });
    expect(props.onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Photos" }));
    fireEvent.keyDown(grid, { key: "Delete" });
    expect(props.onAction).toHaveBeenLastCalledWith("delete", [expect.objectContaining({ name: "beta.txt" })]);
    fireEvent.keyDown(grid, { key: "F2" });
    expect(props.onAction).toHaveBeenLastCalledWith("rename", [expect.objectContaining({ name: "beta.txt" })]);
    fireEvent.keyDown(grid, { key: "Escape" });
    expect(props.onSelectedChange).toHaveBeenLastCalledWith(new Set());
  });

  it("says when a folder is empty", () => {
    renderList({ entries: [] });
    expect(screen.getByText("This folder is empty.")).toBeInTheDocument();
  });

  it("renders only the visible part of a large folder", () => {
    const many = Array.from({ length: 10_000 }, (_, i) => entry(`file-${String(i).padStart(5, "0")}.txt`, "file", i, "2026-01-01T00:00:00Z"));
    renderList({ entries: many });
    const rows = screen.getAllByRole("row").length;
    expect(rows).toBeGreaterThan(5);
    expect(rows).toBeLessThan(100);
    expect(screen.getByRole("grid")).toHaveAttribute("aria-rowcount", "10000");
  });
});

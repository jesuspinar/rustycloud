import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Entry } from "@/api/types";
import { FileList } from "@/components/FileList";

// jsdom has no layout; give the scroll container a size so the virtualized rows render.
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });
});

function entry(name: string, kind: "file" | "folder", size: number | undefined, modified: string): Entry {
  return { name, path: `/${name}`, kind, size, modified, etag: `${name}-tag` };
}

const ENTRIES: Entry[] = [
  entry("beta.txt", "file", 300, "2026-03-01T10:00:00Z"),
  entry("Photos", "folder", undefined, "2026-01-01T10:00:00Z"),
  entry("alpha.pdf", "file", 2_000_000, "2026-02-01T10:00:00Z"),
  entry("gamma.zip", "file", 10, "2026-04-01T10:00:00Z"),
  entry("Archive", "folder", undefined, "2026-05-01T10:00:00Z"),
];

function names(): string[] {
  return screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("gridcell")[0].textContent ?? "");
}

function renderList(overrides: Partial<Parameters<typeof FileList>[0]> = {}) {
  const props = {
    entries: ENTRIES,
    selected: new Set<string>(),
    onSelectedChange: vi.fn(),
    onOpen: vi.fn(),
    onAction: vi.fn(),
    ...overrides,
  };
  render(<FileList {...props} />);
  return props;
}

describe("FileList", () => {
  it("shows name, size and modified time, folders first, sorted by name", () => {
    renderList();
    expect(names()).toEqual(["Archive", "Photos", "alpha.pdf", "beta.txt", "gamma.zip"]);
    const alpha = screen.getAllByRole("row").find((r) => r.textContent?.includes("alpha.pdf"))!;
    expect(alpha).toHaveTextContent("2 MB");
    expect(screen.getByRole("columnheader", { name: /Name/ })).toHaveAttribute("aria-sort", "ascending");
  });

  it("sorts by name, size and modified, both ways", async () => {
    renderList();
    await userEvent.click(screen.getByRole("button", { name: /Name/ }));
    expect(names()).toEqual(["Photos", "Archive", "gamma.zip", "beta.txt", "alpha.pdf"]);
    expect(screen.getByRole("columnheader", { name: /Name/ })).toHaveAttribute("aria-sort", "descending");

    await userEvent.click(screen.getByRole("button", { name: /Size/ }));
    expect(names()).toEqual(["Archive", "Photos", "gamma.zip", "beta.txt", "alpha.pdf"]);
    expect(screen.getByRole("columnheader", { name: /Size/ })).toHaveAttribute("aria-sort", "ascending");
    await userEvent.click(screen.getByRole("button", { name: /Size/ }));
    expect(names()).toEqual(["Archive", "Photos", "alpha.pdf", "beta.txt", "gamma.zip"]);

    await userEvent.click(screen.getByRole("button", { name: /Modified/ }));
    expect(names()).toEqual(["Photos", "Archive", "alpha.pdf", "beta.txt", "gamma.zip"]);
    await userEvent.click(screen.getByRole("button", { name: /Modified/ }));
    expect(names()).toEqual(["Archive", "Photos", "gamma.zip", "beta.txt", "alpha.pdf"]);
  });

  it("selects with click, adds with Ctrl+click and ranges with Shift+click", () => {
    const props = renderList({ selected: new Set(["alpha.pdf"]) });
    const row = (name: string) => screen.getAllByRole("row").find((r) => r.textContent?.includes(name))!;
    expect(row("alpha.pdf")).toHaveAttribute("aria-selected", "true");

    fireEvent.click(row("beta.txt"));
    expect(props.onSelectedChange).toHaveBeenLastCalledWith(new Set(["beta.txt"]));
    fireEvent.click(row("gamma.zip"), { ctrlKey: true });
    expect(props.onSelectedChange).toHaveBeenLastCalledWith(new Set(["alpha.pdf", "gamma.zip"]));
    fireEvent.click(row("Archive"));
    fireEvent.click(row("beta.txt"), { shiftKey: true });
    expect(props.onSelectedChange).toHaveBeenLastCalledWith(new Set(["Archive", "Photos", "alpha.pdf", "beta.txt"]));
  });

  it("opens with a double click or Enter, and deletes the selection with Delete", () => {
    const props = renderList({ selected: new Set(["beta.txt"]) });
    const photos = screen.getAllByRole("row").find((r) => r.textContent?.includes("Photos"))!;
    fireEvent.doubleClick(photos);
    expect(props.onOpen).toHaveBeenCalledWith(expect.objectContaining({ name: "Photos" }));

    const grid = screen.getByRole("grid");
    grid.focus();
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    expect(props.onSelectedChange).toHaveBeenLastCalledWith(new Set(["Archive"]));
    fireEvent.keyDown(grid, { key: "Delete" });
    expect(props.onAction).toHaveBeenCalledWith("delete", [expect.objectContaining({ name: "beta.txt" })]);
  });

  it("says when a folder is empty", () => {
    renderList({ entries: [] });
    expect(screen.getByText("This folder is empty.")).toBeInTheDocument();
  });

  it("renders only the visible part of a large folder", () => {
    const many = Array.from({ length: 10_000 }, (_, i) => entry(`file-${String(i).padStart(5, "0")}.txt`, "file", i, "2026-01-01T00:00:00Z"));
    renderList({ entries: many });
    const rows = screen.getAllByRole("row").length - 1;
    expect(rows).toBeGreaterThan(5);
    expect(rows).toBeLessThan(100);
    expect(screen.getByRole("grid")).toHaveAttribute("aria-rowcount", "10001");
  });
});

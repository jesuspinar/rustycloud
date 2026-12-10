import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Entry } from "@/api/types";
import { FileListNarrow } from "@/components/FileListNarrow";
import { DEFAULT_SORT } from "@/lib/file-sort";

const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 64 });
});
afterAll(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
});

const ENTRIES: Entry[] = [
  { name: "Photos", path: "/Photos", kind: "folder", modified: "2026-01-01T00:00:00Z", etag: "p" },
  { name: "a.jpg", path: "/a.jpg", kind: "file", size: 3, modified: "2026-01-01T00:00:00Z", etag: "a" },
  { name: "b.jpg", path: "/b.jpg", kind: "file", size: 4, modified: "2026-01-01T00:00:00Z", etag: "b" },
];

function renderList(selected: Set<string> = new Set()) {
  const props = { entries: ENTRIES, selected, onSelectedChange: vi.fn(), onOpen: vi.fn(), onAction: vi.fn(), sort: DEFAULT_SORT };
  const view = render(<FileListNarrow {...props} />);
  return { ...props, view };
}

const row = (name: string) => screen.getAllByRole("row").find((r) => r.querySelector("[data-name]")?.textContent === name)!;
const mainCell = (name: string) => within(row(name)).getAllByRole("gridcell")[0];

describe("FileListNarrow selection mode (Story 3, FR-006)", () => {
  it("starts selection with a long-press", () => {
    vi.useFakeTimers();
    try {
      const props = renderList();
      expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
      fireEvent.pointerDown(mainCell("a.jpg"), { pointerId: 1, button: 0, clientX: 5, clientY: 5 });
      vi.advanceTimersByTime(500);
      expect(props.onSelectedChange).toHaveBeenLastCalledWith(new Set(["a.jpg"]));
      fireEvent.pointerUp(mainCell("a.jpg"), { pointerId: 1 });
      fireEvent.click(mainCell("a.jpg"));
      expect(props.onOpen).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a checkbox on every row while selecting, and a tap toggles instead of opening", () => {
    const props = renderList(new Set(["a.jpg"]));
    for (const name of ["Photos", "a.jpg", "b.jpg"]) expect(within(row(name)).getByRole("checkbox", { name: `Select ${name}` })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Select a.jpg" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Select b.jpg" })).not.toBeChecked();

    fireEvent.click(mainCell("b.jpg"));
    expect(props.onSelectedChange).toHaveBeenLastCalledWith(new Set(["a.jpg", "b.jpg"]));
    fireEvent.click(mainCell("Photos"));
    expect(props.onSelectedChange).toHaveBeenLastCalledWith(new Set(["a.jpg", "Photos"]));
    fireEvent.click(mainCell("a.jpg"));
    expect(props.onSelectedChange).toHaveBeenLastCalledWith(new Set());
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  it("toggles with the checkbox itself, once", async () => {
    const props = renderList(new Set(["a.jpg"]));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select b.jpg" }));
    expect(props.onSelectedChange).toHaveBeenCalledTimes(1);
    expect(props.onSelectedChange).toHaveBeenLastCalledWith(new Set(["a.jpg", "b.jpg"]));
  });

  it("offers Select in the item menu, for keyboard and screen-reader users", async () => {
    const props = renderList();
    await userEvent.click(screen.getByRole("button", { name: "Actions for Photos" }));
    let menu = await screen.findByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Open", "Download as ZIP", "Select", "Rename", "Move to…", "Copy to…", "Move to trash"]);
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Select" }));
    expect(props.onSelectedChange).toHaveBeenLastCalledWith(new Set(["Photos"]));

    await userEvent.click(screen.getByRole("button", { name: "Actions for a.jpg" }));
    menu = await screen.findByRole("menu");
    // A viewable file opens in the viewer and can still be downloaded (spec 004 R9, FR-003).
    expect(within(menu).getAllByRole("menuitem").map((m) => m.textContent).slice(0, 3)).toEqual(["Open", "Download", "Select"]);
  });

  it("acts on that item only from its menu while selecting (data-model.md Selection mode)", async () => {
    const props = renderList(new Set(["a.jpg", "b.jpg"]));
    await userEvent.click(screen.getByRole("button", { name: "Actions for a.jpg" }));
    await userEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Move to trash" }));
    expect(props.onAction).toHaveBeenLastCalledWith("delete", [expect.objectContaining({ name: "a.jpg" })]);
  });

  it("suppresses the browser's own long-press menu on rows", () => {
    renderList();
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    mainCell("a.jpg").dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});

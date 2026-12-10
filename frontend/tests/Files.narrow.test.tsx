import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Entry } from "@/api/types";
import { Files } from "@/pages/Files";
import { fireViewportChange, ME, mockFetch, renderAt, setViewport } from "./helpers";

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
afterEach(() => {
  vi.unstubAllGlobals();
  delete (HTMLInputElement.prototype as { webkitdirectory?: boolean }).webkitdirectory;
});

function entry(name: string, kind: "file" | "folder", size?: number): Entry {
  return { name, path: `/Photos/${name}`, kind, size, modified: "2026-01-01T00:00:00Z", etag: name };
}

const PHOTOS = [entry("small.jpg", "file", 10), entry("big.jpg", "file", 5000), entry("2026", "folder")];

function server() {
  return mockFetch((url) => {
    if (url.endsWith("/me")) return { status: 200, body: ME };
    if (url.endsWith("/tree/Photos")) return { status: 200, body: { folder: { name: "Photos", path: "/Photos", kind: "folder", modified: "2026-01-01T00:00:00Z", etag: "p" }, entries: PHOTOS } };
    return undefined;
  });
}

/** Entry names in display order, from either layout (the wide table has a header row). */
const rowNames = () =>
  screen
    .getAllByRole("row")
    .filter((r) => within(r).queryAllByRole("columnheader").length === 0)
    .map((r) => r.querySelector("[data-name]")?.textContent ?? within(r).getAllByRole("gridcell")[0].textContent);

describe("Files on a narrow screen (Story 1)", () => {
  it("shows the list layout with a compact toolbar", async () => {
    setViewport("narrow");
    server();
    renderAt("/files/Photos", "/files/*", <Files />);
    expect(await screen.findByText("big.jpg")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New folder" })).not.toHaveTextContent("New folder");
    expect(screen.getByRole("button", { name: "Upload" })).not.toHaveTextContent("Upload");
    expect(screen.getByRole("button", { name: /^Sort:/ })).toBeInTheDocument();
  });

  it("offers folder upload only where folder picking works (research R9)", async () => {
    Object.defineProperty(HTMLInputElement.prototype, "webkitdirectory", { configurable: true, value: false, writable: true });
    setViewport("wide");
    server();
    const { unmount } = renderAt("/files/Photos", "/files/*", <Files />);
    await screen.findByText("big.jpg");
    await userEvent.click(screen.getByRole("button", { name: "Upload" }));
    let menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "Folder…" })).toBeInTheDocument();
    unmount();

    setViewport("narrow");
    renderAt("/files/Photos", "/files/*", <Files />);
    await screen.findByText("big.jpg");
    await userEvent.click(screen.getByRole("button", { name: "Upload" }));
    menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "Files…" })).toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: "Folder…" })).not.toBeInTheDocument();
  });

  it("keeps the folder and sort order across a layout switch (FR-004)", async () => {
    setViewport("narrow");
    server();
    renderAt("/files/Photos", "/files/*", <Files />);
    await screen.findByText("big.jpg");
    await userEvent.click(screen.getByRole("button", { name: /^Sort:/ }));
    await userEvent.click(within(await screen.findByRole("menu")).getByRole("menuitemradio", { name: "Size" }));
    await userEvent.click(screen.getByRole("button", { name: /^Sort:/ }));
    await userEvent.click(within(await screen.findByRole("menu")).getByRole("menuitemradio", { name: "Descending" }));
    expect(rowNames()).toEqual(["2026", "big.jpg", "small.jpg"]);

    act(() => fireViewportChange("wide"));
    expect(screen.getByRole("columnheader", { name: /Size/ })).toHaveAttribute("aria-sort", "descending");
    expect(rowNames()).toEqual(["2026", "big.jpg", "small.jpg"]);

    act(() => fireViewportChange("narrow"));
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
    expect(rowNames()).toEqual(["2026", "big.jpg", "small.jpg"]);
    expect(screen.getByRole("button", { name: "Sort: Size, descending" })).toBeInTheDocument();
  });

  it("opens a folder on tap", async () => {
    setViewport("narrow");
    const fetch = server();
    renderAt("/files/Photos", "/files/*", <Files />);
    await screen.findByText("big.jpg");
    const folderRow = screen.getAllByRole("row").find((r) => r.querySelector("[data-name]")?.textContent === "2026")!;
    await userEvent.click(within(folderRow).getAllByRole("gridcell")[0]);
    await waitFor(() => expect(fetch.mock.calls.some(([u]) => String(u).endsWith("/tree/Photos/2026"))).toBe(true));
  });
});

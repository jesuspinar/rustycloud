import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Entry } from "@/api/types";
import { Files } from "@/pages/Files";
import { fireViewportChange, ME, mockFetch, renderAt, setViewport } from "./helpers";

const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 64 });
});
afterAll(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
});
beforeEach(() => {
  window.history.replaceState(null, "", "/");
  setViewport("narrow");
});
afterEach(() => vi.unstubAllGlobals());

function entry(name: string, kind: "file" | "folder" = "file"): Entry {
  return { name, path: `/Photos/${name}`, kind, size: kind === "file" ? 10 : undefined, modified: "2026-01-01T00:00:00Z", etag: name };
}

const PHOTOS = [entry("a.jpg"), entry("b.jpg"), entry("c.jpg"), entry("2026", "folder")];

function server() {
  return mockFetch((url, init) => {
    if (url.endsWith("/me")) return { status: 200, body: ME };
    if (url.endsWith("/tree/Photos")) return { status: 200, body: { folder: { name: "Photos", path: "/Photos", kind: "folder", modified: "2026-01-01T00:00:00Z", etag: "p" }, entries: PHOTOS } };
    if (url.endsWith("/tree/Photos/2026")) return { status: 200, body: { folder: PHOTOS[3], entries: [] } };
    if (url.endsWith("/move") && init.method === "POST") return { status: 200, body: entry("moved") };
    return undefined;
  });
}

const row = (name: string) => screen.getAllByRole("row").find((r) => r.querySelector("[data-name]")?.textContent === name)!;

/** Selects `names` the accessible way: "Select" from the first item's menu, then taps. */
async function select(...names: string[]) {
  await userEvent.click(screen.getByRole("button", { name: `Actions for ${names[0]}` }));
  await userEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Select" }));
  for (const name of names.slice(1)) await userEvent.click(within(row(name)).getAllByRole("gridcell")[0]);
}

async function settle() {
  await act(() => new Promise((r) => setTimeout(r, 20)));
}

async function open() {
  const fetch = server();
  renderAt("/files/Photos", "/files/*", <Files />);
  await screen.findByText("a.jpg");
  return fetch;
}

describe("Files selection mode on a narrow screen (Story 3, FR-006)", () => {
  it("shows the selection bar instead of the desktop selection buttons", async () => {
    await open();
    expect(screen.queryByRole("toolbar", { name: "Selection" })).not.toBeInTheDocument();
    await select("a.jpg", "b.jpg");
    const bar = screen.getByRole("toolbar", { name: "Selection" });
    expect(bar).toHaveTextContent("2 selected");
    expect(within(bar).getByRole("button", { name: "Rename" })).toBeDisabled();
    expect(within(bar).getByRole("button", { name: "Download as ZIP" })).toBeEnabled();
    // The desktop toolbar's selection buttons are not rendered.
    expect(screen.getAllByRole("button", { name: "Move" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
  });

  it("moves every selected item, then ends selection mode", async () => {
    const fetch = await open();
    await select("a.jpg", "b.jpg");
    await userEvent.click(within(screen.getByRole("toolbar", { name: "Selection" })).getByRole("button", { name: "Move" }));
    const dialog = await screen.findByRole("dialog", { name: "Move 2 items" });
    const field = within(dialog).getByLabelText("Destination folder");
    await userEvent.clear(field);
    await userEvent.type(field, "/Archive");
    await userEvent.click(within(dialog).getByRole("button", { name: "Move" }));
    await waitFor(() => expect(screen.queryByRole("toolbar", { name: "Selection" })).not.toBeInTheDocument());
    const moves = fetch.mock.calls.filter(([u, i]) => String(u).endsWith("/move") && i?.method === "POST").map(([, i]) => JSON.parse(String(i?.body)));
    expect(moves.map((m) => m.from).sort()).toEqual(["/Photos/a.jpg", "/Photos/b.jpg"]);
  });

  it("ends selection mode after a download, and after a rename", async () => {
    await open();
    await select("a.jpg", "b.jpg");
    await userEvent.click(within(screen.getByRole("toolbar", { name: "Selection" })).getByRole("button", { name: "Download as ZIP" }));
    expect(screen.queryByRole("toolbar", { name: "Selection" })).not.toBeInTheDocument();

    await select("c.jpg");
    await userEvent.click(within(screen.getByRole("toolbar", { name: "Selection" })).getByRole("button", { name: "Rename" }));
    const dialog = await screen.findByRole("dialog");
    const field = within(dialog).getByLabelText("New name");
    await userEvent.clear(field);
    await userEvent.type(field, "d.jpg");
    await userEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByRole("toolbar", { name: "Selection" })).not.toBeInTheDocument();
  });

  it("ends selection mode with Clear selection, changing nothing", async () => {
    const fetch = await open();
    await select("a.jpg");
    const before = fetch.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(screen.queryByRole("toolbar", { name: "Selection" })).not.toBeInTheDocument();
    expect(fetch.mock.calls.length).toBe(before);
  });

  it("ends selection mode with the back gesture, staying in the folder", async () => {
    await open();
    await select("a.jpg");
    act(() => window.history.back());
    await settle();
    expect(screen.queryByRole("toolbar", { name: "Selection" })).not.toBeInTheDocument();
    expect(screen.getByText("a.jpg")).toBeInTheDocument();
  });

  it("keeps the selection across a layout switch (FR-004)", async () => {
    await open();
    await select("a.jpg", "b.jpg");
    act(() => fireViewportChange("wide"));
    const selectedRows = screen.getAllByRole("row").filter((r) => r.getAttribute("aria-selected") === "true");
    expect(selectedRows.map((r) => within(r).getAllByRole("gridcell")[0].textContent)).toEqual(["a.jpg", "b.jpg"]);
    expect(screen.queryByRole("toolbar", { name: "Selection" })).not.toBeInTheDocument();
    act(() => fireViewportChange("narrow"));
    expect(screen.getByRole("toolbar", { name: "Selection" })).toHaveTextContent("2 selected");
  });
});

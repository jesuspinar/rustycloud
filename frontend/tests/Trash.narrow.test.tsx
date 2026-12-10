import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrashEntry } from "@/api/types";
import { Trash } from "@/pages/Trash";
import { ME, mockFetch, renderAt, setViewport } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const ITEMS: TrashEntry[] = [
  {
    id: "11111111-1111-1111-1111-111111111111",
    name: "report.pdf",
    original_path: "/Documents/Work/report.pdf",
    kind: "file",
    size: 1200,
    deleted_at: "2026-12-01T10:00:00Z",
    expires_at: "2026-12-31T10:00:00Z",
  },
  {
    id: "22222222-2222-2222-2222-222222222222",
    name: "Old",
    original_path: "/Old",
    kind: "folder",
    size: 0,
    deleted_at: "2026-12-02T10:00:00Z",
    expires_at: "2027-01-01T10:00:00Z",
  },
];

function server() {
  return mockFetch((url, init) => {
    if (url.endsWith("/me")) return { status: 200, body: ME };
    if (url.endsWith("/trash") && init.method === "GET") return { status: 200, body: ITEMS };
    if (url.endsWith(`/trash/${ITEMS[0].id}/restore`)) return { status: 200, body: { name: "report.pdf", path: "/Documents/Work/report.pdf", kind: "file", size: 1200, modified: "2026-12-01T10:00:00Z", etag: "r" } };
    if (url.endsWith(`/trash/${ITEMS[0].id}`) && init.method === "DELETE") return { status: 204 };
    return undefined;
  });
}

describe("Trash on a narrow screen (Story 1, scenario 5)", () => {
  it("lists items with original location and permanent-deletion date", async () => {
    setViewport("narrow");
    server();
    renderAt("/trash", "/trash", <Trash />);
    const list = await screen.findByRole("list", { name: "Trash" });
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("report.pdf");
    expect(within(items[0]).getByTitle("/Documents/Work/report.pdf")).toHaveTextContent("/Documents/Work");
    expect(items[0]).toHaveTextContent(/Deleted permanently/);
  });

  it("wraps the name and the deletion date instead of cutting them off", async () => {
    // Regression: at 390 px the date was truncated to "Deleted permanently Jan 9, …" (quickstart Q1).
    setViewport("narrow");
    server();
    renderAt("/trash", "/trash", <Trash />);
    const item = within(await screen.findByRole("list", { name: "Trash" })).getAllByRole("listitem")[0];
    expect(within(item).getByText(/^Deleted permanently/)).not.toHaveClass("truncate");
    expect(within(item).getByTitle("report.pdf")).not.toHaveClass("truncate");
    expect(within(item).getByTitle("report.pdf")).toHaveClass("break-all");
  });

  it("restores and deletes permanently with a confirmation", async () => {
    setViewport("narrow");
    const fetch = server();
    renderAt("/trash", "/trash", <Trash />);
    await screen.findByRole("list", { name: "Trash" });

    await userEvent.click(screen.getByRole("button", { name: "Restore report.pdf" }));
    await waitFor(() => expect(fetch.mock.calls.some(([u, i]) => String(u).endsWith(`/trash/${ITEMS[0].id}/restore`) && i?.method === "POST")).toBe(true));

    await userEvent.click(screen.getByRole("button", { name: "Delete report.pdf permanently" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(fetch.mock.calls.some(([u, i]) => String(u).endsWith(`/trash/${ITEMS[0].id}`) && i?.method === "DELETE")).toBe(true));
  });

  it("keeps the table on wide screens", async () => {
    setViewport("wide");
    server();
    renderAt("/trash", "/trash", <Trash />);
    expect(await screen.findByRole("table")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Trash" })).not.toBeInTheDocument();
  });
});

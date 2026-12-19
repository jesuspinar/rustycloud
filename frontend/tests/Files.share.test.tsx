import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Files } from "@/pages/Files";
import { ME, mockFetch, renderAt, setViewport } from "./helpers";

// Spec 008 Story 1 in the file browser: the Share link action, the "Shared" marker, and the
// delete confirmation that names the links that will stop working (FR-015, FR-023).

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1280 });
});
beforeEach(() => window.history.replaceState(null, "", "/"));
afterEach(() => vi.unstubAllGlobals());

const entry = (name: string, kind: "file" | "folder", shared: boolean) => ({
  name,
  path: `/${name}`,
  kind,
  size: kind === "file" ? 10 : undefined,
  modified: "2026-01-01T00:00:00Z",
  etag: name,
  shared,
});
const ROOT = { folder: { name: "", path: "/", kind: "folder", modified: "2026-01-01T00:00:00Z", etag: "r" }, entries: [entry("Holiday", "folder", true), entry("notes.txt", "file", false), entry("plain.bin", "file", false)] };
const share = (id: number, path: string, state = "active") => ({
  id,
  url: `/s/${String(id).repeat(43).slice(0, 43)}`,
  path,
  name: path.split("/").pop(),
  kind: "folder",
  state,
  has_password: false,
  allow_upload: false,
  expires_at: null,
  created_at: "2026-12-19T10:00:00Z",
  last_opened_at: null,
});

function server(opts: { publicLinks?: boolean; shares?: unknown[] } = {}) {
  const deleted: unknown[] = [];
  const fetch = mockFetch((url, init) => {
    if (url.endsWith("/me")) return { status: 200, body: { ...ME, public_links: opts.publicLinks ?? true } };
    if (url.endsWith("/tree/")) return { status: 200, body: ROOT };
    if (url.endsWith("/shares") && init.method === "GET") return { status: 200, body: { sharing_enabled: opts.publicLinks ?? true, shares: opts.shares ?? [] } };
    if (url.endsWith("/delete")) {
      deleted.push(JSON.parse(String(init.body)));
      return { status: 200, body: { trashed: [{ id: "x" }], failed: [] } };
    }
    return undefined;
  });
  return { fetch, deleted };
}

async function open(opts: Parameters<typeof server>[0] = {}) {
  const s = server(opts);
  renderAt("/files", "/files/*", <Files />);
  await screen.findByText("notes.txt");
  return s;
}

const row = (name: string) => screen.getAllByRole("row").find((r) => r.querySelector("[title]")?.getAttribute("title") === name)!;

describe("Files: sharing (wide)", () => {
  beforeEach(() => setViewport("wide"));

  it("marks shared items", async () => {
    await open();
    expect(within(row("Holiday")).getByLabelText("Shared")).toBeInTheDocument();
    expect(within(row("notes.txt")).queryByLabelText("Shared")).not.toBeInTheDocument();
  });

  it("opens the share dialog from the context menu", async () => {
    await open();
    await userEvent.pointer({ keys: "[MouseRight]", target: row("notes.txt") });
    await userEvent.click(await screen.findByRole("menuitem", { name: "Share link…" }));
    expect(await screen.findByRole("dialog", { name: "Share “notes.txt”" })).toBeInTheDocument();
  });

  it("names the links that a delete ends, and asks first", async () => {
    const s = await open({ shares: [share(1, "/Holiday"), share(2, "/Holiday/Day 2"), share(3, "/Holiday/old", "expired"), share(4, "/Holidays")] });
    await userEvent.pointer({ keys: "[MouseRight]", target: row("Holiday") });
    await userEvent.click(await screen.findByRole("menuitem", { name: "Move to trash" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm).toHaveTextContent("2 share links will stop working and won't come back if you restore the item.");
    expect(s.deleted).toHaveLength(0);
    await userEvent.click(within(confirm).getByRole("button", { name: "Move to trash" }));
    await waitFor(() => expect(s.deleted).toEqual([{ paths: ["/Holiday"] }]));
  });

  it("deletes without asking when no link is affected", async () => {
    const s = await open({ shares: [share(1, "/Holiday")] });
    await userEvent.pointer({ keys: "[MouseRight]", target: row("plain.bin") });
    await userEvent.click(await screen.findByRole("menuitem", { name: "Move to trash" }));
    await waitFor(() => expect(s.deleted).toEqual([{ paths: ["/plain.bin"] }]));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});

describe("Files: sharing (narrow)", () => {
  beforeEach(() => setViewport("narrow"));

  it("marks shared items and offers Share link in the item menu", async () => {
    await open();
    expect(screen.getAllByLabelText("Shared")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Actions for notes.txt" }));
    await userEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Share link…" }));
    expect(await screen.findByRole("dialog", { name: "Share “notes.txt”" })).toBeInTheDocument();
  });
});

describe("Files: sharing turned off by the operator (Story 5)", () => {
  beforeEach(() => setViewport("wide"));

  it("offers no Share link action", async () => {
    await open({ publicLinks: false });
    await userEvent.pointer({ keys: "[MouseRight]", target: row("notes.txt") });
    await screen.findByRole("menuitem", { name: "Move to trash" });
    expect(screen.queryByRole("menuitem", { name: "Share link…" })).not.toBeInTheDocument();
  });
});

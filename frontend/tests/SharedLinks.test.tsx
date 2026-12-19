import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SharedLinks } from "@/pages/SharedLinks";
import { createFakeServer, type FakeShareInit } from "./fake-server";
import { renderAt, setViewport } from "./helpers";

// Spec 008 Story 2 and contract §8: every link the owner created, in one place.

const LINKS: FakeShareInit[] = [
  { token: "a".repeat(43), path: "/Trips/Holiday 2026", kind: "folder", last_opened_at: "2026-12-20T08:12:00Z" },
  { token: "b".repeat(43), path: "/big.bin", kind: "file", state: "expired", expires_at: "2026-12-18T22:59:59Z" },
  { token: "c".repeat(43), path: "/gone.txt", kind: "file", state: "unavailable", password: "correct horse battery" },
];

let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  setViewport("wide");
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => vi.unstubAllGlobals());

function open(shares: FakeShareInit[] = LINKS, publicLinks = true) {
  const server = createFakeServer({ shares, publicLinks, files: { "/big.bin": "b" }, folders: ["/Trips/Holiday 2026"] });
  renderAt("/shared", "/shared", <SharedLinks />);
  return server;
}

const rowOf = (name: string) => screen.getAllByRole("row").find((r) => within(r).queryByText(name))!;

describe("SharedLinks", () => {
  it("lists every link with its location, times, state and limits", async () => {
    open();
    expect(await screen.findByRole("heading", { name: "Shared links" })).toBeInTheDocument();
    const holiday = rowOf("Holiday 2026");
    expect(holiday).toHaveTextContent("/Trips");
    expect(holiday).toHaveTextContent("Active");
    expect(holiday).not.toHaveTextContent("Never");
    expect(holiday).toHaveTextContent("No expiry");
    const big = rowOf("big.bin");
    expect(big).toHaveTextContent("Expired");
    expect(big).toHaveTextContent("Never");
    expect(big).toHaveTextContent(/Expires/);
    const gone = rowOf("gone.txt");
    expect(gone).toHaveTextContent("Item unavailable");
    expect(gone).toHaveTextContent("Password");
  });

  it("copies the same link address again", async () => {
    open();
    await userEvent.click(within(await screen.findByText("Holiday 2026").then(() => rowOf("Holiday 2026"))).getByRole("button", { name: "Copy link" }));
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/s/${"a".repeat(43)}`);
  });

  it("goes to the item", async () => {
    open();
    await screen.findByText("Holiday 2026");
    const link = within(rowOf("Holiday 2026")).getByRole("link", { name: "Go to item" });
    expect(link).toHaveAttribute("href", "/files/Trips");
    await userEvent.click(link);
    expect(await screen.findByText("Files page")).toBeInTheDocument();
  });

  it("revokes after asking", async () => {
    const server = open();
    await screen.findByText("big.bin");
    await userEvent.click(within(rowOf("big.bin")).getByRole("button", { name: "Revoke" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(screen.queryByText("big.bin")).not.toBeInTheDocument());
    expect(server.shares.map((s) => s.path)).not.toContain("/big.bin");
  });

  it("says when nothing is shared", async () => {
    open([]);
    expect(await screen.findByText("You haven't shared anything yet.")).toBeInTheDocument();
  });

  it("uses cards on a phone", async () => {
    setViewport("narrow");
    open();
    await screen.findByText("Holiday 2026");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });
});

describe("SharedLinks, Story 5", () => {
  it("says the operator turned sharing off, and still lets links be revoked", async () => {
    const server = open(LINKS, false);
    expect(await screen.findByRole("status")).toHaveTextContent("Public links are turned off on this server.");
    await userEvent.click(within(rowOf("big.bin")).getByRole("button", { name: "Revoke" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(server.shares.map((s) => s.path)).not.toContain("/big.bin"));
  });
});

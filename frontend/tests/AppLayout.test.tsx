import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/auth/AuthContext";
import { AppLayout } from "@/components/AppLayout";
import { ME, mockFetch, setViewport } from "./helpers";

function renderLayout(path = "/files") {
  window.history.replaceState(null, "", path);
  mockFetch((url) => (url.endsWith("/me") ? { status: 200, body: ME } : undefined));
  render(
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route element={<AppLayout />}>
            <Route path="/files" element={<h1>Files page</h1>} />
            <Route path="/trash" element={<h1>Trash page</h1>} />
            <Route path="/settings" element={<h1>Settings page</h1>} />
            <Route path="/admin" element={<h1>Users page</h1>} />
          </Route>
        </Routes>
      </AuthProvider>
    </BrowserRouter>,
  );
}

async function settle() {
  await act(() => new Promise((r) => setTimeout(r, 20)));
}

async function openMenu() {
  await userEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
  return screen.findByRole("dialog");
}

afterEach(() => vi.unstubAllGlobals());

describe("side menu on a narrow screen (Story 4, FR-011, FR-012)", () => {
  beforeEach(() => setViewport("narrow"));

  it("closes after choosing each entry, and shows that page", async () => {
    renderLayout();
    await screen.findByRole("heading", { name: "Files page" });
    for (const [link, page] of [
      ["Trash", "Trash page"],
      ["Settings", "Settings page"],
      ["Users", "Users page"],
      ["Files", "Files page"],
    ]) {
      const sheet = await openMenu();
      await userEvent.click(within(sheet).getByRole("link", { name: link }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(screen.getByRole("heading", { name: page })).toBeInTheDocument();
    }
  });

  it("leaves no extra history entry: one back press returns to the previous page", async () => {
    renderLayout();
    await screen.findByRole("heading", { name: "Files page" });
    await userEvent.click(within(await openMenu()).getByRole("link", { name: "Trash" }));
    await settle();
    expect(window.location.pathname).toBe("/trash");
    act(() => window.history.back());
    await settle();
    expect(window.location.pathname).toBe("/files");
    expect(screen.getByRole("heading", { name: "Files page" })).toBeInTheDocument();
  });

  it("closes when choosing the current page, which stays as it was", async () => {
    renderLayout("/files");
    await screen.findByRole("heading", { name: "Files page" });
    await userEvent.click(within(await openMenu()).getByRole("link", { name: "Trash" }));
    await settle();
    await userEvent.click(within(await openMenu()).getByRole("link", { name: "Trash" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await settle();
    expect(screen.getByRole("heading", { name: "Trash page" })).toBeInTheDocument();
    // Still one step back to /files: tapping the current page added no entry.
    act(() => window.history.back());
    await settle();
    expect(window.location.pathname).toBe("/files");
  });

  it("closes with the back gesture without changing page", async () => {
    renderLayout("/trash");
    await screen.findByRole("heading", { name: "Trash page" });
    await openMenu();
    act(() => window.history.back());
    await settle();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/trash");
    expect(screen.getByRole("heading", { name: "Trash page" })).toBeInTheDocument();
  });
});

describe("side menu on a wide screen (FR-013)", () => {
  beforeEach(() => setViewport("wide"));

  it("keeps its collapsed or expanded state when an entry is chosen", async () => {
    renderLayout();
    await screen.findByRole("heading", { name: "Files page" });
    const sidebar = () => document.querySelector("[data-slot=sidebar][data-state]")!;
    expect(sidebar()).toHaveAttribute("data-state", "expanded");
    await userEvent.click(screen.getByRole("link", { name: "Trash" }));
    expect(sidebar()).toHaveAttribute("data-state", "expanded");

    await userEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    expect(sidebar()).toHaveAttribute("data-state", "collapsed");
    await userEvent.click(screen.getByRole("link", { name: "Settings" }));
    expect(sidebar()).toHaveAttribute("data-state", "collapsed");
    expect(screen.getByRole("heading", { name: "Settings page" })).toBeInTheDocument();
  });
});

// Regression: the app shell only had a minimum height, so lists grew to their full content height
// and the virtualizer rendered every row of a 10,000-entry folder (found by quickstart Q9 in a
// real browser; jsdom has no layout). The shell must be exactly one viewport tall, with the page
// content scrolling inside it, so each list gets a bounded scroll box.
describe("app shell height (SC-007, MVP SC-004)", () => {
  for (const kind of ["narrow", "wide"] as const) {
    it(`is one viewport tall with scrolling content (${kind})`, async () => {
      setViewport(kind);
      renderLayout();
      const page = await screen.findByRole("heading", { name: "Files page" });
      expect(document.querySelector("[data-slot=sidebar-wrapper]")).toHaveClass("h-svh");
      expect(page.parentElement).toHaveClass("overflow-auto", "min-h-0");
    });
  }
});

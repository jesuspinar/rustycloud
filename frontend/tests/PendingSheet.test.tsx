import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/auth/AuthContext";
import { AppLayout } from "@/components/AppLayout";
import { reportOutcome } from "@/offline/connection";
import { OfflineProvider } from "@/offline/OfflineContext";
import { getMeta, getPendingSave, putPendingSave, updatePendingSave, type PendingSave } from "@/offline/store";
import { createFakeServer, type FakeServer } from "./fake-server";
import { blobUrls, installOfflineEnv, setViewport } from "./helpers";

// Spec 007 Story 3, FR-017–FR-019, contract §5 "Indicator" and "Pending list".

const ALICE = "1:alice";
const FAR = Date.now() + 3_600_000;

function Where() {
  const l = useLocation();
  return <p data-testid="where">{l.pathname + l.search}</p>;
}

function renderLayout() {
  window.history.replaceState(null, "", "/files");
  return render(
    <BrowserRouter>
      <AuthProvider>
        <OfflineProvider>
          <Routes>
            <Route element={<AppLayout />}>
              <Route path="/files/*" element={<Where />} />
            </Route>
          </Routes>
        </OfflineProvider>
      </AuthProvider>
    </BrowserRouter>,
  );
}

let server: FakeServer;
beforeEach(() => {
  setViewport("wide");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function start(options: { secure?: boolean } = {}) {
  const setup = installOfflineEnv({ secure: options.secure });
  server = createFakeServer({ files: { "/Notes/a.txt": "a", "/Notes/b.md": "b", "/Docs/c.txt": "c" } });
  return setup;
}

/** Uploads fail at the network level while everything else works (a flaky upload path). */
function blockUploads() {
  const original = server.fetch.getMockImplementation()!;
  server.fetch.mockImplementation(async (input, init) => {
    if (init?.method === "PUT") throw new TypeError("Failed to fetch");
    return original(input, init);
  });
}

async function seed(path: string, patch: Partial<PendingSave> = {}, savedAgo = 0) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dir = path.slice(0, path.lastIndexOf("/"));
  const res = await putPendingSave({ accountKey: ALICE, path, dir, name, text: `${name} changed\n`, meta: { bom: false, lineEnding: "\n" }, baseEtag: server.etag(path) ?? '"x"' }, 0);
  if (!res.ok) throw new Error(res.reason);
  await updatePendingSave(ALICE, path, 1, { savedAt: Date.now() - savedAgo, ...patch });
}

const indicator = () => screen.queryByRole("button", { name: /not uploaded|Offline/ });

describe("indicator (FR-017)", () => {
  it("is not shown when nothing is pending and the server answers", async () => {
    start();
    renderLayout();
    await screen.findByTestId("where");
    await new Promise((r) => setTimeout(r, 50));
    expect(indicator()).toBeNull();
  });

  it("counts pending saves, says when offline, and flags conflicts", async () => {
    start();
    await seed("/Notes/a.txt", { reason: "storage-limit", nextAttemptAt: FAR });
    await seed("/Notes/b.md", { reason: "storage-limit", nextAttemptAt: FAR });
    renderLayout();
    expect(await screen.findByRole("button", { name: "2 not uploaded" })).toBeInTheDocument();
    act(() => reportOutcome("network"));
    expect(await screen.findByRole("button", { name: "Offline · 2 not uploaded" })).toBeInTheDocument();
    await act(() => updatePendingSave(ALICE, "/Notes/a.txt", 1, { status: "conflict", conflict: "changed", reason: null }));
    expect(await screen.findByRole("button", { name: "Offline · 2 not uploaded, 1 needs your attention" })).toBeInTheDocument();
  });

  it("says Offline with nothing pending", async () => {
    start();
    renderLayout();
    await screen.findByTestId("where");
    await waitFor(async () => expect(await getMeta("account")).toBeTruthy());
    act(() => reportOutcome("network"));
    expect(await screen.findByRole("button", { name: "Offline" })).toBeInTheDocument();
  });
});

describe("pending list (FR-018, FR-019)", () => {
  async function openList() {
    const button = await waitFor(() => {
      const b = indicator();
      expect(b).not.toBeNull();
      return b!;
    });
    await userEvent.click(button);
    const sheet = await screen.findByRole("dialog", { name: "Changes not uploaded" });
    // The list's code is loaded on first open.
    await waitFor(() => expect(within(sheet).queryByText("Loading…")).toBeNull());
    return sheet;
  }
  const rows = (sheet: HTMLElement) => within(sheet).getAllByRole("listitem");

  it("lists every pending save, newest first, with folder, time and reason", async () => {
    start();
    blockUploads();
    await seed("/Docs/c.txt", { reason: "offline" }, 3 * 60_000);
    await seed("/Notes/b.md", { reason: "storage-limit", message: "This would exceed your storage limit.", nextAttemptAt: FAR }, 60 * 60_000);
    await seed("/Notes/a.txt", { status: "conflict", conflict: "deleted", reason: null }, 0);
    renderLayout();
    const sheet = await openList();
    const items = rows(sheet);
    expect(items.map((r) => within(r).getByRole("heading").textContent)).toEqual(["a.txt", "c.txt", "b.md"]);
    expect(items[0]).toHaveTextContent("/Notes");
    expect(items[0]).toHaveTextContent("Saved just now");
    expect(items[0]).toHaveTextContent("Deleted or moved somewhere else");
    expect(items[1]).toHaveTextContent("Saved 3 minutes ago");
    expect(items[1]).toHaveTextContent("Waiting for a connection");
    expect(items[2]).toHaveTextContent("Saved 1 hour ago");
    expect(items[2]).toHaveTextContent("This would exceed your storage limit. Free some space, it will upload automatically.");
  });

  it.each([
    ["sign-in", { reason: "sign-in" }, "Sign in again to upload"],
    ["disk-full", { reason: "disk-full", nextAttemptAt: FAR }, "The server is out of disk space."],
    ["error", { reason: "error", message: "Boom.", nextAttemptAt: FAR }, "Boom."],
    ["changed", { status: "conflict", conflict: "changed", reason: null }, "Changed somewhere else after you edited it"],
    ["folder-gone", { status: "conflict", conflict: "folder-gone", reason: null }, "Its folder no longer exists"],
  ] as const)("shows the reason %s", async (_, patch, text) => {
    start();
    if (patch.reason === "sign-in") {
      // The session ends after the app has loaded: the upload's account check gets 401.
      const original = server.fetch.getMockImplementation()!;
      let meCalls = 0;
      server.fetch.mockImplementation(async (input, init) =>
        String(input).endsWith("/api/v1/me") && ++meCalls > 1 ? new Response(JSON.stringify({ code: "unauthorized", message: "Sign in." }), { status: 401 }) : original(input, init),
      );
      await seed("/Notes/a.txt");
    } else {
      blockUploads();
      await seed("/Notes/a.txt", patch as Partial<PendingSave>);
    }
    renderLayout();
    const sheet = await openList();
    expect(rows(sheet)[0]).toHaveTextContent(text);
    if (patch.reason === "sign-in") {
      const link = within(rows(sheet)[0]).getByRole("link", { name: /Sign in/ });
      expect(link).toHaveAttribute("target", "_blank");
      expect(link.getAttribute("href")).toMatch(/^\/login/);
    }
  });

  it("Open goes to the editor; Download saves the pending text", async () => {
    start();
    blockUploads();
    await seed("/Notes/a.txt");
    const clicks: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push(this.download);
    });
    renderLayout();
    let sheet = await openList();
    await userEvent.click(within(rows(sheet)[0]).getByRole("button", { name: "Download" }));
    expect(clicks).toEqual(["a.txt"]);
    expect(await [...blobUrls.created.values()].at(-1)!.text()).toBe("a.txt changed\n");
    await userEvent.click(within(rows(sheet)[0]).getByRole("button", { name: "Open" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/files/Notes?edit=a.txt"));
    sheet = screen.queryByRole("dialog", { name: "Changes not uploaded" })!;
    expect(sheet).toBeNull();
  });

  it("Discard asks first, with Keep as the default", async () => {
    start();
    blockUploads();
    await seed("/Notes/a.txt");
    await seed("/Notes/b.md");
    renderLayout();
    const sheet = await openList();
    const row = rows(sheet).find((r) => r.textContent?.includes("b.md"))!;
    await userEvent.click(within(row).getByRole("button", { name: "Discard…" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(within(confirm).getByRole("button", { name: "Keep" })).toHaveFocus();
    await userEvent.click(within(confirm).getByRole("button", { name: "Discard" }));
    await waitFor(async () => expect(await getPendingSave(ALICE, "/Notes/b.md")).toBeNull());
    expect(await getPendingSave(ALICE, "/Notes/a.txt")).not.toBeNull();
    await waitFor(() => expect(rows(sheet)).toHaveLength(1));
  });

  it("offers the conflict choices in the row", async () => {
    start();
    await seed("/Notes/a.txt", { status: "conflict", conflict: "changed", reason: null, latestEtag: '"stale"' });
    server.setFile("/Notes/a.txt", "theirs");
    await updatePendingSave(ALICE, "/Notes/a.txt", 1, { latestEtag: server.etag("/Notes/a.txt")! });
    renderLayout();
    const sheet = await openList();
    const row = rows(sheet)[0];
    expect(within(row).getByRole("button", { name: "Save as copy" })).toBeInTheDocument();
    await userEvent.click(within(row).getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(server.text("/Notes/a.txt")).toBe("a.txt changed\n"));
  });

  it("Try again now retries at once, even a backed-off save, and the upload is announced", async () => {
    start();
    server.quota(0);
    await seed("/Notes/a.txt", { reason: "storage-limit", nextAttemptAt: FAR });
    renderLayout();
    const sheet = await openList();
    server.quota(null);
    await userEvent.click(within(sheet).getByRole("button", { name: "Try again now" }));
    await waitFor(() => expect(server.text("/Notes/a.txt")).toBe("a.txt changed\n"));
    await waitFor(() => expect(screen.getByTestId("offline-live")).toHaveTextContent("a.txt uploaded"));
  });

  it("explains that opening without a connection needs HTTPS, only over plain HTTP", async () => {
    start({ secure: false });
    blockUploads();
    await seed("/Notes/a.txt");
    renderLayout();
    const sheet = await openList();
    expect(within(sheet).getByText("Opening rustycloud without a connection needs HTTPS.")).toBeInTheDocument();
  });

  it("returns focus to the indicator when closed", async () => {
    start();
    blockUploads();
    await seed("/Notes/a.txt");
    renderLayout();
    await openList();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(indicator()).toHaveFocus());
  });
});

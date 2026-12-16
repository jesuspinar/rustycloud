import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdUnauthorized } from "@/api/client";
import { RequireAuth } from "@/App";
import { AuthProvider } from "@/auth/AuthContext";
import { AppLayout } from "@/components/AppLayout";
import { notify } from "@/offline/channel";
import { openDb } from "@/offline/db";
import { OfflineProvider } from "@/offline/OfflineContext";
import { getMeta, getPendingSave, listPendingSaves, putPendingSave, setMeta } from "@/offline/store";
import { Login } from "@/pages/Login";
import { createFakeServer, type FakeServer } from "./fake-server";
import { installOfflineEnv, setViewport } from "./helpers";

// Spec 007 FR-020, FR-025, FR-027, research R9, SC-006, SC-007.

const ALICE = "1:alice";

function renderApp() {
  window.history.replaceState(null, "", "/files");
  return render(
    <BrowserRouter>
      <AuthProvider>
        <OfflineProvider>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route
              element={
                <RequireAuth>
                  <AppLayout />
                </RequireAuth>
              }
            >
              <Route path="/files" element={<h1>Files page</h1>} />
            </Route>
          </Routes>
        </OfflineProvider>
      </AuthProvider>
    </BrowserRouter>,
  );
}

let server: FakeServer;
beforeEach(() => {
  installOfflineEnv();
  setViewport("wide");
  server = createFakeServer({ files: { "/Notes/a.txt": "a", "/Notes/b.txt": "b" } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Uploads fail at the network level, so pending saves stay pending. */
function blockUploads() {
  const original = server.fetch.getMockImplementation()!;
  server.fetch.mockImplementation(async (input, init) => {
    if (init?.method === "PUT") throw new TypeError("Failed to fetch");
    return original(input, init);
  });
}

async function seed(path: string, account = ALICE) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  await putPendingSave({ accountKey: account, path, dir: "/Notes", name, text: "mine", meta: { bom: false, lineEnding: "\n" }, baseEtag: '"x"' }, 0);
}

async function seedCopy(path: string) {
  const db = await openDb();
  await new Promise<void>((resolve) => {
    const t = db.transaction("copies", "readwrite");
    t.objectStore("copies").put({ accountKey: ALICE, path, dir: "/Notes", name: "c.txt", text: "c", meta: { bom: false, lineEnding: "\n" }, etag: '"e"', size: 1, openedAt: 1 });
    t.oncomplete = () => resolve();
  });
}

async function allCopies(): Promise<unknown[]> {
  const db = await openDb();
  return new Promise((resolve) => {
    const r = db.transaction("copies").objectStore("copies").getAll();
    r.onsuccess = () => resolve(r.result);
  });
}

const signOutButton = () => screen.findByRole("button", { name: "Sign out" });

describe("signing out with changes not uploaded (FR-020)", () => {
  it("warns, naming the files; Cancel changes nothing", async () => {
    blockUploads();
    await seed("/Notes/a.txt");
    await seed("/Notes/b.txt");
    renderApp();
    await screen.findByRole("button", { name: /2 not uploaded/ });
    await userEvent.click(await signOutButton());
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("2 files have changes that are not uploaded. Signing out removes them from this device.");
    expect(within(dialog).getByText("a.txt")).toBeInTheDocument();
    expect(within(dialog).getByText("b.txt")).toBeInTheDocument();
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();
    await userEvent.click(cancel);
    expect(screen.getByRole("heading", { name: "Files page" })).toBeInTheDocument();
    expect(await listPendingSaves(ALICE)).toHaveLength(2);
    expect(server.fetch.mock.calls.some(([, i]) => i?.method === "DELETE")).toBe(false);
  });

  it("Sign out and remove changes leaves nothing of the account on the device (SC-006)", async () => {
    blockUploads();
    await seed("/Notes/a.txt");
    await seedCopy("/Notes/c.txt");
    await setMeta(`notice:${ALICE}`, true);
    renderApp();
    await screen.findByRole("button", { name: /1 not uploaded/ });
    await waitFor(async () => expect(await getMeta("account")).toBeTruthy());
    await userEvent.click(await signOutButton());
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Sign out and remove changes" }));
    await screen.findByRole("button", { name: "Sign in" });
    expect(server.fetch.mock.calls.some(([u, i]) => String(u).endsWith("/api/v1/session") && i?.method === "DELETE")).toBe(true);
    expect(await listPendingSaves(ALICE)).toEqual([]);
    expect(await allCopies()).toEqual([]);
    expect(await getMeta("account")).toBeUndefined();
    expect(await getMeta(`notice:${ALICE}`)).toBeUndefined();
  });

  it("without pending saves signs out at once, still removing copies and the remembered account", async () => {
    await seedCopy("/Notes/c.txt");
    renderApp();
    await screen.findByRole("heading", { name: "Files page" });
    await waitFor(async () => expect(await getMeta("account")).toBeTruthy());
    await userEvent.click(await signOutButton());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await screen.findByRole("button", { name: "Sign in" });
    expect(await allCopies()).toEqual([]);
    expect(await getMeta("account")).toBeUndefined();
  });
});

describe("signing out while the server cannot be reached (R9)", () => {
  it("signs out on this device, and ends the server session at the next start", async () => {
    renderApp();
    await screen.findByRole("heading", { name: "Files page" });
    server.down();
    await userEvent.click(await signOutButton());
    expect(await screen.findByText("You're signed out on this device. The server session will end when you're back online.")).toBeInTheDocument();
    expect(await getMeta("signOutPending")).toBe(true);
  });

  it("at the next start, sends DELETE /session before anything else and stays signed out", async () => {
    await setMeta("signOutPending", true);
    renderApp();
    await screen.findByRole("button", { name: "Sign in" });
    const urls = server.fetch.mock.calls.map(([u, i]) => `${i?.method ?? "GET"} ${String(u)}`);
    expect(urls[0]).toBe("DELETE /api/v1/session");
    expect(await getMeta("signOutPending")).toBeUndefined();
  });

  it("stays signed out while that still fails, though the cookie may still be valid", async () => {
    await setMeta("signOutPending", true);
    const original = server.fetch.getMockImplementation()!;
    server.fetch.mockImplementation(async (input, init) => {
      if (init?.method === "DELETE") throw new TypeError("Failed to fetch");
      return original(input, init);
    });
    renderApp();
    await screen.findByRole("button", { name: "Sign in" });
    expect(server.fetch.mock.calls.some(([u]) => String(u).endsWith("/api/v1/me"))).toBe(false);
    expect(await getMeta("signOutPending")).toBe(true);
  });
});

describe("other tabs and other accounts", () => {
  it("a sign-out in another tab sends this tab to the sign-in page", async () => {
    renderApp();
    await screen.findByRole("heading", { name: "Files page" });
    act(() => notify({ type: "signed-out", accountKey: ALICE }));
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("but not while an editor holds unsaved text (spec 006 FR-014)", async () => {
    renderApp();
    await screen.findByRole("heading", { name: "Files page" });
    holdUnauthorized(true);
    try {
      act(() => notify({ type: "signed-out", accountKey: ALICE }));
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.getByRole("heading", { name: "Files page" })).toBeInTheDocument();
    } finally {
      holdUnauthorized(false);
    }
  });

  it("SC-007: another account on the same browser never sees alice's saves", async () => {
    await seed("/Notes/a.txt");
    server.signInAs({ id: 2, username: "bob" });
    renderApp();
    await screen.findByRole("heading", { name: "Files page" });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("button", { name: /not uploaded/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "Changes that need your attention" })).toBeNull();
    expect(await getPendingSave(ALICE, "/Notes/a.txt")).toMatchObject({ text: "mine", status: "waiting" });
    expect(server.text("/Notes/a.txt")).toBe("a");
  });
});

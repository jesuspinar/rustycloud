import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { AuthProvider } from "@/auth/AuthContext";
import { probeNow, reportOutcome } from "@/offline/connection";
import { setEnv } from "@/offline/env";
import { OfflineProvider } from "@/offline/OfflineContext";
import { getMeta, putOfflineCopy, putPendingSave, setMeta } from "@/offline/store";
import { Files } from "@/pages/Files";
import { createFakeServer, type FakeServer } from "./fake-server";
import { installOfflineEnv, setViewport } from "./helpers";

// Spec 007 FR-003 (Story 1 part); Story 4 is added in T040.

const ALICE = "1:alice";

const sizes = Object.fromEntries(["clientWidth", "clientHeight", "offsetHeight"].map((k) => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)]));
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 40 });
});
afterAll(() => {
  for (const [k, d] of Object.entries(sizes)) if (d) Object.defineProperty(HTMLElement.prototype, k, d);
});

let server: FakeServer;
beforeEach(() => {
  installOfflineEnv();
  window.history.replaceState(null, "", "/");
  server = createFakeServer({ files: { "/Notes/a.txt": "a\n", "/Notes/b.md": "b\n" } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderFiles(path = "/files/Notes") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <OfflineProvider>
          <Routes>
            <Route path="/files/*" element={<Files />} />
          </Routes>
        </OfflineProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

const row = (name: string) => screen.getAllByRole("row").find((r) => r.querySelector(`[title="${name}"]`))!;

async function seedPending(path: string, text: string) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  await putPendingSave({ accountKey: ALICE, path, dir: "/Notes", name, text, meta: { bom: false, lineEnding: "\n" }, baseEtag: server.etag(path)! }, 0);
}

describe.each(["wide", "narrow"] as const)("pending marker in the %s list (FR-003)", (viewport) => {
  it("marks files with a pending save, and drops the mark once it is uploaded", async () => {
    setViewport(viewport);
    renderFiles();
    await screen.findByTitle("a.txt");
    expect(screen.queryByLabelText("Not uploaded yet")).toBeNull();
    // The session is confirmed (and remembered) before the server goes away.
    await waitFor(async () => expect(await getMeta("account")).toBeTruthy());

    server.down();
    await act(() => seedPending("/Notes/a.txt", "a changed\n"));
    await waitFor(() => expect(within(row("a.txt")).getByLabelText("Not uploaded yet")).toBeInTheDocument());
    expect(within(row("b.md")).queryByLabelText("Not uploaded yet")).toBeNull();

    server.up();
    act(() => reportOutcome("network"));
    await act(() => probeNow());
    await waitFor(() => expect(server.text("/Notes/a.txt")).toBe("a changed\n"));
    await waitFor(() => expect(screen.queryByLabelText("Not uploaded yet")).toBeNull());
  });
});

describe("Story 4: the Files page while offline (FR-022, FR-024, contract §5)", () => {
  const META = { bom: false, lineEnding: "\n" as const };

  async function rememberAlice() {
    await setMeta("account", { id: 1, username: "alice", role: "user" });
  }

  it("starting offline lists the files available offline; a row opens the editor from its copy", async () => {
    setViewport("wide");
    let t = 1_000_000;
    setEnv({ now: () => (t += 1000) });
    await rememberAlice();
    await putOfflineCopy({ accountKey: ALICE, path: "/Notes/a.txt", dir: "/Notes", name: "a.txt", text: "a from copy\n", meta: META, etag: '"e-old"' });
    await putPendingSave({ accountKey: ALICE, path: "/Docs/b.md", dir: "/Docs", name: "b.md", text: "b pending\n", meta: META, baseEtag: '"e-b"' }, 0);
    server.down();
    renderFiles("/files/Notes");
    expect(await screen.findByRole("heading", { name: "You're offline" })).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "Available offline" });
    const items = await waitFor(() => {
      const found = within(list).getAllByRole("listitem");
      expect(found).toHaveLength(2);
      return found;
    });
    expect(items.map((i) => i.textContent)).toEqual([expect.stringContaining("b.md"), expect.stringContaining("a.txt")]);
    expect(items[0]).toHaveTextContent("/Docs");
    await userEvent.click(within(items[1]).getByRole("link", { name: /a\.txt/ }));
    const dialog = await screen.findByRole("dialog", { name: "a.txt" });
    await waitFor(() => expect((within(dialog).getByRole("textbox") as HTMLTextAreaElement).value).toBe("a from copy\n"));
    expect(within(dialog).getByText(/^Offline copy from .*\. It may be out of date\.$/)).toBeInTheDocument();
  });

  it("an editor address for a file not kept on this device says so", async () => {
    setViewport("wide");
    await rememberAlice();
    server.down();
    renderFiles("/files/Notes?edit=never.txt");
    const dialog = await screen.findByRole("dialog", { name: "never.txt" });
    expect(await within(dialog).findByText("This file isn't available offline.")).toBeInTheDocument();
  });

  it.each(["wide", "narrow"] as const)("with a listing on screen (%s), actions that need the server are disabled while offline", async (viewport) => {
    setViewport(viewport);
    renderFiles();
    await screen.findByTitle("a.txt");
    // Signed in (the app only shows Files once the session is settled).
    await waitFor(async () => expect(await getMeta("account")).toBeTruthy());
    act(() => reportOutcome("network"));
    for (const name of ["New folder", "New text file", "Upload", "More actions"]) {
      const button = await screen.findByRole("button", { name: new RegExp(`^${name}`) });
      await waitFor(() => expect(button, name).toBeDisabled());
    }
    expect(screen.getAllByText("You're offline").length).toBeGreaterThan(0);
    act(() => reportOutcome("ok"));
    await waitFor(() => expect(screen.getByRole("button", { name: /^New folder/ })).toBeEnabled());
  });
});

describe("Story 4: other pages and sign-in while offline", () => {
  function renderApp(path: string) {
    window.history.replaceState(null, "", path);
    return render(
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <OfflineProvider>
            <App />
          </OfflineProvider>
        </AuthProvider>
      </MemoryRouter>,
    );
  }

  it.each(["/trash", "/settings", "/admin"])("%s says it is not available offline, with a link to Files", async (path) => {
    setViewport("wide");
    await setMeta("account", { id: 1, username: "alice", role: "admin" });
    server.down();
    renderApp(path);
    expect(await screen.findByText("Not available offline.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to Files" })).toHaveAttribute("href", "/files");
  });

  it("the sign-in page says it is offline and disables the form when no account is remembered", async () => {
    setViewport("wide");
    server.down();
    renderApp("/login");
    expect(await screen.findByText("You're offline. Connect to sign in.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
  });
});

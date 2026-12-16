import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdUnauthorized, setUnauthorizedHandler } from "@/api/client";
import { AuthProvider, useAuth } from "@/auth/AuthContext";
import { probeNow, reportOutcome } from "@/offline/connection";
import { usePendingSaves } from "@/offline/hooks";
import { OfflineProvider } from "@/offline/OfflineContext";
import { getMeta, putPendingSave, setMeta } from "@/offline/store";
import { createFakeServer, type FakeServer } from "./fake-server";
import { installOfflineEnv } from "./helpers";

// Spec 007 research R8, data-model.md "Auth status.status", "meta records.account", FR-025,
// FR-029.

function Probe() {
  const { status, me } = useAuth();
  const pending = usePendingSaves();
  return (
    <>
      <p data-testid="status">{status}</p>
      <p data-testid="who">{me ? `${me.id}:${me.username}` : "-"}</p>
      <p data-testid="pending">{pending.length}</p>
    </>
  );
}

function renderProbe() {
  return render(
    <MemoryRouter>
      <AuthProvider>
        <OfflineProvider>
          <Probe />
        </OfflineProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

const status = () => screen.getByTestId("status").textContent;
const who = () => screen.getByTestId("who").textContent;

let server: FakeServer;
beforeEach(() => {
  installOfflineEnv();
  server = createFakeServer({ files: { "/a.txt": "a" } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  setUnauthorizedHandler(() => {});
});

describe("the remembered account (R8)", () => {
  it("is stored after each successful /me, with no secrets", async () => {
    renderProbe();
    await waitFor(() => expect(status()).toBe("signed-in"));
    await waitFor(async () => expect(await getMeta("account")).toEqual({ id: 1, username: "alice", role: "user" }));
  });
});

describe("starting without a connection", () => {
  it("is offline as the remembered account", async () => {
    await setMeta("account", { id: 1, username: "alice", role: "user" });
    server.down();
    renderProbe();
    await waitFor(() => expect(status()).toBe("offline"));
    expect(who()).toBe("1:alice");
  });

  it("is signed out without a remembered account", async () => {
    server.down();
    renderProbe();
    await waitFor(() => expect(status()).toBe("signed-out"));
  });

  it("asks the server nothing that needs a session while offline (FR-029)", async () => {
    await setMeta("account", { id: 1, username: "alice", role: "user" });
    await putPendingSave({ accountKey: "1:alice", path: "/a.txt", dir: "/", name: "a.txt", text: "x", meta: { bom: false, lineEnding: "\n" }, baseEtag: '"e"' }, 0);
    server.down();
    renderProbe();
    await waitFor(() => expect(status()).toBe("offline"));
    await waitFor(() => expect(screen.getByTestId("pending").textContent).toBe("1"));
    const before = server.fetch.mock.calls.length;
    await new Promise((r) => setTimeout(r, 50));
    const later = server.fetch.mock.calls.slice(before).map(([u]) => String(u));
    expect(later.filter((u) => u.startsWith("/api/"))).toEqual([]);
  });
});

describe("when the connection comes back", () => {
  async function startOffline() {
    await setMeta("account", { id: 1, username: "alice", role: "user" });
    server.down();
    renderProbe();
    await waitFor(() => expect(status()).toBe("offline"));
    server.up();
  }

  it("signs in again as the same account", async () => {
    await startOffline();
    await act(() => probeNow());
    await waitFor(() => expect(status()).toBe("signed-in"));
    expect(who()).toBe("1:alice");
  });

  it("switches to another signed-in account, hiding the first one's saves (FR-025)", async () => {
    await putPendingSave({ accountKey: "1:alice", path: "/a.txt", dir: "/", name: "a.txt", text: "x", meta: { bom: false, lineEnding: "\n" }, baseEtag: '"e"' }, 0);
    await startOffline();
    await waitFor(() => expect(screen.getByTestId("pending").textContent).toBe("1"));
    server.signInAs({ id: 2, username: "bob" });
    act(() => reportOutcome("network"));
    await act(() => probeNow());
    await waitFor(() => expect(who()).toBe("2:bob"));
    expect(screen.getByTestId("pending").textContent).toBe("0");
  });

  it("goes to sign-in on 401, but not while an editor holds unsaved text", async () => {
    const redirect = vi.fn();
    setUnauthorizedHandler(redirect);
    await startOffline();
    server.expireSession();
    holdUnauthorized(true);
    try {
      await act(() => probeNow());
      await new Promise((r) => setTimeout(r, 50));
      expect(status()).toBe("offline");
      expect(redirect).not.toHaveBeenCalled();
    } finally {
      holdUnauthorized(false);
    }
    act(() => reportOutcome("network"));
    await act(() => probeNow());
    await waitFor(() => expect(status()).toBe("signed-out"));
  });

  it("a reset server that reuses id 1 for someone else sees nothing of the first account's", async () => {
    await putPendingSave({ accountKey: "1:alice", path: "/a.txt", dir: "/", name: "a.txt", text: "x", meta: { bom: false, lineEnding: "\n" }, baseEtag: '"e"' }, 0);
    server.signInAs({ id: 1, username: "carol" });
    renderProbe();
    await waitFor(() => expect(who()).toBe("1:carol"));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByTestId("pending").textContent).toBe("0");
  });
});

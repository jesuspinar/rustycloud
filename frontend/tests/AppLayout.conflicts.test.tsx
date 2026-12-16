import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/auth/AuthContext";
import { AppLayout } from "@/components/AppLayout";
import { OfflineProvider } from "@/offline/OfflineContext";
import { putPendingSave, updatePendingSave } from "@/offline/store";
import { createFakeServer } from "./fake-server";
import { installOfflineEnv, setViewport } from "./helpers";

// Spec 007 FR-016, contract §5 "Conflict prompt on start".

const ALICE = "1:alice";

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

async function conflict(path: string, kind: "changed" | "deleted" = "changed") {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const res = await putPendingSave({ accountKey: ALICE, path, dir: "/Notes", name, text: "mine", meta: { bom: false, lineEnding: "\n" }, baseEtag: '"old"' }, 0);
  if (!res.ok) throw new Error(res.reason);
  await updatePendingSave(ALICE, path, 1, { status: "conflict", conflict: kind, reason: null });
}

beforeEach(() => {
  installOfflineEnv();
  setViewport("wide");
  createFakeServer({ files: { "/Notes/x.txt": "x" } });
});
afterEach(() => vi.unstubAllGlobals());

describe("conflict prompt (FR-016)", () => {
  it("says at start how many files need attention, naming each with a link to it", async () => {
    await conflict("/Notes/a.txt");
    await conflict("/Notes/b.md", "deleted");
    renderLayout();
    const prompt = await screen.findByRole("region", { name: "Changes that need your attention" });
    expect(prompt).toHaveTextContent("2 files need your attention");
    await userEvent.click(within(prompt).getByRole("link", { name: "b.md" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/files/Notes?edit=b.md"));
  });

  it("uses the singular for one file, and can be dismissed", async () => {
    await conflict("/Notes/a.txt");
    renderLayout();
    const prompt = await screen.findByRole("region", { name: "Changes that need your attention" });
    expect(prompt).toHaveTextContent("1 file needs your attention");
    await userEvent.click(within(prompt).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("region", { name: "Changes that need your attention" })).toBeNull();
  });

  it("comes back at every start until resolved", async () => {
    await conflict("/Notes/a.txt");
    const first = renderLayout();
    await userEvent.click(within(await screen.findByRole("region", { name: "Changes that need your attention" })).getByRole("button", { name: "Dismiss" }));
    first.unmount();
    renderLayout();
    expect(await screen.findByRole("region", { name: "Changes that need your attention" })).toBeInTheDocument();
  });

  it("is not shown without conflicts", async () => {
    renderLayout();
    await screen.findByTestId("where");
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("region", { name: "Changes that need your attention" })).toBeNull();
  });
});

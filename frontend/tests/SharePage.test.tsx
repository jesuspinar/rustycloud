import { screen, waitFor, within } from "@testing-library/react";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import ShareApp from "@/pages/share/ShareApp";
import { createFakeServer, type FakeShareInit } from "./fake-server";
import { setViewport } from "./helpers";

// Spec 008 Story 1 and contract §7: what a visitor sees through a link.

const T = "A".repeat(43);

function LocationProbe() {
  const loc = useLocation();
  return <output data-testid="location">{loc.pathname + loc.search}</output>;
}

function renderShare(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              <ShareApp />
              <LocationProbe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

function serve(share: Partial<FakeShareInit> = {}) {
  return createFakeServer({
    user: null,
    files: {
      "/Trips/Holiday 2026/a.jpg": new Uint8Array([0xff, 0xd8, 0xff]),
      "/Trips/Holiday 2026/notes.bin": "notes",
      "/Trips/Holiday 2026/Day 2/c.txt": "day two",
      "/Trips/report.pdf": "%PDF-1.4",
    },
    shares: [{ token: T, path: "/Trips/Holiday 2026", kind: "folder", ...share }],
  });
}

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1280 });
});
beforeEach(() => setViewport("wide"));
afterEach(() => {
  vi.unstubAllGlobals();
  document.title = "";
});

describe("SharePage, Story 1", () => {
  it("shows a folder link: name, list, subfolders and Download all", async () => {
    const server = serve();
    renderShare(`/s/${T}`);
    expect(await screen.findByRole("heading", { name: "Holiday 2026" })).toBeInTheDocument();
    expect(await screen.findByText("notes.bin")).toBeInTheDocument();
    expect(screen.getByText("Day 2")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Download all" })).toHaveAttribute("href", `/api/v1/public/s/${T}/archive?dir=%2F`);
    expect(screen.getByRole("link", { name: "Download notes.bin" })).toHaveAttribute("href", `/api/v1/public/s/${T}/content/notes.bin`);
    expect(document.title).toBe("Holiday 2026 – rustycloud");

    await userEvent.click(screen.getByText("Day 2"));
    expect(await screen.findByText("c.txt")).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent(`/s/${T}/Day%202`);
    const crumbs = screen.getByRole("navigation", { name: "breadcrumb" });
    expect(within(crumbs).getByRole("link", { name: "Holiday 2026" })).toBeInTheDocument();
    expect(crumbs).not.toHaveTextContent("Trips");
    expect(screen.getByRole("link", { name: "Download all" })).toHaveAttribute("href", `/api/v1/public/s/${T}/archive?dir=%2FDay+2`);

    // Nothing about an account is ever asked for.
    expect(server.requests.some((r) => r.includes("/api/v1/me"))).toBe(false);
    expect(server.requests.every((r) => r.includes(`/api/v1/public/s/${T}`))).toBe(true);
  });

  it("opens viewable files in the viewer through the link", async () => {
    const server = serve();
    renderShare(`/s/${T}`);
    await userEvent.click(await screen.findByText("a.jpg"));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent(`/s/${T}?view=a.jpg`);
    await waitFor(() => expect(server.requests).toContain(`GET /api/v1/public/s/${T}/content/a.jpg`));
  });

  it("shows a file link: details and Download", async () => {
    serve({ path: "/Trips/report.pdf", kind: "file" });
    renderShare(`/s/${T}`);
    expect(await screen.findByRole("heading", { name: "report.pdf" })).toBeInTheDocument();
    expect(screen.getByText(/^8 B ·/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Download" })).toHaveAttribute("href", `/api/v1/public/s/${T}/content/`);
  });

  it("says a dead link is not available, and nothing else", async () => {
    serve({ state: "expired" });
    renderShare(`/s/${T}`);
    expect(await screen.findByRole("heading", { name: "This link is not available" })).toBeInTheDocument();
    expect(screen.getByText(/expired or been turned off/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("Holiday");
    expect(document.title).toBe("rustycloud");
  });

  it("treats a malformed address as not available", async () => {
    serve();
    renderShare(`/s/${T}/..`);
    expect(await screen.findByRole("heading", { name: "This link is not available" })).toBeInTheDocument();
  });

  it("asks to wait when rate limited", async () => {
    const server = serve();
    server.rateLimit(150);
    renderShare(`/s/${T}`);
    expect(await screen.findByText("Too many attempts. Try again in 3 minutes.")).toBeInTheDocument();
  });

  it("offers no way to change anything", async () => {
    serve();
    renderShare(`/s/${T}`);
    await screen.findByText("notes.bin");
    for (const name of [/rename/i, /delete/i, /move/i, /upload/i]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });
});

describe("SharePage, Story 3: password-protected links", () => {
  it("asks for the password and shows nothing about the item until then", async () => {
    serve({ password: "correct horse battery" });
    renderShare(`/s/${T}`);
    expect(await screen.findByRole("heading", { name: "This link is protected" })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("Holiday");
    expect(document.title).toBe("rustycloud");

    await userEvent.type(screen.getByLabelText("Password"), "wrong password");
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That password is not right.");

    await userEvent.clear(screen.getByLabelText("Password"));
    await userEvent.type(screen.getByLabelText("Password"), "correct horse battery");
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(await screen.findByText("notes.bin")).toBeInTheDocument();
    expect(document.title).toBe("Holiday 2026 – rustycloud");
  });

  it("goes back to the form when the password changes while browsing", async () => {
    const server = serve({ password: "correct horse battery" });
    server.shares[0].unlocked = true;
    renderShare(`/s/${T}`);
    await screen.findByText("Day 2");
    server.shares[0].unlocked = false;
    await userEvent.click(screen.getByText("Day 2"));
    expect(await screen.findByRole("heading", { name: "This link is protected" })).toBeInTheDocument();
  });
});

/** Stands in for XMLHttpRequest (uploads use XHR for progress), forwarding to `fetch`. */
function installXhrOverFetch() {
  class FakeXhr {
    status = 0;
    responseText = "";
    upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    private method = "GET";
    private url = "";
    private headers: Record<string, string> = {};
    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader(k: string, v: string) {
      this.headers[k] = v;
    }
    send(body: Blob) {
      void (async () => {
        const res = await fetch(this.url, { method: this.method, headers: this.headers, body: new Uint8Array(await body.arrayBuffer()) });
        this.upload.onprogress?.({ lengthComputable: true, loaded: body.size, total: body.size });
        this.status = res.status;
        this.responseText = await res.text();
        this.onload?.();
      })();
    }
  }
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
}

function pick(input: HTMLElement, files: File[]) {
  return userEvent.upload(input, files);
}

describe("SharePage, Story 4: uploads", () => {
  it("offers uploads only on links that allow them", async () => {
    serve();
    renderShare(`/s/${T}`);
    await screen.findByText("notes.bin");
    expect(screen.queryByRole("button", { name: /upload/i })).not.toBeInTheDocument();
  });

  it("uploads, keeps both on a clash and says under which name", async () => {
    const server = serve({ allow_upload: true });
    installXhrOverFetch();
    renderShare(`/s/${T}`);
    await screen.findByText("notes.bin");
    expect(screen.getByRole("button", { name: "Upload" })).toBeInTheDocument();
    await pick(screen.getByLabelText("Files to upload"), [new File(["mine"], "notes.bin"), new File(["new"], "fresh.txt")]);
    expect(await screen.findByText("Saved as notes (1).bin because notes.bin already exists.")).toBeInTheDocument();
    await waitFor(() => expect(server.text("/Trips/Holiday 2026/fresh.txt")).toBe("new"));
    expect(server.text("/Trips/Holiday 2026/notes.bin")).toBe("notes");
    expect(server.text("/Trips/Holiday 2026/notes (1).bin")).toBe("mine");
    // The list shows the new files.
    expect(await within(screen.getByRole("table", { name: "Files" })).findByText("fresh.txt")).toBeInTheDocument();
    // Never the owner's conflict question, and never a replace.
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(server.requests.some((r) => r.includes("conflict="))).toBe(false);
  });

  it("puts a dropped folder whose name exists under a new name", async () => {
    const server = serve({ allow_upload: true });
    installXhrOverFetch();
    renderShare(`/s/${T}`);
    await screen.findByText("Day 2");
    const folderFile = new File(["x"], "x.txt");
    Object.defineProperty(folderFile, "webkitRelativePath", { value: "Day 2/x.txt" });
    await pick(screen.getByLabelText("Files to upload"), [folderFile]);
    await waitFor(() => expect(server.text("/Trips/Holiday 2026/Day 2 (1)/x.txt")).toBe("x"));
    expect(server.paths()).not.toContain("/Trips/Holiday 2026/Day 2/x.txt");
  });

  it("says when there is no room, without numbers", async () => {
    const server = serve({ allow_upload: true });
    server.quota(1);
    installXhrOverFetch();
    renderShare(`/s/${T}`);
    await screen.findByText("notes.bin");
    await pick(screen.getByLabelText("Files to upload"), [new File(["too big"], "big.bin")]);
    expect(await screen.findByText("This folder has no room left.")).toBeInTheDocument();
  });

  it("offers no delete, rename or move even with uploads on", async () => {
    serve({ allow_upload: true });
    renderShare(`/s/${T}`);
    await screen.findByText("notes.bin");
    for (const name of [/rename/i, /delete/i, /move/i, /trash/i]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });
});

describe("SharePage, keyboard only (SC-011)", () => {
  it("reaches every action with Tab and uses them with Enter", async () => {
    serve({ allow_upload: true });
    renderShare(`/s/${T}`);
    await screen.findByText("notes.bin");
    const reached: string[] = [];
    for (let i = 0; i < 25; i++) {
      await userEvent.tab();
      const el = document.activeElement as HTMLElement;
      reached.push(el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "");
    }
    for (const name of ["Upload", "Download all", "Day 2", "a.jpg", "notes.bin", "Download notes.bin", "Download a.jpg"]) {
      expect(reached).toContain(name);
    }
    // Enter on a folder's name opens it.
    screen.getByRole("button", { name: "Day 2" }).focus();
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByText("c.txt")).toBeInTheDocument();
  });

  it("unlocks with the keyboard", async () => {
    serve({ password: "correct horse battery" });
    renderShare(`/s/${T}`);
    const field = await screen.findByLabelText("Password");
    expect(field).toHaveFocus();
    await userEvent.keyboard("correct horse battery{Enter}");
    expect(await screen.findByText("notes.bin")).toBeInTheDocument();
  });
});

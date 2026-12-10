import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useNavigationType } from "react-router";
import { AuthProvider } from "@/auth/AuthContext";
import { openPdf } from "@/components/viewer/pdf-engine";
import { Files } from "@/pages/Files";
import { listing, ME, mockFetch, setViewport } from "./helpers";

// Spec 004 Story 1 (and later Stories 2–3) through the Files page: research R6, R9,
// contract §2–4, data-model.md "Viewer route", "Folder sequence", "Viewer load state".

/** How the mocked PDF reader behaves: open with 5 pages, or ask for a password. */
const pdfMock = vi.hoisted(() => ({ mode: "ready" as "ready" | "password" }));

vi.mock("@/components/viewer/pdf-engine", () => ({
  PDFJS_ASSETS: "/assets/pdfjs-test/",
  MIN_PDF_SCALE: 0.5,
  MAX_PDF_SCALE: 4,
  openPdf: vi.fn(
    async (_url: string, _container: HTMLElement, cb: { onReady: (n: number) => void; onPasswordRequest: (r: string, s: (p: string) => void) => void }) => {
      queueMicrotask(() => (pdfMock.mode === "password" ? cb.onPasswordRequest("needed", () => {}) : cb.onReady(5)));
      return { setScale: vi.fn(), setPage: vi.fn(), destroy: vi.fn() };
    },
  ),
}));

const sizes = Object.fromEntries(
  ["clientWidth", "clientHeight", "offsetHeight"].map((k) => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)]),
);
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 40 });
});
afterAll(() => {
  for (const [k, d] of Object.entries(sizes)) if (d) Object.defineProperty(HTMLElement.prototype, k, d);
});

const downloads: string[] = [];
beforeEach(() => {
  setViewport("wide");
  pdfMock.mode = "ready";
  downloads.length = 0;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.getAttribute("href") ?? "");
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ITEMS = [
  { name: "a.jpg" },
  { name: "b.pdf" },
  { name: "c.zip" },
  { name: "big.png", size: 30_000_000 },
  { name: "Sub", kind: "folder" as const },
];

function server(items: { name: string; kind?: "file" | "folder"; size?: number }[] = ITEMS) {
  return mockFetch((url) => {
    if (url.endsWith("/me")) return { status: 200, body: ME };
    if (url.endsWith("/tree/Photos")) return { status: 200, body: listing("/Photos", items) };
    if (url.includes("/content/")) return { status: 200, bytes: new Uint8Array(100) };
  });
}

/** Shows where the router is, how it got there, and offers the browser's Back button. */
function Where() {
  const location = useLocation();
  const type = useNavigationType();
  const navigate = useNavigate();
  return (
    <>
      <p data-testid="where">{location.pathname + location.search}</p>
      <p data-testid="how">{type}</p>
      <p data-testid="state">{JSON.stringify(location.state)}</p>
      <button type="button" onClick={() => navigate(-1)}>
        Browser back
      </button>
    </>
  );
}

function renderFiles(entries: (string | { pathname: string; search?: string; state?: unknown })[] = ["/files/Photos"]) {
  return render(
    <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
      <AuthProvider>
        <Routes>
          <Route
            path="/files/*"
            element={
              <>
                <Files />
                <Where />
              </>
            }
          />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

const where = () => screen.getByTestId("where").textContent;
const how = () => screen.getByTestId("how").textContent;
const row = (name: string) => screen.getAllByRole("row").find((r) => r.querySelector(`[title="${name}"]`))!;

async function openByDoubleClick(name: string) {
  await screen.findByTitle(name);
  await userEvent.dblClick(row(name));
  return screen.findByRole("dialog", { name });
}

/** Clicks the viewer's own Close button (Radix adds a hidden one; ours is in the toolbar). */
async function closeViewer() {
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close viewer" }));
}

describe("Opening files in the viewer (Story 1)", () => {
  it("double-click on an image opens the viewer instead of downloading (FR-001)", async () => {
    server();
    renderFiles();
    const dialog = await openByDoubleClick("a.jpg");
    expect(where()).toBe("/files/Photos?view=a.jpg");
    expect(how()).toBe("PUSH");
    expect(JSON.parse(screen.getByTestId("state").textContent!)).toEqual({ viewerFromList: true });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(downloads).toEqual([]);
  });

  it("Enter on the active row opens the viewer too", async () => {
    server();
    renderFiles();
    await screen.findByTitle("a.jpg");
    screen.getByRole("grid").focus();
    // Folders sort first: Sub, then a.jpg.
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(await screen.findByRole("dialog", { name: "a.jpg" })).toBeInTheDocument();
  });

  it("a file that is not viewable still downloads (FR-001)", async () => {
    server();
    renderFiles();
    await screen.findByTitle("c.zip");
    await userEvent.dblClick(row("c.zip"));
    expect(downloads).toEqual(["/api/v1/content/Photos/c.zip"]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(where()).toBe("/files/Photos");
  });

  it("the context menu offers Open and Download for viewable files, Download only for others (R9, FR-003)", async () => {
    server();
    renderFiles();
    await screen.findByTitle("a.jpg");
    fireEvent.contextMenu(row("a.jpg"));
    let menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "Open" })).toBeInTheDocument();
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Download" }));
    expect(downloads).toEqual(["/api/v1/content/Photos/a.jpg"]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.contextMenu(row("c.zip"));
    menu = await screen.findByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: "Open" })).not.toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "Download" })).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    fireEvent.contextMenu(row("a.jpg"));
    await userEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Open" }));
    expect(await screen.findByRole("dialog", { name: "a.jpg" })).toBeInTheDocument();
  });

  it("on a phone, the item menu offers Open and Download for viewable files", async () => {
    setViewport("narrow");
    server();
    renderFiles();
    await userEvent.click(await screen.findByRole("button", { name: "Actions for a.jpg" }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "Download" })).toBeInTheDocument();
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Open" }));
    expect(await screen.findByRole("dialog", { name: "a.jpg" })).toBeInTheDocument();
  });

  it("Download in the viewer saves the file like the list does (FR-004)", async () => {
    server();
    renderFiles();
    const dialog = await openByDoubleClick("a.jpg");
    await userEvent.click(within(dialog).getByRole("button", { name: "Download" }));
    expect(downloads).toEqual(["/api/v1/content/Photos/a.jpg"]);
  });

  it.each([
    ["the Close button", closeViewer],
    ["Escape", () => userEvent.keyboard("{Escape}")],
    // The probe sits outside the modal, which hides it from assistive technology and pointers.
    ["the browser's Back button", async () => fireEvent.click(screen.getByRole("button", { name: "Browser back", hidden: true }))],
  ])("closing with %s returns to the folder with the selection and focus kept (FR-005)", async (_, close) => {
    server();
    renderFiles();
    await screen.findByTitle("a.jpg");
    await userEvent.click(row("a.jpg"));
    await openByDoubleClick("a.jpg");
    await close();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(where()).toBe("/files/Photos");
    expect(how()).toBe("POP");
    expect(row("a.jpg")).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(screen.getByRole("grid")).toHaveFocus());
    expect(row("a.jpg")).toHaveAttribute("data-active", "true");
  });

  it("a reloaded or pasted viewer address opens the file; Close then replaces it with the folder (FR-006)", async () => {
    server();
    renderFiles(["/files/Photos?view=b.pdf"]);
    expect(await screen.findByRole("dialog", { name: "b.pdf" })).toBeInTheDocument();
    await closeViewer();
    await waitFor(() => expect(where()).toBe("/files/Photos"));
    expect(how()).toBe("REPLACE");
  });

  it.each(["missing.jpg", "../a.jpg", "Sub", "c.zip"])("?view=%s shows that the file is not available and loads nothing", async (name) => {
    const fetch = server();
    renderFiles([`/files/Photos?view=${encodeURIComponent(name)}`]);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("This file is no longer available.");
    expect(fetch.mock.calls.some(([u]) => String(u).includes("/content/"))).toBe(false);
  });

  it("asks before loading an image over 25 MB, and Download from there downloads (FR-010a)", async () => {
    const fetch = server();
    renderFiles();
    const dialog = await openByDoubleClick("big.png");
    expect(dialog).toHaveTextContent("30 MB");
    expect(fetch.mock.calls.some(([u]) => String(u).includes("/content/"))).toBe(false);
    await userEvent.click(within(dialog).getByRole("button", { name: "Download" }));
    expect(downloads).toEqual(["/api/v1/content/Photos/big.png"]);
    await userEvent.click(within(dialog).getByRole("button", { name: "View anyway" }));
    await waitFor(() => expect(fetch.mock.calls.some(([u]) => String(u).endsWith("/content/Photos/big.png"))).toBe(true));
  });

  it("announces the file name to assistive technology (FR-029)", async () => {
    server();
    renderFiles();
    const dialog = await openByDoubleClick("b.pdf");
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(within(dialog).getByTestId("viewer-live")).toHaveTextContent("b.pdf");
  });
});

describe("Stepping through a folder (Story 2)", () => {
  // Sizes chosen so that sorting by size gives a different order than by name.
  const FOLDER = [
    { name: "1.jpg", size: 500 },
    { name: "2.jpg", size: 100 },
    { name: "3.jpg", size: 400 },
    { name: "4.jpg", size: 200 },
    { name: "5.jpg", size: 300 },
    { name: "doc.pdf", size: 50 },
    { name: "z.zip", size: 10 },
    { name: "Sub", kind: "folder" as const },
  ];
  const title = () => within(screen.getByRole("dialog")).getByRole("heading").textContent;

  async function stepRight(times: number) {
    const seen = [title()];
    for (let i = 0; i < times; i++) {
      await userEvent.keyboard("{ArrowRight}");
      seen.push(title());
    }
    return seen;
  }

  it("follows the list's name order and skips folders and other files (FR-016)", async () => {
    server(FOLDER);
    renderFiles();
    await openByDoubleClick("1.jpg");
    expect(within(screen.getByRole("dialog")).getByText("1 of 6")).toBeInTheDocument();
    expect(await stepRight(5)).toEqual(["1.jpg", "2.jpg", "3.jpg", "4.jpg", "5.jpg", "doc.pdf"]);
    expect(within(screen.getByRole("dialog")).getByText("6 of 6")).toBeInTheDocument();
  });

  it("follows the list's sort order after sorting by size", async () => {
    server(FOLDER);
    renderFiles();
    await screen.findByTitle("1.jpg");
    await userEvent.click(screen.getByRole("button", { name: "Size" }));
    await openByDoubleClick("doc.pdf");
    expect(await stepRight(5)).toEqual(["doc.pdf", "2.jpg", "4.jpg", "5.jpg", "3.jpg", "1.jpg"]);
  });

  it("Next and Previous buttons and the left arrow move too, with the position shown (FR-017)", async () => {
    server(FOLDER);
    renderFiles();
    const dialog = await openByDoubleClick("2.jpg");
    await userEvent.click(within(dialog).getByRole("button", { name: "Next file" }));
    expect(title()).toBe("3.jpg");
    expect(within(dialog).getByText("3 of 6")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Previous file" }));
    expect(title()).toBe("2.jpg");
    await userEvent.keyboard("{ArrowLeft}");
    expect(title()).toBe("1.jpg");
    expect(within(dialog).getByTestId("viewer-live")).toHaveTextContent("1.jpg, 1 of 6");
  });

  it("stops at both ends without wrapping", async () => {
    server(FOLDER);
    renderFiles();
    const dialog = await openByDoubleClick("1.jpg");
    expect(within(dialog).getByRole("button", { name: "Previous file" })).toBeDisabled();
    await userEvent.keyboard("{ArrowLeft}");
    expect(title()).toBe("1.jpg");
    await stepRight(5);
    expect(within(dialog).getByRole("button", { name: "Next file" })).toBeDisabled();
    await userEvent.keyboard("{ArrowRight}");
    expect(title()).toBe("doc.pdf");
  });

  it("steps replace the history entry: one Back closes, focus on the last viewed file (FR-018)", async () => {
    server(FOLDER);
    renderFiles();
    await openByDoubleClick("1.jpg");
    await stepRight(4);
    expect(where()).toBe("/files/Photos?view=5.jpg");
    expect(how()).toBe("REPLACE");
    fireEvent.click(screen.getByRole("button", { name: "Browser back", hidden: true }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(where()).toBe("/files/Photos");
    await waitFor(() => expect(screen.getByRole("grid")).toHaveFocus());
    expect(row("5.jpg")).toHaveAttribute("data-active", "true");
  });

  it("with one viewable file there is nothing to step to", async () => {
    server([{ name: "only.jpg" }, { name: "z.zip" }]);
    renderFiles();
    const dialog = await openByDoubleClick("only.jpg");
    expect(within(dialog).queryByRole("button", { name: "Next file" })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Previous file" })).not.toBeInTheDocument();
    expect(within(dialog).queryByText("1 of 1")).not.toBeInTheDocument();
  });

  it("arrow keys type into the PDF password field instead of stepping", async () => {
    pdfMock.mode = "password";
    server(FOLDER);
    renderFiles();
    await openByDoubleClick("doc.pdf");
    const field = await screen.findByLabelText("Document password");
    await userEvent.type(field, "ab{ArrowLeft}c");
    expect(field).toHaveValue("acb");
    expect(title()).toBe("doc.pdf");
  });

  it("a horizontal swipe steps on touch screens", async () => {
    server(FOLDER);
    renderFiles();
    await openByDoubleClick("2.jpg");
    const stage = screen.getByTestId("viewer-stage");
    fireEvent.pointerDown(stage, { pointerType: "touch", pointerId: 1, isPrimary: true, clientX: 300, clientY: 200 });
    fireEvent.pointerUp(stage, { pointerType: "touch", pointerId: 1, isPrimary: true, clientX: 180, clientY: 210 });
    expect(title()).toBe("3.jpg");
    fireEvent.pointerDown(stage, { pointerType: "touch", pointerId: 2, isPrimary: true, clientX: 100, clientY: 200 });
    fireEvent.pointerUp(stage, { pointerType: "touch", pointerId: 2, isPrimary: true, clientX: 260, clientY: 190 });
    expect(title()).toBe("2.jpg");
  });
});

describe("Zooming and paging PDFs (Story 3)", () => {
  // contract §3, data-model.md "PDF view state", FR-012, FR-020, FR-021.

  /** The controls handed to the viewer by the most recent mocked `openPdf`. */
  async function lastHandle() {
    const result = vi.mocked(openPdf).mock.results.at(-1)!;
    return (await result.value) as { setScale: ReturnType<typeof vi.fn>; setPage: ReturnType<typeof vi.fn> };
  }
  /** The callbacks given to the most recent `openPdf`, to play the reader's part. */
  const lastCallbacks = () => vi.mocked(openPdf).mock.calls.at(-1)![2] as unknown as { onPage: (p: number, n: number) => void; onScale: (s: number) => void };

  it("jumps to a typed page number, clamped to the document", async () => {
    server([{ name: "a.pdf" }, { name: "b.pdf" }]);
    renderFiles();
    const dialog = await openByDoubleClick("a.pdf");
    const box = await within(dialog).findByRole("textbox", { name: "Page number" });
    const handle = await lastHandle();
    await userEvent.clear(box);
    await userEvent.type(box, "15{Enter}");
    // The mock reader has 5 pages, so 15 is clamped to 5.
    expect(handle.setPage).toHaveBeenLastCalledWith(5);
    await userEvent.clear(box);
    await userEvent.type(box, "0{Enter}");
    expect(handle.setPage).toHaveBeenLastCalledWith(1);
    act(() => lastCallbacks().onPage(3, 5));
    expect(box).toHaveValue("3");
    expect(within(dialog).getByText("of 5")).toBeInTheDocument();
    expect(within(dialog).getByTestId("viewer-live")).toHaveTextContent("Page 3 of 5");
  });

  it("zooms in and out between 50 and 400 %, and Fit returns to the page width", async () => {
    server([{ name: "a.pdf" }]);
    renderFiles();
    const dialog = await openByDoubleClick("a.pdf");
    await within(dialog).findByRole("textbox", { name: "Page number" });
    const handle = await lastHandle();
    act(() => lastCallbacks().onScale(1));
    expect(within(dialog).getByTestId("zoom-level")).toHaveTextContent("100%");
    await userEvent.click(within(dialog).getByRole("button", { name: "Zoom in" }));
    expect(handle.setScale).toHaveBeenLastCalledWith(1.25);
    act(() => lastCallbacks().onScale(4));
    expect(within(dialog).getByRole("button", { name: "Zoom in" })).toBeDisabled();
    act(() => lastCallbacks().onScale(0.5));
    expect(within(dialog).getByRole("button", { name: "Zoom out" })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Fit" }));
    expect(handle.setScale).toHaveBeenLastCalledWith("page-width");
  });

  it("the next PDF opens at the page width again (FR-021)", async () => {
    server([{ name: "a.pdf" }, { name: "b.pdf" }]);
    renderFiles();
    await openByDoubleClick("a.pdf");
    await screen.findByRole("textbox", { name: "Page number" });
    act(() => lastCallbacks().onScale(3));
    await userEvent.keyboard("{ArrowRight}");
    await screen.findByRole("dialog", { name: "b.pdf" });
    expect(vi.mocked(openPdf)).toHaveBeenCalledTimes(2);
    const before = (await lastHandle()).setScale.mock.calls.length;
    expect(before).toBe(0);
  });
});

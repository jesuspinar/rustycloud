import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Entry } from "@/api/types";
import { FileViewer } from "@/components/viewer/FileViewer";
import { ImageView } from "@/components/viewer/ImageView";
import { blobUrls, fireImageError, fireImageLoad, mockFetch, setViewport } from "./helpers";

// research R3, contract §4–5, data-model.md "Image view state", "Image cache", "Viewer load state".

const clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
beforeAll(() => {
  // The image stage measures 800 × 600.
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
});
afterAll(() => {
  if (clientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", clientWidth);
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", clientHeight);
});
afterEach(() => vi.unstubAllGlobals());

function entry(name: string, size = 300_000): Entry {
  return { name, path: `/Photos/${name}`, kind: "file", size, modified: "2026-01-01T00:00:00Z", etag: `e-${name}` };
}

/** Serves every content request as bytes labelled `text/html`, which the viewer must ignore. */
function serve(size = 300_000) {
  return mockFetch((url) => {
    if (url.includes("/content/")) return { status: 200, bytes: new Uint8Array(size), headers: { "Content-Type": "text/html" } };
  });
}

async function shownImage(name: string): Promise<HTMLImageElement> {
  return (await screen.findByAltText(name)) as HTMLImageElement;
}

describe("ImageView (Story 1)", () => {
  it("shows a blob whose type comes from the file name, never from the response", async () => {
    const fetch = serve();
    render(<ImageView entry={entry("a.jpg")} onDownload={() => {}} />);
    const img = await shownImage("a.jpg");
    await waitFor(() => expect(img.getAttribute("src")).toMatch(/^blob:/));
    expect(blobUrls.typeOf(img.getAttribute("src")!)).toBe("image/jpeg");
    expect(String(fetch.mock.calls[0][0])).toBe("/api/v1/content/Photos/a.jpg");
  });

  it("shows a loading status with progress until the image has decoded", async () => {
    serve();
    render(<ImageView entry={entry("a.jpg")} onDownload={() => {}} />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading a.jpg");
    const img = await shownImage("a.jpg");
    await waitFor(() => expect(img.getAttribute("src")).toMatch(/^blob:/));
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    act(() => fireImageLoad(img, 640, 480));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(img).toBeVisible();
  });

  it.each([
    [4000, 3000, 800, 600],
    [1000, 2000, 300, 600],
    [16, 16, 16, 16],
  ])("fits a %i×%i image into the 800×600 stage as %i×%i, never enlarging it (FR-007)", async (w, h, fw, fh) => {
    serve();
    render(<ImageView entry={entry("a.png")} onDownload={() => {}} />);
    const img = await shownImage("a.png");
    await waitFor(() => expect(img.getAttribute("src")).toMatch(/^blob:/));
    act(() => fireImageLoad(img, w, h));
    expect(img.style.width).toBe(`${fw}px`);
    expect(img.style.height).toBe(`${fh}px`);
  });

  it("revokes an SVG's blob URL as soon as it has loaded", async () => {
    serve();
    render(<ImageView entry={entry("logo.svg")} onDownload={() => {}} />);
    const img = await shownImage("logo.svg");
    await waitFor(() => expect(img.getAttribute("src")).toMatch(/^blob:/));
    const src = img.getAttribute("src")!;
    expect(blobUrls.typeOf(src)).toBe("image/svg+xml");
    act(() => fireImageLoad(img, 200, 120));
    expect(blobUrls.revoked.has(src)).toBe(true);
  });

  it("explains a file that cannot be decoded and offers Download (FR-023)", async () => {
    serve();
    const onDownload = vi.fn();
    render(<ImageView entry={entry("broken.jpg")} onDownload={onDownload} />);
    const img = await shownImage("broken.jpg");
    await waitFor(() => expect(img.getAttribute("src")).toMatch(/^blob:/));
    act(() => fireImageError(img));
    expect(screen.getByRole("alert")).toHaveTextContent(/can’t be displayed/);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(onDownload).toHaveBeenCalled();
  });

  it("says a missing file is no longer available", async () => {
    mockFetch(() => ({ status: 404, body: { code: "not_found", message: "Not found." } }));
    render(<ImageView entry={entry("gone.jpg")} onDownload={() => {}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("This file is no longer available.");
    expect(screen.queryByRole("button", { name: "Download" })).not.toBeInTheDocument();
  });

  it("offers Try again after a network failure", async () => {
    let fail = true;
    const fetch = mockFetch((url) => {
      if (!url.includes("/content/")) return undefined;
      if (fail) return Promise.reject(new TypeError("Failed to fetch"));
      return { status: 200, bytes: new Uint8Array(10) };
    });
    render(<ImageView entry={entry("a.jpg")} onDownload={() => {}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t be loaded");
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    const img = await shownImage("a.jpg");
    await waitFor(() => expect(img.getAttribute("src")).toMatch(/^blob:/));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("aborts an unfinished download when it goes away", async () => {
    const fetch = mockFetch(() => new Promise(() => {}));
    const { unmount } = render(<ImageView entry={entry("a.jpg")} onDownload={() => {}} />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    unmount();
    expect((fetch.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
  });

  it("revokes every blob URL it created when it goes away", async () => {
    serve();
    const { unmount } = render(<ImageView entry={entry("a.jpg")} onDownload={() => {}} />);
    const img = await shownImage("a.jpg");
    await waitFor(() => expect(img.getAttribute("src")).toMatch(/^blob:/));
    act(() => fireImageLoad(img, 10, 10));
    unmount();
    expect(blobUrls.live()).toEqual([]);
  });

  it("shows the image on a fixed checkerboard backdrop, the same in both appearances (FR-009)", async () => {
    serve();
    render(<ImageView entry={entry("a.png")} onDownload={() => {}} />);
    expect(screen.getByTestId("image-stage")).toHaveClass("viewer-checkerboard");
    document.documentElement.classList.add("dark");
    expect(screen.getByTestId("image-stage")).toHaveClass("viewer-checkerboard");
    const img = await shownImage("a.png");
    expect(img.style.filter).toBe("");
  });
});

describe("Image cache across a viewer session (Story 2)", () => {
  // data-model.md "Image cache" (Entries, Fill, Evict, SVG), research R3 prefetch.
  const FOLDER = [entry("1.jpg"), entry("2.jpg"), entry("3.jpg"), entry("4.jpg"), entry("5.jpg"), entry("huge.png", 30_000_000), entry("6.jpg"), entry("doc.pdf"), entry("7.svg"), entry("8.jpg")];

  function Harness({ start }: { start: string }) {
    const [current, setCurrent] = useState(FOLDER.find((e) => e.name === start)!);
    const [open, setOpen] = useState(true);
    return open ? (
      <FileViewer name={current.name} entry={current} sequence={FOLDER} onStep={setCurrent} onClose={() => setOpen(false)} onDownload={() => {}} />
    ) : (
      <p>closed</p>
    );
  }

  const contentCalls = (fetch: ReturnType<typeof serve>) => fetch.mock.calls.map(([u]) => String(u).replace("/api/v1/content/Photos/", "")).filter((u) => !u.startsWith("/"));

  async function showCurrent(name: string) {
    const img = await shownImage(name);
    await waitFor(() => expect(img.getAttribute("src")).toMatch(/^blob:/));
    act(() => fireImageLoad(img, 100, 100));
    return img;
  }

  beforeEach(() => setViewport("wide"));

  it("prefetches the next and previous images once the current one is shown", async () => {
    const fetch = serve();
    render(<Harness start="2.jpg" />);
    expect(contentCalls(fetch)).toEqual(["2.jpg"]);
    await showCurrent("2.jpg");
    await waitFor(() => expect(contentCalls(fetch).sort()).toEqual(["1.jpg", "2.jpg", "3.jpg"]));
  });

  it("shows a prefetched image without asking the server again", async () => {
    const fetch = serve();
    render(<Harness start="2.jpg" />);
    await showCurrent("2.jpg");
    await waitFor(() => expect(contentCalls(fetch)).toHaveLength(3));
    await userEvent.keyboard("{ArrowRight}");
    const img = await shownImage("3.jpg");
    expect(img.getAttribute("src")).toMatch(/^blob:/);
    expect(contentCalls(fetch).filter((n) => n === "3.jpg")).toHaveLength(1);
  });

  it("never prefetches PDFs, SVGs or images over 25 MB", async () => {
    const fetch = serve();
    render(<Harness start="6.jpg" />);
    await showCurrent("6.jpg");
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(contentCalls(fetch)).toEqual(["6.jpg"]);
    cleanup();
    fetch.mockClear();
    render(<Harness start="8.jpg" />);
    await showCurrent("8.jpg");
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(contentCalls(fetch)).toEqual(["8.jpg"]);
  });

  it("keeps at most three images and aborts downloads that are no longer neighbours", async () => {
    let hold = false;
    const fetch = mockFetch((url) => {
      if (!url.includes("/content/")) return undefined;
      if (hold && url.endsWith("/5.jpg")) return new Promise(() => {});
      return { status: 200, bytes: new Uint8Array(100) };
    });
    render(<Harness start="1.jpg" />);
    await showCurrent("1.jpg");
    await userEvent.keyboard("{ArrowRight}");
    await showCurrent("2.jpg");
    await userEvent.keyboard("{ArrowRight}");
    hold = true;
    await showCurrent("3.jpg");
    await waitFor(() => expect(fetch.mock.calls.some(([u]) => String(u).endsWith("/5.jpg"))).toBe(false));
    await userEvent.keyboard("{ArrowRight}");
    await showCurrent("4.jpg");
    const call5 = await waitFor(() => {
      const c = fetch.mock.calls.find(([u]) => String(u).endsWith("/5.jpg"));
      expect(c).toBeDefined();
      return c!;
    });
    expect(blobUrls.live().length).toBeLessThanOrEqual(3);
    // Back to 2: 5 is no longer a neighbour of {1, 2, 3}, so its download stops.
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    await shownImage("2.jpg");
    await waitFor(() => expect((call5[1] as RequestInit).signal?.aborted).toBe(true));
    expect(blobUrls.live().length).toBeLessThanOrEqual(3);
  });

  it("revokes everything when the viewer closes", async () => {
    serve();
    render(<Harness start="2.jpg" />);
    await showCurrent("2.jpg");
    await waitFor(() => expect(blobUrls.created.size).toBe(3));
    await userEvent.keyboard("{Escape}");
    await screen.findByText("closed");
    expect(blobUrls.live()).toEqual([]);
  });

  it("never keeps an SVG for later: stepping back to one downloads it again", async () => {
    const fetch = serve();
    render(<Harness start="7.svg" />);
    await showCurrent("7.svg");
    await userEvent.keyboard("{ArrowRight}");
    await showCurrent("8.jpg");
    await userEvent.keyboard("{ArrowLeft}");
    await shownImage("7.svg");
    await waitFor(() => expect(contentCalls(fetch).filter((n) => n === "7.svg")).toHaveLength(2));
  });
});

describe("Zooming images (Story 3)", () => {
  // research R8, contract §3, data-model.md "Image view state" (fit, scale, pan, zoomed).
  // The stage is 800×600 and the photo 4000×3000, so it fits at 20 %.
  const PHOTOS = [entry("1.jpg"), entry("2.jpg")];

  function Harness() {
    const [current, setCurrent] = useState(PHOTOS[0]);
    return <FileViewer name={current.name} entry={current} sequence={PHOTOS} onStep={setCurrent} onClose={() => {}} onDownload={() => {}} />;
  }

  beforeEach(() => setViewport("wide"));

  async function photo(name = "1.jpg") {
    const img = await shownImage(name);
    await waitFor(() => expect(img.getAttribute("src")).toMatch(/^blob:/));
    act(() => fireImageLoad(img, 4000, 3000));
    return img;
  }

  const level = () => screen.getByTestId("zoom-level").textContent;
  const width = (img: HTMLElement) => img.style.width;
  const pan = (img: HTMLElement) => img.style.transform;

  it("zoom buttons go from fit up to 400 % of actual size (FR-019)", async () => {
    serve();
    render(<Harness />);
    await photo();
    expect(level()).toBe("20%");
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeDisabled();
    for (let i = 0; i < 20; i++) {
      const zoomIn = screen.getByRole("button", { name: "Zoom in" });
      if ((zoomIn as HTMLButtonElement).disabled) break;
      await userEvent.click(zoomIn);
    }
    expect(level()).toBe("400%");
    expect(screen.getByRole("button", { name: "Zoom in" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Fit" }));
    expect(level()).toBe("20%");
  });

  it("+ = - and 0 zoom from the keyboard", async () => {
    serve();
    render(<Harness />);
    const img = await photo();
    await userEvent.keyboard("+");
    const once = parseFloat(width(img));
    expect(once).toBeGreaterThan(800);
    await userEvent.keyboard("=");
    expect(parseFloat(width(img))).toBeGreaterThan(once);
    await userEvent.keyboard("-");
    expect(parseFloat(width(img))).toBeCloseTo(once);
    await userEvent.keyboard("0");
    expect(width(img)).toBe("800px");
  });

  it("Ctrl or ⌘ with the wheel zooms; the plain wheel does not", async () => {
    serve();
    render(<ImageView entry={entry("1.jpg")} onDownload={() => {}} />);
    const img = await photo();
    const stage = screen.getByTestId("image-stage");
    fireEvent.wheel(stage, { deltaY: -100 });
    expect(width(img)).toBe("800px");
    fireEvent.wheel(stage, { deltaY: -100, ctrlKey: true });
    expect(parseFloat(width(img))).toBeGreaterThan(800);
    fireEvent.wheel(stage, { deltaY: 500, metaKey: true });
    expect(width(img)).toBe("800px");
  });

  it("double-click toggles between fit and actual size", async () => {
    serve();
    render(<ImageView entry={entry("1.jpg")} onDownload={() => {}} />);
    const img = await photo();
    fireEvent.doubleClick(screen.getByTestId("image-stage"));
    expect(width(img)).toBe("4000px");
    fireEvent.doubleClick(screen.getByTestId("image-stage"));
    expect(width(img)).toBe("800px");
  });

  it("two fingers moving apart zoom in", async () => {
    serve();
    render(<ImageView entry={entry("1.jpg")} onDownload={() => {}} />);
    const img = await photo();
    const stage = screen.getByTestId("image-stage");
    const touch = (id: number, x: number) => ({ pointerType: "touch", pointerId: id, clientX: x, clientY: 300 });
    fireEvent.pointerDown(stage, touch(1, 300));
    fireEvent.pointerDown(stage, touch(2, 500));
    fireEvent.pointerMove(stage, touch(2, 700));
    fireEvent.pointerUp(stage, touch(2, 700));
    fireEvent.pointerUp(stage, touch(1, 300));
    expect(width(img)).toBe("1600px");
  });

  it("dragging pans only while zoomed in, and a zoomed drag never changes file", async () => {
    serve();
    render(<Harness />);
    const img = await photo();
    const stage = screen.getByTestId("image-stage");
    const drag = (type: string, from: number, to: number) => {
      fireEvent.pointerDown(stage, { pointerType: type, pointerId: 9, clientX: from, clientY: 300 });
      fireEvent.pointerMove(stage, { pointerType: type, pointerId: 9, clientX: to, clientY: 300 });
      fireEvent.pointerUp(stage, { pointerType: type, pointerId: 9, clientX: to, clientY: 300 });
    };
    drag("mouse", 400, 300);
    expect(pan(img)).toMatch(/^translate\(0px(, 0px)?\)$/);
    fireEvent.doubleClick(stage, { clientX: 400, clientY: 300 });
    drag("mouse", 400, 300);
    expect(pan(img)).toMatch(/^translate\(-100px[,)]/);
    drag("touch", 400, 200);
    expect(within(screen.getByRole("dialog")).getByRole("heading")).toHaveTextContent("1.jpg");
    expect(pan(img)).toMatch(/^translate\(-300px[,)]/);
  });

  it("the stage handles touch gestures itself", async () => {
    serve();
    render(<ImageView entry={entry("1.jpg")} onDownload={() => {}} />);
    await photo();
    expect(screen.getByTestId("image-stage").style.touchAction).toBe("none");
  });

  it("the next file starts fitted again (FR-021)", async () => {
    serve();
    render(<Harness />);
    await photo();
    await userEvent.keyboard("++");
    expect(level()).not.toBe("20%");
    await userEvent.keyboard("{ArrowRight}");
    await photo("2.jpg");
    expect(level()).toBe("20%");
  });
});

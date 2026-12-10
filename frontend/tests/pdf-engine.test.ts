import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// contract §5, research R4, data-model.md "PDF view state". PDF.js itself is mocked: jsdom
// has no canvas, and what matters here is the exact configuration it is given.

type Listener = (e: Record<string, unknown>) => void;

const pdf = vi.hoisted(() => {
  const state = {
    viewerOptions: null as Record<string, unknown> | null,
    linkOptions: null as Record<string, unknown> | null,
    viewer: null as Record<string, unknown> | null,
    bus: null as { dispatch: (name: string, e: Record<string, unknown>) => void } | null,
    task: null as null | {
      promise: Promise<unknown>;
      resolve: (doc: unknown) => void;
      reject: (err: unknown) => void;
      onPassword?: (update: (pw: string) => void, reason: number) => void;
      destroy: ReturnType<typeof vi.fn>;
    },
  };
  return state;
});

vi.mock("pdfjs-dist", () => ({
  version: "6.5.438",
  GlobalWorkerOptions: { workerSrc: "" },
  AnnotationMode: { DISABLE: 0, ENABLE: 1, ENABLE_FORMS: 2, ENABLE_STORAGE: 3 },
  PasswordResponses: { NEED_PASSWORD: 1, INCORRECT_PASSWORD: 2 },
  getDocument: vi.fn(() => {
    let resolve!: (doc: unknown) => void;
    let reject!: (err: unknown) => void;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    promise.catch(() => {});
    pdf.task = { promise, resolve, reject, destroy: vi.fn(async () => {}) };
    return pdf.task;
  }),
}));

vi.mock("pdfjs-dist/web/pdf_viewer.mjs", () => {
  class EventBus {
    listeners = new Map<string, Listener[]>();
    constructor() {
      pdf.bus = this;
    }
    on(name: string, fn: Listener) {
      this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]);
    }
    off(name: string, fn: Listener) {
      this.listeners.set(name, (this.listeners.get(name) ?? []).filter((f) => f !== fn));
    }
    dispatch(name: string, e: Record<string, unknown>) {
      for (const fn of this.listeners.get(name) ?? []) fn(e);
    }
  }
  class PDFLinkService {
    setViewer = vi.fn();
    setDocument = vi.fn();
    constructor(options: Record<string, unknown>) {
      pdf.linkOptions = options;
    }
  }
  class PDFViewer {
    setDocument = vi.fn();
    cleanup = vi.fn();
    currentScaleValue: string | number = "auto";
    currentPageNumber = 1;
    pagesCount = 20;
    constructor(options: Record<string, unknown>) {
      pdf.viewerOptions = options;
      pdf.viewer = this as unknown as Record<string, unknown>;
    }
  }
  return { EventBus, PDFLinkService, PDFViewer, LinkTarget: { NONE: 0, SELF: 1, BLANK: 2, PARENT: 3, TOP: 4 } };
});

vi.mock("pdfjs-dist/web/pdf_viewer.css", () => ({}));

const { getDocument, GlobalWorkerOptions } = await import("pdfjs-dist");
const { openPdf, PDFJS_ASSETS } = await import("@/components/viewer/pdf-engine");
const { setUnauthorizedHandler } = await import("@/api/client");

function callbacks() {
  return {
    onReady: vi.fn(),
    onPage: vi.fn(),
    onScale: vi.fn(),
    onPasswordRequest: vi.fn(),
    onError: vi.fn(),
  };
}

let container: HTMLDivElement;
beforeEach(() => {
  container = document.createElement("div");
  container.style.position = "absolute";
  document.body.append(container);
  vi.mocked(getDocument).mockClear();
});
afterEach(() => container.remove());

describe("pdf-engine security configuration (contract §5)", () => {
  it("loads by ranges, with WebAssembly and XFA off and same-origin data files", async () => {
    await openPdf("/api/v1/content/b.pdf", container, callbacks());
    expect(PDFJS_ASSETS).toBe("/assets/pdfjs-6.5.438/");
    expect(getDocument).toHaveBeenCalledWith({
      url: "/api/v1/content/b.pdf",
      disableStream: true,
      disableAutoFetch: true,
      rangeChunkSize: 262144,
      useWasm: false,
      enableXfa: false,
      cMapUrl: "/assets/pdfjs-6.5.438/cmaps/",
      standardFontDataUrl: "/assets/pdfjs-6.5.438/standard_fonts/",
      iccUrl: "/assets/pdfjs-6.5.438/iccs/",
      wasmUrl: "/assets/pdfjs-6.5.438/wasm/",
    });
    expect(GlobalWorkerOptions.workerSrc).toMatch(/pdf\.worker\.min.*\.mjs/);
  });

  it("draws links and selectable text but no interactive forms or scripting", async () => {
    await openPdf("/x.pdf", container, callbacks());
    expect(pdf.viewerOptions).toMatchObject({ container, annotationMode: 1, textLayerMode: 1 });
    expect(pdf.viewerOptions).not.toHaveProperty("scriptingManager");
    expect(pdf.viewerOptions?.linkService).toBeDefined();
  });

  it("opens external links in a new tab with no opener and no referrer (FR-026)", async () => {
    await openPdf("/x.pdf", container, callbacks());
    expect(pdf.linkOptions).toMatchObject({ externalLinkTarget: 2, externalLinkRel: "noopener noreferrer nofollow" });
  });
});

describe("pdf-engine behavior", () => {
  it("fits the page width once pages are laid out, then reports pages and scale", async () => {
    const cb = callbacks();
    await openPdf("/x.pdf", container, cb);
    pdf.task!.resolve({ numPages: 20 });
    await vi.waitFor(() => expect((pdf.viewer!.setDocument as ReturnType<typeof vi.fn>)).toHaveBeenCalled());
    pdf.bus!.dispatch("pagesinit", {});
    expect(pdf.viewer!.currentScaleValue).toBe("page-width");
    expect(cb.onReady).toHaveBeenCalledWith(20);
    pdf.bus!.dispatch("pagechanging", { pageNumber: 3 });
    expect(cb.onPage).toHaveBeenCalledWith(3, 20);
    pdf.bus!.dispatch("scalechanging", { scale: 1.25 });
    expect(cb.onScale).toHaveBeenCalledWith(1.25);
  });

  it("asks for a password, says when it was wrong, and passes it on without keeping it (FR-015)", async () => {
    const cb = callbacks();
    await openPdf("/locked.pdf", container, cb);
    const update = vi.fn();
    pdf.task!.onPassword!(update, 1);
    expect(cb.onPasswordRequest).toHaveBeenLastCalledWith("needed", expect.any(Function));
    cb.onPasswordRequest.mock.lastCall![1]("wrong");
    expect(update).toHaveBeenLastCalledWith("wrong");
    pdf.task!.onPassword!(update, 2);
    expect(cb.onPasswordRequest).toHaveBeenLastCalledWith("incorrect", expect.any(Function));
    cb.onPasswordRequest.mock.lastCall![1]("secret");
    expect(update).toHaveBeenLastCalledWith("secret");
    expect(JSON.stringify(pdf.viewerOptions)).not.toContain("secret");
  });

  it.each([
    [{ name: "InvalidPDFException", message: "Invalid PDF structure." }, "decode"],
    [{ name: "ResponseException", status: 404, missing: true, message: "Missing PDF" }, "gone"],
    [{ name: "ResponseException", status: 500, message: "Unexpected server response" }, "network"],
    [new TypeError("Failed to fetch"), "network"],
    [{ name: "UnknownErrorException", message: "Bad XRef entry" }, "decode"],
  ])("reports %o as %s", async (err, reason) => {
    const cb = callbacks();
    await openPdf("/x.pdf", container, cb);
    pdf.task!.reject(err);
    await vi.waitFor(() => expect(cb.onError).toHaveBeenCalledWith(reason));
  });

  it("sends the person to sign in when the session has expired", async () => {
    const unauthorized = vi.fn();
    setUnauthorizedHandler(unauthorized);
    const cb = callbacks();
    await openPdf("/x.pdf", container, cb);
    pdf.task!.reject({ name: "ResponseException", status: 401, message: "Unauthorized" });
    await vi.waitFor(() => expect(unauthorized).toHaveBeenCalled());
  });

  it("tears the document down", async () => {
    const handle = await openPdf("/x.pdf", container, callbacks());
    const task = pdf.task!;
    handle.destroy();
    expect(task.destroy).toHaveBeenCalled();
  });
});

describe("pdf-engine zoom and pages (Story 3)", () => {
  // data-model.md "PDF view state" (scale, page), FR-012, FR-020.
  it("clamps zoom to 50–400 % and can fit the width again", async () => {
    const handle = await openPdf("/x.pdf", container, callbacks());
    handle.setScale(2);
    expect(pdf.viewer!.currentScaleValue).toBe("2");
    handle.setScale(10);
    expect(pdf.viewer!.currentScaleValue).toBe("4");
    handle.setScale(0.1);
    expect(pdf.viewer!.currentScaleValue).toBe("0.5");
    handle.setScale("page-width");
    expect(pdf.viewer!.currentScaleValue).toBe("page-width");
  });

  it("goes to a page, clamped to the document", async () => {
    const handle = await openPdf("/x.pdf", container, callbacks());
    pdf.task!.resolve({ numPages: 20 });
    pdf.bus!.dispatch("pagesinit", {});
    handle.setPage(15);
    expect(pdf.viewer!.currentPageNumber).toBe(15);
    handle.setPage(0);
    expect(pdf.viewer!.currentPageNumber).toBe(1);
    handle.setPage(99);
    expect(pdf.viewer!.currentPageNumber).toBe(20);
  });
});

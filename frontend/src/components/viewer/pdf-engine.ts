/**
 * The built-in PDF reader (spec 004 Clarifications Q2, research R4): PDF.js and its viewer
 * layer behind a small interface, with the security configuration of contract §5 fixed here
 * and nowhere else. PDF.js is only downloaded when a PDF is first opened.
 */

import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { version as PDFJS_VERSION } from "pdfjs-dist/package.json";
import { notifyUnauthorized } from "@/api/client";
import { MAX_PDF_SCALE, MIN_PDF_SCALE } from "@/lib/zoom";
import type { ViewerFailure } from "./ViewerMessage";

/** Same-origin data files copied by `scripts/copy-pdfjs-assets.mjs` (research R5, contract §6). */
export const PDFJS_ASSETS = `/assets/pdfjs-${PDFJS_VERSION}/`;

export { MAX_PDF_SCALE, MIN_PDF_SCALE };

export interface PdfCallbacks {
  /** Pages are laid out and fitted to the width; `pageCount` pages (FR-011). */
  onReady: (pageCount: number) => void;
  /** The page at the top of the view changed (FR-012). */
  onPage: (page: number, pageCount: number) => void;
  /** The zoom changed (scroll, fit width or `setScale`). */
  onScale: (scale: number) => void;
  /** The document needs its password, or the last one was wrong (FR-015). */
  onPasswordRequest: (reason: "needed" | "incorrect", submit: (password: string) => void) => void;
  onError: (reason: ViewerFailure) => void;
  /** A 401 while loading (spec 008: on share pages it must not redirect to sign-in). */
  onUnauthorized?: () => void;
}

export interface PdfHandle {
  setScale: (scale: number | "page-width") => void;
  setPage: (page: number) => void;
  destroy: () => void;
}

function failureOf(err: unknown): ViewerFailure | "unauthorized" {
  const e = err as { name?: string; status?: number } | null;
  if (e?.name === "ResponseException") {
    if (e.status === 401) return "unauthorized";
    if (e.status === 404) return "gone";
    return "network";
  }
  if (e?.name === "MissingPDFException") return "gone";
  if (err instanceof TypeError) return "network";
  return "decode";
}

/**
 * Opens the PDF at `url` (the authenticated content endpoint) inside `container`, which must be
 * an absolutely positioned, scrollable element. Resolves once loading has started; progress,
 * passwords and failures arrive through `callbacks`.
 */
export async function openPdf(url: string, container: HTMLElement, callbacks: PdfCallbacks): Promise<PdfHandle> {
  const pdfjs = await import("pdfjs-dist");
  // The viewer layer reads the core library from this global (pdfjs-dist/web/pdf_viewer.mjs).
  (globalThis as { pdfjsLib?: unknown }).pdfjsLib = pdfjs;
  const { EventBus, LinkTarget, PDFLinkService, PDFViewer } = await import("pdfjs-dist/web/pdf_viewer.mjs");
  await import("pdfjs-dist/web/pdf_viewer.css");

  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

  const viewerElement = container.querySelector<HTMLElement>(".pdfViewer") ?? container.appendChild(document.createElement("div"));
  viewerElement.className = "pdfViewer";

  const eventBus = new EventBus();
  const linkService = new PDFLinkService({
    eventBus,
    // External links open in a new tab, which gets no handle on this page (FR-026).
    externalLinkTarget: LinkTarget.BLANK,
    externalLinkRel: "noopener noreferrer nofollow",
  });
  const viewer = new PDFViewer({
    container: container as HTMLDivElement,
    viewer: viewerElement as HTMLDivElement,
    eventBus,
    linkService,
    // Links and text selection; forms are drawn but never interactive. No scripting manager is
    // attached, so a PDF's JavaScript never runs (FR-025).
    annotationMode: pdfjs.AnnotationMode.ENABLE,
    textLayerMode: 1,
  });
  linkService.setViewer(viewer);

  let pageCount = 0;
  eventBus.on("pagesinit", () => {
    viewer.currentScaleValue = "page-width";
    pageCount = viewer.pagesCount;
    callbacks.onReady(pageCount);
  });
  eventBus.on("pagechanging", (e: { pageNumber: number }) => callbacks.onPage(e.pageNumber, pageCount || viewer.pagesCount));
  eventBus.on("scalechanging", (e: { scale: number }) => callbacks.onScale(e.scale));

  const task = pdfjs.getDocument({
    url,
    // Byte ranges only, so the first page arrives before the whole file (FR-013).
    disableStream: true,
    disableAutoFetch: true,
    rangeChunkSize: 262144,
    // Pure-JS decoders: the CSP needs no 'wasm-unsafe-eval' (research R4).
    useWasm: false,
    enableXfa: false,
    cMapUrl: `${PDFJS_ASSETS}cmaps/`,
    standardFontDataUrl: `${PDFJS_ASSETS}standard_fonts/`,
    iccUrl: `${PDFJS_ASSETS}iccs/`,
    wasmUrl: `${PDFJS_ASSETS}wasm/`,
  });
  task.onPassword = (update: (password: string) => void, reason: number) => {
    callbacks.onPasswordRequest(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD ? "incorrect" : "needed", (password) => update(password));
  };

  let destroyed = false;
  task.promise.then(
    (doc) => {
      if (destroyed) return;
      viewer.setDocument(doc);
      linkService.setDocument(doc, null);
    },
    (err: unknown) => {
      if (destroyed) return;
      const failure = failureOf(err);
      if (failure === "unauthorized") {
        (callbacks.onUnauthorized ?? notifyUnauthorized)();
        callbacks.onError("network");
      } else {
        callbacks.onError(failure);
      }
    },
  );

  return {
    setScale(scale) {
      viewer.currentScaleValue = scale === "page-width" ? "page-width" : String(Math.min(MAX_PDF_SCALE, Math.max(MIN_PDF_SCALE, scale)));
    },
    setPage(page) {
      const count = pageCount || viewer.pagesCount;
      if (count > 0) viewer.currentPageNumber = Math.min(count, Math.max(1, Math.round(page)));
    },
    destroy() {
      destroyed = true;
      void task.destroy();
    },
  };
}

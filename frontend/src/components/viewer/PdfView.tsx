import { useEffect, useRef, useState, type RefObject } from "react";
import { useContentSource } from "@/lib/content-source";
import type { Entry } from "@/api/types";
import { ViewerLoading } from "./ImageView";
import type { PdfHandle } from "./pdf-engine";
import { PasswordPrompt, ViewerError, type ViewerFailure } from "./ViewerMessage";

/** What the toolbar shows for an open PDF (data-model.md "PDF view state"). */
export interface PdfState {
  page: number;
  pageCount: number;
  /** The current zoom as a factor (1 = 100 %). */
  scale: number;
}

type Status =
  | { kind: "loading" }
  | { kind: "password"; incorrect: boolean; submit: (password: string) => void }
  | { kind: "ready" }
  | { kind: "error"; reason: ViewerFailure };

interface PdfViewProps {
  entry: Entry;
  onDownload: () => void;
  /** Page, page count and zoom, whenever they change. */
  onState?: (state: PdfState) => void;
  /** Receives the reader's controls (zoom, go to page) once it is open. */
  controlsRef?: RefObject<PdfHandle | null>;
}

/**
 * A PDF in the viewer (Story 1, research R4): rendered by the built-in reader on every device,
 * fitted to the width (FR-011), first page before the whole file (FR-013), selectable text
 * (FR-014), and a password prompt for protected files (FR-015).
 */
export function PdfView({ entry, onDownload, onState, controlsRef }: PdfViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const source = useContentSource();
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const onStateRef = useRef(onState);
  useEffect(() => {
    onStateRef.current = onState;
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let handle: PdfHandle | null = null;
    let cancelled = false;
    const state: PdfState = { page: 1, pageCount: 0, scale: 1 };
    const report = (next: Partial<PdfState>) => {
      Object.assign(state, next);
      onStateRef.current?.({ ...state });
    };

    // The engine (and PDF.js with it) is downloaded only when a PDF is first opened.
    import("./pdf-engine")
      .then(({ openPdf }) =>
        openPdf(source.contentUrl(entry.path), container, {
          onUnauthorized: source.onUnauthorized,
          onReady: (pageCount) => {
            if (cancelled) return;
            setStatus({ kind: "ready" });
            report({ page: 1, pageCount });
            // PageUp/PageDown/Home/End and the arrow keys scroll the pages from here on.
            requestAnimationFrame(() => {
              if (!cancelled && !container.contains(document.activeElement)) container.focus({ preventScroll: true });
            });
          },
          onPage: (page, pageCount) => !cancelled && report({ page, pageCount }),
          onScale: (scale) => !cancelled && report({ scale }),
          onPasswordRequest: (reason, submit) => !cancelled && setStatus({ kind: "password", incorrect: reason === "incorrect", submit }),
          onError: (reason) => !cancelled && setStatus({ kind: "error", reason }),
        }),
      )
      .then(
        (h) => {
          if (cancelled) {
            h.destroy();
            return;
          }
          handle = h;
          if (controlsRef) controlsRef.current = h;
        },
        () => !cancelled && setStatus({ kind: "error", reason: "network" }),
      );

    return () => {
      cancelled = true;
      handle?.destroy();
      if (controlsRef) controlsRef.current = null;
      container.replaceChildren();
    };
  }, [entry.path, entry.etag, attempt, controlsRef, source]);

  function retry() {
    setStatus({ kind: "loading" });
    setAttempt((a) => a + 1);
  }

  return (
    <div className="viewer-checkerboard relative h-full w-full">
      {/* PDF.js needs an absolutely positioned scroll container (pdf_viewer.mjs). */}
      <div
        ref={containerRef}
        data-testid="pdf-container"
        tabIndex={0}
        aria-label={`Pages of ${entry.name}`}
        className="absolute inset-0 overflow-auto outline-none"
        style={{ visibility: status.kind === "ready" ? "visible" : "hidden" }}
      />
      {status.kind === "loading" && <ViewerLoading name={entry.name} />}
      {status.kind === "password" && (
        <div className="absolute inset-0">
          <PasswordPrompt
            incorrect={status.incorrect}
            onDownload={onDownload}
            onSubmit={(password) => {
              const submit = status.submit;
              setStatus({ kind: "loading" });
              submit(password);
            }}
          />
        </div>
      )}
      {status.kind === "error" && (
        <div className="absolute inset-0">
          <ViewerError reason={status.reason} name={entry.name} onDownload={onDownload} onRetry={retry} />
        </div>
      )}
    </div>
  );
}

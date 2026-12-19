import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Download, Scan, X, ZoomIn, ZoomOut } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import type { Entry } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ImageCache, LARGE_IMAGE_BYTES } from "@/hooks/use-image-blob";
import { useIsMobile } from "@/hooks/use-mobile";
import { ZOOM_STEP, type ZoomControls, type ZoomState } from "@/hooks/use-pan-zoom";
import { useSwipe } from "@/hooks/use-swipe";
import { useContentSource } from "@/lib/content-source";
import { cn } from "@/lib/utils";
import { viewableKind } from "@/lib/viewable";
import { MAX_PDF_SCALE, MIN_PDF_SCALE } from "@/lib/zoom";
import { ImageView } from "./ImageView";
import type { PdfHandle } from "./pdf-engine";
import { PdfView, type PdfState } from "./PdfView";
import { ConfirmLarge, ViewerError } from "./ViewerMessage";

export { LARGE_IMAGE_BYTES };

interface FileViewerProps {
  /** The requested file name (`?view=`), shown even when the file is not available. */
  name: string;
  /** The file to show, or `null` when the name matches no viewable file in the folder. */
  entry: Entry | null;
  /**
   * The folder's viewable files in the list's order (data-model.md "Folder sequence"), for
   * Previous/Next. Empty or absent: no stepping.
   */
  sequence?: Entry[];
  /** Show another file of the sequence. */
  onStep?: (entry: Entry) => void;
  onClose: () => void;
  onDownload: (entry: Entry) => void;
}

/** What the zoom controls show, for an image or a PDF (contract §3). */
interface ZoomUi {
  percent: number;
  canZoomIn: boolean;
  canZoomOut: boolean;
}

/** Shortens a long name in the middle, so the extension stays visible on narrow screens. */
function middleTruncate(name: string, max: number): string {
  if (name.length <= max) return name;
  const keep = max - 1;
  const tail = Math.ceil(keep / 2);
  return `${name.slice(0, keep - tail)}…${name.slice(name.length - tail)}`;
}

/** Whether a key press belongs to a text field rather than the viewer. */
function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/**
 * The full-screen viewer (research R7, contract §3): a modal dialog with a toolbar that
 * follows the light/dark appearance (FR-031) and a stage that shows one image or PDF.
 * `Esc`, the Close button and the browser's Back button close it (FR-005); the page decides
 * what closing means for history (research R6). Previous/Next, the arrow keys and swipes move
 * through the folder (Story 2, FR-016–FR-018); the zoom controls, `+` `-` `0` and the page box
 * zoom and page (Story 3, FR-012, FR-019, FR-020).
 */
export function FileViewer({ name, entry, sequence = [], onStep, onClose, onDownload }: FileViewerProps) {
  const narrow = useIsMobile();
  const kind = entry ? viewableKind(entry.name) : null;
  // FR-010a: a large image waits for "View anyway". Keyed by path, so stepping resets it.
  const [confirmedLarge, setConfirmedLarge] = useState<string | null>(null);
  // Per-file state reported by the stage; keyed by path so a new file starts fresh (FR-021).
  const [pdf, setPdf] = useState<{ path: string; state: PdfState; atWidth: boolean } | null>(null);
  const [imageZoom, setImageZoom] = useState<{ path: string; state: ZoomState } | null>(null);
  const pdfControls = useRef<PdfHandle | null>(null);
  const imageControls = useRef<ZoomControls | null>(null);

  // One image cache for the whole session; everything is dropped when the viewer closes.
  const source = useContentSource();
  const [cache] = useState(() => new ImageCache(source));
  useEffect(() => () => cache.clear(), [cache]);

  // Position in the folder (data-model.md "Folder sequence.index").
  const index = entry ? sequence.findIndex((e) => e.path === entry.path) : -1;
  const count = index >= 0 ? sequence.length : 0;
  const previous = index > 0 ? sequence[index - 1] : null;
  const next = index >= 0 && index < sequence.length - 1 ? sequence[index + 1] : null;

  // Keep only the current image and its neighbours; abort anything else (data-model.md
  // "Image cache.Evict").
  useEffect(() => {
    if (entry) cache.retain([previous, entry, next].filter((e): e is Entry => e !== null));
  }, [cache, entry, previous, next]);

  function prefetchNeighbours() {
    if (previous) cache.prefetch(previous);
    if (next) cache.prefetch(next);
  }

  function step(direction: "next" | "previous") {
    const target = direction === "next" ? next : previous;
    if (target && onStep) onStep(target);
  }

  const needsConfirm = entry !== null && kind === "image" && (entry.size ?? 0) > LARGE_IMAGE_BYTES && confirmedLarge !== entry.path;
  const pdfInfo = entry && pdf?.path === entry.path ? pdf : null;
  const pdfState = pdfInfo?.state ?? null;
  const imageZoomState = entry && imageZoom?.path === entry.path ? imageZoom.state : null;

  // A drag pans a zoomed image or PDF, so only an unzoomed stage swipes (research R8).
  const swipeable = Boolean(onStep) && count > 1 && (kind === "pdf" ? (pdfInfo?.atWidth ?? true) : !imageZoomState?.zoomed);
  const swipe = useSwipe(swipeable, step);

  // What the zoom controls show, for an image or a PDF; null while there is nothing to zoom.
  let zoom: ZoomUi | null = null;
  if (kind === "image" && imageZoomState) {
    zoom = { percent: imageZoomState.percent, canZoomIn: imageZoomState.canZoomIn, canZoomOut: imageZoomState.canZoomOut };
  } else if (kind === "pdf" && pdfState && pdfState.pageCount > 0) {
    zoom = {
      percent: Math.round(pdfState.scale * 100),
      canZoomIn: pdfState.scale < MAX_PDF_SCALE - 1e-6,
      canZoomOut: pdfState.scale > MIN_PDF_SCALE + 1e-6,
    };
  }

  function setPdfScale(scale: number | "page-width") {
    if (!entry) return;
    const path = entry.path;
    pdfControls.current?.setScale(scale);
    setPdf((p) => (p && p.path === path ? { ...p, atWidth: scale === "page-width" } : p));
  }

  function zoomIn() {
    if (kind === "image") imageControls.current?.zoomIn();
    else if (pdfState) setPdfScale(Math.min(MAX_PDF_SCALE, pdfState.scale * ZOOM_STEP));
  }

  function zoomOut() {
    if (kind === "image") imageControls.current?.zoomOut();
    else if (pdfState) setPdfScale(Math.max(MIN_PDF_SCALE, pdfState.scale / ZOOM_STEP));
  }

  function zoomFit() {
    if (kind === "image") imageControls.current?.fit();
    else if (pdfState) setPdfScale("page-width");
  }

  function goToPage(page: number) {
    pdfControls.current?.setPage(page);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (isTyping(e.target) || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "ArrowRight" && next) step("next");
    else if (e.key === "ArrowLeft" && previous) step("previous");
    else if ((e.key === "+" || e.key === "=") && zoom?.canZoomIn) zoomIn();
    else if (e.key === "-" && zoom?.canZoomOut) zoomOut();
    else if (e.key === "0" && zoom) zoomFit();
    else return;
    e.preventDefault();
  }

  const download = () => entry && onDownload(entry);

  let stage;
  if (!entry) {
    stage = <ViewerError reason="gone" name={name} onDownload={() => {}} />;
  } else if (needsConfirm) {
    stage = <ConfirmLarge size={entry.size ?? 0} onView={() => setConfirmedLarge(entry.path)} onDownload={download} />;
  } else if (kind === "pdf") {
    stage = (
      <PdfView
        key={entry.path}
        entry={entry}
        onDownload={download}
        controlsRef={pdfControls}
        onState={(state) => setPdf((p) => ({ path: entry.path, state, atWidth: p?.path === entry.path ? p.atWidth : true }))}
      />
    );
  } else {
    stage = (
      <ImageView
        key={entry.path}
        entry={entry}
        cache={cache}
        onShown={prefetchNeighbours}
        onDownload={download}
        zoomRef={imageControls}
        onZoom={(state) => setImageZoom({ path: entry.path, state })}
      />
    );
  }

  const position = count > 1 ? `${index + 1} of ${count}` : null;
  const pageText = pdfState && pdfState.pageCount > 0 ? `Page ${pdfState.page} of ${pdfState.pageCount}` : null;
  const announcement = [entry?.name ?? name, position, pageText].filter(Boolean).join(", ");

  const controlSize = narrow ? "size-11" : "size-9";

  const stepButton = (direction: "previous" | "next") => {
    const Icon = direction === "next" ? ChevronRight : ChevronLeft;
    return (
      <Button
        variant={narrow ? "ghost" : "secondary"}
        size="icon"
        className={cn(narrow ? "size-11" : "size-10 rounded-full opacity-80 shadow hover:opacity-100 disabled:opacity-0")}
        aria-label={direction === "next" ? "Next file" : "Previous file"}
        disabled={direction === "next" ? !next : !previous}
        onClick={() => step(direction)}
      >
        <Icon aria-hidden />
      </Button>
    );
  };

  const zoomControls = zoom && (
    <div className="flex items-center">
      <IconButton label="Zoom out" className={controlSize} disabled={!zoom.canZoomOut} onClick={zoomOut}>
        <ZoomOut aria-hidden />
      </IconButton>
      <span data-testid="zoom-level" className="w-12 text-center text-xs tabular-nums text-muted-foreground">
        {zoom.percent}%
      </span>
      <IconButton label="Zoom in" className={controlSize} disabled={!zoom.canZoomIn} onClick={zoomIn}>
        <ZoomIn aria-hidden />
      </IconButton>
      <IconButton label="Fit" className={controlSize} onClick={zoomFit}>
        <Scan aria-hidden />
      </IconButton>
    </div>
  );

  const pageControls = pdfState && pdfState.pageCount > 0 && (
    <PageBox page={pdfState.page} pageCount={pdfState.pageCount} narrow={narrow} onGo={goToPage} />
  );

  return (
    <DialogPrimitive.Root open onOpenChange={(open) => !open && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          aria-modal="true"
          aria-describedby={undefined}
          // Focus starts on the viewer itself, so the arrow and zoom keys work at once, rather
          // than on its first button; the page puts focus back on the list (FR-005).
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement | null)?.focus();
          }}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onKeyDown={onKeyDown}
          className="fixed inset-0 z-50 flex h-dvh w-screen flex-col bg-background text-foreground outline-none"
        >
          <header className="flex shrink-0 items-center gap-2 border-b px-2 py-1.5 sm:px-3">
            <DialogPrimitive.Title className="min-w-0 flex-1 truncate text-sm font-medium" title={entry?.name ?? name}>
              {narrow ? middleTruncate(entry?.name ?? name, 28) : (entry?.name ?? name)}
            </DialogPrimitive.Title>
            {position && !narrow && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{position}</span>}
            {!narrow && pageControls}
            {!narrow && zoomControls}
            {entry && !needsConfirm && (
              <Button
                variant="ghost"
                size={narrow ? "icon" : "sm"}
                className={narrow ? "size-11" : undefined}
                aria-label={narrow ? "Download" : undefined}
                onClick={download}
              >
                <Download aria-hidden />
                {!narrow && "Download"}
              </Button>
            )}
            <Button variant="ghost" size="icon" className={controlSize} aria-label="Close viewer" onClick={onClose}>
              <X aria-hidden />
            </Button>
          </header>
          <div data-testid="viewer-stage" className="relative min-h-0 flex-1 bg-[#1c1c1c]" {...swipe}>
            {stage}
            {!narrow && count > 1 && (
              <>
                <div className="absolute top-1/2 left-3 -translate-y-1/2">{stepButton("previous")}</div>
                <div className="absolute top-1/2 right-3 -translate-y-1/2">{stepButton("next")}</div>
              </>
            )}
          </div>
          {narrow && (count > 1 || zoomControls || pageControls) && (
            <footer className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-t px-1 py-1">
              {count > 1 ? stepButton("previous") : <span className="size-11" aria-hidden />}
              <div className="flex flex-wrap items-center justify-center gap-1">
                {position && <span className="px-1 text-sm tabular-nums text-muted-foreground">{position}</span>}
                {pageControls}
                {zoomControls}
              </div>
              {count > 1 ? stepButton("next") : <span className="size-11" aria-hidden />}
            </footer>
          )}
          <div data-testid="viewer-live" aria-live="polite" className="sr-only">
            {announcement}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/**
 * The current page of a PDF, editable: type a number and press Enter to go there, clamped to
 * the document (FR-012, data-model.md "PDF view state.page").
 */
function PageBox({ page, pageCount, narrow, onGo }: { page: number; pageCount: number; narrow: boolean; onGo: (page: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  function go() {
    const n = Number.parseInt(draft ?? "", 10);
    if (Number.isFinite(n)) onGo(Math.min(pageCount, Math.max(1, n)));
    setDraft(null);
  }
  return (
    <div className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
      <Input
        aria-label="Page number"
        inputMode="numeric"
        className={cn("w-12 px-1 text-center tabular-nums", narrow ? "h-11" : "h-8")}
        value={draft ?? String(page)}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, ""))}
        onFocus={(e) => e.target.select()}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            go();
          } else if (e.key === "Escape" && draft !== null) {
            e.preventDefault();
            e.stopPropagation();
            setDraft(null);
          }
        }}
      />
      <span className="tabular-nums">of {pageCount}</span>
    </div>
  );
}

function IconButton({ label, className, disabled, onClick, children }: { label: string; className: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button variant="ghost" size="icon" className={className} aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      {children}
    </Button>
  );
}

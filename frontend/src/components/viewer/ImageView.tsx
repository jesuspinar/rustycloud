import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { LoaderCircle } from "lucide-react";
import type { Entry } from "@/api/types";
import { Progress } from "@/components/ui/progress";
import { useElementSize } from "@/hooks/use-element-size";
import { useImageBlob, type ImageCache } from "@/hooks/use-image-blob";
import { usePanZoom, type ZoomControls, type ZoomState } from "@/hooks/use-pan-zoom";
import { cn } from "@/lib/utils";
import { viewableMime } from "@/lib/viewable";
import type { Size } from "@/lib/zoom";
import { ViewerError } from "./ViewerMessage";

interface ImageViewProps {
  entry: Entry;
  onDownload: () => void;
  /** The viewer session's image cache (Story 2); without one, the image is fetched on its own. */
  cache?: ImageCache;
  /** The image has decoded and is on screen: a good moment to prefetch its neighbours. */
  onShown?: () => void;
  /** The zoom level and what the zoom buttons can do, whenever they change (Story 3). */
  onZoom?: (state: ZoomState) => void;
  /** Receives the zoom controls, for the toolbar and the keyboard. */
  zoomRef?: RefObject<ZoomControls | null>;
}

/** A spinner, plus a progress bar when the size is known (FR-022). */
export function ViewerLoading({ name, received, total }: { name: string; received?: number; total?: number | null }) {
  const percent = total && received !== undefined ? Math.min(100, Math.round((received / total) * 100)) : null;
  return (
    <div role="status" className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 text-neutral-300">
      <LoaderCircle className="size-8 animate-spin" aria-hidden />
      <span className="sr-only">Loading {name}…</span>
      {percent !== null && <Progress value={percent} aria-label={`Loading ${name}`} className="w-48 bg-neutral-700" />}
    </div>
  );
}

/**
 * One image in the viewer (Story 1, research R3): fetched into a typed blob, shown whole and
 * fitted to the stage, never enlarged (data-model.md "Image view state.natural", ".fit"), on a
 * fixed checkerboard backdrop (FR-009). Browsers apply the camera's orientation to `<img>`
 * by default (FR-008) and play GIF/WebP animation (FR-010).
 */
export function ImageView({ entry, onDownload, cache, onShown, onZoom, zoomRef }: ImageViewProps) {
  const { load, retry: reload, release } = useImageBlob(entry, cache);
  const [stageRef, stage] = useElementSize<HTMLDivElement>();
  const [natural, setNatural] = useState<Size | null>(null);
  const [decodeFailed, setDecodeFailed] = useState(false);
  const isSvg = viewableMime(entry.name) === "image/svg+xml";

  function retry() {
    setNatural(null);
    setDecodeFailed(false);
    reload();
  }

  // Zoom and pan (Story 3, research R8); the view resets when the next file mounts (FR-021).
  const { view, state: zoom, handlers, wheelRef, controls } = usePanZoom(natural, stage);
  const onZoomRef = useRef(onZoom);
  useEffect(() => {
    onZoomRef.current = onZoom;
    if (zoomRef) zoomRef.current = controls;
  });
  useEffect(() => {
    onZoomRef.current?.(zoom);
  }, [zoom.percent, zoom.zoomed, zoom.canZoomIn, zoom.canZoomOut]); // eslint-disable-line react-hooks/exhaustive-deps
  const stageRefs = useCallback(
    (el: HTMLDivElement | null) => {
      const a = stageRef(el);
      const b = wheelRef(el);
      return () => {
        a?.();
        b?.();
      };
    },
    [stageRef, wheelRef],
  );

  let body;
  if (load.status === "error") {
    body = <ViewerError reason={load.reason} name={entry.name} onDownload={onDownload} onRetry={retry} />;
  } else if (decodeFailed) {
    body = <ViewerError reason="decode" name={entry.name} onDownload={onDownload} />;
  } else {
    body = (
      <>
        {load.status === "ready" && (
          <img
            src={load.url}
            alt={entry.name}
            decoding="async"
            draggable={false}
            onLoad={(e) => {
              const img = e.currentTarget;
              // An SVG without a size reports 0; show it at a sensible default instead.
              setNatural({ w: img.naturalWidth || 300, h: img.naturalHeight || 150 });
              // The decoded SVG stays on screen; its URL must never open as a document (R3).
              if (isSvg) release();
              onShown?.();
            }}
            onError={() => setDecodeFailed(true)}
            className="max-w-none select-none"
            style={
              natural
                ? { width: natural.w * view.scale, height: natural.h * view.scale, transform: `translate(${view.x}px, ${view.y}px)` }
                : { position: "absolute", visibility: "hidden" }
            }
          />
        )}
        {!natural && <ViewerLoading name={entry.name} received={load.status === "loading" ? load.received : (entry.size ?? undefined)} total={entry.size ?? null} />}
      </>
    );
  }

  return (
    <div
      ref={stageRefs}
      data-testid="image-stage"
      className={cn("viewer-checkerboard relative flex h-full w-full items-center justify-center overflow-hidden", zoom.zoomed && "cursor-grab active:cursor-grabbing")}
      style={{ touchAction: "none" }}
      {...handlers}
    >
      {body}
    </div>
  );
}

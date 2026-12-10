import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { clampPan, fitted, isZoomed, MAX_ZOOM, toggleZoom, zoomAt, type Size, type View, type ZoomContext } from "@/lib/zoom";

/** What the toolbar shows about the zoom (contract §3). */
export interface ZoomState {
  /** The zoom as a percentage of actual size. */
  percent: number;
  zoomed: boolean;
  canZoomIn: boolean;
  canZoomOut: boolean;
}

/** What the toolbar and keyboard can do (contract §3). */
export interface ZoomControls {
  zoomIn: () => void;
  zoomOut: () => void;
  fit: () => void;
}

/** One step of the zoom buttons and keys. */
export const ZOOM_STEP = 1.25;

/** Two taps this close in time and space are a double-tap. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 30;
/** A touch that moves less than this is a tap. */
const TAP_PX = 10;

interface Pointer {
  x: number;
  y: number;
  startX: number;
  startY: number;
  t: number;
  type: string;
}

/**
 * Zoom and pan for one image (Story 3, research R8): buttons and keys through `controls`,
 * Ctrl/⌘ + wheel, double-click or double-tap, two-finger pinch, and dragging while zoomed in.
 * All geometry is in `@/lib/zoom`. `view` is `null` while fitted, so a fitted image follows
 * the stage when it is resized. Callers remount for a new file, which resets the zoom (FR-021).
 */
export function usePanZoom(natural: Size | null, stage: Size | null) {
  const [view, setView] = useState<View | null>(null);
  const ctx: ZoomContext | null = natural && stage ? { natural, stage } : null;
  const ctxRef = useRef(ctx);
  useEffect(() => {
    ctxRef.current = ctx;
  });

  const shown: View = ctx ? (view ? clampPan({ ...view, scale: Math.max(view.scale, fitted(ctx).scale) }, ctx) : fitted(ctx)) : { scale: 1, x: 0, y: 0 };
  const zoomed = ctx ? isZoomed(shown, ctx) : false;

  /** Applies `change` to the current view, if the image and stage are known. */
  const update = useCallback((change: (v: View, c: ZoomContext) => View) => {
    const c = ctxRef.current;
    if (!c) return;
    setView((v) => {
      const next = change(v ? clampPan({ ...v, scale: Math.max(v.scale, fitted(c).scale) }, c) : fitted(c), c);
      return isZoomed(next, c) ? next : null;
    });
  }, []);

  const stageEl = useRef<HTMLElement | null>(null);
  /** A pointer position relative to the stage's centre. */
  const toStage = useCallback((clientX: number, clientY: number) => {
    const el = stageEl.current;
    const c = ctxRef.current;
    if (!el || !c) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return { x: clientX - (rect.left + c.stage.w / 2), y: clientY - (rect.top + c.stage.h / 2) };
  }, []);

  // The wheel listener must not be passive, or Ctrl + wheel would zoom the whole page.
  const wheelRef = useCallback(
    (el: HTMLElement | null) => {
      stageEl.current = el;
      if (!el) return;
      const onWheel = (e: WheelEvent) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.002);
        const point = toStage(e.clientX, e.clientY);
        update((v, c) => zoomAt(v, factor, point, c));
      };
      el.addEventListener("wheel", onWheel, { passive: false });
      return () => el.removeEventListener("wheel", onWheel);
    },
    [toStage, update],
  );

  const pointers = useRef(new Map<number, Pointer>());
  const lastTap = useRef<{ x: number; y: number; t: number } | null>(null);
  // A gesture that ever had two fingers is a pinch, never a tap.
  const multiTouch = useRef(false);
  // Touch browsers may add a dblclick after a double-tap; that one is already handled.
  const lastPointerType = useRef("mouse");

  const handlers = {
    onPointerDown(e: PointerEvent) {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      lastPointerType.current = e.pointerType;
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, t: e.timeStamp, type: e.pointerType });
      const el = e.currentTarget as HTMLElement;
      if (typeof el.setPointerCapture === "function") el.setPointerCapture(e.pointerId);
      if (pointers.current.size > 1) multiTouch.current = true;
    },
    onPointerMove(e: PointerEvent) {
      const p = pointers.current.get(e.pointerId);
      if (!p) return;
      if (pointers.current.size === 2) {
        // Pinch: scale by the change in finger distance around their midpoint, and follow it.
        const [a, b] = [...pointers.current.values()];
        const before = { dist: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        p.x = e.clientX;
        p.y = e.clientY;
        const [c, d] = [...pointers.current.values()];
        const after = { dist: Math.hypot(c.x - d.x, c.y - d.y), x: (c.x + d.x) / 2, y: (c.y + d.y) / 2 };
        if (before.dist > 0 && after.dist > 0) {
          const point = toStage(before.x, before.y);
          update((v, ctx) => {
            const z = zoomAt(v, after.dist / before.dist, point, ctx);
            return clampPan({ ...z, x: z.x + after.x - before.x, y: z.y + after.y - before.y }, ctx);
          });
        }
        return;
      }
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      p.x = e.clientX;
      p.y = e.clientY;
      // One pointer pans, but only while zoomed in; otherwise the move may be a swipe.
      if (zoomed) update((v, ctx) => clampPan({ ...v, x: v.x + dx, y: v.y + dy }, ctx));
    },
    onPointerUp(e: PointerEvent) {
      const p = pointers.current.get(e.pointerId);
      pointers.current.delete(e.pointerId);
      if (pointers.current.size > 0) return;
      const wasPinch = multiTouch.current;
      multiTouch.current = false;
      if (!p || p.type === "mouse" || wasPinch) return;
      const moved = Math.hypot(e.clientX - p.startX, e.clientY - p.startY);
      if (moved > TAP_PX) return;
      const tap = { x: e.clientX, y: e.clientY, t: e.timeStamp };
      const prev = lastTap.current;
      if (prev && tap.t - prev.t < DOUBLE_TAP_MS && Math.hypot(tap.x - prev.x, tap.y - prev.y) < DOUBLE_TAP_PX) {
        lastTap.current = null;
        const point = toStage(tap.x, tap.y);
        update((v, c) => toggleZoom(v, point, c));
      } else {
        lastTap.current = tap;
      }
    },
    onPointerCancel(e: PointerEvent) {
      pointers.current.delete(e.pointerId);
      if (pointers.current.size === 0) multiTouch.current = false;
    },
    onDoubleClick(e: MouseEvent) {
      if (lastPointerType.current !== "mouse") return;
      const point = toStage(e.clientX, e.clientY);
      update((v, c) => toggleZoom(v, point, c));
    },
  };

  const controls: ZoomControls = {
    zoomIn: () => update((v, c) => zoomAt(v, ZOOM_STEP, { x: 0, y: 0 }, c)),
    zoomOut: () => update((v, c) => zoomAt(v, 1 / ZOOM_STEP, { x: 0, y: 0 }, c)),
    fit: () => setView(null),
  };

  const state: ZoomState = {
    percent: Math.round(shown.scale * 100),
    zoomed,
    canZoomIn: ctx !== null && shown.scale < MAX_ZOOM - 1e-6,
    canZoomOut: zoomed,
  };

  return { view: shown, state, handlers, wheelRef, controls };
}

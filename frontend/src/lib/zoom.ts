/**
 * Pure geometry for the image viewer (research R8, data-model.md "Image view state"). Kept free
 * of React and the DOM so every rule is unit-tested.
 */

export interface Size {
  w: number;
  h: number;
}

/**
 * The scale that shows the whole image in the stage without distortion, never above 1: small
 * images stay at actual size (data-model.md "Image view state.fit", FR-007).
 */
export function fitScale(natural: Size, stage: Size): number {
  if (natural.w <= 0 || natural.h <= 0 || stage.w <= 0 || stage.h <= 0) return 1;
  return Math.min(1, stage.w / natural.w, stage.h / natural.h);
}

/** A finished one-finger movement: horizontal and vertical travel in CSS pixels, and its duration. */
export interface Swipe {
  dx: number;
  dy: number;
  ms: number;
}

/** Minimum horizontal travel and maximum duration of a swipe (research R8). */
export const SWIPE_MIN_PX = 50;
export const SWIPE_MAX_MS = 600;

/**
 * Whether a movement steps to the next file (finger moved left), the previous one (moved
 * right), or is not a swipe: too short, too slow, or not mostly horizontal.
 */
export function classifySwipe({ dx, dy, ms }: Swipe): "next" | "previous" | null {
  if (ms > SWIPE_MAX_MS || Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) <= Math.abs(dy)) return null;
  return dx < 0 ? "next" : "previous";
}

/** The most an image can be enlarged: four times its actual size (FR-019). */
export const MAX_ZOOM = 4;

/**
 * How an image is shown: `scale` (1 = actual size) and the offset `x`, `y` in CSS pixels of the
 * image's centre from the stage's centre (data-model.md "Image view state.scale", ".pan").
 */
export interface View {
  scale: number;
  x: number;
  y: number;
}

/** The image's natural size and the stage it is shown in. */
export interface ZoomContext {
  natural: Size;
  stage: Size;
}

/** The view showing the whole image (data-model.md "Image view state.fit"). */
export function fitted(ctx: ZoomContext): View {
  return { scale: fitScale(ctx.natural, ctx.stage), x: 0, y: 0 };
}

/**
 * Keeps the image from leaving the stage: an edge can come up to the stage's edge but never
 * past it, and an image smaller than the stage on an axis stays centred on it.
 */
export function clampPan(view: View, { natural, stage }: ZoomContext): View {
  const maxX = Math.max(0, (natural.w * view.scale - stage.w) / 2);
  const maxY = Math.max(0, (natural.h * view.scale - stage.h) / 2);
  const clamp = (v: number, max: number) => (max === 0 ? 0 : Math.min(max, Math.max(-max, v)));
  return { scale: view.scale, x: clamp(view.x, maxX), y: clamp(view.y, maxY) };
}

/**
 * Multiplies the zoom by `factor` around `point` (relative to the stage centre), so the image
 * pixel under it stays put; the scale stays between the fitted size and `MAX_ZOOM`.
 */
export function zoomAt(view: View, factor: number, point: { x: number; y: number }, ctx: ZoomContext): View {
  const min = fitScale(ctx.natural, ctx.stage);
  const scale = Math.min(MAX_ZOOM, Math.max(min, view.scale * factor));
  const ratio = scale / view.scale;
  return clampPan({ scale, x: point.x - (point.x - view.x) * ratio, y: point.y - (point.y - view.y) * ratio }, ctx);
}

/** Whether the image is shown larger than fitted (a drag pans instead of swiping). */
export function isZoomed(view: View, ctx: ZoomContext): boolean {
  return view.scale > fitScale(ctx.natural, ctx.stage) + 1e-6;
}

/**
 * Double-click / double-tap: from fitted to actual size (or twice the size of an image that
 * already fits at actual size) around `point`, and from any zoom back to fitted.
 */
export function toggleZoom(view: View, point: { x: number; y: number }, ctx: ZoomContext): View {
  if (isZoomed(view, ctx)) return fitted(ctx);
  const fit = fitScale(ctx.natural, ctx.stage);
  const target = fit < 1 ? 1 : 2 * fit;
  return zoomAt(view, target / view.scale, point, ctx);
}

/** PDF zoom limits (FR-020, data-model.md "PDF view state.scale"). */
export const MIN_PDF_SCALE = 0.5;
export const MAX_PDF_SCALE = 4;

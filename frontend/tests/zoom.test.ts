import { describe, expect, it } from "vitest";
import { clampPan, classifySwipe, fitScale, MAX_ZOOM, toggleZoom, zoomAt } from "@/lib/zoom";

// research R8: one-finger swipes step through the folder (FR-016).
describe("classifySwipe", () => {
  it.each([
    [{ dx: -80, dy: 10, ms: 200 }, "next"],
    [{ dx: -50, dy: 0, ms: 600 }, "next"],
    [{ dx: 120, dy: -30, ms: 300 }, "previous"],
    [{ dx: 50, dy: 49, ms: 100 }, "previous"],
  ] as const)("%o is %s", (move, expected) => {
    expect(classifySwipe(move)).toBe(expected);
  });

  it.each([
    [{ dx: -49, dy: 0, ms: 100 }, "too short"],
    [{ dx: -200, dy: 0, ms: 601 }, "too slow"],
    [{ dx: -60, dy: 80, ms: 200 }, "mostly vertical"],
    [{ dx: 60, dy: -60, ms: 200 }, "diagonal"],
    [{ dx: 0, dy: 0, ms: 50 }, "a tap"],
  ] as const)("%o is not a swipe (%s)", (move, why) => {
    expect(classifySwipe(move), why).toBeNull();
  });
});

// research R8, data-model.md "Image view state" (fit, scale, pan).
describe("zoom geometry", () => {
  const photo = { natural: { w: 4000, h: 3000 }, stage: { w: 800, h: 600 } };
  const icon = { natural: { w: 16, h: 16 }, stage: { w: 800, h: 600 } };
  const fitted = { scale: 0.2, x: 0, y: 0 };

  it("fits without enlarging", () => {
    expect(fitScale(photo.natural, photo.stage)).toBe(0.2);
    expect(fitScale({ w: 1000, h: 2000 }, photo.stage)).toBe(0.3);
    expect(fitScale(icon.natural, icon.stage)).toBe(1);
  });

  it("zooms around the centre without moving it", () => {
    expect(zoomAt(fitted, 2, { x: 0, y: 0 }, photo)).toEqual({ scale: 0.4, x: 0, y: 0 });
  });

  it("keeps the image point under the pointer where it is", () => {
    const point = { x: 200, y: 100 };
    const v = zoomAt(fitted, 2, point, photo);
    expect(v).toEqual({ scale: 0.4, x: -200, y: -100 });
    // The image pixel under the pointer is the same before and after.
    expect((point.x - v.x) / v.scale).toBeCloseTo((point.x - fitted.x) / fitted.scale);
    expect((point.y - v.y) / v.scale).toBeCloseTo((point.y - fitted.y) / fitted.scale);
  });

  it("never goes past four times actual size or below the fitted size (FR-019)", () => {
    expect(zoomAt(fitted, 1000, { x: 0, y: 0 }, photo).scale).toBe(MAX_ZOOM);
    expect(MAX_ZOOM).toBe(4);
    expect(zoomAt({ scale: 1, x: 300, y: 200 }, 0.001, { x: 0, y: 0 }, photo)).toEqual({ scale: 0.2, x: 0, y: 0 });
  });

  it("pans only as far as the image's edges", () => {
    // At scale 1 the image is 4000×3000 in an 800×600 stage: ±1600 by ±1200.
    expect(clampPan({ scale: 1, x: 5000, y: -5000 }, photo)).toEqual({ scale: 1, x: 1600, y: -1200 });
    expect(clampPan({ scale: 1, x: -100, y: 50 }, photo)).toEqual({ scale: 1, x: -100, y: 50 });
    // Just larger than the stage (1000×750): only a little room to pan; at fit, none.
    expect(clampPan({ scale: 0.25, x: 999, y: 999 }, photo)).toEqual({ scale: 0.25, x: 100, y: 75 });
    expect(clampPan({ scale: 0.2, x: 40, y: 40 }, photo)).toEqual({ scale: 0.2, x: 0, y: 0 });
  });

  it("double-click toggles between fit and actual size, or twice the size for small images", () => {
    const actual = toggleZoom(fitted, { x: 0, y: 0 }, photo);
    expect(actual.scale).toBe(1);
    expect(toggleZoom(actual, { x: 0, y: 0 }, photo)).toEqual(fitted);
    expect(toggleZoom({ scale: 1, x: 0, y: 0 }, { x: 0, y: 0 }, icon).scale).toBe(2);
  });
});

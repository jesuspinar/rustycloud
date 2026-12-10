import { useRef, type PointerEvent } from "react";
import { classifySwipe } from "@/lib/zoom";

/**
 * One-finger horizontal swipes on touch screens step through the folder (FR-016, research R8).
 * Returns pointer handlers for the stage. Mouse drags are ignored (they select text in PDFs),
 * and so is anything while `enabled` is false, e.g. while an image is zoomed in and a drag
 * pans instead (data-model.md "Image view state.zoomed").
 */
export function useSwipe(enabled: boolean, onSwipe: (direction: "next" | "previous") => void) {
  const start = useRef<{ id: number; x: number; y: number; t: number } | null>(null);
  // More than one finger down means a pinch, which is never a swipe.
  const fingers = useRef(new Set<number>());

  return {
    onPointerDown(e: PointerEvent) {
      if (e.pointerType === "mouse") return;
      fingers.current.add(e.pointerId);
      start.current = enabled && fingers.current.size === 1 ? { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp || performance.now() } : null;
    },
    onPointerUp(e: PointerEvent) {
      fingers.current.delete(e.pointerId);
      const s = start.current;
      if (!s || s.id !== e.pointerId) return;
      start.current = null;
      const direction = classifySwipe({ dx: e.clientX - s.x, dy: e.clientY - s.y, ms: (e.timeStamp || performance.now()) - s.t });
      if (direction) onSwipe(direction);
    },
    onPointerCancel(e: PointerEvent) {
      fingers.current.delete(e.pointerId);
      start.current = null;
    },
  };
}

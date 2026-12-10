import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";

/** Hold time and movement allowance (data-model.md "Long-press gesture", research R4). */
export const LONG_PRESS_MS = 500;
export const LONG_PRESS_SLOP_PX = 10;

interface Press {
  key: string;
  pointerId: number;
  x: number;
  y: number;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Long-press on Pointer Events, for a list of items. `bind(key)` returns the handlers for one
 * item. A press held for 500 ms with at most 10 px of movement calls `onLongPress(key)`, and the
 * click the browser sends on release is swallowed so the item does not also open. Moving
 * further, releasing early, or the browser taking the touch for scrolling (`pointercancel`)
 * cancels it. All state lives in refs, so pressing never re-renders.
 */
export function useLongPress(onLongPress: (key: string) => void) {
  const press = useRef<Press | null>(null);
  const swallowClick = useRef(false);
  const callback = useRef(onLongPress);
  useEffect(() => {
    callback.current = onLongPress;
  });
  function cancel() {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  }

  // A pending press must not fire after its list has gone.
  useEffect(
    () => () => {
      if (press.current) clearTimeout(press.current.timer);
    },
    [],
  );

  return function bind(key: string) {
    return {
      onPointerDown(e: PointerEvent) {
        if (e.button !== 0) return;
        cancel();
        swallowClick.current = false;
        const timer = setTimeout(() => {
          press.current = null;
          swallowClick.current = true;
          callback.current(key);
        }, LONG_PRESS_MS);
        press.current = { key, pointerId: e.pointerId, x: e.clientX, y: e.clientY, timer };
      },
      onPointerMove(e: PointerEvent) {
        const p = press.current;
        if (!p || p.pointerId !== e.pointerId) return;
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > LONG_PRESS_SLOP_PX) cancel();
      },
      onPointerUp: cancel,
      onPointerCancel: cancel,
      onPointerLeave: cancel,
      onClickCapture(e: MouseEvent) {
        if (!swallowClick.current) return;
        swallowClick.current = false;
        e.stopPropagation();
        e.preventDefault();
      },
    };
  };
}

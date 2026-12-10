import { useCallback, useState } from "react";

export interface Size {
  w: number;
  h: number;
}

/**
 * The inner size of an element, kept current as it resizes. Returns a callback ref; the size is
 * `null` until the element is attached. Uses `ResizeObserver` where available and window
 * resizes otherwise.
 */
export function useElementSize<T extends HTMLElement>(): [(el: T | null) => (() => void) | void, Size | null] {
  const [size, setSize] = useState<Size | null>(null);
  const ref = useCallback((el: T | null) => {
    if (!el) return;
    const measure = () => {
      const next = { w: el.clientWidth, h: el.clientHeight };
      setSize((prev) => (prev && prev.w === next.w && prev.h === next.h ? prev : next));
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  return [ref, size];
}

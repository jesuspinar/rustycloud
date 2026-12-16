import { useSyncExternalStore } from "react";

/**
 * The height of the part of the page the person can see, in CSS pixels. On phones it shrinks
 * when the on-screen keyboard opens (iOS Safari and Android Chrome both report this through
 * `visualViewport`), so the editor can keep the caret line and Save above the keyboard
 * (spec 006 FR-029, research R10). Falls back to `innerHeight`.
 */
export function useVisualViewportHeight(): number {
  return useSyncExternalStore(subscribe, read, () => 0);
}

function read(): number {
  return Math.round(window.visualViewport?.height ?? window.innerHeight);
}

function subscribe(onChange: () => void) {
  const vv = window.visualViewport;
  if (!vv) {
    window.addEventListener("resize", onChange);
    return () => window.removeEventListener("resize", onChange);
  }
  vv.addEventListener("resize", onChange);
  vv.addEventListener("scroll", onChange);
  return () => {
    vv.removeEventListener("resize", onChange);
    vv.removeEventListener("scroll", onChange);
  };
}

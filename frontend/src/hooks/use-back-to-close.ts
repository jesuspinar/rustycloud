import { useEffect, useRef } from "react";

let nextId = 0;

/**
 * Lets the browser's back button or gesture close an overlay instead of leaving the page
 * (research R6, data-model.md "Overlay history entry").
 *
 * While `open` is true, one history entry for the same URL sits on top, marked with an id and
 * nothing else. Going back pops it and calls `close()`. When the overlay closes another way, the
 * entry is removed with `history.back()` if it is still on top. A caller that closes the overlay
 * by navigating should navigate with `replace`, so the new page takes the entry's place.
 */
export function useBackToClose(open: boolean, close: () => void) {
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });

  useEffect(() => {
    if (!open) return;
    const id = ++nextId;
    window.history.pushState({ ...(window.history.state ?? {}), rcOverlay: id }, "");
    let popped = false;
    const onPop = () => {
      if (window.history.state?.rcOverlay === id) return;
      popped = true;
      closeRef.current();
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      if (!popped && window.history.state?.rcOverlay === id) window.history.back();
    };
  }, [open]);
}

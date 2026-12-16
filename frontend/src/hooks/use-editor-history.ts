import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The editor's guard against the browser's Back button (spec 006 FR-013, research R7,
 * data-model.md "Editor route.rcOverlay").
 *
 * While the editor is open, one history entry for the same address sits on top of the editor's
 * own entry, marked `rcOverlay`. Back pops it and calls `onBack()`: the editor then closes, or
 * asks about unsaved changes first. `rearm()` puts the entry back (after "Keep editing").
 *
 * Every other way out goes through `leave(then)`: it pops the overlay first and runs `then`
 * once the browser has done so, so two history steps never race (closing, then going back from
 * the editor's entry to the folder). If the overlay is not on top (Back already popped it),
 * `then` runs at once.
 *
 * After a reload, the overlay entry from before is still on top; it is adopted instead of
 * stacking a second one.
 */
export function useEditorHistory(onBack: () => void) {
  const [arm, setArm] = useState(0);
  const onBackRef = useRef(onBack);
  const pending = useRef<(() => void) | null>(null);
  const current = useRef<string | null>(null);
  const runs = useRef(0);

  useEffect(() => {
    onBackRef.current = onBack;
  });

  useEffect(() => {
    const run = ++runs.current;
    const top = window.history.state?.rcOverlay;
    let id: string;
    if (typeof top === "string" && (current.current === null || current.current === top)) {
      // Reloaded while the overlay was on top, or React ran this effect again for the same
      // mount (StrictMode): the entry on top is ours.
      id = top;
    } else {
      id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      window.history.pushState({ ...(window.history.state ?? {}), rcOverlay: id }, "");
    }
    current.current = id;
    let popped = false;
    const onPop = () => {
      if (window.history.state?.rcOverlay === id) return;
      popped = true;
      current.current = null;
      const then = pending.current;
      pending.current = null;
      if (then) then();
      else onBackRef.current();
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      if (popped) return;
      // Unmounted without going through leave(): drop our entry. Deferred, so an immediate
      // re-run of this effect (StrictMode) can adopt the entry instead.
      setTimeout(() => {
        // Reads the latest run on purpose: a newer run means this mount is still alive.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        if (runs.current === run && window.history.state?.rcOverlay === id) window.history.back();
      }, 0);
    };
  }, [arm]);

  const rearm = useCallback(() => setArm((a) => a + 1), []);

  const leave = useCallback((then: () => void) => {
    const id = current.current;
    if (id !== null && window.history.state?.rcOverlay === id) {
      pending.current = then;
      window.history.back();
    } else {
      then();
    }
  }, []);

  return { rearm, leave };
}

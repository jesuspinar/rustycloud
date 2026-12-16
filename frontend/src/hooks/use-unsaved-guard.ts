import { useEffect } from "react";
import { holdUnauthorized } from "@/api/client";

/**
 * Protects text the person has not saved (spec 006 FR-013, FR-014, research R7, R8,
 * data-model.md "Editor state" side effects). While `dirty`:
 * - reloading, closing the tab or typing another address shows the browser's "Leave site?"
 *   prompt;
 * - a 401 from any API request does not redirect to the sign-in page.
 * Both are released as soon as the text is saved or discarded, or the editor closes.
 */
export function useUnsavedGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Older browsers need returnValue set to show the prompt.
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    holdUnauthorized(true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      holdUnauthorized(false);
    };
  }, [dirty]);
}

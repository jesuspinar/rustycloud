import { env } from "@/offline/env";

/**
 * Registers the offline shell (spec 007 research R4): production builds only, and only in a
 * secure context (HTTPS or localhost), where browsers allow service workers. Over plain HTTP
 * nothing is registered and saves made offline still work while a tab is open.
 */
export function registerShellWorker() {
  if (!import.meta.env.PROD || typeof navigator === "undefined" || !("serviceWorker" in navigator) || !env().isSecureContext) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
  });
}

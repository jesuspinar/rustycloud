import type { Share, ShareState } from "@/api/types";

/** What the owner sees for each link state (spec 008 contract §8). */
export const STATE_LABEL: Record<ShareState, string> = {
  active: "Active",
  expired: "Expired",
  unavailable: "Item unavailable",
};

/**
 * The full address of a link. The server gives `public_url/s/<token>` when configured, else
 * `/s/<token>`, which is resolved against this page's origin (research R3).
 */
export function shareAddress(url: string): string {
  return new URL(url, window.location.origin).toString();
}

/** Active links on any of `paths` or inside them (spec 008 FR-023). */
export function activeLinksUnder(shares: Share[], paths: string[]): number {
  return shares.filter((s) => s.state === "active" && paths.some((p) => s.path === p || s.path.startsWith(`${p}/`))).length;
}

/**
 * Copies `text`. The clipboard API needs a secure context; over plain HTTP the older
 * `execCommand("copy")` on a temporary field still works (contract §8).
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the old way.
  }
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } finally {
    field.remove();
  }
}

/** "Expires 31 Dec 2026, 23:59" or "No expiry". */
export function expiryText(expiresAt: string | null | undefined): string {
  if (!expiresAt) return "No expiry";
  const d = new Date(expiresAt);
  return `Expires ${d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;
}

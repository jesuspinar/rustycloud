import type { PendingReason } from "./store";

/** Why a pending save is still waiting, as the person reads it (spec 007 contract §5 "Pending list"). */
export const PENDING_REASON: Record<PendingReason, string> = {
  offline: "Waiting for a connection",
  "sign-in": "Sign in again to upload",
  "storage-limit": "Free some space, it will upload automatically.",
  "disk-full": "The server is out of disk space.",
  error: "The server refused the upload.",
};

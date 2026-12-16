import { useEffect, useRef, useState } from "react";
import { subscribeConnection } from "@/offline/connection";
import { usePendingSaves } from "@/offline/hooks";
import { onSyncEvent } from "@/offline/sync";

/**
 * One polite live region for offline events (spec 007 FR-030, contract §5 "Accessibility"):
 * going offline and back, uploads, conflicts, and changes waiting.
 */
export function OfflineAnnouncer() {
  const [message, setMessage] = useState("");
  const pendingCount = usePendingSaves().length;
  const lastCount = useRef(pendingCount);

  useEffect(() => subscribeConnection((s) => setMessage(s === "offline" ? "You're offline" : "Back online")), []);
  useEffect(
    () =>
      onSyncEvent((e) => {
        if (e.type === "uploaded") setMessage(`${e.name} uploaded`);
        else if (e.type === "conflict") setMessage(`${e.name} needs your attention`);
      }),
    [],
  );
  useEffect(() => {
    const before = lastCount.current;
    lastCount.current = pendingCount;
    // Announcing is this effect's purpose: the live region follows the count.
    if (pendingCount > before) setMessage(`${pendingCount} ${pendingCount === 1 ? "change" : "changes"} waiting`);
  }, [pendingCount]);

  return (
    <div data-testid="offline-live" aria-live="polite" className="sr-only">
      {message}
    </div>
  );
}

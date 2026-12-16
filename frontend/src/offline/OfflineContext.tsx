import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAuth } from "@/auth/AuthContext";
import { subscribe } from "./channel";
import { setProbeWanted, startConnection } from "./connection";
import { OfflineContext } from "./context";
import { env } from "./env";
import { useConnection } from "./hooks";
import { accountKey as keyOf, listPendingSaves, type PendingSave } from "./store";
import { onSyncEvent, runPass } from "./sync";

/** While records wait for the connection or a sign-in, a pass runs this often (research R12). */
const RETRY_EVERY_MS = 10_000;

/**
 * Offline state for React (spec 007): the connection, the signed-in account's pending saves
 * (kept live across tabs through `channel.ts`), and upload passes scheduled as in research R12.
 */
export function OfflineProvider({ children }: { children: ReactNode }) {
  const { me, status } = useAuth();
  const account = me ? keyOf(me) : null;
  // Uploads need a session; the offline status (research R8) only reads local records.
  const canUpload = status === "signed-in" && account !== null;
  const [loaded, setLoaded] = useState<{ account: string; list: PendingSave[] } | null>(null);
  const pending = useMemo(() => (loaded && loaded.account === account ? loaded.list : EMPTY), [loaded, account]);
  const [uploading, setUploading] = useState(false);
  const connection = useConnection();
  const accountRef = useRef(account);
  const canUploadRef = useRef(canUpload);

  useEffect(() => {
    accountRef.current = account;
    canUploadRef.current = canUpload;
  });

  useEffect(() => startConnection(), []);

  // The account's records, re-read whenever any tab changes one of them.
  useEffect(() => {
    if (account === null) return;
    let cancelled = false;
    const load = () =>
      listPendingSaves(account).then(
        (list) => !cancelled && setLoaded({ account, list }),
        () => !cancelled && setLoaded({ account, list: [] }),
      );
    void load();
    const off = subscribe((m) => {
      if (m.accountKey === account && (m.type === "changed" || m.type === "uploaded")) void load();
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [account]);

  useEffect(() => onSyncEvent((e) => e.type.startsWith("pass-") && setUploading(e.type === "pass-start")), []);

  const runPassNow = useCallback((force = false) => {
    const key = accountRef.current;
    if (key !== null && canUploadRef.current) void runPass(key, { force });
  }, []);

  const waiting = pending.filter((p) => p.status === "waiting");
  const retrying = waiting.some((p) => p.reason === "offline" || p.reason === "sign-in");
  const earliestBackoff = waiting.reduce<number | null>((min, p) => (p.nextAttemptAt !== null && (min === null || p.nextAttemptAt < min) ? p.nextAttemptAt : min), null);

  // Keep probing while anything waits, so a returning connection is noticed (SC-002).
  useEffect(() => {
    setProbeWanted(waiting.length > 0);
    return () => setProbeWanted(false);
  }, [waiting.length]);

  // A pass at start, and every time the connection comes back.
  useEffect(() => {
    if (canUpload && connection === "online") runPassNow();
  }, [canUpload, connection, runPassNow]);

  // Every 10 s while records wait for the connection or a sign-in.
  useEffect(() => {
    if (!canUpload || !retrying) return;
    const id = setInterval(() => runPassNow(), RETRY_EVERY_MS);
    return () => clearInterval(id);
  }, [canUpload, retrying, runPassNow]);

  // At the earliest backoff time (storage limit, disk full, other errors).
  useEffect(() => {
    if (!canUpload || earliestBackoff === null) return;
    const id = setTimeout(() => runPassNow(), Math.max(0, earliestBackoff - env().now()) + 50);
    return () => clearTimeout(id);
  }, [canUpload, earliestBackoff, runPassNow]);

  const value = useMemo(() => ({ accountKey: account, pending, uploading, runPassNow }), [account, pending, uploading, runPassNow]);
  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}

const EMPTY: PendingSave[] = [];

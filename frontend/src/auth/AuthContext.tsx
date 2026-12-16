import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, api, isUnauthorizedHeld } from "@/api/client";
import type { Me } from "@/api/types";
import { notify, subscribe } from "@/offline/channel";
import { subscribeConnection } from "@/offline/connection";
import { accountKey, deleteMeta, getMeta, setMeta, wipeAccount, type RememberedAccount } from "@/offline/store";

/**
 * `offline` (spec 007 research R8): the server cannot be reached and `me` is the account last
 * confirmed on this device. It only gives access to that account's records on this device;
 * nothing that needs a session is sent until the server answers again.
 */
type Status = "loading" | "signed-in" | "signed-out" | "setup" | "offline";

interface AuthState {
  status: Status;
  me: Me | null;
  /** Reloads /me (after sign-in, or to refresh usage). */
  refresh: () => Promise<void>;
  setMe: (me: Me | null) => void;
  /**
   * Signs out and removes the account's data from this device (spec 007 R9). `deferred`: the
   * server could not be reached, so its session ends at the next start.
   */
  signOut: () => Promise<{ deferred: boolean }>;
}

/** The server could not be reached (network failure, or a gateway in front of a stopped server). */
function unreachable(err: unknown): boolean {
  return err instanceof ApiError && (err.code === "network" || err.status === 502 || err.status === 503 || err.status === 504);
}

/** The remembered account as a `Me` (usage is unknown offline). */
function fromRemembered(a: RememberedAccount): Me {
  return { id: a.id, username: a.username, role: a.role, quota_bytes: null, used_bytes: 0 } as Me;
}

/** Remembers the confirmed account for offline use (spec 007 R8). No secrets. */
function remember(me: Me) {
  void setMeta("account", { id: me.id, username: me.username, role: me.role }).catch(() => undefined);
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMeState] = useState<Me | null>(null);
  const [status, setStatus] = useState<Status>("loading");

  const refresh = useCallback(async () => {
    // A sign-out made while the server could not be reached ends the server session before
    // anything else; until then the person stays signed out (spec 007 R9).
    const signOutPending = await getMeta<boolean>("signOutPending").catch(() => undefined);
    if (signOutPending === true) {
      try {
        await api.delete("/session", undefined, { allowUnauthorized: true });
        await deleteMeta("signOutPending").catch(() => undefined);
      } catch (err) {
        if (unreachable(err)) {
          setMeState(null);
          setStatus("signed-out");
          return;
        }
        // Any other answer means the session is already gone.
        await deleteMeta("signOutPending").catch(() => undefined);
      }
    }
    try {
      const m = await api.get<Me>("/me", { allowUnauthorized: true });
      setMeState(m);
      setStatus("signed-in");
      remember(m);
    } catch (err) {
      if (unreachable(err)) {
        // Started without a connection: work on this device as the last confirmed account.
        const remembered = await getMeta<RememberedAccount>("account").catch(() => undefined);
        setMeState(remembered ? fromRemembered(remembered) : null);
        setStatus(remembered ? "offline" : "signed-out");
        return;
      }
      setMeState(null);
      try {
        const s = await api.get<{ required: boolean }>("/setup", { allowUnauthorized: true });
        setStatus(s.required ? "setup" : "signed-out");
      } catch {
        setStatus("signed-out");
      }
    }
  }, []);

  useEffect(() => {
    // Initial check of the session; the state updates once the request finishes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);

  const setMe = useCallback((m: Me | null) => {
    setMeState(m);
    setStatus(m ? "signed-in" : "signed-out");
    if (m) remember(m);
  }, []);

  const meRef = useRef(me);
  const statusRef = useRef(status);
  useEffect(() => {
    meRef.current = me;
    statusRef.current = status;
  }, [me, status]);

  // Back online after starting offline: confirm the session (spec 007 R8). Another signed-in
  // account takes over; a 401 goes to sign-in, unless an editor holds unsaved text.
  useEffect(
    () =>
      subscribeConnection((connection) => {
        if (connection !== "online" || statusRef.current !== "offline") return;
        void (async () => {
          try {
            const m = await api.get<Me>("/me", { allowUnauthorized: true });
            setMeState(m);
            setStatus("signed-in");
            remember(m);
          } catch (err) {
            if (err instanceof ApiError && err.status === 401 && !isUnauthorizedHeld()) {
              setMeState(null);
              setStatus("signed-out");
            }
          }
        })();
      }),
    [],
  );

  // A sign-out in another tab signs this tab out too, unless an editor here holds unsaved
  // text: that editor then gets spec 006's "session ended" state at its next save.
  useEffect(
    () =>
      subscribe((m) => {
        const current = meRef.current;
        if (m.type !== "signed-out" || !current || accountKey(current) !== m.accountKey || isUnauthorizedHeld()) return;
        setMeState(null);
        setStatus("signed-out");
      }),
    [],
  );

  const signOut = useCallback(async () => {
    const current = meRef.current;
    // The device forgets the account first, so nothing is left even if the server is away
    // (FR-020, FR-027).
    if (current) {
      const key = accountKey(current);
      await wipeAccount(key).catch(() => undefined);
      notify({ type: "signed-out", accountKey: key });
    }
    let deferred = false;
    try {
      await api.delete("/session", undefined, { allowUnauthorized: true });
    } catch (err) {
      if (unreachable(err)) {
        deferred = true;
        await setMeta("signOutPending", true).catch(() => undefined);
      }
    } finally {
      setMe(null);
    }
    return { deferred };
  }, [setMe]);

  const value = useMemo(() => ({ status, me, refresh, setMe, signOut }), [status, me, refresh, setMe, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "@/api/client";
import type { Me } from "@/api/types";

type Status = "loading" | "signed-in" | "signed-out" | "setup";

interface AuthState {
  status: Status;
  me: Me | null;
  /** Reloads /me (after sign-in, or to refresh usage). */
  refresh: () => Promise<void>;
  setMe: (me: Me | null) => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMeState] = useState<Me | null>(null);
  const [status, setStatus] = useState<Status>("loading");

  const refresh = useCallback(async () => {
    try {
      const m = await api.get<Me>("/me", { allowUnauthorized: true });
      setMeState(m);
      setStatus("signed-in");
    } catch {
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
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api.delete("/session", undefined, { allowUnauthorized: true });
    } finally {
      setMe(null);
    }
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

import { useState, type FormEvent } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { ApiError, api, safeNext } from "@/api/client";
import type { Me } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { useConnection } from "@/offline/hooks";
import { AuthCard, FormError } from "@/components/AuthCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

function loginErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "invalid_credentials":
        return "Wrong username or password.";
      case "rate_limited":
        return `Too many failed sign-ins. ${err.message.replace(/^Too many failed attempts\.\s*/, "")}`.trim();
      case "csrf_rejected":
        return "This sign-in request was blocked because it came from another site.";
      case "network":
        return "Cannot reach the server. Check that rustycloud is running.";
    }
  }
  return "Sign-in failed. Try again.";
}

export function Login() {
  const { status, setMe } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const connection = useConnection();
  // Where to go once signed in: back to a guarded page (`state.from`) or to the address an
  // expired session left (`?next=`), e.g. the same file in the viewer (spec 004).
  const destination =
    safeNext((location.state as { from?: string } | null)?.from) ?? safeNext(new URLSearchParams(location.search).get("next")) ?? "/files";

  // Signed out while the server could not be reached (spec 007 research R9).
  const signedOutOffline = (location.state as { signedOutOffline?: boolean } | null)?.signedOutOffline === true;

  // Offline with a remembered account works on this device's files (spec 007 R8).
  if (status === "signed-in" || status === "offline") return <Navigate to={destination} replace />;
  // No connection and no account on this device: nothing can be done until it comes back.
  const offline = connection === "offline";
  if (status === "setup") return <Navigate to="/setup" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const me = await api.post<Me>("/session", { username: username.trim(), password }, { allowUnauthorized: true });
      setMe(me);
      navigate(destination, { replace: true });
    } catch (err) {
      setError(loginErrorMessage(err));
      setPassword("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard title="Sign in">
      <form className="flex flex-col gap-4" onSubmit={submit}>
        {offline && (
          <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm">
            You're offline. Connect to sign in.
          </p>
        )}
        {signedOutOffline && (
          <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm">
            You're signed out on this device. The server session will end when you're back online.
          </p>
        )}
        <div className="grid gap-1.5">
          <Label htmlFor="login-username">Username</Label>
          <Input
            id="login-username"
            autoComplete="username"
            autoFocus
            required
            disabled={offline}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="login-password">Password</Label>
          <Input
            id="login-password"
            type="password"
            autoComplete="current-password"
            required
            disabled={offline}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <FormError message={error} />
        <Button type="submit" disabled={busy || offline}>
          {busy ? "Signing in…" : "Sign in"}
        </Button>
      </form>
    </AuthCard>
  );
}

import { useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router";
import { ApiError, api } from "@/api/client";
import type { Me } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { AuthCard, FormError } from "@/components/AuthCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

function setupErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "setup_token_invalid":
        return "That setup token is not valid. Copy it again from the setup-token file in the server's data directory.";
      case "setup_done":
        return "Setup has already been completed. Sign in instead.";
      case "rate_limited":
        return err.message;
      case "invalid_request":
      case "invalid_path":
        return err.message;
      case "network":
        return "Cannot reach the server. Check that rustycloud is running.";
    }
  }
  return "Setup failed. Try again.";
}

/**
 * First-run setup: creates the administrator. The one-time token is typed or pasted here; it is
 * never read from the URL (research R8).
 */
export function Setup() {
  const { status, setMe } = useAuth();
  const navigate = useNavigate();
  const [token, setToken] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (status === "signed-in") return <Navigate to="/files" replace />;
  if (status === "signed-out") return <Navigate to="/login" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password !== confirm) {
      setError("The passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const me = await api.post<Me>("/setup", { token: token.trim(), username: username.trim(), password }, { allowUnauthorized: true });
      setMe(me);
      navigate("/files", { replace: true });
    } catch (err) {
      setError(setupErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard
      title="Set up rustycloud"
      description={
        <>
          Create the administrator account. The setup token is in the file <code>setup-token</code> in the server's
          data directory, for example <code>sudo cat /var/lib/rustycloud/setup-token</code>.
        </>
      }
    >
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <div className="grid gap-1.5">
          <Label htmlFor="setup-token">Setup token</Label>
          <Input id="setup-token" autoComplete="off" spellCheck={false} required value={token} onChange={(e) => setToken(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="setup-username">Administrator username</Label>
          <Input
            id="setup-username"
            autoComplete="username"
            required
            pattern="[a-z0-9][a-z0-9._\-]{0,31}"
            title="1–32 lowercase letters, digits, '.', '_' or '-'"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="setup-password">Password</Label>
          <Input
            id="setup-password"
            type="password"
            autoComplete="new-password"
            required
            minLength={10}
            maxLength={256}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">At least 10 characters.</p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="setup-confirm">Repeat password</Label>
          <Input
            id="setup-confirm"
            type="password"
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </div>
        <FormError message={error} />
        <Button type="submit" disabled={busy}>
          {busy ? "Creating…" : "Create administrator"}
        </Button>
      </form>
    </AuthCard>
  );
}

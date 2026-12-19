import { Link2Off, Lock } from "lucide-react";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { ApiError } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** A centred card for the share page's states (spec 008 contract §7). */
function StateCard({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <main className="mx-auto mt-16 grid max-w-sm gap-3 px-4 text-center">
      <div className="mx-auto text-muted-foreground">{icon}</div>
      <h1 className="text-lg font-semibold">{title}</h1>
      {children}
    </main>
  );
}

/** Unknown, revoked, expired or otherwise dead links: one message, no detail (FR-012). */
export function ShareUnavailable() {
  return (
    <StateCard icon={<Link2Off className="size-8" aria-hidden />} title="This link is not available">
      <p className="text-sm text-muted-foreground">It may have expired or been turned off by the person who shared it.</p>
    </StateCard>
  );
}

/** Too many failed attempts from this network (FR-030). */
export function ShareRateLimited({ seconds }: { seconds: number }) {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return (
    <StateCard icon={<Lock className="size-8" aria-hidden />} title="Please wait">
      <p className="text-sm text-muted-foreground">
        Too many attempts. Try again in {minutes} minute{minutes === 1 ? "" : "s"}.
      </p>
    </StateCard>
  );
}

/**
 * A password-protected link (FR-018): nothing about the item is shown until the right password
 * is entered. `unlock` rejects with `wrong_password` or `rate_limited`.
 */
export function ShareLocked({ unlock }: { unlock: (password: string) => Promise<void> }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await unlock(password);
    } catch (err) {
      if (err instanceof ApiError && err.code === "wrong_password") setError("That password is not right.");
      else if (err instanceof ApiError && err.code === "rate_limited") setError("Too many attempts. Try again later.");
      else setError(err instanceof ApiError ? err.message : "Something went wrong.");
      setBusy(false);
    }
  }

  return (
    <StateCard icon={<Lock className="size-8" aria-hidden />} title="This link is protected">
      <form onSubmit={submit} className="grid gap-3 text-left">
        <div className="grid gap-1.5">
          <Label htmlFor={id}>Password</Label>
          <Input
            id={id}
            type="password"
            autoComplete="off"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={error !== null}
            aria-describedby={error ? `${id}-error` : undefined}
          />
          {error && (
            <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <Button type="submit" disabled={busy || password === ""}>
          Open
        </Button>
      </form>
    </StateCard>
  );
}

import { LockKeyhole } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { ApiError, api } from "@/api/client";
import { FormError } from "@/components/AuthCard";
import { Appearance } from "@/components/Appearance";
import { AppPasswords } from "@/components/AppPasswords";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Same rule as the server (research R6): 10–256 characters. */
const MIN_PASSWORD = 10;

/** Settings section: change one's own password; other browser sessions are signed out (FR-015). */
function ChangePassword() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const ids = { current: useId(), next: useId(), repeat: useId() };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(false);
    if (next !== repeat) return setError("The new passwords do not match.");
    if ([...next].length < MIN_PASSWORD) return setError(`The new password must be at least ${MIN_PASSWORD} characters long.`);
    setBusy(true);
    try {
      await api.put("/me/password", { current_password: current, new_password: next });
      setCurrent("");
      setNext("");
      setRepeat("");
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="password-title" className="grid gap-3">
      <div>
        <h2 id="password-title" className="flex items-center gap-2 font-semibold">
          <LockKeyhole className="size-4" aria-hidden /> Password
        </h2>
        <p className="text-sm text-muted-foreground">Changing it signs you out in every other browser. App passwords are not affected.</p>
      </div>
      <form className="grid max-w-sm gap-3" onSubmit={submit}>
        <div className="grid gap-1.5">
          <Label htmlFor={ids.current}>Current password</Label>
          <Input id={ids.current} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={ids.next}>New password</Label>
          <Input id={ids.next} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={ids.repeat}>Repeat new password</Label>
          <Input id={ids.repeat} type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
        </div>
        <FormError message={error} />
        {done && (
          <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm">
            Password changed. Your other sessions were signed out.
          </p>
        )}
        <div>
          <Button type="submit" size="sm" disabled={busy || !current || !next}>
            Change password
          </Button>
        </div>
      </form>
    </section>
  );
}

/** Settings: password, app passwords and appearance. */
export function Settings() {
  return (
    <div className="grid max-w-3xl gap-8">
      <h1 className="text-lg font-semibold">Settings</h1>
      <ChangePassword />
      <AppPasswords />
      <Appearance />
    </div>
  );
}

import { useId, useState, type FormEvent } from "react";
import { ApiError, api } from "@/api/client";
import type { Share } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Same rule as account passwords (spec 008 research R5). */
const MIN_PASSWORD = 10;

const pad = (n: number) => String(n).padStart(2, "0");

/** `YYYY-MM-DD` of a moment in the browser's time zone. */
function localDay(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * The end of `day` (`YYYY-MM-DD`) in the browser's time zone, as an instant: "the link stops
 * working at the end of that day" means the owner's day (research R8).
 */
function endOfLocalDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d, 23, 59, 59, 999).toISOString();
}

function message(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong.";
}

/**
 * "Allow uploads" for a folder link (Story 4, FR-025): turning it on first warns that anyone with
 * the link can add files that count toward the owner's storage.
 */
function UploadSwitch({ share, busy, save }: { share: Share; busy: boolean; save: (body: Record<string, unknown>) => void }) {
  const { me } = useAuth();
  const [asking, setAsking] = useState(false);
  const on = share.allow_upload;
  const limit = me?.quota_bytes ?? null;
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-3">
        <span id={`upload-label-${share.id}`} className="text-sm font-medium">
          Allow uploads
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby={`upload-label-${share.id}`}
          disabled={busy}
          onClick={() => (on ? save({ allow_upload: false }) : setAsking(true))}
          className={cn(
            "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
            on ? "bg-primary" : "bg-input",
          )}
        >
          <span className={cn("block size-5 rounded-full bg-background shadow transition-transform", on ? "translate-x-5" : "translate-x-0")} />
        </button>
      </div>
      <p className="text-xs text-muted-foreground">Visitors can add files and folders. They can never change or delete anything.</p>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Allow uploads?</AlertDialogTitle>
            <AlertDialogDescription>
              Anyone with this link will be able to add files to “{share.name}”.{" "}
              {limit !== null
                ? `Added files count toward your storage limit of ${formatBytes(limit)}.`
                : "Added files count toward your storage. Without a limit, they can use up the server's free disk space."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => save({ allow_upload: true })}>Allow uploads</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/**
 * A link's settings (spec 008 contract §8): expiry date and password (Story 3), and uploads for
 * folder links (Story 4). Each change is saved at once and reported through `onSaved`.
 */
export function ShareSettings({ share, onSaved }: { share: Share; onSaved: (share: Share) => void }) {
  const id = useId();
  const [day, setDay] = useState(share.expires_at ? localDay(new Date(share.expires_at)) : "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<{ field: "expiry" | "password" | "upload"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(body: Record<string, unknown>, field: "expiry" | "password" | "upload"): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      onSaved(await api.patch<Share>(`/shares/${share.id}`, body));
      return true;
    } catch (err) {
      setError({ field, text: message(err) });
      return false;
    } finally {
      setBusy(false);
    }
  }

  function changeDay(value: string) {
    setDay(value);
    if (value === "") return;
    if (value < localDay(new Date())) {
      setError({ field: "expiry", text: "Pick today or a later date." });
      return;
    }
    void save({ expires_at: endOfLocalDay(value) }, "expiry");
  }

  async function submitPassword(e: FormEvent) {
    e.preventDefault();
    if ([...password].length < MIN_PASSWORD) {
      setError({ field: "password", text: `The password must be at least ${MIN_PASSWORD} characters long.` });
      return;
    }
    if (await save({ password }, "password")) setPassword("");
  }

  return (
    <div className="grid gap-4 rounded-md bg-muted/50 p-3">
      {share.kind === "folder" && (
        <>
          <UploadSwitch share={share} busy={busy} save={(body) => void save(body, "upload")} />
          {error?.field === "upload" && (
            <p role="alert" className="text-sm text-destructive">
              {error.text}
            </p>
          )}
        </>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-expiry`}>Expiry date</Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id={`${id}-expiry`}
            type="date"
            className="w-auto"
            value={day}
            min={localDay(new Date())}
            onChange={(e) => changeDay(e.target.value)}
            aria-invalid={error?.field === "expiry"}
            aria-describedby={`${id}-expiry-help`}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy || !share.expires_at}
            aria-label="Clear expiry"
            onClick={async () => {
              if (await save({ expires_at: null }, "expiry")) setDay("");
            }}
          >
            Clear
          </Button>
        </div>
        <p id={`${id}-expiry-help`} className="text-xs text-muted-foreground">
          The link stops working at the end of that day.
        </p>
        {error?.field === "expiry" && (
          <p role="alert" className="text-sm text-destructive">
            {error.text}
          </p>
        )}
      </div>

      <form className="grid gap-1.5" onSubmit={submitPassword}>
        <Label htmlFor={`${id}-password`}>New password</Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id={`${id}-password`}
            type="password"
            autoComplete="new-password"
            className="min-w-0 flex-1"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={error?.field === "password"}
            aria-describedby={`${id}-password-help`}
          />
          <Button type="submit" size="sm" disabled={busy || password === ""}>
            {share.has_password ? "Change password" : "Set password"}
          </Button>
          {share.has_password && (
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void save({ password: null }, "password")}>
              Remove password
            </Button>
          )}
        </div>
        <p id={`${id}-password-help`} className="text-xs text-muted-foreground">
          At least {MIN_PASSWORD} characters. Visitors must enter it before they see anything. The password is never shown again.
        </p>
        {error?.field === "password" && (
          <p role="alert" className="text-sm text-destructive">
            {error.text}
          </p>
        )}
      </form>
    </div>
  );
}

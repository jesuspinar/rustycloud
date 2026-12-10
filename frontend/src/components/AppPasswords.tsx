import { Check, Copy, KeyRound, Plus } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";
import { ApiError, api } from "@/api/client";
import type { AppPassword, AppPasswordCreated } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { FormError } from "@/components/AuthCard";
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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDate } from "@/lib/format";

function message(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong.";
}

/** A value to copy, with a button that confirms it was copied. */
function CopyField({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="grid gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex items-center gap-2">
        <code className={`min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1.5 ${mono ? "font-mono text-sm" : "text-sm"}`}>{value}</code>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={`Copy ${label.toLowerCase()}`}
          onClick={async () => {
            await navigator.clipboard.writeText(value);
            setCopied(true);
          }}
        >
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        </Button>
      </div>
    </div>
  );
}

/** Creates an app password, then shows its secret this one time. */
function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { me } = useAuth();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<AppPasswordCreated | null>(null);
  const id = useId();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setCreated(await api.post<AppPasswordCreated>("/me/app-passwords", { name }));
      onCreated();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        {created ? (
          <div className="grid gap-4">
            <DialogHeader>
              <DialogTitle>App password for “{created.name}”</DialogTitle>
              <DialogDescription>
                Enter these in the app’s WebDAV settings. This is the only time the password is shown; if you lose it, revoke it and create a new
                one.
              </DialogDescription>
            </DialogHeader>
            <CopyField label="Server address" value={`${window.location.origin}/dav/`} />
            <CopyField label="Username" value={me?.username ?? ""} />
            <CopyField label="Password" value={created.secret} mono />
            <DialogFooter>
              <Button onClick={onClose}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <form className="grid gap-4" onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>New app password</DialogTitle>
              <DialogDescription>Each device or app gets its own password, so you can revoke one without touching the others.</DialogDescription>
            </DialogHeader>
            <div className="grid gap-1.5">
              <Label htmlFor={id}>Device name</Label>
              <Input id={id} autoFocus placeholder="Laptop – Dolphin" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <FormError message={error} />
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !name.trim()}>
                Create
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Settings section: app passwords for WebDAV clients (FR-011). */
export function AppPasswords() {
  const [items, setItems] = useState<AppPassword[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<AppPassword | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api
      .get<AppPassword[]>("/me/app-passwords")
      .then((list) => {
        if (!cancelled) setItems(list);
      })
      .catch((err) => {
        if (!cancelled) setError(message(err));
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  const reload = () => setVersion((v) => v + 1);

  async function revoke(item: AppPassword) {
    setError(null);
    try {
      await api.delete(`/me/app-passwords/${item.id}`);
    } catch (err) {
      setError(message(err));
    }
    reload();
  }

  return (
    <section aria-labelledby="app-passwords-title" className="grid gap-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="app-passwords-title" className="flex items-center gap-2 font-semibold">
            <KeyRound className="size-4" aria-hidden /> App passwords
          </h2>
          <p className="text-sm text-muted-foreground">
            File managers, phone apps and sync tools connect over WebDAV with an app password, never your account password.
          </p>
        </div>
        <Button size="sm" onClick={() => setCreating(true)}>
          <Plus aria-hidden /> New app password
        </Button>
      </div>
      {error && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {items === null ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : items.length === 0 ? (
        <p className="rounded-md border p-6 text-center text-sm text-muted-foreground">No app passwords yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr className="border-b">
                <th className="px-3 py-2 font-medium">Device</th>
                <th className="px-3 py-2 font-medium">Created</th>
                <th className="px-3 py-2 font-medium">Last used</th>
                <th className="px-3 py-2">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="border-b border-border/50 last:border-0">
                  <td className="px-3 py-2">{item.name}</td>
                  <td className="px-3 py-2 text-muted-foreground">{formatDate(item.created_at)}</td>
                  <td className="px-3 py-2 text-muted-foreground">{item.last_used_at ? formatDate(item.last_used_at) : "Never used"}</td>
                  <td className="px-3 py-2 text-right">
                    <Button variant="ghost" size="sm" aria-label={`Revoke ${item.name}`} onClick={() => setRevoking(item)}>
                      Revoke
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {creating && <CreateDialog onClose={() => setCreating(false)} onCreated={reload} />}

      <AlertDialog open={revoking !== null} onOpenChange={(open) => !open && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke “{revoking?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>Apps using this password are signed out at once. Your other devices keep working.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (revoking) void revoke(revoking);
                setRevoking(null);
              }}
            >
              Revoke
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

import { MoreHorizontal, Plus, Users } from "lucide-react";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, api } from "@/api/client";
import type { AdminUser } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { FormError } from "@/components/AuthCard";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { formatBytes, formatDate, parseSize } from "@/lib/format";

type Account = AdminUser;
type Open = { kind: "create" } | { kind: "limit" | "password" | "delete"; account: Account };

const LIMIT_HINT = "For example 500 MB or 10 GB. Leave empty for no limit.";
const LIMIT_INVALID = "Enter a storage limit like 500 MB or 10 GB, or leave it empty for no limit.";

function message(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong.";
}

/** A labelled input for the dialogs below. */
function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** A dialog with one form: shows the error a submit resolves with, closes when it resolves `null`. */
function FormDialog({
  title,
  description,
  submitLabel,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  description?: string;
  submitLabel: string;
  onSubmit: () => Promise<string | null>;
  onClose: () => void;
  children: ReactNode;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const failure = await onSubmit();
    setBusy(false);
    if (failure) setError(failure);
    else onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form className="grid gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          {children}
          <FormError message={error} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Runs a request and returns its error message, or `null` on success. */
async function attempt(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (err) {
    return message(err);
  }
}

function CreateDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [limit, setLimit] = useState("");
  const [admin, setAdmin] = useState(false);
  const adminId = useId();

  return (
    <FormDialog
      title="New account"
      description="People cannot sign up themselves. Give them their username and password; they can change the password in Settings."
      submitLabel="Create account"
      onClose={onClose}
      onSubmit={async () => {
        const quota = parseSize(limit);
        if (quota === undefined) return LIMIT_INVALID;
        const failure = await attempt(() =>
          api.post("/admin/users", { username, password, role: admin ? "admin" : "user", quota_bytes: quota }),
        );
        if (!failure) onDone();
        return failure;
      }}
    >
      <Field label="Username" hint="Lowercase letters, digits, '.', '_' or '-'. It cannot be changed later.">
        {(id) => <Input id={id} autoFocus autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} />}
      </Field>
      <Field label="Password" hint="At least 10 characters.">
        {(id) => <Input id={id} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
      </Field>
      <Field label="Storage limit (optional)" hint={LIMIT_HINT}>
        {(id) => <Input id={id} placeholder="No limit" value={limit} onChange={(e) => setLimit(e.target.value)} />}
      </Field>
      <div className="flex items-center gap-2">
        <input id={adminId} type="checkbox" className="size-4 accent-primary" checked={admin} onChange={(e) => setAdmin(e.target.checked)} />
        <Label htmlFor={adminId}>Administrator</Label>
        <span className="text-xs text-muted-foreground">Can manage accounts, but never sees other people’s files.</span>
      </div>
    </FormDialog>
  );
}

function LimitDialog({ account, onClose, onDone }: { account: Account; onClose: () => void; onDone: () => void }) {
  const [limit, setLimit] = useState(account.quota_bytes ? formatBytes(account.quota_bytes) : "");
  return (
    <FormDialog
      title={`Storage limit for ${account.username}`}
      description={`${formatBytes(account.used_bytes)} in use, including the trash. A lower limit keeps every file but refuses new uploads.`}
      submitLabel="Save"
      onClose={onClose}
      onSubmit={async () => {
        const quota = parseSize(limit);
        if (quota === undefined) return LIMIT_INVALID;
        const failure = await attempt(() => api.patch(`/admin/users/${account.id}`, { quota_bytes: quota }));
        if (!failure) onDone();
        return failure;
      }}
    >
      <Field label="Storage limit" hint={LIMIT_HINT}>
        {(id) => <Input id={id} autoFocus placeholder="No limit" value={limit} onChange={(e) => setLimit(e.target.value)} />}
      </Field>
    </FormDialog>
  );
}

function PasswordDialog({ account, onClose, onDone }: { account: Account; onClose: () => void; onDone: () => void }) {
  const [password, setPassword] = useState("");
  return (
    <FormDialog
      title={`Reset password for ${account.username}`}
      description="They are signed out everywhere in the browser. Their app passwords keep working; revoke those in their Settings if a device was lost."
      submitLabel="Reset password"
      onClose={onClose}
      onSubmit={async () => {
        const failure = await attempt(() => api.post(`/admin/users/${account.id}/password`, { new_password: password }));
        if (!failure) onDone();
        return failure;
      }}
    >
      <Field label="New password" hint="At least 10 characters.">
        {(id) => <Input id={id} type="password" autoFocus autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
      </Field>
    </FormDialog>
  );
}

function DeleteDialog({ account, onClose, onDone }: { account: Account; onClose: () => void; onDone: () => void }) {
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();

  async function remove() {
    setBusy(true);
    const failure = await attempt(() => api.delete(`/admin/users/${account.id}`, { confirm_username: typed }));
    setBusy(false);
    if (failure) {
      setError(failure);
    } else {
      onDone();
      onClose();
    }
  }

  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {account.username}?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently deletes {account.username}’s account with all their files, app passwords and trash ({formatBytes(account.used_bytes)}). It
            cannot be undone. To keep the files, disable the account instead.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor={id}>Type {account.username} to confirm</Label>
          <Input id={id} autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </div>
        <FormError message={error} />
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button variant="destructive" disabled={busy || typed !== account.username} onClick={remove}>
            Delete account
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function Usage({ account }: { account: Account }) {
  const used = formatBytes(account.used_bytes);
  if (!account.quota_bytes) {
    return (
      <span>
        {used} <span className="text-muted-foreground">· No limit</span>
      </span>
    );
  }
  const pct = Math.min(100, (account.used_bytes / account.quota_bytes) * 100);
  return (
    <div className="grid min-w-32 gap-1">
      <span>
        {used} of {formatBytes(account.quota_bytes)}
      </span>
      <Progress value={pct} aria-label={`${account.username}: ${Math.round(pct)}% of the limit used`} className={pct >= 90 ? "[&>*]:bg-destructive" : ""} />
    </div>
  );
}

/** Account administration (Story 3, FR-013–FR-016). Only admins reach this page. */
export function Admin() {
  const { me, refresh: refreshMe } = useAuth();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api
      .get<Account[]>("/admin/users")
      .then((list) => {
        if (!cancelled) setAccounts(list);
      })
      .catch((err) => {
        if (!cancelled) setError(message(err));
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  const reload = () => setVersion((v) => v + 1);

  async function change(account: Account, body: Partial<Pick<Account, "enabled" | "role">>, done: string) {
    setError(null);
    setStatus(null);
    try {
      await api.patch(`/admin/users/${account.id}`, body);
      setStatus(done);
      if (account.id === me?.id) await refreshMe();
    } catch (err) {
      setError(message(err));
    }
    reload();
  }

  const close = () => setOpen(null);

  return (
    <div className="grid max-w-5xl gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold">
            <Users className="size-5" aria-hidden /> Users
          </h1>
          <p className="text-sm text-muted-foreground">Accounts on this server. Usage includes each person’s trash.</p>
        </div>
        <Button size="sm" onClick={() => setOpen({ kind: "create" })}>
          <Plus aria-hidden /> New account
        </Button>
      </div>

      {error && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {status && (
        <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm">
          {status}
        </p>
      )}

      {accounts === null ? (
        !error && <p className="text-sm text-muted-foreground">Loading…</p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr className="border-b">
                <th className="px-3 py-2 font-medium">Username</th>
                <th className="px-3 py-2 font-medium">Role</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Storage</th>
                <th className="px-3 py-2 font-medium">Created</th>
                <th className="px-3 py-2">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.id} className="border-b border-border/50 align-middle last:border-0">
                  <td className="px-3 py-2 font-medium">
                    {a.username}
                    {a.id === me?.id && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(you)</span>}
                  </td>
                  <td className="px-3 py-2">{a.role === "admin" ? "Admin" : "User"}</td>
                  <td className="px-3 py-2">
                    {a.enabled ? (
                      <span className="text-muted-foreground">Active</span>
                    ) : (
                      <span className="rounded-md bg-destructive/10 px-1.5 py-0.5 text-xs font-medium text-destructive">Disabled</span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <Usage account={a} />
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{formatDate(a.created_at)}</td>
                  <td className="px-3 py-2 text-right">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${a.username}`}>
                          <MoreHorizontal aria-hidden />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setOpen({ kind: "limit", account: a })}>Edit storage limit</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setOpen({ kind: "password", account: a })}>Reset password</DropdownMenuItem>
                        {a.role === "admin" ? (
                          <DropdownMenuItem onSelect={() => void change(a, { role: "user" }, `${a.username} is no longer an administrator.`)}>
                            Remove admin role
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem onSelect={() => void change(a, { role: "admin" }, `${a.username} is now an administrator.`)}>
                            Make admin
                          </DropdownMenuItem>
                        )}
                        {a.enabled ? (
                          <DropdownMenuItem
                            onSelect={() => void change(a, { enabled: false }, `${a.username} is disabled and was signed out everywhere. Their files are kept.`)}
                          >
                            Disable
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem onSelect={() => void change(a, { enabled: true }, `${a.username} can sign in again.`)}>Enable</DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onSelect={() => setOpen({ kind: "delete", account: a })}>
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {open?.kind === "create" && (
        <CreateDialog
          onClose={close}
          onDone={() => {
            setStatus(null);
            reload();
          }}
        />
      )}
      {open?.kind === "limit" && <LimitDialog account={open.account} onClose={close} onDone={reload} />}
      {open?.kind === "password" && (
        <PasswordDialog
          account={open.account}
          onClose={close}
          onDone={() => setStatus(`Password reset. ${open.account.username} was signed out of every browser session.`)}
        />
      )}
      {open?.kind === "delete" && (
        <DeleteDialog
          account={open.account}
          onClose={close}
          onDone={() => {
            setStatus(`${open.account.username} and all their files were deleted.`);
            reload();
          }}
        />
      )}
    </div>
  );
}

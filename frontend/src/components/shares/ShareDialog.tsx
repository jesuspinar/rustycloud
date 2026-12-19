import { Link2, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { ApiError, api } from "@/api/client";
import type { Share, SharesList } from "@/api/types";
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
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatDate } from "@/lib/format";
import { STATE_LABEL, expiryText } from "@/lib/shares";
import { CopyField } from "./CopyField";
import { ShareSettings } from "./ShareSettings";

/** The item a dialog shares. */
export interface ShareItem {
  name: string;
  path: string;
  kind: "file" | "folder";
}

function message(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong.";
}

/** A small label for a link's state or limits. */
export function Badge({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "ok" | "warn" }) {
  const tones = {
    muted: "bg-muted text-muted-foreground",
    ok: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100",
    warn: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100",
  };
  return <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

/** State, expiry and limits of a link, as badges and text. */
export function ShareFacts({ share }: { share: Share }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <Badge tone={share.state === "active" ? "ok" : "warn"}>{STATE_LABEL[share.state]}</Badge>
      <span>{expiryText(share.expires_at)}</span>
      {share.has_password && <Badge>Password</Badge>}
      {share.allow_upload && <Badge>Uploads allowed</Badge>}
    </div>
  );
}

/** Asks before revoking a link (contract §8). */
export function RevokeButton({ onRevoke }: { onRevoke: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button variant="ghost" size="sm" className="text-destructive" onClick={() => setAsking(true)}>
        Revoke
      </Button>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke this link?</AlertDialogTitle>
            <AlertDialogDescription>Anyone using it will lose access right away.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void onRevoke()}>
              Revoke
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/**
 * The links of one file or folder (spec 008 contract §8): create, copy, change and revoke.
 * `onChanged` runs after any change, so the file list can refresh its "Shared" marks.
 */
export function ShareDialog({ item, onClose, onChanged }: { item: ShareItem; onClose: () => void; onChanged?: () => void }) {
  const [shares, setShares] = useState<Share[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.get<SharesList>("/shares").then(
      (list) => !cancelled && setShares(list.shares.filter((s) => s.path === item.path).reverse()),
      (err: unknown) => !cancelled && setError(message(err)),
    );
    return () => {
      cancelled = true;
    };
  }, [item.path]);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const created = await api.post<Share>("/shares", { path: item.path });
      setShares((s) => [...(s ?? []), created]);
      onChanged?.();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(share: Share) {
    setError(null);
    try {
      await api.delete(`/shares/${share.id}`);
      setShares((s) => (s ?? []).filter((x) => x.id !== share.id));
      onChanged?.();
    } catch (err) {
      setError(message(err));
    }
  }

  function updated(share: Share) {
    setShares((s) => (s ?? []).map((x) => (x.id === share.id ? share : x)));
    onChanged?.();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="break-all">Share “{item.name}”</DialogTitle>
          <DialogDescription>Anyone with a link can open this {item.kind} without signing in.</DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {shares === null ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : shares.length === 0 ? (
          <Button onClick={() => void create()} disabled={busy} className="justify-self-start">
            <Link2 aria-hidden /> Create link
          </Button>
        ) : (
          <ul className="grid gap-3">
            {shares.map((share) => (
              <li key={share.id} className="grid gap-2 rounded-md border p-3">
                <CopyField url={share.url} />
                <ShareFacts share={share} />
                <p className="text-xs text-muted-foreground">
                  Created {formatDate(share.created_at)} · {share.last_opened_at ? `Last opened ${formatDate(share.last_opened_at)}` : "Never opened"}
                </p>
                <div className="flex flex-wrap gap-1">
                  <Button variant="ghost" size="sm" aria-expanded={editing === share.id} onClick={() => setEditing(editing === share.id ? null : share.id)}>
                    Edit
                  </Button>
                  <RevokeButton onRevoke={() => revoke(share)} />
                </div>
                {editing === share.id && <ShareSettings share={share} onSaved={updated} />}
              </li>
            ))}
          </ul>
        )}
        {shares !== null && shares.length > 0 && (
          <Button variant="outline" onClick={() => void create()} disabled={busy} className="justify-self-start">
            <Plus aria-hidden /> Create another link
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}

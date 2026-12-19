import { Check, Copy, FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ApiError, api } from "@/api/client";
import type { Share, SharesList } from "@/api/types";
import { ShareDialog, ShareFacts, RevokeButton } from "@/components/shares/ShareDialog";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { formatDate, parentPath } from "@/lib/format";
import { folderRoute } from "@/lib/routes";
import { copyText, shareAddress } from "@/lib/shares";

function message(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong.";
}

function CopyButton({ share }: { share: Share }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button variant="ghost" size="sm" aria-label="Copy link" onClick={async () => setCopied(await copyText(shareAddress(share.url)))}>
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
    </Button>
  );
}

/** The actions of one link (contract §8). */
function Actions({ share, onEdit, onRevoke }: { share: Share; onEdit: () => void; onRevoke: () => Promise<void> }) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      <CopyButton share={share} />
      <Button asChild variant="ghost" size="sm">
        <Link to={folderRoute(parentPath(share.path))} aria-label="Go to item">
          <FolderOpen aria-hidden /> Go to item
        </Link>
      </Button>
      <Button variant="ghost" size="sm" onClick={onEdit}>
        Edit
      </Button>
      <RevokeButton onRevoke={onRevoke} />
    </div>
  );
}

/**
 * Every link the signed-in person created (spec 008 Story 2): what it points to, when it was
 * created and last opened, its state and limits, and Copy, Go to item, Edit and Revoke.
 */
export function SharedLinks() {
  const narrow = useIsMobile();
  const [list, setList] = useState<SharesList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Share | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api.get<SharesList>("/shares").then(
      (l) => !cancelled && setList(l),
      (err: unknown) => !cancelled && setError(message(err)),
    );
    return () => {
      cancelled = true;
    };
  }, [version]);

  async function revoke(share: Share) {
    setError(null);
    try {
      await api.delete(`/shares/${share.id}`);
      setList((l) => (l ? { ...l, shares: l.shares.filter((s) => s.id !== share.id) } : l));
    } catch (err) {
      setError(message(err));
    }
  }

  const shares = list?.shares ?? [];
  const opened = (s: Share) => (s.last_opened_at ? formatDate(s.last_opened_at) : "Never");

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <h1 className="text-lg font-semibold">Shared links</h1>
      {list && !list.sharing_enabled && (
        <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-50">
          Public links are turned off on this server. Existing links don't work until the administrator turns them back on.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {list === null ? (
        !error && <p className="text-sm text-muted-foreground">Loading…</p>
      ) : shares.length === 0 ? (
        <p className="rounded-md border p-8 text-center text-sm text-muted-foreground">You haven't shared anything yet.</p>
      ) : narrow ? (
        <ul className="grid gap-3">
          {shares.map((s) => (
            <li key={s.id} className="grid gap-1.5 rounded-md border p-3 text-sm">
              <div className="break-all font-medium">{s.name}</div>
              <div className="break-all text-xs text-muted-foreground">in {parentPath(s.path)}</div>
              <ShareFacts share={s} />
              <div className="text-xs text-muted-foreground">
                Created {formatDate(s.created_at)} · Last opened {opened(s)}
              </div>
              <Actions share={s} onEdit={() => setEditing(s)} onRevoke={() => revoke(s)} />
            </li>
          ))}
        </ul>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="border-b text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Item</th>
                <th className="px-3 py-2 font-medium">Created</th>
                <th className="px-3 py-2 font-medium">Last opened</th>
                <th className="px-3 py-2 font-medium">State and limits</th>
                <th className="px-3 py-2 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shares.map((s) => (
                <tr key={s.id} className="border-b last:border-0 align-top">
                  <td className="px-3 py-2">
                    <div className="break-all font-medium">{s.name}</div>
                    <div className="break-all text-xs text-muted-foreground">{parentPath(s.path)}</div>
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{formatDate(s.created_at)}</td>
                  <td className="px-3 py-2 text-muted-foreground">{opened(s)}</td>
                  <td className="px-3 py-2">
                    <ShareFacts share={s} />
                  </td>
                  <td className="px-3 py-2">
                    <Actions share={s} onEdit={() => setEditing(s)} onRevoke={() => revoke(s)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <ShareDialog
          item={{ name: editing.name, path: editing.path, kind: editing.kind }}
          onClose={() => {
            setEditing(null);
            setVersion((v) => v + 1);
          }}
        />
      )}
    </div>
  );
}

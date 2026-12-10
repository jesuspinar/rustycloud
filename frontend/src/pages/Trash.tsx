import { File, Folder, RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { ApiError, api } from "@/api/client";
import type { Entry, TrashEntry } from "@/api/types";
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
import { useIsMobile } from "@/hooks/use-mobile";
import { formatBytes, formatDate, parentPath } from "@/lib/format";
import { folderRoute } from "@/lib/routes";

type Confirm = { kind: "delete"; entry: TrashEntry } | { kind: "empty" };

function message(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong.";
}

/** Deleted items, kept for 30 days: restore, delete permanently, or empty the trash (FR-007). */
export function Trash() {
  const { refresh: refreshMe } = useAuth();
  const narrow = useIsMobile();
  const [entries, setEntries] = useState<TrashEntry[] | null>(null);
  const [status, setStatus] = useState<{ text: string; restored?: Entry } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api
      .get<TrashEntry[]>("/trash")
      .then((list) => {
        if (!cancelled) setEntries(list);
      })
      .catch((err) => {
        if (!cancelled) setError(message(err));
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  const changed = useCallback(() => {
    setVersion((v) => v + 1);
    void refreshMe();
  }, [refreshMe]);

  async function restore(entry: TrashEntry) {
    setError(null);
    try {
      const restored = await api.post<Entry>(`/trash/${entry.id}/restore`);
      setStatus({ text: `Restored “${entry.name}” to ${restored.path}.`, restored });
    } catch (err) {
      setError(message(err));
    }
    changed();
  }

  async function confirmed(c: Confirm) {
    setError(null);
    try {
      if (c.kind === "delete") {
        await api.delete(`/trash/${c.entry.id}`);
        setStatus({ text: `Deleted “${c.entry.name}” permanently.` });
      } else {
        await api.delete("/trash");
        setStatus({ text: "The trash is empty." });
      }
    } catch (err) {
      setError(message(err));
    }
    changed();
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">Trash</h1>
          <p className="text-sm text-muted-foreground">Items are deleted permanently 30 days after they were moved here. They count toward your storage until then.</p>
        </div>
        <Button variant="destructive" size="sm" disabled={!entries?.length} onClick={() => setConfirm({ kind: "empty" })}>
          <Trash2 aria-hidden /> Empty trash
        </Button>
      </div>

      {status && (
        <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm">
          {status.text}{" "}
          {status.restored && (
            <Link className="underline" to={folderRoute(parentPath(status.restored.path))}>
              Show in folder
            </Link>
          )}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {entries === null ? (
        <p className="p-8 text-sm text-muted-foreground">Loading…</p>
      ) : entries.length === 0 ? (
        <p className="rounded-md border p-8 text-center text-sm text-muted-foreground">The trash is empty.</p>
      ) : narrow ? (
        <ul aria-label="Trash" className="min-h-0 overflow-auto rounded-md border">
          {entries.map((e) => {
            const Icon = e.kind === "folder" ? Folder : File;
            return (
              <li key={e.id} className="flex items-center gap-3 border-b border-border/50 py-2 pr-1 pl-3 last:border-0">
                <Icon className="size-6 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="text-base break-all" title={e.name}>
                    {e.name}
                  </div>
                  <div className="truncate text-sm text-muted-foreground" title={e.original_path}>
                    {parentPath(e.original_path)}
                  </div>
                  <div className="text-sm text-muted-foreground">Deleted permanently {formatDate(e.expires_at)}</div>
                </div>
                <Button variant="ghost" size="icon" className="size-11" onClick={() => void restore(e)} aria-label={`Restore ${e.name}`}>
                  <RotateCcw aria-hidden />
                </Button>
                <Button variant="ghost" size="icon" className="size-11" onClick={() => setConfirm({ kind: "delete", entry: e })} aria-label={`Delete ${e.name} permanently`}>
                  <Trash2 aria-hidden />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="min-h-0 overflow-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-background text-left text-xs text-muted-foreground">
              <tr className="border-b">
                <th className="px-3 py-2 font-medium">Name</th>
                <th className="px-3 py-2 font-medium">Original location</th>
                <th className="px-3 py-2 text-right font-medium">Size</th>
                <th className="px-3 py-2 font-medium">Deleted</th>
                <th className="px-3 py-2 font-medium">Deleted permanently</th>
                <th className="px-3 py-2">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => {
                const Icon = e.kind === "folder" ? Folder : File;
                return (
                  <tr key={e.id} className="border-b border-border/50">
                    <td className="px-3 py-2">
                      <span className="flex min-w-0 items-center gap-2">
                        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="truncate">{e.name}</span>
                      </span>
                    </td>
                    <td className="max-w-60 truncate px-3 py-2 text-muted-foreground" title={e.original_path}>
                      {parentPath(e.original_path)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{formatBytes(e.size)}</td>
                    <td className="px-3 py-2 text-muted-foreground">{formatDate(e.deleted_at)}</td>
                    <td className="px-3 py-2 text-muted-foreground">{formatDate(e.expires_at)}</td>
                    <td className="px-3 py-2">
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="sm" onClick={() => void restore(e)} aria-label={`Restore ${e.name}`}>
                          <RotateCcw aria-hidden /> Restore
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => setConfirm({ kind: "delete", entry: e })} aria-label={`Delete ${e.name} permanently`}>
                          <Trash2 aria-hidden /> Delete
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.kind === "empty" ? "Empty the trash?" : `Delete “${confirm?.kind === "delete" ? confirm.entry.name : ""}” permanently?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "empty"
                ? `All ${entries?.length ?? 0} items in the trash will be deleted permanently. This cannot be undone.`
                : "It will be deleted permanently. This cannot be undone."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (confirm) void confirmed(confirm);
                setConfirm(null);
              }}
            >
              Delete permanently
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

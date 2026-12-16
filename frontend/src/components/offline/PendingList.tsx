import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { ConfirmDiscardPending } from "@/components/editor/EditorMessage";
import { Button } from "@/components/ui/button";
import { formatRelative } from "@/lib/format";
import { editorRoute } from "@/lib/routes";
import { useOfflineAccount, usePendingSaves } from "@/offline/hooks";
import type { PendingSave } from "@/offline/store";
import { discardPending, downloadPending, replacePending, saveAsCopyPending } from "@/offline/resolve";
import { cn } from "@/lib/utils";

/** What a row says about why its save is still on the device (contract §5 "Pending list"). */
function reasonText(p: PendingSave): string {
  if (p.status === "conflict") {
    if (p.conflict === "changed") return "Changed somewhere else after you edited it";
    if (p.conflict === "deleted") return "Deleted or moved somewhere else";
    return "Its folder no longer exists";
  }
  switch (p.reason) {
    case "sign-in":
      return "Sign in again to upload";
    case "storage-limit":
      return `${p.message ? `${p.message} ` : ""}Free some space, it will upload automatically.`;
    case "disk-full":
      return "The server is out of disk space.";
    case "error":
      return p.message ?? "The server refused the upload.";
    default:
      return "Waiting for a connection";
  }
}

/** The rows of the pending list (contract §5 "Pending list"), loaded when the list is first opened. */
export default function PendingList({ onOpened }: { onOpened: () => void }) {
  const pending = usePendingSaves();
  return (
    <ul className="flex min-h-0 flex-col gap-2 overflow-auto px-4">
      {pending.map((p) => (
        <PendingRow key={p.path} save={p} onOpened={onOpened} />
      ))}
    </ul>
  );
}

function PendingRow({ save, onOpened }: { save: PendingSave; onOpened: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  const account = useOfflineAccount();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (action: (account: string, path: string) => Promise<unknown>) => {
    if (account === null) return;
    setBusy(true);
    try {
      await action(account, save.path);
    } finally {
      setBusy(false);
    }
  };
  const conflict = save.status === "conflict";
  const action = (label: string, onClick: () => void, variant: "default" | "outline" | "ghost" = "outline") => (
    <Button size="sm" variant={variant} className="min-h-11 sm:min-h-8" disabled={busy} onClick={onClick}>
      {label}
    </Button>
  );
  return (
    <li className={cn("flex flex-col gap-1.5 rounded-lg border p-3", conflict && "border-destructive/40")}>
      <h3 className="truncate font-medium" title={save.name}>
        {save.name}
      </h3>
      <p className="truncate text-xs text-muted-foreground">
        in {save.dir} · Saved {formatRelative(save.savedAt)}
      </p>
      <p className={cn("text-sm", conflict ? "text-destructive" : "text-muted-foreground")}>
        {reasonText(save)}
        {save.reason === "sign-in" && !conflict && (
          <>
            {" "}
            <a className="inline-flex items-center gap-1 underline underline-offset-2" href={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} target="_blank" rel="noopener">
              Sign in <ExternalLink aria-hidden className="size-3" />
            </a>
          </>
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        {conflict && save.conflict !== "folder-gone" && action("Save as copy", () => void run(saveAsCopyPending), "default")}
        {conflict && save.conflict === "changed" && action("Replace", () => void run(replacePending))}
        {action("Open", () => {
          onOpened();
          navigate(editorRoute(save.dir, save.name));
        })}
        {action("Download", () => void run(downloadPending))}
        {action("Discard…", () => setConfirm(true), "ghost")}
      </div>
      {confirm && (
        <ConfirmDiscardPending
          name={save.name}
          onKeep={() => setConfirm(false)}
          onDiscard={() => {
            setConfirm(false);
            void run(discardPending);
          }}
        />
      )}
    </li>
  );
}

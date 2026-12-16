import { useRef, type ReactNode } from "react";
import { Download, ExternalLink, FileWarning, RotateCw, TriangleAlert, X } from "lucide-react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogAction,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { ConflictKind, SaveErrorReason, Unavailable } from "@/hooks/use-text-document";

const UNAVAILABLE: Record<Unavailable, string> = {
  "not-text": "This file can't be edited here. It isn't plain UTF-8 text.",
  gone: "This file is no longer available.",
  "too-large": "This file is too large to edit here (over 5 MB). Download it to edit it on your device.",
  failed: "The file couldn't be loaded.",
};

/** Shown in place of the text when the file cannot be edited (contract §4 "unavailable"). */
export function EditorUnavailable({
  reason,
  message,
  onDownload,
  onRetry,
  onClose,
}: {
  reason: Unavailable;
  message?: string;
  onDownload?: () => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  const canDownload = onDownload && (reason === "not-text" || reason === "too-large" || reason === "failed");
  return (
    <div className="flex h-full w-full items-center justify-center p-6">
      <div role="alert" className="flex max-w-sm flex-col items-center gap-4 rounded-xl bg-popover p-6 text-center text-sm text-popover-foreground ring-1 ring-foreground/10">
        <span className="text-muted-foreground [&_svg]:size-8" aria-hidden>
          <FileWarning />
        </span>
        <p>
          {UNAVAILABLE[reason]}
          {reason === "failed" && message ? ` ${message}` : null}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          {reason === "failed" && (
            <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={onRetry}>
              <RotateCw aria-hidden /> Try again
            </Button>
          )}
          {canDownload && (
            <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={onDownload}>
              <Download aria-hidden /> Download
            </Button>
          )}
          <Button variant="ghost" className="min-h-11 sm:min-h-9" onClick={onClose}>
            <X aria-hidden /> Close
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * A message above the text that leaves it editable: save errors and conflicts (contract §4).
 * `role="alert"` so the outcome of a save is announced.
 */
export function EditorBanner({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div role="alert" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-foreground">
      <TriangleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
      <p className="min-w-0 flex-1">{children}</p>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

/** "Discard unsaved changes?" (contract §4 "confirm-discard"). Keep editing has focus first. */
export function ConfirmDiscard({ name, onKeep, onDiscard }: { name: string; onKeep: () => void; onDiscard: () => void }) {
  // Radix closes the dialog after either button; only a close that is not Discard means Keep.
  const discarding = useRef(false);
  return (
    <AlertDialog open onOpenChange={(open) => !open && !discarding.current && onKeep()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard unsaved changes to {name}?</AlertDialogTitle>
          <AlertDialogDescription>Your changes have not been saved and will be lost.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              discarding.current = true;
              onDiscard();
            }}
          >
            Discard
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const CONFLICT: Record<ConflictKind, (name: string) => string> = {
  changed: (name) => `${name} was changed somewhere else after you opened it. Your text has not been saved.`,
  deleted: (name) => `${name} was deleted or moved somewhere else. Your text has not been saved.`,
  "folder-gone": () => "The folder this file was in no longer exists. Your text has not been saved.",
};

/**
 * A save was refused because the stored file changed, vanished or lost its folder
 * (spec 006 FR-015–FR-017, contract §4 "conflict"). The text stays editable underneath.
 */
export function ConflictBanner({
  kind,
  name,
  busy,
  onSaveAsCopy,
  onReplace,
  onDiscardAndReload,
  onCopyText,
}: {
  kind: ConflictKind;
  name: string;
  busy: boolean;
  onSaveAsCopy: () => void;
  onReplace: () => void;
  onDiscardAndReload: () => void;
  onCopyText: () => void;
}) {
  const action = (label: string, onClick: () => void, variant: "default" | "outline" = "outline") => (
    <Button size="sm" variant={variant} className="min-h-11 sm:min-h-8" disabled={busy} onClick={onClick}>
      {label}
    </Button>
  );
  return (
    <EditorBanner
      actions={
        <>
          {kind !== "folder-gone" && action("Save as copy", onSaveAsCopy, "default")}
          {kind === "changed" && action("Replace", onReplace)}
          {kind === "changed" && action("Discard and reload", onDiscardAndReload)}
          {kind !== "changed" && action("Copy text", onCopyText)}
        </>
      }
    >
      {CONFLICT[kind](name)}
    </EditorBanner>
  );
}

/** A save failed (contract §4 "save-error"). Signing in again happens in a new tab (research R8). */
export function SaveErrorBanner({ reason, message, signInHref }: { reason: SaveErrorReason; message: string; signInHref: string }) {
  const needsSignIn = reason === "signed-out" || reason === "other-account";
  return (
    <EditorBanner
      actions={
        needsSignIn && (
          <Button asChild size="sm" variant="outline" className="min-h-11 sm:min-h-8">
            <a href={signInHref} target="_blank" rel="noopener">
              Sign in again <ExternalLink aria-hidden />
            </a>
          </Button>
        )
      }
    >
      {message}
    </EditorBanner>
  );
}

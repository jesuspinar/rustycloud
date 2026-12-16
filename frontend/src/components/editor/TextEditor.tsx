import { Suspense, useCallback, useDeferredValue, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { CloudUpload, Columns2, Download, Eye, Pencil, Save, X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import type { Entry } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { LoadBoundary, LoadFailed } from "@/components/LoadBoundary";
import { Button } from "@/components/ui/button";
import { useEditorHistory } from "@/hooks/use-editor-history";
import { useIsMobile } from "@/hooks/use-mobile";
import { useTextDocument } from "@/hooks/use-text-document";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { useVisualViewportHeight } from "@/hooks/use-visual-viewport";
import { lazyRetry } from "@/lib/lazy-retry";
import { cn } from "@/lib/utils";
import { isMarkdown } from "@/lib/editable";
import { formatRelative } from "@/lib/format";
import { folderRoute } from "@/lib/routes";
import { downloadText } from "@/offline/download";
import { env } from "@/offline/env";
import { useConnection, usePendingSave, useRunPass } from "@/offline/hooks";
import { PENDING_REASON } from "@/offline/reasons";
import { getMeta, setMeta } from "@/offline/store";
import { discardPending, downloadPending, replacePending, saveAsCopyPending } from "@/offline/resolve";
import {
  ConfirmDiscard,
  ConfirmDiscardPending,
  ConflictBanner,
  EditorUnavailable,
  LocalConflictBanner,
  OfflineNotice,
  PendingConflictBanner,
  SaveErrorBanner,
} from "./EditorMessage";

export interface TextEditorProps {
  /** The requested file name (`?edit=`), shown even when the file is not available. */
  name: string;
  /** The file from the folder listing, or `null` when the name matches no text file there. */
  entry: Entry | null;
  /** The folder the file is in. */
  dir: string;
  onClose: () => void;
  onDownload: (entry: Entry) => void;
  /** A save landed: the page reloads its listing (FR-010). */
  onSaved: () => void;
  /**
   * After Save as copy, the editor edits the copy: the page shows its address instead
   * (replacing the history entry) and reloads its listing (research R6).
   */
  onSwitchFile?: (name: string) => void;
  /** Spec 007: the file is unknown because the page is offline, not because it is gone. */
  offline?: boolean;
}

// The Markdown parser is only downloaded when Preview is first chosen (research R9).
const MarkdownPreview = lazyRetry(() => import("./MarkdownPreview"));

/** data-model.md "Preview mode". */
type Mode = "edit" | "preview" | "split";

/** How long "Saved" stays in the toolbar. */
const SAVED_FLASH_MS = 3000;
/** How long after typing stops the text is compared with the saved text again (research R4). */
const DIRTY_RECHECK_MS = 300;

/** Shortens a long name in the middle, so the extension stays visible on narrow screens. */
function middleTruncate(name: string, max: number): string {
  if (name.length <= max) return name;
  const keep = max - 1;
  const tail = Math.ceil(keep / 2);
  return `${name.slice(0, keep - tail)}…${name.slice(name.length - tail)}`;
}

/**
 * The full-screen text editor (spec 006 Story 1, contract §3): a modal dialog with a toolbar and
 * a plain, uncontrolled text field. Nothing is written until Save or Ctrl/Cmd+S; Close, Esc and
 * Back ask first when there are unsaved changes, and reloading or leaving the page shows the
 * browser's prompt (FR-009, FR-013).
 */
export function TextEditor({ name, entry, dir, onClose, onDownload, onSaved, onSwitchFile, offline = false }: TextEditorProps) {
  const narrow = useIsMobile();
  const height = useVisualViewportHeight();
  const { me, status: authStatus } = useAuth();
  const owner = me ? { id: me.id, username: me.username } : null;
  const connection = useConnection();
  const runPass = useRunPass();
  const dirtyRef = useRef(false);
  const [notice, setNotice] = useState(false);
  const noticeShown = useRef(false);
  const { state, doc, save, replace, saveAsCopy, discardAndReload, account, commit, setState } = useTextDocument({
    entry,
    dir,
    owner,
    onSaved,
    ready: authStatus !== "loading",
    isDirty: () => dirtyRef.current,
    onPendingUploaded: () => uploadedRef.current(),
    onPending: () => runPass(),
    missingReason: offline ? "not-offline" : "gone",
  });
  const pendingRecord = usePendingSave(doc?.source === "pending" ? doc.path : null);

  // The entry as first opened, so Download keeps working if the listing cannot be refreshed.
  const [firstEntry] = useState(entry);
  const fileEntry = entry ?? firstEntry;

  const textRef = useRef<HTMLTextAreaElement>(null);
  const statusId = useId();
  const [dirty, setDirtyState] = useState(false);
  const setDirty = useCallback((value: boolean) => {
    dirtyRef.current = value;
    setDirtyState(value);
  }, []);
  const [confirm, setConfirm] = useState<{ afterBack: boolean } | null>(null);
  // A conflict choice for a pending save is in flight (spec 007 Story 2).
  const [resolving, setResolving] = useState(false);
  const [confirmPendingDiscard, setConfirmPendingDiscard] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const recheck = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flash = useRef<ReturnType<typeof setTimeout> | null>(null);
  const baselineRef = useRef<string | null>(null);

  // Preview (Story 4): .md files only; side by side only on wide screens (data-model.md
  // "Preview mode", "Editable file.markdown"). Adjusted while rendering, not in an effect.
  const markdown = isMarkdown(name);
  const [mode, setMode] = useState<Mode>("edit");
  if ((mode === "split" && (narrow || !markdown)) || (mode === "preview" && !markdown)) setMode("edit");
  const [previewText, setPreviewText] = useState("");
  const shownPreview = useDeferredValue(previewText);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    baselineRef.current = doc?.baseline ?? null;
  }, [doc]);

  useEffect(
    () => () => {
      if (recheck.current) clearTimeout(recheck.current);
      if (flash.current) clearTimeout(flash.current);
      if (previewTimer.current) clearTimeout(previewTimer.current);
    },
    [],
  );

  useUnsavedGuard(dirty);

  const history = useEditorHistory(() => {
    // Back popped the guard entry (research R7).
    if (dirtyRef.current) setConfirm({ afterBack: true });
    else onClose();
  });

  // Focus the text, caret at the start, whenever a version of the file has been loaded.
  const generation = doc?.generation ?? 0;
  useEffect(() => {
    const el = textRef.current;
    if (!el || generation === 0) return;
    el.focus();
    el.setSelectionRange(0, 0);
    el.scrollTop = 0;
  }, [generation]);

  // Runs on every keystroke, so it changes no state after the first one: a re-render makes
  // React compare the text field's defaultValue with the DOM, which reads the whole text
  // (SC-003, research R4).
  function onInput() {
    if (!dirtyRef.current) setDirty(true);
    if (savedFlash) setSavedFlash(false);
    if (mode === "split") {
      // Typing never waits for the parser: the preview follows after a pause, longer for long
      // texts (research R9). The length is the loaded text's, so the text is not read here.
      if (previewTimer.current) clearTimeout(previewTimer.current);
      const length = baselineRef.current?.length ?? 0;
      previewTimer.current = setTimeout(() => setPreviewText(textRef.current?.value ?? ""), 200 + Math.floor(length / 10_000));
    }
    if (recheck.current) clearTimeout(recheck.current);
    recheck.current = setTimeout(() => {
      const el = textRef.current;
      if (el && baselineRef.current !== null) setDirty(el.value !== baselineRef.current);
    }, DIRTY_RECHECK_MS);
  }

  // A request is in flight: the text is read-only so a save never races edits (data-model.md
  // "Editor state").
  const saving = state.status === "saving" || state.status === "saving-copy" || state.status === "checking" || resolving;

  function landed(text: string, message: string) {
    setDirty(textRef.current?.value !== text);
    setAnnouncement(message);
    setSavedFlash(true);
    if (flash.current) clearTimeout(flash.current);
    flash.current = setTimeout(() => setSavedFlash(false), SAVED_FLASH_MS);
  }

  // A pending save of this text reached the server (spec 007 FR-012): "Saved", as after a save.
  const uploadedRef = useRef(() => {});
  useEffect(() => {
    uploadedRef.current = () => {
      setAnnouncement(`${name} uploaded`);
      setSavedFlash(true);
      if (flash.current) clearTimeout(flash.current);
      flash.current = setTimeout(() => setSavedFlash(false), SAVED_FLASH_MS);
    };
  });

  /** Kept on this device: say so, and once per account and device explain what that means (FR-008). */
  async function keptOnDevice(text: string) {
    setDirty(textRef.current?.value !== text);
    setSavedFlash(false);
    setAnnouncement("Saved on this device");
    if (account === null || noticeShown.current) return;
    const seen = await getMeta(`notice:${account}`).catch(() => true);
    if (seen || noticeShown.current) return;
    noticeShown.current = true;
    setNotice(true);
    void env().persistStorage();
  }

  function dismissNotice() {
    setNotice(false);
    if (account !== null) void setMeta(`notice:${account}`, true).catch(() => undefined);
    textRef.current?.focus();
  }

  async function onSave() {
    const el = textRef.current;
    if (!el || !dirtyRef.current || saving) return;
    const text = el.value;
    const outcome = await save(text);
    if (outcome === "saved") landed(text, `Saved ${name}`);
    else if (outcome === "pending") await keptOnDevice(text);
  }

  // A pending save hit a conflict: say so once (spec 007 contract §5 "Accessibility").
  const conflictKind = state.status === "pending-conflict" ? state.kind : null;
  useEffect(() => {
    // Announcing is the effect's purpose: the live region follows the editor's state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (conflictKind !== null) setAnnouncement(`${name} needs your attention`);
  }, [conflictKind, name]);

  /** Runs a conflict choice for this file's pending save (spec 007 FR-016). */
  async function resolve<T>(action: (account: string, path: string) => Promise<T>): Promise<T | null> {
    if (account === null || !doc || resolving) return null;
    setResolving(true);
    try {
      return await action(account, doc.path);
    } finally {
      setResolving(false);
    }
  }

  async function onPendingReplace() {
    const r = await resolve(replacePending);
    if (r && !r.ok && r.reason === "offline") setAnnouncement("You're offline. Try again when you're back online.");
  }

  async function onPendingSaveAsCopy() {
    const text = doc?.baseline ?? "";
    const r = await resolve(saveAsCopyPending);
    if (!r || !r.ok || !doc) {
      if (r && !r.ok && r.reason === "offline") setAnnouncement("You're offline. Try again when you're back online.");
      return;
    }
    // The editor now edits the copy, as after spec 006's Save as copy.
    commit({ ...doc, path: r.path, etag: r.etag, baseline: text, baseRevision: 0, source: "server" });
    setState({ status: "ready" });
    landed(text, `Saved as ${r.name}`);
    history.leave(() => {
      onSwitchFile?.(r.name);
      history.rearm();
    });
  }

  async function onPendingDiscard() {
    setConfirmPendingDiscard(false);
    await resolve(discardPending);
    setDirty(false);
    onDiscardAndReload();
  }

  /** Saves the editor's text to the device's downloads, encoded like a save (spec 007 contract §5). */
  function onDownloadText() {
    const el = textRef.current;
    if (!el || !doc) return;
    downloadText(name, el.value, doc.meta);
  }

  async function onReplace() {
    const el = textRef.current;
    if (!el || saving) return;
    const text = el.value;
    if (await replace(text)) landed(text, `Saved ${name}`);
  }

  async function onSaveAsCopy() {
    const el = textRef.current;
    if (!el || saving) return;
    const text = el.value;
    const copy = await saveAsCopy(text);
    if (copy === null) return;
    landed(text, `Saved as ${copy}`);
    // Pop the guard entry first, so the page can replace the editor's own entry (research R7).
    history.leave(() => {
      onSwitchFile?.(copy);
      history.rearm();
    });
  }

  function chooseMode(next: Mode) {
    if (next !== "edit") setPreviewText(textRef.current?.value ?? "");
    setMode(next);
  }

  function onDiscardAndReload() {
    setDirty(false);
    setMode("edit");
    discardAndReload();
  }

  async function onCopyText() {
    const el = textRef.current;
    if (!el) return;
    try {
      await navigator.clipboard.writeText(el.value);
      setAnnouncement("Text copied");
    } catch {
      // No clipboard access: select everything so the person can copy it themselves.
      el.focus();
      el.select();
    }
  }

  function requestClose() {
    if (confirm) return;
    if (dirtyRef.current) setConfirm({ afterBack: false });
    else history.leave(onClose);
  }

  function keepEditing() {
    const afterBack = confirm?.afterBack ?? false;
    setConfirm(null);
    if (afterBack) history.rearm();
    textRef.current?.focus();
  }

  function discard() {
    setConfirm(null);
    setDirty(false);
    history.leave(onClose);
  }

  function onKeyDown(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "s" || e.key === "S")) {
      // Never the browser's "Save page" (contract §3).
      e.preventDefault();
      void onSave();
    }
  }

  const download = fileEntry ? () => onDownload(fileEntry) : undefined;

  const pending = state.status === "pending" || state.status === "pending-conflict";
  let status: string | null = null;
  if (saving) status = "Saving…";
  else if (dirty) status = "Unsaved changes";
  else if (savedFlash) status = "Saved";
  else if (pending) status = "Saved on this device";
  const reason = pending && pendingRecord?.reason && pendingRecord.reason !== "offline" ? PENDING_REASON[pendingRecord.reason] : null;

  let body;
  if (state.status === "unavailable") {
    body = <EditorUnavailable reason={state.reason} message={state.message} onDownload={download} onRetry={onDiscardAndReload} onClose={requestClose} />;
  } else if (state.status === "loading" || !doc) {
    body = (
      <p role="status" className="p-6 text-sm text-muted-foreground">
        Loading…
      </p>
    );
  } else {
    body = (
      <>
        {doc.source === "copy" && (
          <p role="status" className="shrink-0 border-b bg-muted px-3 py-1.5 text-xs text-muted-foreground">
            Offline copy from {formatRelative(doc.copiedAt ?? Date.now())}. It may be out of date.
          </p>
        )}
        {notice && <OfflineNotice onDismiss={dismissNotice} />}
        {state.status === "pending-conflict" && (
          <PendingConflictBanner
            kind={state.kind}
            name={name}
            busy={saving}
            dirty={dirty}
            onSaveAsCopy={() => void onPendingSaveAsCopy()}
            onReplace={() => void onPendingReplace()}
            onDownload={() => void resolve(downloadPending)}
            onDiscard={() => setConfirmPendingDiscard(true)}
          />
        )}
        {state.status === "local-conflict" && (
          <LocalConflictBanner
            online={connection === "online"}
            busy={saving}
            onSaveAsCopy={() => void onSaveAsCopy()}
            onDownload={onDownloadText}
            onDiscardAndReload={onDiscardAndReload}
          />
        )}
        {state.status === "save-error" && <SaveErrorBanner reason={state.reason} message={state.message} signInHref={`/login?next=${encodeURIComponent(folderRoute(dir))}`} />}
        {state.status === "conflict" && (
          <ConflictBanner
            kind={state.kind}
            name={name}
            busy={saving}
            onSaveAsCopy={() => void onSaveAsCopy()}
            onReplace={() => void onReplace()}
            onDiscardAndReload={onDiscardAndReload}
            onCopyText={() => void onCopyText()}
          />
        )}
        <div className="flex min-h-0 flex-1">
          {/* Stays mounted while hidden, so Preview keeps the text, caret and selection (FR-022). */}
          <textarea
            key={doc.generation}
            ref={textRef}
            aria-label={name}
            defaultValue={doc.baseline}
            readOnly={saving}
            hidden={mode === "preview"}
            onInput={onInput}
            wrap="soft"
            className={cn(
              "min-h-0 w-full flex-1 resize-none bg-background p-3 font-mono text-sm leading-relaxed text-foreground outline-none sm:p-4",
              mode === "split" && "basis-1/2 border-r",
            )}
          />
          {mode !== "edit" && (
            <section role="region" aria-label="Preview" className={cn("min-h-0 flex-1 overflow-auto p-3 sm:p-4", mode === "split" && "basis-1/2")}>
              <LoadBoundary fallback={(retry) => <LoadFailed what="the preview" onRetry={retry} />}>
                <Suspense fallback={<p className="text-sm text-muted-foreground">Loading preview…</p>}>
                  <MarkdownPreview text={shownPreview} />
                </Suspense>
              </LoadBoundary>
            </section>
          )}
        </div>
      </>
    );
  }

  const controlSize = narrow ? "size-11" : "size-9";

  return (
    <DialogPrimitive.Root open onOpenChange={(open) => !open && requestClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          aria-modal="true"
          // The save state ("Unsaved changes", "Saving…", "Saved") is the dialog's description (FR-028).
          aria-describedby={statusId}
          onOpenAutoFocus={(e) => {
            // Focus goes to the text once it has loaded; until then, to the editor itself.
            e.preventDefault();
            (e.currentTarget as HTMLElement | null)?.focus();
          }}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onKeyDown={onKeyDown}
          style={height > 0 ? { height } : undefined}
          className="fixed inset-x-0 top-0 z-50 flex h-dvh w-screen flex-col bg-background text-foreground outline-none"
        >
          <header className="flex shrink-0 items-center gap-2 border-b px-2 py-1.5 sm:px-3">
            <DialogPrimitive.Title className="min-w-0 truncate text-sm font-medium" title={name}>
              {narrow ? middleTruncate(name, 24) : name}
            </DialogPrimitive.Title>
            <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
              {status === "Unsaved changes" && <span className="size-2 shrink-0 rounded-full bg-primary" aria-hidden />}
              {status === "Saved on this device" && <CloudUpload className="size-3.5 shrink-0" aria-hidden />}
              <span id={statusId} className="truncate" title={status === "Saved on this device" ? "Saved on this device. Will upload when online." : undefined}>
                <span>{status}</span>
                {status === "Saved on this device" && <span className="sr-only"> Will upload when online.</span>}
                {status === "Saved on this device" && reason && <span> · {reason}</span>}
              </span>
            </span>
            {doc && markdown && state.status !== "unavailable" && (
              <div role="group" aria-label="View" className="flex shrink-0 items-center rounded-md border p-0.5">
                <ModeButton label="Edit" icon={<Pencil aria-hidden />} pressed={mode === "edit"} narrow={narrow} onClick={() => chooseMode("edit")} />
                <ModeButton label="Preview" icon={<Eye aria-hidden />} pressed={mode === "preview"} narrow={narrow} onClick={() => chooseMode("preview")} />
                {!narrow && <ModeButton label="Side by side" icon={<Columns2 aria-hidden />} pressed={mode === "split"} narrow={narrow} onClick={() => chooseMode("split")} />}
              </div>
            )}
            {doc && state.status !== "unavailable" && (
              <Button size={narrow ? "icon" : "sm"} className={narrow ? "size-11" : undefined} aria-label={narrow ? "Save" : undefined} disabled={!dirty || saving} onClick={() => void onSave()}>
                <Save aria-hidden />
                {!narrow && "Save"}
              </Button>
            )}
            {download && state.status !== "unavailable" && (
              <Button variant="ghost" size={narrow ? "icon" : "sm"} className={narrow ? "size-11" : undefined} aria-label={narrow ? "Download" : undefined} onClick={download}>
                <Download aria-hidden />
                {!narrow && "Download"}
              </Button>
            )}
            <Button variant="ghost" size="icon" className={controlSize} aria-label="Close editor" onClick={requestClose}>
              <X aria-hidden />
            </Button>
          </header>
          <div className={cn("flex min-h-0 flex-1 flex-col")}>{body}</div>
          <div data-testid="editor-live" aria-live="polite" className="sr-only">
            {announcement}
          </div>
          {confirm && <ConfirmDiscard name={name} onKeep={keepEditing} onDiscard={discard} />}
          {confirmPendingDiscard && <ConfirmDiscardPending name={name} onKeep={() => setConfirmPendingDiscard(false)} onDiscard={() => void onPendingDiscard()} />}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** One choice of the Edit / Preview / Side by side toggle (contract §3). */
function ModeButton({ label, icon, pressed, narrow, onClick }: { label: string; icon: ReactNode; pressed: boolean; narrow: boolean; onClick: () => void }) {
  return (
    <Button
      variant={pressed ? "secondary" : "ghost"}
      size={narrow ? "icon" : "sm"}
      className={cn(narrow ? "size-10" : "h-7 px-2")}
      aria-pressed={pressed}
      aria-label={narrow ? label : undefined}
      title={narrow ? label : undefined}
      onClick={onClick}
    >
      {icon}
      {!narrow && label}
    </Button>
  );
}

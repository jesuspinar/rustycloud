import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Columns2, Download, Eye, Pencil, Save, X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import type { Entry } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { Button } from "@/components/ui/button";
import { useEditorHistory } from "@/hooks/use-editor-history";
import { useIsMobile } from "@/hooks/use-mobile";
import { useTextDocument } from "@/hooks/use-text-document";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { useVisualViewportHeight } from "@/hooks/use-visual-viewport";
import { cn } from "@/lib/utils";
import { isMarkdown } from "@/lib/editable";
import { folderRoute } from "@/lib/routes";
import { ConfirmDiscard, ConflictBanner, EditorUnavailable, SaveErrorBanner } from "./EditorMessage";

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
}

// The Markdown parser is only downloaded when Preview is first chosen (research R9).
const MarkdownPreview = lazy(() => import("./MarkdownPreview"));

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
export function TextEditor({ name, entry, dir, onClose, onDownload, onSaved, onSwitchFile }: TextEditorProps) {
  const narrow = useIsMobile();
  const height = useVisualViewportHeight();
  const { me } = useAuth();
  const owner = me ? { id: me.id, username: me.username } : null;
  const { state, doc, save, replace, saveAsCopy, discardAndReload } = useTextDocument({ entry, dir, owner, onSaved });

  // The entry as first opened, so Download keeps working if the listing cannot be refreshed.
  const [firstEntry] = useState(entry);
  const fileEntry = entry ?? firstEntry;

  const textRef = useRef<HTMLTextAreaElement>(null);
  const statusId = useId();
  const [dirty, setDirtyState] = useState(false);
  const dirtyRef = useRef(false);
  const setDirty = useCallback((value: boolean) => {
    dirtyRef.current = value;
    setDirtyState(value);
  }, []);
  const [confirm, setConfirm] = useState<{ afterBack: boolean } | null>(null);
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
  const saving = state.status === "saving" || state.status === "saving-copy" || state.status === "checking";

  function landed(text: string, message: string) {
    setDirty(textRef.current?.value !== text);
    setAnnouncement(message);
    setSavedFlash(true);
    if (flash.current) clearTimeout(flash.current);
    flash.current = setTimeout(() => setSavedFlash(false), SAVED_FLASH_MS);
  }

  async function onSave() {
    const el = textRef.current;
    if (!el || !dirtyRef.current || saving) return;
    const text = el.value;
    if (await save(text)) landed(text, `Saved ${name}`);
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

  let status: string | null = null;
  if (saving) status = "Saving…";
  else if (dirty) status = "Unsaved changes";
  else if (savedFlash) status = "Saved";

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
              <Suspense fallback={<p className="text-sm text-muted-foreground">Loading preview…</p>}>
                <MarkdownPreview text={shownPreview} />
              </Suspense>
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
              <span id={statusId} className="truncate">
                {status}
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

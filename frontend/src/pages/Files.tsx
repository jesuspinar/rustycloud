import { ChevronDown, Copy, Download, FilePlus, FolderInput, FolderPlus, MoreHorizontal, Pencil, Trash2, Upload } from "lucide-react";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { ApiError, api, archiveUrl, contentUrl, encodePath, errorFrom } from "@/api/client";
import type { Conflict, Entry, Listing, SharesList, TrashEntry } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { ConflictDialog, type ConflictChoice } from "@/components/ConflictDialog";
import { DropZone } from "@/components/DropZone";
import { FileList, type FileAction } from "@/components/FileList";
import { FileListNarrow } from "@/components/FileListNarrow";
import { PromptDialog } from "@/components/PromptDialog";
import { SelectionBar } from "@/components/SelectionBar";
import { SortMenu } from "@/components/SortMenu";
import { UploadQueue } from "@/components/UploadQueue";
import { ShareDialog } from "@/components/shares/ShareDialog";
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
import { LoadBoundary, LoadFailed } from "@/components/LoadBoundary";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useBackToClose } from "@/hooks/use-back-to-close";
import type { FileListHandle } from "@/hooks/use-grid-selection";
import { useCurrentFolder } from "@/hooks/use-current-folder";
import { useIsMobile } from "@/hooks/use-mobile";
import { useUploadQueue, type ConflictAnswer } from "@/hooks/use-upload-queue";
import { compare, DEFAULT_SORT, type SortState } from "@/lib/file-sort";
import { joinPath } from "@/lib/format";
import { lazyRetry } from "@/lib/lazy-retry";
import { cn } from "@/lib/utils";
import { defaultNewName, hasEditableName, isEditable, newTextFileName } from "@/lib/editable";
import { editorRoute, folderRoute, openTarget, viewerRoute } from "@/lib/routes";
import { sourcesFromInput } from "@/lib/uploads";
import { isViewable } from "@/lib/viewable";
import { activeLinksUnder } from "@/lib/shares";
import { OfflineFiles } from "@/components/offline/OfflineFiles";
import { useConnection, useOfflineAccount } from "@/offline/hooks";
import { listAvailableOffline } from "@/offline/store";

/** Why an action is unavailable while the server cannot be reached (spec 007 FR-024). */
const OFFLINE = "You're offline";

// The viewer (spec 004), with its image and PDF code, is only downloaded once a file is opened.
const FileViewer = lazyRetry(() => import("@/components/viewer/FileViewer").then((m) => ({ default: m.FileViewer })));
// The text editor (spec 006) is likewise only downloaded once a text file is opened.
const TextEditor = lazyRetry(() => import("@/components/editor/TextEditor").then((m) => ({ default: m.TextEditor })));

type Prompt =
  | { kind: "new-folder" }
  | { kind: "new-text-file" }
  | { kind: "rename"; entry: Entry }
  | { kind: "transfer"; op: "move" | "copy"; entries: Entry[] };

interface PendingConflict {
  name: string;
  remaining: number;
  replaceGoesToTrash: boolean;
  resolve: (answer: ConflictAnswer) => void;
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "already_exists":
        return "An item with this name already exists.";
      case "invalid_destination":
        return err.message;
      case "not_found":
        return "The item or folder no longer exists. The list has been refreshed.";
      case "network":
        return "Cannot reach the server.";
      default:
        return err.message;
    }
  }
  return "Something went wrong.";
}

/**
 * Creates an empty file, never replacing anything (`conflict=fail`, spec 006 FR-019). Resolves
 * with the created Entry; a taken or invalid name rejects with the server's ApiError.
 */
async function createEmptyFile(path: string): Promise<Entry> {
  let res: Response;
  try {
    res = await fetch(`${contentUrl(path)}?conflict=fail`, {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/octet-stream" },
      body: new Uint8Array(0),
    });
  } catch {
    throw new ApiError(0, "network", "Cannot reach the server.");
  }
  if (!res.ok) throw await errorFrom(res);
  return (await res.json()) as Entry;
}

/** Starts a browser download without leaving the page (responses are `attachment`s). */
function startDownload(url: string) {
  const a = document.createElement("a");
  a.href = url;
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
}

/**
 * Whether this browser can pick a whole folder for upload. Phone browsers either lack
 * `webkitdirectory` or open a plain file picker for it (research R9).
 */
function canPickFolders(): boolean {
  return "webkitdirectory" in HTMLInputElement.prototype && !window.matchMedia("(pointer: coarse)").matches;
}

/** The file browser: one folder, its toolbar, uploads, and file operations (Story 1). */
export function Files() {
  const dir = useCurrentFolder();
  const navigate = useNavigate();
  const location = useLocation();
  // Narrow screens get the list layout (data-model.md "Layout": derived, never stored).
  const narrow = useIsMobile();
  const { refresh: refreshMe, status: authStatus, me } = useAuth();
  // Spec 007: offline, only files kept on this device can be opened (FR-022, FR-024).
  const connection = useConnection();
  const offline = authStatus === "offline" || connection === "offline";
  const account = useOfflineAccount();
  // Spec 008: "Share link…" unless the operator turned public links off (Story 5).
  const canShare = me?.public_links === true && !offline;

  const [listing, setListing] = useState<Listing | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Kept across folder and layout changes (data-model.md "Sort").
  const [sort, setSort] = useState<SortState>(DEFAULT_SORT);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [conflict, setConflict] = useState<PendingConflict | null>(null);
  const [version, setVersion] = useState(0);
  // Spec 008: the item whose links are shown, and a delete that would end links (FR-023).
  const [shareFor, setShareFor] = useState<Entry | null>(null);
  const [confirmTrash, setConfirmTrash] = useState<{ items: Entry[]; links: number } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    // Started offline: nothing that needs a session is requested (spec 007 FR-029).
    if (authStatus === "offline") return;
    let cancelled = false;
    api
      .get<Listing | Entry>(`/tree/${encodePath(dir)}`)
      .then((result) => {
        if (cancelled) return;
        if ("entries" in result) {
          setListing(result);
          setLoadError(null);
          setSelected((sel) => new Set([...sel].filter((n) => result.entries.some((e) => e.name === n))));
        } else {
          setListing(null);
          setLoadError("This is a file, not a folder.");
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setListing(null);
        setLoadError(err instanceof ApiError && err.code === "not_found" ? "This folder does not exist." : errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [dir, version, authStatus]);

  // A new folder starts with nothing selected (state adjusted while rendering, not in an effect).
  const [shownDir, setShownDir] = useState(dir);
  if (shownDir !== dir) {
    setShownDir(dir);
    setSelected(new Set());
    setMessage(null);
  }

  const afterChange = useCallback(() => {
    reload();
    void refreshMe();
  }, [reload, refreshMe]);

  const askConflict = useCallback(
    (name: string, remaining: number, replaceGoesToTrash = false) =>
      new Promise<ConflictAnswer>((resolve) => setConflict({ name, remaining, replaceGoesToTrash, resolve })),
    [],
  );

  const existingFiles = useMemo(() => new Set((listing?.entries ?? []).filter((e) => e.kind === "file").map((e) => e.name)), [listing]);
  const uploads = useUploadQueue({ dir, existingFiles, askConflict, onUploaded: afterChange });

  const entries = useMemo(() => listing?.entries ?? [], [listing]);
  const selection = entries.filter((e) => selected.has(e.name));
  // Selection mode: narrow screen and something selected (data-model.md "Selection mode",
  // over the "Selection" set). Back ends it (FR-006); navigating while it holds a history
  // entry replaces that entry instead of stacking on it.
  const selecting = narrow && selection.length > 0;
  const clearSelection = useCallback(() => setSelected(new Set()), []);
  useBackToClose(selecting, clearSelection);

  function download(items: Entry[]) {
    if (items.length === 1 && items[0].kind === "file") startDownload(contentUrl(items[0].path));
    else if (items.length > 0) startDownload(archiveUrl(dir, items.map((e) => e.name)));
  }

  async function trash(items: Entry[]) {
    setMessage(null);
    try {
      const res = await api.post<{ trashed: TrashEntry[]; failed: { path: string; error: { message: string } }[] }>("/delete", {
        paths: items.map((e) => e.path),
      });
      if (res.failed.length > 0) {
        setMessage(`Could not move ${res.failed.length} item(s) to the trash: ${res.failed[0].error.message}`);
      } else {
        setMessage(`Moved ${res.trashed.length} item${res.trashed.length === 1 ? "" : "s"} to the trash.`);
      }
    } catch (err) {
      setMessage(errorMessage(err));
    }
    setSelected(new Set());
    afterChange();
  }

  /**
   * Moving items to the trash ends their share links for good (spec 008 FR-023), so when active
   * links are on or inside them, the person is told how many and asked first.
   */
  async function requestTrash(items: Entry[]) {
    let links = 0;
    try {
      const list = await api.get<SharesList>("/shares");
      links = activeLinksUnder(list.shares, items.map((e) => e.path));
    } catch {
      // The delete itself reports any problem.
    }
    if (links > 0) setConfirmTrash({ items, links });
    else await trash(items);
  }

  /** Moves or copies each item into `destination`, asking about name conflicts (FR-008). */
  async function transfer(op: "move" | "copy", items: Entry[], destination: string): Promise<string | null> {
    let forAll: ConflictChoice | null = null;
    let done = 0;
    for (const [i, entry] of items.entries()) {
      let policy: Conflict = forAll === "replace" || forAll === "keep_both" ? forAll : "fail";
      for (;;) {
        try {
          await api.post(`/${op}`, { from: entry.path, to: joinPath(destination, entry.name), conflict: policy });
          done++;
          break;
        } catch (err) {
          if (err instanceof ApiError && err.code === "already_exists" && policy === "fail") {
            const answer: ConflictAnswer =
              forAll !== null ? { choice: forAll, applyToAll: true } : await askConflict(entry.name, items.length - i - 1, true);
            if (answer.applyToAll) forAll = answer.choice;
            if (answer.choice === "skip") break;
            policy = answer.choice;
            continue;
          }
          afterChange();
          return errorMessage(err);
        }
      }
    }
    setSelected(new Set());
    afterChange();
    if (done > 0) setMessage(`${op === "move" ? "Moved" : "Copied"} ${done} item${done === 1 ? "" : "s"} to ${destination}.`);
    return null;
  }

  function onAction(action: FileAction, items: Entry[]) {
    if (offline && action !== "open") {
      setMessage(`${OFFLINE}. This needs a connection to the server.`);
      return;
    }
    switch (action) {
      case "open":
        if (items[0]) open(items[0]);
        break;
      case "download":
        download(items);
        // Every action ends selection mode on a phone (FR-006); the desktop keeps its selection.
        if (narrow) setSelected(new Set());
        break;
      case "rename":
        if (items.length === 1) setPrompt({ kind: "rename", entry: items[0] });
        break;
      case "move":
      case "copy":
        if (items.length > 0) setPrompt({ kind: "transfer", op: action, entries: items });
        break;
      case "delete":
        void requestTrash(items);
        break;
      case "share":
        if (items.length === 1) setShareFor(items[0]);
        break;
    }
  }

  function open(entry: Entry) {
    if (offline && !isEditable(entry)) {
      setMessage(`${OFFLINE}. Only text files kept on this device can be opened.`);
      return;
    }
    if (entry.kind === "folder") navigate(folderRoute(entry.path), { replace: selecting });
    // One history entry for the editor (spec 006 research R7, data-model.md "Editor route").
    else if (isEditable(entry)) navigate(editorRoute(dir, entry.name), { state: { editorFromList: true } });
    // One history entry for the viewer, so Back closes it (spec 004 research R6).
    else if (isViewable(entry)) navigate(viewerRoute(dir, entry.name), { state: { viewerFromList: true } });
    else download([entry]);
  }

  // The viewer (spec 004): `?view=<name>` is only looked up among this folder's viewable
  // files, never used as a path (data-model.md "Viewer route.view").
  const target = openTarget(location.search);
  const viewName = target?.kind === "view" ? target.name : null;
  const viewEntry = viewName === null ? null : (entries.find((e) => e.name === viewName && isViewable(e)) ?? null);
  // Previous/Next follow the list exactly: same sort, folders and other files left out
  // (data-model.md "Folder sequence.index").
  const sequence = useMemo(() => entries.filter(isViewable).sort((a, b) => compare(a, b, sort)), [entries, sort]);
  const viewerFromList = (location.state as { viewerFromList?: boolean } | null)?.viewerFromList === true;

  // The editor (spec 006): `?edit=<name>` is only looked up among this folder's text files,
  // never used as a path (data-model.md "Editor route.edit"). A text file over the size limit
  // is still found, so the editor can say it is too large.
  const editName = target?.kind === "edit" ? target.name : null;
  // Offline with no listing, the name is only looked up among the files kept on this device for
  // this folder, and is never used as a server path (spec 007 contract §5).
  const localKey = offline && !listing && editName !== null && account !== null ? `${account}\n${joinPath(dir, editName)}` : null;
  const [local, setLocal] = useState<{ key: string; entry: Entry | null } | null>(null);
  useEffect(() => {
    if (localKey === null) return;
    const [acc, path] = localKey.split("\n");
    let cancelled = false;
    listAvailableOffline(acc).then(
      (items) => {
        const found = items.find((i) => i.path === path);
        if (!cancelled) setLocal({ key: localKey, entry: found ? { name: found.name, path: found.path, kind: "file", size: 0, modified: "", etag: "" } : null });
      },
      () => !cancelled && setLocal({ key: localKey, entry: null }),
    );
    return () => {
      cancelled = true;
    };
  }, [localKey]);
  const localReady = localKey !== null && local?.key === localKey;
  const editEntry =
    editName === null
      ? null
      : listing
        ? (entries.find((e) => e.name === editName && e.kind === "file" && hasEditableName(e.name)) ?? null)
        : localReady
          ? local.entry
          : null;
  const editorFromList = (location.state as { editorFromList?: boolean } | null)?.editorFromList === true;
  // Once open, the editor stays mounted even if a later listing refresh fails, so unsaved text
  // is never dropped by a network error (state adjusted while rendering, not in an effect).
  const [editorFor, setEditorFor] = useState<string | null>(null);
  if (editName === null && editorFor !== null) setEditorFor(null);
  else if (editName !== null && (listing || localReady) && editorFor !== editName) setEditorFor(editName);

  function closeEditor() {
    if (editorFromList) navigate(-1);
    else navigate(folderRoute(dir), { replace: true });
  }

  function closeViewer() {
    // Opened from this list: going back removes the viewer's entry. Reloaded or opened from a
    // link: there is nothing of ours to go back to, so replace it with the folder.
    if (viewerFromList) navigate(-1);
    else navigate(folderRoute(dir), { replace: true });
  }

  // Focus returns to the row of the last file viewed, however the viewer was closed (FR-005).
  const listRef = useRef<FileListHandle>(null);
  const lastViewed = useRef<string | null>(null);
  const openName = target?.name ?? null;
  useEffect(() => {
    if (openName !== null) {
      lastViewed.current = openName;
    } else if (lastViewed.current !== null) {
      listRef.current?.focusEntry(lastViewed.current);
      lastViewed.current = null;
    }
  }, [openName]);

  const folderName = dir === "/" ? "Files" : dir.split("/").pop()!;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className={narrow ? "flex flex-col gap-2" : "flex flex-wrap items-center justify-between gap-2"}>
        <Breadcrumbs path={dir} replace={selecting} />
        <div className={narrow ? "flex flex-wrap items-center justify-end gap-1.5" : "flex flex-wrap items-center gap-1.5"}>
          {!narrow && selection.length > 0 && (
            <>
              <span className="mr-1 text-xs text-muted-foreground">{selection.length} selected</span>
              <Button variant="ghost" size="sm" disabled={offline} title={offline ? OFFLINE : undefined} onClick={() => download(selection)}>
                <Download aria-hidden /> {selection.length === 1 && selection[0].kind === "file" ? "Download" : "Download as ZIP"}
              </Button>
              <Button variant="ghost" size="sm" disabled={offline || selection.length !== 1} onClick={() => onAction("rename", selection)}>
                <Pencil aria-hidden /> Rename
              </Button>
              <Button variant="ghost" size="sm" disabled={offline} onClick={() => onAction("move", selection)}>
                <FolderInput aria-hidden /> Move
              </Button>
              <Button variant="ghost" size="sm" disabled={offline} onClick={() => onAction("copy", selection)}>
                <Copy aria-hidden /> Copy
              </Button>
              <Button variant="destructive" size="sm" disabled={offline} onClick={() => onAction("delete", selection)}>
                <Trash2 aria-hidden /> Delete
              </Button>
            </>
          )}
          {narrow && <SortMenu sort={sort} onChange={setSort} className="mr-auto size-11" />}
          {offline && (
            <span role="status" className="text-xs text-muted-foreground">
              {OFFLINE}
            </span>
          )}
          {narrow ? (
            <>
              <Button variant="outline" size="icon" className="size-11" aria-label="New folder" disabled={offline} onClick={() => setPrompt({ kind: "new-folder" })}>
                <FolderPlus aria-hidden />
              </Button>
              <Button variant="outline" size="icon" className="size-11" aria-label="New text file" disabled={offline} onClick={() => setPrompt({ kind: "new-text-file" })}>
                <FilePlus aria-hidden />
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" size="sm" disabled={offline} title={offline ? OFFLINE : undefined} onClick={() => setPrompt({ kind: "new-folder" })}>
                <FolderPlus aria-hidden /> New folder
              </Button>
              <Button variant="outline" size="sm" disabled={offline} title={offline ? OFFLINE : undefined} onClick={() => setPrompt({ kind: "new-text-file" })}>
                <FilePlus aria-hidden /> New text file
              </Button>
            </>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              {narrow ? (
                <Button size="icon" className="size-11" aria-label="Upload" disabled={offline}>
                  <Upload aria-hidden />
                </Button>
              ) : (
                <Button size="sm" disabled={offline} title={offline ? OFFLINE : undefined}>
                  <Upload aria-hidden /> Upload <ChevronDown aria-hidden />
                </Button>
              )}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => fileInput.current?.click()}>Files…</DropdownMenuItem>
              {canPickFolders() && <DropdownMenuItem onSelect={() => folderInput.current?.click()}>Folder…</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" className={narrow ? "size-11" : undefined} aria-label="More actions" disabled={offline}>
                <MoreHorizontal aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={entries.length === 0} onSelect={() => startDownload(archiveUrl(dir))}>
                Download this folder as ZIP
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={reload}>Refresh</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          void uploads.add(sourcesFromInput(e.target.files));
          e.target.value = "";
        }}
      />
      <input
        ref={(el) => {
          folderInput.current = el;
          el?.setAttribute("webkitdirectory", "");
        }}
        type="file"
        hidden
        onChange={(e) => {
          void uploads.add(sourcesFromInput(e.target.files));
          e.target.value = "";
        }}
      />

      {message && (
        <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm">
          {message}
        </p>
      )}

      {offline && !listing ? (
        <OfflineFiles />
      ) : loadError ? (
        <div role="alert" className="rounded-md border p-8 text-center text-sm text-muted-foreground">
          {loadError}{" "}
          <Button variant="link" onClick={() => navigate("/files")}>
            Go to your files
          </Button>
        </div>
      ) : (
        <DropZone label={folderName} onFiles={(sources) => (offline ? setMessage(`${OFFLINE}. Uploads need a connection to the server.`) : void uploads.add(sources))}>
          {listing && narrow ? (
            <FileListNarrow ref={listRef} entries={entries} selected={selected} onSelectedChange={setSelected} onOpen={open} onAction={onAction} sort={sort} canShare={canShare} />
          ) : listing ? (
            <FileList
              ref={listRef}
              entries={entries}
              selected={selected}
              onSelectedChange={setSelected}
              onOpen={open}
              onAction={onAction}
              sort={sort}
              onSortChange={setSort}
              canShare={canShare}
            />
          ) : (
            <p className="p-8 text-sm text-muted-foreground">Loading…</p>
          )}
        </DropZone>
      )}

      {/* Keeps the last rows reachable above the selection bar. */}
      {selecting && <div className="h-32 shrink-0" aria-hidden />}
      {selecting && <SelectionBar selection={selection} onAction={onAction} onClear={clearSelection} />}

      <div className={cn("fixed right-4 z-20", selecting ? "bottom-36" : "bottom-4")}>
        <UploadQueue items={uploads.items} onClear={uploads.clearFinished} />
      </div>

      {listing && viewName !== null && (
        <LoadBoundary fallback={(retry) => <LoadFailed floating what="the viewer" onRetry={retry} onClose={closeViewer} />}>
          <Suspense fallback={null}>
            <FileViewer
              name={viewName}
              entry={viewEntry}
              sequence={sequence}
              // Steps replace the viewer's history entry, so one Back still closes it (FR-018).
              onStep={(entry) => navigate(viewerRoute(dir, entry.name), { replace: true, state: location.state })}
              onClose={closeViewer}
              onDownload={(entry) => download([entry])}
            />
          </Suspense>
        </LoadBoundary>
      )}

      {editName !== null && editorFor === editName && (
        <LoadBoundary fallback={(retry) => <LoadFailed floating what="the editor" onRetry={retry} onClose={closeEditor} />}>
          <Suspense fallback={null}>
            <TextEditor
              name={editName}
              entry={editEntry}
              dir={dir}
              offline={offline && !listing}
              onClose={closeEditor}
              onDownload={(entry) => download([entry])}
              onSaved={afterChange}
              // After Save as copy the editor edits the copy: same history entry, new address.
              onSwitchFile={(name) => {
                navigate(editorRoute(dir, name), { replace: true, state: location.state });
                afterChange();
              }}
            />
          </Suspense>
        </LoadBoundary>
      )}

      {shareFor && <ShareDialog item={shareFor} onClose={() => setShareFor(null)} onChanged={reload} />}

      <AlertDialog open={confirmTrash !== null} onOpenChange={(o) => !o && setConfirmTrash(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Move {confirmTrash?.items.length === 1 ? `“${confirmTrash.items[0].name}”` : `${confirmTrash?.items.length} items`} to the trash?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmTrash?.links === 1 ? "1 share link will" : `${confirmTrash?.links} share links will`} stop working and won't come back if you restore the{" "}
              {confirmTrash?.items.length === 1 ? "item" : "items"}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (confirmTrash) void trash(confirmTrash.items);
                setConfirmTrash(null);
              }}
            >
              Move to trash
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {conflict && (
        <ConflictDialog
          open
          name={conflict.name}
          remaining={conflict.remaining}
          replaceGoesToTrash={conflict.replaceGoesToTrash}
          onChoose={(choice, applyToAll) => {
            conflict.resolve({ choice, applyToAll });
            setConflict(null);
          }}
        />
      )}

      {prompt?.kind === "new-folder" && (
        <PromptDialog
          title="New folder"
          label="Folder name"
          initial=""
          submitLabel="Create"
          onClose={() => setPrompt(null)}
          onSubmit={async (name) => {
            try {
              await api.post("/folders", { path: joinPath(dir, name) });
              afterChange();
              return null;
            } catch (err) {
              return errorMessage(err);
            }
          }}
        />
      )}
      {prompt?.kind === "new-text-file" && (
        <PromptDialog
          title="New text file"
          label="File name"
          initial={defaultNewName(entries.map((e) => e.name))}
          submitLabel="Create"
          onClose={() => setPrompt(null)}
          onSubmit={async (input) => {
            const checked = newTextFileName(input, entries.map((e) => e.name));
            if (!checked.ok) return checked.error;
            let created: Entry;
            try {
              created = await createEmptyFile(joinPath(dir, checked.name));
            } catch (err) {
              return errorMessage(err);
            }
            // Listed at once, so the editor finds it before the refreshed listing arrives.
            setListing((l) => (l ? { ...l, entries: [...l.entries.filter((e) => e.name !== created.name), created] } : l));
            afterChange();
            navigate(editorRoute(dir, created.name), { state: { editorFromList: true } });
            return null;
          }}
        />
      )}
      {prompt?.kind === "rename" && (
        <PromptDialog
          title={`Rename “${prompt.entry.name}”`}
          label="New name"
          initial={prompt.entry.name}
          submitLabel="Rename"
          onClose={() => setPrompt(null)}
          onSubmit={async (name) => {
            if (name === prompt.entry.name) return null;
            try {
              await api.post("/move", { from: prompt.entry.path, to: joinPath(dir, name), conflict: "fail" });
              // The desktop keeps the renamed item selected; a phone leaves selection mode (FR-006).
              setSelected(narrow ? new Set() : new Set([name]));
              afterChange();
              return null;
            } catch (err) {
              return errorMessage(err);
            }
          }}
        />
      )}
      {prompt?.kind === "transfer" && (
        <PromptDialog
          title={`${prompt.op === "move" ? "Move" : "Copy"} ${prompt.entries.length === 1 ? `“${prompt.entries[0].name}”` : `${prompt.entries.length} items`}`}
          description="Enter the destination folder, for example /Photos/2026. Missing folders are not created."
          label="Destination folder"
          initial={dir}
          submitLabel={prompt.op === "move" ? "Move" : "Copy"}
          onClose={() => setPrompt(null)}
          onSubmit={(destination) => transfer(prompt.op, prompt.entries, destination.startsWith("/") ? destination : `/${destination}`)}
        />
      )}
    </div>
  );
}

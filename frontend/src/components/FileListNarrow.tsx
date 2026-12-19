import { useVirtualizer } from "@tanstack/react-virtual";
import { File, Folder, MoreVertical } from "lucide-react";
import { useCallback, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import type { Entry } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useGridSelection, type FileAction, type FileListHandle } from "@/hooks/use-grid-selection";
import { useLongPress } from "@/hooks/use-long-press";
import { compare, type SortState } from "@/lib/file-sort";
import { formatBytes, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { isEditable } from "@/lib/editable";
import { isViewable } from "@/lib/viewable";
import { PendingMark } from "@/components/offline/PendingMark";
import { SharedMark } from "@/components/FileList";
import { usePendingSaves } from "@/offline/hooks";

interface FileListNarrowProps {
  entries: Entry[];
  /** Names of the selected entries. */
  selected: ReadonlySet<string>;
  onSelectedChange: (next: Set<string>) => void;
  /** Opens a folder, a viewable file (viewer) or an editable file (editor), or downloads any other file. */
  onOpen: (entry: Entry) => void;
  onAction: (action: FileAction, entries: Entry[]) => void;
  /** Owned by the page, shared with the wide table (data-model.md `SortState.key`, `SortState.dir`). */
  sort: SortState;
  /** Offer "Share link…" (spec 008). */
  canShare?: boolean;
  ref?: Ref<FileListHandle>;
}

/**
 * A row is a 16 px name line plus a 14 px details line plus padding: 3.75 rem. Estimated in
 * rem so the first layout is right at any text size; real heights are measured (research R3).
 */
function estimateRow(): number {
  const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return 3.75 * (Number.isFinite(rootPx) && rootPx > 0 ? rootPx : 16);
}

/**
 * The file list below 768 px (contract §2): one column of two-line rows, tap to open, and an
 * actions button per item (Story 1). Rows are virtualized and measured, because their height
 * follows the user's text size (research R3).
 *
 * Selection mode (Story 3) is simply "something is selected" (data-model.md "Selection mode"):
 * then every row shows a checkbox and a tap toggles instead of opening. A long-press, or
 * "Select" in an item's menu, starts it.
 */
export function FileListNarrow({ entries, selected, onSelectedChange, onOpen, onAction, sort, canShare = false, ref }: FileListNarrowProps) {
  // Files with a save kept on this device (spec 007 FR-003).
  const pending = usePendingSaves();
  const pendingPaths = useMemo(() => new Set(pending.map((p) => p.path)), [pending]);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Only the row whose menu is open mounts a real menu, which keeps rows light while scrolling.
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const rows = useMemo(() => [...entries].sort((a, b) => compare(a, b, sort)), [entries, sort]);
  // Keyed by name, so measured heights follow their rows when the order changes.
  const itemKey = useCallback((index: number) => rows[index].name, [rows]);

  // TanStack Virtual returns functions the React Compiler cannot memoize; it skips this component.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: estimateRow,
    getItemKey: itemKey,
    overscan: 10,
  });

  const { active, setActive, select, onKeyDown } = useGridSelection({
    rows,
    selected,
    onSelectedChange,
    onOpen,
    onAction,
    scrollToIndex: (i) => virtualizer.scrollToIndex(i),
  });

  const gridRef = useRef<HTMLDivElement>(null);
  useImperativeHandle(
    ref,
    () => ({
      focusEntry(name) {
        const index = rows.findIndex((e) => e.name === name);
        if (index < 0) return;
        setActive(index);
        virtualizer.scrollToIndex(index);
        gridRef.current?.focus();
      },
    }),
    [rows, setActive, virtualizer],
  );

  const selecting = selected.size > 0;

  function onTap(index: number) {
    if (selecting) {
      select(index, "toggle");
    } else {
      setActive(index);
      onOpen(rows[index]);
    }
  }

  /** Adds one item to the selection, which starts selection mode. */
  function addToSelection(name: string) {
    if (!selected.has(name)) onSelectedChange(new Set([...selected, name]));
  }

  const longPress = useLongPress((name) => {
    const index = rows.findIndex((e) => e.name === name);
    if (index < 0) return;
    if (selecting) select(index, "toggle");
    else addToSelection(name);
  });

  return (
    <div
      ref={gridRef}
      role="grid"
      aria-label="Files"
      aria-multiselectable
      aria-rowcount={rows.length}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="flex min-h-0 flex-1 flex-col rounded-md border outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {rows.length === 0 ? (
        <p className="p-8 text-center text-sm text-muted-foreground">This folder is empty.</p>
      ) : (
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
              const entry = rows[item.index];
              const isSelected = selected.has(entry.name);
              const Icon = entry.kind === "folder" ? Folder : File;
              const details = entry.kind === "folder" ? formatDate(entry.modified) : `${formatBytes(entry.size)} · ${formatDate(entry.modified)}`;
              return (
                <div
                  key={item.key}
                  ref={virtualizer.measureElement}
                  data-index={item.index}
                  role="row"
                  aria-rowindex={item.index + 1}
                  aria-selected={isSelected}
                  data-active={active === item.index || undefined}
                  className={cn(
                    "absolute left-0 top-0 flex w-full items-center gap-1 border-b border-border/50 pr-1 pl-3",
                    isSelected ? "bg-accent text-accent-foreground" : "active:bg-muted/60",
                    active === item.index && "outline outline-1 -outline-offset-1 outline-ring",
                  )}
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  <div
                    role="gridcell"
                    className="flex min-h-14 min-w-0 flex-1 cursor-default items-center gap-3 py-2 select-none [-webkit-touch-callout:none]"
                    onClick={() => onTap(item.index)}
                    onContextMenu={(e) => e.preventDefault()}
                    {...longPress(entry.name)}
                  >
                    {selecting && (
                      <Checkbox
                        checked={isSelected}
                        aria-label={`Select ${entry.name}`}
                        className="size-5"
                        onClick={(e) => e.stopPropagation()}
                        onCheckedChange={() => select(item.index, "toggle")}
                      />
                    )}
                    <Icon className={cn("size-6 shrink-0", entry.kind === "folder" ? "text-sky-600" : "text-muted-foreground")} aria-hidden />
                    <div className="min-w-0 flex-1">
                      <div data-name className="flex min-w-0 items-center gap-1.5 text-base" title={entry.name}>
                        <span className="truncate">{entry.name}</span>
                        {entry.kind === "file" && pendingPaths.has(entry.path) && <PendingMark />}
                        {entry.shared && <SharedMark />}
                      </div>
                      <div className="truncate text-sm text-muted-foreground">{details}</div>
                    </div>
                  </div>
                  <div role="gridcell">
                    <ItemMenu
                      entry={entry}
                      open={menuFor === entry.name}
                      onOpenChange={(open) => setMenuFor(open ? entry.name : null)}
                      onOpen={onOpen}
                      onSelect={() => addToSelection(entry.name)}
                      onAction={onAction}
                      canShare={canShare}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

interface ItemMenuProps {
  entry: Entry;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpen: (entry: Entry) => void;
  /** Adds this item to the selection: the long-press alternative for keyboards and screen readers. */
  onSelect: () => void;
  onAction: (action: FileAction, entries: Entry[]) => void;
  canShare: boolean;
}

/**
 * Every action the desktop right-click menu offers, plus Select (contract §2). Actions apply to
 * this item only, also while other items are selected (data-model.md "Selection mode").
 */
function ItemMenu({ entry, open, onOpenChange, onOpen, onSelect, onAction, canShare }: ItemMenuProps) {
  const button = (
    <Button variant="ghost" size="icon" className="size-11" aria-label={`Actions for ${entry.name}`} aria-haspopup="menu" onClick={open ? undefined : () => onOpenChange(true)}>
      <MoreVertical aria-hidden />
    </Button>
  );
  if (!open) return button;
  return (
    <DropdownMenu open onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-[calc(100vw-2rem)]">
        <DropdownMenuLabel className="break-all text-foreground">{entry.name}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onOpen(entry)}>{entry.kind === "folder" || isViewable(entry) || isEditable(entry) ? "Open" : "Download"}</DropdownMenuItem>
        {(isViewable(entry) || isEditable(entry)) && <DropdownMenuItem onSelect={() => onAction("download", [entry])}>Download</DropdownMenuItem>}
        {entry.kind === "folder" && <DropdownMenuItem onSelect={() => onAction("download", [entry])}>Download as ZIP</DropdownMenuItem>}
        {canShare && <DropdownMenuItem onSelect={() => onAction("share", [entry])}>Share link…</DropdownMenuItem>}
        <DropdownMenuItem onSelect={onSelect}>Select</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onAction("rename", [entry])}>Rename</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAction("move", [entry])}>Move to…</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAction("copy", [entry])}>Copy to…</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => onAction("delete", [entry])}>
          Move to trash
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, File, Folder, Link2 } from "lucide-react";
import { useImperativeHandle, useMemo, useRef, useState, type MouseEvent, type Ref } from "react";
import type { Entry } from "@/api/types";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useGridSelection, type FileAction, type FileListHandle } from "@/hooks/use-grid-selection";
import { compare, DEFAULT_SORT, type SortKey, type SortState } from "@/lib/file-sort";
import { formatBytes, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { isEditable } from "@/lib/editable";
import { isViewable } from "@/lib/viewable";
import { PendingMark } from "@/components/offline/PendingMark";
import { usePendingSaves } from "@/offline/hooks";

export type { SortKey } from "@/lib/file-sort";
export type { FileAction } from "@/hooks/use-grid-selection";

/** The mark of an item with an active share link (spec 008 FR-015). */
export function SharedMark() {
  return (
    <span role="img" aria-label="Shared" title="Shared" className="inline-flex shrink-0 text-muted-foreground">
      <Link2 className="size-3.5" aria-hidden />
    </span>
  );
}

interface FileListProps {
  entries: Entry[];
  /** Names of the selected entries. */
  selected: ReadonlySet<string>;
  onSelectedChange: (next: Set<string>) => void;
  /** Opens a folder, a viewable file (viewer) or an editable file (editor), or downloads any other file. */
  onOpen: (entry: Entry) => void;
  onAction: (action: FileAction, entries: Entry[]) => void;
  /** Sort order, when the parent owns it (kept across layout switches, FR-004). */
  sort?: SortState;
  onSortChange?: (sort: SortState) => void;
  /** Offer "Share link…" (spec 008; off when the operator turned public links off). */
  canShare?: boolean;
  ref?: Ref<FileListHandle>;
}

const ROW_HEIGHT = 40;
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_6rem_11rem] items-center gap-3 px-3";

function SortHeader({
  label,
  column,
  sort,
  onSort,
  className,
}: {
  label: string;
  column: SortKey;
  sort: SortState;
  onSort: (key: SortKey) => void;
  className?: string;
}) {
  const active = sort.key === column;
  const Icon = sort.dir === 1 ? ArrowUp : ArrowDown;
  return (
    <div role="columnheader" aria-sort={active ? (sort.dir === 1 ? "ascending" : "descending") : "none"} className={className}>
      <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => onSort(column)}>
        {label}
        {active && <Icon className="size-3.5" aria-hidden />}
      </button>
    </div>
  );
}

/**
 * The file list: virtualized rows (SC-004), sortable name/size/modified columns (FR-009),
 * multi-select with mouse and keyboard, and a context menu per row.
 */
export function FileList({ entries, selected, onSelectedChange, onOpen, onAction, sort: sortProp, onSortChange, canShare = false, ref }: FileListProps) {
  // Files with a save kept on this device (spec 007 FR-003).
  const pending = usePendingSaves();
  const pendingPaths = useMemo(() => new Set(pending.map((p) => p.path)), [pending]);
  const [ownSort, setOwnSort] = useState<SortState>(DEFAULT_SORT);
  const sort = sortProp ?? ownSort;
  const scrollRef = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => [...entries].sort((a, b) => compare(a, b, sort)), [entries, sort]);

  // TanStack Virtual returns functions the React Compiler cannot memoize; it skips this component.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  });

  function onSort(key: SortKey) {
    const next: SortState = sort.key === key ? { key, dir: sort.dir === 1 ? -1 : 1 } : { key, dir: 1 };
    if (onSortChange) onSortChange(next);
    else setOwnSort(next);
  }

  const { active, setActive, select, selectedEntries, onKeyDown } = useGridSelection({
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

  function onRowClick(e: MouseEvent, index: number) {
    select(index, e.shiftKey ? "range" : e.ctrlKey || e.metaKey ? "toggle" : "only");
  }

  /** The entries a context-menu action applies to: the selection if the row is in it. */
  function targetsFor(entry: Entry): Entry[] {
    return selected.has(entry.name) ? selectedEntries() : [entry];
  }

  return (
    <div
      ref={gridRef}
      role="grid"
      aria-label="Files"
      aria-multiselectable
      aria-rowcount={rows.length + 1}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="flex min-h-0 flex-1 flex-col rounded-md border text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div role="row" aria-rowindex={1} className={cn(COLUMNS, "h-9 shrink-0 border-b text-xs font-medium text-muted-foreground")}>
        <SortHeader label="Name" column="name" sort={sort} onSort={onSort} />
        <SortHeader label="Size" column="size" sort={sort} onSort={onSort} className="text-right" />
        <SortHeader label="Modified" column="modified" sort={sort} onSort={onSort} />
      </div>
      {rows.length === 0 ? (
        <p className="p-8 text-center text-muted-foreground">This folder is empty.</p>
      ) : (
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
              const entry = rows[item.index];
              const isSelected = selected.has(entry.name);
              const Icon = entry.kind === "folder" ? Folder : File;
              return (
                <ContextMenu key={entry.name}>
                  <ContextMenuTrigger asChild>
                    <div
                      role="row"
                      aria-rowindex={item.index + 2}
                      aria-selected={isSelected}
                      data-active={active === item.index || undefined}
                      onClick={(e) => onRowClick(e, item.index)}
                      onDoubleClick={() => onOpen(entry)}
                      onContextMenu={() => {
                        if (!isSelected) select(item.index, "only");
                      }}
                      className={cn(
                        COLUMNS,
                        "absolute left-0 top-0 w-full cursor-default select-none border-b border-border/50",
                        isSelected ? "bg-accent text-accent-foreground" : "hover:bg-muted/60",
                        active === item.index && "outline outline-1 -outline-offset-1 outline-ring",
                      )}
                      style={{ height: item.size, transform: `translateY(${item.start}px)` }}
                    >
                      <div role="gridcell" className="flex min-w-0 items-center gap-2">
                        <Icon className={cn("size-4 shrink-0", entry.kind === "folder" ? "text-sky-600" : "text-muted-foreground")} aria-hidden />
                        <span className="truncate" title={entry.name}>
                          {entry.name}
                        </span>
                        {entry.kind === "file" && pendingPaths.has(entry.path) && <PendingMark />}
                        {entry.shared && <SharedMark />}
                      </div>
                      <div role="gridcell" className="text-right tabular-nums text-muted-foreground">
                        {entry.kind === "folder" ? "—" : formatBytes(entry.size)}
                      </div>
                      <div role="gridcell" className="truncate text-muted-foreground">
                        {formatDate(entry.modified)}
                      </div>
                    </div>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuItem onSelect={() => onOpen(entry)}>{entry.kind === "folder" || isViewable(entry) || isEditable(entry) ? "Open" : "Download"}</ContextMenuItem>
                    {(isViewable(entry) || isEditable(entry)) && <ContextMenuItem onSelect={() => onAction("download", [entry])}>Download</ContextMenuItem>}
                    {entry.kind === "folder" && <ContextMenuItem onSelect={() => onAction("download", targetsFor(entry))}>Download as ZIP</ContextMenuItem>}
                    {canShare && <ContextMenuItem onSelect={() => onAction("share", [entry])}>Share link…</ContextMenuItem>}
                    <ContextMenuSeparator />
                    <ContextMenuItem disabled={targetsFor(entry).length !== 1} onSelect={() => onAction("rename", [entry])}>
                      Rename
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => onAction("move", targetsFor(entry))}>Move to…</ContextMenuItem>
                    <ContextMenuItem onSelect={() => onAction("copy", targetsFor(entry))}>Copy to…</ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem variant="destructive" onSelect={() => onAction("delete", targetsFor(entry))}>
                      Move to trash
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

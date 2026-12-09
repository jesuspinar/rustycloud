import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, File, Folder } from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { Entry } from "@/api/types";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { formatBytes, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

export type SortKey = "name" | "size" | "modified";
export type FileAction = "open" | "download" | "rename" | "move" | "copy" | "delete";

interface FileListProps {
  entries: Entry[];
  /** Names of the selected entries. */
  selected: ReadonlySet<string>;
  onSelectedChange: (next: Set<string>) => void;
  /** Opens a folder, or downloads a file. */
  onOpen: (entry: Entry) => void;
  onAction: (action: FileAction, entries: Entry[]) => void;
}

const ROW_HEIGHT = 40;
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_6rem_11rem] items-center gap-3 px-3";

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Folders first, then by the chosen column; ties are broken by name. */
function compare(a: Entry, b: Entry, key: SortKey, dir: 1 | -1): number {
  if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
  const byName = collator.compare(a.name, b.name);
  const primary =
    key === "size" ? (a.size ?? 0) - (b.size ?? 0) : key === "modified" ? Date.parse(a.modified) - Date.parse(b.modified) : byName;
  return primary !== 0 ? primary * dir : byName;
}

function SortHeader({
  label,
  column,
  sort,
  onSort,
  className,
}: {
  label: string;
  column: SortKey;
  sort: { key: SortKey; dir: 1 | -1 };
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
export function FileList({ entries, selected, onSelectedChange, onOpen, onAction }: FileListProps) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "name", dir: 1 });
  const [active, setActive] = useState<number | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => [...entries].sort((a, b) => compare(a, b, sort.key, sort.dir)), [entries, sort]);

  // TanStack Virtual returns functions the React Compiler cannot memoize; it skips this component.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  });

  function onSort(key: SortKey) {
    setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: 1 }));
  }

  const selectedEntries = () => rows.filter((e) => selected.has(e.name));

  function select(index: number, mode: "only" | "toggle" | "range") {
    const name = rows[index].name;
    if (mode === "toggle") {
      const next = new Set(selected);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      onSelectedChange(next);
      setAnchor(index);
    } else if (mode === "range" && anchor !== null) {
      const [from, to] = anchor < index ? [anchor, index] : [index, anchor];
      onSelectedChange(new Set(rows.slice(from, to + 1).map((e) => e.name)));
    } else {
      onSelectedChange(new Set([name]));
      setAnchor(index);
    }
    setActive(index);
  }

  function onRowClick(e: MouseEvent, index: number) {
    select(index, e.shiftKey ? "range" : e.ctrlKey || e.metaKey ? "toggle" : "only");
  }

  function moveTo(index: number, extend: boolean) {
    const i = Math.max(0, Math.min(rows.length - 1, index));
    select(i, extend ? "range" : "only");
    virtualizer.scrollToIndex(i);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (rows.length === 0) return;
    const current = active ?? -1;
    switch (e.key) {
      case "ArrowDown":
        moveTo(current + 1, e.shiftKey);
        break;
      case "ArrowUp":
        moveTo(current < 0 ? 0 : current - 1, e.shiftKey);
        break;
      case "Home":
        moveTo(0, e.shiftKey);
        break;
      case "End":
        moveTo(rows.length - 1, e.shiftKey);
        break;
      case "Enter":
        if (active !== null) onOpen(rows[active]);
        break;
      case " ":
        if (active !== null) select(active, "toggle");
        break;
      case "Delete":
        if (selected.size > 0) onAction("delete", selectedEntries());
        break;
      case "F2":
        if (selected.size === 1) onAction("rename", selectedEntries());
        break;
      case "a":
        if (!(e.ctrlKey || e.metaKey)) return;
        onSelectedChange(new Set(rows.map((r) => r.name)));
        break;
      case "Escape":
        onSelectedChange(new Set());
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  /** The entries a context-menu action applies to: the selection if the row is in it. */
  function targetsFor(entry: Entry): Entry[] {
    return selected.has(entry.name) ? selectedEntries() : [entry];
  }

  return (
    <div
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
                    <ContextMenuItem onSelect={() => onOpen(entry)}>{entry.kind === "folder" ? "Open" : "Download"}</ContextMenuItem>
                    {entry.kind === "folder" && <ContextMenuItem onSelect={() => onAction("download", targetsFor(entry))}>Download as ZIP</ContextMenuItem>}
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

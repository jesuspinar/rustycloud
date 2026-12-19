import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, Download, File, Folder } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { Entry } from "@/api/types";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { compare, DEFAULT_SORT, type SortKey, type SortState } from "@/lib/file-sort";
import { formatBytes, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * The read-only folder list of a share page (spec 008 contract §7): sortable name, size and
 * modified columns, virtualized for large folders (SC-006), a Download link per file, and cards
 * on narrow screens. No selection, rename, move or delete.
 */
export function PublicFileList({
  entries,
  onOpen,
  downloadUrl,
}: {
  entries: Entry[];
  /** Opens a folder or a viewable file, or downloads any other file (click or Enter on its name). */
  onOpen: (entry: Entry) => void;
  downloadUrl: (entry: Entry) => string;
}) {
  const narrow = useIsMobile();
  const [sort, setSort] = useState<SortState>(DEFAULT_SORT);
  const rows = useMemo(() => [...entries].sort((a, b) => compare(a, b, sort)), [entries, sort]);
  const scrollRef = useRef<HTMLDivElement>(null);
  // TanStack Virtual returns functions the React Compiler cannot memoize; it skips this component.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => (narrow ? 60 : 44),
    overscan: 10,
  });

  function sortBy(key: SortKey) {
    setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: 1 }));
  }

  const header = (label: string, key: SortKey, className?: string) => {
    const active = sort.key === key;
    const Icon = sort.dir === 1 ? ArrowUp : ArrowDown;
    return (
      <div role="columnheader" aria-sort={active ? (sort.dir === 1 ? "ascending" : "descending") : "none"} className={className}>
        <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => sortBy(key)}>
          {label}
          {active && <Icon className="size-3.5" aria-hidden />}
        </button>
      </div>
    );
  };

  const columns = narrow ? "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3" : "grid grid-cols-[minmax(0,1fr)_6rem_11rem_auto] items-center gap-3 px-3";

  return (
    <div role="table" aria-label="Files" aria-rowcount={rows.length + 1} className="flex min-h-0 flex-1 flex-col rounded-md border text-sm">
      <div role="row" className={cn(columns, "h-9 shrink-0 border-b text-xs font-medium text-muted-foreground")}>
        {header("Name", "name")}
        {!narrow && header("Size", "size", "text-right")}
        {!narrow && header("Modified", "modified")}
        <div role="columnheader">
          <span className="sr-only">Download</span>
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="p-8 text-center text-muted-foreground">This folder is empty.</p>
      ) : (
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
              const entry = rows[item.index];
              const Icon = entry.kind === "folder" ? Folder : File;
              const details = entry.kind === "folder" ? formatDate(entry.modified) : `${formatBytes(entry.size)} · ${formatDate(entry.modified)}`;
              return (
                <div
                  key={entry.name}
                  role="row"
                  aria-rowindex={item.index + 2}
                  className={cn(columns, "absolute left-0 top-0 w-full border-b border-border/50 hover:bg-muted/60")}
                  style={{ height: item.size, transform: `translateY(${item.start}px)` }}
                >
                  <div role="cell" className="flex min-w-0 items-center gap-2">
                    <Icon className={cn("shrink-0", narrow ? "size-6" : "size-4", entry.kind === "folder" ? "text-sky-600" : "text-muted-foreground")} aria-hidden />
                    <div className="min-w-0">
                      <button
                        type="button"
                        className="block max-w-full truncate text-left hover:underline focus-visible:underline focus-visible:outline-none"
                        title={entry.name}
                        onClick={() => onOpen(entry)}
                      >
                        {entry.name}
                      </button>
                      {narrow && <div className="truncate text-xs text-muted-foreground">{details}</div>}
                    </div>
                  </div>
                  {!narrow && (
                    <div role="cell" className="text-right tabular-nums text-muted-foreground">
                      {entry.kind === "folder" ? "—" : formatBytes(entry.size)}
                    </div>
                  )}
                  {!narrow && (
                    <div role="cell" className="truncate text-muted-foreground">
                      {formatDate(entry.modified)}
                    </div>
                  )}
                  <div role="cell" className="flex justify-end">
                    {entry.kind === "file" && (
                      <Button asChild variant="ghost" size="icon" className={narrow ? "size-11" : undefined}>
                        <a href={downloadUrl(entry)} download aria-label={`Download ${entry.name}`} rel="noopener">
                          <Download aria-hidden />
                        </a>
                      </Button>
                    )}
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

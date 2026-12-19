import { useState, type KeyboardEvent } from "react";
import type { Entry } from "@/api/types";

export type FileAction = "open" | "download" | "rename" | "move" | "copy" | "delete" | "share";
export type SelectMode = "only" | "toggle" | "range";

interface Options {
  /** Entries in display order. */
  rows: Entry[];
  selected: ReadonlySet<string>;
  onSelectedChange: (next: Set<string>) => void;
  onOpen: (entry: Entry) => void;
  onAction: (action: FileAction, entries: Entry[]) => void;
  scrollToIndex: (index: number) => void;
}

/**
 * Selection and keyboard handling shared by the wide table and the narrow list, so both
 * answer the same keys (FR-015): ↑ ↓ Home End (Shift extends), Enter, Space, Delete, F2,
 * Ctrl/⌘+A and Escape.
 */
export function useGridSelection({ rows, selected, onSelectedChange, onOpen, onAction, scrollToIndex }: Options) {
  const [active, setActive] = useState<number | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);

  const selectedEntries = () => rows.filter((e) => selected.has(e.name));

  function select(index: number, mode: SelectMode) {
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

  function moveTo(index: number, extend: boolean) {
    const i = Math.max(0, Math.min(rows.length - 1, index));
    select(i, extend ? "range" : "only");
    scrollToIndex(i);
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

  return { active, setActive, select, selectedEntries, onKeyDown };
}

/** What a file list lets its page do directly: put keyboard focus back on a row (spec 004 FR-005). */
export interface FileListHandle {
  /** Makes the row named `name` the active row, scrolls it into view and focuses the list. */
  focusEntry: (name: string) => void;
}

import { Copy, Download, FolderInput, Pencil, Trash2, X } from "lucide-react";
import type { ReactNode } from "react";
import type { Entry } from "@/api/types";
import { Button } from "@/components/ui/button";
import type { FileAction } from "@/hooks/use-grid-selection";
import { cn } from "@/lib/utils";

interface SelectionBarProps {
  selection: Entry[];
  onAction: (action: FileAction, entries: Entry[]) => void;
  /** Ends selection mode without doing anything. */
  onClear: () => void;
}

function Action({ label, short, icon, disabled, destructive, onClick }: { label: string; short: string; icon: ReactNode; disabled?: boolean; destructive?: boolean; onClick: () => void }) {
  return (
    <Button
      variant="ghost"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn("h-14 min-w-11 flex-1 flex-col gap-0.5 px-1 text-xs font-normal", destructive && "text-destructive hover:text-destructive")}
    >
      {icon}
      <span aria-hidden>{short}</span>
    </Button>
  );
}

/**
 * The bar shown at the bottom of the screen while items are selected on a narrow screen
 * (Story 3, contract §5). Two rows, so every button keeps a 44 px target at 360 px wide.
 */
export function SelectionBar({ selection, onAction, onClear }: SelectionBarProps) {
  const n = selection.length;
  const singleFile = n === 1 && selection[0].kind === "file";
  return (
    <div
      role="toolbar"
      aria-label="Selection"
      className="fixed inset-x-0 bottom-0 z-30 border-t bg-background px-2 pb-[max(0.25rem,env(safe-area-inset-bottom))] shadow-[0_-2px_8px_rgb(0_0_0/0.06)]"
    >
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="icon" className="size-11" aria-label="Clear selection" onClick={onClear}>
          <X aria-hidden />
        </Button>
        <span aria-live="polite" className="text-base font-medium">
          {n} selected
        </span>
      </div>
      <div className="flex items-stretch justify-between gap-1">
        <Action label={singleFile ? "Download" : "Download as ZIP"} short="Download" icon={<Download aria-hidden />} onClick={() => onAction("download", selection)} />
        <Action label="Rename" short="Rename" icon={<Pencil aria-hidden />} disabled={n !== 1} onClick={() => onAction("rename", selection)} />
        <Action label="Move" short="Move" icon={<FolderInput aria-hidden />} onClick={() => onAction("move", selection)} />
        <Action label="Copy" short="Copy" icon={<Copy aria-hidden />} onClick={() => onAction("copy", selection)} />
        <Action label="Move to trash" short="Trash" icon={<Trash2 aria-hidden />} destructive onClick={() => onAction("delete", selection)} />
      </div>
    </div>
  );
}

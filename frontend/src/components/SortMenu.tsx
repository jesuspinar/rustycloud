import { ArrowUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { SortKey, SortState } from "@/lib/file-sort";

const KEYS: { key: SortKey; label: string }[] = [
  { key: "name", label: "Name" },
  { key: "size", label: "Size" },
  { key: "modified", label: "Modified" },
];

/**
 * The sort control for the narrow file list, which has no column headers to tap
 * (FR-007, contract §3). It edits the same sort state as the wide table's headers
 * (data-model.md `SortState.key`, `SortState.dir`).
 */
export function SortMenu({ sort, onChange, className }: { sort: SortState; onChange: (sort: SortState) => void; className?: string }) {
  const keyLabel = KEYS.find((k) => k.key === sort.key)!.label;
  const dirLabel = sort.dir === 1 ? "ascending" : "descending";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className={className} aria-label={`Sort: ${keyLabel}, ${dirLabel}`}>
          <ArrowUpDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={sort.key} onValueChange={(key) => onChange({ ...sort, key: key as SortKey })}>
          {KEYS.map((k) => (
            <DropdownMenuRadioItem key={k.key} value={k.key}>
              {k.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup value={String(sort.dir)} onValueChange={(dir) => onChange({ ...sort, dir: dir === "1" ? 1 : -1 })}>
          <DropdownMenuRadioItem value="1">Ascending</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="-1">Descending</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";

export type ConflictChoice = "replace" | "keep_both" | "skip";

interface ConflictDialogProps {
  open: boolean;
  /** The name that is already taken. */
  name: string;
  /** How many more conflicts follow in this batch; offers "apply to all" when > 0. */
  remaining: number;
  /** Moves and copies send the replaced item to the trash; uploads overwrite it. */
  replaceGoesToTrash?: boolean;
  onChoose: (choice: ConflictChoice, applyToAll: boolean) => void;
}

/**
 * Asks what to do when an item with the same name already exists (FR-008): nothing is
 * overwritten without this explicit choice. Closing the dialog skips the item.
 */
export function ConflictDialog({ open, name, remaining, replaceGoesToTrash = false, onChoose }: ConflictDialogProps) {
  const [applyToAll, setApplyToAll] = useState(false);
  const checkboxId = useId();

  function choose(choice: ConflictChoice) {
    const all = remaining > 0 && applyToAll;
    setApplyToAll(false);
    onChoose(choice, all);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) choose("skip");
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>“{name}” already exists</DialogTitle>
          <DialogDescription>
            {replaceGoesToTrash
              ? "Replace it (the existing item moves to the trash), keep both under a new name, or skip this item."
              : "Replace the existing file, keep both under a new name, or skip this item."}
          </DialogDescription>
        </DialogHeader>
        {remaining > 0 && (
          <div className="flex items-center gap-2">
            <input
              id={checkboxId}
              type="checkbox"
              className="size-4 accent-primary"
              checked={applyToAll}
              onChange={(e) => setApplyToAll(e.target.checked)}
            />
            <Label htmlFor={checkboxId}>
              Apply to the {remaining} other conflict{remaining === 1 ? "" : "s"}
            </Label>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => choose("skip")}>
            Skip
          </Button>
          <Button variant="outline" onClick={() => choose("keep_both")}>
            Keep both
          </Button>
          <Button variant="destructive" onClick={() => choose("replace")}>
            Replace
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

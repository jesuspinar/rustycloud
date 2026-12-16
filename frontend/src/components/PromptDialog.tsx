import { useId, useRef, useState, type FormEvent } from "react";
import { FormError } from "@/components/AuthCard";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface PromptDialogProps {
  title: string;
  description?: string;
  label: string;
  initial: string;
  submitLabel: string;
  /** Resolves with an error message to show, or `null` when done (the dialog then closes). */
  onSubmit: (value: string) => Promise<string | null>;
  onClose: () => void;
}

/** Selects a file name without its extension, as file managers do. */
function selectName(input: HTMLInputElement) {
  const dot = input.value.lastIndexOf(".");
  input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
}

/** A small dialog asking for one value: a folder name, a new name or a destination. */
export function PromptDialog({ title, description, label, initial, submitLabel, onSubmit, onClose }: PromptDialogProps) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!value.trim()) return;
    setBusy(true);
    setError(null);
    const message = await onSubmit(value.trim());
    setBusy(false);
    if (message) setError(message);
    else onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        // Focus and select here rather than with autoFocus: in Firefox the input can be focused
        // before its focus handler is attached, and the selection would then be lost.
        onOpenAutoFocus={(e) => {
          const input = inputRef.current;
          if (!input) return;
          e.preventDefault();
          input.focus();
          selectName(input);
        }}
      >
        <form className="grid gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor={id}>{label}</Label>
            <Input ref={inputRef} id={id} value={value} onChange={(e) => setValue(e.target.value)} />
          </div>
          <FormError message={error} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !value.trim()}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

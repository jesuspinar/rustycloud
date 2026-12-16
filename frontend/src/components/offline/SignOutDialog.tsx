import { useRef } from "react";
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
import type { PendingSave } from "@/offline/store";

/**
 * Signing out removes saves kept on this device that have not been uploaded (spec 007 FR-020,
 * contract §5 "Sign-out"). Cancel has focus first.
 */
export function SignOutDialog({ pending, onCancel, onConfirm }: { pending: PendingSave[]; onCancel: () => void; onConfirm: () => void }) {
  const confirming = useRef(false);
  const n = pending.length;
  return (
    <AlertDialog open onOpenChange={(open) => !open && !confirming.current && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Sign out?</AlertDialogTitle>
          <AlertDialogDescription>
            {n} {n === 1 ? "file has changes that are" : "files have changes that are"} not uploaded. Signing out removes them from this device.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="max-h-40 list-disc overflow-auto pl-6 text-sm">
          {pending.map((p) => (
            <li key={p.path} className="break-all">
              {p.name}
            </li>
          ))}
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              confirming.current = true;
              onConfirm();
            }}
          >
            Sign out and remove changes
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

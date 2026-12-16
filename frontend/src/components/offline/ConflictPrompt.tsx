import { TriangleAlert, X } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { editorRoute } from "@/lib/routes";
import { usePendingSaves } from "@/offline/hooks";

/**
 * Shown when the app starts (or the account changes) while saves kept on this device are in
 * conflict, until each is resolved (spec 007 FR-016, contract §5 "Conflict prompt on start").
 * Not modal: the person can keep working and come back to it. Dismissing hides it until the
 * set of conflicts changes or the app is opened again.
 */
export function ConflictPrompt({ onReview }: { onReview?: () => void }) {
  const conflicts = usePendingSaves().filter((p) => p.status === "conflict");
  const key = conflicts
    .map((c) => c.path)
    .sort()
    .join("\n");
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (conflicts.length === 0 || dismissed === key) return null;
  const n = conflicts.length;
  return (
    <section
      role="region"
      aria-label="Changes that need your attention"
      className="fixed bottom-4 left-4 z-30 flex max-w-sm flex-col gap-2 rounded-xl bg-popover p-3 text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/10"
    >
      <div className="flex items-start gap-2">
        <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
        <p className="min-w-0 flex-1 font-medium">
          {n} {n === 1 ? "file needs" : "files need"} your attention
        </p>
        <Button variant="ghost" size="icon" className="size-11 sm:size-7" aria-label="Dismiss" onClick={() => setDismissed(key)}>
          <X aria-hidden />
        </Button>
      </div>
      <ul className="flex flex-col gap-1 pl-6">
        {conflicts.map((c) => (
          <li key={c.path} className="truncate">
            <Link className="underline underline-offset-2" to={editorRoute(c.dir, c.name)}>
              {c.name}
            </Link>
            <span className="text-muted-foreground"> in {c.dir}</span>
          </li>
        ))}
      </ul>
      {onReview && (
        <Button size="sm" variant="outline" className="min-h-11 self-start sm:min-h-8" onClick={onReview}>
          Review
        </Button>
      )}
    </section>
  );
}

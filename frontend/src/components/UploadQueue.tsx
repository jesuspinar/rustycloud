import { CircleAlert, CircleCheck, CircleSlash, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { formatBytes } from "@/lib/format";
import type { UploadItem } from "@/lib/uploads";

function percent(item: UploadItem): number {
  return item.total > 0 ? Math.round((item.loaded / item.total) * 100) : 0;
}

function Row({ item }: { item: UploadItem }) {
  return (
    <li className="grid gap-1 py-2">
      <div className="flex items-center gap-2 text-sm">
        {item.status === "done" && <CircleCheck className="size-4 shrink-0 text-emerald-600" aria-hidden />}
        {item.status === "error" && <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden />}
        {item.status === "skipped" && <CircleSlash className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
        {(item.status === "queued" || item.status === "uploading") && <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
        <span className="min-w-0 flex-1 truncate" title={item.name}>
          {item.name}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {item.status === "uploading" && `${formatBytes(item.loaded)} of ${formatBytes(item.total)}`}
          {item.status === "queued" && "Waiting"}
          {item.status === "done" && "Done"}
          {item.status === "skipped" && "Skipped"}
        </span>
      </div>
      {item.status === "uploading" && <Progress value={percent(item)} aria-label={item.name} />}
      {item.status === "error" && <p className="text-xs text-destructive">{item.error}</p>}
      {item.note && <p className="text-xs text-muted-foreground">{item.note}</p>}
    </li>
  );
}

/** Upload progress, per file, with errors such as a full quota or disk. */
export function UploadQueue({ items, onClear }: { items: UploadItem[]; onClear: () => void }) {
  if (items.length === 0) return null;
  const running = items.filter((i) => i.status === "queued" || i.status === "uploading").length;
  const finished = items.length - running;
  const failed = items.filter((i) => i.status === "error").length;
  return (
    <section aria-label="Uploads" className="w-full max-w-sm rounded-lg border bg-background p-3 shadow-lg">
      <div className="flex items-center justify-between gap-2">
        <p role="status" className="text-sm font-medium">
          {running > 0 ? `Uploading ${finished + 1} of ${items.length}` : `${finished} upload${finished === 1 ? "" : "s"} finished`}
          {failed > 0 && <span className="text-destructive"> · {failed} failed</span>}
        </p>
        {running === 0 && (
          <Button variant="ghost" size="sm" onClick={onClear}>
            Clear
          </Button>
        )}
      </div>
      <ul className="mt-1 max-h-64 divide-y overflow-auto">
        {items.map((item) => (
          <Row key={item.id} item={item} />
        ))}
      </ul>
    </section>
  );
}

import { CloudUpload } from "lucide-react";
import { cn } from "@/lib/utils";

/** A file row's "not uploaded yet" mark (spec 007 FR-003, contract §5 "Files page"). */
export function PendingMark({ className }: { className?: string }) {
  return <CloudUpload role="img" aria-label="Not uploaded yet" className={cn("size-4 shrink-0 text-muted-foreground", className)} />;
}

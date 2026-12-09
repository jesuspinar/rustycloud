import { Upload } from "lucide-react";
import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { sourcesFromDrop, type UploadSource } from "@/lib/uploads";

/** Accepts files and folders dragged onto its area, showing an overlay while dragging. */
export function DropZone({ label, onFiles, children }: { label: string; onFiles: (sources: UploadSource[]) => void; children: ReactNode }) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);

  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onDragEnter={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth.current++;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setDragging(false);
      }}
      onDrop={async (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth.current = 0;
        setDragging(false);
        const sources = await sourcesFromDrop(e.dataTransfer);
        if (sources.length > 0) onFiles(sources);
      }}
    >
      {children}
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-md border-2 border-dashed border-primary bg-primary/5">
          <p className="flex items-center gap-2 rounded-md bg-background px-3 py-2 text-sm font-medium shadow">
            <Upload className="size-4" aria-hidden /> Drop to upload to {label}
          </p>
        </div>
      )}
    </div>
  );
}

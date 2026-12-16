import { CloudOff, CloudUpload, Loader2 } from "lucide-react";
import { lazy, Suspense } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import { env } from "@/offline/env";
import { useConnection, usePendingSaves, useRunPass, useUploading } from "@/offline/hooks";
import { cn } from "@/lib/utils";

// The list and its actions are only downloaded once it is first opened.
const PendingList = lazy(() => import("./PendingList"));

/**
 * The header indicator and the list of saves kept on this device (spec 007 Story 3, FR-017–
 * FR-019, contract §5). The indicator is hidden when nothing waits and the server answers.
 */
export function PendingSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const narrow = useIsMobile();
  const connection = useConnection();
  const pending = usePendingSaves();
  const uploading = useUploading();
  const runPass = useRunPass();
  const offline = connection === "offline";
  const n = pending.length;
  const conflicts = pending.filter((p) => p.status === "conflict").length;
  if (!offline && n === 0 && !open) return null;

  let label = offline ? "Offline" : "";
  if (n > 0) label = offline ? `Offline · ${n} not uploaded` : `${n} not uploaded`;
  const name = conflicts > 0 ? `${label}, ${conflicts} ${conflicts === 1 ? "needs" : "need"} your attention` : label;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {label !== "" && (
        <SheetTrigger asChild>
          <Button variant="ghost" size="sm" className={cn("relative ml-auto gap-1.5", narrow && "min-h-11")} aria-label={name}>
            {uploading ? <Loader2 className="animate-spin" aria-hidden /> : offline ? <CloudOff aria-hidden /> : <CloudUpload aria-hidden />}
            <span>{label}</span>
            {conflicts > 0 && <span className="absolute right-1 top-1 size-2 rounded-full bg-destructive" aria-hidden />}
          </Button>
        </SheetTrigger>
      )}
      <SheetContent side={narrow ? "bottom" : "right"} className={cn(narrow && "max-h-[85svh]")}>
        <SheetHeader>
          <SheetTitle>Changes not uploaded</SheetTitle>
          <SheetDescription>
            {offline ? "You're offline. " : ""}
            {n === 0 ? "Everything is uploaded." : "These changes are saved in this browser and upload automatically."}
          </SheetDescription>
        </SheetHeader>
        <Suspense fallback={<p className="px-4 text-sm text-muted-foreground">Loading…</p>}>
          <PendingList onOpened={() => onOpenChange(false)} />
        </Suspense>
        <SheetFooter>
          {!env().isSecureContext && <p className="text-xs text-muted-foreground">Opening rustycloud without a connection needs HTTPS.</p>}
          {n > 0 && (
            <Button variant="outline" className="min-h-11 sm:min-h-9" disabled={uploading} onClick={() => runPass(true)}>
              Try again now
            </Button>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

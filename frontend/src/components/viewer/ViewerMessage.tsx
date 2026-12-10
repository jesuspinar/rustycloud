import { useId, useState, type FormEvent, type ReactNode } from "react";
import { TriangleAlert, Download, FileLock, ImageOff, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatBytes } from "@/lib/format";

/** Why a file is not shown (contract §4). */
export type ViewerFailure = "decode" | "gone" | "network";

function Panel({ icon, children, role }: { icon: ReactNode; children: ReactNode; role?: "alert" }) {
  return (
    <div className="flex h-full w-full items-center justify-center p-6">
      <div role={role} className="flex max-w-sm flex-col items-center gap-4 rounded-xl bg-popover p-6 text-center text-sm text-popover-foreground ring-1 ring-foreground/10">
        <span className="text-muted-foreground [&_svg]:size-8" aria-hidden>
          {icon}
        </span>
        {children}
      </div>
    </div>
  );
}

function DownloadButton({ onDownload, variant = "outline" }: { onDownload: () => void; variant?: "outline" | "default" }) {
  return (
    <Button variant={variant} className="min-h-11 sm:min-h-9" onClick={onDownload}>
      <Download aria-hidden /> Download
    </Button>
  );
}

const FAILURE_TEXT: Record<ViewerFailure, (name: string) => string> = {
  decode: (name) => {
    const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toUpperCase() : "";
    return `This file can’t be displayed. It may be damaged, not really a${/^[AEIOU]/.test(ext) ? "n" : ""} ${ext} file, or in a format this browser can’t show.`;
  },
  gone: () => "This file is no longer available.",
  network: () => "The file couldn’t be loaded. Check your connection.",
};

/** A file that could not be shown, and what can be done instead (FR-023). */
export function ViewerError({
  reason,
  name,
  onDownload,
  onRetry,
}: {
  reason: ViewerFailure;
  name: string;
  onDownload: () => void;
  onRetry?: () => void;
}) {
  return (
    <Panel role="alert" icon={reason === "decode" ? <ImageOff /> : <TriangleAlert />}>
      <p>{FAILURE_TEXT[reason](name)}</p>
      <div className="flex flex-wrap justify-center gap-2">
        {reason === "network" && onRetry && (
          <Button className="min-h-11 sm:min-h-9" onClick={onRetry}>
            <RotateCw aria-hidden /> Try again
          </Button>
        )}
        {reason !== "gone" && <DownloadButton onDownload={onDownload} />}
      </div>
    </Panel>
  );
}

/** An image over 25 MB: nothing is fetched until the person asks for it (FR-010a). */
export function ConfirmLarge({ size, onView, onDownload }: { size: number; onView: () => void; onDownload: () => void }) {
  return (
    <Panel icon={<TriangleAlert />}>
      <p>
        This image is {formatBytes(size)}. Viewing it uses a lot of data and memory.
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button className="min-h-11 sm:min-h-9" onClick={onView}>
          View anyway
        </Button>
        <DownloadButton onDownload={onDownload} />
      </div>
    </Panel>
  );
}

/**
 * Asks for a PDF's own password (FR-015). The value lives only in this form's state and is
 * handed straight to the PDF reader; it is never stored or sent to the server.
 */
export function PasswordPrompt({
  incorrect,
  onSubmit,
  onDownload,
}: {
  incorrect: boolean;
  onSubmit: (password: string) => void;
  onDownload: () => void;
}) {
  const [password, setPassword] = useState("");
  const id = useId();
  function submit(e: FormEvent) {
    e.preventDefault();
    const value = password;
    setPassword("");
    onSubmit(value);
  }
  return (
    <Panel icon={<FileLock />}>
      <form onSubmit={submit} className="flex w-full flex-col items-stretch gap-3 text-left">
        <p className="text-center">{incorrect ? "Incorrect password. Try again." : "This PDF is protected. Enter its password."}</p>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={id}>Document password</Label>
          <Input
            id={id}
            type="password"
            autoComplete="off"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={incorrect || undefined}
            className="min-h-11 sm:min-h-9"
          />
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Button type="submit" className="min-h-11 sm:min-h-9" disabled={password === ""}>
            Open
          </Button>
          <DownloadButton onDownload={onDownload} />
        </div>
      </form>
    </Panel>
  );
}

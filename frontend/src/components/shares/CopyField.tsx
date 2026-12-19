import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { copyText, shareAddress } from "@/lib/shares";

/** A link's full address, read-only and selectable, with a Copy button (spec 008 contract §8). */
export function CopyField({ url }: { url: string }) {
  const address = shareAddress(url);
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <Input readOnly value={address} aria-label="Link address" className="min-w-0 flex-1 font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
      <Button
        variant="outline"
        size="sm"
        aria-label="Copy link"
        onClick={async () => {
          setCopied(await copyText(address));
        }}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
      </Button>
    </div>
  );
}

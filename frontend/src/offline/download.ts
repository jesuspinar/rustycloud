import { encodeText, type TextMeta } from "@/lib/text-codec";

/**
 * Saves text to the device's downloads, encoded exactly like a save (BOM and line endings
 * kept; spec 007 FR-019, contract §5). Only ever on the person's explicit *Download*.
 */
export function downloadText(name: string, text: string, meta: TextMeta) {
  const blob = new Blob([encodeText(text, meta) as BlobPart], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
  // Give the browser time to start the download before the URL goes away.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

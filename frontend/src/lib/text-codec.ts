/**
 * Turns a stored text file into editor text and back without changing what the person did not
 * change (spec 006 FR-003, FR-011, research R3, contract §6): the UTF-8 byte-order mark and the
 * dominant line-ending style are remembered on load and written back on save; nothing adds or
 * removes a final newline.
 */

export type LineEnding = "\n" | "\r\n" | "\r";

/** What a save must restore (data-model.md "Loaded document.bom", ".lineEnding"). */
export interface TextMeta {
  bom: boolean;
  lineEnding: LineEnding;
}

export type Decoded = { ok: true; text: string; meta: TextMeta } | { ok: false; reason: "not-text" };

const BOM = [0xef, 0xbb, 0xbf] as const;

function hasBom(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === BOM[0] && bytes[1] === BOM[1] && bytes[2] === BOM[2];
}

/** The most common line break in `text`; ties and texts without breaks count as `\n`. */
function dominantLineEnding(text: string): LineEnding {
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13) {
      if (text.charCodeAt(i + 1) === 10) {
        crlf++;
        i++;
      } else {
        cr++;
      }
    } else if (c === 10) {
      lf++;
    }
  }
  if (crlf > lf && crlf > cr) return "\r\n";
  if (cr > lf && cr > crlf) return "\r";
  return "\n";
}

/**
 * Decodes a stored file for the editor. Returns `not-text` for anything that is not valid UTF-8
 * or that contains a NUL character, which marks binary data a text field would corrupt.
 * The returned text uses `\n` only (data-model.md "Loaded document.baseline").
 */
export function decodeText(bytes: Uint8Array): Decoded {
  const bom = hasBom(bytes);
  let raw: string;
  try {
    raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bom ? bytes.subarray(3) : bytes);
  } catch {
    return { ok: false, reason: "not-text" };
  }
  if (raw.includes("\u0000")) return { ok: false, reason: "not-text" };
  const lineEnding = dominantLineEnding(raw);
  return { ok: true, text: raw.replace(/\r\n?/g, "\n"), meta: { bom, lineEnding } };
}

/** Encodes editor text for saving, in the file's own line-ending style and with its BOM. */
export function encodeText(text: string, meta: TextMeta): Uint8Array {
  let body = text.replace(/\r\n?/g, "\n");
  if (meta.lineEnding !== "\n") body = body.replace(/\n/g, meta.lineEnding);
  const encoded = new TextEncoder().encode(body);
  // A view in this realm's Uint8Array, without copying: some environments' TextEncoder returns
  // arrays from another realm, which then fail identity-based checks.
  if (!meta.bom) return new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  const out = new Uint8Array(encoded.length + 3);
  out.set(BOM, 0);
  out.set(encoded, 3);
  return out;
}

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decodeText, encodeText, type TextMeta } from "@/lib/text-codec";

// Spec 006 FR-003, FR-011, SC-006; research R3; contract §6; data-model.md
// "Loaded document.bom", ".lineEnding", ".baseline".

const FIXTURES = join(__dirname, "fixtures", "editor-text");
const fixture = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));
const bytes = (s: string) => new TextEncoder().encode(s);
/** Byte equality that ignores which realm created each array (jsdom vs Node). */
const hex = (a: Uint8Array) => Buffer.from(a.subarray(0, 64)).toString("hex");
const sameBytes = (a: Uint8Array, b: Uint8Array) => expect(Buffer.from(a).equals(Buffer.from(b)), `${hex(a)} vs ${hex(b)}`).toBe(true);

function decoded(input: Uint8Array) {
  const result = decodeText(input);
  if (!result.ok) throw new Error(`expected text, got ${result.reason}`);
  return result;
}

describe("decodeText", () => {
  it("decodes plain UTF-8 with LF line endings", () => {
    const r = decoded(fixture("a-notes.txt"));
    expect(r.text).toBe("Milk\nEggs\nBread\n");
    expect(r.meta).toEqual({ bom: false, lineEnding: "\n" });
  });

  it("normalizes CRLF to \\n and remembers the style (Loaded document.lineEnding, .baseline)", () => {
    const r = decoded(fixture("c-windows.txt"));
    expect(r.text).toBe("line one\nline two\nline three\n");
    expect(r.meta.lineEnding).toBe("\r\n");
  });

  it("strips and remembers a UTF-8 BOM (Loaded document.bom)", () => {
    const r = decoded(fixture("d-bom.md"));
    expect(r.text.startsWith("#")).toBe(true);
    expect(r.text).not.toContain("﻿");
    expect(r.meta).toEqual({ bom: true, lineEnding: "\r\n" });
  });

  it("detects lone CR files", () => {
    expect(decoded(bytes("a\rb\rc")).meta.lineEnding).toBe("\r");
    expect(decoded(bytes("a\rb\rc")).text).toBe("a\nb\nc");
  });

  it("uses the dominant style for mixed files", () => {
    const r = decoded(fixture("f-mixed-endings.txt"));
    expect(r.meta.lineEnding).toBe("\n");
    expect(r.text).toBe("lf one\nlf two\ncrlf\nlone cr\nlf three\n");
    expect(decoded(bytes("a\r\nb\r\nc\n")).meta.lineEnding).toBe("\r\n");
  });

  it("defaults to \\n for ties and for text without line breaks", () => {
    expect(decoded(bytes("a\r\nb\nc")).meta.lineEnding).toBe("\n");
    expect(decoded(bytes("single line")).meta.lineEnding).toBe("\n");
    expect(decoded(fixture("g-empty.txt"))).toEqual({ ok: true, text: "", meta: { bom: false, lineEnding: "\n" } });
  });

  it("keeps a missing final newline missing", () => {
    expect(decoded(fixture("e-no-final-newline.txt")).text).toBe("first\nsecond");
  });

  it("refuses text that is not valid UTF-8", () => {
    expect(decodeText(fixture("h-latin1.txt"))).toEqual({ ok: false, reason: "not-text" });
  });

  it("refuses binary data, including valid UTF-8 that contains NUL", () => {
    expect(decodeText(fixture("i-binary.txt"))).toEqual({ ok: false, reason: "not-text" });
    expect(decodeText(bytes("abc\u0000def"))).toEqual({ ok: false, reason: "not-text" });
  });

  it("decodes non-ASCII UTF-8 exactly", () => {
    expect(decoded(bytes("Café naïve 🌍\n")).text).toBe("Café naïve 🌍\n");
  });
});

describe("encodeText", () => {
  const meta = (m: Partial<TextMeta> = {}): TextMeta => ({ bom: false, lineEnding: "\n", ...m });

  it("writes the recorded line ending and BOM back", () => {
    sameBytes(encodeText("a\nb\n", meta({ lineEnding: "\r\n" })), bytes("a\r\nb\r\n"));
    sameBytes(encodeText("a\nb", meta({ lineEnding: "\r" })), bytes("a\rb"));
    sameBytes(encodeText("x\n", meta({ bom: true })), new Uint8Array([0xef, 0xbb, 0xbf, 0x78, 0x0a]));
  });

  it("normalizes any CR that slipped into the text before applying the style", () => {
    sameBytes(encodeText("a\r\nb\rc\n", meta({ lineEnding: "\r\n" })), bytes("a\r\nb\r\nc\r\n"));
  });

  it("writes an empty text as zero bytes", () => {
    sameBytes(encodeText("", meta()), new Uint8Array(0));
  });
});

describe("round trip (SC-006, contract §6)", () => {
  const editable = readdirSync(FIXTURES).filter((n) => /\.(txt|md)$/i.test(n) && !["h-latin1.txt", "i-binary.txt"].includes(n));

  it.each(editable.filter((n) => n !== "f-mixed-endings.txt"))("%s is byte-identical after decode and encode", (name) => {
    const original = fixture(name);
    const r = decoded(original);
    sameBytes(encodeText(r.text, r.meta), original);
  });

  it("saves a mixed-ending file in its dominant style", () => {
    const r = decoded(fixture("f-mixed-endings.txt"));
    expect(new TextDecoder().decode(encodeText(r.text, r.meta))).toBe("lf one\nlf two\ncrlf\nlone cr\nlf three\n");
  });

  it("decodes and encodes 4.9 MB within 200 ms", () => {
    const line = "Line: the quick brown fox jumps over the lazy dog.\r\n";
    const big = bytes(line.repeat(Math.floor(4_900_000 / line.length)));
    const start = performance.now();
    const r = decoded(big);
    const out = encodeText(r.text, r.meta);
    const elapsed = performance.now() - start;
    sameBytes(out, big);
    expect(elapsed).toBeLessThan(200);
  });
});

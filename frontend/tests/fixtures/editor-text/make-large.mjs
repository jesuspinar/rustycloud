// Writes the large editor fixtures for manual checks (spec 006 quickstart §0, §8) into
// `large/` next to this script. They are generated rather than committed (about 10 MB).
//
//   node tests/fixtures/editor-text/make-large.mjs
//
// - j-big.txt:      4 900 000 bytes, editable (just under the 5 MB limit), for SC-003
// - k-too-big.txt:  5 100 000 bytes, over the limit, downloads instead (FR-003)
// - l-one-line.txt: a single 100 000-character line (long-line edge case)
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const out = join(dirname(fileURLToPath(import.meta.url)), "large");
mkdirSync(out, { recursive: true });

/** `size` bytes of numbered ASCII lines, each ending in "\n". */
function lines(size) {
  const parts = [];
  let total = 0;
  for (let i = 1; total < size; i++) {
    const line = `Line ${i}: the quick brown fox jumps over the lazy dog.\n`;
    parts.push(line);
    total += line.length;
  }
  return Buffer.from(parts.join("")).subarray(0, size);
}

writeFileSync(join(out, "j-big.txt"), lines(4_900_000));
writeFileSync(join(out, "k-too-big.txt"), lines(5_100_000));
writeFileSync(join(out, "l-one-line.txt"), Buffer.from("x".repeat(100_000) + "\n"));
console.log(`Wrote j-big.txt, k-too-big.txt and l-one-line.txt to ${out}`);

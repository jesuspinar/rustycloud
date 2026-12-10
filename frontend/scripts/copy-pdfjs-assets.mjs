// Copies the data files PDF.js fetches at run time into `public/assets/pdfjs-<version>/`, so Vite
// puts them in `dist/` and the server embeds them (specs/004-file-preview-viewer research R5,
// contract §6). The folder name carries the version, so `/assets/` immutable caching is safe.
//
// Only the pure-JS decoder fallbacks are copied from `wasm/`: the viewer runs PDF.js with
// `useWasm: false`, so the CSP needs no `'wasm-unsafe-eval'` (research R4).

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = join(root, "node_modules", "pdfjs-dist");
const { version } = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
const publicAssets = join(root, "public", "assets");
const target = join(publicAssets, `pdfjs-${version}`);

// Remove copies for other versions (and a stale copy of this one).
if (existsSync(publicAssets)) {
  for (const name of readdirSync(publicAssets)) {
    if (name.startsWith("pdfjs-")) rmSync(join(publicAssets, name), { recursive: true, force: true });
  }
}

for (const dir of ["cmaps", "standard_fonts", "iccs"]) {
  cpSync(join(pkgDir, dir), join(target, dir), { recursive: true });
}
mkdirSync(join(target, "wasm"), { recursive: true });
for (const file of ["openjpeg_nowasm_fallback.js", "jbig2_nowasm_fallback.js"]) {
  cpSync(join(pkgDir, "wasm", file), join(target, "wasm", file));
}

console.log(`copied PDF.js ${version} data files to public/assets/pdfjs-${version}/`);

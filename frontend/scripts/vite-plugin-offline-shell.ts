import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";

/**
 * Builds the offline shell's service worker (spec 007 research R2): emits `src/sw/sw.ts` as
 * `/sw.js` and writes into it the list of this build's files to keep (`self.__SHELL__`) and a
 * version that changes whenever any of them changes. Kept: `index.html`, the public root files
 * (`theme-init.js`) and every JS, CSS and font file, lazy chunks included. Left out: the PDF
 * viewer's files (several MB, not used offline), source maps, dotfiles and the worker itself.
 */

export interface ShellManifest {
  version: string;
  files: string[];
}

const PLACEHOLDER = "self.__SHELL__";
const KEPT = /\.(?:js|mjs|css|woff2?|ttf|otf|html|svg|ico|png|webmanifest)$/;

type BundleFile = { type: string; fileName: string; code?: string; source?: string | Uint8Array };

/** The public root's own files (not folders: `assets/pdfjs-*` stays out), with their contents. */
function publicFiles(dir: string): { name: string; content: Buffer }[] {
  if (!dir) return [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => !n.startsWith(".") && KEPT.test(n) && statSync(join(dir, n)).isFile())
    .map((name) => ({ name, content: readFileSync(join(dir, name)) }));
}

export function offlineShell(): Plugin {
  let publicDir = "";
  let root = "";
  let building = false;
  return {
    name: "rustycloud-offline-shell",
    configResolved(config) {
      publicDir = config.publicDir;
      root = config.root ?? "";
      building = config.command === "build";
    },
    buildStart() {
      if (building) this.emitFile({ type: "chunk", id: resolve(root, "src/sw/sw.ts"), fileName: "sw.js" });
    },
    generateBundle(_options, bundle) {
      const files = bundle as unknown as Record<string, BundleFile>;
      const sw = files["sw.js"];
      if (!sw || sw.type !== "chunk" || typeof sw.code !== "string") return this.error("sw.js was not built");
      if (/^\s*(?:import|export)\b/m.test(sw.code)) {
        return this.error("sw.js must run as a classic script: it has import or export statements (research R2)");
      }
      if (!sw.code.includes(PLACEHOLDER)) return this.error(`sw.js does not read ${PLACEHOLDER}`);

      const kept = new Set<string>(["/index.html"]);
      for (const f of Object.values(files)) {
        const name = f.fileName;
        // The PDF viewer's engine, worker and styles (`pdf-*`, `pdf.worker-*`, `pdf_viewer-*`) are
        // several MB and the viewer is not part of offline use.
        if (name === "sw.js" || name.endsWith(".map") || /pdf/i.test(name) || name.split("/").some((s) => s.startsWith("."))) continue;
        if (KEPT.test(name)) kept.add(`/${name}`);
      }
      const hash = createHash("sha256");
      for (const p of publicFiles(publicDir)) {
        kept.add(`/${p.name}`);
        hash.update(p.name).update(p.content);
      }
      const list = [...kept].sort();
      for (const name of list) hash.update(name);
      const manifest: ShellManifest = { version: hash.digest("hex").slice(0, 16), files: list };
      sw.code = sw.code.replace(PLACEHOLDER, JSON.stringify(manifest));
    },
  };
}

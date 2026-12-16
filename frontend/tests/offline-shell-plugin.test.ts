import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { offlineShell, type ShellManifest } from "../scripts/vite-plugin-offline-shell";

// Spec 007 research R2, data-model.md "Shell cache.name", "Shell cache.contents".

let publicDir: string;
beforeEach(() => {
  publicDir = mkdtempSync(join(tmpdir(), "rc-public-"));
  writeFileSync(join(publicDir, "theme-init.js"), "/* theme */");
  writeFileSync(join(publicDir, ".gitkeep"), "");
  mkdirSync(join(publicDir, "assets", "pdfjs-6.5.438", "cmaps"), { recursive: true });
  writeFileSync(join(publicDir, "assets", "pdfjs-6.5.438", "cmaps", "a.bcmap"), "x");
});
afterEach(() => rmSync(publicDir, { recursive: true, force: true }));

const SW_CODE = 'const shell = self.__SHELL__;\nself.addEventListener("install", () => {});\n';

function bundle(extra: Record<string, unknown> = {}) {
  return {
    "sw.js": { type: "chunk", fileName: "sw.js", code: SW_CODE },
    "assets/index-aaa.js": { type: "chunk", fileName: "assets/index-aaa.js", code: "app" },
    "assets/TextEditor-bbb.js": { type: "chunk", fileName: "assets/TextEditor-bbb.js", code: "editor" },
    "assets/MarkdownPreview-ccc.js": { type: "chunk", fileName: "assets/MarkdownPreview-ccc.js", code: "md" },
    "assets/index-ddd.css": { type: "asset", fileName: "assets/index-ddd.css", source: "css" },
    "assets/geist-eee.woff2": { type: "asset", fileName: "assets/geist-eee.woff2", source: new Uint8Array([1]) },
    "assets/index-aaa.js.map": { type: "asset", fileName: "assets/index-aaa.js.map", source: "{}" },
    "index.html": { type: "asset", fileName: "index.html", source: "<html></html>" },
    ...extra,
  } as Record<string, { type: string; fileName: string; code?: string; source?: unknown }>;
}

function run(b = bundle()) {
  const plugin = offlineShell();
  const errors: string[] = [];
  const ctx = {
    error(msg: string) {
      errors.push(msg);
      throw new Error(msg);
    },
    emitFile: () => "id",
  };
  (plugin.configResolved as (c: unknown) => void)({ publicDir, command: "build" });
  (plugin.generateBundle as (this: unknown, o: unknown, b: unknown) => void).call(ctx, {}, b);
  const code = b["sw.js"].code!;
  const json = code.match(/const shell = (\{.*\});/)![1];
  return { manifest: JSON.parse(json) as ShellManifest, code, errors };
}

describe("offline shell plugin", () => {
  it("precaches index.html, theme-init.js and every JS, CSS and font file, lazy chunks included", () => {
    const { manifest } = run();
    expect(manifest.files.sort()).toEqual(
      [
        "/index.html",
        "/theme-init.js",
        "/assets/index-aaa.js",
        "/assets/TextEditor-bbb.js",
        "/assets/MarkdownPreview-ccc.js",
        "/assets/index-ddd.css",
        "/assets/geist-eee.woff2",
      ].sort(),
    );
  });

  it("leaves the PDF viewer's files, source maps, dotfiles and the worker itself out", () => {
    const { manifest } = run(
      bundle({
        "assets/pdfjs-x.js": { type: "chunk", fileName: "assets/pdfjs-x.js", code: "p" },
        "assets/pdf-abc.js": { type: "chunk", fileName: "assets/pdf-abc.js", code: "p" },
        "assets/pdf.worker.min-abc.mjs": { type: "asset", fileName: "assets/pdf.worker.min-abc.mjs", source: "p" },
        "assets/pdf_viewer-abc.css": { type: "asset", fileName: "assets/pdf_viewer-abc.css", source: "p" },
      }),
    );
    expect(manifest.files.some((f) => /pdf/i.test(f))).toBe(false);
    expect(manifest.files.some((f) => f.endsWith(".map") || f.includes(".gitkeep") || f === "/sw.js")).toBe(false);
  });

  it("changes the version when any file changes", () => {
    const a = run().manifest.version;
    const b = run(bundle({ "assets/index-aaa.js": { type: "chunk", fileName: "assets/index-zzz.js", code: "app" } })).manifest.version;
    writeFileSync(join(publicDir, "theme-init.js"), "/* theme 2 */");
    const c = run().manifest.version;
    expect(a).toMatch(/^[0-9a-f]{12,}$/);
    expect(b).not.toBe(a);
    expect(c).not.toBe(a);
  });

  it("refuses a worker with import or export statements (it must run as a classic script)", () => {
    expect(() => run(bundle({ "sw.js": { type: "chunk", fileName: "sw.js", code: 'import x from "./y.js";\nconst shell = self.__SHELL__;' } }))).toThrow(/classic/);
  });
});

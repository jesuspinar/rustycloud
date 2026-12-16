import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { strategy } from "@/sw/strategy";

// Spec 007 contract §2 `strategy()` table, research R3, data-model.md "Shell cache.contents",
// FR-028.

const origin = "https://cloud.example";
const precache = new Set(["/index.html", "/theme-init.js", "/assets/index-abc.js", "/assets/index-abc.css"]);
const req = (url: string, method = "GET", mode: RequestMode = "cors") => ({ url: url.startsWith("http") ? url : origin + url, method, mode });
const decide = (url: string, method?: string, mode?: RequestMode) => strategy(req(url, method, mode), { origin, precache });

describe("strategy (contract §2)", () => {
  it.each([
    ["1: not GET", "/assets/index-abc.js", "POST", "cors", "pass"],
    ["1: a PUT upload", "/api/v1/content/a.txt", "PUT", "cors", "pass"],
    ["2: cross-origin", "https://cdn.example/assets/index-abc.js", "GET", "cors", "pass"],
    ["3: API request", "/api/v1/tree/Notes", "GET", "cors", "pass"],
    ["3: download navigation", "/api/v1/content/Notes/a.txt", "GET", "navigate", "pass"],
    ["3: ZIP navigation", "/api/v1/archive?dir=/", "GET", "navigate", "pass"],
    ["3: WebDAV", "/dav/files/a.txt", "GET", "cors", "pass"],
    ["3: WebDAV root navigation", "/dav", "GET", "navigate", "pass"],
    ["3: health", "/healthz", "GET", "cors", "pass"],
    ["4: precached script", "/assets/index-abc.js", "GET", "cors", "cache-first"],
    ["4: precached theme script", "/theme-init.js", "GET", "no-cors", "cache-first"],
    ["5: app navigation", "/files/Notes?edit=a.txt", "GET", "navigate", "network-first"],
    ["5: root navigation", "/", "GET", "navigate", "network-first"],
    ["6: pdf.js data", "/assets/pdfjs-6.5.438/cmaps/Adobe-CNS1-0.bcmap", "GET", "cors", "pass"],
    ["6: unknown asset", "/assets/other.js", "GET", "cors", "pass"],
  ] as const)("row %s → %s", (_, url, method, mode, expected) => {
    expect(decide(url, method, mode as RequestMode)).toBe(expected);
  });

  it("ignores the query string when matching the precache list", () => {
    expect(decide("/assets/index-abc.js?v=1")).toBe("cache-first");
  });
});

describe("the service worker never stores user data (FR-028)", () => {
  const source = readFileSync(join(__dirname, "..", "src", "sw", "sw.ts"), "utf8");
  it("writes to the cache only with addAll at install", () => {
    expect(source).not.toMatch(/\.put\s*\(/);
    expect(source.match(/\.addAll\s*\(/g)).toHaveLength(1);
    expect(source).toMatch(/addEventListener\(\s*"install"/);
  });
  it("never clones a fetched response into a cache", () => {
    expect(source).not.toMatch(/\.clone\s*\(/);
  });
});

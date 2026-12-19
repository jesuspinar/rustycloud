import { describe, expect, it } from "vitest";
import html from "../index.html?raw";

const doc = new DOMParser().parseFromString(html, "text/html");

describe("index.html (contract C3)", () => {
  it("has a light theme-color meta in <head> for the script to rewrite", () => {
    const meta = doc.head.querySelector('meta[name="theme-color"]');
    expect(meta?.getAttribute("content")).toBe("#ffffff");
  });

  it("loads /theme-init.js as a blocking classic script in <head>", () => {
    const script = doc.head.querySelector('script[src="/theme-init.js"]');
    expect(script).not.toBeNull();
    expect(script!.getAttribute("type")).toBeNull();
    expect(script!.hasAttribute("async")).toBe(false);
    expect(script!.hasAttribute("defer")).toBe(false);
  });

  it("runs theme-init.js before the module entry", () => {
    const scripts = [...doc.querySelectorAll("script")];
    const init = scripts.findIndex((s) => s.getAttribute("src") === "/theme-init.js");
    const entry = scripts.findIndex((s) => s.getAttribute("type") === "module");
    expect(init).toBeGreaterThanOrEqual(0);
    expect(entry).toBeGreaterThan(init);
  });

  it("has no inline scripts (CSP script-src 'self')", () => {
    const inline = [...doc.querySelectorAll("script")].filter((s) => !s.src && s.textContent?.trim());
    expect(inline).toEqual([]);
  });
});

describe("index.html (spec 008 contract §2)", () => {
  it("never sends the page address as a referrer", () => {
    expect(doc.head.querySelector('meta[name="referrer"]')?.getAttribute("content")).toBe("no-referrer");
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { APPEARANCE_CASES, THROWING_STORAGE, type AppearanceCase } from "./appearance-cases";
import { setDeviceDark } from "./helpers";
import SCRIPT from "../public/theme-init.js?raw";

const KEY = "rustycloud.appearance";

/** Runs the pre-paint script the way a classic `<script>` would: once, at top level. */
function runScript() {
  new Function(SCRIPT)();
}

function seed(c: Pick<AppearanceCase, "stored" | "device">) {
  if (c.device === "NO_MATCHMEDIA") vi.stubGlobal("matchMedia", undefined);
  else setDeviceDark(c.device);
  if (c.stored === "THROWS") vi.stubGlobal("localStorage", THROWING_STORAGE);
  else if (c.stored !== null) localStorage.setItem(KEY, c.stored);
}

function themeColor() {
  return document.querySelector('meta[name="theme-color"]')?.getAttribute("content");
}

afterEach(() => vi.unstubAllGlobals());

describe("theme-init.js resolution table (contracts C2, C4)", () => {
  it.each(APPEARANCE_CASES)("$name", (c) => {
    seed(c);
    runScript();
    const html = document.documentElement;
    expect(html.classList.contains("dark")).toBe(c.dark);
    expect(html.style.colorScheme).toBe(c.colorScheme);
    expect(themeColor()).toBe(c.themeColor);
  });
});

describe("theme-init.js robustness (contract C4)", () => {
  it("does not throw when reading window.localStorage itself throws", () => {
    setDeviceDark(true);
    const original = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    try {
      expect(runScript).not.toThrow();
      expect(document.documentElement.classList.contains("dark")).toBe(true);
    } finally {
      if (original) Object.defineProperty(window, "localStorage", original);
    }
  });

  it("does not throw when matchMedia itself throws", () => {
    vi.stubGlobal("matchMedia", () => {
      throw new Error("nope");
    });
    expect(runScript).not.toThrow();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("defines no globals", () => {
    setDeviceDark(false);
    const before = new Set(Object.keys(window));
    runScript();
    expect(Object.keys(window).filter((k) => !before.has(k))).toEqual([]);
  });

  it("never writes to storage", () => {
    setDeviceDark(true);
    runScript();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("creates the theme-color meta when absent and updates it when present", () => {
    setDeviceDark(true);
    runScript();
    expect(document.querySelectorAll('meta[name="theme-color"]')).toHaveLength(1);
    expect(themeColor()).toBe("#0a0a0a");
    setDeviceDark(false);
    runScript();
    expect(document.querySelectorAll('meta[name="theme-color"]')).toHaveLength(1);
    expect(themeColor()).toBe("#ffffff");
  });
});

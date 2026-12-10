import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppearanceStore, STORAGE_KEY } from "@/lib/appearance";
import { APPEARANCE_CASES, THROWING_STORAGE, type AppearanceCase } from "./appearance-cases";
import { fireDeviceChange, setDeviceDark } from "./helpers";

/** Puts storage and the device setting into the state a table row describes. */
function seed(c: Pick<AppearanceCase, "stored" | "device">) {
  if (c.device === "NO_MATCHMEDIA") vi.stubGlobal("matchMedia", undefined);
  else setDeviceDark(c.device);
  if (c.stored === "THROWS") vi.stubGlobal("localStorage", THROWING_STORAGE);
  else if (c.stored !== null) localStorage.setItem(STORAGE_KEY, c.stored);
}

function themeColor() {
  return document.querySelector('meta[name="theme-color"]')?.getAttribute("content");
}

function expectApplied(dark: boolean) {
  const html = document.documentElement;
  expect(html.classList.contains("dark")).toBe(dark);
  expect(html.style.colorScheme).toBe(dark ? "dark" : "light");
  expect(themeColor()).toBe(dark ? "#0a0a0a" : "#ffffff");
}

let stores: ReturnType<typeof createAppearanceStore>[] = [];
function store() {
  const s = createAppearanceStore(window);
  stores.push(s);
  return s;
}

beforeEach(() => setDeviceDark(false));
afterEach(() => {
  for (const s of stores) s.stop();
  stores = [];
  vi.unstubAllGlobals();
});

describe("resolution table (contract C2)", () => {
  it.each(APPEARANCE_CASES)("$name", (c) => {
    seed(c);
    store().start();
    const html = document.documentElement;
    expect(html.classList.contains("dark")).toBe(c.dark);
    expect(html.style.colorScheme).toBe(c.colorScheme);
    expect(themeColor()).toBe(c.themeColor);
  });

  it("updates an existing theme-color meta instead of adding another", () => {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.content = "#ffffff";
    document.head.append(meta);
    setDeviceDark(true);
    store().start();
    expect(document.querySelectorAll('meta[name="theme-color"]')).toHaveLength(1);
    expect(meta.content).toBe("#0a0a0a");
  });
});

describe("reading the stored choice (data-model Appearance choice.choice)", () => {
  it.each([
    [null, "system"],
    ["", "system"],
    ["bogus", "system"],
    ["SYSTEM", "system"],
    ["system", "system"],
    ["light", "light"],
    ["dark", "dark"],
  ])("stored %j reads as %s", (stored, expected) => {
    if (stored !== null) localStorage.setItem(STORAGE_KEY, stored);
    expect(store().getChoice()).toBe(expected);
  });

  it("reads as system when storage throws", () => {
    vi.stubGlobal("localStorage", THROWING_STORAGE);
    expect(store().getChoice()).toBe("system");
  });
});

describe("setChoice (contract C1)", () => {
  it.each(["light", "dark", "system"] as const)("stores %s under the key and applies it", (choice) => {
    setDeviceDark(true);
    const s = store();
    s.setChoice(choice);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(choice);
    expect(s.getChoice()).toBe(choice);
    expectApplied(choice !== "light");
  });

  it("writes system explicitly instead of removing the key", () => {
    const s = store();
    s.setChoice("dark");
    s.setChoice("system");
    expect(localStorage.getItem(STORAGE_KEY)).toBe("system");
  });

  it("keeps the choice in memory when storage cannot be written", () => {
    vi.stubGlobal("localStorage", THROWING_STORAGE);
    const s = store();
    expect(() => s.setChoice("dark")).not.toThrow();
    expect(s.getChoice()).toBe("dark");
    expectApplied(true);
  });

  it("notifies subscribers", () => {
    const s = store();
    const fn = vi.fn();
    const unsubscribe = s.subscribe(fn);
    s.setChoice("dark");
    expect(fn).toHaveBeenCalledTimes(1);
    unsubscribe();
    s.setChoice("light");
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("device setting (data-model Device setting.deviceDark)", () => {
  it("is light when matchMedia is missing", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(() => store().start()).not.toThrow();
    expectApplied(false);
  });
});

describe("following the device setting (contract C5, FR-005)", () => {
  it("follows device changes while the choice is system", () => {
    const s = store();
    s.start();
    expectApplied(false);
    fireDeviceChange(true);
    expectApplied(true);
    fireDeviceChange(false);
    expectApplied(false);
  });

  it("notifies subscribers on a device change", () => {
    const s = store();
    s.start();
    const fn = vi.fn();
    s.subscribe(fn);
    fireDeviceChange(true);
    expect(fn).toHaveBeenCalled();
  });

  it.each(["light", "dark"] as const)("ignores device changes while the choice is %s", (choice) => {
    const s = store();
    s.start();
    s.setChoice(choice);
    fireDeviceChange(true);
    expectApplied(choice === "dark");
    fireDeviceChange(false);
    expectApplied(choice === "dark");
  });

  it("stops following after stop()", () => {
    const s = store();
    s.start();
    s.stop();
    fireDeviceChange(true);
    expectApplied(false);
  });

  it("start() twice does not double-subscribe", () => {
    const s = store();
    s.start();
    s.start();
    const fn = vi.fn();
    s.subscribe(fn);
    fireDeviceChange(true);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("syncing with other tabs (contract C5, FR-012)", () => {
  function fromOtherTab(key: string | null, value: string | null) {
    if (key === STORAGE_KEY && value !== null) localStorage.setItem(key, value);
    if (key === null) localStorage.clear();
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
  }

  it("applies a choice written by another tab and notifies subscribers", () => {
    const s = store();
    s.start();
    const fn = vi.fn();
    s.subscribe(fn);
    fromOtherTab(STORAGE_KEY, "dark");
    expect(s.getChoice()).toBe("dark");
    expectApplied(true);
    expect(fn).toHaveBeenCalled();
  });

  it("treats cleared storage as system", () => {
    setDeviceDark(false);
    const s = store();
    s.start();
    s.setChoice("dark");
    fromOtherTab(null, null);
    expect(s.getChoice()).toBe("system");
    expectApplied(false);
  });

  it("drops an unsaved in-memory choice when another tab writes one", () => {
    const s = store();
    s.start();
    vi.stubGlobal("localStorage", THROWING_STORAGE);
    s.setChoice("dark");
    vi.unstubAllGlobals();
    setDeviceDark(false);
    fromOtherTab(STORAGE_KEY, "light");
    expect(s.getChoice()).toBe("light");
  });

  it("ignores other keys", () => {
    const s = store();
    s.start();
    const fn = vi.fn();
    s.subscribe(fn);
    window.dispatchEvent(new StorageEvent("storage", { key: "something.else", newValue: "dark" }));
    expect(fn).not.toHaveBeenCalled();
    expectApplied(false);
  });

  it("stops listening after stop()", () => {
    const s = store();
    s.start();
    s.stop();
    fromOtherTab(STORAGE_KEY, "dark");
    expectApplied(false);
  });
});

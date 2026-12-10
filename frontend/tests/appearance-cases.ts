/**
 * The resolution table of contract C2 (specs/003-dark-mode-settings/contracts/appearance.md),
 * shared by the tests of `src/lib/appearance.ts` and `public/theme-init.js` so the two twins
 * cannot drift apart (research R3).
 */

/** What is in storage: a string, nothing, or a storage that throws on read. */
export type Stored = string | null | "THROWS";
/** What the device reports: dark, light, or no `matchMedia` at all. */
export type Device = boolean | "NO_MATCHMEDIA";

export interface AppearanceCase {
  name: string;
  stored: Stored;
  device: Device;
  dark: boolean;
  colorScheme: "light" | "dark";
  themeColor: "#ffffff" | "#0a0a0a";
}

const LIGHT = { dark: false, colorScheme: "light", themeColor: "#ffffff" } as const;
const DARK = { dark: true, colorScheme: "dark", themeColor: "#0a0a0a" } as const;

export const APPEARANCE_CASES: AppearanceCase[] = [
  { name: "nothing stored, device light", stored: null, device: false, ...LIGHT },
  { name: "nothing stored, device dark", stored: null, device: true, ...DARK },
  { name: "system, device light", stored: "system", device: false, ...LIGHT },
  { name: "system, device dark", stored: "system", device: true, ...DARK },
  { name: "light overrides a dark device", stored: "light", device: true, ...LIGHT },
  { name: "dark overrides a light device", stored: "dark", device: false, ...DARK },
  { name: "unknown value counts as system (dark device)", stored: "bogus", device: true, ...DARK },
  { name: "empty value counts as system (light device)", stored: "", device: false, ...LIGHT },
  { name: "storage read throws, device light", stored: "THROWS", device: false, ...LIGHT },
  { name: "storage read throws, device dark", stored: "THROWS", device: true, ...DARK },
  { name: "no matchMedia counts as a light device", stored: null, device: "NO_MATCHMEDIA", ...LIGHT },
  { name: "no matchMedia, dark chosen", stored: "dark", device: "NO_MATCHMEDIA", ...DARK },
];

/** A `localStorage` stand-in whose every call throws, as in some private browsing modes. */
export const THROWING_STORAGE = {
  getItem() {
    throw new Error("storage disabled");
  },
  setItem() {
    throw new Error("storage disabled");
  },
  removeItem() {
    throw new Error("storage disabled");
  },
  clear() {},
  key: () => null,
  length: 0,
};

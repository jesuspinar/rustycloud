/**
 * Light and dark appearance (feature 003). Resolves the person's choice for this browser against
 * the device's light/dark setting and applies the result to the page.
 *
 * `public/theme-init.js` is this module's twin: it applies the same resolution before the first
 * paint (research R2, R3). Any change to the rules below MUST be made there too, and in the
 * shared table `tests/appearance-cases.ts` (contract C2).
 */

/** The person's appearance choice (data-model: Appearance choice.choice). */
export type Choice = "system" | "light" | "dark";
/** The appearance actually shown. */
export type Appearance = "light" | "dark";

export const STORAGE_KEY = "rustycloud.appearance";
export const DARK_QUERY = "(prefers-color-scheme: dark)";
/** Browser chrome colors: the `--background` token of each appearance, in sRGB. */
export const THEME_COLOR: Record<Appearance, string> = { light: "#ffffff", dark: "#0a0a0a" };

const CHOICES: readonly string[] = ["system", "light", "dark"];

function isChoice(value: unknown): value is Choice {
  return typeof value === "string" && CHOICES.includes(value);
}

/** Absent, unknown, damaged or unreadable all mean `system` (contract C1). */
export function readChoice(win: Window): Choice {
  try {
    const value = win.localStorage.getItem(STORAGE_KEY);
    return isChoice(value) ? value : "system";
  } catch {
    return "system";
  }
}

/** False when the device reports no preference or `matchMedia` is missing (Device setting.deviceDark). */
export function deviceIsDark(win: Window): boolean {
  try {
    return typeof win.matchMedia === "function" && win.matchMedia(DARK_QUERY).matches;
  } catch {
    return false;
  }
}

export function resolve(choice: Choice, deviceDark: boolean): Appearance {
  if (choice === "system") return deviceDark ? "dark" : "light";
  return choice;
}

/** Applies exactly the effects of the data-model's Resolved appearance table, nothing else. */
export function applyAppearance(doc: Document, appearance: Appearance) {
  const html = doc.documentElement;
  html.classList.toggle("dark", appearance === "dark");
  html.style.colorScheme = appearance;
  let meta = doc.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = doc.createElement("meta");
    meta.name = "theme-color";
    doc.head.append(meta);
  }
  meta.content = THEME_COLOR[appearance];
}

export interface AppearanceStore {
  getChoice(): Choice;
  /** Saves the choice for this browser and applies it at once (FR-006). Never throws. */
  setChoice(choice: Choice): void;
  subscribe(listener: () => void): () => void;
  /** Applies the current appearance and starts following the device and other tabs. */
  start(): void;
  stop(): void;
}

export function createAppearanceStore(win: Window): AppearanceStore {
  const listeners = new Set<() => void>();
  /** Set only when storage refused a write: the choice then lives for this page alone. */
  let unsaved: Choice | null = null;
  const cleanups: (() => void)[] = [];

  const getChoice = () => unsaved ?? readChoice(win);
  const apply = () => applyAppearance(win.document, resolve(getChoice(), deviceIsDark(win)));
  const notify = () => {
    for (const fn of [...listeners]) fn();
  };

  return {
    getChoice,
    setChoice(choice) {
      try {
        win.localStorage.setItem(STORAGE_KEY, choice);
        unsaved = null;
      } catch {
        unsaved = choice;
      }
      apply();
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start() {
      apply();
      if (cleanups.length > 0) return;
      // Device setting changes matter only while the choice is `system` (FR-005).
      try {
        if (typeof win.matchMedia === "function") {
          const mql = win.matchMedia(DARK_QUERY);
          const onDevice = () => {
            if (getChoice() !== "system") return;
            apply();
            notify();
          };
          mql.addEventListener("change", onDevice);
          cleanups.push(() => mql.removeEventListener("change", onDevice));
        }
      } catch {
        // No device setting to follow: `system` stays light.
      }
      // Another tab changed or cleared the stored choice (FR-012). Browsers fire `storage` only
      // in the other tabs, never in the one that wrote.
      const onStorage = (e: StorageEvent) => {
        if (e.key !== null && e.key !== STORAGE_KEY) return;
        unsaved = null;
        apply();
        notify();
      };
      win.addEventListener("storage", onStorage);
      cleanups.push(() => win.removeEventListener("storage", onStorage));
    },
    stop() {
      for (const cleanup of cleanups.splice(0)) cleanup();
    },
  };
}

/** The app's store, started in `main.tsx`. */
export const appearance = createAppearanceStore(window);

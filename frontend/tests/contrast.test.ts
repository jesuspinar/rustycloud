/// <reference types="node" />
/**
 * WCAG 2.1 AA contrast of the color tokens in both appearances (FR-009, SC-005, contract C7).
 * Reads the `:root` (light) and `.dark` token blocks straight from `src/index.css`.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Vitest blanks CSS modules even with `?raw`, so read the stylesheet from disk.
const css = readFileSync(path.join(import.meta.dirname, "../src/index.css"), "utf8");

type RGB = [number, number, number];
type RGBA = { rgb: RGB; alpha: number };

/** Custom properties declared in the first `selector { … }` block. */
function tokens(selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block in index.css`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  const out = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1], m[2].trim());
  return out;
}

function num(s: string): number {
  return s.endsWith("%") ? parseFloat(s) / 100 : parseFloat(s);
}

/** `oklch(L C H [/ A])` → gamma-encoded sRGB in 0–1 (OKLab → linear sRGB → sRGB), clamped. */
function oklch(value: string): RGBA {
  const m = value.match(/^oklch\(\s*([^\s/]+)\s+([^\s/]+)\s+([^\s/)]+)\s*(?:\/\s*([^\s)]+))?\s*\)$/);
  if (!m) throw new Error(`not an oklch() color: ${value}`);
  const [L, C, H] = [num(m[1]), num(m[2]), parseFloat(m[3])];
  const alpha = m[4] === undefined ? 1 : num(m[4]);
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mm = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear: RGB = [
    4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s,
  ];
  const encode = (c: number) => {
    const x = Math.min(1, Math.max(0, c));
    return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
  };
  return { rgb: linear.map(encode) as RGB, alpha };
}

/** Browsers blend in gamma-encoded sRGB. */
function over(fg: RGBA, bg: RGB): RGB {
  return fg.rgb.map((c, i) => c * fg.alpha + bg[i] * (1 - fg.alpha)) as RGB;
}

function luminance([r, g, b]: RGB): number {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function ratio(a: RGB, b: RGB): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Contract C7: foreground, backgrounds, minimum ratio. */
const PAIRS: [string, string[], number][] = [
  ["--foreground", ["--background"], 4.5],
  ["--muted-foreground", ["--background", "--muted", "--card"], 4.5],
  ["--card-foreground", ["--card"], 4.5],
  ["--popover-foreground", ["--popover"], 4.5],
  ["--primary-foreground", ["--primary"], 4.5],
  ["--secondary-foreground", ["--secondary"], 4.5],
  ["--accent-foreground", ["--accent"], 4.5],
  ["--sidebar-foreground", ["--sidebar"], 4.5],
  ["--sidebar-accent-foreground", ["--sidebar-accent"], 4.5],
  ["--destructive", ["--background", "--card", "--popover"], 4.5],
  ["--input", ["--background"], 3],
  ["--ring", ["--background", "--card", "--popover"], 3],
  ["--sidebar-ring", ["--sidebar"], 3],
  ["--primary", ["--background"], 3],
];

const LIGHT = tokens(":root");
const THEMES = { light: LIGHT, dark: new Map([...LIGHT, ...tokens(".dark")]) };

const CASES = Object.entries(THEMES).flatMap(([theme, t]) =>
  PAIRS.flatMap(([fg, bgs, min]) => bgs.map((bg) => ({ theme, fg, bg, min, t }))),
);

describe("oklch conversion", () => {
  it("matches known sRGB values", () => {
    const hex = (v: string) =>
      over(oklch(v), [0, 0, 0])
        .map((c) => Math.round(c * 255).toString(16).padStart(2, "0"))
        .join("");
    expect(hex("oklch(1 0 0)")).toBe("ffffff");
    expect(hex("oklch(0 0 0)")).toBe("000000");
    expect(hex("oklch(0.145 0 0)")).toBe("0a0a0a");
    expect(hex("oklch(0.556 0 0)")).toBe("737373");
  });
});

describe("token contrast (FR-009, contract C7)", () => {
  it.each(CASES)("$theme: $fg on $bg ≥ $min", ({ theme, fg, bg, min, t }) => {
    const background = over(oklch(t.get(bg)!), [1, 1, 1]);
    const r = ratio(over(oklch(t.get(fg)!), background), background);
    expect(r, `${theme} ${fg} on ${bg}: ${r.toFixed(2)}:1, needs ${min}:1`).toBeGreaterThanOrEqual(min);
  });
});

// Spec 004 FR-009 / FR-031: the viewer's toolbar uses the tokens checked above; its stage uses
// fixed colors that are the same in both appearances, so photos keep their real colors.
describe("image viewer stage (spec 004)", () => {
  const hex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as RGB;
  const viewerCss = css.slice(css.indexOf(".viewer-checkerboard {"));
  const stage = viewerCss.match(/\.viewer-checkerboard \{\s*background-color: (#[0-9a-f]{6});/)![1];
  const squares = [...viewerCss.matchAll(/#[0-9a-f]{6}/g)].map((m) => m[0]).slice(1, 3);

  it("uses fixed colors that the dark appearance does not change", () => {
    expect(viewerCss).not.toMatch(/var\(--/);
    expect(css).not.toMatch(/\.dark[^{]*viewer-checkerboard/);
    expect(squares).toHaveLength(2);
  });

  it("keeps black and white content visible on both checkerboard squares", () => {
    for (const square of squares) {
      expect(ratio(hex(square), [0, 0, 0]), `black on ${square}`).toBeGreaterThanOrEqual(3);
      expect(ratio(hex(square), [1, 1, 1]), `white on ${square}`).toBeGreaterThanOrEqual(1.5);
    }
  });

  it("the loading text on the stage is readable", () => {
    // Tailwind's neutral-300, used by ViewerLoading over the stage color.
    const neutral300 = over(oklch("oklch(0.87 0 0)"), [0, 0, 0]);
    expect(ratio(neutral300, hex(stage))).toBeGreaterThanOrEqual(4.5);
  });
});

// Spec 006 FR-030, SC-009: the text editor's own color combinations, in both appearances.
// Its toolbar, status ("Unsaved changes": --muted-foreground) and mode toggle (--secondary)
// use pairs already checked above; these are the ones it adds.
describe("text editor (spec 006)", () => {
  const cases = Object.entries(THEMES).map(([theme, t]) => ({ theme, t }));
  const color = (t: Map<string, string>, token: string, on: RGB = [1, 1, 1]) => over(oklch(t.get(token)!), on);

  it.each(cases)("$theme: banner text and icon on the faint destructive background", ({ t }) => {
    const page = color(t, "--background");
    // EditorBanner: bg-destructive/10 over the page.
    const banner = over({ ...oklch(t.get("--destructive")!), alpha: 0.1 }, page);
    expect(ratio(color(t, "--foreground", banner), banner)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(color(t, "--destructive", banner), banner)).toBeGreaterThanOrEqual(3);
  });

  it.each(cases)("$theme: preview links are readable as text", ({ t }) => {
    const page = color(t, "--background");
    expect(ratio(color(t, "--primary", page), page)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(cases)("$theme: preview code text on its muted background", ({ t }) => {
    const code = color(t, "--muted", color(t, "--background"));
    expect(ratio(color(t, "--foreground", code), code)).toBeGreaterThanOrEqual(4.5);
  });
});

// Spec 007 FR-031, contract §5 "Accessibility": the colors offline editing adds, in both
// appearances. Text needs 4.5:1; icons and the warning dot are graphics and need 3:1.
describe("offline editing (spec 007)", () => {
  const cases = Object.entries(THEMES).map(([theme, t]) => ({ theme, t }));
  const color = (t: Map<string, string>, token: string, on: RGB = [1, 1, 1]) => over(oklch(t.get(token)!), on);

  it.each(cases)("$theme: indicator text, and its warning dot, on the header", ({ t }) => {
    const page = color(t, "--background");
    expect(ratio(color(t, "--foreground", page), page)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(color(t, "--destructive", page), page)).toBeGreaterThanOrEqual(3);
  });

  it.each(cases)("$theme: offline-copy banner and one-time notice on the muted strip", ({ t }) => {
    const strip = color(t, "--muted", color(t, "--background"));
    expect(ratio(color(t, "--muted-foreground", strip), strip)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(color(t, "--foreground", strip), strip)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(cases)("$theme: the pending mark on a plain, a hovered and a selected row", ({ t }) => {
    const page = color(t, "--background");
    const hovered = over({ ...oklch(t.get("--muted")!), alpha: 0.6 }, page);
    const selected = color(t, "--accent", page);
    for (const row of [page, hovered, selected]) expect(ratio(color(t, "--muted-foreground", row), row)).toBeGreaterThanOrEqual(3);
  });

  it.each(cases)("$theme: conflict reasons and the attention prompt on popovers", ({ t }) => {
    const popover = color(t, "--popover", color(t, "--background"));
    expect(ratio(color(t, "--destructive", popover), popover)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(color(t, "--popover-foreground", popover), popover)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(color(t, "--muted-foreground", popover), popover)).toBeGreaterThanOrEqual(4.5);
  });
});

// Spec 008 SC-011: what sharing adds, in both appearances. The state badges and the "turned off"
// banner use fixed Tailwind palette colors (read from the installed tailwindcss theme); the
// Shared mark and the share page use the theme tokens.
describe("sharing (spec 008)", () => {
  const palette = readFileSync(path.join(import.meta.dirname, "../node_modules/tailwindcss/theme.css"), "utf8");
  const tw = (name: string): RGBA => {
    const m = palette.match(new RegExp(`--color-${name}:\\s*([^;]+);`));
    if (!m) throw new Error(`no --color-${name} in tailwindcss/theme.css`);
    return oklch(m[1].trim());
  };
  const solid = (c: RGBA): RGB => over(c, [1, 1, 1]);
  const cases = Object.entries(THEMES).map(([theme, t]) => ({ theme, t }));
  const color = (t: Map<string, string>, token: string, on: RGB = [1, 1, 1]) => over(oklch(t.get(token)!), on);

  it.each([
    ["Active badge, light", "emerald-900", "emerald-100"],
    ["Active badge, dark", "emerald-100", "emerald-950"],
    ["Expired / unavailable badge, light", "amber-900", "amber-100"],
    ["Expired / unavailable badge, dark", "amber-100", "amber-950"],
    ["sharing-off banner, light", "amber-950", "amber-50"],
    ["sharing-off banner, dark", "amber-50", "amber-950"],
  ])("%s", (_, fg, bg) => {
    expect(ratio(solid(tw(fg)), solid(tw(bg)))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(cases)("$theme: plain badges and the Shared mark", ({ t }) => {
    const page = color(t, "--background");
    const muted = color(t, "--muted", page);
    expect(ratio(color(t, "--muted-foreground", muted), muted)).toBeGreaterThanOrEqual(4.5);
    // The Shared mark is an icon (3:1) on plain, hovered and selected rows.
    const hovered = over({ ...oklch(t.get("--muted")!), alpha: 0.6 }, page);
    const selected = color(t, "--accent", page);
    for (const row of [page, hovered, selected]) expect(ratio(color(t, "--muted-foreground", row), row)).toBeGreaterThanOrEqual(3);
  });

  it.each(cases)("$theme: share page states, messages and upload notes", ({ t }) => {
    const page = color(t, "--background");
    for (const token of ["--foreground", "--muted-foreground", "--destructive"]) {
      expect(ratio(color(t, token, page), page)).toBeGreaterThanOrEqual(4.5);
    }
    const settings = over({ ...oklch(t.get("--muted")!), alpha: 0.5 }, page);
    expect(ratio(color(t, "--muted-foreground", settings), settings)).toBeGreaterThanOrEqual(4.5);
  });
});

# Contract: Appearance

**Feature**: 003-dark-mode-settings

This feature changes no HTTP, WebDAV or other protocol interface. The contracts below are
browser-side: the storage format and page markup that `public/theme-init.js` and
`src/lib/appearance.ts` must both honor, the Settings UI, and the contrast requirements the
color tokens must meet. Tests assert each one (see [research.md](../research.md) R8).

## C1. Stored choice

| Item | Value |
|------|-------|
| Storage | `window.localStorage` |
| Key | `rustycloud.appearance` |
| Valid values | `system`, `light`, `dark` (plain strings, not JSON) |
| Invalid / absent / read throws | treated as `system` |
| Write throws | keep in memory for this page, no error shown |

## C2. Resolution table

Both implementations MUST produce these results (shared test table):

| Stored value | Device dark? | Resolved | `html.dark` | `colorScheme` | `theme-color` |
|--------------|--------------|----------|-------------|---------------|---------------|
| (absent) | no | light | no | `light` | `#ffffff` |
| (absent) | yes | dark | yes | `dark` | `#0a0a0a` |
| `system` | no | light | no | `light` | `#ffffff` |
| `system` | yes | dark | yes | `dark` | `#0a0a0a` |
| `light` | yes | light | no | `light` | `#ffffff` |
| `dark` | no | dark | yes | `dark` | `#0a0a0a` |
| `bogus` | yes | dark | yes | `dark` | `#0a0a0a` |
| (read throws) | no | light | no | `light` | `#ffffff` |
| any | `matchMedia` missing | as if device dark = no | | | |

## C3. `index.html`

- `<head>` contains `<meta name="theme-color" content="#ffffff">` (default, rewritten by the
  script).
- `<head>` contains `<script src="/theme-init.js"></script>`: no `type="module"`, no `async`, no
  `defer`. It comes before the module entry script and before the body content.
- No inline scripts (CSP `script-src 'self'` is unchanged).

## C4. `theme-init.js` behavior

- Runs once, synchronously, before the first paint.
- Applies the C2 result to `document.documentElement` and the `theme-color` meta.
- Never throws: the whole body is guarded, so a storage or `matchMedia` failure falls back to
  light.
- Defines no globals and makes no network requests.

## C5. Live behavior (`src/lib/appearance.ts`)

- Exposes the current choice and a setter to React through `useSyncExternalStore`.
- Setting a choice writes C1, then re-resolves and applies C2 in the same tick (FR-006).
- While the choice is `system`, a `(prefers-color-scheme: dark)` `change` event re-resolves and
  applies it (FR-005).
- A `storage` event for key `rustycloud.appearance` re-reads, re-resolves, applies and notifies
  subscribers, so the Settings radio group in another tab also updates (FR-012). A `storage`
  event with `key === null` (storage cleared) is treated the same way.
- Applying touches only `<html>` class/style and the `theme-color` meta. React state is not reset.

## C6. Settings UI

Location: the Settings page (`/settings`), as a section after *Password* and *App passwords*.

| Element | Requirement |
|---------|-------------|
| Section heading | "Appearance", with an icon like the other sections, `aria-labelledby` linked |
| Help text | One line: the choice applies to this browser only |
| Control | Radio group, accessible name "Appearance" |
| Options (in order) | *Match device* (`Monitor` icon), *Light* (`Sun`), *Dark* (`Moon`); each has a visible text label |
| Selected | Exactly one option is checked: the current choice, defaulting to *Match device* |
| Interaction | Click, tap, or arrow keys + Space select an option and apply it immediately; there is no save button |
| Narrow screens | Options stay usable at 320 CSS px wide with touch targets of at least 44 × 44 px (consistent with feature 002) |

## C7. Contrast pairs (FR-009)

Checked in both `:root` (light) and `.dark` by `tests/contrast.test.ts`. Alpha colors are
composed over the stated background before measuring.

| Foreground | Background(s) | Minimum |
|------------|---------------|---------|
| `--foreground` | `--background` | 4.5 |
| `--muted-foreground` | `--background`, `--muted`, `--card` | 4.5 |
| `--card-foreground` | `--card` | 4.5 |
| `--popover-foreground` | `--popover` | 4.5 |
| `--primary-foreground` | `--primary` | 4.5 |
| `--secondary-foreground` | `--secondary` | 4.5 |
| `--accent-foreground` | `--accent` | 4.5 |
| `--sidebar-foreground` | `--sidebar` | 4.5 |
| `--sidebar-accent-foreground` | `--sidebar-accent` | 4.5 |
| `--destructive` | `--background`, `--card`, `--popover` | 4.5 |
| `--input` (input border) | `--background` | 3.0 |
| `--ring` (focus border) | `--background`, `--card`, `--popover` | 3.0 |
| `--sidebar-ring` (sidebar focus ring) | `--sidebar` | 3.0 |
| `--primary` (button fill vs page) | `--background` | 3.0 |

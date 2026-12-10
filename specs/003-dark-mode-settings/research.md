# Research: Dark Mode Support

**Feature**: 003-dark-mode-settings | **Date**: 2026-12-10 | **Spec**: [spec.md](./spec.md)

The Technical Context had no open unknowns: the stack is fixed by the constitution and features
001 and 002. The questions below are the design choices that the spec's requirements force.

## R1. How the active appearance reaches the styles

**Decision**: One mechanism. A `dark` class on `<html>` switches every color token, as the
existing CSS already expects (`@custom-variant dark (&:is(.dark *))` and the `.dark { … }`
token block in `frontend/src/index.css`). Script code decides whether the class is present, for
both *Match device* and the manual choices.

**Rationale**: The dark token set and the shadcn/ui components' `dark:` variants are already
written against this class, so activating it needs no component rewrites. Radix portals (menus,
dialogs, sheets) render inside `<body>`, so they inherit the class from `<html>`.

**Alternatives considered**:
- *CSS-only `@media (prefers-color-scheme: dark)` for Match device, plus a class for overrides*:
  no JavaScript for the default case, but two paths to keep consistent, and the
  `dark:` variant would need a compound media-and-class definition. Rejected under
  Principle I (fewer moving parts).
- *A theme provider package (e.g. `next-themes`)*: adds a dependency for about 40 lines of code,
  and it injects an inline script, which our CSP blocks (R2). Rejected.

## R2. Showing the right appearance from the first frame (FR-008, SC-004)

**Decision**: A small classic (non-module) script, `frontend/public/theme-init.js`, loaded from
`<head>` in `index.html` before the app bundle: `<script src="/theme-init.js"></script>`. It
reads the stored choice, resolves it against the device setting, and sets the `dark` class,
`color-scheme` and the `theme-color` meta tag before the body is parsed.

**Rationale**:
- The app bundle is a module script, which runs after parsing, too late to avoid a light flash.
- A classic script in `<head>` blocks rendering, and the stylesheet is render-blocking too, so
  the first paint already has the class.
- The server's Content Security Policy (`crates/rustycloud/src/http/middleware.rs`, `SPA_CSP`)
  allows scripts from `'self'` only, so an inline script would be blocked. A same-origin file
  needs no CSP change (Principle IV unchanged).
- Vite copies `public/` to the root of `dist/`. The asset handler
  (`crates/rustycloud/src/http/assets.rs`) already serves root files with `Cache-Control:
  no-cache` and a MIME type from `mime_guess` (`text/javascript`, which `nosniff` accepts).
  No server change is needed.

**Alternatives considered**:
- *Inline script with a CSP hash (`'sha256-…'`)*: no extra request, but the server's CSP
  constant would have to match the built file byte for byte, coupling a Rust constant to
  frontend output. Rejected as fragile.
- *Bundle the logic into the module and accept a flash*: violates FR-008. Rejected.
- *Hide the page until the app has applied the theme*: delays every page load. Rejected.

**Cost**: one extra same-origin request of about 1.5 KB (mostly the explanatory comment) per full page load. Client-side
navigation does not reload it. This is within the noise of SC-006.

## R3. Sharing logic between the init script and the app

**Decision**: Accept a small, deliberate duplication. `public/theme-init.js` (plain ES5-safe
JavaScript, about 25 lines) contains only *read the stored choice → resolve → apply*.
`src/lib/appearance.ts` holds the same three steps plus *change the choice*, *follow the device
setting* and *sync across tabs*. Both follow [contracts/appearance.md](./contracts/appearance.md),
and the tests run the same table of cases against both (R8).

**Rationale**: Files in `public/` are not processed by the bundler, so they cannot import
TypeScript. A build step that emits the init script from TypeScript would add a Vite plugin
and configuration for 25 lines. Shared test cases are a cheaper guard against drift.

**Alternatives considered**: a custom Vite plugin that compiles and inlines or emits the
script. Rejected under Principle I.

## R4. Where the choice is stored (FR-007, FR-014)

**Decision**: `window.localStorage`, key `rustycloud.appearance`, values `"system"`, `"light"`
or `"dark"`. An absent, unreadable or unknown value means `"system"`. Every read and write is
wrapped in `try`/`catch`. If writing fails (storage disabled or full), the choice is kept in
memory for the life of the page and no error is shown.

**Rationale**: Survives reloads, sign-out and browser restarts, works before sign-in, stays on
the device and never reaches the server. Readable synchronously, which the init script needs.

**Alternatives considered**:
- *Cookie*: would be sent to the server with every request for no reason (FR-014). Rejected.
- *Server-side per-account setting*: out of scope by the spec's Assumptions. It would also need
  an API, a migration and an export format change, and it cannot apply before sign-in.
- *`sessionStorage`*: lost when the browser closes (fails FR-007). Rejected.

## R5. Following the device setting live and syncing tabs (FR-005, FR-012)

**Decision**: `src/lib/appearance.ts` is a tiny external store read through
`useSyncExternalStore`, the same pattern as `src/hooks/use-mobile.ts`. It subscribes to:
- `matchMedia("(prefers-color-scheme: dark)")` `change` events, applied only when the choice
  is `"system"`;
- the window `storage` event for `rustycloud.appearance`, fired by the browser in *other* tabs
  when one tab writes the key.

Applying an appearance only toggles a class, a style property and a meta attribute on
`<html>`/`<head>`. React state, dialogs, typed input and uploads are untouched, which covers
the "keep what they were doing" part of FR-005.

**Rationale**: Both are standard, synchronous browser events, available in all target browsers.
Neither needs polling.

**Alternatives considered**: `BroadcastChannel` for tab sync. It works, but the `storage` event
comes for free with `localStorage`. Rejected as redundant.

## R6. Browser-drawn elements (FR-013)

**Decision**:
- CSS: `:root { color-scheme: light }` and `.dark { color-scheme: dark }` in `index.css`, so
  scrollbars, native form controls and the default canvas match.
- A single `<meta name="theme-color">` in `index.html`, whose `content` the init script and
  `appearance.ts` set to the resolved background color: `#ffffff` for light, and the sRGB
  equivalent of the dark `--background` token (`oklch(0.145 0 0)` ≈ `#0a0a0a`) for dark.

**Rationale**: `color-scheme` is the standard switch for user-agent styling. `theme-color` is
what mobile browsers use for the address bar, and it must follow the manual choice too, so a
static pair of media-query metas is not enough.

## R7. Completing the dark palette and meeting the contrast rules (FR-009, FR-010, SC-005)

**Findings** from reading `index.css` and the components:
- The `.dark` token set is the stock shadcn/ui neutral palette and covers every token the light
  set defines.
- Two tokens fall short of FR-009 **in both appearances already**, which is a gap in today's
  light appearance too:
  - `--input` (input borders): about 1.3:1 against the background in light and about 1.4:1 in
    dark. FR-009 requires 3:1.
  - `--ring` used as a focus border (`focus-visible:border-ring`): about 2.6:1 in light. It
    passes in dark at about 4.2:1. The surrounding `ring-ring/50` halo is decoration; the border
    is the indicator that must reach 3:1.
  - `--sidebar-ring` (sidebar menu focus) has the same light value as `--ring` (`oklch(0.708 0 0)`)
    and the same shortfall against `--sidebar`.
- Hard-coded colors outside `components/ui`: `text-sky-600` (folder icons in `FileList.tsx`,
  `FileListNarrow.tsx`) and `text-emerald-600` (completed uploads in `UploadQueue.tsx`). Both
  reach about 4.8:1 and 5.3:1 against the dark background, so they pass. They stay as they are:
  the folder icon keeps its recognizable color (FR-011).
- Warnings use `--destructive`, which has its own dark value (`oklch(0.704 0.191 22.216)`) that
  stays distinct from normal text (FR-010).
- There are no image previews or thumbnails in the interface today, so nothing needs protecting
  from color changes under FR-011 now. The rule still applies to anything added later.

**Decision**: Darken `--input`, `--ring` and `--sidebar-ring` in the light set and lighten `--input` in the dark
set until every pair in the contrast table in [contracts/appearance.md](./contracts/appearance.md)
passes. The exact values are picked during implementation and checked by the contrast test
(R8). Other tokens stay unchanged, except one gap the contrast test found during implementation: light `--muted-foreground` measured 4.34:1 on `--muted` and was darkened from `oklch(0.556 0 0)` to `oklch(0.54 0 0)`. Final values: light `--input` 0.65, `--ring` and `--sidebar-ring` 0.64; dark `--input` a solid `oklch(0.5 0 0)` instead of white at 15%. The light appearance gets visibly darker input borders and
focus outlines as a side effect. This is an accessibility fix the spec requires ("in both
appearances").

**Alternatives considered**: limit FR-009 to dark. Rejected: the spec says both appearances, and
the light gap is real.

## R8. How the behavior is tested (Principle V)

**Decision**: Vitest + Testing Library + jsdom, already set up in `frontend/tests`.
- `tests/appearance.test.ts`: a shared table of cases (stored value × device setting →
  expected class / `color-scheme` / `theme-color`). It runs once against `src/lib/appearance.ts`
  and once against `public/theme-init.js`, which is loaded as text and run in the jsdom window.
  It also covers live device changes, `storage` events from another tab, and storage that throws.
- `tests/Settings.appearance.test.tsx`: the Appearance section's radio group, labels,
  selection, immediate effect and persistence. `matchMedia` is stubbed as in `tests/helpers.tsx`.
- `tests/contrast.test.ts`: parses the `:root` and `.dark` token blocks from `src/index.css`,
  converts `oklch()` to sRGB (about 30 lines of arithmetic, no dependency), composes alpha
  over the relevant background, and asserts every pair in the contract's contrast table.
  This is a deterministic gate for SC-005 at the token level.
- `tests/index-html.test.ts`: asserts `index.html` loads `/theme-init.js` as a classic script in
  `<head>`, before the module entry, and contains the `theme-color` meta.
- Manual checks in [quickstart.md](./quickstart.md) for real-device switching, flash checks and
  the walkthrough of every page (SC-001, SC-003, SC-004), as in feature 002.

**Rationale**: jsdom cannot paint, so "no flash" and real `prefers-color-scheme` changes are
verified on real browsers. Everything that can be checked in a deterministic way is checked in
CI.

No backend tests change: the server's behavior and its interfaces are untouched (R2).

## R9. The Settings control

**Decision**: Add the shadcn/ui `radio-group` component with the shadcn CLI
(`npx shadcn add radio-group`). It is built on `RadioGroup` from the `radix-ui` package, which
is already a dependency, so no new package is added. The section shows three options, each
with a lucide icon (`Monitor`, `Sun`, `Moon`) and a text label. Picking one applies it
immediately (FR-006).

**Rationale**: A single choice from three options is exactly what radio semantics are for:
arrow-key navigation and a correct screen reader announcement come with it. It matches the
section layout of the existing Password and App passwords sections.

**Alternatives considered**:
- *Toggle group*: looks like a segmented control, but its "pressed buttons" semantics fit
  single-choice settings less well.
- *A theme toggle in the header*: not asked for. Settings is the place the spec names, and the
  header is crowded on narrow screens (feature 002).

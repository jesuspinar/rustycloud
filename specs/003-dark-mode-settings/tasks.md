---

description: "Task list for Dark Mode Support"
---

# Tasks: Dark Mode Support

**Input**: Design documents from `/specs/003-dark-mode-settings/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/appearance.md, quickstart.md

**Tests**: Included. Constitution Principle V requires acceptance tests written and seen failing
before each story's implementation. The test approach is in research.md R8.

**Organization**: Tasks are grouped by user story so that each story can be implemented and
tested on its own.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: The user story a task belongs to (US1, US2, US3)
- All work is in `frontend/`. The server (`crates/`) is unchanged (research R2).

## Conventions used below

- "Contract Cn" refers to the sections of `specs/003-dark-mode-settings/contracts/appearance.md`.
- Field rules are cited as `data-model.md` *Entity.field*: **Appearance choice.choice**,
  **Device setting.deviceDark**, and the **Resolved appearance** effects table.
- Run frontend commands inside `nix develop` from `frontend/` (`npm test`, `npm run lint`).

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Add the one UI primitive and the test helpers every story needs.

- [X] T001 Add the shadcn/ui radio group with `npx shadcn add radio-group` in `frontend/`, producing `frontend/src/components/ui/radio-group.tsx`. Confirm it imports `RadioGroup` from the existing `radix-ui` package and that `frontend/package.json` and `package-lock.json` gain no new dependencies; revert any that the CLI adds (research R9, Principle I).
- [X] T002 [P] Extend `frontend/tests/helpers.tsx` with appearance helpers. (a) `setDeviceDark(dark: boolean)`: makes the existing stubbed `matchMedia` answer `(prefers-color-scheme: dark)` from a module variable, alongside the viewport queries, so `setViewport` and `setDeviceDark` work together. (b) `fireDeviceChange(dark: boolean)`: notifies the listeners of the color-scheme query only. (c) `resetAppearanceDom()`: clears `localStorage`, removes `dark` from `<html>`, clears `document.documentElement.style.colorScheme`, and removes any `meta[name="theme-color"]`. Call it from `afterEach` in `frontend/tests/setup.ts` so tests stay isolated.
- [X] T003 [P] Create the shared resolution table `frontend/tests/appearance-cases.ts`. Export one row per line of contract C2 (stored value or "read throws", device dark or "matchMedia missing" → expected `html.dark`, `colorScheme`, `theme-color`), using the values in the `data-model.md` **Resolved appearance** effects table. Both implementations are tested against this one table (research R3).

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: The appearance store that resolves, applies and saves the choice. US1, US2 and US3
all build on it.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

- [X] T004 Write `frontend/tests/appearance.test.ts` and see it fail. (a) For every row of `appearance-cases.ts`, create a store with `createAppearanceStore(window)` after seeding storage and the device setting, and assert the `<html>` class, `style.colorScheme` and the `theme-color` meta (contract C2). (b) Read rules per `data-model.md` **Appearance choice.choice**: absent, empty, `bogus` and a throwing `localStorage.getItem` all give `system`. (c) `setChoice` writes exactly `system`/`light`/`dark` to key `rustycloud.appearance` (contract C1), writing `system` rather than removing the key. (d) When `setItem` throws, `setChoice` still applies the choice, `getChoice()` returns it, and nothing throws. (e) `subscribe` listeners are called after `setChoice`. (f) With `matchMedia` undefined, **Device setting.deviceDark** is false (`data-model.md`).
- [X] T005 Implement `frontend/src/lib/appearance.ts` until T004 passes. Export `STORAGE_KEY = "rustycloud.appearance"`, the `Choice` type, `THEME_COLOR = { light: "#ffffff", dark: "#0a0a0a" }`, and the pure functions `readChoice(storage)`, `resolve(choice, deviceDark)` and `applyAppearance(doc, appearance)`. Export `createAppearanceStore(win)` returning `{ getChoice, setChoice, subscribe, start, stop }`, plus a default `appearance` instance for the app. Validation and fallbacks follow `data-model.md` **Appearance choice.choice** (read and write rules, in-memory fallback) and **Device setting.deviceDark** (false when unreported or `matchMedia` is missing). `applyAppearance` sets exactly the effects in the `data-model.md` **Resolved appearance** table. It creates the `theme-color` meta if it is absent, and touches nothing else (contract C5, last bullet). Every storage access is wrapped in `try`/`catch`. `start()` and `stop()` exist but do nothing yet: listeners are added in T013 and T019.

**Checkpoint**: `npm test` passes, including the whole existing suite. Rendering Settings in
existing tests must not break when jsdom has no `matchMedia`.

---

## Phase 3: User Story 1 - The interface follows the device's dark mode (Priority: P1) 🎯 MVP

**Goal**: With no choice stored, every page matches the device setting from the first frame and
follows device changes live without disturbing the page.

**Independent Test**: In a fresh profile with the device set to dark, every page is dark.
Toggling the device mode with a dialog open and an upload running switches the page within 1 s
and keeps both (quickstart §3, §4).

### Tests for User Story 1 ⚠️

> Write these first and see them fail before T010–T013.

- [X] T006 [P] [US1] Write `frontend/tests/theme-init.test.ts`. Read `frontend/public/theme-init.js` as text with `node:fs` and run it in the jsdom window (for example with `window.eval`) once per row of `appearance-cases.ts`. Assert the same `<html>` class, `colorScheme` and `theme-color` results as `appearance.ts` (contracts C2, C4). Also assert: it does not throw when the `localStorage` getter throws or `matchMedia` is missing; it adds no own properties to `window` (compare `Object.keys(window)` before and after); and it creates the `theme-color` meta when absent and updates it when present.
- [X] T007 [P] [US1] Write `frontend/tests/index-html.test.ts`. Parse `frontend/index.html` with `DOMParser` and assert contract C3. `<head>` has `meta[name="theme-color"]` with content `#ffffff`. `<head>` has `script[src="/theme-init.js"]` with no `type="module"`, `async` or `defer`, placed before the `type="module"` entry script. There are no inline `<script>` elements with content.
- [X] T008 [P] [US1] Add device-following cases to `frontend/tests/appearance.test.ts`. After `start()`, with choice `system`, `fireDeviceChange(true)` adds `dark` and `fireDeviceChange(false)` removes it. With choice `light` or `dark`, device changes leave the appearance unchanged. After `stop()`, device changes are ignored (contract C5, FR-005).
- [X] T009 [P] [US1] Write `frontend/tests/appearance-live.test.tsx`. Render a small component with a controlled `Input` holding typed text and an open shadcn `Dialog`, start the default `appearance` store, then call `fireDeviceChange(true)`. Assert `<html>` has `dark`, the input still holds the typed text, and the dialog is still open: no remount (FR-005, spec US1 scenario 3).

### Implementation for User Story 1

- [X] T010 [US1] Create `frontend/public/theme-init.js` per contract C4. Use a classic script wrapped in an IIFE inside `try`/`catch`, in ES5-safe syntax. It reads `localStorage["rustycloud.appearance"]` per `data-model.md` **Appearance choice.choice** (read rules only; it never writes), resolves with `matchMedia("(prefers-color-scheme: dark)")` per **Device setting.deviceDark**, and applies the effects of the **Resolved appearance** table to `document.documentElement` and the `theme-color` meta. Add a header comment pointing to `src/lib/appearance.ts` and contract C2 as the twin that must stay in sync (research R3). Makes T006 pass.
- [X] T011 [US1] Edit `frontend/index.html`: add `<meta name="theme-color" content="#ffffff" />` and `<script src="/theme-init.js"></script>` in `<head>`, after the viewport meta (contract C3). Makes T007 pass. Run `npm run build` and confirm `dist/theme-init.js` exists and `dist/index.html` keeps the script tag before the bundled module script and stylesheet links. Vite may warn that a non-module script cannot be bundled; that is expected.
- [X] T012 [P] [US1] Edit `frontend/src/index.css`: add `color-scheme: light` to `:root` and `color-scheme: dark` to `.dark` (research R6, FR-013). Leave the color tokens for T022.
- [X] T013 [US1] In `frontend/src/lib/appearance.ts`, make `start()` subscribe to `matchMedia("(prefers-color-scheme: dark)")` `change` events, re-resolving and applying only while the choice is `system`, and notifying subscribers. Make `stop()` remove the listener; do nothing if `matchMedia` is missing. In `frontend/src/main.tsx`, import the default `appearance` and call `appearance.start()` before `createRoot(...)`, so every route follows the device, including `/login` and `/setup`. Makes T008 and T009 pass.

**Checkpoint**: `npm test` and `npm run lint` pass. With the UI built and embedded
(`cargo run -- serve`), quickstart §3 rows 1.1–1.3 and §4 row 4.3 (no CSP errors) pass. US1 is
shippable as the MVP.

---

## Phase 4: User Story 2 - Choose light or dark in Settings (Priority: P2)

**Goal**: An Appearance section in Settings with *Match device*, *Light* and *Dark* that applies
at once, persists per browser and syncs open tabs.

**Independent Test**: With the device dark, choosing *Light* turns the UI light immediately. It
stays light after a reload, sign-out and browser restart. A second tab follows without a reload
(quickstart §5).

### Tests for User Story 2 ⚠️

> Write these first and see them fail before T017–T020.

- [X] T014 [P] [US2] Write `frontend/tests/Settings.appearance.test.tsx` for contract C6, rendering `Settings` with the existing helpers (`mockFetch`, `renderAt`, `ME`). Assert: (a) a region labelled by the heading "Appearance"; (b) a `radiogroup` named "Appearance" with radios "Match device", "Light" and "Dark" in that order; (c) "Match device" checked when nothing is stored, and the stored option checked when `rustycloud.appearance` is `dark` before render; (d) clicking "Light" while `setDeviceDark(true)` immediately removes `dark` from `<html>` and stores `light`, and there is no save button in the section (FR-006); (e) arrow-key navigation with `userEvent.keyboard` moves the selection and applies it; (f) the help text says the choice applies to this browser only.
- [X] T015 [P] [US2] Add tab-sync cases to `frontend/tests/appearance.test.ts` (contract C5, FR-012). After `start()`, write `dark` to storage directly and dispatch a `StorageEvent` with `key: "rustycloud.appearance"`: `<html>` gets `dark`, `getChoice()` returns `dark`, and subscribers are notified. A `StorageEvent` with `key: null` (storage cleared) resolves as `system`. An event for another key is ignored.
- [X] T016 [US2] Add to `frontend/tests/Settings.appearance.test.tsx`: dispatching a `StorageEvent` that sets `light` updates the checked radio without remounting (FR-012, quickstart 5.6).

### Implementation for User Story 2

- [X] T017 [US2] In `frontend/src/lib/appearance.ts`, make `start()` also listen for window `storage` events whose `key` is `rustycloud.appearance` or `null`. On one, re-read with `readChoice` (`data-model.md` **Appearance choice.choice**), update the in-memory choice, re-resolve, apply and notify. `stop()` removes the listener. Makes T015 pass.
- [X] T018 [P] [US2] Create `frontend/src/hooks/use-appearance.ts`: `useAppearance()` returns `{ choice, setChoice }` from the default `appearance` store via `useSyncExternalStore(appearance.subscribe, appearance.getChoice, () => "system")`, matching the pattern of `frontend/src/hooks/use-mobile.ts`.
- [X] T019 [US2] Create `frontend/src/components/Appearance.tsx` per contract C6. Use a `<section aria-labelledby>` with an "Appearance" heading and an icon, in the same markup style as the Password section in `frontend/src/pages/Settings.tsx`. Add a one-line help text ("Applies to this browser only."), then the `RadioGroup` from T001 named "Appearance" with *Match device* (`Monitor`), *Light* (`Sun`) and *Dark* (`Moon`) as visible labelled options, bound to `useAppearance()`. `onValueChange` calls `setChoice` directly, with no save button. Options are at least 44 × 44 px touch targets on narrow screens and usable at 320 px wide.
- [X] T020 [US2] Edit `frontend/src/pages/Settings.tsx`: render `<Appearance />` after `<AppPasswords />`, and update the `Settings` doc comment ("password, app passwords and appearance"). Makes T014 and T016 pass.

**Checkpoint**: `npm test` and `npm run lint` pass. Quickstart §5 rows 5.1–5.6 and 5.10 pass in
a desktop browser. US1 still passes.

---

## Phase 5: User Story 3 - Everything is readable in the dark appearance (Priority: P3)

**Goal**: Every surface is complete and meets WCAG AA contrast in both appearances. Warnings
stand out, focus is visible and user content keeps its colors.

**Independent Test**: The token contrast test passes for both appearances. A manual walkthrough
of every page, menu and dialog in dark finds no light surfaces and no unreadable text
(quickstart §6).

### Tests for User Story 3 ⚠️

- [X] T021 [P] [US3] Write `frontend/tests/contrast.test.ts`, and see it fail on `--input`, `--ring` and `--sidebar-ring` in light and `--input` in dark (research R7). Read `frontend/src/index.css` with `node:fs`, then extract the custom properties declared in the `:root { … }` and `.dark { … }` blocks. Convert `oklch(L C H [/ A])` to sRGB (OKLCH → OKLab → linear sRGB → gamma-encoded sRGB, clamped). Compose alpha colors over the row's background, and compute the WCAG 2.1 contrast ratio. Assert every row of the contract C7 table in both blocks, with a failure message naming the appearance, the pair and the measured ratio. Use no new dependency.

### Implementation for User Story 3

- [X] T022 [US3] Tune tokens in `frontend/src/index.css` until T021 passes, per research R7: darken `--input`, `--ring` and `--sidebar-ring` in `:root`, and lighten `--input` in `.dark`. Keep them neutral (chroma 0) and change no other token. *(Done: the test also caught light `--muted-foreground` at 4.34:1 on `--muted`, so it went from 0.556 to 0.54; see research R7.)* Note the chosen values and measured ratios in a comment above each block.
- [X] T023 [US3] Audit the colors in `frontend/src/components/` and `frontend/src/pages/` outside `components/ui/`. Grep for hard-coded palette or white/black classes (`bg-white`, `text-black`, `-(red|amber|green|sky|emerald|zinc|gray|neutral|slate)-[0-9]`) and inline `style` colors. Research R7 found only `text-sky-600` (folder icons in `FileList.tsx` and `FileListNarrow.tsx`) and `text-emerald-600` (in `UploadQueue.tsx`), and both pass in dark. Leave them as they are (FR-011) and fix anything new the grep finds, using theme tokens instead.
- [ ] T024 [US3] Walk through quickstart §6 in dark at desktop width and at 360 px, then repeat the focus and input-border checks in light. Fix any surface, warning (FR-010) or focus indicator problem in the component that owns it, adding a regression test in `frontend/tests/` for each fix (Principle V). Record the walkthrough result as a dated note under "Validation log" at the end of this file (`specs/003-dark-mode-settings/tasks.md`).

**Checkpoint**: The full frontend suite passes. Both appearances meet contract C7. The quickstart
§6 walkthrough is clean.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [X] T025 [P] Update `README.md`: add a short feature bullet saying the web UI follows the device's light or dark mode, with a choice under **Settings → Appearance**.
- [X] T026 Run all quality gates from quickstart §2 (`npm run lint && npm test`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, `cargo deny check advisories`) and fix any failures.
- [ ] T027 Run quickstart §4 (no flash: devtools recording, 20 reloads on a real phone), §5 rows 5.3, 5.7–5.9 (persistence, private mode, storage contents, invalid value) and §7 (`curl -sI /theme-init.js`, idle RSS and cold load compared with the previous release) against a release build (`cargo build --release` after `npm run build`). Record the results under "Validation log" in `specs/003-dark-mode-settings/tasks.md`.
- [ ] T028 Real-device validation on a current iPhone (Safari) and Android phone (Chrome): quickstart §3 row 1.4 (follows system mode live; address bar color matches) and §5 rows 5.2–5.3 with touch. Record the results under "Validation log" in `specs/003-dark-mode-settings/tasks.md`.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: none. T001, T002 and T003 can run in parallel.
- **Foundational (Phase 2)**: T004 needs T002 and T003. T005 needs T004. This phase blocks all stories.
- **US1 (Phase 3)**: needs Phase 2.
- **US2 (Phase 4)**: needs Phase 2 and T001. It does not need US1: the store already applies the choice. Shipping it without US1 would show a flash on load, so ship in priority order.
- **US3 (Phase 5)**: needs Phase 2 only for the tests. The T024 walkthrough is easiest after US1 (to see dark) but can use devtools to add the `dark` class by hand.
- **Polish (Phase 6)**: after the stories you plan to ship.

### Within each story

- Tests first, seen failing (Principle V).
- US1: T010 → T011 (the build check needs the file). T012 is independent. T013 is last (it edits `appearance.ts` and `main.tsx`).
- US2: T017 and T018 → T019 → T020.
- US3: T021 → T022. T023 is independent. T024 is last.

### Same-file sequencing (not marked [P] against each other)

- `frontend/src/lib/appearance.ts`: T005 → T013 → T017
- `frontend/tests/appearance.test.ts`: T004 → T008 → T015
- `frontend/tests/Settings.appearance.test.tsx`: T014 → T016
- `frontend/src/index.css`: T012 → T022

---

## Parallel Examples

### Setup

```text
T001 Add radio-group via shadcn CLI
T002 Appearance helpers in tests/helpers.tsx + setup.ts
T003 Shared case table tests/appearance-cases.ts
```

### User Story 1 tests (after Phase 2)

```text
T006 tests/theme-init.test.ts
T007 tests/index-html.test.ts
T008 device-change cases in tests/appearance.test.ts
T009 tests/appearance-live.test.tsx
```

Then T010 and T012 in parallel, followed by T011 and T013.

### User Story 2

```text
T014 tests/Settings.appearance.test.tsx
T015 storage-event cases in tests/appearance.test.ts
```

Then T017 and T018 in parallel (different files), followed by T019 and T020. T016 follows T014
in the same file.

### Across stories

Once Phase 2 is done, T021 (US3 contrast test) and T022–T023 can proceed alongside US1 or US2.
They touch only `index.css` tokens and audit files that US1 and US2 do not edit. The exception
is `index.css`: T012 must land before T022.

---

## Implementation Strategy

### MVP first (User Story 1)

1. Phase 1 → Phase 2.
2. Phase 3 (US1): the interface follows the device setting with no flash.
3. **Stop and validate**: quickstart §3 and §4 on the embedded build. Shippable on its own:
   everyone with a dark device benefits with no setup.

### Incremental delivery

1. + US2: a manual choice in Settings, with persistence and tab sync.
2. + US3: the contrast fixes and the readability walkthrough (light mode also gets AA-compliant
   input borders and focus rings).
3. Polish: README, gates, real-device validation.

---

## Notes

- `public/theme-init.js` and `src/lib/appearance.ts` are deliberate twins (research R3). Any
  change to resolution rules MUST update both, and the shared table in `tests/appearance-cases.ts`.
- Do not add inline scripts or change `SPA_CSP`. The no-flash approach depends on a same-origin file.
- Commit after each task or logical group, using Conventional Commits (`feat:`, `test:`, `docs:`).

## Validation log

(Filled in by T024, T027 and T028.)

### 2026-12-10: automated checks (implementation session)

- **T026, quality gates**: `npm run lint`, `npm test` (26 files, 233 tests), `npm run build`,
  `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` and
  `cargo deny check advisories` all pass.
- **T027, partial**: quickstart §7.1 passes on the embedded debug build.
  `GET /theme-init.js` → `200`, `content-type: text/javascript`, `cache-control: no-cache`,
  1552 bytes, with the usual security headers. `/login` serves the `theme-color` meta and the
  script tag, and `SPA_CSP` is unchanged. **Still to do by hand**: §4 (no flash, including 20
  reloads on a phone), §5 rows 5.3 and 5.7–5.9, and §7.2 (RSS and cold load compared with the
  previous release).
- **T022 finding**: the contrast test also caught light `--muted-foreground` at 4.34:1 on
  `--muted`, so it was darkened from 0.556 to 0.54 (research R7 updated).
- **T024 and T028**: not run. They need a person with desktop browsers and real phones
  (quickstart §3 row 1.4, §5 and §6).

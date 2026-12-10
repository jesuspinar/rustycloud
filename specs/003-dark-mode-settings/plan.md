# Implementation Plan: Dark Mode Support

**Branch**: `003-dark-mode-settings` | **Date**: 2026-12-10 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/003-dark-mode-settings/spec.md`

## Summary

Turn on the dark color set that already exists in `frontend/src/index.css` and let people pick
*Match device*, *Light* or *Dark* in a new Settings section. The choice lives in `localStorage`
for that browser only. A tiny same-origin script, loaded in `<head>` before the app, applies the
right appearance before the first paint. It must be a separate file because the CSP forbids
inline scripts. A small external store in the app follows live device changes and syncs open
tabs. A few color tokens (`--input`, `--ring`, `--sidebar-ring`, light `--muted-foreground`) are adjusted so that text, input
borders and focus indicators meet WCAG AA, enforced by a token contrast test. The change is
frontend-only: no server, API, database or export changes.

## Technical Context

**Language/Version**: TypeScript ~6.0 (React 19) for the web UI. Rust stable is unchanged.

**Primary Dependencies**: React, react-router, shadcn/ui on `radix-ui` (adds the shadcn
`radio-group` component, built on the already-installed `radix-ui` package), Tailwind CSS 4,
lucide-react. No new packages.

**Storage**: Browser `localStorage`, key `rustycloud.appearance` ([data-model.md](./data-model.md)).
No server-side storage.

**Testing**: Vitest + Testing Library + jsdom (`frontend/tests`). Manual real-device checks in
[quickstart.md](./quickstart.md).

**Target Platform**: Current desktop and mobile Chrome, Firefox and Safari. The server is
unchanged (Linux x86_64/aarch64).

**Project Type**: Web application (Rust server with an embedded React frontend). This feature
touches only the frontend.

**Performance Goals**: Correct appearance on the first painted frame. Device changes are
followed within 1 s (SC-003). Choice changes are visible within 1 s (SC-002).

**Constraints**: CSP `script-src 'self'` (no inline scripts). No flash of the wrong appearance.
No change to server memory or binary behavior beyond one more embedded file of about 1.5 KB
(SC-006).

**Scale/Scope**: 7 routes (Login, Setup, Files, Trash, Settings, Admin, Not found) plus shared
dialogs, menus and sheets. About 6 new or changed source files.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | Notes |
|-----------|--------|-------|
| I. Simplicity Over Features | ✅ Pass | Traces to spec FR-001–FR-014. No new dependencies: `radio-group` is shadcn source copied into the repo, on the existing `radix-ui` package. One appearance mechanism (a class on `<html>`). A theme library and build plugins were rejected (research R1, R3). |
| II. Effortless Self-Hosting | ✅ Pass | No configuration, no external service. `theme-init.js` is embedded in the binary with the rest of `dist/`. |
| III. Data Ownership & Open Standards | ✅ Pass | No new account data, so the export format is unchanged. The preference stays on the person's device. |
| IV. Secure by Default | ✅ Pass | CSP is unchanged and still `script-src 'self'`. The new script is a same-origin static file: it makes no network requests, defines no globals and handles no user data. There are no new endpoints. `forbid(unsafe_code)` is unaffected (no Rust changes). |
| V. Test-First Quality Gates | ✅ Pass | Tests are written first for each story: the resolution table against both implementations, Settings UI tests, `index.html` markup and the token contrast check (research R8). No protocol-facing behavior changes, so no new server integration tests. The existing gates (`fmt`, `clippy`, `cargo test`, `npm run lint`, `npm test`) apply. |

**Technology constraints**: React + TypeScript + shadcn/ui ✅. The frontend stays embedded in
the single executable ✅. No telemetry ✅.

**Post-design re-check (after Phase 1)**: ✅ Still passing. The design added a contrast test and
a deliberate ~25-line duplication between `theme-init.js` and `appearance.ts`, guarded by
shared tests. That is simpler than the build-tooling alternative, so it needs no Complexity
Tracking entry.

## Project Structure

### Documentation (this feature)

```text
specs/003-dark-mode-settings/
├── plan.md              # This file
├── research.md          # Phase 0: design decisions R1–R9
├── data-model.md        # Phase 1: appearance choice, device setting, resolution
├── quickstart.md        # Phase 1: run and validation guide
├── contracts/
│   └── appearance.md    # Phase 1: storage, markup, live behavior, Settings UI, contrast pairs
├── checklists/
│   └── requirements.md  # Spec quality checklist
└── tasks.md             # Phase 2 output (/speckit-tasks, not created here)
```

### Source Code (repository root)

```text
frontend/
├── index.html                         # CHANGED: theme-color meta + <script src="/theme-init.js"> in <head>
├── public/
│   └── theme-init.js                  # NEW: pre-paint resolve-and-apply (contract C4)
├── src/
│   ├── index.css                      # CHANGED: color-scheme rules; --input/--ring tuned (research R7)
│   ├── lib/
│   │   └── appearance.ts              # NEW: choice store, resolve, apply, device + storage listeners (C5)
│   ├── hooks/
│   │   └── use-appearance.ts          # NEW: useSyncExternalStore wrapper → { choice, setChoice }
│   ├── components/
│   │   ├── Appearance.tsx             # NEW: Settings section with the radio group (C6)
│   │   └── ui/radio-group.tsx         # NEW: shadcn CLI output
│   └── pages/
│       └── Settings.tsx               # CHANGED: render <Appearance /> after <AppPasswords />
└── tests/
    ├── appearance.test.ts             # NEW: C1/C2/C5 table against appearance.ts and theme-init.js
    ├── Settings.appearance.test.tsx   # NEW: C6
    ├── index-html.test.ts             # NEW: C3
    └── contrast.test.ts               # NEW: C7 over index.css tokens

crates/                                # UNCHANGED: assets.rs already serves dist root files
```

`src/main.tsx` imports `src/lib/appearance.ts` once so its listeners start with the app,
whatever the first route is. The `Appearance` component only reads and writes through the hook.

**Structure Decision**: The existing web-application layout (Rust workspace in `crates/`, React
app in `frontend/`). All work is in `frontend/`. The backend serves the new file through the
existing embedded-asset fallback (research R2).

## Implementation Order (for /speckit-tasks)

1. **Foundation**: tests for the resolution table (C2), then `src/lib/appearance.ts`.
2. **US1 (P1)**: tests for C3/C4, then `public/theme-init.js` + `index.html` + `color-scheme`
   CSS; import the store in `main.tsx` for live device following. After this step, the app
   follows the device setting.
3. **US2 (P2)**: Settings tests (C6) and tab-sync tests (C5), then `radio-group`,
   `use-appearance.ts`, `Appearance.tsx`, `Settings.tsx`.
4. **US3 (P3)**: contrast test (C7) seen failing on `--input`/`--ring`, then tune the tokens,
   then the manual walkthrough (quickstart §6).
5. **Polish**: quickstart §4 and §7 on real devices; README mention if Settings is documented
   there.

## Complexity Tracking

No constitution violations, so nothing to justify.

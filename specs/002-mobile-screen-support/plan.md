# Implementation Plan: Mobile Screen Support

**Branch**: `002-mobile-screen-support` | **Date**: 2026-12-10 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/002-mobile-screen-support/spec.md`

## Summary

Make the existing web UI work on phones. Below 768 CSS px, the same width at which the side menu
already becomes an overlay, the file list and trash become one-column lists. Items get
large text, icons and tap targets. A tap opens an item, each item gets an actions button, a
long-press starts a multi-item selection mode with a bottom selection bar, and the side menu
closes after an entry is chosen. Wide screens stay exactly as they are.

This is a **frontend-only** change in `frontend/`, with no new dependency. One viewport check
(`useIsMobile`) picks a new `FileListNarrow` component, or the unchanged `FileList`. Sort state
moves up into `Files.tsx` so it survives a layout switch, next to the selection that already
lives there. Two small hand-written hooks, `useLongPress` and `useBackToClose`, cover gestures
and the back button. Details and alternatives are in [research.md](./research.md).

## Technical Context

**Language/Version**: TypeScript 6 + React 19 (frontend only). Node.js 24 at build time, from the
nix dev shell. Rust is untouched.

**Primary Dependencies**: Existing only: shadcn/ui (Radix UI, Tailwind CSS v4), react-router,
@tanstack/react-virtual, lucide-react. The shadcn `checkbox` component is added with the shadcn
CLI. It is copied source built on the `radix-ui` package already installed, so it adds no
package.

**Storage**: N/A. No server, database, disk-layout or export changes
([data-model.md](./data-model.md)).

**Testing**: Vitest + Testing Library (jsdom) for acceptance tests, with a viewport stub helper.
Manual device checks per [quickstart.md](./quickstart.md) for pixel sizes, sideways scrolling,
back gesture and large-folder timing (research R10).

**Target Platform**: Current iOS Safari, Android Chrome and Firefox at 360–767 CSS px. Desktop
browsers ≥ 768 px unchanged.

**Project Type**: Web service with an embedded single-page web app. This feature changes only
the single-page app.

**Performance Goals**: 10,000-entry folder shows first rows in < 2 s on a mid-range phone and
scrolls smoothly (SC-007). Item actions on a phone in < 1 min (SC-001). Moving 10 items in
< 45 s (SC-002).

**Constraints**: Text ≥ 16 px, icons ≥ 24 px, tap targets ≥ 44 × 44 px, all in `rem` (FR-008 to
FR-010). No sideways page scroll from 360 px (FR-003). Wide layout pixel-identical (SC-008). The
binary stays a single executable with the UI embedded.

**Scale/Scope**: About 7 new source files, about 5 modified, about 5 new test files. Two pages get
narrow layouts (Files, Trash). Two get fit-only fixes (Settings app passwords, Users). One
layout change (side menu).

No `NEEDS CLARIFICATION` remains. The one product question (multi-select on phones) was answered
in the spec on 2026-12-10.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

Constitution v1.1.0. **Pre-research: PASS. Post-design re-check: PASS.** No exceptions and no
complexity items.

| Principle | Status | Evidence in this plan |
|---|---|---|
| **I. Simplicity Over Features** | PASS | Traces to a written spec (four user stories). No new npm or crate dependency. Gestures and back-button handling are two small hooks instead of a gesture or routing library (R4, R6). Selection mode is derived from the existing selection, with no new state (R5). Playwright was considered for pixel checks and rejected (R10). |
| **II. Effortless Self-Hosting** | PASS | Nothing changes for installers. Still one binary with the UI embedded by rust-embed, and no config, migration or external service. |
| **III. Data Ownership & Open Standards** | PASS | No storage, metadata or protocol change. WebDAV and the export format are untouched. |
| **IV. Secure by Default** | PASS | No new endpoint, no auth change, no new data shown (only the existing `Entry`/`TrashEntry` fields). Destructive actions keep their existing confirmations. The history entries pushed by `useBackToClose` hold only a marker, with no user data. No `unsafe` and no Rust changes. `cargo deny` is unaffected. |
| **V. Test-First Quality Gates** | PASS | Each story's acceptance scenarios become Vitest suites written and seen failing first (R10). The existing `FileList.test.tsx` runs unchanged as a guard that the wide layout did not change. No HTTP or WebDAV behavior changes, so the integration suites stay as they are. All gates (fmt, clippy, test, deny, frontend lint and test) must pass. |
| Tech constraints | PASS | React + TypeScript + shadcn/ui. The new `checkbox` is added the constitution's way (copied by the shadcn CLI, then owned). File-specific views (narrow list, selection bar) are built in-house on top. |
| Workflow | PASS | Numbered branch `002-mobile-screen-support`, Spec Kit flow, Constitution Check present. |

**Post-design note**: The iOS system-wide Dynamic Type setting does not reach web pages in Safari
(research R8). FR-010 is met through browser text-size controls, which the spec's wording
allows. This is recorded as a known limit, not an exception.

## Project Structure

### Documentation (this feature)

```text
specs/002-mobile-screen-support/
├── spec.md
├── plan.md                     # this file
├── research.md                 # Phase 0: decisions R1–R10
├── data-model.md               # Phase 1: client view state and transitions (no stored data)
├── quickstart.md               # Phase 1: validation scenarios Q1–Q10
├── contracts/
│   └── ui-narrow-layout.md     # roles, names, gestures and sizes below 768 px
├── checklists/
│   └── requirements.md
└── tasks.md                    # Phase 2 (/speckit-tasks; not created here)
```

### Source Code (repository root)

Only `frontend/` changes. `N` = new, `M` = modified.

```text
frontend/
├── src/
│   ├── lib/
│   │   └── file-sort.ts            N  SortState, compare(): moved out of FileList (R2)
│   ├── hooks/
│   │   ├── use-mobile.ts              (unchanged; the single narrow/wide switch, R1)
│   │   ├── use-grid-selection.ts   N  keyboard + selection logic shared by both lists (FR-015)
│   │   ├── use-long-press.ts       N  500 ms / 10 px pointer-event long-press, swallows next click (R4)
│   │   └── use-back-to-close.ts    N  one history entry per open overlay; back closes it (R6)
│   ├── components/
│   │   ├── ui/checkbox.tsx         N  via `npx shadcn add checkbox` (radix-ui already present)
│   │   ├── FileList.tsx            M  sort becomes a controlled prop; markup and behavior unchanged
│   │   ├── FileListNarrow.tsx      N  virtualized two-line rows, actions menu, checkboxes (contract §2)
│   │   ├── SortMenu.tsx            N  narrow sort control (contract §3)
│   │   ├── SelectionBar.tsx        N  fixed bottom toolbar while selecting (contract §5)
│   │   ├── AppLayout.tsx           M  NavItem closes the narrow sheet; useBackToClose on openMobile (R7);
│   │   │                              shell is one viewport tall so lists stay virtualized
│   │   ├── Breadcrumbs.tsx         M  optional `replace` for navigation while selecting (R6)
│   │   └── AppPasswords.tsx        M  table wrapped in overflow-x-auto (R9)
│   └── pages/
│       ├── Files.tsx               M  owns SortState; picks FileList/FileListNarrow; narrow toolbar;
│       │                              SelectionBar; folder-upload capability check; upload-queue
│       │                              wrapper lifts above the SelectionBar while selecting (R9)
│       └── Trash.tsx               M  narrow list rendering of the same entries and actions (contract §6)
└── tests/
    ├── helpers.tsx                 M  setViewport("narrow" | "wide") matchMedia/innerWidth stub
    ├── FileList.test.tsx              (unchanged; wide-layout guard)
    ├── FileListNarrow.test.tsx     N  Story 1 + 2 scenarios, long-press, keyboard (FR-015)
    ├── Files.narrow.test.tsx       N  Story 3 selection bar; layout switch keeps folder/sort/selection
    ├── Trash.narrow.test.tsx       N  Story 1 scenario 5
    ├── AppLayout.test.tsx          N  Story 4 (narrow closes, wide keeps state); shell height
    ├── use-back-to-close.test.tsx  N  history push/pop/cleanup
    ├── file-sort.test.ts, SortMenu.test.tsx, use-long-press.test.tsx,
    │   FileListNarrow.selection.test.tsx, Files.selection.test.tsx,
    └── narrow-sizes.test.tsx, narrow-fit.test.tsx   N  per tasks.md
```

**Structure Decision**: Keep the existing layout of `frontend/`. The wide `FileList` keeps its
markup and behavior. The narrow layout is a sibling component that shares the sort comparator
through `lib/file-sort.ts`, and `Files.tsx` chooses between them. Admin needs no code change: its
table already scrolls inside an `overflow-x-auto` box (R9), which Q5 checks. The copied
`components/ui/sidebar.tsx` stays unmodified. Behavior changes go in our own `AppLayout`.

## Implementation Notes (2026-12-10)

Changes from the design above, made during `/speckit-implement`:

- **Item menus mount lazily.** Each row renders a plain actions button, and the Radix menu mounts
  only for the row whose menu is open. This keeps rows light while scrolling (research R3).
- **Shared keyboard and selection hook.** `use-grid-selection.ts` was extracted from `FileList`,
  so both lists answer the same keys (FR-015). The existing `FileList.test.tsx` still passes
  unchanged.
- **The selection bar has two rows** (close and count, then five labelled actions). One row
  cannot fit seven 44 px targets plus the count at 360 px (research R8, F4 of the analysis).
- **The analysis findings F1–F8 were applied:**
  - **F1:** menu choices and navigation while selecting use `replace`, and the current page
    only closes the sheet.
  - **F2:** download and rename end selection mode on phones.
  - **F5:** item menus act on their own item.
  - **F6:** the full name is shown as the menu label.
  - **F7:** a real folder-upload test.
  - **F8:** the pinned local shadcn CLI was used.
- **The app shell is one viewport tall.** This fixes an MVP bug where no list was ever
  virtualized in a real browser. See [validation.md](./validation.md). On desktop the toolbar now
  stays put while the list scrolls. This is the only visible wide-screen change (SC-008), and it
  is accepted as a bug fix.

## Complexity Tracking

No constitution violations and no added complexity to justify. No new dependencies. The two
hand-written hooks (`useLongPress`, about 40 lines, and `useBackToClose`, about 30 lines) are
smaller than any library alternative (research R4 and R6).

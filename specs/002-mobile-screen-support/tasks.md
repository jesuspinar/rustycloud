---

description: "Task list for Mobile Screen Support"
---

# Tasks: Mobile Screen Support

**Input**: Design documents from `/specs/002-mobile-screen-support/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/ui-narrow-layout.md, quickstart.md

**Tests**: Included. Constitution Principle V requires each story's acceptance tests to be written
and seen failing before the implementation, and plan.md lists the test suites.

**Organization**: Tasks are grouped by user story so each story can be built and tested on its own.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: Which user story the task belongs to (US1–US4)
- All paths are relative to the repository root. Only `frontend/` changes (plan.md).

## Conventions used by every task

- **Narrow** means `useIsMobile()` returns true (viewport < 768 CSS px, research R1).
- Roles and accessible names come from `contracts/ui-narrow-layout.md` (cited as **contract §N**).
  Tests query by those roles and names.
- Run frontend checks with `cd frontend && npm run lint && npm test` inside `nix develop`.

---

## Phase 1: Setup

**Purpose**: Shared tooling for all stories. No new npm packages.

- [X] T001 Add the shadcn checkbox component with `cd frontend && npx shadcn@latest add checkbox`, producing `frontend/src/components/ui/checkbox.tsx`. Confirm that `frontend/package.json` and `frontend/package-lock.json` are unchanged, since `radix-ui` already provides the primitive. If the CLI changed either file, revert that change and keep only the component file (plan.md, Technical Context).
- [X] T002 [P] Add `setViewport(kind: "narrow" | "wide")` to `frontend/tests/helpers.tsx`. It stubs `window.matchMedia` (`matches` true for `(max-width: 767px)` when narrow, and captures `change` listeners) and `window.innerWidth` (390 or 1280). Add a `fireViewportChange(kind)` companion that flips both and calls the captured listeners, for layout-switch tests (research R10). Also stub `(pointer: coarse)` to match when narrow.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared sort state and back-gesture handling, used by more than one story.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

### Tests (write first, see them fail)

- [X] T003 [P] Write `frontend/tests/file-sort.test.ts`, covering `compare()`: folders first, numeric collation (`file-2` before `file-10`), ties broken by name, and every key in both directions, per `data-model.md` `SortState.key` and `SortState.dir`.
- [X] T004 [P] Write `frontend/tests/use-back-to-close.test.tsx` inside a `MemoryRouter` with a real `window.history`. Cover four cases: opening pushes exactly one entry with the same URL; a `popstate` while open calls `close()` and leaves the route unchanged; closing another way calls `history.back()` once and leaves no extra entry; unmounting while open cleans up (`data-model.md` **Overlay history entry**, research R6).

### Implementation

- [X] T005 [P] Create `frontend/src/lib/file-sort.ts`: move the `Intl.Collator` and `compare()` out of `frontend/src/components/FileList.tsx`, export `SortKey`, `SortState` (`data-model.md` `SortState.key`, `SortState.dir`) and `DEFAULT_SORT = { key: "name", dir: 1 }`. Makes T003 pass.
- [X] T006 Change `frontend/src/components/FileList.tsx` to import from `@/lib/file-sort` and accept optional `sort?: SortState` and `onSortChange?: (s: SortState) => void` props. When they are absent, keep the current internal state so that `frontend/tests/FileList.test.tsx` passes **without edits**. Markup, classes and behavior stay identical (FR-001, SC-008). Depends on T005.
- [X] T007 In `frontend/src/pages/Files.tsx`, hold `const [sort, setSort] = useState<SortState>(DEFAULT_SORT)` (`data-model.md` **Sort**: kept across folder and layout changes) and pass it to `<FileList sort onSortChange>`. Depends on T006.
- [X] T008 [P] Create `frontend/src/hooks/use-back-to-close.ts`: `useBackToClose(open: boolean, close: () => void)`. Push `history.pushState({ ...history.state, rcOverlay: id }, "")` when `open` turns true, listen for `popstate` and call `close()`, and call `history.back()` when closed while its entry is still on top. Store only the marker, no user data (plan Constitution Check IV). Makes T004 pass.

**Checkpoint**: `npm test` passes, including the unchanged `FileList.test.tsx`. The wide UI is identical.

---

## Phase 3: User Story 1 - Browse and manage files as a list on a phone (Priority: P1) 🎯 MVP

**Goal**: On narrow screens, Files and Trash show one-column lists. Tap opens, each item has an actions button, and a sort control replaces the headers.

**Independent Test**: At 390 px, open a folder, tap into a subfolder, tap a file to download, then rename, move and trash items using only their actions buttons, with no sideways scrolling (spec Story 1, quickstart Q1).

### Tests for User Story 1 (write first, see them fail)

- [X] T009 [P] [US1] Write `frontend/tests/FileListNarrow.test.tsx` (reuse the `clientHeight`/`clientWidth` stub from `FileList.test.tsx`). Cover:
  - the `grid` "Files" with rows, each showing name, `formatBytes` size · `formatDate` for files and the date only for folders (FR-002);
  - no `columnheader`;
  - a tap on a folder or file row calls `onOpen` (FR-005);
  - the "Actions for {name}" button opens a menu with contract §2 items in order, **without** "Select" (added in US3), and each item calls `onAction` with the right action and entry;
  - keyboard ↑ ↓ Enter Space Delete F2 Escape behave like the wide list (FR-015).
- [X] T010 [P] [US1] Write `frontend/tests/SortMenu.test.tsx`. Cover: the button name "Sort: Name, ascending"; choosing Size then Descending calls `onChange({ key: "size", dir: -1 })` and updates the name (contract §3, FR-007).
- [X] T011 [P] [US1] Write `frontend/tests/Files.narrow.test.tsx` with `setViewport("narrow")`, `mockFetch` and `renderAt("/files/Photos", "/files/*", <Files />)`. Cover:
  - the narrow list renders and the table headers do not;
  - the toolbar has icon buttons named "New folder" and "Upload" and a Sort button;
  - the Upload menu shows "Files…" but not "Folder…" on a coarse pointer (research R9);
  - after sorting by Size descending, `fireViewportChange("wide")` shows the table with `aria-sort="descending"` on Size, and switching back keeps the same order and folder (FR-004);
  - tapping a folder row navigates.
- [X] T012 [P] [US1] Write `frontend/tests/Trash.narrow.test.tsx` with `setViewport("narrow")` and `mockFetch` returning two `TrashEntry` items. Cover:
  - the `list` "Trash" with `listitem`s showing name, original location (full path in `title`) and "Deleted permanently {date}";
  - "Restore {name}" posts to `/trash/{id}/restore`;
  - "Delete {name} permanently" asks for confirmation, then sends `DELETE /trash/{id}` (contract §6, spec Story 1 scenario 5).

### Implementation for User Story 1

- [X] T013 [P] [US1] Create `frontend/src/components/SortMenu.tsx`: a `DropdownMenu` with `DropdownMenuRadioGroup`s for key (Name, Size, Modified) and direction (Ascending, Descending). Props are `sort: SortState` and `onChange` (`data-model.md` `SortState.key`, `SortState.dir`, contract §3). Makes T010 pass.
- [X] T014 [US1] Create `frontend/src/components/FileListNarrow.tsx` with the same props as `FileList`, plus `sort: SortState`, sorting with `compare()` from `@/lib/file-sort`. Build it as follows:
  - **Virtualization**: `useVirtualizer` with `estimateSize` from the root font size and `measureElement` on each row (research R3).
  - **Structure**: `role="grid"` "Files" with two `gridcell`s per row: main cell (icon, name with ellipsis and `title`, secondary line) and actions cell with the "Actions for {name}" `DropdownMenu` (contract §2 order, no "Select" yet).
  - **Tap**: a tap on the main cell calls `onOpen`.
  - **Keyboard**: port `onKeyDown` from `FileList.tsx`.
  - **Fit**: no fixed widths, so it fits 360 px.

  Makes T009 pass.
- [X] T015 [US1] In `frontend/src/pages/Files.tsx`, read `const narrow = useIsMobile()` (`data-model.md` **Layout**, derived and never stored) and make these changes:
  - render `FileListNarrow` when narrow and `FileList` otherwise, both bound to the same `sort`/`selected` state;
  - when narrow, put `Breadcrumbs` on its own row;
  - make "New folder" and "Upload" icon-only buttons with `aria-label`s, and add `<SortMenu>`;
  - show the "Folder…" upload item only when `"webkitdirectory" in HTMLInputElement.prototype && !matchMedia("(pointer: coarse)").matches` (research R9).

  The wide toolbar is unchanged. Makes T011 pass. Depends on T013, T014.
- [X] T016 [US1] In `frontend/src/pages/Trash.tsx`, when `useIsMobile()` is true, render the entries as a `<ul aria-label="Trash">` of `<li>` rows instead of the `<table>`. Each row shows the icon and name, the original path (`truncate`, full path in `title`) and "Deleted permanently {formatDate(expires_at)}", with "Restore {name}" and "Delete {name} permanently" buttons wired to the existing `restore()` and `setConfirm()`. The wide table is unchanged. Makes T012 pass.

**Checkpoint**: US1 tests pass, `FileList.test.tsx` passes unchanged, and quickstart Q1 can be run at 390 px.

---

## Phase 4: User Story 2 - Readable, easy-to-tap items (Priority: P2)

**Goal**: Narrow rows meet the size minimums and follow the user's text size.

**Independent Test**: Measure rows, names, icons and buttons at 390 px against contract §9, and run 20 consecutive taps with ≥ 19 hits (quickstart Q2).

### Tests for User Story 2 (write first, see them fail)

- [X] T017 [P] [US2] Add a `describe("sizes")` block to a new file `frontend/tests/narrow-sizes.test.tsx` (jsdom has no layout, so assert the size tokens from research R8). In `FileListNarrow`:
  - name elements have `text-base`;
  - icons have `size-6`;
  - rows have `min-h-14`;
  - "Actions for …" buttons have `size-11`.

  In narrow `Trash`, the "Restore …" and "Delete … permanently" buttons have at least `h-11`/`min-w-11`. No size uses `px` units: assert that no inline `style` sets a pixel `fontSize` (FR-008, FR-009, FR-010).

### Implementation for User Story 2

- [X] T018 [US2] Apply the research R8 size tokens in `frontend/src/components/FileListNarrow.tsx`:
  - name `text-base`, secondary line `text-sm`;
  - icon `size-6`, row `min-h-14` with `py-2`;
  - actions button `size-11`;
  - whole main cell clickable;
  - `estimateSize = 3.5 * parseFloat(getComputedStyle(document.documentElement).fontSize)` (research R3).
- [X] T019 [P] [US2] Apply the research R8 size tokens to the narrow branch of `frontend/src/pages/Trash.tsx` (name `text-base`, icon `size-6`, buttons `h-11 min-w-11`) and to the narrow toolbar buttons and `SortMenu` trigger in `frontend/src/pages/Files.tsx` (`size-11` icon buttons). Makes T017 pass together with T018.

**Checkpoint**: T017 passes. Quickstart Q2 devtools measurements meet contract §9.

---

## Phase 5: User Story 3 - Select several items on a phone (Priority: P3)

**Goal**: Long-press, or "Select" in an item's menu, starts selection mode, with checkboxes, a bottom selection bar and bulk actions. Close, deselecting the last item, or back ends it.

**Independent Test**: At 390 px, long-press an item, tap four more, move all five in one action, then confirm that close and back end selection mode with nothing changed (quickstart Q3, Q7.3).

### Tests for User Story 3 (write first, see them fail)

- [X] T020 [P] [US3] Write `frontend/tests/use-long-press.test.tsx` with `vi.useFakeTimers()` and `fireEvent.pointerDown/Move/Up/Cancel`. Cover:
  - a press held for ≥ 500 ms fires `onLongPress` once;
  - moving > 10 px, `pointerup` before 500 ms or `pointercancel` does not fire it;
  - the `click` right after a fired long-press is swallowed, and an ordinary tap's click is not.

  Use the thresholds from the `data-model.md` **Long-press gesture** validation rules.
- [X] T021 [P] [US3] Write `frontend/tests/FileListNarrow.selection.test.tsx`. Cover:
  - a long-press on a row calls `onSelectedChange` with that name;
  - with a non-empty `selected`, every row shows a `checkbox` "Select {name}" and a tap toggles it instead of calling `onOpen`;
  - the item menu has a "Select" item after "Download as ZIP"/"Download" that selects the item;
  - the row's `contextmenu` event is `defaultPrevented` (contract §2, FR-006).
- [X] T022 [P] [US3] Write `frontend/tests/Files.selection.test.tsx` with `setViewport("narrow")` and `mockFetch`. Cover:
  - selecting 2 items shows the `toolbar` "Selection" with "2 selected";
  - "Move" opens the transfer dialog for both, and after submit the bar disappears;
  - "Rename" is disabled with 2 selected;
  - "Clear selection" hides the bar and sends no request;
  - a `popstate` while selecting clears the selection and keeps the route;
  - the desktop selection buttons are not rendered when narrow;
  - `fireViewportChange("wide")` keeps both rows `aria-selected`, and switching back shows the bar again (FR-004, `data-model.md` **Selection mode** transitions).

### Implementation for User Story 3

- [X] T023 [P] [US3] Create `frontend/src/hooks/use-long-press.ts`: `useLongPress(onLongPress)` returns pointer and click handlers, with a 500 ms timer, a 10 px movement cancel, cancel on `pointerup`/`pointercancel`/`pointerleave`, and a swallowed follow-up click. It keeps all state in refs, so it causes no re-renders (`data-model.md` **Long-press gesture**, research R4). Makes T020 pass.
- [X] T024 [P] [US3] Create `frontend/src/components/SelectionBar.tsx` with a `role="toolbar"` "Selection", fixed to the bottom with `pb-[env(safe-area-inset-bottom)]`:
  - "Clear selection" button and an `aria-live="polite"` "{n} selected";
  - "Download"/"Download as ZIP", "Rename" (enabled only for exactly 1), "Move", "Copy" and "Move to trash";
  - buttons at least `size-11`.

  Props are `selection: Entry[]`, `onAction(action, entries)` and `onClear()` (contract §5).
- [X] T025 [US3] Extend `frontend/src/components/FileListNarrow.tsx`:
  - attach `useLongPress` to each main cell, selecting that item;
  - when `selected.size > 0` (`data-model.md` **Selection mode**, derived), show a `Checkbox` "Select {name}" per row and make a tap toggle;
  - add "Select" to the item menu after "Download as ZIP"/"Download";
  - add `onContextMenu={e => e.preventDefault()}`, `select-none` and `[-webkit-touch-callout:none]` to rows (research R4).

  Makes T021 pass. Depends on T023.
- [X] T026 [US3] In `frontend/src/pages/Files.tsx`, when narrow:
  - hide the inline desktop selection buttons;
  - render `<SelectionBar>` while `selection.length > 0`, wired to the existing `onAction`/`download` handlers and `setSelected(new Set())`;
  - call `useBackToClose(narrow && selection.length > 0, () => setSelected(new Set()))`;
  - raise the upload-queue wrapper (`fixed right-4 bottom-4`) above the bar while it shows.

  Actions already clear the selection afterwards (existing `trash()`/`transfer()`). Makes T022 pass. Depends on T024, T025, T008.

**Checkpoint**: US1–US3 tests pass. Quickstart Q3 works in devtools.

---

## Phase 6: User Story 4 - Side menu closes after choosing a page (Priority: P4)

**Goal**: On narrow screens, choosing any menu entry, tapping outside or going back closes the sheet. Wide screens are unchanged.

**Independent Test**: At 390 px, choose each menu entry in turn and confirm the sheet closes after each. At 1280 px, the collapsed or expanded state never changes (quickstart Q4).

### Tests for User Story 4 (write first, see them fail)

- [X] T027 [P] [US4] Write `frontend/tests/AppLayout.test.tsx`, rendering `<AppLayout>` routes in a `MemoryRouter` with `mockFetch` returning `ME` (admin).
  - Narrow (`setViewport("narrow")`):
    - "Toggle Sidebar" opens the sheet (a `dialog` appears);
    - clicking the "Trash" link closes it and shows the trash route;
    - opening it again and clicking "Trash" (current page) closes it and keeps the route;
    - a `popstate` while open closes it without changing the route.
  - Wide: after collapsing with "Toggle Sidebar", clicking a link leaves `data-state="collapsed"` on the sidebar (FR-011, FR-012, FR-013, contract §7).

### Implementation for User Story 4

- [X] T028 [US4] In `frontend/src/components/AppLayout.tsx`, have `NavItem` read `const { isMobile, setOpenMobile } = useSidebar()` and add `onClick={() => { if (isMobile) setOpenMobile(false); }}` to the `NavLink`. Add a small inner component under `SidebarProvider` that calls `useBackToClose(isMobile && openMobile, () => setOpenMobile(false))` (`data-model.md` **Side menu open (narrow)**, research R6, R7). Do not modify `frontend/src/components/ui/sidebar.tsx`. Makes T027 pass. Depends on T008.

**Checkpoint**: All four stories work independently. Quickstart Q4 passes in devtools.

---

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose**: Fit the other pages (FR-003), run all gates, and validate on real devices.

- [X] T029 [P] Wrap the app-passwords `<table>` in `frontend/src/components/AppPasswords.tsx` in `<div className="overflow-x-auto rounded-md border">`, moving `rounded-md border` from the table to the wrapper, so only the table scrolls sideways at 360 px (FR-003, research R9). Existing `frontend/tests/AppPasswords.test.tsx` must pass unchanged.
- [X] T030 [P] Add an "Using rustycloud on a phone" note to `README.md`: open `http://<server>:8080` in the phone's browser; long-press to select; text size follows the browser's text-size setting; iOS system Dynamic Type does not apply (research R8).
- [X] T031 Run all quality gates inside `nix develop`: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, `cargo deny check`, `(cd frontend && npm run lint && npm test && npm run build)`. Confirm that `git diff main -- frontend/package.json frontend/package-lock.json` is empty, so the `npmDepsHash` in `flake.nix` stays valid. If it is not empty, update the hash and justify it in plan.md.
- [X] T032 Validate quickstart Q1–Q6 and Q8–Q10 in devtools device mode (390 × 844 and 360 × 740, 1280 × 800 for Q10 against a `main` build) per `specs/002-mobile-screen-support/quickstart.md`. Record results, including SC-001 to SC-008 timings and measurements, in `specs/002-mobile-screen-support/validation.md`.
- [ ] T033 Validate quickstart Q1–Q4, Q6, Q7 and Q9 on one real iPhone (Safari) and one real Android phone (Chrome) against the server on the LAN. Pay particular attention to Q7 (back gesture and history, the risk named in research R6). Append the results to `specs/002-mobile-screen-support/validation.md`, and file any failure as a new regression test before fixing it (Principle V).

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: none.
- **Foundational (Phase 2)**: after Setup. Blocks every story.
- **US1 (Phase 3)**: after Foundational.
- **US2 (Phase 4)**: after US1. It sizes the components US1 creates (`FileListNarrow`, narrow Trash, narrow toolbar).
- **US3 (Phase 5)**: after US1. It extends `FileListNarrow` and the narrow `Files` toolbar. Independent of US2.
- **US4 (Phase 6)**: after Foundational only (uses T008). Independent of US1–US3, and can be built in parallel with US1.
- **Polish (Phase 7)**: after the stories you intend to ship. T029 and T030 can start at any time.

### Task-level dependencies

- T005 → T006 → T007 (sort extraction chain).
- T008 → T026, T028 (back-to-close users).
- T013, T014 → T015. T014 → T018 → (T025). T023 → T025 → T026. T024 → T026.
- Tests precede their implementation: T003→T005, T004→T008, T009→T014, T010→T013, T011→T015, T012→T016, T017→T018/T019, T020→T023, T021→T025, T022→T026, T027→T028.

### Story dependency graph

```text
Setup ─▶ Foundational ─┬─▶ US1 (P1) ─┬─▶ US2 (P2)
                       │             └─▶ US3 (P3)
                       └─▶ US4 (P4)
                                        all ─▶ Polish
```

### Parallel Opportunities

- Setup: T002 alongside T001.
- Foundational: T003, T004 and T008 in parallel, and T005 alongside them. T006 and T007 are sequential.
- US1: all four test tasks (T009–T012) in parallel, then T013 alongside T014 and T016. T015 last.
- US2: T019 alongside T018 (different files).
- US3: T020–T022 in parallel, then T023 and T024 in parallel.
- US4: the whole phase can run in parallel with US1 (different files: `AppLayout.tsx` only).
- Polish: T029 and T030 in parallel with any story.

---

## Parallel Example: User Story 1

```bash
# Write all US1 acceptance tests together (each in its own file):
Task: "T009 FileListNarrow rows, tap, actions menu, keyboard in frontend/tests/FileListNarrow.test.tsx"
Task: "T010 Sort control in frontend/tests/SortMenu.test.tsx"
Task: "T011 Files narrow toolbar and layout switch in frontend/tests/Files.narrow.test.tsx"
Task: "T012 Trash narrow list in frontend/tests/Trash.narrow.test.tsx"

# Then build independent components together:
Task: "T013 SortMenu in frontend/src/components/SortMenu.tsx"
Task: "T014 FileListNarrow in frontend/src/components/FileListNarrow.tsx"
Task: "T016 Narrow trash list in frontend/src/pages/Trash.tsx"
```

## Parallel Example: User Story 3

```bash
Task: "T020 use-long-press tests in frontend/tests/use-long-press.test.tsx"
Task: "T021 selection-mode list tests in frontend/tests/FileListNarrow.selection.test.tsx"
Task: "T022 selection bar page tests in frontend/tests/Files.selection.test.tsx"
# then
Task: "T023 useLongPress in frontend/src/hooks/use-long-press.ts"
Task: "T024 SelectionBar in frontend/src/components/SelectionBar.tsx"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1 Setup → Phase 2 Foundational (the wide UI must still pass `FileList.test.tsx` unchanged).
2. Phase 3 (US1): phones get a usable list for files and trash.
3. **Stop and validate**: quickstart Q1 and Q10 (wide unchanged).

### Incremental Delivery

1. Setup + Foundational → no visible change.
2. US1 → usable mobile file manager (MVP).
3. US4 → menu closes itself (small, can ship alongside US1).
4. US2 → comfortable sizes.
5. US3 → bulk selection.
6. Polish → other pages fit, gates, real-device validation.

---

## Notes

- [P] tasks touch different files and have no dependencies on incomplete tasks.
- Never edit `frontend/tests/FileList.test.tsx` or `frontend/src/components/ui/sidebar.tsx`. They guard and hold the unchanged wide behavior.
- Commit after each task or logical group, using Conventional Commits (`feat:`, `test:`, `docs:`).

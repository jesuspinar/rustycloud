---

description: "Task list for Text and Markdown Editor"
---

# Tasks: Text and Markdown Editor

**Input**: Design documents from `/specs/006-text-file-editor/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/editor.md, quickstart.md

**Tests**: Included. Constitution Principle V requires acceptance tests that are written and seen
failing before each story's implementation. The test approach is in research.md R12.

**Organization**: Tasks are grouped by user story so that each story can be implemented and
tested on its own.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: The user story a task belongs to (US1–US4, as numbered in spec.md)
- Runtime changes are all in `frontend/`. The server (`crates/`) gets tests only (research R1).

## Conventions used below

- "Contract §n" refers to the sections of `specs/006-text-file-editor/contracts/editor.md`.
- "Rn" refers to the decisions in `specs/006-text-file-editor/research.md`.
- Field rules are cited as `data-model.md` **Entity.field**. The entities are:
  - **Editable file** (`name`, `size`, `markdown`)
  - **Editor route** (`folder`, `edit`, `editorFromList`, `rcOverlay`)
  - **Loaded document** (`path`, `ownerId`, `etag`, `bom`, `lineEnding`, `baseline`)
  - **Editor state** (the state diagram and its side-effects table)
  - **Preview mode** (`edit`, `preview`, `split`)
  - **New file name** (its rules table)
- Run frontend commands inside `nix develop` from `frontend/` (`npm test`, `npm run lint`).
  Run Rust commands from the repository root.
- Component tests mock `fetch` for `/api/v1/content`, `/api/v1/tree` and `/api/v1/me`. They
  reuse the render and router helpers in `frontend/tests/helpers.tsx`.
- jsdom has no layout and no real clipboard. Keyboard-overlap and real-browser behavior are
  checked in quickstart.md.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Test fixtures shared by several stories.

- [X] T001 [P] Create the small encoding fixtures in `frontend/tests/fixtures/editor-text/`, with exact bytes, listed in quickstart §0:
  - `a-notes.txt` (LF + final newline)
  - `b-readme.md` (headings, list, link, fenced code, table, task list, strikethrough)
  - `c-windows.txt` (CRLF)
  - `d-bom.md` (EF BB BF + CRLF)
  - `e-no-final-newline.txt`
  - `f-mixed-endings.txt` (LF, CRLF and lone CR)
  - `g-empty.txt` (0 bytes)
  - `h-latin1.txt` (Windows-1252 bytes such as 0xE9)
  - `i-binary.txt` (the first 64 bytes of a PNG)
  - `M-UPPER.TXT`, `n-Readme.Md`
  - `o-data.csv`, `p-README`, `q-notes.markdown`

  Add `frontend/tests/fixtures/editor-text/make-large.mjs`. It writes `j-big.txt` (4 900 000 bytes), `k-too-big.txt` (5 100 000 bytes) and `l-one-line.txt` (one 100 000-character line) into `frontend/tests/fixtures/editor-text/large/`. Add that folder to `.gitignore`, so 10 MB of fixtures are not committed.
- [X] T002 [P] Create the Markdown attack fixtures in `frontend/tests/fixtures/editor-malicious/`, one file per row of contract §5:
  - `script-tag.md`
  - `img-onerror.md`
  - `javascript-link.md` (inline, mixed case and entity-encoded `javascript:`)
  - `data-link.md`
  - `svg-inline.md`
  - `iframe.md`
  - `external-image.md`
  - `reference-link-js.md`
  - `autolink-js.md`
  - `html-comment-tricks.md`
  - `nested-html-in-table.md`

  Start each file with a comment line stating what it attacks.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: The pure helpers every story uses (editable rules, byte codec, address) and the
server guarantees the editor relies on.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

### Tests (write first, see them fail)

- [X] T003 [P] Write `frontend/tests/editable.test.ts` for `isEditable(entry)` and `MAX_EDITABLE_BYTES`. Cover `data-model.md` **Editable file.name**: `txt`/`md` in any case editable; `.md`, `notes.`, `README`, `x.markdown`, `x.csv` not; folders never. Cover **Editable file.size**: exactly 5 000 000 bytes editable, 5 000 001 not. Cover **Editable file.markdown**: true only for `md`. Also assert that no name is both `isEditable` and `isViewable` (`frontend/src/lib/viewable.ts`).
- [X] T004 [P] Write `frontend/tests/text-codec.test.ts` for `decodeText(bytes)` and `encodeText(text, meta)` against the T001 fixtures and contract §6.
  - BOM detected and stripped (`data-model.md` **Loaded document.bom**).
  - Dominant line ending, with ties and no-break files defaulting to `\n` (**Loaded document.lineEnding**).
  - Text normalized to `\n` (**Loaded document.baseline**).
  - `h-latin1.txt` and `i-binary.txt` → `not-text`, as is a string containing U+0000.
  - `encodeText(decodeText(f).text, meta)` is byte-identical to `f` for every fixture except `f-mixed-endings.txt`, which is saved in its dominant style.
  - A generated 4.9 MB text decodes and encodes in under 200 ms in Vitest.
- [X] T005 [P] Write `frontend/tests/editor-route.test.ts`.
  - `editorRoute("/A B", "x#1.md")` is `/files/A%20B?edit=x%231.md`.
  - `searchParam(search, "edit")` returns the decoded name, or `null` for empty or malformed values (`data-model.md` **Editor route.edit**).
  - `viewParam` still passes its existing cases in `frontend/tests/viewer-route.test.ts`.
  - When both `view` and `edit` are present, the helper used by Files (`openTarget(search)`) returns the edit target.
- [X] T006 [P] Add the relied-on server cases in contract §1 to `crates/rustycloud/tests/api_files.rs`:
  - `stale_if_match_on_a_deleted_file_is_refused_and_creates_nothing` (412, no file afterwards);
  - `keep_both_after_a_stale_write_adds_a_numbered_copy` (201 `name (1).ext`, original bytes intact);
  - `a_replace_fits_the_quota_through_the_size_credit` (limit = usage + 10 bytes; replacing a 1 000-byte file with 1 005 bytes succeeds; 2 000 bytes → 413 and the file is unchanged);
  - `a_same_length_rewrite_changes_the_etag`.

  These document existing behavior and are expected to pass at once. If any fails, stop and report it: research R1 would be wrong.

### Implementation

- [X] T007 [P] Create `frontend/src/lib/editable.ts` with the `txt`/`md` table, `MAX_EDITABLE_BYTES = 5_000_000`, `isEditable(entry)` and `isMarkdown(name)`, until T003 passes. Follow `data-model.md` **Editable file.name**, **Editable file.size** and **Editable file.markdown**. Reuse the extension rule from `frontend/src/lib/viewable.ts` by exporting its `extension()`, not by copying it (R2).
- [X] T008 [P] Create `frontend/src/lib/text-codec.ts` until T004 passes (R3). Follow `data-model.md` **Loaded document.bom**, **Loaded document.lineEnding** and **Loaded document.baseline**. `decodeText` returns `{ ok: true, text, meta: { bom, lineEnding } } | { ok: false, reason: "not-text" }`. Use `TextDecoder("utf-8", { fatal: true, ignoreBOM: true })` after stripping the BOM yourself. `encodeText` returns a `Uint8Array`.
- [X] T009 [P] In `frontend/src/lib/routes.ts`, add `searchParam(search, key)`, rewrite `viewParam` on top of it, and add `editorRoute(dir, name)` (built on `folderRoute`, `data-model.md` **Editor route.folder**) and `openTarget(search)` until T005 passes (`data-model.md` **Editor route.edit**, R7).
- [X] T010 Run `cargo test --test api_files` and `npm test -- editable text-codec editor-route viewer-route` (from `frontend/`). All of T003–T006 must pass.

**Checkpoint**: Helpers and server guarantees are in place, and user stories can begin.

---

## Phase 3: User Story 1 - Open a text file and edit it (Priority: P1) 🎯 MVP

**Goal**: Opening a `.txt`/`.md` file of up to 5 MB shows it in an editor. Saving with *Save*
or Ctrl/Cmd+S writes exactly the text, and unsaved changes are never dropped by Close, Esc,
Back or reload.

**Independent Test**: Upload `a-notes.txt` and `b-readme.md`, open each, edit, save, and
download. The contents match exactly. A ZIP still downloads. (Spec Story 1; quickstart §3.)

### Tests for User Story 1 (write first, see them fail)

- [X] T011 [P] [US1] Write `frontend/tests/client.test.ts`.
  - With `holdUnauthorized(true)`, a 401 from `api.get` throws `ApiError` but does not call the unauthorized handler (set via `setUnauthorizedHandler`).
  - After `holdUnauthorized(false)`, it calls the handler again.
  - Nested holds are counted, so two holders must both release.
- [X] T012 [P] [US1] Write the Story 1 block of `frontend/tests/Files.editor.test.tsx`, using a listing of `a-notes.txt`, `b-readme.md`, `big.txt` (5 100 000 bytes), `latin.txt` (served with T001's `h-latin1.txt` bytes), `photo.jpg`, `z.zip` and `Sub/`. Cover spec Story 1 acceptance scenarios 1–8 and contract §2–§4:
  - **Opening**: click, Enter and menu *Open* on `a-notes.txt` push `?edit=a-notes.txt` with `editorFromList` (`data-model.md` **Editor route.editorFromList**). The dialog is labelled by the name, shows the text, and focus is in the textarea at position 0. No download is started.
  - **Menus**: they show *Open* and *Download* for `a-notes.txt` and only *Download* for `big.txt`. Opening `big.txt` and `z.zip` downloads. Opening `photo.jpg` still pushes `?view=`.
  - **Not text**: `latin.txt` shows the `unavailable: not-text` message with *Download* and *Close*.
  - **Closing clean**: with no changes, Close, Esc and a simulated Back (popstate of the **Editor route.rcOverlay** entry) close without a prompt. The folder is shown and focus returns to the `a-notes.txt` row.
  - **Closing dirty**: after typing, Close, Esc and Back show *Discard unsaved changes to a-notes.txt?*. *Keep editing* keeps the text and re-arms Back (a second Back prompts again). *Discard* closes.
  - **Leaving the page**: while dirty, a `beforeunload` event is cancelled. While clean, it is not.
  - **Direct address**: rendering at `/files/?edit=a-notes.txt` with no history state opens the editor, and Close replaces the entry with `/files`. `?edit=missing.txt` shows "This file is no longer available."
  - **Loading**: the loading indicator appears while `GET /content` is pending.
- [X] T013 [P] [US1] Write the base block of `frontend/tests/TextEditor.save.test.tsx` (FR-008–FR-012, R5, `data-model.md` **Editor state**):
  - *Save* is disabled until the text changes, and Ctrl+S / Cmd+S with no changes sends nothing.
  - After typing, Ctrl+S calls `preventDefault` and sends `PUT /api/v1/content/<path>` with `If-Match` equal to the `ETag` of the `GET` response (`data-model.md` **Loaded document.etag**). The body equals `encodeText(text, meta)` for `c-windows.txt` and `d-bom.md` (CRLF and BOM kept).
  - The textarea is read-only while the request is pending.
  - On 200, the status shows and announces "Saved", *Save* is disabled again, and the response's `ETag` is used as `If-Match` on the next save.
  - The page's `onSaved` callback is called so the listing reloads.
  - Undoing back to the loaded text clears the unsaved state after the debounce (**Loaded document.baseline**).
  - A network failure and a 500 each show a save error, keep the text and the unsaved state, and a second *Save* retries.

### Implementation for User Story 1

- [X] T014 [P] [US1] Add `holdUnauthorized(hold: boolean)` to `frontend/src/api/client.ts` with a hold counter, consulted before `onUnauthorized()` runs, until T011 passes (R8).
- [X] T015 [P] [US1] Create `frontend/src/hooks/use-unsaved-guard.ts`: `useUnsavedGuard(dirty)`. While `dirty`, it adds a `beforeunload` listener that calls `preventDefault()` and sets `returnValue`, and holds `holdUnauthorized(true)`. It releases both when clean or unmounted (`data-model.md` **Editor state** side-effects table, R7, R8).
- [X] T016 [P] [US1] Create `frontend/src/hooks/use-visual-viewport.ts`, which returns `visualViewport.height` (falling back to `innerHeight`) and updates on `resize`/`scroll` of `window.visualViewport` (R10).
- [X] T017 [US1] Create `frontend/src/hooks/use-text-document.ts` with the load and save half of `data-model.md` **Editor state**: `loading` → `ready` | `unavailable(too-large | not-text | gone | failed)`, then `saving` → `ready` | `save-error(network | other)`. It is fed by `GET /content` with raw `fetch` (`credentials: "same-origin"`, no global 401 redirect, R5).
  - It keeps **Loaded document.path**, **Loaded document.etag**, **Loaded document.bom**, **Loaded document.lineEnding** and **Loaded document.baseline**, with **Loaded document.ownerId** set from `useAuth().me.id`.
  - It treats a fetched body over `MAX_EDITABLE_BYTES` as `too-large` (**Editable file.size**).
  - It exposes `save(text)`, which sends `PUT` with `If-Match`, and `isDirty(text)`.
  - It leaves 412, 401, 413 and 507 as a generic `save-error: other` for now. US2 maps them.
- [X] T018 [P] [US1] Create `frontend/src/components/editor/EditorMessage.tsx` with the `unavailable: not-text | gone | failed`, `confirm-discard` (shadcn `AlertDialog`, *Keep editing* focused by default) and generic `save-error` panels of contract §4.
- [X] T019 [US1] Create `frontend/src/components/editor/TextEditor.tsx` until T013 passes (contract §3):
  - **Shell**: a Radix `Dialog` shell like `FileViewer.tsx`, sized by `use-visual-viewport`, with a toolbar holding the middle-truncated name, the save status, *Save*, *Download* (an overflow menu on narrow screens) and *Close*, with controls `size-11` on narrow screens.
  - **Text field**: an uncontrolled `<textarea>` (`wrap="soft"`, monospace, `aria-label` = name, read-only while saving).
  - **Dirty tracking**: the dirty flag is set on the first `input`, then rechecked against **Loaded document.baseline** on a 300 ms debounce (R4).
  - **Keys**: Ctrl/Cmd+S handling, and an `aria-live="polite"` region.
  - **Guards**: `useUnsavedGuard(dirty)`, plus `useBackToClose` with a re-arm key so *Keep editing* after Back pushes the **Editor route.rcOverlay** entry again (R7).
  - **Close requests**: Close, Esc and Back all go through one `requestClose()` that shows `confirm-discard` when dirty.

  *Done with a small hook of its own, `frontend/src/hooks/use-editor-history.ts`, instead of `useBackToClose`: every exit pops the guard entry first, so two history steps never race (research R7).*
- [X] T020 [US1] Wire the editor into `frontend/src/pages/Files.tsx` until T012 passes.
  - `open(entry)` order: folder → `isEditable` (push `editorRoute` with `{ editorFromList: true }`) → `isViewable` → download.
  - Compute `editName` and `editEntry` from `openTarget(location.search)` against the listing only (`data-model.md` **Editor route.edit**), and render a lazily imported `TextEditor` when present, instead of `FileViewer`.
  - Add `closeEditor()`, mirroring `closeViewer()` and using **Editor route.editorFromList**.
  - Return focus to the edited row through the existing `lastViewed` / `focusEntry` path.
  - Call `reload()` from `onSaved`, and `download([entry])` for *Download*.
- [X] T021 [P] [US1] In `frontend/src/components/FileList.tsx` and `frontend/src/components/FileListNarrow.tsx`, show *Open* and *Download* for entries where `isEditable(entry)`. Larger `.txt`/`.md` files keep *Download* only (contract §3). Update the `onOpen` doc comments.
- [X] T022 [US1] Run `npm test` and `npm run lint`. All tests from T003–T013 and the existing suites (`Files.viewer`, `FileList`, `FileListNarrow`, `routes`, `auth-pages`) must pass.

**Checkpoint**: User Story 1 is fully usable as the MVP. Validate it with quickstart §3.

---

## Phase 4: User Story 2 - Never lose someone else's changes (Priority: P2)

**Goal**: A save based on an outdated version is refused. The person chooses *Save as copy*,
*Replace* (re-checked) or *Discard and reload*, and deleted files are never silently recreated.
Every save failure keeps the text, and an expired session can be recovered from without
retyping.

**Independent Test**: Open `todo.md` in two tabs, save in one, then save in the other. The
three choices appear, and no version is lost unless explicitly chosen. (Spec Story 2;
quickstart §4–§5.)

### Tests for User Story 2 (write first, see them fail)

- [X] T023 [P] [US2] Write `frontend/tests/TextEditor.conflict.test.tsx` (FR-015–FR-017, R6, contract §4). `PUT` answers 412, and `GET /tree/<dir>` is then mocked three ways:
  - **(a) The file is listed with a new etag** → `conflict: changed` with *Save as copy*, *Replace* and *Discard and reload*. The text and the unsaved state are kept, and the textarea stays editable.
    - *Replace* sends `If-Match` with the listing's etag, not `conflict=replace`. When that `PUT` also gets 412, the conflict panel appears again.
    - *Discard and reload* refetches and shows the new text, now clean.
    - *Save as copy* sends `PUT ?conflict=keep_both` to the same path with no `If-Match`. On 201 `todo (1).md`, it announces "Saved as todo (1).md", calls `onSwitchFile("todo (1).md")`, and uses the copy's `ETag` from then on.
  - **(b) The file is absent** → `conflict: deleted` with *Save as copy* and *Copy text* only. No *Replace*.
  - **(c) The listing returns 404** → `conflict: folder-gone` with *Copy text* only.
  - **Copy text**: calls `navigator.clipboard.writeText(text)`. When that is missing or rejects, it selects all of the textarea instead.
  - **SC-004**: a generated loop of 100 sequences (random interleavings of local edits, remote changes and choices) asserts that the mocked server's final content is always either the remote text or the local text, and the local one only after *Replace* or under the copy name. The remote text is never silently dropped.
- [X] T024 [P] [US2] Extend `frontend/tests/TextEditor.save.test.tsx` with the error mapping of R5 and contract §4:
  - **Quota**: 413 `quota_exceeded` shows the server message plus "Free some space or empty the trash, then save again."
  - **Disk full**: 507 shows the disk message.
  - **Signed out**: 401 shows `save-error: signed-out`, with no call to the unauthorized handler and the text kept.
    - *Sign in again* is a link to `/login?next=<folder route>` with `target="_blank"` and `rel="noopener"`.
    - The next *Save* first calls `GET /me`. If that is still 401, the message stays. If it returns another `id` than **Loaded document.ownerId**, it shows `save-error: other-account` and sends no `PUT`. If it returns the same `id`, it sends the `PUT` with the original `If-Match`.
  - **Background 401**: while dirty, a 401 from an unrelated `api.get` does not redirect.

### Implementation for User Story 2

- [X] T025 [US2] Extend `frontend/src/hooks/use-text-document.ts` with the conflict and error half of `data-model.md` **Editor state** until T023 and T024 pass:
  - **Conflicts**: 412 → `checking` (`GET /tree/<dir>` with raw `fetch`) → `conflict(changed | deleted | folder-gone)`, remembering the listing's etag for *Replace*.
  - **Actions**: `replace()`, `saveAsCopy()` (with the `saving-copy` state), `discardAndReload()`, and `copyText(text)` with the select-all fallback.
  - **Errors**: map 413, 507, 401 and network failures to `save-error` reasons.
  - **Account check**: run the `GET /me` check against **Loaded document.ownerId** before any retry that follows `signed-out` (R8).
- [X] T026 [P] [US2] Add the `conflict: changed | deleted | folder-gone` panels and the `save-error: quota | disk | network | signed-out | other-account` panels to `frontend/src/components/editor/EditorMessage.tsx`, with the exact actions of contract §4. Show them as a non-modal banner above the textarea, so the text stays editable.
- [X] T027 [US2] Wire the new states into `frontend/src/components/editor/TextEditor.tsx`. Pass `onSwitchFile(name)` from `frontend/src/pages/Files.tsx`: it `navigate`s to `editorRoute(dir, name)` with `replace` and the same history state, and calls `reload()`. After a *Save as copy*, Close returns focus to the copy's row (`data-model.md` **Editor state** side-effects table).
- [X] T028 [US2] Run `npm test` and `npm run lint`. T023, T024 and all US1 tests must pass.

**Checkpoint**: Stories 1 and 2 work. Validate them with quickstart §4–§5.

---

## Phase 5: User Story 3 - Create a new text or Markdown file (Priority: P2)

**Goal**: *New text file* asks for a name, creates the empty file without ever overwriting
anything, and opens it in the editor.

**Independent Test**: In an empty folder, create `ideas.md`, type, save and close. The file
has the text. Creating `ideas.md` again is refused. (Spec Story 3; quickstart §6 "Create".)

### Tests for User Story 3 (write first, see them fail)

- [X] T029 [P] [US3] Add `newTextFileName(input, existingNames)` and `defaultNewName(existingNames)` cases to `frontend/tests/editable.test.ts`. Cover every row of `data-model.md` **New file name**, including `IDEAS.MD` kept as is, `notes` → `notes.txt`, and `Untitled.txt` → `Untitled (1).txt` → `Untitled (2).txt` as names are taken.
- [X] T030 [P] [US3] Add the Story 3 block to `frontend/tests/Files.editor.test.tsx` (spec Story 3 scenarios 1–4, FR-018–FR-020):
  - *New text file* (desktop button and narrow icon button with `aria-label`) opens the prompt with `Untitled.txt`, and "Untitled" is selected.
  - Submitting `ideas.md` sends `PUT /api/v1/content/<dir>/ideas.md?conflict=fail` with an empty body. On 201, it reloads and pushes `editorRoute(dir, "ideas.md")` with `editorFromList`.
  - A 409 shows "An item with this name already exists." and nothing navigates.
  - A 400 `invalid_name` shows the server rule.
  - `a/b.txt` and `notes.doc` are refused before any request.

### Implementation for User Story 3

- [X] T031 [P] [US3] Add `newTextFileName` and `defaultNewName` to `frontend/src/lib/editable.ts` until T029 passes (`data-model.md` **New file name**, R11).
- [X] T032 [P] [US3] Add an optional `selectRange?: [number, number]` prop to `frontend/src/components/PromptDialog.tsx`, applied once on open with `setSelectionRange`. Existing callers are unchanged. *Done without a change: `PromptDialog` already selects the name without its extension on focus, which is exactly this range.*
- [X] T033 [US3] In `frontend/src/pages/Files.tsx`, add the *New text file* button with a `FilePlus` icon next to *New folder*: `size-11` icon-only with an `aria-label` on narrow screens, and icon + label on wide screens. Add a `prompt.kind === "new-text-file"` `PromptDialog` that validates with `newTextFileName`, creates the file with a raw `PUT ?conflict=fail` (empty body), maps 409/400 through `errorMessage`, and then opens the editor, until T030 passes.
- [X] T034 [US3] Run `npm test` and `npm run lint`. T029, T030 and all earlier tests must pass.

**Checkpoint**: Stories 1–3 work. Validate them with quickstart §6 "Create".

---

## Phase 6: User Story 4 - Preview Markdown formatting (Priority: P3)

**Goal**: `.md` files get *Edit* / *Preview* / *Side by side*. The preview renders the
unsaved text safely: raw HTML as text, only `http`/`https`/`mailto` links (opening in a new
tab), and no images loaded.

**Independent Test**: Open a `.md` file with headings, a list, a link, code and a table, and
preview it, including unsaved edits. A `.txt` file has no preview control. (Spec Story 4;
quickstart §6 "Preview" and §7.)

### Setup for User Story 4

- [X] T035 [US4] In `frontend/`, run `npm install --save-exact react-markdown@10.1.0 remark-gfm@4.0.1`. Commit `package.json` and `package-lock.json`, then update `npmDepsHash` in `flake.nix`: run `nix build .#rustycloud` and take the hash it reports. Check `npm audit --omit=dev` (plan Complexity Tracking).

### Tests for User Story 4 (write first, see them fail)

- [X] T036 [P] [US4] Write `frontend/tests/markdown-safety.test.ts`. It asserts the exact configuration in contract §5:
  - `remarkPlugins` is `[remarkGfm, htmlAsText]`, and `rehypePlugins` is empty.
  - `urlTransform` keeps `https://x`, `http://x` and `mailto:a@b`, and returns `""` for `javascript:alert(1)`, ` JaVaScRiPt:…`, `data:text/html,…`, `vbscript:…`, `/files/x`, `other.md` and `#h`.
  - `components.a` renders `target="_blank"` and `rel="noopener noreferrer"`.
  - `components.img` renders `[image: …]` text and no `<img>`.
  - `components.input` is disabled.
- [X] T037 [P] [US4] Write `frontend/tests/MarkdownPreview.test.tsx`.
  - **Formatting**: `b-readme.md` renders `h1`/`h2`, `ul`/`ol`, a `table`, a `pre > code`, `del` and disabled checkboxes (FR-021).
  - **Malicious fixtures** (SC-007, FR-025): every T002 fixture renders with no `script`, `iframe`, `object`, `embed`, `img`, `style` or `svg` element, no `on*` attribute, and no `href` outside the allowlist. Raw HTML such as `<script>` appears as visible text.
  - **Source scan**: no file under `frontend/src/components/editor/` contains `dangerouslySetInnerHTML`.
- [X] T038 [P] [US4] Add the Story 4 block to `frontend/tests/Files.editor.test.tsx` (spec Story 4 scenarios 1–5, FR-021, FR-022, `data-model.md` **Preview mode**):
  - A `.md` file shows the *Edit* / *Preview* / *Side by side* toggle, and `.txt` shows none. *Side by side* is hidden when `useIsMobile()` is true.
  - *Preview* renders the current unsaved text.
  - Switching back to *Edit* keeps the textarea's value, `selectionStart` and `selectionEnd`.
  - In `split` mode, typing updates the preview after the debounce.
  - Clicking a preview link does not navigate the page or change the dirty state.
  - The mode is `edit` on every open.

### Implementation for User Story 4

- [X] T039 [P] [US4] Create `frontend/src/components/editor/markdown-safety.ts` until T036 passes (R9, contract §5):
  - the `htmlAsText` remark plugin (mdast `html` → `text` with the same `value`, via `unist-util-visit`, which is a dependency of react-markdown, or a hand-written walk if it is not hoisted);
  - `safeUrlTransform`;
  - the `a`, `img` and `input` component overrides, styled with Tailwind classes that follow the feature 003 tokens.
- [X] T040 [US4] Create `frontend/src/components/editor/MarkdownPreview.tsx`: a default export rendering `<ReactMarkdown>` with the T039 configuration, and typography classes for headings, lists, tables, code, blockquotes and `hr`, until T037 passes.
- [X] T041 [US4] Add the mode toggle to `frontend/src/components/editor/TextEditor.tsx` until T038 passes (`data-model.md` **Preview mode**, R9):
  - a segmented control shown only when `isMarkdown(name)` (**Editable file.markdown**);
  - `MarkdownPreview` loaded with `lazy()` and `Suspense`;
  - the textarea kept mounted and hidden with `hidden` in `preview` mode;
  - in `split` mode, the preview fed from `useDeferredValue` of text read on a debounced `input` (200 ms, plus 100 ms per MB);
  - a switch from `split` to `edit` when the screen becomes narrow.
- [X] T042 [US4] Run `npm test`, `npm run lint` and `npm run build`. Then confirm with the grep in quickstart §2 that the entry chunk `dist/assets/index-*.js` contains no `remark` code and that a separate `MarkdownPreview-*.js` chunk exists.

**Checkpoint**: All four stories work. Validate them with quickstart §6 "Preview" and §7.

---

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose**: Accessibility, documentation, measurements and the full manual validation.

- [X] T043 [P] Extend `frontend/tests/contrast.test.ts` with the editor toolbar text and icons, the "Unsaved changes" status, the message banners and the preview's body, link and code colors in both appearances. They must meet feature 003's ratios (FR-030, SC-009).
- [X] T044 [P] Update `README.md`:
  - add the editor to the feature summary;
  - in *Use it on a phone*, change "Tap a folder to open it, a photo or PDF to view it, and any other file to download it" to also say that `.txt` and `.md` files open in the editor;
  - mention *New text file*.
- [X] T045 Measure and record the numbers under "Measured after implementation" in `specs/006-text-file-editor/plan.md` (quickstart §8):
  - entry chunk size on `main` and on this branch (≤ +5 %);
  - `MarkdownPreview-*.js` chunk size;
  - `nix build .#rustycloud` size before and after;
  - keystroke latency on `j-big.txt` (from T001's `make-large.mjs`) on a laptop and a mid-range phone (< 50 ms, SC-003);
  - open and save times for a 1 MB file (≤ 1 s, SC-002).
- [ ] T046 Run quickstart §3–§7 and §9 in desktop Chrome, Firefox and Safari, iPhone Safari and Android Chrome. This includes the 50 interrupted saves (SC-005), the WebDAV conflict, the session-expiry and different-account flows, the security checks in DevTools, and the keyboard and screen-reader pass. Record the results, any deviations and the SC-008 usability results in `specs/006-text-file-editor/validation.md`.

  *Partly done (2026-12-16): headless Firefox 161 passed 26 of 27 real-browser checks on every run (history, `beforeunload`, saved bytes, Save as copy, the attack fixtures under the production CSP, open and save times); typing latency in a 4.9 MB file (SC-003) is borderline at 48–64 ms, and found and fixed a pre-existing `PromptDialog` selection bug. Still open: Chrome, Safari, iPhone Safari, Android Chrome, keystroke latency on a phone, the screen-reader pass and the SC-008 usability check. See `specs/006-text-file-editor/validation.md`.*
- [X] T047 Run every quality gate in quickstart §2 from the repository root and `frontend/`: `npm run lint`, `npm test`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, `cargo deny check advisories`, `npm audit --omit=dev` and `nix build .#rustycloud`. All must pass before merging.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: no dependencies. T001 and T002 run in parallel.
- **Foundational (Phase 2)**: T003–T006 need T001 for the fixtures. T007–T009 follow their tests. **It blocks all stories.**
- **US1 (Phase 3)**: needs Phase 2. This is the MVP.
- **US2 (Phase 4)**, **US3 (Phase 5)**, **US4 (Phase 6)**: each needs US1's editor shell (`TextEditor.tsx`, `use-text-document.ts`, the Files wiring). They do not need each other.
- **Polish (Phase 7)**: needs all the stories you plan to ship. T045 and T046 need US4 for the preview measurements and checks.

### User Story Dependencies

- **US1 (P1)**: only Foundational.
- **US2 (P2)**: US1. It extends `use-text-document.ts`, `EditorMessage.tsx` and `TextEditor.tsx`.
- **US3 (P2)**: US1. It opens the created file in the US1 editor, and is independent of US2.
- **US4 (P3)**: US1. It adds the preview mode to `TextEditor.tsx`, and is independent of US2 and US3.
- US2, US3 and US4 can proceed in parallel after US1, but they share files. US2 and US4 both edit `TextEditor.tsx`, and US2 and US3 both edit `Files.tsx`. When run in parallel, merge them in priority order (US2 → US3 → US4).

### Within Each User Story

- Tests are written and **seen failing** before the implementation (Principle V).
- Pure library code comes before hooks, hooks before components, and components before page wiring.
- Each story ends with its own test and lint run (T022, T028, T034, T042).

### Parallel Opportunities

- Phase 1: T001 ∥ T002.
- Phase 2: T003 ∥ T004 ∥ T005 ∥ T006, then T007 ∥ T008 ∥ T009.
- US1: tests T011 ∥ T012 ∥ T013, then T014 ∥ T015 ∥ T016 ∥ T018 ∥ T021, then T017 → T019 → T020.
- US2: T023 ∥ T024, then T025 ∥ T026, then T027.
- US3: T029 ∥ T030, then T031 ∥ T032, then T033.
- US4: T035, then T036 ∥ T037 ∥ T038, then T039 → T040 → T041.
- Polish: T043 ∥ T044.

---

## Parallel Example: User Story 1

```bash
# Tests first, together (all different files):
Task: "T011 holdUnauthorized cases in frontend/tests/client.test.ts"
Task: "T012 Story 1 block in frontend/tests/Files.editor.test.tsx"
Task: "T013 base save cases in frontend/tests/TextEditor.save.test.tsx"

# Then the independent pieces:
Task: "T014 holdUnauthorized in frontend/src/api/client.ts"
Task: "T015 use-unsaved-guard in frontend/src/hooks/use-unsaved-guard.ts"
Task: "T016 use-visual-viewport in frontend/src/hooks/use-visual-viewport.ts"
Task: "T018 EditorMessage panels in frontend/src/components/editor/EditorMessage.tsx"
Task: "T021 Open + Download menus in FileList.tsx and FileListNarrow.tsx"
```

## Parallel Example: User Story 4

```bash
# After T035 (dependencies installed):
Task: "T036 exact safety config in frontend/tests/markdown-safety.test.ts"
Task: "T037 rendering + malicious fixtures in frontend/tests/MarkdownPreview.test.tsx"
Task: "T038 Story 4 block in frontend/tests/Files.editor.test.tsx"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1 (fixtures) → Phase 2 (helpers, codec, route, server guarantees).
2. Phase 3 (US1): open, edit, save, unsaved-changes guard.
3. **Stop and validate** with quickstart §3. On its own, this already removes the
   download-edit-upload round trip. Even without US2, a stale save is refused by the server
   (412) and shown as a save error with the text kept, so nothing is silently overwritten.

### Incremental Delivery

1. US1 → MVP.
2. US2 → conflicts get real choices, and session expiry can be recovered from. Strongly
   recommended before anyone uses two devices.
3. US3 → create files from the web UI.
4. US4 → Markdown preview, which brings in the only new dependency.
5. Polish → measurements, README, full device validation, gates.

---

## Notes

- `[P]` tasks touch different files and have no dependency on incomplete tasks.
- Do not add `sessionStorage`/`localStorage` backups of file text, not even as a convenience
  (FR-026, R7).
- Do not route editor requests through `api.*` where a 401 must not redirect (R5, R8).
- If T006 fails, the "no server changes" premise (R1) is wrong. Stop and revisit the plan
  instead of patching around it in the frontend.
- Commit after each task or logical group, using Conventional Commits (`test:`, `feat:`, `docs:`).

# Research: Text and Markdown Editor

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md) | **Date**: 2026-12-16

The spec left no open clarifications. The unknowns were technical: whether the server must
change, how to keep stored bytes intact through a browser text field, how to protect unsaved
text from Back, reload and an expired session, and how to render Markdown safely. Each decision
below names the requirements it serves.

## R1. Does the server need to change? (FR-010, FR-012, FR-015 to FR-019, FR-024)

**Decision**: No server code, API, CSP, database or export changes. The editor uses only
existing endpoints (contract §1). Integration tests are added for the server behavior the
editor relies on.

**Rationale**: Feature 001 already provides everything the editor needs:

- `GET /api/v1/content/{path}` returns the bytes and an `ETag` that identifies the exact
  version loaded (`entry.rs` `etag()`: inode, length and ctime).
- `PUT /api/v1/content/{path}` with `If-Match: "<etag>"` returns 412 `precondition_failed`
  when the stored file has changed since that version (FR-015). It also returns 412 when the
  file is gone, so it never recreates the file (`files.rs` upload: `Etag` with no current file
  → `PreconditionFailed`; FR-017). The precondition is checked again at commit, under the
  user's commit lock (`upload.rs`), so the check cannot race.
- The body goes to `uploads/<uuid>.part` and is committed with one atomic rename. An
  interrupted or refused write leaves the old file untouched and removes the temp file
  (FR-012, SC-005). This is already tested by
  `an_interrupted_upload_leaves_no_file_and_no_temp_file`.
- Replacing a file credits the old size against the quota (`credit = md.len()`), so a save
  near the limit only needs room for the difference. Over the limit it returns 413
  `quota_exceeded`, with usage in the message (spec edge case).
- Replacing through `PUT` overwrites without keeping the old content and without putting it
  in the trash (openapi "Replacing an existing item"). Editor saves therefore don't fill the
  trash, which matches the spec's "no version history" assumption.
- `conflict=fail` with an empty body creates a new file or returns 409 `already_exists`
  (FR-019). `conflict=keep_both` picks the first free `name (n).ext` at commit (Save as
  copy, FR-016). Both cases are already race-tested.
- Paths are confined and canonicalized by `UserPath` (FR-024). Content responses are
  `attachment` + `CSP: sandbox` + `nosniff` (feature 004 R1).

**Alternatives considered**:
- *A dedicated `/text/{path}` endpoint* that decodes and encodes on the server: rejected. It
  duplicates `PUT` and `GET`, and moves the encoding work onto the 1 GB server (Principle
  II). It also adds an endpoint to secure, for no user-visible gain.
- *Server-side "save as copy" with a fixed `(conflict copy)` suffix*: rejected. The spec
  (Assumptions) asks for the same naming as upload's "keep both", which `keep_both` already
  provides.

## R2. Which files are editable, and the size limit (FR-002, FR-003)

**Decision**: A new `frontend/src/lib/editable.ts` with a two-entry extension table (`txt`,
`md`). It uses the same `extension()` rule as `viewable.ts`: the text after the last dot,
lower-cased. A leading-dot-only name such as `.md` is a hidden file and is not editable. The
limit is `MAX_EDITABLE_BYTES = 5_000_000`. This is decimal, because `format.ts` shows sizes in
decimal units, so a file the list shows as "5.0 MB" is at the limit. Files over the limit
download when opened (FR-003). The size is checked from the listing before fetching, and again
on the fetched byte count in case the file grew.

**Rationale**: This mirrors feature 004's `viewable.ts`, whose test patterns can be reused.
The two tables stay separate because their meanings differ (show versus edit) and no
extension is in both.

**Alternatives considered**: Detecting text by sniffing contents (rejected: the spec decides
by name, FR-002). A 5 MiB binary limit (rejected: it would disagree with the size the list
shows).

## R3. Keeping stored bytes intact (FR-003, FR-011, SC-006)

**Decision**: A new `frontend/src/lib/text-codec.ts`.

- **Decode**: fetch the file as an `ArrayBuffer`. If it starts with `EF BB BF`, record
  `bom: true` and strip it. Decode the rest with `new TextDecoder("utf-8", { fatal: true,
  ignoreBOM: true })`. A decode error, or any U+0000 in the text, means the file is
  `not-text`: the editor shows the "cannot be edited here" message with *Download*. A NUL
  byte is valid UTF-8 but marks binary data, which a text field would corrupt.
- **Line endings**: count `\r\n`, lone `\n` and lone `\r`. The most common one is the file's
  style. Ties and files with no line breaks default to `\n`. The text is then normalized to
  `\n` for the text field. Browsers normalize a `<textarea>` value to `\n` in any case, so
  this makes that explicit and testable.
- **Encode on save**: replace `\n` with the recorded style, encode with `TextEncoder`, and
  prepend `EF BB BF` when `bom` was set.
- **Final newline**: nothing is added or removed. The text field keeps a trailing `\n` as
  typed, so the file ends with a newline exactly when the person's text does.
- **Unchanged files are never written**: *Save* and Ctrl/Cmd+S do nothing while the text
  equals the loaded text. Opening and closing a file therefore leaves it byte-for-byte
  identical, including files with mixed line endings (SC-006). A file with mixed endings
  that the person edits is saved in its dominant style, which is an acceptable normalization.

**Alternatives considered**: Decoding with `ignoreBOM: false` (rejected: the BOM would be lost
silently). Guessing legacy encodings such as Windows-1252 (rejected by the spec: only UTF-8 is
edited).

## R4. The editing surface (FR-008, FR-009, SC-003)

**Decision**: A plain, **uncontrolled** `<textarea>`, with `wrap="soft"`, the browser's own
spell check and native undo and redo. React does not own its value. The text is read from the
element when saving or previewing, and from a debounced `input` handler for the dirty flag.
Ctrl+S and Cmd+S call `preventDefault()` and save. No other shortcuts are added. The font is
the app's monospace stack, so Markdown tables and indentation line up.

**Rationale**: A controlled textarea re-renders on every keystroke. With 5 MB of text that
is the main risk to SC-003 (under 50 ms per keystroke). An uncontrolled one costs nothing per
keystroke. The dirty flag is set on the first `input` event. "Equal to loaded" is
re-checked by comparing strings on a debounce of about 300 ms, so undoing back to the original
clears it. Native undo works only because nothing rewrites the value under the browser.

**Alternatives considered**: CodeMirror 6 or Monaco (rejected under Principle I: they add
hundreds of KB to 5 MB, and the spec puts syntax highlighting out of scope). A
`contenteditable` surface (rejected: inconsistent paste, line-ending and undo behavior across
browsers).

## R5. The save request (FR-009, FR-010, FR-014, FR-015)

**Decision**: Saving sends `fetch(PUT contentUrl(path), { body: Uint8Array, headers: {
"If-Match": <ETag from the load or the last save> } })` with no `conflict` query, because
`If-Match` decides. A 200 response's `ETag` and `Entry` become the new baseline, and the Files
page reloads its listing so size and modification time update (FR-010). Responses are mapped
to editor states (data-model.md "Editor state"):

| Response | Editor state |
|---|---|
| 200 | `ready` (clean), with "Saved" announced |
| 412 `precondition_failed` | `conflict` (R6) |
| 413 `quota_exceeded` | `save-error: quota`, with the server's usage text |
| 507 `insufficient_storage` | `save-error: disk` |
| 401 | `save-error: signed-out` (R8) |
| network failure | `save-error: network` |
| other | `save-error: other`, with the server message |

The editor sends these requests with raw `fetch`, not through `api`, so a 401 never triggers
the global sign-in redirect (R8). A fetch does not need upload progress, unlike `putFile`
(XHR), because text files are at most 5 MB.

## R6. Conflicts (FR-015, FR-016, FR-017, SC-004)

**Decision**: On a 412, the editor fetches the parent folder's listing (`GET /tree/{dir}`) to
find out why:

- **The file still exists, so it was changed elsewhere**: the conflict panel offers *Save as
  copy*, *Replace* and *Discard and reload*. *Replace* sends `If-Match` with the ETag from
  that listing, not an unconditional `conflict=replace`. If the file changes yet again
  before the person decides, the conflict panel appears again instead of overwriting a
  version they never saw (SC-004).
- **The file is gone**: the panel offers *Save as copy* and *Copy text*. It never offers
  *Replace*, because that would silently recreate the file (FR-017).
- **The folder is gone** (the listing returns 404): only *Copy text* is offered.

*Save as copy* is `PUT` to the original path with `?conflict=keep_both`. The server picks
`name (n).ext` at commit and returns the final name. That name is announced, and the editor
then switches to the copy: the address becomes `?edit=<new name>` with `replace`, and the
copy's ETag becomes the baseline. The person goes on editing their own text, and the
original stays as the other device left it.

*Copy text* uses `navigator.clipboard.writeText`. Where that is unavailable or refused, it
falls back to selecting all of the text field so the person can copy it by hand.

**Known gap, accepted**: `PUT` creates missing parent folders (for folder uploads). If the
folder is deleted between the listing check and *Save as copy*, the folder is recreated with
only the copy in it. Nothing is lost or overwritten, and the window is one round trip. A
server flag to prevent it was judged not worth the API change.

## R7. Address, history and the unsaved-changes guard (FR-006, FR-007, FR-013)

**Decision**:

- **Address**: `/files/<folder>?edit=<file name>`, built by `editorRoute(dir, name)` in
  `routes.ts`. It is parsed by a generalized `searchParam(search, key)` that `viewParam`
  also uses. As with `?view=`, the name is only looked up in the folder listing, never used
  as a path. Opening from the list pushes one history entry and marks it `editorFromList`.
  Closing then uses `navigate(-1)`, or `replace` to the folder when the editor was reloaded
  or opened from a link (same logic as `closeViewer`).
- **Back and the Back gesture**: the editor uses its own small hook, `use-editor-history.ts`,
  built on the same `rcOverlay` marker as `useBackToClose`. While the editor is open, one
  overlay history entry sits on top. Back pops it: with no unsaved changes the editor closes;
  with unsaved changes it shows the *Discard changes?* dialog. *Keep editing* re-arms the
  guard by pushing the overlay entry again. *Discard* closes. The `?edit=` route stays mounted
  throughout, so the text is never lost by a Back.
- **Why not `useBackToClose` itself** (found during implementation): closing with the
  editor's own button would make two back-navigations in quick succession, one for the
  overlay and one for the `?edit=` entry, which browsers may coalesce. So every way out
  (Close, Esc, Back, switching to a copy) goes through `leave(then)`: it pops the overlay
  first and acts in the `popstate` handler, one history step at a time. The hook also adopts
  an overlay entry left on top by a page reload instead of stacking a second one. Its cleanup
  is deferred so that React StrictMode's double-run effects in development can adopt the
  entry instead of navigating back.
- **Reload, closing the tab, typed address, or a hard redirect**: a `beforeunload` listener
  is active only while there are unsaved changes, so the browser shows its own "Leave
  site?" prompt.
- **Sign out and sidebar navigation**: the editor is a modal dialog (Radix `Dialog`, as in
  the viewer), so the sidebar and its *Sign out* button cannot be reached while it is open.
  The person has to close the editor first, and closing follows the rule above. This covers
  "signing out" in FR-013 without a separate hook.

**Alternatives considered**: Moving the app to a data router (`createBrowserRouter`) to use
`useBlocker` (rejected: it changes `main.tsx` and every route test, while an overlay history entry does the job). Saving a backup copy in `sessionStorage` or
`localStorage` (rejected: FR-026 forbids keeping file text anywhere but storage and the open
page).

## R8. An expired session while editing (FR-014, spec edge case)

**Decision**:

- `client.ts` gains `holdUnauthorized(hold: boolean)`. While the editor has unsaved changes,
  a 401 from any `api` request does not redirect to `/login`. The editor sets the hold
  while dirty and releases it when clean or closed. This covers the Files page's own
  background requests too. As a second line of defense, `beforeunload` (R7) still prompts if
  something navigates away anyway.
- A 401 on save puts the editor into `save-error: signed-out`. The message reads "Your
  session ended. Sign in again in a new tab, then come back and save." *Sign in again* is a
  link to `/login?next=<folder route>` with `target="_blank" rel="noopener"`. The text stays
  in the field.
- When the person chooses *Save* again, the editor first calls `GET /me`. If that is still
  401, the message stays. If it returns a different account id from the one that opened the
  file, the save is refused with "You are signed in as a different account. Sign in as
  <username> to save." That stops the text from landing in another person's storage at the
  same path. Otherwise the normal save runs with the original `If-Match`.

**Alternatives considered**: An inline sign-in dialog inside the editor (rejected under
Principle I: a second sign-in form to keep in sync with rate limiting, error messages and
setup state, while the new-tab sign-in uses the existing page unchanged). The existing
redirect with `?next=` (rejected: it discards the unsaved text).

## R9. Markdown preview (FR-021 to FR-023, FR-025, SC-007)

**Decision**: **react-markdown 10.1.0** with **remark-gfm 4.0.1** (both MIT), in a lazily
loaded `MarkdownPreview` chunk that is fetched only when *Preview* is first chosen. It is
configured in `markdown-safety.ts` and pinned by a configuration test (contract §5):

- **Raw HTML is shown as text**: an in-house remark plugin of a few lines turns every mdast
  `html` node into a `text` node holding the same source. No `rehype-raw` is used. Output
  is built as React elements, so nothing uses `dangerouslySetInnerHTML` (FR-025).
- **Links**: a `urlTransform` keeps only absolute `http:`, `https:` and `mailto:` URLs.
  Anything else (`javascript:`, `data:`, `vbscript:`, relative paths, fragments) is
  rendered as plain text, not as a link. The `a` component sets `target="_blank"` and
  `rel="noopener noreferrer"` (FR-023). Relative links are dropped because inside the
  single-page app they would open a nonsense rustycloud route.
- **Images**: the `img` component renders the alt text in a muted span (for example
  "[image: holiday photo]") and never an `<img>` element, so the preview never fetches
  anything (FR-023). The app CSP (`img-src 'self' data: blob:`) already blocks
  third-party images as a second line of defense.
- **GFM**: tables, task lists (shown as read-only, disabled checkboxes), strikethrough and
  autolinks (FR-021). Footnotes are rendered as remark-gfm produces them.
- **Live update**: in side-by-side mode the preview re-renders from a
  `useDeferredValue` of the text, read on a debounced `input` event of about 200 ms, scaled
  up for long texts. Typing therefore never waits for parsing (SC-003). The text field stays
  mounted but hidden while the preview alone is shown, so the cursor and selection survive
  switching modes (FR-022).
- **Styling**: typography is done with Tailwind utility classes on the component
  overrides. No `@tailwindcss/typography` plugin is added. It follows light and dark
  appearance through the existing CSS variables (FR-030).

**Alternatives considered**:
- *marked + DOMPurify*: two dependencies, and the output goes through `innerHTML`, so safety
  rests on the sanitizer's configuration. Rejected.
- *markdown-it* (`html: false`): needs a separate task-list plugin and also produces an HTML
  string for `innerHTML`. Rejected.
- *micromark + micromark-extension-gfm*: the smallest of the options, but it also produces an
  HTML string. React elements remove the `innerHTML` sink entirely, which is easier to argue
  for under Principle IV. Rejected.
- *An in-house Markdown parser*: CommonMark plus GFM tables is far beyond "a few lines".
  Rejected.
- *No preview*: the spec's Story 4 (P3) asks for one. This is the smaller option recorded in
  Complexity Tracking.

## R10. Phones and the on-screen keyboard (FR-029)

**Decision**: A small `use-visual-viewport.ts` hook sizes the editor dialog to
`window.visualViewport.height`, updated on its `resize` event. The toolbar with *Save* stays
at the top, and the text field takes the remaining height. On both iOS Safari and Android
Chrome, the visual viewport shrinks when the keyboard opens, so the caret line and *Save*
stay visible. Toolbar controls are at least 44×44 px on narrow screens (`size-11`, as in
feature 002). Side-by-side preview is offered only when `useIsMobile()` is false.

**Alternatives considered**: `interactive-widget=resizes-content` in the viewport meta
(rejected: Chromium only, and it would change the layout of every page from feature 002).
`100dvh` (rejected: it does not account for the keyboard on iOS).

## R11. Creating a file (FR-018 to FR-020)

**Decision**: A *New text file* button next to *New folder*, with a `FilePlus` icon. On
narrow screens it is an icon button of `size-11`, like *New folder*. It opens the existing
`PromptDialog`, pre-filled with `Untitled.txt`, or `Untitled (n).txt` with the first `n` free
in the current listing, which matches the server's keep-both naming. With the name part
pre-selected, typing replaces only the name. The client checks, in `editable.ts`
`newTextFileName()`:

- no `/` (because `PUT` would create folders);
- no extension → append `.txt`;
- an extension other than `.txt` or `.md` → "Text files must end in .txt or .md."

The request is `PUT ?conflict=fail` with an empty body. 409 `already_exists` → "An item with
this name already exists." 400 `invalid_name` → the server's rule message (existing
`invalid_names_are_rejected_with_the_rule`). 201 → reload the listing and navigate to
`editorRoute(dir, entry.name)` with `editorFromList`.

## R12. Test strategy (Principle V)

Tests derived from each story's acceptance scenarios are written first and seen failing:

- **Unit**: `editable.test.ts` covers the table, case, hidden files, limit edge and new-name
  rules. `text-codec.test.ts` covers BOM, CRLF/LF/CR, mixed, no newline, empty, invalid
  UTF-8, NUL, round-trip identity over a fixture set (SC-006) and 5 MB timing.
  `editor-route.test.ts` covers `editorRoute`, `searchParam`, and `?edit=` that is not a
  path.
- **Component** (Vitest + Testing Library + jsdom, `fetch` mocked):
  - `Files.editor.test.tsx` (Story 1 flows, menus, focus return, history, unsaved prompt on
    Close, Escape and Back, *New text file*)
  - `TextEditor.save.test.tsx` (If-Match, every response mapping in R5, signed-out flow and
    account check)
  - `TextEditor.conflict.test.tsx` (the three 412 cases in R6 and the re-conflict on
    *Replace*)
  - `MarkdownPreview.test.tsx` (formatting, links, images and the malicious fixtures
    SC-007)
  - `markdown-safety.test.ts` (exact configuration, contract §5)
  - `client.test.ts` (`holdUnauthorized`)
- **Server integration** (`crates/rustycloud/tests/api_files.rs`, contract §1): a stale
  `If-Match` PUT on a deleted file returns 412 and creates nothing. A same-size,
  same-second rewrite still changes the ETag. `keep_both` from a stale editor returns the
  `(1)` name and leaves the original intact. A replace near the quota limit succeeds when
  only the difference fits.
- **Manual / real device** ([quickstart.md](./quickstart.md)): phone keyboard, Back gesture,
  `beforeunload`, WebDAV conflict, interrupted saves (SC-005), timings (SC-002, SC-003),
  keyboard-only and contrast (SC-009), and the five-person usability check (SC-008).

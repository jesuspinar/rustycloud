# Quickstart & Validation: Text and Markdown Editor

How to run the web UI, and the checks that prove each user story and success criterion. Where
to find the rest:

- the UI, address and security contract: [contracts/editor.md](./contracts/editor.md)
- state and transitions: [data-model.md](./data-model.md)
- design choices: [research.md](./research.md)

## 0. Prerequisites

- Everything from the [MVP quickstart §0–1](../001-personal-cloud-mvp/quickstart.md): `nix develop`,
  a built frontend and a running server with an account (`alice` below).
- A second account `bob`, for the account check in §5.
- Desktop Chrome, Firefox and Safari. One real iPhone (current iOS Safari) and one real Android
  phone (current Chrome), as in the [feature 002 quickstart §0](../002-mobile-screen-support/quickstart.md).
- A WebDAV client or `curl` with an app password for `alice` (feature 001 Story 2).
- A test folder `Editor/` uploaded to `alice`'s files. The encoding fixtures are in
  `frontend/tests/fixtures/editor-text/`:

| File | Purpose |
|---|---|
| `a-notes.txt` (LF, final newline) | Story 1 |
| `b-readme.md` (headings, list, link, code block, table, task list) | Stories 1 and 4 |
| `c-windows.txt` (CRLF) | line endings kept (FR-011) |
| `d-bom.md` (UTF-8 BOM, CRLF) | BOM kept (FR-011) |
| `e-no-final-newline.txt` | no newline added (FR-011) |
| `f-mixed-endings.txt` | byte-identical when unchanged (SC-006) |
| `g-empty.txt` (0 bytes) | empty file edge case |
| `h-latin1.txt` (Windows-1252 bytes) | `not-text` (FR-003) |
| `i-binary.txt` (a PNG renamed) | `not-text` (FR-003) |
| `j-big.txt` (4.9 MB), `k-too-big.txt` (5.1 MB) | limit (FR-003, SC-003) |
| `l-one-line.txt` (a single 100 000-character line) | long line edge case |
| `M-UPPER.TXT`, `n-Readme.Md` | case-insensitive (FR-002) |
| `o-data.csv`, `p-README` (no extension), `q-notes.markdown` | not editable |

- The malicious fixtures from `frontend/tests/fixtures/editor-malicious/` uploaded to a folder
  `Evil/` (§7).

## 1. Run

```bash
nix develop
(cd frontend && npm ci && npm run build)
cargo run -- serve
```

Validate against the **built and embedded** UI, not only `npm run dev`. The CSP only applies
to the embedded build.

## 2. Quality gates (must all pass, Constitution Principle V)

```bash
(cd frontend && npm run lint && npm test)
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
cargo deny check advisories
(cd frontend && npm audit --omit=dev)   # react-markdown and remark-gfm are the only new runtime packages
nix build .#rustycloud                  # npmDepsHash updated
```

Check that the preview is code-split. The entry chunk must not contain the Markdown parser:

```bash
grep -l "remark" frontend/dist/assets/index-*.js && echo "FAIL: parser in entry chunk" || echo ok
ls -la frontend/dist/assets/ | grep -i -E "MarkdownPreview|TextEditor"
```

## 3. Story 1: open and edit (P1)

1. In `Editor/`, open `a-notes.txt` by clicking, by pressing Enter, by tapping on a phone, and
   from its menu's *Open*. → The editor shows the full text with the name visible. The caret
   is in the text field, and nothing is downloaded (no download bar, nothing new in the
   downloads folder).
2. Add a line and press Ctrl+S (⌘S on a Mac). → "Saved" is shown and announced, the editor
   stays open, and the browser's "Save page" dialog does not appear. Close the editor. → The
   list shows the new size and modification time, and focus is on `a-notes.txt`.
3. Download `a-notes.txt` from the list. → Its contents are exactly the edited text.
4. Open it again, type, then press Esc. → "Discard unsaved changes?" appears. *Keep editing*
   returns with the text intact. Repeat with the browser's Back button and with the Back
   gesture on both phones. → The same prompt appears, and the text is kept.
5. Type again and reload the page. → The browser's "Leave site?" prompt appears. Cancel it,
   and the text is still there.
6. With no changes, reload. → The same file reopens in the editor. Paste the address into a
   new tab. → The same file opens.
7. Open `o-data.csv` and `p-README`. → They download, as today. Open `k-too-big.txt`. → It
   downloads, and its menu offers only *Download*.
8. Open `h-latin1.txt` and `i-binary.txt`. → "This file can't be edited here…" appears with
   *Download*, and no garbled text is shown.
9. Open `M-UPPER.TXT` and `n-Readme.Md`. → Both open in the editor.
10. Open `c-windows.txt`, `d-bom.md` and `e-no-final-newline.txt`, edit one character, save,
    and download. Compare with `xxd`. → CRLF, the BOM and the missing final newline are all
    kept.
11. On both phones, open `a-notes.txt`, tap at the end, and type. → The caret line and *Save*
    stay visible above the keyboard, and all controls are at least 44 px.
12. Switch to dark appearance. → The editor follows it.

**SC-006**: run `text-codec.test.ts` (round-trip over all of `editor-text/`). Then, in the UI,
open and close each fixture without typing, and compare the ETags before and after:

```bash
curl -s -u alice:$APP_PASSWORD -X PROPFIND -H "Depth: 1" http://localhost:8080/dav/Editor/ | grep -o '<d:getetag>[^<]*'
```

The ETags must be identical before and after.

## 4. Story 2: never lose someone else's changes (P2)

1. Open `b-readme.md` in tab A. In tab B, open it, add "B", and save. In tab A, add "A" and
   save. → The `conflict: changed` panel appears, and the file still contains B's version.
2. Choose *Save as copy*. → "Saved as b-readme (1).md" is announced. The editor now shows
   the copy, and the original still has B's text.
3. Repeat the conflict, then choose *Replace*. → The file has A's text. Repeat, and before
   choosing *Replace*, change the file again via WebDAV. → *Replace* leads to the conflict
   panel again, not to an overwrite.
4. Repeat, then choose *Discard and reload*. → The editor shows the newer text with no
   unsaved changes.
5. Open a file in the editor, delete it from another tab, edit, and save. →
   `conflict: deleted` appears with *Save as copy* and *Copy text*. Confirm that the
   original was not recreated.
6. Same, but delete the whole folder. → Only *Copy text* is offered. Use it, and paste
   elsewhere: the text is complete.
7. Conflict through WebDAV: `curl -u alice:$APP_PASSWORD -T other.txt
   http://localhost:8080/dav/Editor/a-notes.txt` while the editor has `a-notes.txt` open,
   then save in the editor. → Conflict panel.

**SC-004** (100 conflicting saves): `TextEditor.conflict.test.tsx` runs 100 generated
conflict sequences against a mocked server. The existing
`concurrent_uploads_with_the_same_if_match_cannot_both_land` test covers the server side.
Manually, run steps 1–4 ten times each across the three browsers, and record that no version
was lost.

## 5. Saving under failure (FR-012, FR-014, SC-005)

1. **Network loss**: open `a-notes.txt`, edit it, turn off the network (DevTools "Offline"),
   and save. → "The connection was lost…" appears, and the text and unsaved state are kept.
   Go back online and save. → "Saved".
2. **Interrupted save, SC-005**: with DevTools throttling at "Slow 3G", edit `j-big.txt`,
   save, and stop the server (`Ctrl+C`) mid-transfer. Repeat 50 times, varying the moment.
   After each run, restart and download `j-big.txt`: it is always the complete old version
   or the complete new one, never partial or empty. Also check that
   `data/users/<id>/uploads/` holds no leftover `.part` files after the startup cleanup.
3. **Storage limit**: as admin, set `alice`'s limit just above her usage. Paste 1 MB into a
   file and save. → The quota message appears, and the text is kept. Remove the extra text
   and save. → It saves, thanks to the size credit.
4. **Session expiry**: edit a file. In another tab, sign out (or delete the session cookie).
   Save in the first tab. → `save-error: signed-out` appears, with no redirect and the text
   kept. Click *Sign in again* (new tab), sign in as `alice`, return to the first tab, and
   save. → "Saved", with no retyping.
5. **Different account**: repeat step 4, but sign in as `bob` in the new tab. → Saving is
   refused with "You are signed in as a different account…". Nothing is written to `bob`'s
   storage.
6. **Background 401 while dirty**: edit a file, expire the session, and trigger a listing
   reload (for example finish an upload in another tab). → No redirect to `/login` happens
   while the editor has unsaved changes.

## 6. Story 3 (create) and Story 4 (preview)

**Create**:

1. In an empty folder, choose *New text file*. → The prompt is pre-filled with `Untitled.txt`,
   with "Untitled" selected. Enter `ideas.md`. → An empty `ideas.md` appears in the list and
   opens in the editor.
2. Type, save, and close. → The file has the text.
3. Choose *New text file* again and enter `ideas.md`. → "An item with this name already
   exists." Enter `ideas` → `ideas.txt` is created. Enter `notes.doc` → refused. Enter `a/b.txt`
   → refused, and no folder `a` is created.
4. Create a second file without changing the default. → `Untitled (1).txt`.

**Preview**:

1. Open `b-readme.md` and choose *Preview*. → Headings, the list, the link, the code block,
   the table, the task list (disabled checkboxes) and strikethrough are all formatted.
2. Edit the text without saving, then preview again. → The preview shows the unsaved text.
   Switch back to *Edit*. → The caret and selection are where they were.
3. On a wide screen, choose *Side by side* and type. → The preview follows within about
   0.2 s, and typing stays smooth. On a phone, *Side by side* is not offered.
4. Click the link in the preview. → It opens in a new tab, and the editor and its unsaved text
   are unchanged.
5. Open `a-notes.txt`. → No preview control.

## 7. Security (FR-024 to FR-027, SC-007)

1. Open each file in `Evil/` and choose *Preview*. In DevTools, check:
   - the Console shows no script ran and no CSP violation from our code;
   - the Network panel shows no request to any other host and no image request;
   - the Elements panel shows raw HTML as visible text, and no `<script>`, `<iframe>`,
     `<img>` or `on*` attribute in the preview;
   - `javascript:` and `data:` links are plain text.
2. Signed out, open `/files/Editor?edit=a-notes.txt`. → The sign-in page appears, and after
   signing in, the editor.
3. As `bob`, open `alice`'s editor address. → The same "not found" response as any other
   inaccessible file.
4. Path traversal: enter `../x.txt` and `..%2Fx.txt` as a new file name. → Refused, and
   nothing is created outside the folder (also covered by `invalid_names_are_rejected_with_the_rule`).
5. Server logs at `debug` during all of the above: no file contents appear.
6. After editing on a phone and a desktop: nothing new in the downloads folder, and
   `localStorage` and `sessionStorage` hold no file text (DevTools → Application) (FR-026).

## 8. Performance and budget (SC-002, SC-003, Principle II)

| Check | Target | How |
|---|---|---|
| Open a 1 MB file | ready to edit ≤ 1 s, local network | DevTools Performance, from click to textarea filled |
| Save a 1 MB file | ≤ 1 s | From click to "Saved" |
| Typing in `j-big.txt` (4.9 MB) | < 50 ms per keystroke, mid-range phone and laptop | DevTools Performance: "Event: keypress/input" durations over 30 keystrokes; also *Side by side* on the laptop |
| Entry chunk | ≤ +5 % over `main` | Compare `dist/assets/index-*.js` sizes |
| Preview chunk | Loaded only on first *Preview* | Network panel |
| Server memory | Unchanged versus `main` with 5 users editing | `ps -o rss` on a 1 GB device, as in feature 004 SC-007 |

Record the measured numbers in `plan.md` under "Measured after implementation".

## 9. Accessibility and usability (SC-008, SC-009)

- With the keyboard only: open a file from the list, edit it, save (Ctrl+S and the button),
  preview, resolve a conflict, and close, with focus back on the row. A screen reader
  (VoiceOver or NVDA) announces the file name, "Unsaved changes", "Saved", and the conflict
  message.
- Contrast: `contrast.test.ts` is extended with the editor's toolbar, status and preview
  colors in both appearances.
- Usability: 5 people who have not seen the editor, each on a laptop and a phone, create a
  `.md` file, write a few lines, preview it, save it, and close the editor without help.
  Record the results here.

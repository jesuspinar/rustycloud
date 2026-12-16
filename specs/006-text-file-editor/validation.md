# Validation: Text and Markdown Editor

**Feature**: [spec.md](./spec.md) | **Guide**: [quickstart.md](./quickstart.md) | **Date**: 2026-12-16

## Automated gates (T047): done

| Gate | Result |
|---|---|
| `npm run lint` (ESLint + `tsc -b`) | PASS |
| `npm test` | PASS: 41 files, 553 tests (`main`: 32 files, 360 tests). Of the 193 new tests, 187 are in the 9 new test files and 6 in `contrast.test.ts`; one test in `FileListNarrow.test.tsx` was updated (a `.txt` file now opens) |
| `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` | PASS |
| `cargo test` | PASS, including the 4 new relied-on cases in `api_files.rs` (contract §1) |
| `cargo deny check advisories` | PASS |
| `npm audit --omit=dev` | PASS: 0 vulnerabilities |
| `nix build .#rustycloud` | PASS, with the new `npmDepsHash` |

## Real browser: headless Firefox 161 (part of T046)

A Node script drove **headless Firefox 161** over WebDriver BiDi against a debug server with a
throwaway data directory (`target/editor-check/`, git-ignored). The window was 1280 × 860.
Clicks and keys were real input events (`input.performActions`). The production CSP was
active, and a preload script recorded every `securitypolicyviolation` and every slow event
(Event Timing API, ≥ 16 ms). Files were checked through the API afterwards.

**Result: 26 checks pass on every run. The keystroke-latency check (SC-003) is borderline: it passes on some runs and fails on others (below).**

| Check | Result | Measured |
|---|---|---|
| Opening `a-notes.txt` from the list (double-click) shows the editor, not a download | PASS | `?edit=a-notes.txt` |
| Opening adds the editor entry plus one Back guard entry | PASS | `history.length` 3 → 5 |
| After Close, one Back leaves the folder: no stray history entries | PASS | |
| Real keys + Ctrl+S save exactly the text | PASS | stored `"Milk\nEggs\nBread\nTea"` |
| A CRLF file keeps CRLF after editing (FR-011) | PASS | stored `"line one\r\n…\r\n\r\nfour"` |
| Back with unsaved changes asks first, on the `?edit=` address | PASS | |
| *Keep editing* keeps the text; a second Back asks again | PASS | |
| *Discard* closes to the folder; the file is unchanged | PASS | |
| After Back + Discard, history is clean | PASS | |
| Reload with unsaved changes shows the browser's Leave prompt (FR-013) | PASS | prompt type `beforeunload` |
| Staying keeps the text | PASS | |
| A stale save is refused; the other device's text is kept (FR-015) | PASS | |
| *Save as copy* switches the address to the copy (FR-016) | PASS | `?edit=todo%20(1).md` |
| The copy has the editor's text; the original is untouched | PASS | |
| After *Save as copy* and Close, history is clean | PASS | |
| The preview code is not downloaded before Preview is chosen | PASS | |
| Preview downloads its code on first use | PASS | `MarkdownPreview-*.js` |
| All 11 attack fixtures previewed: no request to any other site (FR-023, SC-007) | PASS | |
| No active elements, event handlers or unsafe links in the preview (FR-025) | PASS | 0 / 0 / 0 |
| Raw HTML shown as text | PASS | |
| No CSP violations | PASS | |
| Nothing ran (`document.title` unchanged, though a fixture tries to set it) | PASS | |
| *New text file* pre-fills `Untitled.txt` with "Untitled" selected | PASS, after a fix (below) | selection 0–8 |
| Creates the empty file and opens it (FR-019, FR-020) | PASS | 0 bytes |
| A 1 MB file opens ready to edit in ≤ 1 s (SC-002) | PASS | 475 ms |
| A 1 MB file saves in ≤ 1 s (SC-002) | PASS | 58 ms |
| Typing in a 4.9 MB file: every keystroke under 50 ms (SC-003, laptop) | **BORDERLINE** | slowest event 48–64 ms over 7 runs (3 of 7 under 50 ms) |

### Found and fixed during this run

- **The prompt's name pre-selection did not work in Firefox.** `PromptDialog` selected the
  name part in its `onFocus` handler, but React's `autoFocus` focused the input before the
  portal's event listeners were attached, so the handler never ran and the caret sat at the
  end. This already affected *Rename* in Firefox before this feature. Fixed by focusing and
  selecting in Radix's `onOpenAutoFocus` (`frontend/src/components/PromptDialog.tsx`). The
  jsdom tests had passed both before and after the fix, which is why only the real browser
  caught it.
- **SC-003 is borderline and not met reliably.** Over 7 runs, the slowest key event while
  typing at the end of a 4.9 MB file took 48–64 ms against a 50 ms budget. A wasteful
  re-render per keystroke was found and removed: `onInput` now changes no state after the
  first key, because each re-render made React read the whole text back from the DOM. That
  did not change the range. The editor does almost no other work per keystroke (an
  uncontrolled text field; the dirty flag is rechecked on a 300 ms debounce), so the
  remaining time is most likely Firefox handling a ~5 MB `<textarea>` itself. A comparison
  with a bare `<textarea>` on an empty page was attempted but the measurement script hung, so
  this is not proven. A mid-range phone will likely be slower. Options, if the budget must
  hold at 5 MB: lower the size limit (for example to 1 MB, where typing is not a concern),
  or relax SC-003 for files near the limit. Both are spec decisions for the owner.

## Sizes (T045)

| What | `main` | This feature | Change |
|---|---|---|---|
| Entry chunk `dist/assets/index-*.js` | 553,768 B | 557,480 B | +0.67 % (budget 5 %) |
| `nix build .#rustycloud` (x86_64, glibc) | 16,673,232 B | 16,869,840 B | +0.19 MB |

Loaded only when needed:
- `TextEditor-*.js` (19 KB), when a text file is first opened;
- `MarkdownPreview-*.js` (166 KB, 49 KB gzipped), when Preview is first chosen.

## Not yet done: manual checks on other browsers and real devices (T046)

These need hardware and people that this run did not have. They are listed here so that T046
can be closed once they are done.

| Check | Quickstart | Why it still matters |
|---|---|---|
| Desktop Chrome and Safari: §3–§7 | §3–§7 | History and `beforeunload` differ between engines |
| iPhone Safari and Android Chrome: keyboard never covers the caret line or *Save* (FR-029) | §3 step 11 | Uses `visualViewport`, which only real devices exercise |
| Back gesture on both phones, with and without unsaved changes | §3 step 4 | |
| Keystroke latency in `j-big.txt` on a mid-range phone (SC-003) | §8 | Borderline on a laptop already (48–64 ms) |
| 50 interrupted saves (SC-005) | §5 step 2 | Covered at the server by `an_interrupted_upload_leaves_no_file_and_no_temp_file` |
| WebDAV conflict while the editor is open | §4 step 7 | Covered by the server tests and the fake-server conflict tests |
| Session expiry and different account, in a real browser | §5 steps 4–6 | Covered by component tests with a mocked server |
| Screen reader (VoiceOver or NVDA) announcements (SC-009) | §9 | |
| Usability with 5 people on a laptop and a phone (SC-008) | §9 | |

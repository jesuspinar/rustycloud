# Implementation Plan: Text and Markdown Editor

**Branch**: `006-text-file-editor` | **Date**: 2026-12-16 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/006-text-file-editor/spec.md`

## Summary

Opening a `.txt` or `.md` file of up to 5 MB in the web interface now shows it in a
full-screen editor instead of downloading it. All other files keep their current behavior.
The editor is part of the Files page, addressed as `/files/<folder>?edit=<name>`, like the
viewer from feature 004.

**Editing and saving.** Text is edited in a plain, uncontrolled `<textarea>` and saved only on
*Save* or Ctrl/Cmd+S. Saving uses the existing `PUT /content` with `If-Match` set to the
loaded ETag, so a stale save gets 412 instead of overwriting. The editor then offers *Save as
copy*, *Replace* and *Discard and reload*. *Save as copy* uses `conflict=keep_both`.
*Replace* re-checks with the newest ETag, so it never overwrites a version the person never
saw.

**Keeping bytes intact.** A small in-house codec keeps the BOM, the dominant line-ending style
and the final newline. It refuses non-UTF-8 and binary files, and the editor never writes a
file the person did not change.

**Protecting unsaved text.** The guard uses three mechanisms:
- an overlay history entry (the `rcOverlay` marker of `useBackToClose`, in the editor's own
  `use-editor-history.ts`), for Back;
- `beforeunload`, for reload and leaving the page;
- a hold on the global 401 redirect while there are unsaved changes.

When the session expires, the person signs in again in a new tab and saves without retyping.
The editor checks that the same account is still signed in before saving.

**Creating files.** *New text file* creates an empty file with `PUT ?conflict=fail` and opens
it in the editor.

**Markdown preview.** `.md` files get a lazily loaded preview built from **react-markdown
10.1.0 + remark-gfm 4.0.1**. It renders React elements only: raw HTML is shown as text, only
`http`/`https`/`mailto` links are kept (opening in a new tab), and images are never loaded.

**No server code, API, CSP, database or export changes.** Server integration tests are added
for the existing behavior the editor relies on. The cost is one new runtime dependency pair,
code-split out of the entry chunk and recorded in Complexity Tracking.

## Technical Context

**Language/Version**: TypeScript ~6.0 (React 19) for the web UI. Rust stable is unchanged
(tests only).

**Primary Dependencies**:
- Existing: React, react-router 8, shadcn/ui on `radix-ui` (`Dialog`, `AlertDialog`,
  `Button`, `DropdownMenu`), Tailwind CSS 4, lucide-react.
- **New**: `react-markdown` 10.1.0 and `remark-gfm` 4.0.1 (MIT, lazy-loaded with the
  preview). No editor component library (research R4).

**Storage**: None. No server-side, `localStorage`, `sessionStorage` or account data is added
([data-model.md](./data-model.md)). Files are saved through the existing content endpoint.

**Testing**:
- Vitest + Testing Library + jsdom (`frontend/tests`), with `fetch` mocked for save and
  conflict flows.
- `cargo test` integration tests in `crates/rustycloud/tests/api_files.rs` for the
  relied-on `PUT`/`If-Match`/`keep_both`/quota behavior.
- Manual real-browser and real-device checks in [quickstart.md](./quickstart.md).

**Target Platform**: Current desktop Chrome, Firefox and Safari; iOS Safari; Android Chrome.
Server unchanged (Linux x86_64/aarch64).

**Project Type**: Web application (Rust server with an embedded React frontend). This feature
changes the frontend and adds server tests only.

**Performance Goals**:
- Opening a 1 MB file and saving it each take ≤ 1 s on a local network (SC-002).
- Keystrokes take < 50 ms in a 5 MB file (SC-003, via an uncontrolled textarea and a deferred
  preview).
- A loading indicator appears within 0.5 s.

**Constraints**:
- CSP unchanged (`script-src 'self'`, `img-src 'self' data: blob:`).
- File text never runs as code (FR-025). There is no `innerHTML` in the editor.
- File text is never stored outside storage and the page (FR-026).
- The server does no new work beyond the existing download and upload paths (Principle II).
- The entry chunk grows ≤ 5 %, because the preview is code-split.

**Scale/Scope**: About 14 new or changed frontend source files, 8 new test files plus 2
fixture folders, and 1 extended Rust test file. Files up to 5 MB, one open at a time.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | Notes |
|-----------|--------|-------|
| I. Simplicity Over Features | ✅ Pass (with one justified dependency) | Traces to spec FR-001–FR-030. One new runtime dependency pair (`react-markdown` + `remark-gfm`) for Story 4, the P3 preview. A smaller option (no preview, or a hand-written parser) exists, so it is justified in Complexity Tracking. CodeMirror/Monaco, DOMPurify, a data router, an inline sign-in form and a server text endpoint were all rejected for being heavier (research R1, R4, R7, R8, R9). No plugin system. The editor reuses the viewer's dialog pattern, `useBackToClose`, `PromptDialog` and the existing content endpoint. |
| II. Effortless Self-Hosting | ✅ Pass | No configuration, no external service, no CDN. The preview chunk is embedded with the rest of the frontend. Server memory and CPU per edit equal one download plus one upload of ≤ 5 MB. Encoding and Markdown parsing run in the browser. |
| III. Data Ownership & Open Standards | ✅ Pass | Files stay ordinary files, replaced atomically in place. The BOM, line endings and final newline are kept, and unchanged files are never written (research R3, contract §6). No new metadata, so the export is unchanged. WebDAV saves and editor saves are protected against each other through the same ETag mechanism (feature 001 FR-012). |
| IV. Secure by Default | ✅ Pass | No new endpoints. Every request is authenticated and path-confined, and `?edit=` is matched against the listing, never used as a path (FR-024). The preview has no `innerHTML`, raw HTML becomes text, links are allowlisted to `http`/`https`/`mailto` with `noopener noreferrer`, and images are never loaded. The configuration is pinned by a test, and malicious fixtures are run (contract §5, SC-007). A retried save checks the account (research R8). No file text in logs or browser storage. `forbid(unsafe_code)` is unaffected. |
| V. Test-First Quality Gates | ✅ Pass | For each story, tests derived from its acceptance scenarios are written first (research R12). Unit tests cover the codec, editable rules and route. Component tests cover open/save/close/history, every save response, the three conflict cases, create, and the preview with malicious fixtures. Server integration tests cover the four relied-on `PUT` behaviors not yet tested (contract §1). Gates: `fmt`, `clippy`, `cargo test`, `npm run lint`, `npm test`, `cargo deny`, `npm audit`. |

**Technology constraints**:
- ✅ React + TypeScript + shadcn/ui (the editor is built on shadcn `Dialog` and `AlertDialog`).
- ✅ The frontend stays embedded in the single executable.
- ✅ Linux x86_64/aarch64 unaffected.
- ✅ No telemetry or third-party requests: preview images are not loaded, and links open only
  on click, with no referrer.

**Post-design re-check (after Phase 1)**: ✅ Still passing. The design keeps the server
untouched. It was confirmed against the current code:
- `files.rs` `upload` returns 412 for `If-Match` on a missing file, so FR-017 holds;
- `upload.rs` re-checks at commit under the lock;
- replace credits the old size against the quota and does not use the trash;
- `keep_both` picks the name at commit.

The only Complexity Tracking entry is the Markdown dependency. One accepted gap is recorded
in research R6: *Save as copy* can recreate a folder deleted in the same instant, with no
data lost.

## Project Structure

### Documentation (this feature)

```text
specs/006-text-file-editor/
├── plan.md              # This file
├── research.md          # Phase 0: decisions R1–R12
├── data-model.md        # Phase 1: editable file, route, loaded document, editor state, preview mode, new name
├── quickstart.md        # Phase 1: run, gates, per-story checks, failure cases, security, budget
├── contracts/
│   └── editor.md        # Phase 1: endpoint reliance, address, controls, messages, preview security config, bytes on disk
├── checklists/
│   └── requirements.md  # Spec quality checklist
└── tasks.md             # Phase 2 output (/speckit-tasks, not created by /speckit-plan)
```

### Source Code (repository root)

```text
frontend/
├── package.json                        # + react-markdown 10.1.0, remark-gfm 4.0.1
├── src/
│   ├── api/
│   │   └── client.ts                   # + holdUnauthorized(): no /login redirect while text is unsaved (R8)
│   ├── lib/
│   │   ├── editable.ts                 # NEW: txt/md table, MAX_EDITABLE_BYTES, isEditable, newTextFileName, defaultNewName (R2, R11)
│   │   ├── text-codec.ts               # NEW: decode (BOM, UTF-8 fatal, NUL, line-ending detection) / encode (R3)
│   │   └── routes.ts                   # + editorRoute(dir, name), searchParam(); viewParam uses it (R7)
│   ├── hooks/
│   │   ├── use-text-document.ts        # NEW: load → save → conflict/save-error state machine (data-model "Editor state", R5, R6)
│   │   ├── use-unsaved-guard.ts        # NEW: beforeunload + holdUnauthorized while dirty (R7, R8)
│   │   ├── use-editor-history.ts       # NEW: Back guard entry; every exit pops it first (R7)
│   │   └── use-visual-viewport.ts      # NEW: dialog height follows the on-screen keyboard (R10)
│   ├── components/
│   │   ├── FileList.tsx                # menus: Open + Download for editable files within the limit
│   │   ├── FileListNarrow.tsx          # same
│   │   └── editor/
│   │       ├── TextEditor.tsx          # NEW: Dialog shell, toolbar, status, textarea, Ctrl/Cmd+S, live region, mode toggle (contract §3)
│   │       ├── EditorMessage.tsx       # NEW: unavailable / conflict / save-error / confirm-discard panels (contract §4)
│   │       ├── MarkdownPreview.tsx     # NEW, lazy: react-markdown with the safety config (contract §5)
│   │       └── markdown-safety.ts      # NEW: htmlAsText plugin, urlTransform allowlist, a/img/input components
│   └── pages/
│       └── Files.tsx                   # open(): folder → editable → viewable → download; renders TextEditor from ?edit=; New text file prompt
├── tests/
│   ├── editable.test.ts                # NEW
│   ├── text-codec.test.ts              # NEW: round-trip over fixtures (SC-006), 5 MB timing
│   ├── editor-route.test.ts            # NEW
│   ├── client.test.ts                  # NEW: holdUnauthorized
│   ├── Files.editor.test.tsx           # NEW: Story 1 and 3 flows, menus, history, focus, unsaved prompt
│   ├── TextEditor.save.test.tsx        # NEW: If-Match, response mapping, signed-out + account check
│   ├── TextEditor.conflict.test.tsx    # NEW: changed / deleted / folder-gone, re-conflict on Replace, 100-run SC-004
│   ├── MarkdownPreview.test.tsx        # NEW: formatting, links, images, malicious fixtures (SC-007), no innerHTML in source
│   ├── markdown-safety.test.ts         # NEW: exact configuration (contract §5)
│   ├── contrast.test.ts                # + editor toolbar, status and preview colors
│   ├── fixtures/editor-text/           # NEW: encoding and line-ending fixtures (quickstart §0)
│   └── fixtures/editor-malicious/      # NEW: Markdown attack fixtures (contract §5)

crates/rustycloud/tests/
└── api_files.rs                        # + stale If-Match on deleted file → 412, nothing created;
                                        #   keep_both after a stale write; replace fits via size credit;
                                        #   same-length rewrite changes the ETag

flake.nix                               # npmDepsHash for the new lockfile
```

**Structure Decision**: The existing web-application layout from feature 001 (Cargo workspace
+ `frontend/`). All runtime changes are in `frontend/`. The editor lives in
`frontend/src/components/editor/`, next to `viewer/`, and is rendered by the Files page,
because it depends on the page's listing, its reload and focus handling (research R7). On the
server side, only tests are added to `crates/rustycloud/tests/api_files.rs`.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| New runtime dependencies `react-markdown` 10.1.0 + `remark-gfm` 4.0.1 (MIT), with their `unified`/`mdast`/`hast` packages. Lazy-loaded, only when *Preview* is first chosen | Spec Story 4 / FR-021: a formatted preview of CommonMark with tables, task lists and strikethrough, which must never run file content as code (FR-025) | *No preview*: drops a specified story. *A hand-written parser*: CommonMark + GFM tables is large and error-prone. *marked*, *markdown-it* or *micromark*: smaller, but they emit HTML strings that need `innerHTML` (plus DOMPurify for marked), which puts FR-025 at the mercy of a sanitizer configuration. React elements remove that sink (research R9). |

**Measured after implementation (T045, 2026-12-16)**:

| What | `main` | This feature | Change |
|---|---|---|---|
| Entry chunk `dist/assets/index-*.js` | 553,768 B | 557,480 B | +0.67 % (budget 5 %) |
| `nix build .#rustycloud` (x86_64, glibc) | 16,673,232 B | 16,869,840 B | +0.19 MB |
| Open a 1 MB file, ready to edit (headless Firefox, localhost) | – | 475 ms | SC-002: ≤ 1 s |
| Save a 1 MB file | – | 58 ms | SC-002: ≤ 1 s |
| Slowest key event while typing in a 4.9 MB file (laptop) | – | 48–64 ms over 7 runs | SC-003 (< 50 ms): borderline, not met reliably; see validation.md |

Loaded only when needed:
- `TextEditor-*.js` (19 KB), when a text file is first opened;
- `MarkdownPreview-*.js` (166 KB, 49 KB gzipped), when Preview is first chosen.

Details are in [validation.md](./validation.md).

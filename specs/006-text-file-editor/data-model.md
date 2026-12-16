# Data Model: Text and Markdown Editor

**Feature**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

Nothing is added to the server, the database, `localStorage` or the account export. Every
entity below lives in the open page only. Files stay ordinary files on disk (Principle III).

## Editable file

A listing `Entry` (feature 001) with `kind: "file"` whose name passes `isEditable`.

| Field | Source | Rule |
|---|---|---|
| `name` | listing | Extension (text after the last dot, lower-cased, not a leading dot only) is `txt` or `md` (FR-002) |
| `size` | listing, then fetched byte count | ≤ `MAX_EDITABLE_BYTES` = 5 000 000. Over the limit, opening downloads the file (FR-003) |
| `markdown` | derived | `true` for `md`, which enables Preview (FR-021) |

`isEditable(entry)` and `isViewable(entry)` (feature 004) never both hold for the same entry.
`open(entry)` checks them in that order: folder → editable → viewable → download.

## Editor route

| Field | Where | Meaning |
|---|---|---|
| `folder` | path `/files/<folder>` | The folder, as today |
| `edit` | query `?edit=<file name>` | The open file's name, percent-encoded. It is only matched against the folder listing (`entries.find(e => e.name === edit && isEditable(e))`) and never used as a path |
| `editorFromList` | history state | `true` when opened from the list, so Close goes back. Otherwise Close replaces the entry with the folder |
| `rcOverlay` | history state | The Back-interception entry from `use-editor-history.ts` (research R7) |

`?view=` and `?edit=` are mutually exclusive. If both are present, `?edit=` wins and `?view=`
is ignored.

## Loaded document

Created from one `GET /content/{path}` response (research R3).

| Field | Type | Meaning |
|---|---|---|
| `path` | string | Full path of the file in the person's storage |
| `ownerId` | number | `me.id` when the file was opened, checked before a retried save (research R8) |
| `etag` | string | The `ETag` of the version the text is based on. Replaced after each successful save |
| `bom` | boolean | The file started with `EF BB BF` |
| `lineEnding` | `"\n"` \| `"\r\n"` \| `"\r"` | The dominant style, used when encoding a save |
| `baseline` | string | The text as loaded or last saved, normalized to `\n`. `dirty` means the text differs from it |

**Validation on load**:
- More than 5 000 000 bytes → `too-large` (download instead).
- A UTF-8 decode error or a U+0000 character → `not-text`.

## Editor state

```text
             open
              │
              ▼
          loading ──────────────► unavailable(too-large | not-text | gone | failed)
              │ 200 + valid text
              ▼
     ┌──── ready ◄───────────────────────────────┐
     │   (dirty = text ≠ baseline)                │
     │        │ Save / Ctrl+S, only when dirty    │
     │        ▼                                    │
     │     saving ── 200 ─────────────────────────┤  baseline, etag ← response
     │        │                                    │
     │        ├── 412 ──► checking ──► conflict(changed | deleted | folder-gone)
     │        │                          │ Save as copy → saving-copy → ready (on the copy)
     │        │                          │ Replace (If-Match: latest) → saving
     │        │                          │ Discard and reload → loading
     │        │                          │ Copy text → stays in conflict
     │        └── 401/413/507/network/other ──► save-error(reason) ── Save again ──► saving
     │                                                     (signed-out: GET /me first)
     └── Close / Esc / Back
            ├── not dirty → closed
            └── dirty → confirm-discard ── Keep editing → ready
                                         └─ Discard → closed
```

The text field is read-only while `saving`, `saving-copy` or `checking` is in flight (well
under a second for 5 MB on a local network), so a save never races edits made during it. In
`conflict` and `save-error` the text stays editable, and anything typed there is included
in the next save attempt.

**Side effects**:

| While | Effect |
|---|---|
| `dirty` | `beforeunload` listener on; `holdUnauthorized(true)` (research R7, R8) |
| open | Overlay history entry (`use-editor-history.ts`); focus trapped in the dialog |
| after a successful save, Save as copy, or creating a file | The Files page reloads its listing (FR-010) |
| closed | Focus returns to the file's row, or to the copy's row after Save as copy |

## Preview mode (`.md` only)

| Value | Shown | Offered when |
|---|---|---|
| `edit` | Text field | Always (default) |
| `preview` | Rendered Markdown. The text field stays mounted but hidden, so selection is kept | `.md` |
| `split` | Text field and rendered Markdown side by side | `.md` and not `useIsMobile()` |

The mode lives in component state only. It resets to `edit` on each open, and to `preview`
→ `edit` when the screen becomes narrow while in `split`.

## New file name

Rules applied by `newTextFileName(input, existingNames)` before the request (research R11):

| Input | Result |
|---|---|
| empty or whitespace only | Error "Enter a name." |
| contains `/` | Error "Names cannot contain “/”." |
| no extension (`notes`) | `notes.txt` |
| `.txt` or `.md`, any case | Unchanged |
| other extension (`notes.doc`) | Error "Text files must end in .txt or .md." |
| already in `existingNames` | Error "An item with this name already exists." The server's 409 is the final word |

The default is `Untitled.txt`, then `Untitled (1).txt`, `Untitled (2).txt`, and so on: the
first one not in the listing.

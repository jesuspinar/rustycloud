# Contract: Text and Markdown Editor (web UI)

**Feature**: 006-text-file-editor | **Spec**: [../spec.md](../spec.md) |
**Data model**: [../data-model.md](../data-model.md) | **Research**: [../research.md](../research.md)

There is no new or changed HTTP API. The editor uses the existing endpoints of the
[MVP OpenAPI](../../001-personal-cloud-mvp/contracts/openapi.yaml). This document fixes the
user-visible and security-relevant behavior that tests are written against.

## 1. Server interface used (unchanged, now relied on)

All requests are under `/api/v1` and authenticated by the session cookie.

| Request | Expected response | Relied on for |
|---|---|---|
| `GET /content/{path}` | `200`, full bytes, `ETag: "<tag>"`, headers as in feature 004 §1 | Loading (FR-001, research R3) |
| `PUT /content/{path}` + `If-Match: "<tag>"`, tag current | `200`, `Entry` JSON, new `ETag`. Stored bytes = body exactly | Save (FR-010) |
| same, file changed since `<tag>` | `412 precondition_failed`. Stored file unchanged | Conflict (FR-015) |
| same, file deleted or moved | `412 precondition_failed`. **No file is created** | FR-017 |
| same, the account would exceed its limit after crediting the old size | `413 quota_exceeded`, message with usage. Stored file unchanged | Save error |
| same, body interrupted | Stored file unchanged, no temp file left | FR-012, SC-005 |
| `PUT /content/{path}?conflict=keep_both`, name taken | `201`, `Entry.name` = first free `name (n).ext` | *Save as copy* (FR-016) |
| `PUT /content/{path}?conflict=fail`, empty body, name free | `201`, empty file | *New text file* (FR-018) |
| same, name taken | `409 already_exists`, nothing overwritten | FR-019 |
| same, invalid name | `400 invalid_name` with the rule | FR-019 |
| `GET /tree/{dir}` | `200` listing (with each entry's `etag`), or `404` if the folder is gone | Conflict cause (research R6) |
| `GET /me` | `200` with `id`, or `401` | Account check before a retried save (research R8) |
| any of the above for another user's path, or path traversal | `404`/`400`, no content | FR-024 |

`crates/rustycloud/tests/api_files.rs` gains tests for the rows that are not yet covered
there: the stale `If-Match` on a deleted file, `keep_both` after a stale write, a replace
that fits only thanks to the size credit, and a same-length rewrite changing the ETag.

The app's CSP (`SPA_CSP`) is **unchanged**. The preview never loads images (§5), and
`img-src` already excludes other sites.

## 2. Address

```text
/files/<percent-encoded folder path>?edit=<encodeURIComponent(file name)>
```

- Opening from the list pushes one history entry. While the editor is open, one overlay
  entry sits above it, so Back is handled by the unsaved-changes rule (§4).
- Reloading, or pasting the address into another tab of the same signed-in browser, reopens
  the same file (FR-007). When there are unsaved changes, reloading first shows the
  browser's "Leave site?" prompt. Signed-out visitors go to `/login` and return to the full
  address.
- `edit` is matched only against editable files in the current folder listing. A name not
  found there shows "This file is no longer available." with *Close*.
- If both `view` and `edit` are present, `edit` wins.

## 3. Controls and input

| Control | Where | Behavior |
|---|---|---|
| File name | toolbar | Always visible. Truncated in the middle on narrow screens, with the full name in `title`. |
| Save status | toolbar, next to the name | "Unsaved changes" (dot plus text) / "Saving…" / "Saved" (fades after 3 s) / nothing |
| *Save* | toolbar | Primary button. Disabled when not dirty or while saving. |
| *Edit* / *Preview* / *Side by side* | toolbar, `.md` only | Segmented toggle. *Side by side* is hidden on narrow screens. |
| *Download* | toolbar (an icon button with an accessible name on narrow screens, as in the viewer) | Same as the list's *Download*: the **stored** file, without unsaved changes. |
| *Close* | toolbar | Follows §4. |
| Text field | below the toolbar, fills the rest | Plain `<textarea>`, soft wrap, monospace, browser spell check. `aria-label` = file name. Read-only while saving. |
| *New text file* | Files page toolbar, next to *New folder* | Opens the name prompt (data-model.md "New file name"). |

| Input | Effect |
|---|---|
| `Ctrl`+`S` / `⌘`+`S` | Save (the browser's "Save page" is suppressed). Does nothing when not dirty. |
| `Esc` | Close (§4). Inside an open confirm dialog, `Esc` means *Keep editing*. |
| Browser Back / Back gesture | Close (§4). |
| All other keys | Normal text editing, including native undo and redo. |

The list's file menus (`FileList`, `FileListNarrow`) show **Open** and **Download** for
editable files within the limit. Larger `.txt`/`.md` files show **Download** only.

Accessibility: a modal dialog (`role="dialog"`, `aria-modal`, labelled by the file name) traps
focus. Focus starts in the text field with the caret at the start. On close, it goes to the
file's row, or to the copy's row after *Save as copy*. An `aria-live="polite"` region
announces "Saved", "Saved as <name>", conflicts and errors. The unsaved state is exposed in
the dialog's description. Controls are at least 44×44 px on narrow screens and use the
light/dark tokens of feature 003.

## 4. States and messages

| State / reason | Message (exact wording may be polished, not the meaning) | Actions |
|---|---|---|
| `loading` | Spinner within 0.5 s | – |
| `unavailable: too-large` | Not shown: the file downloads instead (FR-003) | – |
| `unavailable: not-text` | "This file can't be edited here. It isn't plain UTF-8 text." | *Download*, *Close* |
| `unavailable: gone` | "This file is no longer available." | *Close* |
| `unavailable: failed` | "The file couldn't be loaded." + reason | *Try again*, *Close* |
| `confirm-discard` | "Discard unsaved changes to <name>?" | *Keep editing* (default focus), *Discard* |
| `conflict: changed` | "<name> was changed somewhere else after you opened it. Your text has not been saved." | *Save as copy*, *Replace*, *Discard and reload* |
| `conflict: deleted` | "<name> was deleted or moved somewhere else. Your text has not been saved." | *Save as copy*, *Copy text* |
| `conflict: folder-gone` | "The folder this file was in no longer exists. Your text has not been saved." | *Copy text* |
| `save-error: quota` | Server message + " Free some space or empty the trash, then save again." | *Save* |
| `save-error: disk` | "The server is out of disk space. Ask the administrator to free some space." | *Save* |
| `save-error: network` | "The connection was lost. Your text is still here. Try saving again." | *Save* |
| `save-error: signed-out` | "Your session ended. Sign in again in a new tab, then come back and save." | *Sign in again* (new tab), *Save* |
| `save-error: other-account` | "You are signed in as a different account. Sign in as <username> to save." | *Sign in again*, *Save* |
| `new-file` errors | See data-model.md "New file name". Plus the server's `invalid_name` rule | – |

In every `conflict` and `save-error` state, the text and its dirty state are preserved, the
text field stays editable, and *Close* still follows the unsaved-changes rule.

## 5. Markdown preview security configuration

`markdown-safety.ts` exports the configuration below. `markdown-safety.test.ts` asserts it
exactly, so a later change cannot loosen it unnoticed.

| Setting | Value | Requirement |
|---|---|---|
| Parser | `react-markdown` 10.1.0 + `remark-gfm` 4.0.1 | FR-021 |
| `remarkPlugins` | `[remarkGfm, htmlAsText]` (in-house: mdast `html` → `text`) | FR-025 |
| `rehypePlugins` | `[]`. In particular no `rehype-raw` | FR-025 |
| Rendering | React elements only. No `dangerouslySetInnerHTML` anywhere in `components/editor/` (checked by a source-scan test) | FR-025 |
| `urlTransform` | Keeps a URL only if it parses as absolute with protocol `http:`, `https:` or `mailto:`. Otherwise the link is rendered as its text | FR-023, FR-025 |
| `components.a` | `<a href target="_blank" rel="noopener noreferrer">` | FR-023 |
| `components.img` | `<span class="text-muted-foreground">[image: {alt or "no description"}]</span>`. Never `<img>` | FR-023 |
| `components.input` (task lists) | `disabled`, read-only | – |

Malicious fixtures in `frontend/tests/fixtures/editor-malicious/` (SC-007) are each rendered
in `MarkdownPreview.test.tsx`, which asserts that no `script`, `iframe`, `object`, `embed`,
`img`, `style`, `on*` attribute or non-allowlisted `href` appears in the output:

- `script-tag.md`
- `img-onerror.md`
- `javascript-link.md`
- `data-link.md`
- `svg-inline.md`
- `iframe.md`
- `external-image.md`
- `reference-link-js.md`
- `autolink-js.md`
- `html-comment-tricks.md`
- `nested-html-in-table.md`

## 6. Bytes on disk

For any stored editable file `F`:

| Operation | Stored result |
|---|---|
| Open, then close without typing | `F` unchanged: same bytes, modification time and ETag (no request is made) |
| Open, edit, save | `[BOM if F had one] + text with "\n" replaced by F's dominant line ending`, UTF-8 |
| Create a new file | Empty (0 bytes), no BOM. Saved later with `\n` line endings |
| *Save as copy* | Same encoding rules as save, in the new file. `F` unchanged |

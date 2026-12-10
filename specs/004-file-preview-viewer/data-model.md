# Data Model: Image and PDF Viewer

**Feature**: 004-file-preview-viewer | **Date**: 2026-12-10 | **Spec**: [spec.md](./spec.md)

This feature adds **no persisted data**: no database tables, no server state, no new account
data, no `localStorage` keys and no changes to the export format (Principle III unchanged).
Everything below is client-side state in the Files page. It lives only in the open page and
its URL.

## Viewable kind

Derived from a file name. It is never stored.

| Field | Type | Rule |
|---|---|---|
| `kind` | `"image" \| "pdf" \| null` | From the lower-cased text after the last `.` in the name, via the allowlist in [research.md R2](./research.md#r2-which-files-are-viewable-and-with-what-content-type-fr-002). `null` for folders, names without an extension, names starting with `.` that have no other dot, and every extension not in the table. |
| `mime` | string | Only for images: the fixed MIME type from the table, used as the `Blob` type. |

## Viewer route

The address of an open viewer: `/files/<folder>?view=<name>`.

| Field | Source | Rules |
|---|---|---|
| `dir` | Path after `/files/` (existing `useCurrentFolder`) | Unchanged from feature 001. |
| `view` | `view` query parameter, decoded | A single file name, **not** a path. It is matched exactly against `listing.entries[].name`. Anything that does not match a file entry in the current listing (including `..`, names with `/`, folders) is "not available". It is never sent to the server as-is. |
| `fromList` | `location.state.viewerFromList` | `true` when the viewer was opened from this page's list, so *Close* can go back one entry. Absent after a reload or for a pasted link. |

Transitions (all through react-router `navigate`):

| Event | Navigation | History effect |
|---|---|---|
| Open a viewable file | push `?view=name`, `state.viewerFromList = true` | +1 entry |
| Next / previous | replace `?view=other`, keep state | none |
| Close, `fromList` | `navigate(-1)` | −1 entry |
| Close, not `fromList` | replace with `folderRoute(dir)` | none |
| Browser Back | (browser) | the `?view` entry is popped and the viewer closes |
| Navigate to another folder while open | not possible: the viewer is modal | – |

## Folder sequence

```text
sequence = sort(listing.entries, sort).filter(e => e.kind === "file" && viewableKind(e.name))
```

- The same `compare()` and `SortState` as the visible list (`frontend/src/lib/file-sort.ts`),
  so stepping order always equals list order (FR-016).
- `index` is the position of `view` in `sequence`. The position text is `${index + 1} of
  ${sequence.length}` (FR-017).
- Previous is available when `index > 0`, next when `index < length − 1`. There is no wrap.
- The sequence is recomputed whenever the listing reloads (uploads, renames). If the current
  name disappears, the viewer shows "no longer available" and next/previous still use the
  new sequence (spec edge case).
- After a reload, `SortState` is the default (name ascending), as everywhere in the Files page
  (feature 002 data model: sort is page state, not stored).

## Viewer load state

One state machine per shown file. Stepping to another file discards the previous machine and
aborts its requests.

```text
              ┌───────────── size > 25,000,000 and kind = image ─────────────┐
  (open) ─────┤                                                              ▼
              │                                                      confirm-large
              │                                        View anyway │         │ Download → download, stay
              ▼                                                    ▼
           loading ◄──────────────────────────────────────────────────
              │  progress (bytes received / size) for images; first page for PDFs
              ├── needs password (PDF) ──► password ──submit──► loading
              │                              ▲  └── incorrect ──┘ (message: "Incorrect password")
              ├── decoded / first page drawn ──► shown
              └── failure ──► error(reason)
```

| State | Shows | Exits |
|---|---|---|
| `confirm-large` | Name, size (`formatBytes`), *View anyway*, *Download* | *View anyway* → `loading` |
| `loading` | Spinner within 0.5 s (FR-022); a progress bar for images when the size is known | `shown`, `password`, `error` |
| `password` | Password field, *Open*, *Download*; "Incorrect password" after a failed try | submit → `loading` |
| `shown` | Image or PDF pages, zoom controls, page indicator (PDF) | stepping, closing |
| `error(reason)` | Plain-language message + *Download* (if the file still exists) | stepping, closing |

`reason` values and their messages are listed in [contracts/viewer.md §4](./contracts/viewer.md).
The password is kept only in this machine's memory and is dropped when it ends (FR-015).

## Image view state

| Field | Type | Rules |
|---|---|---|
| `natural` | `{ w, h }` | From the decoded image. |
| `fit` | number | `min(1, stageW / w, stageH / h)`. Recomputed on resize. |
| `scale` | number | `fit ≤ scale ≤ 4` (FR-019). Starts at `fit`, and returns to `fit` on *Fit*, on double-tap from zoomed, and on step (FR-021). |
| `pan` | `{ x, y }` | Clamped so the image cannot leave the stage. `{0, 0}` whenever `scale = fit`. |
| `zoomed` | boolean | `scale > fit`. While `true`, one-finger drags pan; while `false`, they swipe. |

## PDF view state

| Field | Type | Rules |
|---|---|---|
| `pageCount` | number | From the loaded document. |
| `page` | number | `1 ≤ page ≤ pageCount`. Follows scrolling (`pagechanging`) and is set by the page-number input. |
| `scale` | `"page-width"` or a number | Default `"page-width"` (FR-011). Numeric zoom is clamped to 0.5–4.0 (FR-020). Reset on step (FR-021). |

## Image cache

| Field | Rule |
|---|---|
| Entries | At most 3 `{ path, etag/size, blobUrl }`: current, next and previous. |
| Fill | The current image on demand. Neighbours ≤ 25 MB after the current one is shown. |
| Evict | Anything not in {current, next, previous}, and all entries when the viewer closes: `URL.revokeObjectURL`. |
| SVG | Revoked as soon as the `<img>` has loaded and is never kept for prefetch, so its URL is never reachable (research R3). |

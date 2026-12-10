# Contract: Image and PDF Viewer (web UI)

**Feature**: 004-file-preview-viewer | **Spec**: [../spec.md](../spec.md) |
**Data model**: [../data-model.md](../data-model.md)

There is no new or changed HTTP API. The viewer is a consumer of the existing
`GET /api/content/{path}` ([MVP OpenAPI](../../001-personal-cloud-mvp/contracts/openapi.yaml)).
This document fixes the user-visible and security-relevant behavior that tests are written
against.

## 1. Server interface used (unchanged, now relied on)

| Request | Expected response | Relied on for |
|---|---|---|
| `GET /api/content/{path}` (session cookie) | `200`, full bytes, `Content-Type: application/octet-stream`, `Content-Disposition: attachment; …`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`, `Accept-Ranges: bytes`, `Content-Length`, `ETag` | Images (blob), PDF size probe, *Download* |
| same + `Range: bytes=a-b` | `206`, exactly bytes a..b, `Content-Range: bytes a-b/len` | PDF first page before full download (FR-013) |
| not signed in / other user's path | `401` / `404` with no content | FR-024 |

These headers MUST NOT change for any file name, including `.svg` and `.pdf`. A regression
test in `crates/rustycloud/tests/api_files.rs` enforces this.

The app's CSP (`SPA_CSP`) is **unchanged**. The viewer needs only `img-src blob:` (present) and
same-origin scripts and workers (`default-src 'self'`).

## 2. Address

```text
/files/<percent-encoded folder path>?view=<encodeURIComponent(file name)>
```

- Opening pushes one history entry. Stepping replaces it. Back closes the viewer
  ([data-model.md "Viewer route"](../data-model.md#viewer-route)).
- Reloading, or pasting the address into another tab of the same signed-in browser, reopens
  the same file (FR-006). Signed-out visitors go to `/login` and return to the full address,
  query string included.
- `view` is matched only against names in the current folder listing.

## 3. Controls and input

| Control | Where | Behavior |
|---|---|---|
| File name | toolbar | Always visible. Truncated in the middle on narrow screens, with the full name in `title`. |
| Position "N of M" | toolbar | Only when M > 1. |
| *Previous* / *Next* | screen edges (wide), bottom bar (narrow) | Hidden when M = 1. Disabled at the ends. No wrap. |
| *Zoom out* / *Zoom in* / *Fit* | toolbar | Images: fit…4× actual size. PDFs: 50 %…400 % plus *Fit width*. The zoom level is shown as a percentage. |
| Page "3 / 20" + input | toolbar (PDF only) | Typing a number and pressing Enter jumps to that page. Out-of-range values are clamped. |
| *Download* | toolbar | Same as the list's *Download* (`attachment`, original name). |
| *Close* | toolbar | Closes; see §2. |

| Input | Effect |
|---|---|
| `Esc` | Close |
| `←` / `→` | Previous / next (ignored while a text field has focus) |
| `+` or `=` / `-` / `0` | Zoom in / out / fit |
| `Ctrl`/`⌘` + wheel, trackpad pinch | Zoom around the pointer |
| Double-click / double-tap (image) | Toggle fit ↔ actual size (2× fit if the image is smaller than the screen) |
| Two-finger pinch (touch) | Zoom around the midpoint |
| One-finger drag, zoomed in | Pan |
| One-finger horizontal swipe ≥ 50 px, not zoomed | Previous / next |
| Browser Back / Back gesture | Close |

Accessibility: a modal dialog (`role="dialog"`, `aria-modal`, labelled by the file name) traps
focus. On close, focus goes to the last viewed file's row. An `aria-live="polite"` region
announces the file name, the position and PDF page changes. All controls are buttons with
accessible names, at least 44×44 px on narrow screens. They follow the light/dark tokens of
feature 003. The image backdrop is neutral with a checkerboard pattern in both appearances.

The list's file menus (`FileList`, `FileListNarrow`) show **Open** and **Download** for
viewable files, and **Download** only for other files.

## 4. States and messages

| State / reason | Message (exact wording may be polished, not the meaning) | Actions |
|---|---|---|
| `confirm-large` | "This image is 148 MB. Viewing it uses a lot of data and memory." | *View anyway*, *Download* |
| `loading` | spinner (≤ 0.5 s), plus a progress bar for images | – |
| `password` | "This PDF is protected. Enter its password." / "Incorrect password. Try again." | *Open*, *Download* |
| `error: decode` | "This file can't be displayed. It may be damaged or not really a JPEG image." | *Download* |
| `error: unsupported` | "This browser can't display AVIF images." | *Download* |
| `error: gone` | "This file is no longer available." | *Close* |
| `error: network` | "The file couldn't be loaded. Check your connection." | *Try again*, *Download* |

A session that has expired follows the app-wide rule: the person is sent to sign in and comes
back to the same address.

## 5. Security configuration (MUST, tested in `pdf-engine.test.ts` and `ImageView.test.tsx`)

Images:
- The blob type comes only from the extension table (research R2). The response's own type is
  ignored. Nothing ever creates a `text/html`, `application/xhtml+xml`, `text/xml` or script
  blob.
- Images are shown only as `<img>` elements: never `<object>`, `<embed>`, `<iframe>`, CSS
  `background`, `innerHTML` or a top-level navigation.
- SVG blob URLs are revoked as soon as the image loads. Every blob URL is revoked on eviction
  and on close.

PDF.js (`getDocument` and the viewer layer):

| Option | Value | Why |
|---|---|---|
| `useWasm` | `false` | No `'wasm-unsafe-eval'` needed; CSP unchanged |
| `enableXfa` | `false` | No XFA form rendering |
| `annotationMode` | `AnnotationMode.ENABLE` (not `ENABLE_FORMS`) | No interactive forms |
| scripting manager | none attached | PDF JavaScript never runs |
| `externalLinkTarget` | `LinkTarget.BLANK` | Links never replace the app (FR-026) |
| `externalLinkRel` | `"noopener noreferrer nofollow"` | The destination gets no handle on the app |
| `disableStream`, `disableAutoFetch` | `true`, `true` | Ranges only; the first page before the full file (FR-013) |
| `rangeChunkSize` | `262144` | Fewer round trips on slow links |
| `cMapUrl`, `standardFontDataUrl`, `iccUrl`, `wasmUrl` | `/assets/pdfjs-<version>/{cmaps,standard_fonts,iccs,wasm}/` | Same-origin, embedded (research R5) |
| `workerSrc` | the Vite-emitted `/assets/pdf.worker.min-<hash>.mjs` | Same-origin worker |

The PDF password is held only in the viewer's state for one load. It is never logged, stored
or sent to the server (FR-015, FR-028).

## 6. Embedded static files

| Path | Source | Caching |
|---|---|---|
| `/assets/<chunk>-<hash>.js` (viewer, PDF.js library, viewer layer, CSS) | Vite build, loaded on demand | immutable |
| `/assets/pdf.worker.min-<hash>.mjs` | `pdfjs-dist/build/pdf.worker.min.mjs?url` | immutable |
| `/assets/pdfjs-<version>/cmaps/*.bcmap` | copied by `frontend/scripts/copy-pdfjs-assets.mjs` | immutable (versioned path) |
| `/assets/pdfjs-<version>/standard_fonts/*` | same | immutable |
| `/assets/pdfjs-<version>/iccs/*` | same | immutable |
| `/assets/pdfjs-<version>/wasm/{openjpeg,jbig2}_nowasm_fallback.js` | same | immutable |

No `.wasm` files and no PDF.js `web/viewer.html` are shipped.

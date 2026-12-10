# Research: Image and PDF Viewer

**Feature**: 004-file-preview-viewer | **Date**: 2026-12-10 | **Spec**: [spec.md](./spec.md)

The stack is fixed by the constitution and features 001–003. The Technical Context had two
real unknowns: how to show PDFs on every device (decided in Clarifications: a built-in reader)
and whether the server must change. The questions below are the design choices the spec's
requirements force. Facts about the existing code were checked in the repository on this date.

## R1. Does the server need to change?

**Decision**: No server code changes. The viewer reads files through the existing
`GET /api/content/{path}` endpoint (`crates/rustycloud/src/http/api/files.rs`, `download`) and
never navigates the page to it.

**Rationale**: The endpoint already provides everything needed:
- Authentication and per-user path confinement (`require_auth`, `url_path`), so FR-024 is met
  by construction.
- Single byte ranges (`parse_range`, `206 Partial Content`, `Accept-Ranges: bytes`,
  `Content-Length`), which the PDF reader uses to show the first page before the whole file
  arrives (FR-013, R4).
- Hardened response headers: `Content-Type: application/octet-stream`,
  `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff` and
  `Content-Security-Policy: sandbox` (`middleware::content_headers`). If a viewed file's URL is
  ever opened directly, it still downloads and never renders as a page on our origin.
- The app's CSP (`SPA_CSP`: `default-src 'self'; img-src 'self' data: blob:; …`) already allows
  `blob:` images and a same-origin worker, which is all the viewer needs (R3, R5).

The viewer fetches bytes with `fetch()` and decides how to display them itself. The browser
never interprets a server response as an image or document of its own accord.

**Alternatives considered**:
- *An "inline" mode on the content endpoint (`Content-Disposition: inline` plus a real image
  or PDF content type)*: simpler `<img src>` tags, but a URL that renders `.svg` or `.pdf` on our
  origin when opened directly in a tab. An SVG opened that way runs its scripts unless the
  sandbox CSP is kept perfectly in sync. It widens the attack surface for no user-visible gain.
  Rejected under Principle IV.
- *A separate "preview" endpoint with server-side resizing*: needs image decoding on the server.
  This is ruled out by the spec (no server-made previews) and Principles I and II.

## R2. Which files are viewable, and with what content type (FR-002)

**Decision**: A single allowlist in `frontend/src/lib/viewable.ts` maps lower-cased extensions
to a kind and a fixed MIME type:

| Extensions | Kind | Blob type |
|---|---|---|
| `jpg`, `jpeg`, `jpe`, `jfif` | image | `image/jpeg` |
| `png` | image | `image/png` |
| `gif` | image | `image/gif` |
| `webp` | image | `image/webp` |
| `avif` | image | `image/avif` |
| `bmp` | image | `image/bmp` |
| `svg` | image | `image/svg+xml` |
| `pdf` | pdf | (read by the PDF reader, R4) |

Everything else, including `heic`/`heif`/`tif`/`tiff` and names without an extension, is not
viewable (spec Clarifications, Q1).

**Rationale**: The type the browser sees always comes from this table, never from the file's
contents or the server. A file crafted to look like something else (for example HTML named
`x.png`) is handed to the image decoder as `image/png`. It fails to decode and shows the
"cannot be displayed" message (FR-023, FR-025). No code path can ever produce a `text/html`
or script blob.

**Alternatives considered**: *Sniffing magic bytes before deciding*: an extra request per file
and more code. The decoder already rejects mismatched contents. Rejected (Principle I).

## R3. How images are loaded and shown (FR-007 to FR-010a, FR-025, FR-027)

**Decision**: `fetch(contentUrl(path))` → read the body as a stream (for a progress
indicator) → `new Blob([bytes], { type })` with the type from R2 → `URL.createObjectURL` →
`<img src="blob:…" decoding="async">`. Specifics:
- **Large files (FR-010a)**: when the listing's `size` is over 25,000,000 bytes (decimal MB,
  matching `formatBytes` and the rest of the UI), no request is made until the person chooses
  *View anyway*.
- **SVG**: shown only through `<img>`. In an image context, browsers never run SVG scripts and
  never load external resources. The blob URL is also revoked as soon as the image has loaded,
  so "Open image in new tab" cannot open the SVG as a document. As defence in depth, a blob
  document inherits the creating page's CSP (`script-src` via `default-src 'self'`), which
  blocks inline script even if the URL were reached.
- **Orientation (FR-008)**: browsers apply EXIF orientation to `<img>` by default (CSS
  `image-orientation: from-image` is the initial value in all supported browsers). No code is
  needed, but a test fixture checks it (quickstart).
- **Colors (FR-009)**: the image area uses a fixed neutral backdrop with a checkerboard
  pattern behind the image in both appearances, so transparent areas stay visible. No filters
  are applied to the image.
- **Animation (FR-010)**: `<img>` plays animated GIF and WebP natively.
- **Small images (FR-007)**: the fitted scale is `min(1, availableWidth / w,
  availableHeight / h)`, so images are never enlarged by default.
- **Prefetch (SC-003)**: after the current image is shown, the next and previous viewable
  images of 25 MB or less are fetched into the same small cache (at most 3 blobs kept; others
  are revoked). PDFs are never prefetched.
- **Cancellation**: stepping away aborts the in-flight fetch (`AbortController`).
- **No downloads (FR-027)**: nothing is saved to disk; blobs live in memory and are revoked
  when the viewer closes.

**Rationale**: Every byte goes through our own code path with a fixed type. Progress and abort
come for free, and no server change is needed (R1). Image size in memory is bounded by the
25 MB prompt and the 3-blob cache.

**Alternatives considered**:
- *`<img src="/api/content/…">` directly*: the response is `application/octet-stream` with
  `nosniff`, so SVG would not render and other formats depend on per-browser sniffing rules.
  There is also no progress indicator. Rejected.
- *Drawing SVG to a canvas*: hides the blob URL entirely, but needs re-rasterising on every
  zoom step. Revoking the URL on load gives the same protection with less code. Rejected.

## R4. The PDF reader (FR-011 to FR-015, FR-020, FR-026; Clarifications Q2)

**Decision**: `pdfjs-dist` **6.5.438** (Mozilla PDF.js, Apache-2.0), using its viewer layer
(`pdfjs-dist/web/pdf_viewer.mjs`: `PDFViewer`, `EventBus`, `PDFLinkService`) inside our own
React chrome. The library is loaded with a dynamic `import()` only when a PDF is opened, so the
main bundle and every other page are unaffected.

Configuration (the security-relevant parts are fixed in
[contracts/viewer.md §5](./contracts/viewer.md)):
- `getDocument({ url, disableStream: true, disableAutoFetch: true, rangeChunkSize: 262144,
  useWasm: false, enableXfa: false, cMapUrl, standardFontDataUrl, wasmUrl, iccUrl })`. Ranges
  load only what is needed, so the first page shows before the file has fully arrived (FR-013,
  SC-002). Same-origin cookies are sent by default, so no credentials option is needed.
- `PDFViewer({ annotationMode: AnnotationMode.ENABLE, textLayerMode: 1, removePageBorders:
  false })`. Links and text selection are enabled (FR-014). Forms are drawn but not
  interactive, and no scripting manager is attached, so PDF JavaScript never runs (FR-025).
- `PDFLinkService({ externalLinkTarget: LinkTarget.BLANK, externalLinkRel: "noopener noreferrer
  nofollow" })` (FR-026). PDF.js only turns `http`, `https`, `ftp`, `mailto` and `tel` URLs into
  links, so `javascript:` links in a PDF never become clickable.
- `currentScaleValue = "page-width"` by default; zoom steps clamp to 0.5–4.0 (FR-020).
  `pagechanging` events drive the page indicator, and setting `currentPageNumber` jumps to a
  page (FR-012).
- Password-protected files: `loadingTask.onPassword(updatePassword, reason)` shows our own
  password form. `reason` tells "needed" apart from "incorrect" (FR-015). The password stays in
  component state for that load only.

**Rationale**:
- PDF.js is the de-facto browser PDF engine (it is Firefox's built-in viewer). Its viewer
  layer already provides lazy page rendering, the text layer, links, zoom presets and page
  events. Writing those ourselves would be thousands of lines (Principle I).
- 6.x contains no `eval`/`new Function` (checked in `build/pdf.worker.mjs` and
  `build/pdf.mjs`), so it runs under the existing CSP.
- With `useWasm: false`, PDF.js uses its pure-JS decoders. The JPEG 2000 and JBIG2 fallbacks
  are loaded with `import()` from `wasmUrl`, which `script-src 'self'` allows. PostScript
  functions use the JS path. So `'wasm-unsafe-eval'` is not needed and the CSP stays
  unchanged (R5).

**Alternatives considered**:
- *The browser's own PDF display in an `<iframe>`/`<object>`*: rejected in Clarifications (Q2).
  Android Chrome downloads instead, and controls differ per browser. It also needs an inline,
  non-sandboxed content response (see R1).
- *`react-pdf` or other wrappers*: another dependency on top of PDF.js, and it pins PDF.js
  versions. Rejected (Principle I).
- *Enabling WebAssembly (`'wasm-unsafe-eval'` in the CSP)*: faster JPEG 2000 decoding. It
  loosens the app-wide CSP for a speed gain only seen on a rare image type. Rejected for now.
  Revisit only if real documents are too slow.
- *PDF.js's full `web/viewer.html` app*: it ships its own UI, localisation and scripting
  sandbox (QuickJS), which is far more than needed. Rejected.

## R5. Shipping PDF.js inside the single executable (Principle II)

**Decision**:
- The library and its worker are bundled by Vite. The worker is imported as
  `pdfjs-dist/build/pdf.worker.min.mjs?url`, so it is emitted as a hashed file under
  `/assets/` and gets immutable caching from `crates/rustycloud/src/http/assets.rs`.
- The data files PDF.js fetches at run time are copied from `node_modules/pdfjs-dist/` into
  `frontend/public/assets/pdfjs-6.5.438/` by a small Node script,
  `frontend/scripts/copy-pdfjs-assets.mjs`. That script runs at the start of `npm run build`
  and `npm run dev` and needs no new dependencies. The files are `cmaps/`, `standard_fonts/`,
  `iccs/`, and only `wasm/*_nowasm_fallback.js`. Vite copies `public/` into `dist/`, so they
  are embedded at `/assets/pdfjs-6.5.438/…`. That path is under `/assets/`, so it is cached
  as immutable, and it is safe because the folder name contains the version. The folder is
  git-ignored. The script reads the version from the installed package so the path cannot
  drift.
- `flake.nix`'s `npmDepsHash` is updated with the new lockfile.

**Size**: about 4.5 MB of uncompressed embedded data (worker 1.3 MB, library 0.46 MB, viewer
layer 0.3 MB plus CSS, cmaps 1.7 MB, standard fonts 0.8 MB, JS fallbacks 0.46 MB). The current
`x86_64-musl` binary is 12.2 MB. None of this is loaded into server memory until a browser asks
for it, and then only the requested file. Idle memory is unchanged (SC-007).

**Alternatives considered**:
- *Leave out cmaps and standard fonts*: saves 2.5 MB, but PDFs that rely on non-embedded
  standard fonts (common in older office exports) render with substituted fonts on phones, and
  non-embedded CJK fonts render as blanks. Rejected: they are part of "PDFs display correctly
  on every device".
- *A Vite copy plugin (`vite-plugin-static-copy`)*: one more dev dependency for a 20-line
  script. Rejected (Principle I).
- *Serving from a CDN*: breaks single-binary and offline use, and is a "phone home" request.
  Rejected (Principle II, Observability).

## R6. Viewer address and browser history (FR-005, FR-006, FR-018)

**Decision**: The viewer is part of the Files page and driven by a query parameter:
`/files/<folder>?view=<file name>`. The name is percent-encoded with `encodeURIComponent`.
- **Open**: `navigate(viewerRoute(dir, name), { state: { viewerFromList: true } })`. This
  pushes one entry, so Back closes the viewer (FR-005).
- **Step to next/previous**: `navigate(…, { replace: true, state })`, so no new history
  entries are added (FR-018).
- **Close (button or Escape)**: if `location.state?.viewerFromList`, go `navigate(-1)` so the
  history stays clean. Otherwise (the page was reloaded or opened from a link),
  `navigate(folderRoute(dir), { replace: true })`.
- **Reload or a link in another tab (FR-006)**: the Files page loads the folder as usual. When
  `view` names a file in the listing, the viewer opens on it. If the name is missing from the
  listing, the viewer shows "This file is no longer available" with Close.
- **Sign-in round trip (spec edge case)**: `RequireAuth` currently keeps only
  `location.pathname` in `from`. It changes to `pathname + search`, so signing in returns to
  the same file in the viewer.

**Rationale**: The Files component stays mounted while only the query string changes, so the
scroll position, selection and sort survive opening and closing for free (FR-005). The viewer
resolves `view` against the folder listing it already has. It never builds a path from the
URL on its own, so a crafted `view=../x` simply matches nothing (Principle IV). No separate
route, no duplicate folder loading.

**Alternatives considered**:
- *File path in the route (`/files/Photos/IMG_1.jpg`)*: ambiguous with folders. It needs an
  extra request to learn whether the last segment is a file, and changes how `useCurrentFolder`
  works. Rejected.
- *`useBackToClose` (the overlay history entry from feature 002)*: it pushes an entry with
  the *same* URL, so reload and sharing the address would not reopen the file (FR-006).
  Rejected for the viewer. The hook stays in use for dialogs and selection mode.
- *Keeping the sort order in the URL so a reloaded viewer steps in the same order*: the sort
  is page state (feature 002 data model) and resets on reload today. A reloaded viewer steps
  in the default order. This is acceptable and recorded in data-model.md.

## R7. Viewer shell, keyboard and focus (FR-005, FR-016, FR-029, FR-030, FR-031)

**Decision**: The viewer is a full-screen shadcn `Dialog` (Radix): `DialogContent` covers the
viewport on every screen size, with a toolbar (name, position "12 of 200", page indicator,
zoom controls, *Download*, *Close*) and side *Previous*/*Next* buttons. Radix provides the
focus trap, `Escape`-to-close, `aria-modal` and focus restoration. On close, focus goes
explicitly to the row of the last file viewed, which may differ from the one that opened the
viewer (Story 2, scenario 5), and the list scrolls it into view.

Keys while the viewer has focus: `←`/`→` previous/next, `+`/`=` and `-` zoom, `0` fit, `Esc`
close. `PageUp`/`PageDown`/`Home`/`End` scroll within PDFs. Arrow keys are not captured while
the page-number input or the password field has focus. An `aria-live="polite"` region
announces "IMG_1.jpg, 12 of 200" and "Page 3 of 20" (FR-029).

Controls use the existing `Button` sizes. On narrow screens they are `size-11` (44 px) as in
feature 002 (FR-030). The toolbar uses the active appearance's tokens (FR-031). Only the image
backdrop is fixed (R3).

**Rationale**: It reuses existing, accessible primitives with no new UI dependency.

**Alternatives considered**: *A lightbox library (PhotoSwipe, yet-another-react-lightbox)*:
these bring their own zoom, gestures and history handling, which conflict with R6. They also
don't cover PDFs, so we would have two viewer shells. Rejected (Principle I).

## R8. Zoom, pan and swipe for images (FR-016, FR-019, FR-021)

**Decision**: In-house, built on Pointer Events with a CSS `transform: translate() scale()`
on the `<img>`, and `touch-action: none` on the stage. Pure functions in
`frontend/src/lib/zoom.ts` (`fitScale`, `zoomAt(point, factor)`, `clampPan`) carry all the
math and are unit-tested.
- **Zoom range**: from the fitted scale to 4 × actual size. Wheel zoom needs `Ctrl`/`⌘`
  (FR-019), so plain wheel and trackpad scrolling don't hijack the page.
- **Double-click or double-tap**: toggles between fit and actual size (or 2× fit for images
  smaller than the screen), centred on the pointer.
- **Pinch**: two active pointers; scale by the change in their distance, around their midpoint.
- **Pan**: one pointer while zoomed in, clamped so an edge never moves past the stage centre.
- **Swipe**: one pointer while *not* zoomed in. Horizontal travel of 50 px or more, more
  horizontal than vertical, within 600 ms, steps next/previous. Also used on the PDF stage
  when the page fits the width.
- Stepping resets the zoom (FR-021).

**Rationale**: About 200 lines of well-tested pure math plus one hook. A gesture library
would add a dependency for the same few cases (Principle I).

## R9. Opening files from the list (FR-001, FR-003)

**Decision**: `Files.open(entry)` opens the viewer when `viewableKind(entry.name)` is set, and
downloads otherwise. The row and context menus (`FileList.tsx`, `FileListNarrow.tsx`) show
**Open** *and* **Download** for viewable files, and only **Download** for other files, as
today. The selection bar keeps its existing *Download*. Enter, double-click and tap go through
the same `onOpen`.

## R10. Test strategy (Principle V)

**Decision**:
- **Frontend unit and component tests (Vitest + Testing Library + jsdom)**, written first for
  each story:
  - `viewable.test.ts`: the allowlist, case-insensitivity, `heic`, no extension, dotfiles.
  - `zoom.test.ts`: fit, zoom about a point, clamping, swipe classification.
  - `viewer-route.test.ts`: building and parsing `?view=`, odd names (`#`, `?`, `%`, spaces,
    Unicode), `../`.
  - `Files.viewer.test.tsx`: open → viewer (no download), non-viewable → download, Back/Escape
    close with focus on the last viewed row, stepping order follows sort and skips folders,
    `replace` on step, reload with `?view=`, a missing name, the 25 MB prompt, and the
    *Open*/*Download* menu items.
  - `ImageView.test.tsx`: `fetch` mocked. The blob type comes from the table, never the
    response. Abort on step, revoke on load for SVG, error state on a decode `error` event,
    and the prefetch cache bound.
  - `pdf-engine.test.ts`: the PDF.js adapter is called with the exact security configuration
    from contracts/viewer.md §5. PDF.js itself is mocked, because jsdom has no canvas.
  - `App`/`Login` test: the `from` state keeps `?view=`.
- **Server integration test** (`crates/rustycloud/tests/api_files.rs`): a regression test that
  `GET /api/content/x.svg` and `x.pdf` stay `application/octet-stream` + `attachment` +
  `sandbox` + `nosniff`. A test that a 2 MB PDF served with `Range: bytes=0-262143` returns
  exactly that slice with `206` and `Content-Range`. No server behavior changes, but the viewer
  now depends on both.
- **Security fixtures for SC-005** (`frontend/tests/fixtures/viewer-malicious/`): an SVG with
  `<script>`, an `onload` handler and an external `<image href>`; a PDF with an OpenAction
  JavaScript and a `javascript:` link; HTML saved as `.png` and `.pdf`. The component tests
  assert the type mapping. The quickstart runs the fixtures in real browsers and checks that
  no alert, network request or navigation happens.
- **Real-browser checks** (desktop Chrome, Firefox and Safari, iPhone Safari, Android Chrome)
  in [quickstart.md](./quickstart.md) for rendering, gestures, orientation and performance (SC-002,
  SC-003). jsdom cannot render images or canvases. This matches how features 002 and 003
  validated on real devices.

**Alternatives considered**: *Playwright end-to-end tests*: real rendering in CI, but a large
new toolchain (browsers in the Nix shell) for one feature. Rejected for now (Principle I).
The manual real-device pass follows the precedent of feature 002's `validation.md`.

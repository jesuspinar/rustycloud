# Quickstart & Validation: Image and PDF Viewer

How to run the web UI and the checks that prove each user story and success criterion. The UI,
address and security contract is in [contracts/viewer.md](./contracts/viewer.md). State and
transitions are in [data-model.md](./data-model.md). Design choices are in
[research.md](./research.md).

## 0. Prerequisites

- Everything from the [MVP quickstart §0–1](../001-personal-cloud-mvp/quickstart.md): `nix develop`,
  a built frontend and a running server with an account (`alice` below).
- Desktop Chrome, Firefox and Safari. One real iPhone (current iOS Safari) and one real Android
  phone (current Chrome) on the same network, as in the
  [feature 002 quickstart §0](../002-mobile-screen-support/quickstart.md).
- A test folder `Viewer/` uploaded to `alice`'s files with:

| File | Purpose |
|---|---|
| `a-photo.jpg` (about 10 MB, 12+ MP) | SC-002, zoom |
| `b-portrait.jpg` (EXIF orientation 6, i.e. stored sideways) | FR-008 |
| `c-logo.png` (black on transparent) | FR-009 backdrop |
| `d-anim.gif`, `e-anim.webp` | FR-010 |
| `f-icon.png` (16×16) | not enlarged (FR-007) |
| `g-image.avif`, `h-image.bmp`, `i-drawing.svg` | formats (FR-002) |
| `j-huge.png` (> 25 MB, e.g. a 150 MB panorama) | FR-010a |
| `k-invoice.pdf` (5 pages, text) | Story 1, text selection |
| `l-big.pdf` (about 50 MB, 300 pages) | SC-002, FR-013 |
| `m-locked.pdf` (password `secret`) | FR-015 |
| `n-scan.pdf` (scanned JPEG 2000 pages, if available) | JS fallback decoders (research R4) |
| `o-archive.zip`, `p-photo.heic`, `Sub/` (folder) | not viewable, skipped |
| `q-broken.jpg` (a text file renamed) | FR-023 |

- For SC-003, a folder `Holiday/` with 200 JPEGs of about 5 MB each.
- The malicious fixtures from `frontend/tests/fixtures/viewer-malicious/` uploaded to a folder
  `Evil/` (§7).

## 1. Run

```bash
nix develop
(cd frontend && npm ci && npm run build)   # also copies PDF.js data files (research R5)
cargo run -- serve
```

Validate against the **built and embedded** UI, not only `npm run dev`. The CSP and the
`/assets/` caching only apply to the embedded build.

## 2. Quality gates (must all pass, Constitution Principle V)

```bash
(cd frontend && npm run lint && npm test)
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
cargo deny check advisories
(cd frontend && npm audit --omit=dev)      # pdfjs-dist is the only new runtime package
nix build .#rustycloud                     # npmDepsHash updated, PDF.js files embedded
```

Check that the embedded build contains the PDF.js files:

```bash
curl -sI http://127.0.0.1:8080/assets/pdfjs-6.5.438/cmaps/UniJIS-UCS2-H.bcmap | head -3   # 200, immutable
ls -l result/bin/rustycloud   # about +4.5 MB compared with main (research R5)
```

## 3. User Story 1: open to look (P1)

| # | Steps | Expected |
|---|-------|----------|
| 1.1 | In `Viewer/`, double-click `a-photo.jpg` (desktop) / tap it (phone) | Viewer opens with the whole photo fitted, the name shown; no download starts; the downloads folder is unchanged (SC-001, SC-006) |
| 1.2 | Time 1.1 from click to full image (devtools *Network*, local network) | ≤ 2 s (SC-002) |
| 1.3 | Open `b-portrait.jpg` | Shown upright |
| 1.4 | Open `c-logo.png`, in light and in dark appearance | Logo visible on the checkerboard; colors unchanged in both |
| 1.5 | Open `d-anim.gif`, `e-anim.webp` | Both animate |
| 1.6 | Open `f-icon.png` | Shown at 16×16, not enlarged |
| 1.7 | Open `g-image.avif`, `h-image.bmp`, `i-drawing.svg` | Displayed (or, in a browser without AVIF, the "can't display AVIF" message with *Download*) |
| 1.8 | Open `k-invoice.pdf` | Pages fit the width; scroll through all 5; indicator shows "Page 2 of 5" while on page 2; text can be selected and copied |
| 1.9 | Open `k-invoice.pdf` on **Android Chrome** and **iPhone Safari** | Same reader and controls as desktop; nothing downloads |
| 1.10 | In the viewer, *Download* | File saved with the original name; `sha256sum` equals the original |
| 1.11 | Close with ✕, then reopen and close with `Esc`, then with browser Back (and the Back gesture on phones) | Back in `Viewer/`, same scroll position and selection, focus on the file |
| 1.12 | Open `o-archive.zip` and `p-photo.heic` | Both download as before; no viewer |
| 1.13 | Open `k-invoice.pdf`, reload the page; copy the address into a new tab | Viewer shows `k-invoice.pdf` both times |
| 1.14 | Item menu / context menu on `a-photo.jpg` and on `o-archive.zip` | Photo: *Open* and *Download*. ZIP: *Download* only |

## 4. User Story 2: step through (P2)

| # | Steps | Expected |
|---|-------|----------|
| 2.1 | In `Viewer/`, sort by name, open the first file, press `→` to the end | Order matches the list; `o-archive.zip`, `p-photo.heic`, `Sub/` skipped; "N of M" counts viewable files only |
| 2.2 | At the last file press `→`; at the first press `←` | Nothing happens; the control at that end is disabled |
| 2.3 | Change sort to *Size*, open a file, step | Order follows the size sort |
| 2.4 | Phone: swipe left and right | Next and previous |
| 2.5 | Step 5 times, then press Back once | Viewer closes (one history entry, FR-018); focus on the last viewed file |
| 2.6 | In `Holiday/` (200 × 5 MB), step 20 times with `→`, timing each step | Each image is shown within 1 s (SC-003) |
| 2.7 | While viewing file X, delete it from another device or WebDAV, then step | Stepping works; reopening X shows "no longer available" |

## 5. User Story 3: zoom (P3)

| # | Steps | Expected |
|---|-------|----------|
| 3.1 | `a-photo.jpg`: *Zoom in* up to the maximum | Zoom stops at 400% of actual size |
| 3.2 | Zoom to 100%, drag to each corner | One image pixel = one screen pixel; every edge reachable, never past it |
| 3.3 | `Ctrl` + wheel over a detail; then double-click | Zooms around the pointer; double-click returns to fit |
| 3.4 | Phone: pinch to zoom, pan with one finger, double-tap | Zoom follows the fingers; pan works; double-tap toggles fit |
| 3.5 | Zoomed in, swipe | Pans, does **not** change file |
| 3.6 | Zoomed in, press `→` | Next file shown fitted (FR-021) |
| 3.7 | `l-big.pdf`: zoom to 400% and 50%; *Fit width* | Text stays sharp at 400%; fit width restores |
| 3.8 | `l-big.pdf`: type 150 in the page box, Enter | Top of page 150 shown; "150 of 300" |

## 6. Errors, loading and large files

| # | Steps | Expected |
|---|-------|----------|
| 6.1 | Open `j-huge.png` | Prompt with size, *View anyway*, *Download*; devtools shows **no** request for the file yet (FR-010a) |
| 6.2 | Step onto `j-huge.png` from its neighbour | Same prompt |
| 6.3 | *View anyway* (desktop) | Progress bar, then the image (or the "can't be displayed" message if the browser gives up) |
| 6.4 | Open `l-big.pdf` with devtools *Network* throttled to "Fast 4G" | Spinner within 0.5 s; first page readable within 3 s on the local network; network panel shows `206` range requests, far fewer bytes than 50 MB before page 1 appears (FR-013, SC-002) |
| 6.5 | Open `m-locked.pdf`, enter `wrong`, then `secret` | "Incorrect password", then the document. The password is not in the server logs or in any request (FR-015, FR-028) |
| 6.6 | Open `n-scan.pdf` | Pages render (JS JPEG 2000 decoder); no CSP violation in the console |
| 6.7 | Open `q-broken.jpg` | "Can't be displayed" message with *Download*; no endless spinner |
| 6.8 | With the viewer open, delete the session cookie (devtools), then step | Sent to sign-in; after signing in, back in the viewer on the same file |
| 6.9 | Signed out, paste a viewer address; or signed in as `bob`, paste `alice`'s viewer address | Sign-in page / "no longer available"; never the file |
| 6.10 | Console during all of the above | No CSP violations, no uncaught errors |

## 7. Security fixtures (SC-005, FR-025, FR-026)

Open each file in `Evil/` in desktop Chrome, Firefox, Safari and both phones, with the
devtools *Console* and *Network* panels open:

| File | Expected |
|---|---|
| `script.svg` (`<script>alert(1)</script>`, `onload=alert(2)`) | Image shown or blank; **no alert** |
| `external.svg` (`<image href="https://example.org/x.png">`) | **No** request to example.org |
| `js-openaction.pdf` (OpenAction JavaScript) | Document shown; **no alert**, no extra network requests |
| `js-link.pdf` (`javascript:` link annotation) | Link area is not clickable |
| `web-link.pdf` (link to `https://example.org`) | Clicking opens a **new tab**; the rustycloud tab stays on the viewer. In the new tab, `window.opener` is `null` and no `Referer` header was sent |
| `form.pdf` (AcroForm fields) | Fields drawn but not editable |
| `page.html.png`, `page.html.pdf` (HTML content) | "Can't be displayed"; nothing renders as a page |
| Right-click the shown `script.svg` → *Open image in new tab* | The URL no longer works (revoked); no script runs |
| `curl -b <cookie> -I http://127.0.0.1:8080/api/content/Evil/script.svg` | `application/octet-stream`, `attachment`, `sandbox`, `nosniff` |

0 of the fixtures may run code, reach the network or navigate the app (SC-005).

## 8. Accessibility and appearance (SC-008, FR-029 to FR-031)

| # | Steps | Expected |
|---|-------|----------|
| 8.1 | Keyboard only: Tab to a photo, Enter, `→` ×2, `+`, `0`, Tab through the toolbar to *Download*, Enter, `Esc` | Everything works; focus stays inside the viewer; focus ends on the last viewed row |
| 8.2 | Screen reader (VoiceOver or Orca) | Announces the dialog name, "N of M" on step, and "Page X of Y" on PDF page change |
| 8.3 | Light and dark appearance, wide and 360 px wide | Toolbar follows the appearance; contrast checks pass (feature 003 FR-009); narrow-screen controls ≥ 44×44 px |

## 9. Resource budget (SC-007)

On the 1 GB reference device (feature 001 SC-005 setup), with 5 browsers viewing `Holiday/`
and `l-big.pdf` at the same time while one 1 GB upload runs:

- Server RSS stays within the constitution budget (idle under 64 MB, usable on 1 GB).
  Compare with the same run on `main`; the difference should be within noise, because the
  server does no new work.
- The upload's throughput is within 10% of an upload with no viewers.

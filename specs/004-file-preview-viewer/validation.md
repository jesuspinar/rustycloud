# Validation: Image and PDF Viewer

**Feature**: [spec.md](./spec.md) | **Guide**: [quickstart.md](./quickstart.md) | **Date**: 2026-12-10

## Automated gates (T043): done

| Gate | Result |
|---|---|
| `npm run lint` (ESLint + `tsc -b`) | PASS |
| `npm test` | PASS: 32 files, 360 tests |
| `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` | PASS |
| `cargo test` | PASS, including `viewer_relied_headers_hold_for_svg_and_pdf` and `pdf_range_requests_return_exact_slices` |
| `cargo deny check advisories` | PASS |
| `npm audit --omit=dev` | PASS: 0 vulnerabilities |
| `nix build .#rustycloud` | PASS: 16.65 MB, PDF.js data embedded under `/assets/pdfjs-6.5.438/` |

## Real browser: headless Firefox 161 (part of T041)

A Node script drove **headless Firefox 161** over WebDriver BiDi against a debug server with a
temporary data directory (`target/viewer-check/`, git-ignored). The window was 1280 × 860.
Keys were real key events (`input.performActions`). The production CSP was active, and a
preload script recorded every `securitypolicyviolation`, every `createObjectURL` and every
`revokeObjectURL`.

| Check | Result | Measured |
|---|---|---|
| 1.1 open from the list (double-click) | PASS | `?view=a-red.png`, +1 history entry, no download |
| 1.4 transparent PNG | PASS | checkerboard visible behind the transparent third; 400×300 image not enlarged |
| 1.8 PDF | PASS | 20 pages laid out, fitted to width, text layer selectable, "Page 1 of 20" announced |
| 1.13 reload / pasted address | PASS | each `?view=` address opens that file directly |
| 2.1 step with → | PASS | `?view=b-green.png`, history still +1 (`replace`), "2 of 4" announced |
| 2.6 prefetch | PASS | the next image was fetched before it was shown |
| 3.1 zoom keys `+` `+` `0` | PASS | 54 % → 84 % → 54 % (fit); image redrawn crisply |
| 3.7 PDF zoom in | PASS | 152 % → 190 %, pages re-rendered sharply |
| 3.8 PDF page box "15" + Enter | PASS | scrolled to page 15, "Page 15 of 20" announced |
| 1.11 close with Esc | PASS | back on `/files/Docs`, focus on the list, active row = last viewed file |
| 6.1 image over 25 MB | PASS | prompt with size; **no** content request made |
| 6.7 HTML as `.png` / `.pdf` | PASS | "can't be displayed", nothing rendered |
| Focus on open | PASS | focus on the dialog itself, so the arrow and zoom keys work at once |
| CSP violations, console errors (all of the above) | PASS | none from the app |

### Security fixtures (quickstart §7, SC-005)

| File | Result | Measured |
|---|---|---|
| `script.svg` | PASS | shown as an image; no alert; blob type `image/svg+xml`; URL revoked after load |
| `external.svg` | PASS | no request to example.org; URL revoked after load |
| `js-openaction.pdf` | PASS | rendered; no alert; no extra requests |
| `js-link.pdf` | PASS | no link element (PDF.js drops `javascript:` URIs) |
| `web-link.pdf` | PASS | `<a href="https://example.org/" target="_blank" rel="noopener noreferrer nofollow">` |
| `form.pdf` | PASS | field drawn, 0 editable form elements |
| `page.html.png`, `page.html.pdf` | PASS | "can't be displayed" |
| `curl -I /api/v1/content/Evil/script.svg` | PASS | `application/octet-stream`, `attachment`, `sandbox`, `nosniff` |

Note for anyone repeating this: to test whether a blob URL was revoked, record
`revokeObjectURL` calls rather than probing the URL. `fetch(blob:…)` is blocked by the app's
CSP (`connect-src`), and Firefox serves an already-decoded image from its image cache even
after its URL is revoked.

## Still to do by hand

These need devices that were not available to the automated run.

- **T041, remaining browsers**: quickstart §3–§8 in desktop Chrome and Safari, iPhone Safari
  and Android Chrome. In particular: PDFs on Android Chrome (1.9), swipe, pinch and double-tap
  (2.4, 3.4), EXIF orientation (1.3), AVIF/WebP/animated GIF (1.5, 1.7), password PDF (6.5),
  JPEG 2000 scan (6.6), session expiry round trip (6.8), screen reader (8.2), and timing for
  SC-002 and SC-003 on a phone.
- **T042**: resource budget on the 1 GB reference device (quickstart §9, SC-007).

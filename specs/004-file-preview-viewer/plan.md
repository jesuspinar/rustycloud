# Implementation Plan: Image and PDF Viewer

**Branch**: `004-file-preview-viewer` | **Date**: 2026-12-10 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/004-file-preview-viewer/spec.md`

## Summary

Opening a JPEG, PNG, GIF, WebP, AVIF, BMP, SVG or PDF file in the web interface shows it in a
full-screen viewer instead of downloading it. All other files (including HEIC) download as
before. The viewer is part of the Files page and addressed as `/files/<folder>?view=<name>`.
Back closes it, reload reopens it, and stepping uses `replace`, so the history stays clean. The
person can step through the folder's viewable files in the list's sort order. They can zoom and
pan images with in-house pointer-event code, and zoom and jump through PDFs.

Images are fetched from the existing content endpoint into blobs whose type comes from a fixed
extension table. Images over 25 MB ask before loading, and SVG blob URLs are revoked once the
image has loaded. PDFs are rendered by a lazily-loaded, bundled **PDF.js 6.5** on every device.
It loads by byte ranges so the first page arrives early, with scripting, forms, XFA and
WebAssembly off, and external links opening in a new tab with `noopener noreferrer`.

**No server code, API, CSP, database or export changes.** The server's existing
`attachment` + `sandbox` + `nosniff` content headers stay as they are, now guarded by a
regression test. The cost is one new frontend dependency (`pdfjs-dist`, Apache-2.0), which
adds about 4.5 MB to the executable, recorded in Complexity Tracking.

## Technical Context

**Language/Version**: TypeScript ~6.0 (React 19) for the web UI. Rust stable is unchanged
(tests only).

**Primary Dependencies**: React, react-router 8, shadcn/ui on `radix-ui` (existing `Dialog`,
`Button`, `Input`, `Progress`), Tailwind CSS 4, lucide-react. **New**: `pdfjs-dist` 6.5.438
(runtime, lazy-loaded). No other new packages; gestures and zoom are in-house (research R8).

**Storage**: None. No server-side, `localStorage` or account data is added
([data-model.md](./data-model.md)).

**Testing**: Vitest + Testing Library + jsdom (`frontend/tests`). `cargo test` integration
tests for the content endpoint's headers and ranges (`crates/rustycloud/tests/api_files.rs`).
Manual real-browser and real-device checks plus security fixtures in
[quickstart.md](./quickstart.md).

**Target Platform**: Current desktop Chrome, Firefox and Safari; iOS Safari; Android Chrome.
Server unchanged (Linux x86_64/aarch64).

**Project Type**: Web application (Rust server with an embedded React frontend). This feature
touches the frontend and adds server tests only.

**Performance Goals**: A 10 MB photo fully shown in ≤ 2 s and the first page of a 50 MB,
300-page PDF in ≤ 3 s on a local network (SC-002). Next photo in ≤ 1 s (SC-003, via neighbour
prefetch). Loading indicator in ≤ 0.5 s (FR-022).

**Constraints**: CSP unchanged (`script-src 'self'`, no `wasm-unsafe-eval`, no inline
scripts). Viewed content never runs as code on our origin (FR-025). The server does no new
work per view (SC-007). Single executable: PDF.js and its data files are embedded under
`/assets/` (research R5). Initial bundle unchanged: the viewer's PDF part is code-split.

**Scale/Scope**: About 12 new or changed frontend source files, 1 build script, 7 new test
files, 1 extended Rust test file. Folders of hundreds of images. PDFs up to hundreds of pages
and hundreds of MB.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | Notes |
|-----------|--------|-------|
| I. Simplicity Over Features | ✅ Pass (with one justified dependency) | Traces to spec FR-001–FR-031. One new runtime dependency, `pdfjs-dist`, required by Clarifications Q2 (a built-in PDF reader on every device); a smaller option exists (the browser's own PDF display) and was rejected there, so it is justified in Complexity Tracking. Lightbox, gesture, `react-pdf` and copy-plugin packages were rejected (research R4, R5, R7, R8). No plugin system. One viewer shell for both kinds. |
| II. Effortless Self-Hosting | ✅ Pass | No configuration, no external service, no CDN. PDF.js and its data files are embedded in the executable (about +4.5 MB on 12.2 MB). Server memory and CPU per view are unchanged. Files are streamed exactly as for downloads (SC-007). |
| III. Data Ownership & Open Standards | ✅ Pass | Stored files are never modified or converted (HEIC conversion was rejected in Clarifications Q1). No new metadata, so the export format is unchanged. WebDAV is unaffected. |
| IV. Secure by Default | ✅ Pass | No new endpoints; viewing uses the authenticated, path-confined content endpoint (FR-024). Content responses stay `attachment` + `CSP: sandbox` + `nosniff`, and a regression test is added. The app CSP is unchanged. The blob type comes from a fixed allowlist, SVG is shown only via `<img>` and revoked on load, and PDF.js runs with no scripting, forms, XFA or wasm, with links opened in a new tab with `noopener noreferrer`. `view=` is matched against the listing, never used as a path. The PDF password is never stored or sent. Contract §5 and the malicious-fixture checks in the quickstart (§7) cover FR-025/026. `forbid(unsafe_code)` is unaffected. |
| V. Test-First Quality Gates | ✅ Pass | For each story, tests derived from its acceptance scenarios are written first: unit tests for the allowlist, zoom math and route, component tests for Files, the viewer and the image view, and a PDF.js configuration test (research R10). The content endpoint's headers and ranges, which the viewer depends on, get integration tests. Rendering is verified on real devices, as in features 002 and 003. Gates: `fmt`, `clippy`, `cargo test`, `npm run lint`, `npm test`, `cargo deny`, `npm audit`. |

**Technology constraints**: React + TypeScript + shadcn/ui ✅ (viewer built on shadcn `Dialog`).
The frontend stays embedded in the single executable ✅. Linux x86_64/aarch64 unaffected ✅.
No telemetry or third-party requests ✅ (PDF link clicks are user-initiated, in a new tab, with
no referrer).

**Post-design re-check (after Phase 1)**: ✅ Still passing. The design kept the server
untouched and the CSP unchanged. That was confirmed against PDF.js 6.5.438's source (no `eval`;
wasm fallbacks loaded via same-origin `import()`) and `mime_guess` 2.0.5 (`.mjs` →
`application/javascript`, so the worker passes `nosniff`). The only Complexity Tracking entry
is the PDF.js dependency.

## Project Structure

### Documentation (this feature)

```text
specs/004-file-preview-viewer/
├── plan.md              # This file
├── research.md          # Phase 0: decisions R1–R10
├── data-model.md        # Phase 1: viewable kind, route, folder sequence, load/zoom state, cache
├── quickstart.md        # Phase 1: run, gates, per-story checks, security fixtures, budget
├── contracts/
│   └── viewer.md        # Phase 1: endpoint reliance, address, controls, messages, security config
├── checklists/
│   └── requirements.md  # Spec quality checklist
└── tasks.md             # Phase 2 output (/speckit-tasks, not created by /speckit-plan)
```

### Source Code (repository root)

```text
frontend/
├── package.json                      # + pdfjs-dist; build/dev run copy-pdfjs-assets first
├── scripts/
│   └── copy-pdfjs-assets.mjs         # NEW: cmaps, standard_fonts, iccs, nowasm fallbacks → public/assets/pdfjs-<ver>/
├── src/
│   ├── App.tsx                       # RequireAuth keeps pathname + search in `from`
│   ├── lib/
│   │   ├── viewable.ts               # NEW: extension allowlist → kind + MIME (R2)
│   │   ├── zoom.ts                   # NEW: fitScale, zoomAt, clampPan, classifySwipe (R8)
│   │   └── routes.ts                 # + viewerRoute(dir, name), viewParam parsing (R6)
│   ├── hooks/
│   │   ├── use-pan-zoom.ts           # NEW: pointer/wheel/pinch/double-tap → zoom state (R8)
│   │   ├── use-swipe.ts              # NEW: horizontal swipe → prev/next (R8)
│   │   └── use-image-blob.ts         # NEW: fetch → typed blob, progress, abort, 3-entry cache (R3)
│   ├── components/
│   │   ├── FileList.tsx              # menus: Open + Download for viewable files (R9)
│   │   ├── FileListNarrow.tsx        # same
│   │   └── viewer/
│   │       ├── FileViewer.tsx        # NEW: Dialog shell, toolbar, position, prev/next, keys, live region (R7)
│   │       ├── ImageView.tsx         # NEW: <img> stage, checkerboard, pan/zoom, load states (R3)
│   │       ├── PdfView.tsx           # NEW: lazy; PDFViewer container, page box, zoom, password (R4)
│   │       ├── ViewerMessage.tsx     # NEW: confirm-large / error / password panels (contract §4)
│   │       └── pdf-engine.ts         # NEW: dynamic import of pdfjs-dist + fixed security config (contract §5)
│   └── pages/
│       └── Files.tsx                 # open() → viewer for viewable files; renders FileViewer from ?view=
├── tests/
│   ├── viewable.test.ts              # NEW
│   ├── zoom.test.ts                  # NEW
│   ├── viewer-route.test.ts          # NEW
│   ├── Files.viewer.test.tsx         # NEW: Stories 1–2 flows, history, focus, 25 MB prompt, menus
│   ├── ImageView.test.tsx            # NEW: blob typing, abort, SVG revoke, errors, cache bound
│   ├── pdf-engine.test.ts            # NEW: exact PDF.js security options
│   ├── auth-pages.test.tsx           # + sign-in `from` keeps ?view=
│   └── fixtures/viewer-malicious/    # NEW: SVG/PDF/HTML fixtures for SC-005 (used by quickstart §7)
└── .gitignore / ../.gitignore        # ignore frontend/public/assets/pdfjs-*/

crates/rustycloud/tests/
└── api_files.rs                      # + viewer-relied headers for .svg/.pdf names; PDF range slice

flake.nix                             # npmDepsHash for the new lockfile
```

**Structure Decision**: The existing web-application layout from feature 001 (Cargo workspace +
`frontend/`). All runtime changes are in `frontend/`. The viewer lives in
`frontend/src/components/viewer/`, rendered by the Files page, because it depends on the
page's listing, sort and selection (research R6). On the server side, only tests are added
to `crates/rustycloud/tests/api_files.rs`.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| New runtime dependency `pdfjs-dist` 6.5.438 (Apache-2.0), about +4.5 MB embedded (library, worker, viewer layer, cmaps, standard fonts, JS decoders) | Spec Clarifications Q2: PDFs must open in rustycloud's own viewer on every device with the same page indicator, jump-to-page, zoom, text selection and password prompt (FR-011–FR-015, FR-020) | The browser's own PDF display (`<iframe>`/`<object>`): Android Chrome downloads instead of displaying (breaks Story 1 and FR-027), controls differ per browser, and it would need an inline, non-sandboxed content response (research R1, R4). Writing a PDF renderer in-house is out of proportion. Leaving out cmaps and fonts (−2.5 MB) breaks CJK text and older PDFs on phones (research R5). |

**Measured after implementation (T038, 2026-12-10)**:

| What | `main` | This feature | Change |
|---|---|---|---|
| Entry chunk `dist/assets/index-*.js` | 549.2 KB | 553.8 KB | +0.8 % (budget 5 %) |
| `nix build .#rustycloud` (x86_64, glibc) | 11.97 MB | 16.65 MB | +4.68 MB |

Loaded only when needed: the viewer chunk `FileViewer-*.js` (22 KB) when a file is first opened;
`pdf-engine-*.js` (2 KB), PDF.js `pdf-*.js` (444 KB), its viewer layer `pdf_viewer-*.js` (170 KB)
and CSS (230 KB) and the worker `pdf.worker.min-*.mjs` (1.27 MB) when a PDF is first opened; the
`/assets/pdfjs-6.5.438/` data files (2.9 MB in total) only as a document needs them.

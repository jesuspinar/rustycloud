# Implementation Plan: Public Link Sharing

**Branch**: `008-public-link-sharing` | **Date**: 2026-12-19 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/008-public-link-sharing/spec.md`

## Summary

Owners create links at `/s/<token>` for any file or folder except their storage root. Anyone
with the link can view and download, with no account. Folder links can also let visitors
upload, which always keeps both copies on a name clash. Links can have an expiry date and a
password, and are listed and revoked on a new *Shared links* page. An operator setting turns
all of it off.

**Identity.** A link stores the item's path and kind. The path is kept correct by the two
functions every change already goes through: `ops::move_item` rewrites link paths, and
`trash::trash_locked` deletes the links. Both do it in the same transaction as their rename,
under the owner's commit lock. Anything that disappears or changes kind outside rustycloud
marks the link unavailable for good (R1).

**Confinement.** Folder links are served through a *scoped store*: the owner's store with its
`files` handle opened on the shared folder. cap-std's `RESOLVE_BENEATH` then confines visitors
to that folder in the kernel, and the existing list, stat, download (with Range), ZIP and
upload code runs unchanged (R2).

**Secrets.** Tokens are 256-bit, looked up by SHA-256 and also kept readable so the owner can
copy them again (the spec's choice). Passwords are Argon2id. A successful unlock sets a
per-link, browser-session cookie that the server ends after 24 h or on password change (R3,
R5).

**Abuse.** A third failure limiter for unknown links and wrong passwords, with the sign-in
limits. One identical `404 link_unavailable` for every dead link. Redacted request paths in
logs. `noindex`, `no-referrer` and `no-store` on every public response (R6, R7, R11, R12).

**UI.** The share page is a separate React tree with no auth, offline or account state. It
reuses spec 004's viewer through a small content-source context, and the upload queue with a
URL builder. Owners get a share dialog, the *Shared links* page, a "Shared" marker in the file
list, and a link count in the delete confirmation (R15).

**Other changes.** Migration `0002_shares.sql`. Export format v2 with `shares`. Config
`[sharing] public_links = true`. No new dependency.

## Technical Context

**Language/Version**: Rust stable (edition 2024, MSRV 1.94) for the server. TypeScript ~6.0 with
React 19 for the web UI.

**Primary Dependencies**:
- Existing, server: axum 0.8, tower-http (CSRF, headers), sqlx 0.9 (SQLite), cap-std 4,
  async_zip, argon2, sha2, rand, governor, figment.
- Existing, frontend: React, react-router 8, shadcn/ui (`Dialog`, `AlertDialog`, `Input`,
  `Button`, `DropdownMenu`, `Sidebar`, `Tooltip`), `@tanstack/react-virtual`, lucide-react,
  pdf.js (via spec 004's viewer).
- **New**: none (R17).

**Storage**: Embedded SQLite. New tables `shares` and `share_unlocks` in migration
`0002_shares.sql` ([data-model.md](./data-model.md)). User files are unchanged: links never
write to the user's folders except visitor uploads, which are ordinary files.

**Testing**:
- `cargo test`:
  - unit tests in core (tokens, path SQL, `UserDirs::scoped`, expiry, config, redaction);
  - new integration suites `shares_api.rs`, `shares_public.rs`, `shares_lifecycle.rs` and
    `security_shares.rs`, plus additions to `security_logs.rs`, `ops_export.rs` and the
    migration test in `db.rs`.
- Vitest + Testing Library: share page states, share dialog, *Shared links*, client,
  viewer content source, delete count, contrast.
- Manual device and budget checks in [quickstart.md](./quickstart.md).

**Target Platform**: Linux x86_64/aarch64 server (unchanged). Visitors and owners use current
desktop Chrome, Firefox and Safari, iOS Safari, and Android Chrome.

**Project Type**: Web application (Rust server with an embedded React frontend). Both sides
change.

**Performance Goals**:
- 10,000-item shared folder lists for a visitor in under 2 s (SC-006): same listing code as
  001 SC-004, plus one link lookup.
- Public file downloads stream at the same rate as owner downloads (001 SC-003).
- Link gate overhead: one indexed SQLite read plus one `stat`. No write per request
  (last-opened is written at most once per minute, R13).

**Constraints**:
- **Memory** (SC-007): 5 concurrent 1 GB visitor downloads on a 1 GB device. Downloads stream
  in 64 KiB chunks as today. At most 2 Argon2 hashes are in memory at once (existing
  semaphore).
- **Secrets**: no token, unlock value or link password in logs, the export, or any error body
  (FR-031, FR-034).
- **Privacy**: no public response contains the owner's username or the item's location
  (FR-009).
- **Uniform errors**: byte-identical `link_unavailable` responses (FR-012).
- **Existing behavior**: owner APIs, WebDAV and the spec 007 service worker are unchanged,
  except for the additive `Entry.shared` and `Me.public_links` fields.

**Scale/Scope**:
- Typical installs have 1–20 users with tens of links each. Nothing is bounded per user.
- About 7 new and 14 changed Rust files; about 10 new and 12 changed frontend files.
- 4 new Rust integration test files and about 6 new frontend test files.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | Notes |
|-----------|--------|-------|
| I. Simplicity Over Features | ✅ Pass | Traces to spec FR-001–FR-034 and the clarifications (Q1 = A, Q2 = C). No new dependency (R17). Existing storage code is reused through a scoped store instead of a second implementation (R2). One gate function for all public routes (R4). Upload-only drop boxes, notifications, per-link counters and admin link management are out of scope (spec Assumptions). No plugin surface. |
| II. Effortless Self-Hosting | ✅ Pass | Works with no configuration: `public_links` defaults to `true` (R14). The migration is applied automatically at startup. No new service; unlocks live in the embedded DB. Memory budget unchanged: streaming downloads, the Argon2 semaphore, one extra in-memory limiter. |
| III. Data Ownership & Open Standards | ✅ Pass | Shared items stay ordinary files. Visitor uploads are ordinary files in the owner's folder. Links are metadata in the export, which becomes format v2 with a `shares` array and no secrets (FR-034). No open standard covers anonymous public links (WebDAV has none; Nextcloud's OCS share API is product-specific), so a custom endpoint is allowed under III. |
| IV. Secure by Default (NON-NEGOTIABLE) | ✅ Pass | Each share-link rule, mapped to the design: <br>• 256-bit CSPRNG token (R3) <br>• confinement by a kernel-scoped directory handle, tests with ≥200 escape attempts (R2, SC-004) <br>• read-only by default; uploads are a per-link opt-in with a warning and keep-both only (R10) <br>• list and revoke; revoke, trash and move take effect on the next request; never re-bound to a new item at the same path (R1, R9) <br>• tokens redacted from logs (R11) <br>• `Referrer-Policy: no-referrer` and `X-Robots-Tag` (R12) <br>• rate limited like sign-in (R6) <br>General rules: public endpoints expose only the shared item; link passwords use Argon2id; the unlock cookie is `HttpOnly`, `SameSite=Strict` and `Secure` on HTTPS; CSRF applies to visitor writes; `forbid(unsafe_code)` unaffected; `cargo deny` unchanged. Storing tokens readable is allowed ("MAY" hash), and the trade-off is in R3. |
| V. Test-First Quality Gates | ✅ Pass | Integration tests derived from each story's acceptance scenarios are written first and run against the real server (`shares_*.rs`, `security_shares.rs`). Confinement, uniform 404s, throttling and log secrecy each have a dedicated test (SC-004, SC-005, SC-008, FR-012). Lifecycle tests cover API and WebDAV moves, trash, replace destinations, restore, disable and delete. Gates: `fmt`, `clippy -D warnings`, `cargo test`, `npm run lint`, `npm test`, `cargo deny`, `npm audit`. |

**Technology constraints**:
- ✅ axum + tower-http: public routes are a nested axum router. Headers use
  `SetResponseHeaderLayer`, and CSRF uses the existing `CsrfLayer`.
- ✅ Embedded SQLite for links and unlocks. Files stay on the local filesystem.
- ✅ React + TypeScript + shadcn/ui for the share page and owner UI. The frontend stays embedded
  in the single executable.
- ✅ Linux x86_64/aarch64. No platform-specific code beyond cap-std's existing use.
- ✅ No telemetry. Visitors' requests go only to the owner's server.

**Post-design re-check (after Phase 1)**: ✅ Still passing. Confirmed against the current
code:
- Every delete path (web API delete, WebDAV `DELETE`, `remove_file`/`remove_dir`, replace
  destinations in `move_item`/`copy`, DAV `Overwrite: T`) ends in `trash::trash_locked`, and
  every move (web API and DAV `rename`) in `ops::move_item`. So the two hooks cover every
  rustycloud change (R1).
- `UserDirs` methods (`stat`, `occupied`, `free_name`, `map_io`, `reject`) all work relative to
  `self.files`, so a scoped `files` handle confines them. The only full-tree walks
  (`Usage::rescan`, `cleanup_stale_uploads`) use cached full handles, never scoped ones (R2).
- `Precondition::KeepBoth` already chooses the free name under the commit lock, so visitor
  uploads need no new conflict code (R10).
- `CoreError::QuotaExceeded` carries numbers in its message, so the public router maps it to
  its own `no_room` error (R10).
- The request span logs `uri.path()`, the one place a token would reach the logs by default
  (R11).
- `export.schema.json` has `additionalProperties: false` and `version: const 1`, so the export
  becomes version 2 (data-model.md).

**Accepted trade-offs**, all recorded in research.md:
- Reverse-proxy access logs contain `/s/` paths. This is documented, and the Caddy example
  shows how to drop them (R3, R11).
- A file replaced directly on disk at the same path between two requests cannot be told
  apart from an edit (spec Assumptions, R1).
- A crash between rename and commit is caught by the startup check (R9).

## Project Structure

### Documentation (this feature)

```text
specs/008-public-link-sharing/
├── plan.md                  # This file
├── research.md              # Phase 0: decisions R1–R17
├── data-model.md            # Phase 1: migration 0002, shares/unlocks, states, path SQL, export v2, UI state
├── quickstart.md            # Phase 1: run, gates, per-story checks, lifecycle table, logs/export, budget
├── contracts/
│   ├── openapi-shares.yaml  # Phase 1: owner + public endpoints, schemas, error codes (merged into 001 openapi.yaml)
│   └── public-links.md      # Phase 1: addresses, headers, cookie, throttle, logging, config, page/UI wording
├── checklists/
│   └── requirements.md      # Spec quality checklist
└── tasks.md                 # Phase 2 output (/speckit-tasks, not created by /speckit-plan)
```

### Source Code (repository root)

```text
crates/rustycloud-core/
├── migrations/
│   └── 0002_shares.sql                 # NEW: shares, share_unlocks (data-model)
└── src/
    ├── lib.rs                          # + pub mod shares
    ├── shares.rs                       # NEW: create/list/update/revoke, gate (lookup, state, item check), unlocks, path rewrite/delete SQL, startup check (R1, R4, R5, R8, R9)
    ├── auth/
    │   ├── tokens.rs                   # reuse random_token/hash_token; + tests for share tokens
    │   └── throttle.rs                 # + `share` limiter in Throttles (R6)
    ├── storage/
    │   ├── dirs.rs                     # commit lock → Arc; + UserDirs::scoped (R2)
    │   └── ops.rs                      # move_item: link path rewrite in the rename transaction (R1)
    ├── trash.rs                        # trash_locked: link delete + trash row in one transaction (R1)
    ├── config.rs                       # + SharingConfig { public_links } (R14)
    ├── export.rs                       # version 2, + shares per user (FR-034)
    ├── db.rs                           # migration test lists new tables
    └── error.rs                        # + LinkUnavailable, LinkLocked, WrongPassword, UploadsNotAllowed, SharingDisabled

crates/rustycloud/
├── src/
│   ├── lib.rs                          # span path via redact_path; mount public router (R11)
│   ├── state.rs                        # scoped store helper for a share (R2)
│   ├── tasks.rs                        # startup link check; hourly purge of expired unlocks (R9)
│   ├── http/
│   │   ├── middleware.rs               # + redact_path, public_headers layer, share cookie helpers (R5, R11, R12)
│   │   ├── assets.rs                   # X-Robots-Tag for /s/* (R12)
│   │   ├── error.rs                    # new codes; no_room mapping for public routes (R10)
│   │   ├── api/
│   │   │   ├── mod.rs                  # + /shares routes (protected), + public router mount
│   │   │   ├── shares.rs               # NEW: owner CRUD (openapi-shares /shares…)
│   │   │   ├── files.rs                # tree: Entry.shared; download/archive helpers made reusable
│   │   │   └── me.rs                   # Me.public_links
│   │   └── public/
│   │       ├── mod.rs                  # NEW: router, gate extractor, headers (R4, R12)
│   │       ├── info.rs                 # NEW: GET /, POST /unlock (R5, R13)
│   │       ├── browse.rs               # NEW: tree, content (GET/HEAD/Range), archive
│   │       └── upload.rs               # NEW: PUT content (KeepBoth), POST folders (R10)
│   └── cli.rs                          # export prints v2 (no flag change)
└── tests/
    ├── common/mod.rs                   # + helpers: create_share, visitor client (no cookies jar sharing), clock
    ├── shares_api.rs                   # NEW: owner CRUD, states, Entry.shared, switch, Me.public_links
    ├── shares_public.rs                # NEW: Stories 1, 3, 4 through public API; SC-009
    ├── shares_lifecycle.rs             # NEW: API/DAV move, trash, replace, restore, disable, delete, on-disk changes, startup check
    ├── security_shares.rs              # NEW: SC-004 (≥200 escapes), SC-005, FR-009, FR-012, SC-010, headers
    ├── security_logs.rs                # + SC-008 link secrets
    └── ops_export.rs                   # + v2 shares, no secrets

frontend/
├── index.html                          # + <meta name="referrer" content="no-referrer">
├── src/
│   ├── main.tsx                        # /s/* → <ShareApp> without AuthProvider/offline (R15)
│   ├── App.tsx                         # + /shared route
│   ├── api/
│   │   ├── schema.d.ts                 # regenerated (gen:api)
│   │   ├── types.ts                    # Share, ShareInfo, Entry.shared, Me.public_links
│   │   └── share-client.ts             # NEW: public API wrapper, no 401 redirect
│   ├── lib/
│   │   ├── content-source.tsx          # NEW: ContentSource context (contentUrl / share URL)
│   │   ├── share-routes.ts             # NEW: /s/:token[/path][?view] helpers
│   │   └── uploads.ts                  # putFile takes a URL builder
│   ├── hooks/
│   │   ├── use-image-blob.ts           # URL from ContentSource
│   │   └── use-upload-queue.ts         # optional fixed keep-both mode, URL builder
│   ├── components/
│   │   ├── viewer/PdfView.tsx          # URL from ContentSource
│   │   ├── FileList.tsx                # "Shared" marker; Share link action
│   │   ├── FileListNarrow.tsx          # same
│   │   ├── AppLayout.tsx               # sidebar "Shared links"
│   │   └── shares/
│   │       ├── ShareDialog.tsx         # NEW: links of an item, create/copy/edit/revoke (contract §8)
│   │       ├── ShareSettings.tsx       # NEW: expiry, password, uploads + warning
│   │       ├── CopyField.tsx           # NEW: address + Copy (clipboard with HTTP fallback)
│   │       └── PublicFileList.tsx      # NEW: read-only virtualized list for visitors
│   └── pages/
│       ├── Files.tsx                   # opens ShareDialog; delete confirmation link count
│       ├── SharedLinks.tsx             # NEW: /shared (contract §8)
│       └── share/
│           ├── ShareApp.tsx            # NEW: visitor router + states (contract §7)
│           ├── SharePage.tsx           # NEW: file / folder views, viewer, uploads
│           └── ShareLocked.tsx         # NEW: password form; unavailable / rate-limited views
└── tests/
    ├── share-client.test.ts            # NEW
    ├── SharePage.test.tsx              # NEW: file, folder, locked, unavailable, uploads, no /me call
    ├── ShareDialog.test.tsx            # NEW
    ├── SharedLinks.test.tsx            # NEW
    ├── Files.share.test.tsx            # NEW: marker, action hidden when switch off, delete count
    ├── Files.viewer.test.tsx           # + ContentSource default unchanged
    ├── index-html.test.ts              # + referrer meta
    └── contrast.test.ts                # + share page states, badges

docs/
├── install.md                          # Sharing section: switch, HTTPS, proxy logs
├── examples/rustycloud.toml            # + [sharing]
└── examples/Caddyfile                  # log filter for /s/ paths

specs/001-personal-cloud-mvp/contracts/
├── openapi.yaml                        # merge openapi-shares.yaml
├── export.schema.json                  # version 2 with shares
└── cli-and-config.md                   # [sharing], HTTP surface row for /s/*
```

**Structure Decision**: The existing two-crate workspace and the `frontend/` app. Link logic
lives in a new core module `shares.rs`, and the public HTTP surface in its own
`http/public/` module, so the security-critical public code is in one place and easy to
review. Owner endpoints sit next to the other session APIs in `http/api/shares.rs`.

## Complexity Tracking

No constitution violations. No new dependency, service or configuration requirement.

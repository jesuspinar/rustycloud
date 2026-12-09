---

description: "Task list for the Personal Cloud MVP (spec 001)"
---

# Tasks: Personal Cloud MVP

**Input**: Design documents from `/specs/001-personal-cloud-mvp/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md),
[data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Tests**: Included and written **first**. Constitution Principle V requires acceptance tests
to be seen failing before implementation, and requires protocol-facing behavior to be covered
by integration tests through the running server.

**Organization**: Tasks are grouped by user story so each story can be implemented, tested and
demoed on its own.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependency on an unfinished task)
- **[Story]**: The user story the task belongs to (US1, US2, US3)
- Constrained fields are cited as `data-model.md Entity.field`. That document holds the
  canonical rules; tasks restate a rule only when they narrow it.

## Path Conventions (from plan.md)

- Domain logic: `crates/rustycloud-core/src/`, migrations in `crates/rustycloud-core/migrations/`
- HTTP layer and binary: `crates/rustycloud/src/`
- Integration tests: `crates/rustycloud/tests/` (shared harness in `tests/common/mod.rs`)
- Web UI: `frontend/src/`, tests in `frontend/tests/`
- References like "research R6" or "openapi `/trash`" point into the design documents

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Workspace, toolchain and frontend skeleton

- [X] T001 Create the workspace manifest `Cargo.toml` (members `crates/*`, resolver 3, edition 2024, `[workspace.dependencies]` pinned to the versions in plan.md Technical Context, `[workspace.lints.rust] unsafe_code = "forbid"`, `[workspace.lints.clippy]` pedantic warnings) and `rustfmt.toml`
- [X] T002 Create crate `crates/rustycloud-core/` (`Cargo.toml`, `src/lib.rs` with `#![forbid(unsafe_code)]` and empty modules `config`, `db`, `users`, `auth::{password,tokens,sessions,app_passwords,throttle,setup}`, `storage::{path,dirs,entry,ops,upload,archive}`, `trash`, `quota`, `export`, per plan.md Project Structure)
- [X] T003 Create crate `crates/rustycloud/` with lib + bin target `rustycloud` (`Cargo.toml`, `src/lib.rs` with `#![forbid(unsafe_code)]`, `src/main.rs`, empty modules `state`, `tasks`, `http::{middleware,error,health,assets,api,dav}`). Dev-dependencies: `reqwest` 0.13 (cookies, stream), `tempfile`, `tokio` test macros
- [X] T004 [P] Add `nodejs_24`, `cargo-deny` and `litmus` to the dev shell in `flake.nix`, then run `nix flake lock` and confirm `nix develop -c bash -c 'node --version && cargo deny --version && which litmus'`
- [X] T005 [P] Create `deny.toml`: advisories deny, license allowlist (MIT, Apache-2.0, BSD-2/3-Clause, ISC, Zlib, Unicode-3.0, MPL-2.0), `[graph] exclude-dev = true`, and `[bans]` denying outbound HTTP client crates (`reqwest`, `ureq`, `isahc`) in non-dev dependencies to enforce FR-023
- [X] T006 [P] Scaffold the web app in `frontend/` (`package.json`, `vite.config.ts` with dev proxy `/api` and `/dav` → `http://127.0.0.1:8080`, `tsconfig.json`, `eslint.config.js`, `index.html`, `src/main.tsx`, `src/index.css`) with dependencies react 19, react-dom, react-router, @tanstack/react-virtual and dev dependencies vite, @vitejs/plugin-react, tailwindcss, @tailwindcss/vite, typescript, vitest, jsdom, @testing-library/react, openapi-typescript, eslint. Scripts: `dev`, `build`, `lint`, `test`, `gen:api`. Then run `npx shadcn@latest init` (writes `components.json`, `src/lib/utils.ts` and the theme variables in `src/index.css`, and adds radix-ui, class-variance-authority, clsx, tailwind-merge, lucide-react) and `npx shadcn@latest add sidebar button input label dialog alert-dialog context-menu dropdown-menu progress breadcrumb` into `src/components/ui/`
- [X] T007 Generate API types (after T006): script `gen:api` runs openapi-typescript on `specs/001-personal-cloud-mvp/contracts/openapi.yaml` into `frontend/src/api/schema.d.ts` (committed)
- [X] T008 [P] Extend `.gitignore` with `frontend/node_modules/`, `frontend/dist/`, `/data/`, `*.part`, and add `frontend/dist/.gitkeep` so `rust-embed` compiles before the first frontend build

**Checkpoint**: `cargo build` and `npm --prefix frontend run build` both succeed on empty skeletons.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Config, database, storage confinement, authentication and the HTTP skeleton that every story needs

**⚠️ CRITICAL**: No user story work can begin until this phase is complete

### Core (crates/rustycloud-core)

- [X] T009 [P] Implement configuration loading in `crates/rustycloud-core/src/config.rs`: figment defaults ← TOML (search order) ← `RUSTYCLOUD_*` env with `__` nesting, every key and default from contracts/cli-and-config.md, and validation errors that name the offending key. Unit tests in the same file
- [X] T010 Write migration `crates/rustycloud-core/migrations/0001_init.sql` creating `users`, `sessions`, `app_passwords`, `trash_entries` with every column from data-model.md, with its type, NOT NULL / UNIQUE / CHECK constraints and `ON DELETE CASCADE` foreign keys: all 25 of User.id, User.username, User.password_hash, User.role, User.enabled, User.quota_bytes, User.created_at, User.updated_at, Session.token_hash, Session.user_id, Session.created_at, Session.last_seen_at, Session.expires_at, AppPassword.id, AppPassword.user_id, AppPassword.name, AppPassword.token_hash, AppPassword.created_at, AppPassword.last_used_at, TrashEntry.id, TrashEntry.user_id, TrashEntry.original_path, TrashEntry.kind, TrashEntry.size_bytes and TrashEntry.deleted_at. Also index `sessions(user_id)`
- [X] T011 Implement `crates/rustycloud-core/src/db.rs`: SQLite pool (max 4 connections, WAL, `foreign_keys=ON`, `busy_timeout`), `create_if_missing`, `sqlx::migrate!()` applied on open (Principle II)
- [X] T012 [P] Implement `UserPath` in `crates/rustycloud-core/src/storage/path.rs` enforcing data-model.md Entry.name and Entry.path (also rejects empty segments; parses percent-decoded URL tails and JSON paths). Unit tests for `..`, `.`, NUL, `%2e%2e`, overlong segments, Unicode and emoji names
- [X] T013 [P] Implement `crates/rustycloud-core/src/auth/tokens.rs`: 256-bit session tokens (base64url), app-password generator (30 chars from a 32-char alphabet, 6 groups of 5 joined by `-`, research R6), SHA-256 hashing and constant-time comparison. Unit tests for format, entropy length and hash determinism
- [X] T014 [P] Implement `crates/rustycloud-core/src/auth/password.rs`: Argon2id PHC hashing and verification for data-model.md User.password_hash, run in `spawn_blocking` behind a 2-permit semaphore (research R6), with password length validation. Unit tests
- [X] T015 Implement `crates/rustycloud-core/src/storage/dirs.rs`: per-user cap-std `Dir` handles for `files/`, `trash/` and `uploads/` (data-model.md On-disk layout), created on demand and cached per user together with the user's **commit lock** (an async mutex, data-model.md "Committing a write"), so every request for a user shares it, with async helpers wrapping `spawn_blocking`. Escaping symlinks or paths return a `PathRejected` error and emit a `security.path_rejected` tracing event (research R3)
- [X] T016 [P] Implement `crates/rustycloud-core/src/auth/sessions.rs`: create, validate (sliding expiry per data-model.md Session.expires_at, Session.last_seen_at written at most once per minute), delete one, delete all for a user (optionally keeping the current session), and purge expired. Unit tests
- [X] T017 [P] Implement `crates/rustycloud-core/src/auth/throttle.rs`: governor keyed limiters for **failed** attempts by client IP (no username key), one for web sign-in and one for WebDAV, 10 per 15 minutes, returning a retry-after duration (research R7). Unit tests
- [X] T018 Implement user records in `crates/rustycloud-core/src/users.rs`: create, get by id or username, list, with validation of data-model.md User.username, User.role and User.enabled, and User.created_at / User.updated_at written as RFC 3339 UTC. Creating a user also creates its directories via T015. Unit tests against an in-memory database
- [X] T019 [P] Implement `crates/rustycloud-core/src/storage/entry.rs`: build `Entry` values from metadata per data-model.md Entry.kind, Entry.size, Entry.modified and Entry.etag. `etag(&Metadata)` is the **one** ETag function, used by the web API and by our WebDAV `DavMetaData::etag()` (T060): `<ino hex>-<len hex>-<ctime ns hex>` from `MetadataExt` (research R1.4). Unit tests: an unchanged file keeps its ETag; replacing a file by rename with same-size content and the same explicitly set mtime (as `X-OC-Mtime` would set it) gives a new ETag; an in-place edit on disk gives a new ETag
- [X] T020 [P] Implement the first-run setup token in `crates/rustycloud-core/src/auth/setup.rs` (research R8): generated only while no user exists (256 bits, base64url), written to `<data_dir>/setup-token` created with mode `0600` (`OpenOptionsExt::mode`, replacing any earlier file), compared against the in-memory copy, single use, and the file deleted once setup completes. The token value is never passed to `tracing`. Unit tests for the file mode, replacement on restart and deletion after use
- [X] T021 Implement usage accounting in `crates/rustycloud-core/src/quota.rs`: per-user in-memory counters covering `files/` and `trash/`, a background initial scan, a 6-hourly rescan, `reserve`/`release`/`adjust`, and checks against data-model.md User.quota_bytes (NULL = unlimited). The `quota_exceeded` message reads "X of Y used" (research R12). Unit tests

### HTTP skeleton (crates/rustycloud)

- [X] T022 Implement `crates/rustycloud/src/state.rs`: `AppState` holding config, pool, per-user storage handles (T015), usage counters, throttles, setup token, a shared dav-server `MemLs` lock system, and a `Clock` (system time in production, advanceable in tests) used for trash expiry and purge. `AppState::prepare(config)` runs startup steps 2–5 of contracts/cli-and-config.md (data dir, DB and migrations, setup-token file and its WARN line, HTTPS WARN), so `serve` (T030) and the test harness (T026) share one startup path and the tests see its log lines
- [X] T023 [P] Implement `crates/rustycloud/src/http/error.rs`: `ApiError` covering every `Error.code` in contracts/openapi.yaml, with its HTTP status and JSON body, plus `From` conversions from core errors (`PathRejected` → 403/404, ENOSPC → 507 `insufficient_storage`)
- [X] T024 Implement `app(state) -> Router` in `crates/rustycloud/src/lib.rs` and `/healthz` in `crates/rustycloud/src/http/health.rs`: TraceLayer logging only method, path, status and latency; request-id layers; `/api/v1` nest; `/dav` placeholder; SPA fallback (contracts/cli-and-config.md "HTTP surface"). The auth, CSRF and security-header layers are added in T028, after their tests
- [X] T025 [P] Implement embedded assets in `crates/rustycloud/src/http/assets.rs`: rust-embed on `frontend/dist` (`allow_missing`), `/assets/*` with immutable caching, and `index.html` fallback for client routes
- [X] T026 Build the integration-test harness `crates/rustycloud/tests/common/mod.rs`: build the state with `AppState::prepare` (T022) on a `tempfile` data_dir while capturing logs, start `app()` on `127.0.0.1:0`, read the setup token from `<data_dir>/setup-token`, and provide helpers `setup_admin`, `login` (cookie-store client), `create_user`, `dav_client(user, app_password)`, `capture_logs`, `advance_clock(duration)` and `run_trash_purge()`
- [X] T027 Write failing tests in `crates/rustycloud/tests/api_setup_auth.rs`, and see them fail before T028 and T029: `/setup` needs the token and works only once (FR-014, no default credentials); the `setup-token` file has mode `0600` and is deleted once setup completes, and the startup log names the file but never contains the token value (FR-020, research R8); SPA responses carry the security headers (research R13); login sets `rc_session` with `HttpOnly; SameSite=Lax`, plus `Secure` when the request's `Origin` is `https://…` and without it for an `http://` Origin and no `public_url` (research R6); logout; every `/api/v1` data route returns 401 without a session (FR-018); `/healthz` is public; 10 bad logins → 429 + `Retry-After` (FR-019); cross-site POST → 403 `csrf_rejected`; captured logs contain no password or token values (FR-020)
- [X] T028 Implement `crates/rustycloud/src/http/middleware.rs` and add its layers to the router from T024: client-IP resolution honoring `trusted_proxies`; `AuthUser` session-cookie extractor that rejects disabled users; `AdminUser` extractor; origin / `Sec-Fetch-Site` CSRF check for state-changing `/api` requests (`csrf_rejected`); security-headers layer for SPA responses (CSP `default-src 'self'`, `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `nosniff`) (research R6, R13)
- [X] T029 Implement setup, session and me endpoints in `crates/rustycloud/src/http/api/setup.rs`, `crates/rustycloud/src/http/api/session.rs` and `crates/rustycloud/src/http/api/me.rs` (`GET /me` only) per contracts/openapi.yaml: sign-in checks the web sign-in limiter (T017) before verifying the password, the session cookie gets `Secure` per research R6, and failures log `auth.failed` events (username, IP, interface). Run until T027 passes
- [X] T030 Implement `serve` in `crates/rustycloud/src/main.rs` with clap (`--config`, default command `serve`): load the config (startup step 1 in contracts/cli-and-config.md), call `AppState::prepare` (T022) for steps 2–5, bind, and shut down gracefully on SIGINT/SIGTERM with a 10 s drain, with exit codes 0/1/2
- [X] T031 [P] Implement background tasks in `crates/rustycloud/src/tasks.rs`: hourly expired-session purge and usage rescan scheduling (T021). Later phases add more jobs here

### Frontend foundation

- [X] T032 [P] Implement the typed API client in `frontend/src/api/client.ts` on `schema.d.ts`: JSON helpers, `ApiError` with `code`, and a 401 redirect to `/login`
- [X] T033 [P] Implement the app shell in `frontend/src/App.tsx`: react-router routes (`/setup`, `/login`, `/files/*`, `/trash`, `/settings`, `/admin`, not-found), a `/me` auth guard, and a shadcn/ui layout (Sidebar, toolbar)
- [X] T034 [P] Implement `frontend/src/pages/Setup.tsx` (a token field, explaining that the token is in `<data_dir>/setup-token`; never read from the URL, research R8) and `frontend/src/pages/Login.tsx` with shadcn/ui form controls (Input, Label, Button) and error display for `invalid_credentials`, `rate_limited` and `setup_token_invalid`. Component tests in `frontend/tests/auth-pages.test.tsx`

**Checkpoint**: `cargo test --test api_setup_auth` passes. A fresh server writes `<data_dir>/setup-token` and logs only its path, and the browser can complete setup, sign in and sign out.

---

## Phase 3: User Story 1 - Store and manage my files from a browser (Priority: P1) 🎯 MVP

**Goal**: Upload, organize, download and delete files in the browser, with a recoverable trash

**Independent Test**: quickstart.md §3. Sign in, upload files and a folder, rename/move/copy, delete and restore, download everything (and as ZIP), and confirm the bytes match the originals.

### Tests for User Story 1 ⚠️ (write first, see them fail)

- [X] T035 [P] [US1] Write `crates/rustycloud/tests/api_files.rs` covering Story 1 scenarios 1, 2, 4 and 5 and FR-002–FR-006, FR-008, FR-009: multi-file and folder upload with parent creation, listing fields, byte-identical download, single `Range`, rename/move/copy, `conflict=fail|replace|keep_both` (`name (1).ext`), upload `If-Match` → 412, commit-time re-check (data-model.md "Committing a write": two uploads with the same `If-Match`, and two `conflict=fail` uploads of one new name, each with its body held open until both requests have passed the early check → exactly one lands, the other gets 412 or 409; two concurrent `keep_both` uploads get different names), a name breaking a data-model.md Entry.name rule (a 256-byte segment, `..`, NUL in a JSON path) → 400 `invalid_path` with a message naming the rule (spec edge case "Unusual file names"), ZIP archive round-trip, 401 when signed out, `.html` download carrying `attachment` + `nosniff` + `CSP: sandbox`, a file created directly on disk appearing in the listing, Unicode/emoji name round-trip, and a 10,000-entry folder listing in < 2 s server time (SC-004)
- [X] T036 [P] [US1] Write `crates/rustycloud/tests/api_trash.rs` covering FR-007 and the trash edge cases: delete → trash entry; restore to the original path; restore into a taken path → `name (restored).ext`; restore recreating missing parents; permanent delete; empty trash; purge after the 30-day retention (advance the `Clock` past 30 days; nothing is purged before that); trashed bytes still counted in `/me` `used_bytes`; a trashed item sits on disk at `trash/<id>/<original name>`; a user at their storage limit can still restore (restore never checks quota)
- [X] T037 [P] [US1] Write `crates/rustycloud/tests/security_isolation.rs` (single-user part): `..`, `%2e%2e`, `%2f` and absolute-path variants in `/tree`, `/content`, `/move`, `/copy`, `/archive`; a symlink inside `files/` that points outside is not listed and returns 403/404; each rejection logs `security.path_rejected`
- [X] T038 [US1] Write the interrupted-upload and disk-full tests in `crates/rustycloud/tests/api_files.rs` (a separate section from T035; land T035 first): a client aborting mid-body leaves no file at the target and no `.part` after `cleanup_stale_uploads`, and an existing file of that name stays unchanged. Also a unit test in `crates/rustycloud-core/src/storage/upload.rs` that injects an ENOSPC write error and asserts `insufficient_storage` with no partial file. Also an `#[ignore]` large-file test whose name starts with `large_file_`, so quickstart.md §7 and T080 select it (FR-005, needs about 10 GB free disk): a 10 GB `PUT /content`, a `Range` GET of its last bytes, and an `/archive` download containing it (ZIP64)

### Implementation for User Story 1

- [X] T039 [US1] Implement the trash in `crates/rustycloud-core/src/trash.rs`: `trash(path)` (insert row, create `trash/<id>/`, then one rename of the item into `trash/<id>/<original name>`, removing the folder and row if that fails), `restore` (quota-neutral, never refused for quota; the destination check and rename run under the user's commit lock, T015), `delete`, `empty`, `purge(retention, now)` (the caller passes the `Clock` time, T022) and startup `reconcile`, per data-model.md TrashEntry.id, TrashEntry.original_path, TrashEntry.kind, TrashEntry.size_bytes and TrashEntry.deleted_at, keeping usage counters in sync (research R5)
- [X] T040 [US1] Implement uploads in `crates/rustycloud-core/src/storage/upload.rs`: a streaming writer into `uploads/<uuid>.part`, quota reservation before and during the write (T021; when replacing a file only the size difference counts), `.part` removal on drop or error, ENOSPC → `insufficient_storage`, and `cleanup_stale_uploads(older_than = 24h)` (data-model.md On-disk layout). `commit(target, precondition, mtime)` follows data-model.md "Committing a write": the optional mtime and fsync outside the lock, then under the user's commit lock (T015) re-stat the target and check the precondition (`Any`, `Exists`, `Absent`, `Etag(tag)` against data-model.md Entry.etag, or `KeepBoth`, which picks the free name there), rename, and return the committed `Entry` from a stat taken under the lock. A replaced file's old content is not kept (data-model.md "Replacing an existing item"). Unit tests: two writers committing concurrently with the same `Etag`, or both `Absent`, → exactly one succeeds and the other's `.part` is removed
- [X] T041 [US1] Implement file operations in `crates/rustycloud-core/src/storage/ops.rs`: `list` (skips and logs escaping symlinks), `stat`, `mkdir`, `move`, `copy` (recursive, reserving quota per file via T021), with conflict policies `fail | replace | keep_both`. `keep_both` derives names per data-model.md Entry.name (`name (1).ext`, `name (2).ext`, ...) and `replace` sends the existing destination to trash first (T039), per data-model.md "Replacing an existing item". The destination check, the trashing of a replaced destination and the final rename run under the user's commit lock (T015), and `copy` writes each file through the upload writer's `commit()` (T040)
- [X] T042 [P] [US1] Implement streaming ZIP in `crates/rustycloud-core/src/storage/archive.rs`: async_zip Stored entries with automatic ZIP64, walking the selected items through the user's `Dir` handle and writing into an async pipe the HTTP layer streams (research R11)
- [X] T043 [US1] Implement file endpoints in `crates/rustycloud/src/http/api/files.rs` per contracts/openapi.yaml: `GET /tree/{path}`, `GET /content/{path}` (single Range, `ETag`, `Content-Disposition: attachment`, `nosniff`, `CSP: sandbox`), `PUT /content/{path}` (streamed body; `conflict` and `If-Match` checked before the body is read so the request fails fast, then passed to `commit()` (T040) as its precondition, which decides; the response Entry and `ETag` come from `commit()`; `DefaultBodyLimit::disable()`, no timeout), `POST /folders`, `/move`, `/copy`, `/delete` (per-item results), `GET /archive`
- [X] T044 [US1] Implement trash endpoints in `crates/rustycloud/src/http/api/trash.rs` per contracts/openapi.yaml (`GET`/`DELETE /trash`, `DELETE /trash/{id}`, `POST /trash/{id}/restore`), with `expires_at` = `deleted_at` + 30 days (data-model.md TrashEntry)
- [X] T045 [US1] Register the US1 jobs in `crates/rustycloud/src/tasks.rs` and in `AppState::prepare` (T022, startup step 3): trash reconcile and stale `.part` cleanup at startup, hourly trash purge. Run until T035–T038 pass
- [X] T046 [US1] Write component tests `frontend/tests/FileList.test.tsx`, `frontend/tests/ConflictDialog.test.tsx` and `frontend/tests/UploadQueue.test.tsx`: sort by name, size and modified (FR-009); conflict choice buttons; progress and error states. Write them first and see them fail before T047–T049
- [X] T047 [P] [US1] Implement `frontend/src/components/FileList.tsx`: virtualized rows with @tanstack/react-virtual (SC-004), columns name/size/modified with sortable headers (FR-009), multi-select, keyboard navigation, and a shadcn/ui ContextMenu (rename, move, copy, delete, download)
- [X] T048 [P] [US1] Implement `frontend/src/components/Breadcrumbs.tsx` and `frontend/src/components/ConflictDialog.tsx` (replace / keep both / skip, with "apply to all" for batches, FR-008) using the shadcn/ui Breadcrumb and Dialog components
- [X] T049 [P] [US1] Implement `frontend/src/components/UploadQueue.tsx` and `frontend/src/components/DropZone.tsx`: XHR `PUT /content` uploads with per-file progress (shadcn/ui Progress), folder uploads via `webkitdirectory` and drag-and-drop directory entries (relative paths), a check of each name against the loaded folder listing before its PUT starts, so ConflictDialog asks before any bytes are sent (a 409 from a concurrent change opens the same dialog, then retries), and messages for `quota_exceeded` and `insufficient_storage`
- [X] T050 [US1] Implement `frontend/src/pages/Files.tsx`: route-driven folder path, toolbar actions with shadcn/ui Button and DropdownMenu (new folder, upload, rename, move, copy, delete → trash, download, download as ZIP via `/archive`), and refresh after mutations
- [X] T051 [US1] Implement `frontend/src/pages/Trash.tsx`: list with original path, size, deleted and expires dates; restore, delete permanently, and empty trash with confirmation

**Checkpoint**: quickstart.md §3 passes end to end. The MVP is usable as a private, single-account cloud drive.

---

## Phase 4: User Story 2 - Use my files from the apps I already have (Priority: P2)

**Goal**: Standard WebDAV clients (file managers, mobile apps, sync tools) work with per-device app passwords

**Independent Test**: quickstart.md §4. Create an app password, connect a desktop file manager and rclone, make changes on both sides, check a stale `If-Match` PUT gets 412, revoke the password, and run litmus.

### Tests for User Story 2 ⚠️ (write first, see them fail)

- [ ] T052 [P] [US2] Write `crates/rustycloud/tests/api_app_passwords.rs`: create returns the secret once in the `xxxxx-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx` format; list never includes secrets; name validation; revoke → 404 on repeat; `last_used_at` set after WebDAV use (FR-011)
- [ ] T053 [P] [US2] Write `crates/rustycloud/tests/dav_basic.rs` covering Story 2 scenarios 1, 2 and 4 and contracts/webdav.md: Basic auth with an app password; main password → 401 with `WWW-Authenticate`; revoked or disabled credentials → 401; repeated failures → 429, while a second valid app password from the same IP and web sign-in keep working (Story 2 scenario 4, research R7); `OPTIONS` advertises `DAV: 1, 2`; `PROPFIND` depth 0/1 with quota props, and `Depth: infinity` → 403; `PUT`/`GET` (Range, `nosniff`, `CSP: sandbox`), `MKCOL`, `COPY`, `MOVE` with `Overwrite`, `LOCK`/`UNLOCK`; partial PUT → 501; `X-OC-Mtime`; a change via WebDAV visible in `/api/v1/tree` and vice versa
- [ ] T054 [P] [US2] Write `crates/rustycloud/tests/dav_conflicts.rs`: `PUT` with a stale `If-Match` → 412 and the newer content survives (FR-012); `If-None-Match: *` on an existing file → 412; two PUTs with the same `If-Match`, each with its body held open until both have passed dav-server's precondition check → one 2xx and one 412 (research R1.8); two same-size PUTs in quick succession with the same `X-OC-Mtime` get different ETags (research R1.4); SC-008 stress with two clients × 100 conflicting `If-Match` PUTs, each client using the `ETag` from its last response: every write either lands or gets 412, and no version is lost (ordered by commit, each successful PUT's `If-Match` is the `ETag` returned by the previous successful PUT)
- [ ] T055 [P] [US2] Write `crates/rustycloud/tests/dav_delete_trash.rs`: `DELETE` of a folder with 1,000 files creates exactly **one** trash entry (research R1.3); a locked resource → 423 without the lock token and 204 with it; a deleted file is restorable through `/api/v1/trash`; interrupting a WebDAV PUT leaves no partial file; an `#[ignore]` test named `large_file_*` doing a 10 GB WebDAV `PUT`/`GET` round trip (FR-005)

### Implementation for User Story 2

- [ ] T056 [US2] Implement app passwords in `crates/rustycloud-core/src/auth/app_passwords.rs`: create (returns the secret once), list, revoke, and `verify(username, secret)` (hash lookup, the row's user must match `username` and be enabled), per data-model.md AppPassword.name, AppPassword.token_hash and AppPassword.last_used_at (written at most every 5 minutes)
- [ ] T057 [US2] Implement app-password endpoints in `crates/rustycloud/src/http/api/app_passwords.rs` (`GET`/`POST /me/app-passwords`, `DELETE /me/app-passwords/{id}`) per contracts/openapi.yaml, and mount them in `crates/rustycloud/src/lib.rs`
- [ ] T058 [US2] Implement WebDAV Basic auth in `crates/rustycloud/src/http/dav/auth.rs`: parse credentials, verify the app password first (T056) so valid credentials always pass, reject anything else including the main password, count failures in the WebDAV limiter (T017) and answer `429` + `Retry-After` once it is exceeded, log `auth.failed` with interface `webdav`, and send a challenge of `401` + `WWW-Authenticate: Basic realm="rustycloud", charset="UTF-8"`
- [ ] T059 [US2] Implement the atomic `DavFile` in `crates/rustycloud/src/http/dav/file.rs` on top of the upload writer (T040), per research R1.8: the commit precondition comes from the open options (`If-Match: *` → `Exists`, `If-None-Match: *` → `Absent`) or from `DavCtx.if_match`, otherwise `Any`. `flush()` calls `commit()` with it and with `DavCtx.oc_mtime`. On success it records the committed ETag in `DavCtx`; when the re-check fails it records the failure in `DavCtx` and returns an error. An overwritten file's old content is not kept (data-model.md "Replacing an existing item"). Discard on drop, quota errors → `FsError::InsufficientStorage`, and reads via the user's `Dir` handle (research R1.1)
- [ ] T060 [US2] Implement `GuardedFileSystem<DavCtx>` in `crates/rustycloud/src/http/dav/fs.rs` over the storage core, where `DavCtx` is the per-request value (the `AuthUser`, plus `if_match`, `oc_mtime` and the commit outcome for PUT, research R1.8): `open` (non-truncating write → `FsError::NotImplemented`, i.e. 501), `read_dir` (skips escaping symlinks), `metadata`/`symlink_metadata` returning our `DavMetaData`, whose `etag()` is the T019 function, `create_dir`, `remove_file`/`remove_dir` (→ trash, T039), `rename` and `copy` (quota) with replaced destinations sent to trash per data-model.md "Replacing an existing item", `get_quota`, `set_modified` (a no-op for the path this request's PUT just committed with `X-OC-Mtime`), and `have_props = false`
- [ ] T061 [US2] Implement the lock-aware `DELETE` handler in `crates/rustycloud/src/http/dav/delete.rs`: discover locks on the target and its descendants in the shared `MemLs` and answer 423 unless the `If:` header carries the token, then trash the whole item in one rename and return 204 (contracts/webdav.md)
- [ ] T062 [US2] Mount WebDAV in `crates/rustycloud/src/http/dav/mod.rs` and `crates/rustycloud/src/lib.rs`: routes `/dav`, `/dav/`, `/dav/{*path}`, with `DELETE` → T061 and everything else → `DavHandler::handle_guarded` with a per-request `DavCtx` (strip_prefix `/dav`, shared `MemLs`, autoindex off, `Depth: infinity` disabled), `nosniff` + `CSP: sandbox` on responses, and `DefaultBodyLimit::disable()`. For `PUT`, copy `If-Match` and `X-OC-Mtime` into `DavCtx`, then answer `412` when `DavCtx` records a failed commit re-check, and set the response `ETag` to the committed one (research R1.8). Run until T052–T055 pass
- [ ] T063 [P] [US2] Write the component test `frontend/tests/AppPasswords.test.tsx` first and see it fail, then implement the app-password section of `frontend/src/pages/Settings.tsx`: create dialog showing the secret once with a copy button and the WebDAV URL (`<origin>/dav/`) plus the username; list with last used; revoke with confirmation
- [ ] T064 [US2] Add `scripts/litmus.sh`: start a dev server with a temp data_dir, create user `litmus` with an app password through the API, run litmus suites `basic copymove http locks props` against `/dav/`, and fail unless the first four pass 100% (only dead-property failures are allowed in `props`). Fix any non-conformance found (contracts/webdav.md "Conformance")

**Checkpoint**: quickstart.md §4 passes. Files are reachable from Finder, Explorer, GNOME/KDE, mobile WebDAV apps and rclone.

---

## Phase 5: User Story 3 - Run rustycloud for my household or small team (Priority: P3)

**Goal**: The administrator manages several accounts with storage limits, and users are strictly isolated

**Independent Test**: quickstart.md §5. Create two accounts with a limit, prove isolation through every interface, hit the limit, disable, reset and delete accounts, and confirm the last admin is protected.

### Tests for User Story 3 ⚠️ (write first, see them fail)

- [ ] T065 [P] [US3] Write `crates/rustycloud/tests/api_admin.rs` covering Story 3 scenarios 1–5 and FR-013–FR-016: only admins reach `/admin/*` (403 otherwise); create user with validation; list with `used_bytes`; quota → 413 `quota_exceeded` with "X of Y used" while existing files stay untouched; disable → web session and WebDAV both 401 immediately and files remain on disk; re-enable; admin password reset ends the user's sessions; delete requires `confirm_username`, removes `users/<name>/` and leaves no session, app-password or trash rows; the last enabled admin cannot be disabled, demoted or deleted (`last_admin`)
- [ ] T066 [P] [US3] Write `crates/rustycloud/tests/api_account.rs`: `PUT /me/password` with the wrong current password → 403; success ends the user's other sessions and keeps the current one; new password length rules
- [ ] T067 [US3] Extend `crates/rustycloud/tests/security_isolation.rs` (after T037) with cross-user cases for SC-009 and FR-017: as `bob`, every API and WebDAV route aimed at `alice`'s files (encoded traversal, absolute paths, `/dav/../alice`, a symlink inside bob's tree pointing into alice's) fails and logs `security.path_rejected`; an admin cannot read other users' files; `/dav/` with bob's app password never lists alice's names

### Implementation for User Story 3

- [ ] T068 [US3] Extend `crates/rustycloud-core/src/users.rs` with admin operations: set enabled, role and quota (data-model.md User.enabled, User.role, User.quota_bytes); reset password (ends all sessions via T016); delete (deletes rows via cascade and the user's directory tree); and the last-enabled-admin invariant enforced in one transaction, following the state transitions in data-model.md User
- [ ] T069 [US3] Implement admin endpoints in `crates/rustycloud/src/http/api/admin.rs` per contracts/openapi.yaml (`GET`/`POST /admin/users`, `PATCH`/`DELETE /admin/users/{id}`, `POST /admin/users/{id}/password`) using the `AdminUser` extractor (T028), and mount them in `crates/rustycloud/src/lib.rs`
- [ ] T070 [US3] Add `PUT /me/password` to `crates/rustycloud/src/http/api/me.rs` (verify current password, Argon2id hash, end the other sessions)
- [ ] T071 [US3] Confirm the quota path end to end in `crates/rustycloud-core/src/quota.rs`, `crates/rustycloud-core/src/storage/{ops,upload}.rs`, `crates/rustycloud-core/src/trash.rs` and `crates/rustycloud/src/http/dav/fs.rs`: the upload and copy paths (T040, T041, T059) honor data-model.md User.quota_bytes, restore (T039) never checks it, and `/me` plus the WebDAV quota props report the same `used_bytes`. Fix any gaps until T065–T067 pass
- [ ] T072 [P] [US3] Write the component test `frontend/tests/Admin.test.tsx` first and see it fail, then implement `frontend/src/pages/Admin.tsx`: user table (username, role, enabled, usage vs limit), create-user dialog, edit limit, disable/enable, reset password, delete with type-the-username confirmation, and `last_admin` errors shown inline. Visible only to admins
- [ ] T073 [P] [US3] Implement `frontend/src/components/UsageMeter.tsx` in the sidebar (used vs limit from `/me`) and the change-password section of `frontend/src/pages/Settings.tsx`

**Checkpoint**: quickstart.md §5 passes. All three stories work together and each still works on its own.

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: Operations requirements, distribution, documentation and final validation

- [ ] T074 [P] Implement `export` in `crates/rustycloud-core/src/export.rs` and the `export [--output] [--include-credentials]` subcommand in `crates/rustycloud/src/main.rs`, producing contracts/export.schema.json v1 (FR-022). Test in `crates/rustycloud/tests/ops_export.rs`: validates against the schema, contains no app-password hashes ever, and includes `password_hash` only with `--include-credentials`
- [ ] T075 Implement `admin reset-password <USERNAME> [--password-stdin]` in `crates/rustycloud/src/main.rs` (works while the server runs, ends sessions). Test in `crates/rustycloud/tests/ops_export.rs`
- [ ] T076 [P] Add `crates/rustycloud/tests/security_logs.rs`: start with no users (so the setup token is generated) and drive setup, login failures, WebDAV Basic auth, app-password creation and uploads while capturing logs from `AppState::prepare` onward, and assert that no password, app-password, session token, setup token, `Authorization` value or file content appears (FR-020)
- [ ] T077 Add `packages.default` to `flake.nix`: frontend via `buildNpmPackage` (with `npmDepsHash`), server via `rustPlatform.buildRustPackage` embedding `frontend/dist`, plus static musl outputs `packages.x86_64-linux-musl` and `packages.aarch64-linux-musl` via `pkgsCross` (research R16). Verify `nix build` produces one self-contained binary
- [ ] T078 [P] Write `docs/install.md` and `docs/examples/{rustycloud.service,Caddyfile,rustycloud.toml}`: release binary install, a hardened systemd unit (`DynamicUser`, `StateDirectory`, `ProtectSystem=strict`), first-run setup with the token from `sudo cat /var/lib/rustycloud/setup-token`, and a Caddy reverse proxy with automatic HTTPS and `trusted_proxies` (SC-001)
- [ ] T079 [P] Write the repository `README.md`: what rustycloud is, its scope (files only in v1), a quickstart, client setup for WebDAV with app passwords, and links to docs/ and specs/
- [ ] T080 Run the performance checks from quickstart.md §7 (SC-003, SC-004, SC-005, and idle RSS < 64 MB) and the FR-005 large-file tests (`cargo test -- --ignored large_file`, about 10 GB free disk), and record the results and hardware in `specs/001-personal-cloud-mvp/perf-results.md`. Fix regressions before merge
- [ ] T081 Run all quality gates (`cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, `cargo deny check`, `npm --prefix frontend run lint`, `npm --prefix frontend test`, `scripts/litmus.sh`) and the full quickstart.md walkthrough, including SC-002 with a first-time user and SC-006 with three real clients

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: no dependencies
- **Foundational (Phase 2)**: depends on Setup, and **blocks all user stories**
- **US1 (Phase 3)**: depends on Foundational
- **US2 (Phase 4)**: depends on Foundational, and reuses the US1 storage core (T039–T041: trash, upload writer, ops)
- **US3 (Phase 5)**: depends on Foundational. Its tests exercise the US1 API and US2 WebDAV surfaces, so run it after them for full coverage. Its core (T068–T070) can be built in parallel with US1/US2
- **Polish (Phase 6)**: after the desired stories are complete

### User Story Dependencies

```text
Setup ─▶ Foundational ─┬─▶ US1 (P1, MVP) ─┬─▶ US2 (P2)
                       │                  └─▶ US3 (P3, isolation tests also touch US2)
                       └─▶ US3 core (T068–T070) can start early
```

- **US1**: independent once Foundational is done
- **US2**: needs the US1 storage core (`ops.rs`, `upload.rs`, `trash.rs`), not the US1 UI
- **US3**: account management is independent. The quota and isolation tests cover US1 and US2 routes

### Within Each User Story

- Tests are written first and must fail (Principle V)
- Core (`rustycloud-core`) before HTTP (`rustycloud/src/http`) before UI (`frontend/`)
- A story is done when its tests and its quickstart.md section pass

### Parallel Opportunities

- Phase 1: T004, T005, T006 and T008 together after T001–T003, then T007 (needs T006's `package.json`)
- Phase 2: T009, T012, T013, T014, T017, T019, T020 together (separate files), and T016 once the T010–T011 tables exist. T023, T025, T031 and T032–T034 together once T022 exists. T024 → T026 → T027 (see it fail) → T028 → T029 in order
- US1: tests T035–T037 together (T038 follows T035 in the same file). T042 alongside T039–T041. Frontend T046 first, then T047–T049, alongside the backend tasks
- US2: tests T052–T055 together. T063 (UI) alongside T056–T062
- US3: T065 and T066 together. T072 and T073 alongside T068–T070
- Polish: T074, T076, T078, T079 together (T075 follows T074: both edit `main.rs` and `ops_export.rs`)

---

## Parallel Example: User Story 1

```bash
# Tests first (different files):
Task: "T035 Write crates/rustycloud/tests/api_files.rs (Story 1 scenarios, FR-002–FR-009, SC-004)"
Task: "T036 Write crates/rustycloud/tests/api_trash.rs (FR-007, trash edge cases)"
Task: "T037 Write crates/rustycloud/tests/security_isolation.rs (traversal and symlinks)"

# Then backend core and UI in parallel:
Task: "T042 Implement streaming ZIP in crates/rustycloud-core/src/storage/archive.rs"
Task: "T047 Implement frontend/src/components/FileList.tsx (virtualized)"
Task: "T048 Implement Breadcrumbs.tsx and ConflictDialog.tsx"
Task: "T049 Implement UploadQueue.tsx and DropZone.tsx"
```

## Parallel Example: User Story 2

```bash
Task: "T052 Write crates/rustycloud/tests/api_app_passwords.rs"
Task: "T053 Write crates/rustycloud/tests/dav_basic.rs"
Task: "T054 Write crates/rustycloud/tests/dav_conflicts.rs"
Task: "T055 Write crates/rustycloud/tests/dav_delete_trash.rs"
Task: "T063 Implement the app-password section of frontend/src/pages/Settings.tsx"
```

## Parallel Example: User Story 3

```bash
Task: "T065 Write crates/rustycloud/tests/api_admin.rs"
Task: "T066 Write crates/rustycloud/tests/api_account.rs"
Task: "T072 Implement frontend/src/pages/Admin.tsx"
Task: "T073 Implement UsageMeter.tsx and the change-password section"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1: Setup
2. Phase 2: Foundational (blocks everything)
3. Phase 3: US1
4. **STOP and VALIDATE**: quickstart.md §3. The result is a working private cloud drive for one account.

### Incremental Delivery

1. Setup + Foundational → sign in works
2. + US1 → browser file management with trash (MVP)
3. + US2 → desktop, mobile and sync clients via WebDAV
4. + US3 → household or team accounts, limits, isolation guarantees
5. Polish → export, recovery CLI, packaging, docs, performance sign-off

Each increment keeps the earlier stories' tests green.

---

## Notes

- [P] = different files and no dependency on an unfinished task
- Commit after each task or logical group, using Conventional Commits (constitution workflow)
- Run `cargo clippy --all-targets -- -D warnings` and `cargo test` before each commit
- Any new dependency beyond plan.md's Dependency budget needs a Complexity Tracking entry (Principle I)

# Research: Personal Cloud MVP

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md) | **Date**: 2026-12-08

Crate versions were checked against crates.io on 2026-12-08. dav-server, cap-std and async_zip
behavior was verified by reading their published source.

## R1. WebDAV implementation

- **Decision**: `dav-server` 0.12 mounted in axum at `/dav/`, with our own filesystem
  implementing its `GuardedFileSystem<DavCtx>` trait. The request handler passes a per-request
  `DavCtx` (the authenticated user, plus the PUT preconditions of finding 8) via
  `DavHandler::handle_guarded(req, principal, ctx)`, so one filesystem instance serves every
  user and each call knows whose files it touches.
- **Rationale**: dav-server is the maintained fork of `webdav-handler`, ships an axum example,
  and already implements PROPFIND/PROPPATCH, COPY/MOVE, LOCK/UNLOCK, `If-Match`/`If-None-Match`
  and the `If:` header (412 on stale writes; with the commit-time re-check of finding 8 this
  satisfies FR-012), Range GETs, `X-OC-Mtime`, Win32
  timestamp properties, and RFC 4331 quota properties. It also has optional CalDAV/CardDAV
  features that a future calendar and contacts spec can use. A custom
  `GuardedFileSystem` keeps path safety, quota and trash in our storage core (R3) instead of
  inside `LocalFs`.
- **Alternatives considered**: `dav-server`'s built-in `LocalFs` (no quota, no trash, path
  handling we don't control); writing WebDAV from scratch (large protocol surface, violates
  Principle I); nginx/Apache WebDAV in front (an external service, violates Principle II).

**Findings that shape the design** (from the 0.12.0 source):

1. **PUT writes in place.** `handle_put` opens the target with `truncate`, streams the body
   through `DavFile::write_bytes` and then calls `flush()`. Our `DavFile` writes to a temp file
   in `users/<u>/uploads/` and atomically renames it over the target in `flush()`. If the body
   stream errors (dropped connection), `flush()` is never called and `Drop` removes the temp
   file. This satisfies the "interrupted upload" edge case.
2. **Partial PUT** (`Content-Range` / `X-Update-Range`) opens without truncate. v1 rejects
   non-truncating write opens with `501 Not Implemented`. Few mainstream clients use it.
3. **DELETE of a folder recurses file by file** (`handle_delete::delete_items`). Routing that
   through `remove_file` would scatter a folder across thousands of trash entries. **Decision**:
   axum handles `DELETE` on `/dav/*` itself. It checks locks against the same shared `MemLs`,
   then moves the whole item to trash in one rename (R5), and returns `204`. All other methods
   go to dav-server.
4. **ETag**: dav-server's default `DavMetaData::etag` is `<len hex>-<mtime µs hex>`. Two
   same-size writes within the timestamp granularity, or a client setting the mtime with
   `X-OC-Mtime`, would give different content the same ETag, so a stale `If-Match` would pass.
   **Decision**: our `DavMetaData` implements `etag()` with the storage core's single ETag
   function, which the web API also uses: `<ino hex>-<len hex>-<ctime ns hex>` (data-model.md
   Entry.etag). Every rustycloud write renames a new file into place, so the inode changes, and
   no client can set ctime. Commits to a path are serialized (finding 8), so a version never
   shares its inode with the version it replaces. Matching an older version would also need the
   same size and the same ctime. The ETag is still derived from on-disk metadata, so it changes
   for files edited outside rustycloud, too.
5. **Locking**: `MemLs` (in-memory, real lock semantics). macOS Finder and Windows Explorer need
   class-2 locking to mount read-write. Locks are lost on restart, which is acceptable.
6. **Dead properties**: our filesystem returns `have_props = false`, so PROPPATCH of arbitrary
   properties gets `403` per property. dav-server applies Win32 timestamp properties via
   `set_modified` regardless. Storing dead properties (e.g. in xattrs) is deferred.
7. **Depth: infinity** PROPFIND stays disabled (dav-server default) to avoid expensive full-tree
   scans.
8. **PUT preconditions are checked before the body is read.** `handle_put` evaluates
   `If-Match` / `If-None-Match`, opens the file, streams the body and only then calls `flush()`.
   Two PUTs carrying the same `If-Match` would both pass, and the later rename would silently
   replace the earlier write (FR-012, SC-008). **Decision**: the commit re-checks the
   precondition under the user's commit lock, just before the rename (data-model.md "Committing
   a write"). The `/dav` handler copies the request's `If-Match` and `X-OC-Mtime` into `DavCtx`.
   `If-Match: *` and `If-None-Match: *` arrive as open options. When the re-check fails,
   `flush()` fails. dav-server maps file-system errors to `405` or `500`, so `DavFile` records the
   failure in `DavCtx` and the handler answers `412`. dav-server also applies `X-OC-Mtime` and
   reads the response `ETag` by path after `flush()`, where a concurrent commit could slip in.
   So `DavFile` sets the mtime on the temp file before the rename, `set_modified` skips the path
   this request just committed, and the handler sets the response `ETag` to the committed
   version's.

## R2. HTTP stack and middleware

- **Decision**: axum 0.8 on tokio 1.x. Middleware from tower-http 0.7: `TraceLayer` (configured
  to log method, path, status and latency only, never headers or bodies), `SetRequestId`/
  `PropagateRequestId`, `SetResponseHeader` for security headers, and `CompressionLayer` on
  JSON/static routes only. `DefaultBodyLimit::disable()` on upload and `/dav` routes. No request
  timeout on transfer routes.
- **Rationale**: Mandated by the constitution (Backend framework constraint). tower-http covers
  every generic concern, so only domain logic is custom.
- **Alternatives considered**: none. The framework is fixed by the constitution.

## R3. Filesystem confinement (path traversal and symlinks)

- **Decision**: All user-file access goes through `cap-std` 4.x `Dir` handles opened on each
  user's `files/`, `trash/` and `uploads/` directories. On Linux, cap-std resolves paths with
  `openat2(RESOLVE_BENEATH)` (with a manual fallback), so `..` and symlinks that escape the
  directory are refused by the kernel rather than by string checks. Blocking calls run in
  `tokio::task::spawn_blocking`, which is also what `tokio::fs` does internally.
- On top of that, a `UserPath` type validates every incoming path before use. It rejects empty
  segments, `.`, `..`, NUL, segments over 255 bytes and paths over 4096 bytes. It is the only
  type the storage API accepts.
- Symlinks that resolve inside the user's directory are followed. Those that escape are skipped
  in listings and refuse access, and the attempt is logged (spec edge case "Path manipulation").
- **Rationale**: Path traversal is the classic file-server vulnerability. Capability-based
  access makes the safe path the only path (Principle IV).
- **Alternatives considered**: `std::fs::canonicalize` plus a prefix check (TOCTOU races with
  symlinks); chroot or containers (OS-specific, not single-binary).

## R4. Metadata database

- **Decision**: SQLite through `sqlx` 0.9 (`sqlite`, `runtime-tokio`, `migrate`, `time`
  features), with `libsqlite3-sys` bundled. Migrations are embedded with `sqlx::migrate!()` and
  applied automatically at startup. WAL mode, `foreign_keys=ON`, a small pool (4 connections).
  Queries use `sqlx::query_as` (runtime-checked) to avoid a `DATABASE_URL`/offline-cache build
  dependency.
- **Rationale**: Embedded and zero-ops (Principle II), automatic migrations on upgrade, async
  API that fits axum.
- **Alternatives considered**: `rusqlite` (sync, needs a separate migration tool and blocking
  wrappers); PostgreSQL (external service, violates Principle II); a file-index table in the DB
  (rejected: the filesystem is the source of truth so changes on disk appear automatically. See
  data-model.md).

## R5. Trash design

- **Decision**: Deleting (web API or WebDAV) moves the item, file or whole folder, into
  `users/<u>/trash/<uuid>/<original name>` with one atomic `rename` on the same filesystem. A
  `trash_entries` row stores the original path, kind, size and deletion time. Order of
  operations: insert the row, create the empty folder `trash/<uuid>`, rename the item into it,
  and on failure remove the folder and the row. At startup a reconcile pass removes rows whose
  item is gone and logs orphans. A background task purges entries older than 30 days (FR-007)
  every hour. The period is fixed in v1 (spec Assumptions). Tests move time forward with the
  `Clock` instead of a setting.
- Restore moves the item back and removes the empty `trash/<uuid>` folder. If the original path
  is taken, it is restored as `name (restored).ext`. Missing parent folders are recreated.
  Restoring never changes quota usage, because trashed items are already counted (R12).
- An item replaced by a move or copy goes to the trash the same way. A file whose content is
  overwritten by an upload or a WebDAV `PUT` is not kept (data-model.md "Replacing an existing
  item").
- **Rationale**: One rename is atomic and O(1) even for huge folders. Trashed items stay plain
  files on disk under their original names (Principle III, SC-007).
- **Alternatives considered**: a per-file trash (WebDAV recursion problem, see R1 finding 3);
  versioned copies (out of scope).

## R6. Authentication, sessions and app passwords

- **User passwords**: `argon2` 0.6, Argon2id with the crate's default (OWASP) parameters, stored
  as PHC strings. Hashing runs in `spawn_blocking` behind a semaphore of 2 permits, which caps
  memory on 1 GB devices (SC-005). Minimum length 10, maximum 256, no composition rules (NIST
  SP 800-63B).
- **App passwords** (FR-011): 30 random characters from a 32-character alphabet (150 bits),
  shown once and formatted `xxxxx-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx`. Stored as **SHA-256** hashes,
  as constitution v1.0.1 (Principle IV) allows for server-generated secrets of ≥ 128 bits.
  WebDAV clients send Basic credentials on every request, so Argon2id per request would cost
  ~19 MiB and tens of milliseconds each time. Brute force is infeasible at 150 bits.
  `last_used_at` is updated at most once every 5 minutes.
- **WebDAV accepts app passwords only.** The main password is rejected, so it never gets stored
  in third-party clients.
- **Sessions**: our own `sessions` table (SHA-256 of a 256-bit random token). Cookie
  `rc_session` with `HttpOnly; SameSite=Lax; Path=/`. `Secure` is added automatically when the
  browser is on HTTPS: the `Origin` header of the sign-in or setup request is `https://…`
  (true behind any TLS reverse proxy, with no configuration), or `public_url` is `https://…`.
  On plain HTTP it is left off, because browsers drop `Secure` cookies there (except on
  `localhost`) and sign-in would fail. Constitution v1.0.2 (Principle IV) states this rule. The
  server also logs a WARN at startup when `public_url` is not `https`. 14-day sliding expiry.
  Password change, admin reset and disable delete the user's sessions (FR-015).
- **CSRF**: `SameSite=Lax` plus an `Origin`/`Sec-Fetch-Site` check that rejects cross-site
  state-changing `/api` requests.
- **Rationale**: Meets Principle IV while staying fast on low-power hardware.
- **Alternatives considered**: `tower-sessions` (no index from user to sessions, so FR-015 would
  need a custom store anyway; see Complexity Tracking); JWTs (cannot be revoked without a
  denylist).

## R7. Login throttling

- **Decision**: `governor` 0.10 keyed rate limiters for **failed** attempts, keyed by client IP
  only (the spec throttles "that source"): 10 failures per 15 minutes. Web sign-in and WebDAV
  use separate limiters.
- **Web sign-in** (`POST /session`): once an IP is over the limit, its further sign-in attempts
  get `429` with `Retry-After` before the password is checked.
- **WebDAV Basic auth**: the app password is checked first (one SHA-256 lookup), and valid
  credentials always succeed. Failures count toward the WebDAV limiter. Once an IP is over it,
  its further failures get `429` with `Retry-After` instead of `401`, so clients back off. This
  gives an attacker nothing: app passwords carry 150 bits, and the main password is never
  checked over WebDAV.
- No limiter is keyed by username, so a device with a revoked app password cannot lock its owner
  out of their other devices or the web UI (Story 2, scenario 4), and nobody can lock an account
  out from elsewhere. Each failure is logged as a structured `auth.failed` event with username,
  IP and interface, but never the password (FR-019, FR-020).
- Client IP comes from the socket, or from `X-Forwarded-For` only when the peer is in
  `trusted_proxies`. Behind a reverse proxy, `trusted_proxies` must be set, or every client
  shares the proxy's IP and its limit (docs/install.md).
- **Alternatives considered**: `tower_governor` (limits all requests, not just failures);
  database-backed counters (unnecessary writes); a per-username key (lets one failing device,
  or an attacker, lock a user out everywhere).

## R8. First-run setup (no default credentials)

- **Decision**: When the database has no users at startup, the server generates a one-time
  setup token (256 bits, base64url) and writes it to `<data_dir>/setup-token`. The file is
  created with mode `0600` and replaced on each start until setup completes. The log says only
  where the token is: `First-run setup: open <url>/setup and enter the token from
  <data_dir>/setup-token`. The setup page asks for the token in a form field and sends it in the
  `POST /setup` body, so it never appears in a URL. The server compares against its in-memory
  copy and deletes the file once the administrator exists (FR-014).
- **Rationale**: Someone who finds the server before its owner cannot claim it (Principle IV).
  Reading the token needs access to the data directory, which the owner already has. Logs often
  go to journald or a log collector that more people can read, and Principle IV forbids tokens
  in logs. Setup is still one browser step plus one `cat` (SC-001).
- **Alternatives considered**: open setup wizard (takeover risk); CLI-only setup (worse
  first-run experience); logging the setup URL with the token (a live credential in journald,
  against Principle IV); `?token=` in the setup URL (kept in browser history and request logs).

## R9. Web frontend

- **Decision**: React 19 + TypeScript 7 built with Vite, using shadcn/ui
  (https://github.com/shadcn-ui/ui, MIT) for app chrome (sidebar, toolbar, menus, dialogs,
  progress, search field). shadcn/ui is not a package dependency: its CLI copies component
  source into `frontend/src/components/ui/`, built on Radix UI primitives and styled with
  Tailwind CSS v4, so the code is ours to adapt. In-house components cover what shadcn/ui
  lacks: a file list virtualized with `@tanstack/react-virtual` (SC-004: 10k entries),
  an upload queue, drag-and-drop, breadcrumbs, and the replace/keep-both conflict dialog
  (FR-008). Routing via `react-router`. API types are generated from
  `contracts/openapi.yaml` with `openapi-typescript` (dev only). Uploads use `XMLHttpRequest`,
  because `fetch` has no upload progress events.
- **Embedding**: `rust-embed` 8.x bundles `frontend/dist` into the binary in release builds and
  reads from disk in debug builds. axum serves `/assets/*` with immutable caching and falls back
  to `index.html` for client routes.
- **Node.js 24** is needed only to build the frontend. It is added to the dev shell.
- **Rationale**: Constitution's Web frontend constraint. Virtualization is required to meet
  SC-004 in the browser.
- **Alternatives considered**: TanStack Query (not needed for a handful of screens, Principle I);
  a server-rendered UI (contradicts the constitution's frontend choice).

## R10. Web API shape

- **Decision**: A small JSON API under `/api/v1` for the web UI (contracts/openapi.yaml), backed
  by the same storage core as WebDAV. Browser downloads (files and zip archives) are plain `GET`s
  so the browser streams them to disk natively.
- **Rationale**: JSON listings are simpler and faster to render than parsing PROPFIND XML in the
  browser. Sharing one storage core keeps the two interfaces consistent.
- **Alternatives considered**: having the web UI speak WebDAV directly (XML parsing in the UI,
  awkward for trash and admin, which need JSON anyway).

## R11. Folder and multi-file downloads

- **Decision**: `async_zip` 0.0.19 (`tokio` feature) streaming writer, **Stored** (no
  compression), ZIP64 enabled automatically for entries or archives over 4 GiB (verified in
  `entry_stream.rs`). The response is streamed with no temp file and does not count toward
  quota.
- **Rationale**: Most large files (photos, video) are already compressed. Store mode keeps the
  CPU cost near zero on low-power devices.
- **Alternatives considered**: `zip` crate (sync, needs a blocking bridge); tar (less friendly
  on Windows and macOS).

## R12. Quota accounting

- **Decision**: An in-memory usage counter per user (files and trash), initialized by a
  background directory walk at startup, adjusted on each write, delete and purge, and rescanned
  every 6 hours to pick up changes made directly on disk. Writes check
  `used + incoming_len <= quota` before streaming (when Content-Length is known) and while
  streaming. Exceeding the limit aborts the write, discards the temp file and returns `507`
  (WebDAV) or `413` with `quota_exceeded` (web API) (FR-016). Restoring from trash never checks
  quota, because trashed bytes are already counted. When a write replaces an existing file,
  only the size difference counts.
- **Rationale**: Avoids walking the tree on every request. Periodic rescans keep the count honest
  without a file index.
- **Alternatives considered**: filesystem quotas (OS-specific setup, Principle II); a per-file
  size table (duplicates the filesystem).

## R13. Downloads and stored XSS

- **Decision**: Every file-content response (web API and WebDAV `GET`) carries
  `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`. The web API also adds
  `Content-Disposition: attachment`. SPA responses carry a strict CSP (`default-src 'self'`),
  `frame-ancestors 'none'` and `Referrer-Policy: no-referrer`.
- **Rationale**: Uploaded HTML or SVG served from the app's origin could otherwise run script
  with the user's session (Principle IV).

## R14. Configuration and CLI

- **Decision**: `figment` 0.10 merges defaults ← `rustycloud.toml` ← `RUSTYCLOUD_*` environment
  variables. `clap` 4 provides `serve` (default), `export`, and `admin reset-password` (recovery
  for a locked-out administrator). See contracts/cli-and-config.md.
- **Default listen address** `0.0.0.0:8080`, so LAN clients work out of the box. The server logs
  a prominent warning when `public_url` is not `https`. The setup token (R8) prevents takeover
  before the owner signs in.

## R15. Testing strategy

- **Rust unit tests**: path validation, trash bookkeeping, quota math, token and hash helpers.
- **Rust integration tests** (`crates/rustycloud/tests/`): start the full app in-process on
  `127.0.0.1:0` with a `tempfile` data directory and exercise it through `reqwest` 0.13. This
  includes WebDAV methods (`PROPFIND`, `MOVE`, ...) via `reqwest::Method::from_bytes`. Separate
  suites cover the API, WebDAV, security (traversal, isolation SC-009, auth bypass, rate
  limits), and conflicts (SC-008).
- **WebDAV conformance**: `litmus` 0.17 (in nixpkgs) runs the `basic copymove locks http`
  suites against a dev server. `props` dead-property failures are expected (R1 finding 6).
- **Frontend**: Vitest + Testing Library for components; `tsc --noEmit` for types.
- **Gates** (Principle V): `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`,
  `cargo test`, `cargo deny check`, plus `npm run lint && npm test` in `frontend/`.
- **Deferred**: browser end-to-end tests (Playwright). SC-002 is verified manually per
  quickstart.md.

## R16. Distribution

- **Decision**: The release artifact is one statically linked binary per target
  (`x86_64-unknown-linux-musl`, `aarch64-unknown-linux-musl`) with the frontend embedded.
  `flake.nix` gains `packages.default` (frontend via `buildNpmPackage`, server via
  `rustPlatform`), with musl cross builds through `pkgsCross`. The docs ship an example systemd
  unit and an example Caddy config for automatic HTTPS.
- **Rationale**: SC-001 (15-minute install) and Principle II (single executable).

## Deferred / known limitations (v1)

- Dead WebDAV properties (R1.6), partial PUT (R1.2), and `Depth: infinity` PROPFIND.
- Unicode normalization of file names (macOS clients may send NFD). Names are stored exactly as
  received, and two names that differ only in normalization are treated as different files.
- Built-in TLS. HTTPS goes through a reverse proxy (documented).

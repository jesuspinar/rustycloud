# Implementation Plan: Personal Cloud MVP

**Branch**: `001-personal-cloud-mvp` | **Date**: 2026-12-08 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/001-personal-cloud-mvp/spec.md`

## Summary

rustycloud v1 is a self-hosted file cloud: browser file management with a trash (P1), access from
existing desktop, mobile and sync clients over WebDAV with per-device app passwords (P2), and
administrator-managed accounts with storage limits (P3).

It ships as **one Rust executable** (axum on tokio) that embeds a React + shadcn/ui web UI and an
SQLite database. User files stay as **plain files on disk** under
`<data_dir>/users/<name>/files/`, and the filesystem is the source of truth. A single storage
core, with kernel-enforced directory confinement (cap-std), atomic temp-file writes, a
rename-based trash and quota accounting, backs both the JSON web API and the WebDAV endpoint
(dav-server with a custom filesystem). Details and alternatives are in
[research.md](./research.md).

## Technical Context

**Language/Version**: Rust 1.99 stable, edition 2024 (from the nixpkgs-unstable dev shell).
TypeScript 7 + React 19 for the web UI. Node.js 24 is used at build time only.

**Primary Dependencies**: axum 0.8, tokio 1.x, tower-http 0.7, dav-server 0.12, sqlx 0.9
(SQLite, bundled), cap-std 4, argon2 0.6, sha2 0.11, rand 0.10, governor 0.10, async_zip
0.0.19, rust-embed 8, figment 0.10, clap 4, tracing + tracing-subscriber, serde, time, uuid.
Frontend: shadcn/ui (Radix UI, Tailwind CSS v4), react-router, @tanstack/react-virtual, Vite. Versions checked on crates.io
2026-12-08.

**Storage**: Local filesystem for user files (plain files, data-model.md layout). Embedded SQLite
(`rustycloud.db`, WAL) for accounts, sessions, app passwords and trash bookkeeping. No file
index table.

**Testing**: `cargo test` (unit, plus in-process integration tests over HTTP with reqwest 0.13
and tempfile), litmus 0.17 for WebDAV conformance, Vitest + Testing Library for the frontend,
`cargo deny` for advisories.

**Target Platform**: Linux server on x86_64 and aarch64 (static musl release binaries), from
single-board computers and NAS boxes to small VPSes. Web UI targets current Firefox, Chrome and
Safari.

**Project Type**: Web service with an embedded single-page web app, packaged as one binary.

**Performance Goals**: 1 GB file transfer < 30 s on gigabit LAN (≥ ~35 MB/s sustained, SC-003).
10,000-entry folder renders < 2 s (SC-004). First-time core task < 2 min (SC-002).

**Constraints**: Must run on 1 GB RAM with 5 concurrent transferring users (SC-005). Idle RSS
< 64 MB. Streaming everywhere (no whole-file buffering). Files of 10 GB+ (FR-005). Single
executable, no external services (FR-021). No outbound network connections (FR-023).

**Scale/Scope**: 1–20 users per install, folders with tens of thousands of entries, about 7 UI
screens (setup, login, files, trash, settings/app passwords, admin users, not-found), 26 API
operations, one WebDAV endpoint.

All technical unknowns were resolved in [research.md](./research.md). No `NEEDS CLARIFICATION`
remains.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

Constitution v1.1.0. **Pre-research: PASS. Post-design re-check: PASS**, with the justified
complexity items listed in Complexity Tracking. No exceptions are recorded.

| Principle | Status | Evidence in this plan |
|---|---|---|
| **I. Simplicity Over Features** | PASS | Scope limited to the spec. No plugin system. Two crates. No file index: the filesystem is the source of truth. Dependencies each replace substantial hand-written code (see Dependency budget). Where a smaller crate or hand-written option exists (sqlx, figment, governor, clap), the choice is justified in Complexity Tracking, as are two deliberate custom components. |
| **II. Effortless Self-Hosting** | PASS | One static binary with the embedded frontend (rust-embed) and embedded SQLite. One TOML file plus env vars with working defaults. `sqlx::migrate!` applies migrations automatically at startup. Argon2 concurrency is capped and all I/O streams, for 1 GB devices. HTTPS via reverse proxy is recommended but **not required** to run. |
| **III. Data Ownership & Open Standards** | PASS | Files are plain files mirroring the user's view (`users/<u>/files/`). Trashed items stay plain files under their original names (`users/<u>/trash/<id>/<name>`). `rustycloud export` outputs documented JSON (contracts/export.schema.json). File access uses WebDAV (RFC 4918), with RFC 4331 quota properties. |
| **IV. Secure by Default** | PASS | All data endpoints require auth. Public endpoints are only sign-in, token-protected setup, static assets and `/healthz` (v1.0.1). Argon2id for user passwords. Sessions and 150-bit app passwords stored as SHA-256 hashes (v1.0.1). cap-std `openat2(RESOLVE_BENEATH)` confinement plus a validated `UserPath` type, with traversal tests. `#![forbid(unsafe_code)]` in both crates. `cargo deny` gate. Failed sign-in throttling per client IP. `HttpOnly` and `SameSite` cookies always, and `Secure` set automatically whenever the browser uses HTTPS, omitted only on plain HTTP (v1.0.2, research R6). Origin checks, CSP and `nosniff`. A setup token instead of default credentials, delivered in a `0600` file and never logged (research R8). Credential-free logs. All on by default. |
| **V. Test-First Quality Gates** | PASS | Acceptance scenarios map to integration test suites (Project Structure). Protocol behavior is tested through the running server (API and WebDAV) plus litmus. Gates: fmt, clippy `-D warnings`, test, deny, frontend lint and test. |
| Tech constraints | PASS | axum + tokio + tower-http. React + TS + shadcn/ui, embedded in the binary. Embedded DB. Linux x86_64 and aarch64. Structured `tracing` logs to stdout, no telemetry. |
| Workflow | PASS | Numbered branch, Spec Kit flow, Constitution Check present. |

Two Principle IV questions raised in the first draft of this plan (which endpoints may be
public, and hashing of server-generated secrets) were settled by constitution amendment v1.0.1.
A third, the `Secure` cookie flag on plain HTTP, was settled by v1.0.2: `Secure` is required
whenever the connection is HTTPS, and omitted only on plain HTTP, where browsers reject it.

## Project Structure

### Documentation (this feature)

```text
specs/001-personal-cloud-mvp/
├── spec.md
├── plan.md              # this file
├── research.md          # Phase 0: decisions R1–R16
├── data-model.md        # Phase 1: SQLite schema, disk layout, state transitions
├── quickstart.md        # Phase 1: build/run + validation of every story and SC
├── contracts/
│   ├── openapi.yaml     # web JSON API (/api/v1)
│   ├── webdav.md        # WebDAV behavior (/dav/)
│   ├── cli-and-config.md
│   └── export.schema.json
├── checklists/
│   └── requirements.md
└── tasks.md             # Phase 2 (/speckit-tasks; not created here)
```

### Source Code (repository root)

```text
Cargo.toml                      # workspace: members = crates/*
deny.toml                       # cargo-deny: advisories, licenses, bans
flake.nix                       # dev shell (+ nodejs_24, cargo-deny, litmus); later packages.default

crates/
├── rustycloud-core/            # domain logic, no HTTP
│   ├── migrations/             # sqlx migrations, embedded and auto-applied
│   └── src/
│       ├── lib.rs              # #![forbid(unsafe_code)]
│       ├── config.rs           # figment: defaults ← TOML ← RUSTYCLOUD_*
│       ├── db.rs               # pool, WAL, migrate
│       ├── users.rs            # accounts, roles, last-admin invariant
│       ├── auth/
│       │   ├── password.rs     # Argon2id + semaphore
│       │   ├── tokens.rs       # random secrets, SHA-256 hashing
│       │   ├── sessions.rs
│       │   ├── app_passwords.rs
│       │   ├── throttle.rs     # governor, failed attempts by client IP
│       │   └── setup.rs        # first-run token (0600 file, never logged)
│       ├── storage/
│       │   ├── path.rs         # UserPath validation
│       │   ├── dirs.rs         # cap-std Dir handles per user (files/trash/uploads)
│       │   ├── entry.rs        # Entry + ETag (one function for API and WebDAV)
│       │   ├── ops.rs          # list, stat, mkdir, move, copy (conflict policies)
│       │   ├── upload.rs       # temp-file writer, commit lock + re-check, atomic rename, quota
│       │   └── archive.rs      # streaming ZIP (async_zip)
│       ├── trash.rs            # trash, restore, purge, reconcile
│       ├── quota.rs            # usage counters, rescans
│       └── export.rs           # export.schema.json v1
└── rustycloud/                 # HTTP layer + thin binary
    ├── src/
    │   ├── main.rs             # clap: serve | export | admin reset-password
    │   ├── lib.rs              # #![forbid(unsafe_code)]; app(state) -> Router (used by tests)
    │   ├── state.rs
    │   ├── tasks.rs            # background: trash purge, session purge, usage rescan
    │   └── http/
    │       ├── middleware.rs   # auth extractors, origin/CSRF, client IP, security headers
    │       ├── error.rs        # Error codes → status (openapi.yaml)
    │       ├── health.rs
    │       ├── assets.rs       # rust-embed SPA + fallback
    │       ├── api/            # setup, session, me, files, trash, admin
    │       └── dav/
    │           ├── auth.rs     # Basic + app passwords
    │           ├── fs.rs       # GuardedFileSystem<DavCtx> over the storage core
    │           ├── file.rs     # DavFile: temp write, re-checked commit on flush
    │           └── delete.rs   # DELETE → trash, lock-aware
    └── tests/
        ├── common/mod.rs       # spawn app on 127.0.0.1:0 with a temp data_dir
        ├── api_setup_auth.rs   # FR-014, FR-018, FR-019
        ├── api_files.rs        # Story 1 scenarios, FR-002–FR-009
        ├── api_trash.rs        # FR-007
        ├── api_admin.rs        # Story 3, FR-013–FR-017
        ├── dav_basic.rs        # Story 2, FR-010, FR-011
        ├── dav_conflicts.rs    # FR-012, SC-008
        ├── dav_delete_trash.rs # R1.3
        ├── security_isolation.rs  # SC-009, traversal and symlinks
        └── ops_export.rs       # FR-022, CLI

frontend/
├── package.json                # react, react-dom, react-router, radix-ui, tailwindcss, @tanstack/react-virtual
├── components.json             # shadcn/ui CLI config
├── vite.config.ts              # dev proxy /api,/dav → :8080, @tailwindcss/vite
├── src/
│   ├── main.tsx, App.tsx       # routes
│   ├── index.css               # Tailwind entry + shadcn/ui theme variables
│   ├── lib/utils.ts            # cn() helper (clsx + tailwind-merge)
│   ├── api/                    # client.ts + schema.d.ts (openapi-typescript)
│   ├── pages/                  # Setup, Login, Files, Trash, Settings, Admin
│   └── components/
│       ├── ui/                 # shadcn/ui components (generated by its CLI, then owned)
│       └── …                   # FileList (virtualized), UploadQueue, DropZone,
│                               # Breadcrumbs, ConflictDialog, UsageMeter
└── tests/                      # Vitest + Testing Library

docs/
├── install.md                  # release binary, systemd, Caddy (SC-001)
└── examples/                   # rustycloud.service, Caddyfile, rustycloud.toml
```

**Structure Decision**: A two-crate Cargo workspace. `rustycloud-core` holds all domain logic
with no HTTP types, so it can be unit-tested in isolation. `rustycloud` holds the axum/dav-server
layer, a thin `main.rs`, and the integration tests that drive the real router over TCP. The web
UI lives in `frontend/` and is embedded at build time. This satisfies the constitution's "server
logic in library crates, thin binary" rule with the fewest crates.

### Dependency budget

Every runtime dependency and the code it saves us from writing:

| Dependency | Replaces |
|---|---|
| dav-server | an RFC 4918 implementation (PROPFIND/LOCK/COPY/MOVE/If-headers) |
| sqlx (sqlite, bundled) | DB driver, pooling, embedded migrations |
| cap-std | race-free directory confinement (openat2) |
| argon2, sha2, rand | cryptographic primitives (never hand-rolled) |
| governor | correct keyed rate-limiting algorithm (GCRA) |
| async_zip | streaming ZIP64 writer |
| rust-embed | build-time asset embedding with a dev-mode disk fallback |
| figment | layered config merging (file + env) with good error messages |
| clap | CLI parsing and help |
| radix-ui, tailwindcss, class-variance-authority, clsx, tailwind-merge, lucide-react | runtime deps of the shadcn/ui components (constitution): accessible primitives, styling, icons |
| react-router, @tanstack/react-virtual | routing, list virtualization for SC-004 |

## Complexity Tracking

| Violation / added complexity | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| Custom session store (one SQLite table, ~150 lines) instead of tower-sessions middleware (constitution prefers tower ecosystem) | FR-015 requires ending **all** sessions of a user on password reset or disable. That needs an index from user to sessions. | tower-sessions keys sessions by ID only, so we would still write a custom store plus a user index, and add a dependency on top. |
| Custom WebDAV `DELETE` handler in front of dav-server (needs its own lock check) | dav-server deletes folders file by file. FR-007 needs a folder to land in the trash as **one** recoverable item, atomically. | Routing deletes through the filesystem trait would scatter a folder into thousands of trash entries and leave partial deletes on errors. |
| `sqlx` (SQLite) instead of the smaller `rusqlite` | Async queries that fit axum, a connection pool, and migrations embedded with `sqlx::migrate!()` and applied at startup (Principle II). | rusqlite needs a `spawn_blocking` wrapper around every query, plus a pool crate and a migration crate: three dependencies instead of one (research R4). |
| `figment` instead of `toml` + `std::env` | Layered defaults ← TOML ← `RUSTYCLOUD_*` with `__` nesting, and errors that name the offending key and its source (contracts/cli-and-config.md, exit code 2). | Hand-written merging of nested env overrides with key-level error reporting is roughly 150 lines plus tests, and easy to get subtly wrong. |
| `governor` instead of a hand-written failure counter | Per-IP failure limits for web sign-in and WebDAV with a retry-after time (research R7). | A hand-written sliding window needs its own expiry, memory bound, pruning of idle keys and tests. governor provides these, tested, with one 64-bit cell per key and `retain_recent()` for pruning. |
| `clap` instead of `lexopt` or `pico-args` | Three subcommands with flags, generated `--help` and `--version`, and usage errors that exit with code 2. | The smaller parsers leave help text, usage errors and subcommand dispatch to hand-written code. |

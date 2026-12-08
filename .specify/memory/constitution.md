# rustycloud Constitution

## Core Principles

### I. Simplicity Over Features

rustycloud is a deliberately small alternative to Nextcloud. It does a few things well instead
of everything adequately.

- Every feature MUST trace back to a user need written in a spec; "Nextcloud has it" is not
  sufficient justification on its own.
- The core MUST NOT include a plugin system, app store, or extension runtime.
- New external dependencies (crates, services, runtimes) MUST be justified in the plan's
  Complexity Tracking table when a smaller option exists.
- When two designs meet the requirements, the one with fewer moving parts wins.

**Rationale**: Nextcloud's breadth is the source of its operational weight. Staying small keeps
rustycloud understandable, maintainable by a small team, and fast.

### II. Effortless Self-Hosting

A person with basic command-line skills MUST be able to install and run rustycloud on their own
hardware in under 15 minutes.

- rustycloud MUST ship as a single executable with no required external services. Any database
  or search index MUST be embedded by default.
- All configuration MUST fit in one config file and/or environment variables, with safe
  defaults so a first run works with no edits.
- The server MUST run comfortably on low-power hardware: a single-board computer or small NAS
  with 1 GB of RAM.
- Upgrades MUST apply data migrations automatically and MUST NOT require manual steps between
  consecutive releases.

**Rationale**: Self-hosting only protects people's data if it is easy enough that people
actually do it and keep doing it.

### III. Data Ownership & Open Standards

Users own their data, and it MUST stay usable without rustycloud.

- User files MUST be stored on disk as ordinary files in a directory tree that mirrors what the
  user sees. Proprietary blob stores and content-addressed layouts are forbidden for primary
  file storage.
- Metadata that rustycloud adds (shares, accounts, versions) MUST be exportable in a documented,
  open format.
- Where an open protocol exists for a capability (for example WebDAV for files, CalDAV/CardDAV
  for calendars and contacts), rustycloud MUST implement that standard so existing third-party
  clients work. Custom protocols are allowed only for features no standard covers.

**Rationale**: Lock-in is the problem self-hosting is meant to solve. Plain files and open
protocols make leaving rustycloud, or using it alongside other tools, painless.

### IV. Secure by Default (NON-NEGOTIABLE)

rustycloud stores private data and is often exposed to the internet. The default configuration
MUST be the secure one.

- Every endpoint that reads or changes user data MUST require authentication. The only public
  endpoints are explicitly public share links, health checks, the sign-in and first-run setup
  endpoints, and static frontend assets. Public endpoints MUST NOT expose user data, and
  first-run setup MUST be protected by a one-time secret.
- Passwords chosen by people MUST be hashed with a modern memory-hard algorithm (Argon2id or
  equivalent). Server-generated secrets with at least 128 bits of entropy (session tokens,
  app passwords, API tokens) MAY instead be stored as a fast cryptographic hash such as
  SHA-256, because brute force is already infeasible and they are verified on every request.
  Credentials, tokens and file contents MUST NEVER be written to logs.
- All user-supplied paths MUST be canonicalized and confined to the user's storage root. Path
  traversal MUST be covered by tests.
- Crates MUST declare `#![forbid(unsafe_code)]`. Any exception requires a written justification
  in the plan and a dedicated review.
- Dependencies MUST pass an advisory audit (e.g. `cargo deny check advisories`) before merge.
- Security-relevant defaults (rate limiting of logins, secure cookie flags, HTTPS guidance)
  MUST be on without configuration.

**Rationale**: A single breach of a personal cloud exposes someone's entire digital life.
Security cannot be an opt-in setting.

### V. Test-First Quality Gates

Behavior is defined by tests before it is defined by code.

- For each user story, acceptance tests derived from the spec's scenarios MUST be written and
  seen failing before the implementation is written.
- Protocol-facing behavior (HTTP API, WebDAV and similar) MUST be covered by integration tests
  that exercise the running server through its public interface.
- Bugs MUST be fixed by first adding a regression test that reproduces them.
- `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` and `cargo test` MUST pass
  before any change is merged.

**Rationale**: People trust rustycloud with irreplaceable files. Tests are how we keep that
trust as the code changes.

## Technology & Operational Constraints

- **Language**: Rust, stable toolchain, latest stable edition. The development environment is
  defined by the repository's `flake.nix` (`nix develop`).
- **Project layout**: A Cargo workspace. Server logic lives in library crates; the binary crate
  stays thin.
- **Backend framework**: axum (https://github.com/tokio-rs/axum) on the tokio async runtime,
  for both the web API and protocol endpoints such as WebDAV. Middleware SHOULD come from the
  tower / tower-http ecosystem rather than custom implementations.
- **Storage**: User files on the local filesystem (Principle III). Metadata in an embedded
  database by default (Principle II).
- **Web frontend**: React with TypeScript, using the glisse component library
  (https://github.com/0kzh/glisse, MIT) for UI chrome and visual style. File-specific views
  (file lists, uploads, drag-and-drop) are built in-house on top of it. The built frontend
  MUST be embedded in the server executable so it still ships as one program (Principle II).
- **Resource budget**: The server SHOULD idle under 64 MB of resident memory with one active
  user, and MUST stay usable on a 1 GB RAM device.
- **Platforms**: Linux on x86_64 and aarch64 MUST be supported. Other platforms are best-effort.
- **Observability**: Structured logs to stdout with configurable levels. No telemetry or
  "phone home" behavior of any kind.

## Development Workflow & Quality Gates

- Every feature follows the Spec Kit flow: `/speckit-specify` → (`/speckit-clarify`) →
  `/speckit-plan` → `/speckit-tasks` → `/speckit-implement`. Specs describe what and why;
  technology choices belong in the plan.
- Each feature is developed on its own numbered branch (`NNN-short-name`) and merged to `main`
  only when the quality gates in Principle V pass.
- Each plan MUST include a Constitution Check that lists each principle and states either
  compliance or a justified, recorded exception.
- Commits SHOULD follow Conventional Commits (`feat:`, `fix:`, `docs:`, ...).

## Governance

This constitution supersedes all other project practices. When guidance conflicts, this
document wins.

- **Amendments**: Proposed as a change to this file with a Sync Impact Report, a version bump,
  and a migration note for any code or docs affected. An amendment takes effect when merged to
  `main`.
- **Versioning**: Semantic versioning. MAJOR for removing or redefining a principle, MINOR for
  adding a principle or materially expanding guidance, PATCH for clarifications and wording.
- **Compliance**: `/speckit-plan` and `/speckit-analyze` MUST check work against these
  principles, and code review MUST confirm compliance. Unjustified complexity is grounds to
  reject a change.

**Version**: 1.0.1 | **Ratified**: 2026-12-08 | **Last Amended**: 2026-12-08

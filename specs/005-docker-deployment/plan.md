# Implementation Plan: Docker Deployment

**Branch**: `005-docker-deployment` | **Date**: 2026-12-11 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/005-docker-deployment/spec.md`

## Summary

rustycloud gets an official container image, `ghcr.io/jesuspinar/rustycloud`, for `linux/amd64`
and `linux/arm64`, plus a compose example that runs it behind Caddy for HTTPS. The operator
configures the compose example only through a `.env` file.

**The image** is built by Nix (`dockerTools.buildLayeredImage`) around the same static musl
binary the releases already ship. It holds nothing but `/bin/rustycloud` and an empty `/data`
owned by `10001:10001`: no shell, no libc, about 7 MB compressed (measured: 7.3 MB). It runs as non-root, works with
a read-only root filesystem and all capabilities dropped, and declares a health check. Releases
are pushed with `crane` by a new `scripts/release-image.sh`, as `<version>` and `latest`
(research R1–R4).

**The server gains small, generic features that the container needs.** None of them is
container-only:

- `rustycloud healthcheck`: the image has no curl (R5).
- `rustycloud setup-token`: the image has no cat, and the token must never be logged (R8).
- A data-directory lock file (`rustycloud.lock`, `std::fs::File::try_lock`). It turns "not
  writable" and "already in use" into clear exit-1 errors (R6).
- A WARN when running in a container without a mounted `/data` (R7).
- A hint on the existing setup log line.

There are no database, API, WebDAV, frontend or export changes.

**The compose example** (`docs/examples/docker/compose.yaml` + `.env.example`) has the Caddyfile
inline. Of its 8 variables, only `DOMAIN` is required, and compose refuses to start without it.
rustycloud runs read-only on an internal network that has no route out, with only Caddy as its
trusted proxy (R9).

The work is verified by Rust tests for the code changes and a new `scripts/docker-smoke.sh` for
the image (R11). A new `docs/docker.md` covers the operator side.

## Technical Context

**Language/Version**: Rust stable (toolchain 1.99 in the dev shell, MSRV 1.94, edition 2024).
Nix for packaging. YAML for the Compose specification. Bash for scripts.

**Primary Dependencies**: Existing only: tokio, axum, clap, tracing, sqlx. No new crates; file
locking uses `std::fs::File::try_lock` (std ≥ 1.89). Packaging: nixpkgs `dockerTools`. Release
tool: `crane` (dev shell only). Compose example: `caddy:2` image.

**Storage**: Unchanged layout plus `<data_dir>/rustycloud.lock` ([data-model.md](./data-model.md)).

**Testing**: `cargo test` integration tests in `crates/rustycloud/tests/` (in-process server,
temp directories). `scripts/docker-smoke.sh` against the built image with Docker.
`docker compose config` for the compose file. Manual steps from [quickstart.md](./quickstart.md)
for aarch64 and real HTTPS.

**Target Platform**: Linux containers on x86_64 and aarch64. Docker Engine ≥ 24 and Compose
≥ 2.23 are tested; Podman is expected to work but is not tested.

**Project Type**: Web service (existing Cargo workspace + embedded React frontend). This feature
adds packaging, deployment examples and docs.

**Performance Goals**: Compressed image < 30 MB per architecture (measured 7.3 MB). From a
clean Docker host to finished setup in < 5 min. HTTPS compose deployment in < 15 min.

**Constraints**: Non-root, read-only root filesystem, no capabilities, no outbound network, idle
memory < 64 MB (same binary as native), stop within 10 s. No feature may be container-only.

**Scale/Scope**: About 4 small Rust changes (two subcommands, a startup check module, a log
hint), 1 flake addition, 2 scripts, 2 example files, 1 new doc page plus README/install updates.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | How |
|---|---|---|
| **I. Simplicity Over Features** | ✅ Pass | Traces to the spec's user stories. No plugin system. No new crates. There is one build recipe (Nix) instead of a second Dockerfile recipe (R1). The image contains only the binary (R2). `crane` is a release-only tool, recorded in Complexity Tracking. |
| **II. Effortless Self-Hosting** | ✅ Pass | Still **one executable**: the image wraps the unchanged binary, binary releases and the systemd path stay, and no service or runtime is added to rustycloud. Docker is a second, optional way to run that same executable. Configuration stays env/one file with safe defaults. The compose deployment takes < 15 min with one required value (SC-002). Upgrades: pull + recreate, migrations automatic (FR-014). The 1 GB RAM budget is unchanged (SC-005). |
| **III. Data Ownership & Open Standards** | ✅ Pass | `/data` has the same plain-file layout as native, and data moves both ways with `chown` (SC-006). `PUID`/`PGID` let host users own the files (FR-009). The export is unchanged. WebDAV works through the container unchanged (US1 AC5). |
| **IV. Secure by Default** | ✅ Pass | No new endpoints: `healthcheck` calls the existing public `/healthz`. The setup token is never logged, and `setup-token` prints it only to an operator who can already exec into the container (R8). Non-root, read-only, `cap_drop: ALL`, `no-new-privileges` (FR-008). The compose example publishes only Caddy and sets an `https://` public URL, so cookies are `Secure`, and `trusted_proxies` is exact so throttling sees real IPs (R9). `#![forbid(unsafe_code)]` holds: UID lookup reads `/proc/self` metadata, not libc. `cargo deny` remains the gate, and `trivy` is added for the image (R12). |
| **V. Test-First Quality Gates** | ✅ Pass | Tests are written first: lock conflict, unwritable directory, `healthcheck` exit codes against an in-process server, `setup-token` before and after setup, the log hint, and the volume-warning rule. The container is exercised through its public HTTP/CLI interface by `scripts/docker-smoke.sh` (R11). fmt/clippy/test/deny are unchanged. |
| Tech constraints | ✅ Pass | axum/tokio unchanged. Linux x86_64 + aarch64 (FR-002). Logs to stdout. No telemetry, and the compose network is `internal` (no route out). |
| Workflow | ✅ Pass | Spec Kit flow on branch `005-docker-deployment`. Conventional Commits. |

**Post-design re-check (after Phase 1)**: still passes. The design added no endpoints, crates or
services. Two new subcommands extend the CLI contract in a backward-compatible way
([contracts/cli-additions.md](./contracts/cli-additions.md)).

## Project Structure

### Documentation (this feature)

```text
specs/005-docker-deployment/
├── plan.md              # This file
├── research.md          # Phase 0: R1–R12
├── data-model.md        # Phase 1: lock file, image, .env
├── quickstart.md        # Phase 1: validation run-through
├── contracts/
│   ├── container-image.md   # image identity, filesystem, runtime config, commands, failures
│   ├── cli-additions.md     # healthcheck, setup-token, serve startup changes
│   └── compose-env.md       # compose.yaml + .env variables and behavior
├── checklists/requirements.md
└── tasks.md             # Phase 2 (/speckit-tasks, not created here)
```

### Source Code (repository root)

```text
crates/rustycloud/src/
├── main.rs               # + Healthcheck and SetupToken subcommands; holds the data-dir lock for serve's lifetime
├── cli.rs                # + healthcheck(), setup_token()
├── state.rs              # startup: data-dir check + lock before db::open; log hint; volume warning
└── startup.rs            # NEW: DataDirLock (open/lock/errors with uid/gid), in_container(), is_mounted_volume()

crates/rustycloud/tests/
├── ops_startup.rs        # NEW: lock conflict, unwritable dir message, volume-warning rule, log hint
└── ops_cli.rs            # NEW: healthcheck (200 → 0, 503/refused/timeout → 1), setup-token (before/after setup)

flake.nix                 # + packages docker-image, docker-image-amd64, docker-image-arm64; crane in devShell
scripts/
├── release-image.sh      # NEW: build both images, crane push, index, tag latest
└── docker-smoke.sh       # NEW: quickstart steps 1–7 against a loaded image

docs/
├── docker.md             # NEW: quick start, compose + .env, upgrades/pinning, backups, admin commands, PUID/PGID, warnings
├── install.md            # + pointer to docker.md
└── examples/docker/
    ├── compose.yaml      # NEW
    └── .env.example      # NEW
README.md                 # + "Run with Docker" section
.gitignore                # + !docs/examples/docker/.env.example
specs/001-personal-cloud-mvp/contracts/cli-and-config.md   # + link to cli-additions.md
```

**Structure Decision**: The existing workspace layout. The new runtime code is one module,
`startup.rs`, in the binary/HTTP crate next to `state.rs`, which already owns the startup
sequence. The checks are about the process and its environment, not domain logic, so
`rustycloud-core` is unchanged. Packaging stays in `flake.nix`, which already defines every
build output. Deployment examples go under `docs/examples/`, next to the systemd and Caddy
examples.

## Complexity Tracking

| Addition | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| `crane` in the dev shell (release tool, not shipped) | Pushes per-architecture images and builds the multi-architecture tag without a Docker daemon (R4) | `skopeo` cannot create manifest lists. `docker manifest`/`buildx` need a Docker daemon and buildx on the release machine. Pushing two separately named images would break FR-002's single name. |
| `caddy:2` service in the compose example | HTTPS with automatic certificates (US2, Principle IV) | It is the reverse proxy docs/install.md already recommends. Built-in TLS in rustycloud is out of scope (spec assumption). |
| Fixed subnet `172.31.240.0/28` for the internal network | Makes `trusted_proxies` exact (R9) | Trusting all private ranges is too broad. A static IP for Caddy needs the same subnet plus more configuration. |

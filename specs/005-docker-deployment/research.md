# Research: Docker Deployment

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md) | **Date**: 2026-12-11

Findings marked **verified** were checked on 2026-12-11 with the tool versions named.

## R1. How the image is built

**Decision**: Build the image with Nix `dockerTools.buildLayeredImage`, wrapping the existing static
musl binaries (`.#x86_64-linux-musl`, `.#aarch64-linux-musl`). New flake outputs:
`docker-image` (current machine's architecture), `docker-image-amd64` and `docker-image-arm64`
(both cross-built from any Linux machine, like the binaries). The one documented build command
is `nix build .#docker-image && docker load < result`.

**Rationale**:
- One build recipe. The release binary is already built by Nix (frontend + server, bundled
  SQLite). A Dockerfile would repeat that recipe (Node version, npm, cargo, musl, SQLite
  bundling) and drift from it.
- Multi-architecture comes free: the aarch64 binary is already cross-compiled; no QEMU
  emulation, which would make an arm64 Rust build take tens of minutes.
- Reproducible: the same commit gives the same image layers.
- Building needs no Docker daemon. Docker is only needed to run or test the image.

**Alternatives considered**:
- *Multi-stage Dockerfile (node → rust → scratch)*: familiar `docker build .`, but a second
  build recipe to maintain, and slow arm64 builds under emulation. Rejected (Principle I).
- *Thin Dockerfile copying the Nix-built binaries, assembled with `docker buildx`*: works, but
  needs Docker + buildx on the release machine for something Nix already does. Rejected.
- People without Nix can still build with the official Nix image:
  `docker run --rm -v "$PWD":/src -w /src nixos/nix sh -c "nix … build .#docker-image && cp -L result rustycloud-image.tar.gz"`
  (the copy is needed: `result` points into the build container's store). Documented as a
  fallback, not a supported path.

## R2. What goes in the image

**Decision**: An image with no base layer (equivalent to `FROM scratch`) containing only:

| Path | Content |
|---|---|
| `/bin/rustycloud` | the static musl binary (web UI embedded) |
| `/data/` | empty directory, owner `10001:10001`, mode `0700`, created with `fakeRootCommands` |

Image config: `User 10001:10001`, `Entrypoint ["/bin/rustycloud"]`, `Cmd ["serve"]`,
`WorkingDir /`, `Env PATH=/bin RUSTYCLOUD_DATA_DIR=/data RUSTYCLOUD_LISTEN=0.0.0.0:8080`,
`ExposedPorts 8080/tcp`, `StopSignal SIGTERM`, a `Healthcheck` (R5) and OCI labels (`title`,
`description`, `version`, `source`, `revision`). No `VOLUME` instruction (R7).

**Rationale**:
- Nothing to patch except rustycloud itself: no shell, no libc, no package manager. The binary
  is static, makes no outbound connections (so needs no CA bundle) and logs in UTC (so needs no
  time zone data).
- About 12 MB uncompressed, 7.3 MB compressed (measured): far under SC-004's 30 MB.
- **No init process is needed** as PID 1: rustycloud installs its own SIGTERM/SIGINT handlers
  (`main.rs::shutdown_signal`), and it never starts child processes, so there are no zombies to
  reap.
- **No `/etc/passwd`** is needed: the user is numeric, and nothing in rustycloud looks up names.
- **No writable `/tmp`** is needed: in-progress uploads are `<data_dir>/uploads/*.part`, so a
  read-only root filesystem works (FR-008).

**Alternatives considered**: `distroless/static` (adds CA certificates, tzdata and
`/etc/passwd` that rustycloud does not use), Alpine (a shell and package manager to patch).
Rejected: more to keep patched for no benefit (FR-004).

## R3. Default user ID

**Decision**: UID/GID `10001:10001`, documented as fixed.

**Rationale**: Above the range distributions hand out to human users (1000–60000 starts at
1000; 10001 is far enough above typical first users) and below `65534` (`nobody`), which is
shared with other software and should not own data. The image's `/data` is owned by this ID so a
new named volume is writable with no setup (Docker and Podman copy the image directory's
ownership into an empty named volume on first mount).

**Operator-chosen IDs** (FR-009): `docker run --user UID:GID`, or `PUID`/`PGID` in `.env` for
compose. This is meant for bind-mounted host folders, which the operator `chown`s once. The
image never changes ownership at startup (spec assumption), so a named volume first created with
the default ID stays owned by `10001`; changing `PUID` later on that volume gives the clear
"not writable" error of R6, whose message says how to fix it.

**Alternatives considered**: An entrypoint that `chown`s the data directory and drops
privileges (linuxserver.io style). Rejected: needs to start as root, needs a shell or extra
code, and conflicts with FR-008 and the spec's "no ownership changes" assumption.

## R4. Publishing: registry, tags, multi-architecture

**Decision**: Publish to `ghcr.io/jesuspinar/rustycloud`, next to the existing GitHub releases.
A new script `scripts/release-image.sh <version>`:

1. checks `<version>` equals the workspace version in `Cargo.toml` and that the tree is clean;
2. `nix build .#docker-image-amd64 .#docker-image-arm64`;
3. `crane push` each tarball as `:<version>-amd64` and `:<version>-arm64`;
4. `crane index append` both into the multi-architecture tag `:<version>`;
5. `crane tag :<version> latest`, unless `<version>` has a pre-release suffix (`-rc.1` etc.).

Tags: exact version (`0.1.0`) and `latest` = newest stable (FR-003). The per-architecture tags
stay published (needed by the index) but are not documented for use.

**Rationale**: `crane` (go-containerregistry, Apache-2.0, **verified** v0.21.6 in nixpkgs) is a
single static tool that pushes tarballs and builds manifest lists without a Docker daemon. It is
added to the dev shell as a release-only tool; it is not part of rustycloud.

**Alternatives considered**: `skopeo` (cannot create manifest lists), `docker manifest`/`buildx
imagetools` (needs a Docker daemon on the release machine), Docker Hub (a second account and
rate limits; GHCR sits with the source and releases). A CI pipeline (GitHub Actions) — the
project has none today and releases are built locally; adding one is a separate decision.

## R5. Health check without a shell or curl

**Decision**: New subcommand `rustycloud healthcheck`. It loads the configuration as `serve`
does, connects to the `listen` address (an unspecified address `0.0.0.0` / `::` becomes
`127.0.0.1` / `::1`), sends `GET /healthz HTTP/1.1` with `Connection: close`, and exits `0` if the
status is `200`, `1` otherwise, with a 3-second overall timeout. No new dependency: a tokio
`TcpStream` and a hand-written request line. The image's health check is
`["CMD", "/bin/rustycloud", "healthcheck"]`, interval 30 s, timeout 5 s, start period 10 s,
3 retries.

**Rationale**: The image has no shell or HTTP client. Using the configuration means a changed
`RUSTYCLOUD_LISTEN` still checks the right port (spec edge case). It is also usable on native
installs (`systemd` watchdogs, monitoring scripts).

**Alternatives considered**: Adding a static `curl`/`wget` (more software to patch, FR-004);
a `--healthcheck` flag on `serve` (mixes concerns). Rejected.

## R6. Startup checks on the data directory (FR-010)

**Decision**: Before opening the database, `serve`:

1. creates the data directory if missing (as today);
2. opens `<data_dir>/rustycloud.lock` for writing, creating it — failure with permission denied
   means the directory is not writable;
3. takes an exclusive, non-blocking lock on it with `std::fs::File::try_lock` (stable since Rust
   1.89; toolchain is 1.99, MSRV 1.94) and holds it until exit — `WouldBlock` means another
   `serve` uses this directory.

Errors exit with code 1 and a message naming the directory and the cause. For "not writable"
the message includes the process's UID/GID (read as the owner of `/proc/self`, Linux-only,
omitted if unavailable — no `unsafe` and no new crate) and the fix:
`chown -R <uid>:<gid> <host folder>`. `export` and `admin` do not take the lock: they are
designed to run next to a live server (SQLite WAL).

**Rationale**: A lock file gives the writability check and single-instance protection in one
step, with no new dependency. The kernel releases the lock when the process dies, so a crash or
`SIGKILL` never leaves a stale lock. It also protects native installs from two services sharing
one directory.

**Alternatives considered**: A PID file (stale after crashes, PID reuse in containers where every
first process is PID 1). Relying on SQLite's own locking (does not stop two servers from both
running and corrupting the user file tree and in-memory quota state). Rejected.

## R7. Warning when no volume is mounted

**Decision**: No `VOLUME` instruction in the image. At startup, if rustycloud runs in a container
(`/.dockerenv` or `/run/.containerenv` exists) and the data directory is on the same device as `/`
(`st_dev` equal, so it is not a mounted volume), log a WARN:
`data directory /data is not a mounted volume: everything stored is lost when the container is removed. Mount a volume or host folder at /data (see docs/docker.md)`.

**Rationale**: With `VOLUME`, Docker silently creates an anonymous volume that survives a
restart but is orphaned on `docker rm` and removed by `docker run --rm` / `docker volume prune`
— data loss with no warning. Without it, a forgotten mount is detectable and the warning tells
the operator what to do. With the compose example's read-only root filesystem, a missing volume
cannot happen silently at all: `/data` is not writable and R6's error stops startup.

**Alternatives considered**: Declaring `VOLUME /data` (silent anonymous volumes, see above);
warning on every native install whose data directory is not a mount point (noise: normal for
`/var/lib/rustycloud`). Rejected.

## R8. Setup token in a container (FR-013, US1 AC2)

**Decision**: New subcommand `rustycloud setup-token`: prints the token from
`<data_dir>/setup-token` followed by a newline and exits `0`; if setup is already complete (no
file) it exits `1` with "first-run setup is already complete". The startup WARN line keeps its
wording and gains a hint:
`First-run setup: open <url>/setup and enter the token from <data_dir>/setup-token (or print it with: rustycloud setup-token)`.
Container users run `docker exec rustycloud rustycloud setup-token` (or `docker compose exec
rustycloud rustycloud setup-token`).

**Rationale**: The image has no `cat`. The token is still never written to logs (Principle IV):
it is shown only to someone who can already run commands in the container or read the data
directory. No container detection is needed: the hint is correct everywhere.

**Alternatives considered**: `docker cp rustycloud:/data/setup-token -` (prints a tar stream);
printing the token in the log inside containers only (violates Principle IV). Rejected.

## R9. Compose example and `.env` (FR-017, FR-017a, FR-017b)

**Decision**: `docs/examples/docker/compose.yaml` and `docs/examples/docker/.env.example`. Two
services, `rustycloud` and `caddy`, the Caddyfile written inline with Compose's `configs.content`
(Compose ≥ 2.23) so the operator copies two files, not three. `.env` variables:

| Variable | Default | Used for |
|---|---|---|
| `DOMAIN` | required (`${DOMAIN:?…}`) | Caddy site address and `RUSTYCLOUD_PUBLIC_URL=https://$DOMAIN` |
| `ACME_EMAIL` | empty | Caddy global `email`, only when set (`${ACME_EMAIL:+email $ACME_EMAIL}`) |
| `DATA_LOCATION` | `rustycloud-data` (named volume) | Left side of the `/data` mount: a name is a volume, a path is a bind mount |
| `IMAGE_TAG` | `latest` | `ghcr.io/jesuspinar/rustycloud:<tag>` |
| `PUID` / `PGID` | `10001` | `user:` of the rustycloud service |
| `LOG_LEVEL` | `info` | `RUSTYCLOUD_LOG__LEVEL` |
| `LOG_FORMAT` | `text` | `RUSTYCLOUD_LOG__FORMAT` |

Names avoid the `RUSTYCLOUD_` prefix so they are never mistaken for server settings (the server
reads every `RUSTYCLOUD_*` variable and rejects unknown keys, so a stray `RUSTYCLOUD_IMAGE_TAG`
exported in a shell would break a native `rustycloud` run). `PUID`/`PGID` follow the convention
self-hosters already know.

**Verified** with docker-compose 5.6.1 (`docker compose config`, no daemon needed):
- `DOMAIN` unset → `required variable DOMAIN is missing a value: <message>`, nothing starts.
- `ACME_EMAIL` unset → the global block renders empty; set → `email me@example.com`.
- `DATA_LOCATION` unset → `type: volume`; set to `/srv/rc` → `type: bind`.

**Verified** with Caddy 2.11.7 (`caddy adapt`): an empty global options block `{ }` parses.

**Hardening in the compose file** (not operator-editable):
- `rustycloud`: `read_only: true`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`,
  no published ports, `stop_grace_period: 15s` (the server drains for up to 8 s, R10).
- Network `backend`: `internal: true` (no route out, enforcing "no outbound connections"), fixed
  subnet `172.31.240.0/28`, holding only `rustycloud` and `caddy`.
- `RUSTYCLOUD_TRUSTED_PROXIES='["172.31.240.0/28"]'`: only Caddy can reach rustycloud on that
  network, so trusting the subnet is exact, and throttling sees real client IPs (US2 AC3).
- `caddy`: image `caddy:2` (moving major tag, receives security patches), on `backend` and a
  normal `frontend` network, publishes `80/tcp`, `443/tcp`, `443/udp`; `cap_drop: [ALL]` +
  `cap_add: [NET_BIND_SERVICE]`; volumes `caddy-data` (certificates) and `caddy-config`;
  `depends_on: rustycloud: condition: service_healthy`. Reverse proxy with
  `flush_interval -1`, matching docs/examples/Caddyfile.

**Alternatives considered**: Trusting all private ranges (too broad if an operator attaches
another container); a static IP for Caddy (same subnet decision with more lines); a separate
Caddyfile (third file to copy and keep in sync with `.env`). Rejected. A subnet clash with an
existing host network is possible but rare; docs say how to change it (the one documented reason
to edit the compose file).

**.gitignore**: it ignores `.env*`; add `!docs/examples/docker/.env.example`.

## R10. Stopping within Docker's timeouts (FR-012, SC-007)

**Amended 2026-12-16**: the server's drain shrank from 10 s to 8 s. With a 10 s drain, a stop
during an upload took 10–11 s on a Docker host (see validation.md), missing SC-007; 8 s leaves
room for the runtime's own overhead and still meets FR-012 ("up to 10 seconds").

**Decision**: No server change. The compose file sets `stop_grace_period: 15s`; docs suggest
`--stop-timeout 15` for `docker run`. Docker's default is 10 s, equal to the server's maximum
drain, so without the margin a slow upload could be killed at the very end.

**Rationale**: Even a `SIGKILL` is safe: SQLite in WAL mode survives it, and uploads are written
to `uploads/*.part` and only renamed into the user's tree when complete, so no partial file
appears there. The margin only avoids cutting off a request that would have finished.

## R11. Validation without Docker in `cargo test`

**Decision**: Rust integration tests cover the code changes (lock, unwritable directory,
`healthcheck`, `setup-token`, log hint, volume warning logic with injected paths). A new script
`scripts/docker-smoke.sh <image-tarball>` exercises the real image with Docker: health, the
setup flow over HTTP, read-only + dropped capabilities, the second-instance refusal, the
unwritable bind mount error, stop time, `export`/`reset-password` via `docker exec`, and the
compose file via `docker compose config`. It runs on the release machine before
`release-image.sh`, as `scripts/litmus.sh` and `scripts/perf.sh` do today.

**Rationale**: `cargo test` must not need a Docker daemon (it runs in the Nix dev shell and in
sandboxed builds). The container's behavior is checked through its public interface (HTTP and
CLI), as Principle V asks.

## R12. Vulnerability scan (SC-008)

**Decision**: `cargo deny check advisories` (already a merge gate) covers every Rust crate in the
binary. The release checklist adds `trivy image` on the built image
(`nix run nixpkgs#trivy -- image --input <tarball>`) to confirm the image has no OS packages
with known issues — by construction it has none.

**Alternatives considered**: Building with `cargo auditable` so scanners can see the crate list
inside the binary. Useful but adds a build tool; deferred, since `cargo deny` already checks the
same list from `Cargo.lock`.

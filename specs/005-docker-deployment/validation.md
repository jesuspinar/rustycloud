# Validation: Docker Deployment

Results of [quickstart.md](./quickstart.md) and the checks in [tasks.md](./tasks.md).

## 2026-12-11: development machine (no Docker daemon)

Linux x86_64, Nix dev shell (rustc 1.99.1), docker-compose 5.6.1, Caddy 2.11.7 and crane 0.22.1
from nixpkgs. No Docker daemon, so nothing here ran inside a container runtime.

### Passed

| Check | How | Result |
|---|---|---|
| Quality gates (step 0, T037) | `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, `cargo deny check`, frontend lint + tests | All pass. New: `ops_startup` (3), `ops_cli` (9), `startup` unit tests (5), `state` message test (1), extended setup log test |
| Image builds for both architectures (FR-002) | `nix build .#docker-image-amd64 .#docker-image-arm64` | Both build on x86_64 (arm64 cross-built) |
| Image contents and configuration (step 1, FR-001, FR-004, FR-008, FR-011) | Unpacked the amd64 tarball | Two layers: the static binary only, and `/data` (`10001:10001`, `0700`). `/bin/rustycloud` is a symlink into it. User `10001:10001`, entrypoint `/bin/rustycloud serve`, env `PATH=/bin`, `RUSTYCLOUD_DATA_DIR=/data`, `RUSTYCLOUD_LISTEN=0.0.0.0:8080`, health check `CMD /bin/rustycloud healthcheck` (30 s / 5 s / 10 s / 3), `StopSignal SIGTERM`, no `Volumes`, OCI labels |
| Compressed size (SC-004) | Size of the gzipped tarball | **7.3 MB** (amd64), limit 30 MB |
| Version (FR-005) | `rustycloud --version` from the image's binary | `rustycloud 0.1.0`, matching the tag and label |
| The image's binary, run directly (US1, FR-010, FR-012) | Extracted static binary: `serve`, `healthcheck`, `setup-token`, second `serve`, `SIGTERM` | Healthy within 0.2 s. Token printed (43 chars). Second instance refused: "already in use by another running rustycloud". Clean stop. `healthcheck` then exits 1 with "unhealthy: connection refused" |
| Compose variables (step 7, T023 a–f, FR-017a, FR-017b) | `docker compose config` on the repository's `compose.yaml` + `.env.example` | Missing `DOMAIN` fails with the message. Defaults render (https public URL, read-only, internal network, no rustycloud ports, `latest`, `10001:10001`, `info`/`text`, named volume, no email line). Each variable takes effect: `ACME_EMAIL`, `DATA_LOCATION` → bind, `IMAGE_TAG`, `PUID`/`PGID`, `LOG_LEVEL`/`LOG_FORMAT` |
| Rendered Caddyfile | `caddy adapt` on the rendered config, with and without `ACME_EMAIL` | Both parse. The email reaches the ACME issuer only when set |
| Release script (T029, part of T031, FR-003) | `REGISTRY=127.0.0.1:5055/rustycloud ALLOW_DIRTY=1 scripts/release-image.sh 0.1.0` against `crane registry serve` | Tags `0.1.0-amd64`, `0.1.0-arm64`, `0.1.0`, `latest`. `0.1.0` is a manifest list with `linux/amd64` + `linux/arm64`, and the arm64 config says `arm64`, user `10001:10001`. A re-run refuses (immutable tag), as do a wrong version and a dirty tree |
| Scripts | `bash -n`, `shellcheck -S warning` | Clean |

## 2026-12-16: development machine, rootless Docker

Linux x86_64, Docker Engine 29.9.3 in **rootless** mode (socket
`/run/user/1000/docker.sock`, so `DOCKER_HOST` must be set), Docker Compose 5.6.1, `jq` from
nixpkgs. Image built with `nix build .#docker-image -o result-docker-image` (`./result` is the
plain binary, not the image), then `scripts/docker-smoke.sh result-docker-image <step>`.

### Passed

| Check | How | Result |
|---|---|---|
| Image (step 1, FR-001, FR-004, FR-005, SC-004) | `docker-smoke.sh … image` | User `10001:10001`, health check `["CMD","/bin/rustycloud","healthcheck"]`, no `VOLUME`, `rustycloud 0.1.0`, **7.0 MB** compressed |
| Run (steps 2-4, T022, FR-006 to FR-013) | `docker-smoke.sh … run` | Healthy on start. Setup token read with `rustycloud setup-token`, never logged; setup over HTTP. Upload stored as a plain file owned by 10001. Account and files survive re-creating the container; setup not offered again. Healthy with `--read-only --cap-drop ALL --security-opt no-new-privileges`. Second instance refused ("already in use"). Unwritable bind mount refused with the uid/gid and `chown` hint |
| Run, after the script stops (see below) | The script's last checks by hand | `--user 1000:1000` on a folder owned by 1000: healthy, database owned by `1000:1000` as seen inside a container. No volume: healthy, warns "is not a mounted volume". `RUSTYCLOUD_LISTEN=0.0.0.0:9000`: health check follows it |
| Compose config (step 7, T023 a–f) | `docker-smoke.sh … compose` | Same results as on 2026-12-11, now with a Docker daemon |
| Compose stack behind Caddy (T023 g) | Repository's `compose.yaml` + `.env` (`DOMAIN=localhost`, `IMAGE_TAG=0.1.0`) plus a `compose.override.yaml` mapping Caddy to 18080/18443 | Both services healthy. `https://localhost:18443/healthz` → `ok`, `/api/v1/setup` → `{"required":true}`, HTTP → `308` to HTTPS |
| Stop (step 5, T031, FR-012, SC-005, SC-007) | `docker-smoke.sh … stop`, five runs after the drain change below | Idle memory **4.3–5.0 MiB** with one signed-in user (limit 64 MiB). Stopping during a 1 GB upload: **8, 9, 9, 8, 8 s** (limit 10 s). No partial file in the user's tree; healthy on the next start |
| Admin (step 6, T033 run, FR-015) | `docker-smoke.sh … admin` | `rustycloud export` written to a host file and lists the admin. `admin reset-password --password-stdin` without a restart: new password works, old session gets `401` |
| Quality gates after the change | `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` | All pass |

### Fixed: stopping took longer than 10 s (SC-007)

With the server draining in-flight requests for up to 10 s, a stop during the 1 GB upload took
**10, 10 and 11 s** in three runs; the third failed SC-007. The drain always used the full 10 s,
which left no room for Docker's own stop overhead. The drain is now **8 s**
(`crates/rustycloud/src/main.rs`), which still meets FR-012 ("up to 10 seconds"); README,
docs/docker.md, the compose file's comment and research.md R10 say 8 s.

### Smoke-script failures caused by rootless Docker, not the image

- **`run`: "database not owned by 1000"**. Rootless Docker maps container uids to subordinate
  uids, so a file owned by `1000:1000` in the container appears as `100999:100999` on the host
  (`/etc/subuid`: `100000:65536`). Checked from inside a container, the owner is `1000:1000`. The
  script stops here, so its last three checks were run by hand (table above). The script's host
  `stat` only holds on rootful Docker.
- **`compose`: "the stack did not become healthy"**. Rootless Docker cannot publish ports below
  1024 (`net.ipv4.ip_unprivileged_port_start = 1024`), so Caddy cannot bind 80/443. The stack
  passes on high ports (table above).

The hand checks ran on the image built before the drain change. The rebuilt image went through
every smoke step again: these two failed the same way and everything else passed.

### Pending: needs a rootful Docker host, a domain or an aarch64 machine

| Task | What remains |
|---|---|
| T022 / T023 (g) | Optional: the `run` and `compose` steps unmodified on a rootful Docker host |
| T027 | quickstart.md step 9 on a real server with a domain (SC-002: under 15 min, `Secure` cookie, port 8080 unreachable, per-client throttling) |
| T031 | Native → container migration (`docker-smoke.sh … stop <native-data-dir>`, SC-003, SC-006), and pulling the arm64 image from a real registry |
| T038 | quickstart.md step 8 on aarch64, `trivy` scan (SC-008), timed quick start (SC-001) |

## Follow-up noticed during validation

- Docker runs the health check every 30 s, and each one logs an INFO request line for
  `GET /healthz`: about 2,900 lines a day in `docker logs`. Logging `/healthz` requests at DEBUG
  would keep the logs readable. Out of scope here: it changes the request logging that all
  installs share.

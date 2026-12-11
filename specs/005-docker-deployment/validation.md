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

### Pending: needs Docker, a domain or an aarch64 machine

| Task | What remains |
|---|---|
| T022 | `scripts/docker-smoke.sh result image` and `… run` on a Docker host: health, setup over HTTP, persistence, read-only/cap-drop, unwritable bind mount, `--user`, no-volume warning, changed listen port |
| T023 (g) | The compose stack running behind Caddy with a local certificate (part of the `compose` smoke step) |
| T027 | quickstart.md step 9 on a real server with a domain (SC-002: under 15 min, `Secure` cookie, port 8080 unreachable, per-client throttling) |
| T031 | `scripts/docker-smoke.sh result stop` (stop time during an upload, idle memory, native → container migration), and pulling the arm64 image on a real registry |
| T033 (run) | `scripts/docker-smoke.sh result admin` |
| T038 | quickstart.md step 8 on aarch64, `trivy` scan (SC-008), timed quick start (SC-001) |

## Follow-up noticed during validation

- Docker runs the health check every 30 s, and each one logs an INFO request line for
  `GET /healthz`: about 2,900 lines a day in `docker logs`. Logging `/healthz` requests at DEBUG
  would keep the logs readable. Out of scope here: it changes the request logging that all
  installs share.

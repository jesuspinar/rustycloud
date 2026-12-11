# Quickstart: Validating Docker Deployment

**Feature**: [spec.md](./spec.md) | **Contracts**: [container-image](./contracts/container-image.md),
[CLI additions](./contracts/cli-additions.md), [compose and .env](./contracts/compose-env.md)

Run-through that proves each user story and success criterion end to end. Steps 1–6 are what
`scripts/docker-smoke.sh` automates; steps 7–9 need a server with a public domain and are done by
hand before a release.

## Prerequisites

- Linux x86_64 with Docker Engine ≥ 24 and Docker Compose ≥ 2.23; Nix with flakes.
- The repository at this branch; `nix develop` shell for the build and Rust checks.
- For step 8: an aarch64 machine (e.g. Raspberry Pi 4/5) with Docker.
- For step 9: a server with a DNS name pointing at it and ports 80/443 reachable.

## 0. Code checks (no Docker)

```bash
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test && cargo deny check
```

Expected: the new tests for the data-directory lock, the unwritable-directory error,
`healthcheck`, `setup-token`, the setup log hint and the volume-warning rule pass.

## 1. Build and inspect the image (FR-001, FR-004, FR-005, SC-004)

```bash
nix build .#docker-image && docker load < result
docker image inspect ghcr.io/jesuspinar/rustycloud:<version> --format '{{.Config.User}} {{.Config.Healthcheck.Test}}'
docker run --rm ghcr.io/jesuspinar/rustycloud:<version> --version
gzip -c result | wc -c          # or: docker save … | gzip | wc -c
```

Expected: user `10001:10001`, health check `[CMD /bin/rustycloud healthcheck]`, version equals
the tag, compressed size < 30 MB (7.3 MB measured).

## 2. Single-command start and first-run setup (US1 AC1–AC3, SC-001)

```bash
docker run -d --name rc -p 8080:8080 -v rc-data:/data ghcr.io/jesuspinar/rustycloud:<version>
docker ps --filter name=rc --format '{{.Status}}'       # within ~40 s: "(healthy)"
docker exec rc rustycloud setup-token                    # prints the token
docker logs rc 2>&1 | grep -c "$(docker exec rc rustycloud setup-token)"   # 0: never in logs
```

Open `http://localhost:8080/setup`, enter the token, create the admin, upload `photos/cat.jpg`.

```bash
docker run --rm -v rc-data:/d alpine ls -l /d/users/<admin>/files/photos/   # cat.jpg, owner 10001
```

Time from `docker run` to finished setup by someone following only `docs/docker.md`: < 5 min.

## 3. Persistence and WebDAV (US1 AC4–AC5)

```bash
docker rm -f rc && docker run -d --name rc -p 8080:8080 -v rc-data:/data ghcr.io/jesuspinar/rustycloud:<version>
```

Expected: sign-in works, `cat.jpg` is there, `/setup` is not offered. Create an app password and
connect rclone (`url = http://localhost:8080/dav/`): listing and upload work.

## 4. Failure modes (FR-008, FR-010, edge cases)

```bash
# Read-only root, all capabilities dropped: still starts and is healthy.
docker run -d --name rc-ro --read-only --cap-drop ALL --security-opt no-new-privileges \
  -p 8081:8080 -v rc-ro:/data ghcr.io/jesuspinar/rustycloud:<version>

# Second instance on the same data: exits 1, "already in use by another running rustycloud".
docker run --rm -v rc-data:/data ghcr.io/jesuspinar/rustycloud:<version>; echo "exit $?"

# Host folder owned by root: exits 1, "not writable by uid 10001, gid 10001 … chown -R".
sudo mkdir -p /tmp/rc-root && docker run --rm -v /tmp/rc-root:/data ghcr.io/jesuspinar/rustycloud:<version>; echo "exit $?"

# Same folder with a matching user: starts.
sudo chown 1000:1000 /tmp/rc-root && docker run -d --name rc-uid --user 1000:1000 -v /tmp/rc-root:/data ghcr.io/jesuspinar/rustycloud:<version>

# No volume: log shows the "not a mounted volume" WARN.
docker run -d --name rc-novol ghcr.io/jesuspinar/rustycloud:<version> && docker logs rc-novol 2>&1 | grep "not a mounted volume"

# Changed listen port: health check follows it.
docker run -d --name rc-port -e RUSTYCLOUD_LISTEN=0.0.0.0:9000 -v rc-port:/data ghcr.io/jesuspinar/rustycloud:<version>
```

Expected: as commented. Files written in `/tmp/rc-root` belong to `1000:1000` on the host (SC-006).

## 5. Stop, upgrade, portability (US3, SC-003, SC-005, SC-006, SC-007)

```bash
# Stop during a 2 GB upload (start it with curl or the web UI first).
time docker stop --time 15 rc      # < 10 s; afterwards no partial file in users/*/files
docker stats --no-stream rc        # (before stopping, idle, one signed-in user) MEM < 64 MiB

# Native → container: a data dir created by the previous release binary.
./result-x86_64-musl/bin/rustycloud serve   # RUSTYCLOUD_DATA_DIR=/tmp/rc-native, set up, upload, stop
sudo chown -R 10001:10001 /tmp/rc-native
docker run -d --name rc-mig -p 8082:8080 -v /tmp/rc-native:/data ghcr.io/jesuspinar/rustycloud:<version>
```

Expected: migrations apply automatically, every account, file, app password and trash item is
present (SC-003, SC-006). Reverse direction (container data → native binary after `chown`) also
works.

## 6. Admin commands in a running container (US4)

```bash
docker exec -it rc rustycloud admin reset-password <admin>      # prompts twice
docker exec rc rustycloud export > rustycloud-export.json && jq .version rustycloud-export.json
```

Expected: sign-in with the new password works without a restart; old sessions are signed out;
the export validates against `specs/001-personal-cloud-mvp/contracts/export.schema.json`.

## 7. Compose file checks without a domain (FR-017a, FR-017b)

```bash
cd "$(mktemp -d)" && cp <repo>/docs/examples/docker/compose.yaml . && cp <repo>/docs/examples/docker/.env.example .env
docker compose config          # fails: "required variable DOMAIN is missing a value: …"
sed -i 's/^DOMAIN=.*/DOMAIN=cloud.example.com/' .env && docker compose config >/dev/null && echo ok
```

## 8. aarch64 (FR-002)

On the aarch64 machine: step 2 with `ghcr.io/jesuspinar/rustycloud:<version>` (the published
multi-architecture tag, or `nix build .#docker-image-arm64` loaded there). Expected: same results,
no platform flag needed.

## 9. Compose behind HTTPS on a real server (US2, SC-002)

On the server, in an empty folder: download `compose.yaml` and `.env.example` as `docs/docker.md`
says, set `DOMAIN` (and optionally `ACME_EMAIL`) in `.env`, `docker compose up -d`.

Expected, timed from the first command (< 15 min including setup):

- `https://<domain>` has a valid certificate; `/setup` works with
  `docker compose exec rustycloud rustycloud setup-token`.
- Session cookie has `Secure` (browser dev tools).
- `curl http://<server-ip>:8080` from another machine: connection refused (US2 AC2).
- Five wrong sign-ins from one client: that client is throttled, and a second client from another
  IP is not (US2 AC3).
- `LOG_LEVEL=debug` in `.env` + `docker compose up -d`: debug lines in `docker compose logs rustycloud` (US2 AC4).
- Replace `compose.yaml` with a copy of itself from the repo: `docker compose up -d` changes nothing (US2 AC5).

## 10. Vulnerability scan (SC-008)

```bash
nix run nixpkgs#trivy -- image --input result --severity HIGH,CRITICAL --exit-code 1
```

Expected: exit 0. `cargo deny check advisories` (step 0) covers the Rust crates.

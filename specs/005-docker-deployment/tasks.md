---

description: "Task list for Docker Deployment"
---

# Tasks: Docker Deployment

**Input**: Design documents from `/specs/005-docker-deployment/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/ (container-image.md,
cli-additions.md, compose-env.md), quickstart.md

**Tests**: Included. Constitution Principle V requires acceptance tests written and seen failing
before each story's implementation. The test approach is in research.md R11: Rust integration
tests for the server changes, and `scripts/docker-smoke.sh` for the image and compose file.

**Organization**: Tasks are grouped by user story so that each story can be implemented and
tested on its own.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: The user story a task belongs to (US1–US4)

## Conventions used below

- "Rn" refers to the decisions in `specs/005-docker-deployment/research.md`.
- "image contract", "CLI contract" and "compose contract" mean
  `specs/005-docker-deployment/contracts/container-image.md`, `.../contracts/cli-additions.md` and
  `.../contracts/compose-env.md`.
- Field rules are cited as `data-model.md` **Entity.field**. The entities are **Data directory**,
  **Container image** and **Environment file**.
- Rust tests run in the Nix dev shell (`nix develop -c cargo test …`). CLI tests run the real
  binary through `env!("CARGO_BIN_EXE_rustycloud")`, as `crates/rustycloud/tests/ops_export.rs`
  already does. Server tests use `crates/rustycloud/tests/common/mod.rs` (`TestServer`).
- Docker steps need a machine with Docker Engine ≥ 24 and Compose ≥ 2.23. `cargo test` must
  never need Docker.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Repository plumbing that every later phase uses.

- [X] T001 [P] Add the line `!docs/examples/docker/.env.example` after the `.env*` rule in `.gitignore` so the example env file can be committed (R9).
- [X] T002 [P] Add `crane` to the dev shell's `packages` list in `flake.nix`, with a comment that it is a release-only tool for pushing images (R4). Check that `nix develop -c crane version` works.
- [X] T003 [P] Create the directory `docs/examples/docker/`, and an executable stub `scripts/docker-smoke.sh` (bash, `set -euo pipefail`) that takes `<image-tarball>` and a step filter (`all`, `image`, `run`, `compose`, `stop`, `admin`), loads the image and runs the named step functions. Each step function is empty for now and is filled in by its story. The script cleans up its containers, volumes and temp dirs on exit (`trap`).

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: The startup-check module and error types that US1's tests and code build on.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

- [X] T004 Create `crates/rustycloud/src/startup.rs` with `//!` module docs naming research R6/R7 and these empty public items: `pub struct DataDirLock`, `pub fn process_ids() -> Option<(u32, u32)>`, `pub fn in_container(root: &Path) -> bool`, `pub fn is_mounted_volume(data_dir: &Path, root: &Path) -> bool`, `pub fn volume_warning(data_dir: &Path, root: &Path) -> Option<String>`. Register it as `pub mod startup;` in `crates/rustycloud/src/lib.rs`.
- [X] T005 Add two variants to `StartupError` in `crates/rustycloud/src/state.rs`. `DataDirNotWritable { path: String, ids: Option<(u32, u32)>, source: std::io::Error }` and `DataDirInUse { path: String }`, whose `Display` text matches the "Startup failures" table of the image contract exactly (including leaving out `by uid …, gid …` when `ids` is `None`, and the `chown -R <uid>:<gid> <host folder>` hint). Add a unit test in the same file that checks both messages, with and without IDs.

**Checkpoint**: Foundation ready. The crate builds and the existing tests pass unchanged.

---

## Phase 3: User Story 1 - Start rustycloud from a container image (Priority: P1) 🎯 MVP

**Goal**: One `docker run` command gives a healthy rustycloud. The setup token can be read with a
documented command and never appears in logs. Files land as plain files in the data volume.
Misconfigured data directories fail clearly.

**Independent Test**: `scripts/docker-smoke.sh result image` and `scripts/docker-smoke.sh result run`
pass (quickstart.md steps 1–4), and a person follows `docs/docker.md`'s quick start to a finished
setup in under 5 minutes (SC-001).

### Tests for User Story 1 ⚠️

> **NOTE: Write these tests FIRST, ensure they FAIL before implementation**

- [X] T006 [P] [US1] Create `crates/rustycloud/tests/ops_startup.rs` with the data-directory lock tests, calling `AppState::prepare` directly on a `tempfile` directory:
  - (a) A second `prepare` on the same directory while the first `AppState` is alive fails with `StartupError::DataDirInUse`, whose message names the directory and `rustycloud.lock`.
  - (b) After the first state is dropped, `prepare` succeeds again.
  - (c) `<data_dir>/rustycloud.lock` exists with mode `0600` after startup (`data-model.md` **Data directory.rustycloud.lock**).
  - (d) A directory made read-only with `chmod 0500` fails with `StartupError::DataDirNotWritable`, and the message contains the path and `chown -R`. Skip with a printed note when running as root.
- [X] T007 [P] [US1] In `crates/rustycloud/tests/api_setup_auth.rs`, extend the existing first-run log test (the one asserting `logs.contains("First-run setup")`) to also assert that the log contains `(or print it with: rustycloud setup-token)` and does not contain the token text from `server.setup_token()`.
- [X] T008 [P] [US1] Create `crates/rustycloud/tests/ops_cli.rs` with `healthcheck` tests that run the binary with `RUSTYCLOUD_LISTEN`/`RUSTYCLOUD_DATA_DIR` set (CLI contract § `rustycloud healthcheck`):
  - (a) Against a running `TestServer`, it exits 0 with empty stdout and stderr.
  - (b) With `RUSTYCLOUD_LISTEN=0.0.0.0:<TestServer port>`, it exits 0, which proves the loopback substitution.
  - (c) Against a port that nothing listens on, it exits 1 and stderr contains `unhealthy: connection refused`.
  - (d) Against a test-local tokio listener that answers `HTTP/1.1 503`, it exits 1 with `unhealthy: status 503`.
  - (e) Against a listener that accepts and never answers, it exits 1 with `unhealthy: timed out` in under 4 s.
  - (f) An invalid configuration (`RUSTYCLOUD_LISTEN=not-an-address`) exits 2.
- [X] T009 [US1] In `crates/rustycloud/tests/ops_cli.rs`, add `setup-token` tests (CLI contract § `rustycloud setup-token`):
  - (a) On a fresh `TestServer`, stdout equals `server.setup_token()` plus `\n` and the exit code is 0.
  - (b) After `server.setup_admin(...)`, it exits 1 with stderr `first-run setup is already complete`.
  - (c) On an empty directory with no server, it exits 1 and does not create `setup-token` or `rustycloud.db`.
- [X] T010 [P] [US1] Add `#[cfg(test)]` unit tests in `crates/rustycloud/src/startup.rs` for the volume-warning rule (R7), using temp directories as a fake root:
  - (a) With no `.dockerenv` and no `run/.containerenv`, `in_container` is false and `volume_warning` is `None`.
  - (b) With a `.dockerenv` file and a `data_dir` on the same device as the root, `volume_warning` returns the image contract's WARN text with the path filled in.
  - (c) `run/.containerenv` (Podman) counts as a container too.
  - (d) `process_ids()` returns `Some` on Linux.
- [X] T011 [US1] Fill in step functions `image` and `run` in `scripts/docker-smoke.sh` from quickstart.md steps 1–4:
  - **`image`**: checks user `10001:10001`, the health check command, that `--version` equals the expected version, and a compressed size under 30 MB (`data-model.md` **Container image.Contents**, **Container image.Version**).
  - **`run`**: covers health within 40 s and the setup token (via `docker exec … rustycloud setup-token`, and never in `docker logs`). It completes setup over HTTP with `curl` (`/api` setup endpoint from `specs/001-personal-cloud-mvp/contracts/openapi.yaml`), uploads a file and finds it with owner 10001 in the volume. It then checks persistence after `docker rm -f` and re-run, `--read-only --cap-drop ALL --security-opt no-new-privileges`, the second-instance refusal, the root-owned bind mount error with the UID and `chown -R` hint, `--user` with a matching bind mount, the no-volume WARN, and `RUSTYCLOUD_LISTEN=0.0.0.0:9000` staying healthy.

Run T006–T010 and confirm they fail (or don't compile) for the missing behavior before going on.

### Implementation for User Story 1

- [X] T012 [US1] Implement `DataDirLock::acquire(data_dir: &Path) -> Result<DataDirLock, StartupError>` and `process_ids()` in `crates/rustycloud/src/startup.rs`:
  - Open `<data_dir>/rustycloud.lock` with create, write and mode `0600`. Permission denied (or a read-only filesystem) becomes `DataDirNotWritable` with `process_ids()`.
  - Call `std::fs::File::try_lock()`. `TryLockError::WouldBlock` becomes `DataDirInUse`.
  - Keep the `File` inside the struct so the lock lasts as long as the value.
  - `process_ids()` reads `uid()`/`gid()` from `std::fs::metadata("/proc/self")`.
  - Follow `data-model.md` **Data directory.rustycloud.lock**: the file is never deleted, and only `serve` takes the lock.
- [X] T013 [US1] Wire the lock into startup in `crates/rustycloud/src/state.rs`: after `create_dir_all` and before `db::open`, call `DataDirLock::acquire(&data_dir)?`. Store it in a new `AppInner` field `_data_dir_lock: DataDirLock` so it is held for the server's lifetime. Make T006 pass.
- [X] T014 [US1] Implement `in_container`, `is_mounted_volume` (compare `st_dev` of `data_dir` and `root` via `std::os::unix::fs::MetadataExt::dev`) and `volume_warning` in `crates/rustycloud/src/startup.rs`. In `crates/rustycloud/src/state.rs`, after acquiring the lock, log `tracing::warn!` with `volume_warning(&data_dir, Path::new("/"))` when it is `Some`. Make T010 pass.
- [X] T015 [US1] Append ` (or print it with: rustycloud setup-token)` to the first-run setup `tracing::warn!` line in `crates/rustycloud/src/state.rs` (CLI contract § `serve` changes). Make T007 pass.
- [X] T016 [US1] Add `pub async fn healthcheck(config: &Config) -> Result<(), String>` to `crates/rustycloud/src/cli.rs` per CLI contract § `rustycloud healthcheck`:
  - Map unspecified IPv4/IPv6 to loopback.
  - Use `tokio::net::TcpStream` to send `GET /healthz HTTP/1.1` with `Host` and `Connection: close`, then read the status line.
  - Wrap everything in `tokio::time::timeout(3 s)`.
  - Return error strings `unhealthy: connection refused`, `unhealthy: status <code>` or `unhealthy: timed out`, and `unhealthy: <io error>` for anything else.
  - Add no new crate.
- [X] T017 [US1] Add `pub fn setup_token(config: &Config) -> Result<(), String>` to `crates/rustycloud/src/cli.rs` per CLI contract § `rustycloud setup-token`:
  - Read `<data_dir>/` + `rustycloud_core::auth::setup::SETUP_TOKEN_FILE` and print it with a trailing newline to stdout.
  - If the file is missing, return `first-run setup is already complete (no setup token in <data_dir>)`.
  - For any other error, return the path and the OS error.
- [X] T018 [US1] Add `Healthcheck` and `SetupToken` variants to `Command` in `crates/rustycloud/src/main.rs`, with help texts from the CLI contract. Dispatch them to `rustycloud::cli::healthcheck` and `rustycloud::cli::setup_token` as `Failure::Runtime` (exit 1). Neither initializes logging. Make T008 and T009 pass.
- [X] T019 [US1] Add the image to `flake.nix`: a `mkImage = { server, arch }` helper using `pkgs.dockerTools.buildLayeredImage`, built per the image contract (R1–R3, R5, R7):
  - **Image settings**: `name = "ghcr.io/jesuspinar/rustycloud"`, `tag = version`, `architecture = arch`.
  - **Contents**: `contents = [ server ]` (gives `/bin/rustycloud`). `fakeRootCommands` creates `/data` owned by `10001:10001` with mode `0700`, and `enableFakechroot = false`.
  - **`config`**: User `10001:10001`, Entrypoint `["/bin/rustycloud"]`, Cmd `["serve"]`, WorkingDir `/`, and Env `PATH=/bin`, `RUSTYCLOUD_DATA_DIR=/data`, `RUSTYCLOUD_LISTEN=0.0.0.0:8080`. Also ExposedPorts `8080/tcp`, StopSignal `SIGTERM`, and Healthcheck `{ Test = ["CMD" "/bin/rustycloud" "healthcheck"]; Interval = 30 s; Timeout = 5 s; StartPeriod = 10 s; Retries = 3; }` (durations in nanoseconds).
  - **Labels**: `org.opencontainers.image.{title,description,version,source,revision}`, with `revision` from `self.rev or "dirty"`.
  - **No `Volumes`** entry.
  - **Packages**: `docker-image-amd64` (from `x86_64-linux-musl`, arch `amd64`), `docker-image-arm64` (from `aarch64-linux-musl`, arch `arm64`), and `docker-image` aliasing the one matching the build system.
  - Covers `data-model.md` **Container image.Contents**, **Container image.Architectures** and **Container image.Version**.
  - Check that `nix build .#docker-image-amd64 .#docker-image-arm64` succeeds and that the closure contains only the static binary (`nix path-info -r`).
- [X] T020 [US1] Write `docs/docker.md`, sections "Quick start" and "Building the image yourself". Follow the image contract and quickstart.md step 2.
  - **"Quick start"** covers:
    - the `docker run -d --name rustycloud -p 8080:8080 -v rustycloud-data:/data --stop-timeout 15 ghcr.io/jesuspinar/rustycloud:latest` command;
    - reading the token with `docker exec rustycloud rustycloud setup-token`;
    - where files live;
    - mounting a host folder with `--user UID:GID` plus a one-time `chown -R` (`data-model.md` **Environment file.PUID**, **Environment file.PGID** semantics also apply to `--user`);
    - changing settings with `-e RUSTYCLOUD_…` or a file mounted at `/etc/rustycloud/rustycloud.toml`, including the note that the image's `RUSTYCLOUD_DATA_DIR`/`RUSTYCLOUD_LISTEN` override those keys in a file;
    - the two FR-019 warnings (no volume means data loss; a plain HTTP port exposed to the internet).
  - **"Building the image yourself"** gives `nix build .#docker-image && docker load < result` and the `nixos/nix` fallback from R1.
- [X] T021 [P] [US1] Add a "Run with Docker" section to `README.md` after "Install on a server", with the one-line `docker run` command and a link to `docs/docker.md`. Add one sentence at the top of `docs/install.md` pointing container users to `docs/docker.md`.
- [ ] T022 [US1] Run `scripts/docker-smoke.sh result image` and `scripts/docker-smoke.sh result run` against `nix build .#docker-image` on a Docker machine and fix every failure. Then run `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` and `cargo test`.

**Checkpoint**: User Story 1 is fully functional. The image runs with one command and is
releasable by hand.

---

## Phase 4: User Story 2 - Deploy with a compose file behind HTTPS (Priority: P2)

**Goal**: Operators copy `compose.yaml` and `.env.example` and set `DOMAIN` (optionally
`ACME_EMAIL`). One command then gives rustycloud behind Caddy with automatic HTTPS. Only
Caddy is reachable, throttling sees real IPs, and settings change only in `.env`.

**Independent Test**: `scripts/docker-smoke.sh result compose` passes (quickstart.md step 7).
On a server with a domain, quickstart.md step 9 passes in under 15 minutes (SC-002).

### Tests for User Story 2 ⚠️

- [X] T023 [US2] Fill in step function `compose` in `scripts/docker-smoke.sh`, following quickstart.md step 7 and the compose contract § Behavior. It copies `docs/examples/docker/compose.yaml` and `.env.example` (as `.env`) to a temp dir, then checks:
  - (a) `docker compose config` fails and the output contains `required variable DOMAIN is missing a value` and `Set DOMAIN in .env` (`data-model.md` **Environment file.DOMAIN**).
  - (b) With `DOMAIN=cloud.example.com`, the rendered config contains `RUSTYCLOUD_PUBLIC_URL: https://cloud.example.com`, `read_only: true`, the `backend` network `internal: true`, and no `ports` on `rustycloud`.
  - (c) With `ACME_EMAIL` unset, the Caddyfile content has no `email` line; with it set, it has `email <addr>` (`data-model.md` **Environment file.ACME_EMAIL**).
  - (d) `DATA_LOCATION` unset gives a `type: volume` mount at `/data`, and `DATA_LOCATION=/srv/rc` gives `type: bind` (`data-model.md` **Environment file.DATA_LOCATION**).
  - (e) `IMAGE_TAG=0.1.0` gives image `ghcr.io/jesuspinar/rustycloud:0.1.0`, and `PUID=1000 PGID=1000` gives `user: 1000:1000` (`data-model.md` **Environment file.IMAGE_TAG**, **Environment file.PUID**, **Environment file.PGID**).
  - (f) `LOG_LEVEL=debug LOG_FORMAT=json` reach `RUSTYCLOUD_LOG__LEVEL`/`RUSTYCLOUD_LOG__FORMAT` (`data-model.md` **Environment file.LOG_LEVEL**, **Environment file.LOG_FORMAT**).
  - (g) With the locally loaded image tagged as `IMAGE_TAG`, `DOMAIN=localhost` and `docker compose up -d --wait`, rustycloud becomes healthy and `curl -k https://localhost/healthz` through Caddy returns `ok`.

  Run it and confirm it fails because the files don't exist yet.

### Implementation for User Story 2

- [X] T024 [P] [US2] Write `docs/examples/docker/.env.example` per the compose contract § `.env` variables, with every variable from `data-model.md` **Environment file** (`DOMAIN`, `ACME_EMAIL`, `DATA_LOCATION`, `IMAGE_TAG`, `PUID`, `PGID`, `LOG_LEVEL`, `LOG_FORMAT`).
  - Give each a one-line comment and its default.
  - Leave `DOMAIN=` uncommented and empty, and mark it required. Comment out the rest at their defaults.
  - Note that `PUID`/`PGID` are for host-folder mounts, which must be `chown`ed to them, and that changing them on an existing named volume gives the "not writable" error.
  - Use no other variables.
- [X] T025 [P] [US2] Write `docs/examples/docker/compose.yaml` per the compose contract and R9:
  - **`name`**: `rustycloud`.
  - **Service `rustycloud`**:
    - image `ghcr.io/jesuspinar/rustycloud:${IMAGE_TAG:-latest}`, `user: "${PUID:-10001}:${PGID:-10001}"`;
    - `read_only: true`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`, `stop_grace_period: 15s`, `restart: unless-stopped`;
    - environment `RUSTYCLOUD_PUBLIC_URL: https://${DOMAIN:?Set DOMAIN in .env to the name people use to reach rustycloud, e.g. cloud.example.com}`, `RUSTYCLOUD_TRUSTED_PROXIES: '["172.31.240.0/28"]'`, `RUSTYCLOUD_LOG__LEVEL: ${LOG_LEVEL:-info}`, `RUSTYCLOUD_LOG__FORMAT: ${LOG_FORMAT:-text}`;
    - volume `${DATA_LOCATION:-rustycloud-data}:/data`, networks `[backend]`, no `ports`.
  - **Service `caddy`**:
    - image `caddy:2`, `restart: unless-stopped`, `cap_drop: [ALL]`, `cap_add: [NET_BIND_SERVICE]`;
    - ports `80:80`, `443:443`, `443:443/udp`, volumes `caddy-data:/data` and `caddy-config:/config`, networks `[backend, frontend]`;
    - `depends_on: { rustycloud: { condition: service_healthy } }`, config `caddyfile` mounted at `/etc/caddy/Caddyfile`.
  - **Top-level `configs.caddyfile.content`**: the inline Caddyfile from the compose contract. Use `${DOMAIN:?…}` there as well, so the warning about an empty `DOMAIN` never shows.
  - **Networks**: `backend` (`internal: true`, `ipam.config: [{subnet: 172.31.240.0/28}]`) and `frontend`.
  - **Volumes**: `rustycloud-data`, `caddy-data`, `caddy-config`.
  - **Header comment**: "do not edit, set values in .env", plus a pointer to `docs/docker.md` and the subnet-clash exception.

  Make T023 pass.
- [X] T026 [US2] Add the section "Running behind HTTPS with Docker Compose" to `docs/docker.md`:
  - prerequisites (a DNS name pointing at the server, ports 80/443 open);
  - downloading the two files with `curl -fLO` from `raw.githubusercontent.com/jesuspinar/rustycloud/main/docs/examples/docker/` (`.env.example` saved as `.env`);
  - setting `DOMAIN` and optionally `ACME_EMAIL`, then `docker compose up -d`;
  - reading the token with `docker compose exec rustycloud rustycloud setup-token`;
  - the variable table from the compose contract;
  - changing a setting (edit `.env`, then `docker compose up -d`);
  - the security notes: only Caddy is published, there is no outbound route, and why `trusted_proxies` is set;
  - the subnet-clash note, the only time to edit `compose.yaml`.
- [ ] T027 [US2] Run quickstart.md step 9 on a real server with a domain. Record the date, Docker/Compose versions, elapsed time and the result of each bullet in a new `specs/005-docker-deployment/validation.md`, and fix any failure.

**Checkpoint**: US1 and US2 both work. A production HTTPS deployment needs two copied files and one value.

---

## Phase 5: User Story 3 - Upgrade by pulling a newer image (Priority: P2)

**Goal**: Each release is published as `<version>` and `latest` for both architectures. Upgrading
is pull + recreate with automatic migrations. Stopping is clean within the grace period.

**Independent Test**: `scripts/docker-smoke.sh result stop` passes (quickstart.md step 5). A dry run
of `scripts/release-image.sh` against a scratch registry tag produces a two-platform index.

### Tests for User Story 3 ⚠️

- [X] T028 [US3] Fill in step function `stop` in `scripts/docker-smoke.sh` per quickstart.md step 5. It checks:
  - (a) A 1 GB upload is started with `curl` in the background, then `time docker stop --time 15`. Stopping takes under 10 s, no file is left partially written under `users/*/files/` of the volume, and the next start is healthy (SC-007).
  - (b) Idle memory from `docker stats --no-stream` with one signed-in session is under 64 MiB (SC-005).
  - (c) A data directory created by the native binary of the previous release (path passed as an optional second argument, skipped when absent) is chowned to `10001:10001` and mounted. All accounts, files, app passwords and trash items are still listed through the API (SC-003, SC-006).

  Run it and record what fails.

### Implementation for User Story 3

- [X] T029 [US3] Write `scripts/release-image.sh <version>` per R4, covering `data-model.md` **Container image.Tags** and **Container image.Architectures**:
  - Run under `set -euo pipefail`.
  - Require a clean git tree and that `<version>` equals the workspace version in `Cargo.toml`.
  - Refuse if `ghcr.io/jesuspinar/rustycloud:<version>` already exists (`crane manifest` succeeds), since published tags are never overwritten.
  - `nix build .#docker-image-amd64 .#docker-image-arm64 --out-link …`, then `crane push` each tarball to `:<version>-amd64` / `:<version>-arm64`.
  - `crane index append -m …-amd64 -m …-arm64 -t ghcr.io/jesuspinar/rustycloud:<version>`.
  - `crane tag … latest` unless the version contains `-`.
  - Verify with `crane manifest … | jq` that the index lists `linux/amd64` and `linux/arm64`.
  - Support `REGISTRY=<repo>` to override the target for dry runs, and print the `crane auth login ghcr.io` hint when unauthenticated.
- [X] T030 [US3] Add the sections "Upgrading and pinning a version", "Backups" and "Moving between a native install and Docker" to `docs/docker.md`:
  - **Upgrading and pinning**: `docker compose pull && docker compose up -d`, or `docker pull` + recreate for `docker run`. Migrations are automatic, and pinning uses `IMAGE_TAG` (`data-model.md` **Environment file.IMAGE_TAG**) or an explicit tag. Updating `compose.yaml` itself means replacing the file, with `.env` untouched.
  - **Backups**: stop the container, then copy the volume with `docker run --rm -v rustycloud-data:/data -v "$PWD":/backup alpine tar czf /backup/rustycloud-data.tgz -C /data .`, or copy the host folder for bind mounts. Restore the same way.
  - **Moving between native and Docker**: copy the data directory, then `chown -R` to the target user (10001 or `PUID`/`PGID`, or the systemd service user).
  - Mention `stop_grace_period`/`--stop-timeout 15` (R10).
- [ ] T031 [US3] Run `scripts/docker-smoke.sh result stop` and fix failures. Run `scripts/release-image.sh` with `REGISTRY` pointing at a throwaway repository and confirm both platforms are pulled correctly (`docker run --platform linux/arm64 … --version` under emulation is enough).

**Checkpoint**: Releases can be published and upgraded safely.

---

## Phase 6: User Story 4 - Run administrative commands in the container (Priority: P3)

**Goal**: `export` and `admin reset-password` work against a running container without stopping it.

**Independent Test**: `scripts/docker-smoke.sh result admin` passes (quickstart.md step 6).

### Tests for User Story 4 ⚠️

- [X] T032 [P] [US4] In `crates/rustycloud/tests/ops_cli.rs`, add a regression test that keeps the admin commands lock-free while `serve` holds `rustycloud.lock` (`data-model.md` **Data directory.rustycloud.lock**: only `serve` takes it):
  - (a) With a `TestServer::with_admin()` running on its data directory, the binary's `export` exits 0 and prints JSON containing user `alice`.
  - (b) `admin reset-password alice --password-stdin` with a new 12-character password exits 0, after which `server.login("alice", <new>)` succeeds and the old client's session is rejected.
  - This is expected to pass once T013 is in. It guards against the lock ever being taken by these commands.
- [X] T033 [US4] Fill in step function `admin` in `scripts/docker-smoke.sh` per quickstart.md step 6. It runs `docker exec <c> rustycloud export > file` and checks the JSON with `jq`, then pipes a new password to `docker exec -i <c> rustycloud admin reset-password <user> --password-stdin` and signs in with it over HTTP, all without restarting the container.

### Implementation for User Story 4

- [X] T034 [US4] Add the section "Administrative commands" to `docs/docker.md`, with the table from the image contract § Operator commands in both `docker exec` and `docker compose exec` forms. Explain that the export goes to a host file through shell redirection, and that `-it` is needed for the interactive password prompt. Run `scripts/docker-smoke.sh result admin`.

**Checkpoint**: All four user stories work on their own.

---

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose**: Contract upkeep, release checklist, and the full validation.

- [X] T035 [P] Update `specs/001-personal-cloud-mvp/contracts/cli-and-config.md`: add `healthcheck` and `setup-token` to the command list, replace startup step 2 and the step 4 log text with the versions in `specs/005-docker-deployment/contracts/cli-additions.md` § `serve` changes, and add a link to that file.
- [X] T036 [P] In `README.md` § Development: add `scripts/docker-smoke.sh <image>` to the checks list (as needing Docker, like `scripts/litmus.sh`). Add a short "Releasing" paragraph naming `nix build .#x86_64-linux-musl`/`.#aarch64-linux-musl` for binaries and `scripts/release-image.sh <version>` for images. Add `docs/examples/docker/` and the new scripts to the Layout block.
- [X] T037 Run all quality gates in the dev shell: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, `cargo deny check`, `(cd frontend && npm run lint && npm test)`. Fix anything they report.
- [ ] T038 Run the remaining quickstart.md steps and append the results to `specs/005-docker-deployment/validation.md`:
  - the full `scripts/docker-smoke.sh result all`;
  - step 8 on an aarch64 machine (FR-002);
  - step 10, `trivy` with no HIGH/CRITICAL findings (SC-008);
  - the compressed sizes of both architectures (SC-004);
  - a timed run of `docs/docker.md`'s quick start by following only the doc (SC-001, < 5 min).

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: no dependencies. T001–T003 are independent.
- **Foundational (Phase 2)**: T004 → T005 (T005 uses the new module's types). Blocks all stories.
- **US1 (Phase 3)**: after Phase 2. It is the MVP and builds the image that the Docker steps of US2–US4 run.
- **US2 (Phase 4)**: T023 (a–f) and T024–T026 only need Phase 1, because they use
  `docker compose config` and need no image. T023 (g) and T027 need the image from T019.
- **US3 (Phase 5)**: T029 needs T019 (image outputs) and T002 (crane). T028 and T031 need the image.
- **US4 (Phase 6)**: T032 needs T013 (lock in place). T033 and T034 need the image (T019) and the smoke script (T003).
- **Polish (Phase 7)**: after the stories you intend to ship.

### Within Each User Story

- Tests are written first and seen failing, then the implementation.
- US1 order: T006–T011 (tests), then T012 → T013 (lock), T014 (warning), T015 (hint),
  T016 → T017 → T018 (CLI), T019 (image), T020–T021 (docs), T022 (verify).
- Same-file tasks are sequential: `state.rs` (T013, T014, T015), `cli.rs` (T016, T017),
  `ops_cli.rs` (T008, T009, T032), `docs/docker.md` (T020, T026, T030, T034),
  `scripts/docker-smoke.sh` (T011, T023, T028, T033).

### Parallel Opportunities

- Phase 1: T001, T002, T003.
- US1 tests: T006, T007, T008 and T010 are in different files. T009 follows T008 (same file).
- US1 implementation: T016/T017 (`cli.rs`) can run alongside T012–T015 (`startup.rs`/`state.rs`).
  T019 (`flake.nix`) can start any time after T018, and T021 alongside T020.
- US2: T024 and T025 in parallel. The US2 compose work (T023 a–f, T024–T026) can run alongside all of US1.
- Polish: T035 and T036 in parallel.

---

## Parallel Example: User Story 1

```bash
# Tests first, in parallel (different files):
Task: "T006 lock and unwritable-dir tests in crates/rustycloud/tests/ops_startup.rs"
Task: "T007 setup log hint assertion in crates/rustycloud/tests/api_setup_auth.rs"
Task: "T008 healthcheck CLI tests in crates/rustycloud/tests/ops_cli.rs"
Task: "T010 volume-warning unit tests in crates/rustycloud/src/startup.rs"

# Then two implementation tracks in parallel:
Track A: T012 → T013 → T014 → T015   (startup.rs, state.rs)
Track B: T016 → T017 → T018          (cli.rs, main.rs)
# Joined by T019 (flake image), then T020/T021 docs and T022 verification.
```

## Parallel Example: User Story 2

```bash
Task: "T024 docs/examples/docker/.env.example"
Task: "T025 docs/examples/docker/compose.yaml"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1 Setup, then Phase 2 Foundational.
2. Phase 3 (US1): server changes test-first, then the Nix image, then the quick-start docs.
3. **STOP and VALIDATE**: `scripts/docker-smoke.sh result image` and `… run` pass. The image can be
   pushed by hand (`crane push`) for early users before `release-image.sh` exists.

### Incremental Delivery

1. US1: `docker run` works, which is the MVP.
2. US2: compose + HTTPS, ready for production deployments.
3. US3: the release script and upgrade docs; the first official `ghcr.io` release.
4. US4: admin commands documented and verified in containers.
5. Polish: contracts, README, full validation record.

---

## Notes

- [P] tasks are in different files and have no dependencies on incomplete tasks.
- No database, API, WebDAV, frontend or export changes belong in this feature (plan.md Summary).
  A task that seems to need one is a sign of drift.
- No new crates (plan.md Technical Context). File locking uses `std::fs::File::try_lock`.
- Every crate keeps `#![forbid(unsafe_code)]`. The UID lookup reads `/proc/self` metadata.
- Commit after each task or logical group (Conventional Commits: `feat:`, `test:`, `docs:`, `build:`).

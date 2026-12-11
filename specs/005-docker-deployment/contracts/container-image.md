# Contract: Container image

Implements FR-001 to FR-013. Rationale for each choice: [research.md](../research.md) R1–R8, R10.

## Identity

| Item | Value |
|---|---|
| Reference | `ghcr.io/jesuspinar/rustycloud:<tag>` |
| Tags | `<version>` (e.g. `0.1.0`) — immutable once published; `latest` — newest stable release |
| Platforms | `linux/amd64`, `linux/arm64` in one multi-architecture index per tag |
| Labels | `org.opencontainers.image.{title,description,version,source,revision}` |
| Local build | `nix build .#docker-image && docker load < result` (current architecture) |

## Filesystem

| Path | Owner | Mode | Notes |
|---|---|---|---|
| `/bin/rustycloud` | root | `0555` | static binary, web UI embedded |
| `/data/` | `10001:10001` | `0700` | the data directory; mount a volume or host folder here |

Nothing else. No shell, no libc, no `/etc/passwd`, no CA certificates. The root filesystem may be
mounted read-only; only `/data` is written.

## Runtime configuration

| Setting | Value |
|---|---|
| User | `10001:10001` (override: `--user UID:GID` / compose `user:`) |
| Entrypoint | `["/bin/rustycloud"]` |
| Default command | `["serve"]` |
| Working directory | `/` |
| Environment | `PATH=/bin`, `RUSTYCLOUD_DATA_DIR=/data`, `RUSTYCLOUD_LISTEN=0.0.0.0:8080` |
| Exposed port | `8080/tcp` |
| Stop signal | `SIGTERM` — drains in-flight requests for up to 10 s; use a stop timeout ≥ 15 s |
| Health check | `CMD /bin/rustycloud healthcheck`, interval 30 s, timeout 5 s, start period 10 s, retries 3 |
| Volumes | none declared (mount `/data` explicitly) |
| Capabilities needed | none (`--cap-drop ALL` works); port 8080 is unprivileged |

All server settings work as on a native install (`specs/001-personal-cloud-mvp/contracts/cli-and-config.md`):
`RUSTYCLOUD_*` environment variables, or a settings file mounted at
`/etc/rustycloud/rustycloud.toml` (or anywhere, with `RUSTYCLOUD_CONFIG`). Environment
variables override the file, as natively. Because the image sets `RUSTYCLOUD_DATA_DIR` and
`RUSTYCLOUD_LISTEN`, those two keys in a mounted file are overridden by the image defaults unless
the same variables are set at `docker run` / in compose.

## Operator commands

Run inside a running container (`<c>` = container name; compose: `docker compose exec rustycloud`):

| Task | Command |
|---|---|
| Print the first-run setup token | `docker exec <c> rustycloud setup-token` |
| Export metadata to a host file | `docker exec <c> rustycloud export > rustycloud-export.json` |
| Reset a password (prompts) | `docker exec -it <c> rustycloud admin reset-password <user>` |
| Reset a password (scripted) | `printf '%s\n' "$pw" \| docker exec -i <c> rustycloud admin reset-password <user> --password-stdin` |
| Check health by hand | `docker exec <c> rustycloud healthcheck; echo $?` |
| Version | `docker run --rm ghcr.io/jesuspinar/rustycloud:<tag> --version` |

## Startup failures (exit code 1, message on stderr)

| Condition | Message (shape) |
|---|---|
| `/data` cannot be created | `cannot create data directory /data: <os error>` (existing) |
| `/data` not writable | `data directory /data is not writable by uid <uid>, gid <gid>: <os error>. Make it writable for that user, e.g. chown -R <uid>:<gid> <host folder>, or run the container with --user matching the folder's owner` |
| `/data` in use | `data directory /data is already in use by another running rustycloud (lock: /data/rustycloud.lock)` |

`(uid <uid>, gid <gid>)` is omitted where the IDs cannot be read.

## Startup log lines (new or changed)

| Level | When | Text |
|---|---|---|
| WARN | no user exists | `First-run setup: open <url>/setup and enter the token from /data/setup-token (or print it with: rustycloud setup-token)` |
| WARN | in a container and `/data` is not a mounted volume | `data directory /data is not a mounted volume: everything stored is lost when the container is removed. Mount a volume or host folder at /data (see docs/docker.md)` |

"In a container" means `/.dockerenv` or `/run/.containerenv` exists. "Not a mounted volume" means
`/data` is on the same device as `/`.

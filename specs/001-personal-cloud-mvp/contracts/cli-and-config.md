# Contract: Command line and configuration

Implements FR-014 (first-run setup), FR-021 (single program, one config file), FR-022 (export)
and FR-023 (no telemetry).

## Command line

```text
rustycloud [--config <FILE>] [COMMAND]

Commands:
  serve                          Run the server (default when no command is given)
  export [--output <FILE>] [--include-credentials]
                                 Write all account, app-password and trash metadata as JSON
                                 (contracts/export.schema.json) to FILE or stdout
  admin reset-password <USERNAME> [--password-stdin]
                                 Set a new password for USERNAME and end their sessions.
                                 Prompts twice on a TTY, or reads one line from stdin.
                                 Recovery path for a locked-out administrator.
  healthcheck                    Ask the running server on this machine for GET /healthz:
                                 exit 0 if healthy, 1 otherwise (container health check)
  setup-token                    Print the first-run setup token; exit 1 once setup is done
  --version, --help
```

| Exit code | Meaning |
|---|---|
| 0 | Success |
| 1 | Runtime error (message on stderr) |
| 2 | Usage or configuration error (invalid key, unreadable file, bad value) |

- `export` and `admin` commands work while the server is running (SQLite WAL).
- `--include-credentials` adds Argon2id password hashes (PHC strings) for migration. App-password
  hashes are never exported.

## Startup behavior (`serve`)

The `healthcheck` and `setup-token` commands and the data-directory lock in step 2 were added by
[005-docker-deployment](../../005-docker-deployment/contracts/cli-additions.md).

1. Load configuration (below). Invalid configuration → exit 2 with the offending key named.
2. Create `data_dir` if missing. Open `<data_dir>/rustycloud.lock` (create, mode `0600`) and take an
   exclusive non-blocking lock, held until exit: not writable → exit 1 naming the directory, the
   process's uid/gid and a `chown` hint; already locked → exit 1 "already in use by another running
   rustycloud". In a container whose `data_dir` is not a mounted volume, log a WARN. Then open or
   create `rustycloud.db` and apply pending migrations automatically (Principle II).
3. Reconcile trash rows with `users/*/trash/`, remove stale `uploads/*.part` (> 24 h), start the
   usage scan in the background.
4. If no user exists, generate the setup token, write it to `<data_dir>/setup-token` (mode
   `0600`, replacing any earlier file) and log (level WARN, always shown):
   `First-run setup: open <public_url or http://<listen>>/setup and enter the token from <data_dir>/setup-token (or print it with: rustycloud setup-token)`.
   The token itself is never logged (Principle IV, research R8). The file is deleted when setup
   completes.
5. If `public_url` is unset or not `https://`, log a WARN recommending HTTPS (see quickstart).
6. Serve until SIGINT/SIGTERM, then finish in-flight requests for up to 10 s.

## Configuration

Sources, later overriding earlier:

1. Built-in defaults
2. TOML file: `--config <FILE>`, else `$RUSTYCLOUD_CONFIG`, else `./rustycloud.toml`, else
   `/etc/rustycloud/rustycloud.toml`. Running without any file is allowed.
3. Environment variables `RUSTYCLOUD_<KEY>`, with `__` for nesting (e.g. `RUSTYCLOUD_LOG__LEVEL=debug`)

| Key | Type | Default | Meaning |
|---|---|---|---|
| `listen` | socket address | `"0.0.0.0:8080"` | Address and port to bind |
| `data_dir` | path | `"./data"` | Database and user files (data-model.md layout) |
| `public_url` | URL | unset | External URL. When `https`, forces `Secure` cookies (they are also set automatically for browsers on HTTPS, research R6). Used in log hints. |
| `trusted_proxies` | list of IPs/CIDRs | `[]` | Peers whose `X-Forwarded-For` / `X-Forwarded-Proto` are trusted. Set it behind a reverse proxy, or all clients share the proxy's IP for sign-in throttling (research R7). |
| `log.level` | `error`…`trace` | `"info"` | Log verbosity (`RUST_LOG` syntax also accepted) |
| `log.format` | `text` or `json` | `"text"` | Structured log output to stdout |
| `sharing.public_links` | bool | `true` | Public share links (spec 008). When `false`, no links can be created and existing links stop working until it is turned back on; link settings are kept. |

Example `rustycloud.toml`:

```toml
listen = "127.0.0.1:8080"
data_dir = "/var/lib/rustycloud"
public_url = "https://cloud.example.com"
trusted_proxies = ["127.0.0.1"]

[log]
format = "json"

[sharing]
public_links = true
```

There is deliberately **no** setting for telemetry, update checks or remote calls (FR-023):
rustycloud makes no outbound network connections.

## HTTP surface outside `/api` and `/dav`

| Path | Auth | Purpose |
|---|---|---|
| `GET /healthz` | public | `200 ok` when the DB is reachable, otherwise `503`. No version or user data. |
| `GET /assets/*` | public | Embedded frontend bundle (contains no user data) |
| `GET /s/*` | public | SPA `index.html` for share pages (spec 008), with `X-Robots-Tag: noindex, nofollow, noarchive`. Logged as `/s/[link]`. |
| `GET /*` (other) | public | SPA `index.html`. The app redirects to `/login` when `/api/v1/me` returns 401. |

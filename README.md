# rustycloud

A small, self-hosted file cloud: a deliberately small alternative to Nextcloud. It ships as one
program with the web interface and database built in, and keeps your files as plain files on disk.

- **Files in the browser**: upload files and whole folders (drag and drop), rename, move,
  copy, download (also as ZIP), and a trash that keeps deleted items for 30 days.
- **Files in the apps you already use**: file managers (GNOME Files, Dolphin, Finder, Windows
  Explorer), phone apps and sync tools such as rclone connect over **WebDAV**, each device
  with its own revocable app password.
- **Your data stays yours**: files live under `data/users/<name>/files/` exactly as you see them,
  so they remain usable without rustycloud. No telemetry, no outbound connections.
- **Secure by default**: no default credentials (first-run setup needs a one-time token),
  Argon2id passwords, throttled sign-ins, path confinement, and credentials never written to logs.

Version 1 is about files only: no calendars, contacts, sharing links or plugins.

> **Status**: in development on branch `001-personal-cloud-mvp`. Browser file management
> (Story 1) and WebDAV access (Story 2) are done. Still to come: the administrator's user
> management and storage limits UI (Story 3), changing your own password, the `export` and
> `admin reset-password` commands, release packaging and install docs. See
> [the task list](specs/001-personal-cloud-mvp/tasks.md).

## Run it locally

### With Nix (recommended)

The repository's `flake.nix` provides the exact toolchain: Rust, Node.js 24, cargo-deny and
litmus.

```bash
nix develop                                   # enter the dev shell

(cd frontend && npm ci && npm run build)      # build the web UI into frontend/dist
RUSTYCLOUD_LISTEN=127.0.0.1:8080 cargo run -- serve
```

### Without Nix

You need Rust 1.94 or newer (edition 2024) and Node.js 24. The same commands then work in a
normal shell.

### First-run setup

On a fresh data directory the server prints a line like this and waits:

```text
WARN First-run setup: open http://127.0.0.1:8080/setup and enter the token from ./data/setup-token
```

1. Open <http://127.0.0.1:8080/setup>.
2. Paste the token: `cat ./data/setup-token`. It is never printed in the log, on purpose.
3. Choose the administrator's username and a password (at least 10 characters).

You land in your empty file list, and the token file is deleted. The second warning, about
HTTPS, is expected locally. Put rustycloud behind an HTTPS reverse proxy before exposing it
beyond your own network.

Things worth knowing:

- Everything lives in `./data` by default: `rustycloud.db` plus `users/<name>/files/` and
  `users/<name>/trash/`. To start over, stop the server and use another directory:
  `RUSTYCLOUD_DATA_DIR=/tmp/rc-test cargo run -- serve`. Deleting `./data` deletes the files in it.
- Without `RUSTYCLOUD_LISTEN`, the server listens on `0.0.0.0:8080`, which is every interface,
  so other devices on your network can reach it.
- Stop it with Ctrl+C. It finishes running requests for up to 10 seconds.

### Connect a WebDAV client

1. In the web UI, open **Settings → App passwords → New app password**, and name the device.
2. Copy the password. It is shown only once.
3. In the client, use:
   - **Server**: `http://127.0.0.1:8080/dav/`, or `dav://` / `davs://` in GNOME Files and Dolphin
   - **Username**: your rustycloud username
   - **Password**: the app password, never your account password

For rclone, create a `webdav` remote with `url = http://127.0.0.1:8080/dav/` and `vendor = other`.

To test from a phone or another computer, listen on your LAN address instead, for example
`RUSTYCLOUD_LISTEN=0.0.0.0:8080`, and use `http://<your-ip>:8080/dav/`.

## Configuration

Settings come from built-in defaults, then a TOML file, then environment variables, each
overriding the one before. The file is `--config <FILE>`, else `$RUSTYCLOUD_CONFIG`, else
`./rustycloud.toml`, else `/etc/rustycloud/rustycloud.toml`. No file is needed.

| Key | Environment variable | Default | Meaning |
|---|---|---|---|
| `listen` | `RUSTYCLOUD_LISTEN` | `0.0.0.0:8080` | Address and port to bind |
| `data_dir` | `RUSTYCLOUD_DATA_DIR` | `./data` | Database and user files |
| `public_url` | `RUSTYCLOUD_PUBLIC_URL` | unset | External URL, e.g. `https://cloud.example.com` |
| `trusted_proxies` | `RUSTYCLOUD_TRUSTED_PROXIES='["127.0.0.1"]'` | `[]` | Reverse proxies whose `X-Forwarded-For` is trusted (IPs or CIDRs) |
| `log.level` | `RUSTYCLOUD_LOG__LEVEL` | `info` | `error`, `warn`, `info`, `debug` or `trace` |
| `log.format` | `RUSTYCLOUD_LOG__FORMAT` | `text` | `text` or `json` |

```toml
# rustycloud.toml
listen = "127.0.0.1:8080"
data_dir = "/var/lib/rustycloud"
public_url = "https://cloud.example.com"
trusted_proxies = ["127.0.0.1"]
```

Full reference: [contracts/cli-and-config.md](specs/001-personal-cloud-mvp/contracts/cli-and-config.md).

## Development

### Working on the web UI

Run the server as above, and Vite's dev server next to it for instant reloads:

```bash
cargo run -- serve              # terminal 1: API and WebDAV on :8080
cd frontend && npm run dev      # terminal 2: open http://localhost:5173
```

Vite forwards `/api` and `/dav` to `127.0.0.1:8080`, so the server must listen there. Debug builds
read `frontend/dist` from disk, so after `npm run build` the server on `:8080` serves the new UI
without being recompiled. Release builds (`cargo build --release`) embed it in the binary.

After changing [the API contract](specs/001-personal-cloud-mvp/contracts/openapi.yaml), run
`npm run gen:api` in `frontend/` to regenerate the TypeScript types.

### Checks

All of these must pass before a merge:

```bash
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test                                   # unit and integration tests (the server runs in-process)
cargo deny check                             # advisories, licenses, banned crates
(cd frontend && npm run lint && npm test)
scripts/litmus.sh                            # WebDAV conformance against a temporary server
```

The two 10 GB large-file tests are skipped by default. Run them with
`cargo test -- --ignored large_file`; they need about 10 GB of free disk.

### Layout

```text
crates/rustycloud-core/   domain logic, no HTTP: config, accounts, auth, storage, trash, quota
crates/rustycloud/        HTTP layer (axum): web API, WebDAV, embedded UI, the binary, integration tests
frontend/                 web UI (React, TypeScript, shadcn/ui, Vite)
scripts/litmus.sh         WebDAV conformance run
specs/001-personal-cloud-mvp/
                          specification, plan, research, data model, contracts and tasks
```

Design documents: [spec](specs/001-personal-cloud-mvp/spec.md) ·
[plan](specs/001-personal-cloud-mvp/plan.md) ·
[research](specs/001-personal-cloud-mvp/research.md) ·
[data model](specs/001-personal-cloud-mvp/data-model.md) ·
[web API](specs/001-personal-cloud-mvp/contracts/openapi.yaml) ·
[WebDAV](specs/001-personal-cloud-mvp/contracts/webdav.md) ·
[validation walkthrough](specs/001-personal-cloud-mvp/quickstart.md)

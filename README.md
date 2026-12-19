<div align="center">

# rustycloud

**A small, self-hosted file cloud. One program, your files as plain files on disk.**

[![Rust 1.94+](https://img.shields.io/badge/Rust-1.94%2B-b7410e?style=flat-square&logo=rust)](https://www.rust-lang.org)
[![Docker image](https://img.shields.io/badge/ghcr.io-rustycloud-2496ed?style=flat-square&logo=docker&logoColor=white)](https://github.com/jesuspinar/rustycloud/pkgs/container/rustycloud)
[![WebDAV](https://img.shields.io/badge/WebDAV-supported-4c9a2a?style=flat-square)](#connect-a-webdav-client)
![Version](https://img.shields.io/badge/version-0.1.1-555?style=flat-square)

[Features](#features) • [Screenshots](#screenshots) • [Get started](#get-started) • [Configuration](#configuration) • [Development](#development)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/files-dark.png">
  <img src="docs/screenshots/files-light.png" alt="The rustycloud file list in the browser" width="900">
</picture>

</div>

rustycloud is a deliberately small alternative to Nextcloud for a household or a small team. It
ships as a single binary (or a ~7 MB container image) with the web interface and database built
in, and keeps every file under `data/users/<name>/files/` exactly as you see it, so your data
stays usable without rustycloud.

> [!NOTE]
> rustycloud is about files only: no calendars, contacts or plugins.

## Features

- **Files in the browser**: upload files and whole folders with drag and drop, rename, move, copy,
  download (also as ZIP), and a trash that keeps deleted items for 30 days.
- **Built-in viewer**: JPEG, PNG, GIF, WebP, AVIF, BMP and SVG images and PDF documents open in the
  browser. Step through a folder with the arrow keys or a swipe, zoom, jump to a PDF page.
- **Text and Markdown editor**: `.txt` and `.md` files up to 5 MB, with a side-by-side Markdown
  preview. A change made on another device is never silently overwritten: you choose to save a
  copy, replace or reload. Line endings and encoding are kept.
- **Edits survive a lost connection**: saving while the server is unreachable keeps the text in the
  browser and uploads it as soon as the server answers again.
- **Public links**: share a file or folder with anyone, no account needed. Links can expire,
  ask for a password, or let visitors upload into a folder (never change or delete). See and
  revoke every link under **Shared links**; an operator can turn links off for the whole server.
- **WebDAV**: GNOME Files, Dolphin, Finder, Windows Explorer, phone apps and rclone connect
  directly, each device with its own revocable app password.
- **Phone layout, light and dark mode**: the interface adapts below 768 px and follows your
  device's theme, or keeps one fixed under **Settings → Appearance**.
- **Accounts and storage limits**: the administrator creates accounts, sets per-user quotas, and
  can disable or reset an account. Every user sees only their own files.
- **Secure by default**: no default credentials, Argon2id passwords, throttled sign-ins, path
  confinement, credentials never written to logs. No telemetry, no outbound connections.

## Screenshots

| Photo viewer | Markdown editor with preview |
|---|---|
| ![Image viewer showing a landscape photo with zoom and download controls](docs/screenshots/viewer.png) | ![Markdown file open side by side with its formatted preview](docs/screenshots/editor.png) |
| **Accounts and storage limits** | **Phone layout** |
| ![Users page listing four accounts with their role and storage use](docs/screenshots/admin.png) | <img src="docs/screenshots/phone-files.png" alt="The file list on a phone-sized screen" width="260"> |

Screenshots are taken at a 2× device scale factor. To regenerate them, see
[`scripts/readme-screenshots.py`](scripts/readme-screenshots.py).

## Get started

### Run with Docker

```bash
docker run -d --name rustycloud -p 8080:8080 -v rustycloud-data:/data \
  --restart unless-stopped --stop-timeout 15 ghcr.io/jesuspinar/rustycloud:latest
docker exec rustycloud rustycloud setup-token   # then open http://<this-machine>:8080/setup
```

The image is built for `x86_64` and `aarch64`. [docs/docker.md](docs/docker.md) covers keeping
files in a folder of your choice, a Docker Compose setup with automatic HTTPS, upgrades, backups
and the admin commands.

### Install on a server

[docs/install.md](docs/install.md) goes from a fresh Linux machine to rustycloud behind HTTPS in
about 15 minutes, with a static binary, a hardened systemd unit and an optional Caddy reverse
proxy:

```bash
sudo install -m 0755 rustycloud-x86_64-linux-musl /usr/local/bin/rustycloud
sudo install -D -m 0644 docs/examples/rustycloud.toml /etc/rustycloud/rustycloud.toml
sudo install -m 0644 docs/examples/rustycloud.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now rustycloud
sudo cat /var/lib/rustycloud/setup-token     # then open https://<your-server>/setup
```

### Run it locally

The repository's `flake.nix` provides the exact toolchain (Rust, Node.js 24, cargo-deny,
litmus). Without Nix, install Rust 1.94+ and Node.js 24 and run the same commands.

```bash
nix develop                                   # enter the dev shell
(cd frontend && npm ci && npm run build)      # build the web UI into frontend/dist
RUSTYCLOUD_LISTEN=127.0.0.1:8080 cargo run -- serve
```

### First-run setup

On a fresh data directory the server waits for an administrator account:

1. Open <http://127.0.0.1:8080/setup>.
2. Paste the setup token from `./data/setup-token` (or print it with `rustycloud setup-token`).
3. Choose the administrator's username and a password of at least 10 characters.

You land in your empty file list, and the token file is deleted.

> [!NOTE]
> The setup token is never printed in the log, on purpose.

> [!WARNING]
> Without `RUSTYCLOUD_LISTEN`, the server listens on `0.0.0.0:8080`, reachable from every device
> on your network. Put it behind an HTTPS reverse proxy before exposing it beyond your own
> network.

Everything lives in `./data` by default: `rustycloud.db` plus `users/<name>/files/` and
`users/<name>/trash/`. To try things on a clean slate, point `RUSTYCLOUD_DATA_DIR` at another
folder. Ctrl+C stops the server after finishing running requests (up to 8 seconds).

### Connect a WebDAV client

1. In the web UI, open **Settings → App passwords → New app password** and name the device.
2. In the client, use:
   - **Server**: `http://127.0.0.1:8080/dav/` (`dav://` or `davs://` in GNOME Files and Dolphin)
   - **Username**: your rustycloud username
   - **Password**: the app password, never your account password

> [!IMPORTANT]
> An app password is shown only once. Copy it before closing the dialog.

For rclone, create a `webdav` remote with `url = http://127.0.0.1:8080/dav/` and
`vendor = other`.

### Use it on a phone

Open `http://<your-ip>:8080` in the phone's browser (with the server listening on your LAN
address). Files show as a list: tap to open, long-press to select several, and use each item's
**⋮** button for the other actions. In the viewer, swipe for the next photo and pinch to zoom;
the back gesture closes the viewer, the editor or a selection.

> [!TIP]
> Text follows the browser's text-size setting. On iPhone, use Safari's **aA** menu: the
> system-wide text size does not apply to web pages.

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
| `sharing.public_links` | `RUSTYCLOUD_SHARING__PUBLIC_LINKS` | `true` | Allow public share links; `false` disables creating them and stops existing links (their settings are kept) |

```toml
# rustycloud.toml
listen = "127.0.0.1:8080"
data_dir = "/var/lib/rustycloud"
public_url = "https://cloud.example.com"
trusted_proxies = ["127.0.0.1"]
```

Full reference: [contracts/cli-and-config.md](specs/001-personal-cloud-mvp/contracts/cli-and-config.md).

### Commands

```text
rustycloud [--config FILE] [serve]                       run the server (the default)
rustycloud setup-token                                   print the first-run setup token
rustycloud healthcheck                                   exit 0 if the local server answers /healthz
rustycloud export [--output FILE] [--include-credentials]
                                                         account, app-password and trash metadata as JSON
rustycloud admin reset-password USERNAME [--password-stdin]
                                                         set a new password and end that user's sessions
```

`export` and `admin` work while the server is running. The export follows
[export.schema.json](specs/001-personal-cloud-mvp/contracts/export.schema.json), never contains
app-password hashes, and contains account password hashes only with `--include-credentials`.
`admin reset-password` is the way back in for a locked-out administrator. On a systemd install,
run both as the service's user ([docs/install.md](docs/install.md#running-commands-next-to-the-service)).

## Development

### Working on the web UI

```bash
cargo run -- serve              # terminal 1: API and WebDAV on :8080
cd frontend && npm run dev      # terminal 2: open http://localhost:5173
```

Vite forwards `/api` and `/dav` to `127.0.0.1:8080`. Debug builds read `frontend/dist` from disk,
so after `npm run build` the server serves the new UI without being recompiled; release builds
embed it in the binary. After changing [the API contract](specs/001-personal-cloud-mvp/contracts/openapi.yaml),
run `npm run gen:api` in `frontend/` to regenerate the TypeScript types.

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

- The two 10 GB large-file tests are skipped by default: `cargo test -- --ignored large_file`
  runs them (about 10 GB of free disk needed).
- `scripts/perf.sh <binary> <work dir>` runs the transfer, large-folder and 1 GB-memory checks;
  results are in [perf-results.md](specs/001-personal-cloud-mvp/perf-results.md).
- `scripts/docker-smoke.sh result [step]` checks the container image and the compose example
  after `nix build .#docker-image` (steps: `image`, `run`, `compose`, `stop`, `admin`, `all`).

### Releasing

- **Binaries**: `nix build .#x86_64-linux-musl` and `nix build .#aarch64-linux-musl` each give one
  statically linked executable with the web UI inside, attached to the GitHub release.
  `nix build` alone builds for the current machine.
- **Container images**: pushing a version tag (`git tag v0.1.1 && git push origin v0.1.1`)
  runs `.github/workflows/release-image.yml`, which builds both architectures and publishes
  `ghcr.io/jesuspinar/rustycloud:<version>` and `:latest` with the job's own short-lived token.
  The tag must match the version in `Cargo.toml`. Run `scripts/docker-smoke.sh` first. The
  workflow runs `scripts/release-image.sh <version>`, which also works locally from the dev
  shell after `crane auth login ghcr.io --password-stdin`.

### Project layout

```text
crates/rustycloud-core/   domain logic, no HTTP: config, accounts, auth, storage, trash, quota
crates/rustycloud/        HTTP layer (axum): web API, WebDAV, embedded UI, the binary, integration tests
frontend/                 web UI (React, TypeScript, shadcn/ui, Vite)
docs/                     install guides (systemd, Docker), example configs, README screenshots
flake.nix                 dev shell and packages (native, static x86_64/aarch64 musl, container images)
scripts/                  WebDAV conformance, performance, Docker checks, releases, screenshots
specs/                    one folder per feature: specification, plan, research, contracts, tasks
```

Design documents for v1: [spec](specs/001-personal-cloud-mvp/spec.md) ·
[plan](specs/001-personal-cloud-mvp/plan.md) ·
[research](specs/001-personal-cloud-mvp/research.md) ·
[data model](specs/001-personal-cloud-mvp/data-model.md) ·
[web API](specs/001-personal-cloud-mvp/contracts/openapi.yaml) ·
[WebDAV](specs/001-personal-cloud-mvp/contracts/webdav.md) ·
[validation walkthrough](specs/001-personal-cloud-mvp/quickstart.md). Later features (phone
layout, dark mode, viewer, Docker, editor, offline edits, public links) each have their own folder in
[`specs/`](specs/).

## License

[MIT](LICENSE).

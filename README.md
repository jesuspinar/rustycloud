# rustycloud

A small, self-hosted file cloud: a deliberately small alternative to Nextcloud. It ships as one
program with the web interface and database built in, and keeps your files as plain files on disk.

- **Files in the browser**: upload files and whole folders (drag and drop), rename, move,
  copy, download (also as ZIP), and a trash that keeps deleted items for 30 days. The interface
  follows your device's light or dark mode, or keeps one fixed under **Settings → Appearance**.
- **Photos and PDFs open in the browser**: JPEG, PNG, GIF, WebP, AVIF, BMP and SVG images and
  PDF documents open in a built-in viewer instead of downloading. Step through a folder with
  the arrow keys or a swipe, zoom in, jump to a PDF page, or download from there. The PDF
  reader is part of rustycloud and works the same on every device. Other files, including
  iPhone HEIC photos, download as before.
- **Notes and Markdown edit in the browser**: `.txt` and `.md` files up to 5 MB open in a
  simple editor. Save with **Save** or Ctrl+S / ⌘S; nothing is written until you do. If the
  file changed on another device meanwhile, rustycloud asks instead of overwriting: save as a
  copy, replace, or reload. **New text file** creates one, and Markdown files have a
  formatted **Preview** (side by side on wide screens). Line endings and encoding are kept as
  they were.
- **Files in the apps you already use**: file managers (GNOME Files, Dolphin, Finder, Windows
  Explorer), phone apps and sync tools such as rclone connect over **WebDAV**, each device
  with its own revocable app password.
- **Your data stays yours**: files live under `data/users/<name>/files/` exactly as you see them,
  so they remain usable without rustycloud. No telemetry, no outbound connections.
- **For a household or small team**: the administrator creates accounts, sets per-user storage
  limits, and can disable or reset an account. Every user sees only their own files.
- **Secure by default**: no default credentials (first-run setup needs a one-time token),
  Argon2id passwords, throttled sign-ins, path confinement, and credentials never written to logs.

Version 1 is about files only: no calendars, contacts, sharing links or plugins.

> **Status**: feature-complete for v1 on branch `001-personal-cloud-mvp`; final performance
> and client sign-off is in progress. See [the task list](specs/001-personal-cloud-mvp/tasks.md).

## Install on a server

[docs/install.md](docs/install.md) goes from a fresh Linux machine to rustycloud behind HTTPS in
about 15 minutes: a static binary, a hardened systemd unit and an optional Caddy reverse proxy.
In short:

```bash
sudo install -m 0755 rustycloud-x86_64-linux-musl /usr/local/bin/rustycloud
sudo install -D -m 0644 docs/examples/rustycloud.toml /etc/rustycloud/rustycloud.toml
sudo install -m 0644 docs/examples/rustycloud.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now rustycloud
sudo cat /var/lib/rustycloud/setup-token     # then open https://<your-server>/setup
```

Release binaries are built with Nix: `nix build .#x86_64-linux-musl` or
`nix build .#aarch64-linux-musl` gives one statically linked executable with the web UI inside.
`nix build` alone builds for the current machine.

## Run with Docker

The same program as a container image (about 7 MB, `x86_64` and `aarch64`):

```bash
docker run -d --name rustycloud -p 8080:8080 -v rustycloud-data:/data \
  --restart unless-stopped --stop-timeout 15 ghcr.io/jesuspinar/rustycloud:latest
docker exec rustycloud rustycloud setup-token   # then open http://<this-machine>:8080/setup
```

[docs/docker.md](docs/docker.md) covers keeping files in a folder of your choice, a Docker
Compose setup with automatic HTTPS that needs only your domain name, upgrades, backups and the
admin commands.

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
WARN First-run setup: open http://127.0.0.1:8080/setup and enter the token from ./data/setup-token (or print it with: rustycloud setup-token)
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
- Stop it with Ctrl+C. It finishes running requests for up to 8 seconds.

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

### Use it on a phone

Open `http://<your-ip>:8080` in the phone's browser. Below 768 pixels wide, the web UI switches
to a phone layout:

- Files and the trash show as a list. Tap a folder to open it, a photo or PDF to view it, a
  `.txt` or `.md` file to edit it, and any other file to download it. Each item's **⋮**
  button has the other actions, including **Download** for photos, PDFs and text files.
- In the editor, the text and **Save** stay above the on-screen keyboard. The back gesture
  returns to the list, asking first if there are unsaved changes.
- In the viewer, swipe left or right for the next or previous photo, pinch or double-tap to
  zoom, and use the back gesture to return to the list.
- Long-press an item to select several. Tap more items to add them, then use the bar at the
  bottom. The back gesture, or **×**, ends the selection.
- The side menu closes by itself after you choose a page.
- Text follows the browser's text-size setting. On iPhone, use Safari's **aA** menu: the
  system-wide text size does not apply to web pages.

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

## Commands

```text
rustycloud [--config FILE] [serve]                       run the server (the default)
rustycloud export [--output FILE] [--include-credentials]
                                                         account, app-password and trash metadata as JSON
rustycloud admin reset-password USERNAME [--password-stdin]
                                                         set a new password and end that user's sessions
```

`export` and `admin` work while the server is running. The export follows
[export.schema.json](specs/001-personal-cloud-mvp/contracts/export.schema.json) and never
contains app-password hashes; account password hashes only with `--include-credentials`.
`admin reset-password` is the way back in for a locked-out administrator: it prompts twice on a
terminal, or reads one line from stdin. On a systemd install, run both as the service's user
([docs/install.md](docs/install.md#running-commands-next-to-the-service)).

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
`scripts/perf.sh <binary> <work dir>` runs the transfer, large-folder and 1 GB-memory checks;
the latest results are in [perf-results.md](specs/001-personal-cloud-mvp/perf-results.md).
On a machine with Docker, `scripts/docker-smoke.sh result [step]` checks the container image and
the compose example after `nix build .#docker-image` (steps: `image`, `run`, `compose`, `stop`,
`admin`, or `all`).

### Releasing

Binaries: `nix build .#x86_64-linux-musl` and `nix build .#aarch64-linux-musl`, attached to the
GitHub release. Container images: `scripts/release-image.sh <version>` in the dev shell builds
both architectures and publishes `ghcr.io/jesuspinar/rustycloud:<version>` and `:latest` (run
`scripts/docker-smoke.sh` first; log in once with `crane auth login ghcr.io`).

### Layout

```text
crates/rustycloud-core/   domain logic, no HTTP: config, accounts, auth, storage, trash, quota
crates/rustycloud/        HTTP layer (axum): web API, WebDAV, embedded UI, the binary, integration tests
frontend/                 web UI (React, TypeScript, shadcn/ui, Vite)
docs/                     install guides (systemd, Docker) and example systemd, Caddy, config and
                          compose files
flake.nix                 dev shell and packages (native, static x86_64/aarch64 musl, container images)
scripts/litmus.sh         WebDAV conformance run
scripts/docker-smoke.sh   container image and compose checks (needs Docker)
scripts/release-image.sh  publishes the container images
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

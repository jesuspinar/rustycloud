# Installing rustycloud on a Linux server

> Using Docker? [docker.md](docker.md) is the shorter path: one command, or a compose file with
> HTTPS built in.

This guide takes a Linux machine with systemd (a VPS, a home server, a Raspberry Pi) to a
running rustycloud behind HTTPS. It takes about 15 minutes. You need `sudo` and basic
command-line skills.

rustycloud is one static program. It has no runtime dependencies, starts no other services and
makes no outbound connections. The parts:

- `/usr/local/bin/rustycloud`, the program
- `/etc/rustycloud/rustycloud.toml`, its settings
- `/var/lib/rustycloud/`, the database and everyone's files
- a systemd service that runs it as an unprivileged, sandboxed user
- optionally Caddy, which adds HTTPS with an automatic certificate

Example files for every step are in [docs/examples/](examples/).

## 1. Install the program

Download the binary for your machine (`uname -m` prints `x86_64` or `aarch64`) from the
[releases page](https://github.com/jesuspinar/rustycloud/releases), and install it:

```bash
arch=$(uname -m)    # x86_64 or aarch64
curl -fLO "https://github.com/jesuspinar/rustycloud/releases/latest/download/rustycloud-${arch}-linux-musl"
sudo install -m 0755 "rustycloud-${arch}-linux-musl" /usr/local/bin/rustycloud
rustycloud --version
```

The binaries are statically linked (musl), so they run on any distribution.

<details>
<summary>Building it yourself instead</summary>

With [Nix](https://nixos.org/download/) (flakes enabled), from a checkout of the repository:

```bash
nix build .#x86_64-linux-musl      # or .#aarch64-linux-musl, cross-built from any Linux machine
sudo install -m 0755 result/bin/rustycloud /usr/local/bin/rustycloud
```

`nix build` (the default package) builds for the current machine instead. Without Nix, see
"Run it locally" in the [README](../README.md): build the web UI with `npm`, then
`cargo build --release`.

</details>

## 2. Configure it

```bash
sudo mkdir -p /etc/rustycloud
sudo curl -fLo /etc/rustycloud/rustycloud.toml \
  https://raw.githubusercontent.com/jesuspinar/rustycloud/main/docs/examples/rustycloud.toml
sudoedit /etc/rustycloud/rustycloud.toml
```

Change `public_url` to the address people will use, for example `https://cloud.example.com`.
Leave the rest as it is if you follow this guide. The file holds no secrets.

| Setting | In the example | Why |
|---|---|---|
| `listen` | `127.0.0.1:8080` | Only the reverse proxy talks to rustycloud |
| `data_dir` | `/var/lib/rustycloud` | The directory systemd creates for the service |
| `public_url` | `https://cloud.example.com` | Used in log hints, and makes cookies `Secure` |
| `trusted_proxies` | `["127.0.0.1", "::1"]` | Trust Caddy's `X-Forwarded-For`, so sign-in throttling sees real client IPs |

All settings: [contracts/cli-and-config.md](../specs/001-personal-cloud-mvp/contracts/cli-and-config.md).

> **No reverse proxy?** For a home network without HTTPS, set `listen = "0.0.0.0:8080"`,
> remove `public_url` and `trusted_proxies`, and skip step 5. rustycloud works over plain HTTP,
> but passwords then cross the network unencrypted, and it logs a warning saying so. Opening
> rustycloud without a connection also needs HTTPS (see "Offline use" in step 5).

## 3. Run it as a service

```bash
sudo curl -fLo /etc/systemd/system/rustycloud.service \
  https://raw.githubusercontent.com/jesuspinar/rustycloud/main/docs/examples/rustycloud.service
sudo systemctl daemon-reload
sudo systemctl enable --now rustycloud
systemctl status rustycloud
```

The [unit](examples/rustycloud.service) runs rustycloud as a user that systemd creates while it
runs (`DynamicUser`), with write access to `/var/lib/rustycloud` only (`StateDirectory`,
`ProtectSystem=strict`), no capabilities and a system-call filter. On first start the log
shows:

```text
WARN First-run setup: open https://cloud.example.com/setup and enter the token from /var/lib/rustycloud/setup-token (or print it with: rustycloud setup-token)
```

`journalctl -u rustycloud -f` follows the log.

## 4. Create the administrator account

There are no default credentials. The first account is created with a one-time token that only
someone with root access on the server can read:

```bash
sudo cat /var/lib/rustycloud/setup-token
```

Open `https://cloud.example.com/setup` (or `http://<server-ip>:8080/setup` without a proxy),
paste the token, and choose the administrator's username and password (at least 10
characters). The token file is deleted once setup is done, and you land in your file list.

The token is never written to the log. If you lose it before setup, restart the service and a
new one is written.

## 5. Add HTTPS with Caddy

[Caddy](https://caddyserver.com/docs/install) obtains and renews a Let's Encrypt certificate on
its own. You need a DNS name pointing at the server, and ports 80 and 443 reachable from the
internet.

```bash
sudo apt install caddy          # Debian/Ubuntu; see Caddy's docs for other systems
sudo curl -fLo /etc/caddy/Caddyfile \
  https://raw.githubusercontent.com/jesuspinar/rustycloud/main/docs/examples/Caddyfile
sudoedit /etc/caddy/Caddyfile   # replace cloud.example.com with your name
sudo systemctl reload caddy
```

The [Caddyfile](examples/Caddyfile) forwards everything to `127.0.0.1:8080`, streams large
transfers without buffering, and sets no upload size limit. Open `https://cloud.example.com`
and sign in.

**Offline use**: rustycloud can open and edit recently used text files without a connection
only when it is reached over HTTPS (or on `localhost`), because browsers allow a site to keep
itself available offline only there. Over plain HTTP, saves made while the server is
unreachable are still kept and uploaded later while a rustycloud tab is open.

Using nginx or another proxy instead? Forward all paths and methods (WebDAV uses `PROPFIND`,
`MOVE`, `LOCK` and others), set `X-Forwarded-For` and `X-Forwarded-Proto`, remove the request
body size limit (`client_max_body_size 0;` in nginx), and turn off request buffering
(`proxy_request_buffering off;`).

## 6. Connect your devices

- **Browser**: `https://cloud.example.com`
- **File managers, phones, sync tools**: create an app password per device in
  **Settings → App passwords**, then connect to `https://cloud.example.com/dav/` with your
  username and that app password. Your account password is refused over WebDAV.

Client-by-client notes are in the [README](../README.md#connect-a-webdav-client).

### Public share links

People can share a file or folder with anyone through a link (`https://cloud.example.com/s/…`).
Anyone who has the link can open it without an account, so:

- **Use HTTPS** (section 5). Over plain HTTP, anyone watching the network can read link
  addresses and passwords.
- **Reverse-proxy logs can contain the links.** rustycloud never writes a link's secret to its
  own log (it logs `/s/[link]`), but a proxy's access log records request paths. The Caddy
  example in section 5 writes no access log, and leaves `/s/*` and `/api/v1/public/s/*` out if
  you turn one on. For other proxies, filter those paths the same way, or keep their access
  log off.
- **Turning links off.** Set this in `rustycloud.toml` (or
  `RUSTYCLOUD_SHARING__PUBLIC_LINKS=false`) and restart:

  ```toml
  [sharing]
  public_links = false
  ```

  Nobody can create links, and every existing link stops working until you turn it back on.
  Link settings are kept, and owners can still see and revoke their links.
- Disabling an account stops all of its links; deleting it deletes them.

## Day-to-day operations

### Where everything is

```text
/var/lib/rustycloud/
├── rustycloud.db              accounts, sessions, app passwords, trash records
└── users/<name>/
    ├── files/                 the user's files, exactly as they see them
    └── trash/<id>/<name>      deleted items, kept 30 days
```

Files are plain files with their real names, so they stay readable without rustycloud.
With `DynamicUser`, `/var/lib/rustycloud` is a link to `/var/lib/private/rustycloud`, which only
root can enter.

### Backups

Back up `/var/lib/rustycloud`. For a consistent copy of the database while the server runs, use
SQLite's online backup and copy the files next to it:

```bash
sudo sqlite3 /var/lib/rustycloud/rustycloud.db ".backup '/root/rustycloud-db.bak'"
sudo rsync -a /var/lib/rustycloud/users/ /backup/rustycloud-users/
```

Or stop the service (`sudo systemctl stop rustycloud`), copy the whole directory, and start it
again.

### Running commands next to the service

`export` and `admin reset-password` work while the server runs. Run them as the service's
user, so that every file in `/var/lib/rustycloud` keeps the right owner:

```bash
# Shorthand for this section
rc() {
  sudo systemd-run --quiet --wait --collect --pipe \
    -p DynamicUser=yes -p User=rustycloud -p StateDirectory=rustycloud \
    /usr/local/bin/rustycloud --config /etc/rustycloud/rustycloud.toml "$@"
}
```

- **Export the metadata** (accounts, app-password names, trash) as JSON
  ([schema](../specs/001-personal-cloud-mvp/contracts/export.schema.json)). It contains no
  secrets. Add `--include-credentials` to include password hashes for a migration:

  ```bash
  rc export > rustycloud-export.json
  ```

- **Locked out of the administrator account?** Set a new password from the server. It ends that
  account's browser sessions; app passwords keep working:

  ```bash
  read -rsp 'New password: ' pw && echo
  printf '%s\n' "$pw" | rc admin reset-password alice --password-stdin
  unset pw
  ```

### Upgrading

```bash
sudo install -m 0755 rustycloud-$(uname -m)-linux-musl /usr/local/bin/rustycloud
sudo systemctl restart rustycloud
```

Database migrations run automatically at startup. Back up first.

### Uninstalling

```bash
sudo systemctl disable --now rustycloud
sudo rm /etc/systemd/system/rustycloud.service /usr/local/bin/rustycloud
sudo rm -r /etc/rustycloud
# Only if you no longer want the files:
sudo rm -r /var/lib/private/rustycloud /var/lib/rustycloud
```

## Troubleshooting

| Symptom | Check |
|---|---|
| The service does not start | `journalctl -u rustycloud -e`. Exit code 2 means a configuration error; the message names the key. |
| `/setup` says setup is done, but nobody set it up | Someone used the token. Stop the service, inspect the accounts with `rc export`, and start over with a fresh `data_dir` if needed. |
| Every sign-in is throttled at once | `trusted_proxies` is missing, so every client appears as the proxy's IP. |
| Caddy cannot get a certificate | The DNS name must point at this server, and ports 80 and 443 must be open. `journalctl -u caddy`. |
| A WebDAV client cannot connect | Use the `/dav/` URL with an app password, not the account password. |

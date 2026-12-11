# Running rustycloud with Docker

rustycloud's container image holds one program: the same static executable as the
[release binaries](install.md), with the web interface built in. The image has no shell or
operating system, about 7 MB to download, for `x86_64` and `aarch64` (Raspberry Pi 4/5 and
other 64-bit ARM boards) under one name:

```text
ghcr.io/jesuspinar/rustycloud:latest     newest stable release
ghcr.io/jesuspinar/rustycloud:0.1.0      one exact version
```

There are two ways to run it:

- [Quick start](#quick-start): one `docker run` command, for trying rustycloud or for a home
  network.
- [Behind HTTPS with Docker Compose](#behind-https-with-docker-compose): two files and one
  setting, for a server reachable from the internet.

Docker Engine 24 or newer is needed. Podman should work the same way, with `podman` in place
of `docker`, but is not tested.

## Quick start

```bash
docker run -d --name rustycloud -p 8080:8080 -v rustycloud-data:/data \
  --restart unless-stopped --stop-timeout 15 ghcr.io/jesuspinar/rustycloud:latest
```

Wait until `docker ps` shows the container as `(healthy)`, then print the one-time setup token:

```bash
docker exec rustycloud rustycloud setup-token
```

Open `http://<this-machine>:8080/setup`, paste the token, and choose the administrator's
username and password. The token is never written to the log, and it stops working once setup
is done.

### Where your files are

Everything is in the `rustycloud-data` volume, mounted at `/data` in the container: the
database `rustycloud.db` and each person's files under `users/<name>/files/`, as ordinary files
with their real names.

To keep the data in a folder of your choice instead, mount that folder. rustycloud runs as user
and group `10001`, so give the folder to that user once:

```bash
sudo mkdir -p /srv/rustycloud && sudo chown 10001:10001 /srv/rustycloud
docker run -d --name rustycloud -p 8080:8080 -v /srv/rustycloud:/data \
  --restart unless-stopped --stop-timeout 15 ghcr.io/jesuspinar/rustycloud:latest
```

Or run rustycloud as the folder's owner, for example your own user, so that you can open the
files directly:

```bash
docker run -d --name rustycloud --user "$(id -u):$(id -g)" -p 8080:8080 -v ~/rustycloud:/data \
  --restart unless-stopped --stop-timeout 15 ghcr.io/jesuspinar/rustycloud:latest
```

If rustycloud cannot write the folder, it stops and says so:

```text
rustycloud: data directory /data is not writable by uid 10001, gid 10001: Permission denied (os error 13).
Make it writable for that user, e.g. chown -R 10001:10001 <host folder>, or run the container
with --user matching the folder's owner
```

> **Always mount a volume or folder at `/data`.** Without one, the data lives inside the
> container and is gone when the container is removed. rustycloud warns about this at startup:
> `data directory /data is not a mounted volume`.

> **Plain HTTP is for your home network.** With `-p 8080:8080`, passwords cross the network
> unencrypted. Before making rustycloud reachable from the internet, put it behind HTTPS, as
> the [compose setup](#behind-https-with-docker-compose) does.

### Settings

All [settings](../README.md#configuration) work as environment variables:

```bash
docker run … -e RUSTYCLOUD_LOG__LEVEL=debug -e RUSTYCLOUD_PUBLIC_URL=https://cloud.example.com …
```

Or mount a settings file at `/etc/rustycloud/rustycloud.toml`
(`-v ./rustycloud.toml:/etc/rustycloud/rustycloud.toml:ro`). The image sets
`RUSTYCLOUD_DATA_DIR=/data` and `RUSTYCLOUD_LISTEN=0.0.0.0:8080`, and environment variables win
over the file, so set those two with `-e` if you want to change them.

The container runs as a user without privileges, and works with the strictest options Docker
offers:

```bash
docker run … --read-only --cap-drop ALL --security-opt no-new-privileges …
```

Only one rustycloud can use a data folder at a time. A second one stops with
`data directory /data is already in use by another running rustycloud`.

## Behind HTTPS with Docker Compose

This runs rustycloud together with [Caddy](https://caddyserver.com), which gets and renews a
Let's Encrypt certificate automatically. You need:

- a DNS name pointing at the server (for example `cloud.example.com`),
- ports 80 and 443 reachable from the internet,
- Docker Compose 2.23 or newer (`docker compose version`).

In an empty folder:

```bash
curl -fLO https://raw.githubusercontent.com/jesuspinar/rustycloud/main/docs/examples/docker/compose.yaml
curl -fLo .env https://raw.githubusercontent.com/jesuspinar/rustycloud/main/docs/examples/docker/.env.example
nano .env                      # set DOMAIN=cloud.example.com
docker compose up -d
docker compose exec rustycloud rustycloud setup-token
```

Open `https://cloud.example.com/setup` and paste the token.

### Settings: `.env`, never `compose.yaml`

All your choices go in `.env`. Leave [`compose.yaml`](examples/docker/compose.yaml) as it is:
upgrades can then replace it with a newer version, and your `.env` keeps working.

| Variable | Default | Meaning |
|---|---|---|
| `DOMAIN` | **required** | The name people use, without `https://`. Without it, `docker compose up` stops with `required variable DOMAIN is missing a value` |
| `ACME_EMAIL` | none | Email for certificate expiry notices |
| `DATA_LOCATION` | `rustycloud-data` | A volume name, or a folder such as `/srv/rustycloud` (owned by `PUID:PGID`) |
| `IMAGE_TAG` | `latest` | The rustycloud version, for example `0.1.0` |
| `PUID`, `PGID` | `10001` | User and group rustycloud runs as. Change them only together with a folder in `DATA_LOCATION` owned by them |
| `LOG_LEVEL` | `info` | `error`, `warn`, `info`, `debug` or `trace` |
| `LOG_FORMAT` | `text` | `text`, or `json` for log collectors |

After changing `.env`, run `docker compose up -d` again. It recreates what changed and keeps
the data. `docker compose logs -f rustycloud` shows the log.

### What the compose file sets up

- Only Caddy is reachable from outside (ports 80 and 443). rustycloud publishes no port.
- rustycloud sits on a network with no route to the internet, read-only, without privileges.
- rustycloud's public URL is `https://$DOMAIN`, so sign-in cookies are always `Secure`.
- rustycloud trusts Caddy's `X-Forwarded-For`, so repeated failed sign-ins slow down the
  client that made them, not everyone.

The one reason to edit `compose.yaml`: if `docker compose up` reports that the address range
`172.31.240.0/28` overlaps an existing network, change it in both places it appears in the
file.

## Upgrading and pinning a version

With compose:

```bash
docker compose pull && docker compose up -d
```

With `docker run`: `docker pull ghcr.io/jesuspinar/rustycloud:latest`, then remove the container
and start it again with the same command and volume.

The new version updates the database by itself on startup. There are no manual steps between
releases.

To upgrade only when you choose, use a version instead of `latest`: `IMAGE_TAG=0.1.0` in
`.env`, or `ghcr.io/jesuspinar/rustycloud:0.1.0` with `docker run`. Change it to upgrade.

To update the compose file itself, download it again over the old one. Your `.env` stays as it
is.

When stopping, rustycloud lets running uploads and downloads finish for up to 10 seconds. The
compose file allows 15 seconds before Docker forces it. With `docker run`, pass
`--stop-timeout 15` (Docker's default is 10).

## Backups

Stop rustycloud, copy the data, start it again:

```bash
docker compose stop rustycloud          # or: docker stop rustycloud
docker run --rm -v rustycloud_rustycloud-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/rustycloud-data.tgz -C /data .
docker compose start rustycloud         # or: docker start rustycloud
```

Compose prefixes volume names with the project name (`rustycloud_rustycloud-data`). With
`docker run`, the volume is `rustycloud-data`. With a folder in `DATA_LOCATION`, back up the
folder instead.

To restore, extract the archive into an empty volume or folder the same way
(`tar xzf /backup/rustycloud-data.tgz -C /data`) and make sure it belongs to `PUID:PGID`.

## Moving between a native install and Docker

The data folder is the same in both. Copy it, then give it to the user that runs rustycloud
there:

- **Native → Docker**: stop the service, copy `/var/lib/private/rustycloud` (or your
  `data_dir`) to the new folder, `sudo chown -R 10001:10001 <folder>` (or your `PUID:PGID`), and
  mount it at `/data`.
- **Docker → native**: stop the container, copy the volume or folder to `/var/lib/rustycloud`,
  and start the service. With the [systemd unit](examples/rustycloud.service), systemd adjusts
  ownership itself (`DynamicUser`).

## Administrative commands

`export` and `admin reset-password` work while rustycloud runs. Run them inside the container
(with compose, write `docker compose exec rustycloud` instead of `docker exec rustycloud`):

| Task | Command |
|---|---|
| Print the first-run setup token | `docker exec rustycloud rustycloud setup-token` |
| Export accounts, app-password names and trash as JSON | `docker exec rustycloud rustycloud export > rustycloud-export.json` |
| Set a new password (prompts twice) | `docker exec -it rustycloud rustycloud admin reset-password alice` |
| Check health by hand | `docker exec rustycloud rustycloud healthcheck && echo healthy` |
| Show the version | `docker exec rustycloud rustycloud --version` |

The export is written by your shell (`>`), so the file lands on the host, not in the container.
It follows the [export schema](../specs/001-personal-cloud-mvp/contracts/export.schema.json) and
holds no secrets unless you add `--include-credentials`.

`reset-password` is the way back in for a locked-out administrator. It ends that account's
browser sessions; app passwords keep working. `-it` is needed for the password prompt. In a
script, pipe the password instead:

```bash
printf '%s\n' "$pw" | docker exec -i rustycloud rustycloud admin reset-password alice --password-stdin
```

## Building the image yourself

With [Nix](https://nixos.org/download/) (flakes enabled), from a checkout of the repository:

```bash
nix build .#docker-image && docker load < result
```

This builds for the current machine. `.#docker-image-amd64` and `.#docker-image-arm64` build
either one, from any Linux machine. The image is tagged
`ghcr.io/jesuspinar/rustycloud:<version>`.

Without Nix installed, use Nix's own image:

```bash
docker run --rm -v "$PWD":/src -w /src nixos/nix sh -c \
  "nix --extra-experimental-features 'nix-command flakes' build .#docker-image && cp -L result rustycloud-image.tar.gz"
docker load < rustycloud-image.tar.gz
```

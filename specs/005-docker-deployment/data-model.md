# Data Model: Docker Deployment

**Feature**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

This feature adds **no database tables, columns, migrations or export fields**. The export
format (`specs/001-personal-cloud-mvp/contracts/export.schema.json`) is unchanged. What it adds is
one file in the data directory and the deployment-side entities below.

## Data directory (changed)

Layout as in `specs/001-personal-cloud-mvp/data-model.md`, plus one file:

```text
<data_dir>/                    /data in the image
├── rustycloud.db (+ -wal, -shm)
├── setup-token                only until first-run setup completes
├── rustycloud.lock            NEW: empty; locked exclusively while `serve` runs (research R6)
├── uploads/*.part
└── users/<name>/{files,trash}/
```

`rustycloud.lock`

- Created by `serve` with mode `0600` if missing; never deleted (an unlocked leftover file is
  harmless and reused).
- Holds no data. The lock is an OS file lock (`flock` semantics), released by the kernel when the
  process exits for any reason.
- Not taken by `export`, `admin` or `setup-token`.
- Moving a data directory between native and container installs: copy the whole directory,
  including or excluding this file — both work. Ownership must match the target's process user
  (`chown -R`), see SC-006 in [quickstart.md](./quickstart.md).

## Container image

| Attribute | Value |
|---|---|
| Name | `ghcr.io/jesuspinar/rustycloud` |
| Tags | `<version>` (exact, e.g. `0.1.0`, multi-architecture); `latest` (newest stable) |
| Architectures | `linux/amd64`, `linux/arm64` |
| Contents | `/bin/rustycloud`, `/data/` (`10001:10001`, `0700`) |
| Version | `rustycloud --version` and label `org.opencontainers.image.version` equal the tag |

Lifecycle: built per architecture by Nix → pushed as `<version>-amd64` / `<version>-arm64` →
combined into `<version>` → `latest` moved to it if stable. Published tags are never overwritten.

Full contract: [contracts/container-image.md](./contracts/container-image.md).

## Environment file (`.env`)

The operator's settings for the compose deployment, copied from `.env.example`. Validation rules:

| Variable | Required | Default | Rule |
|---|---|---|---|
| `DOMAIN` | yes | — | DNS name only (no scheme, no path); compose refuses to start when unset or empty |
| `ACME_EMAIL` | no | empty | an email address, or empty for none |
| `DATA_LOCATION` | no | `rustycloud-data` | a volume name, or an absolute host path (bind mount) |
| `IMAGE_TAG` | no | `latest` | a published tag |
| `PUID`, `PGID` | no | `10001` | numeric IDs; with a bind mount, the host folder must belong to them |
| `LOG_LEVEL` | no | `info` | `error`, `warn`, `info`, `debug` or `trace` (passed to the log filter as is; an empty value exits 2) |
| `LOG_FORMAT` | no | `text` | `text` or `json` (validated by rustycloud: exit 2 otherwise) |

Relationship: `.env` → compose interpolation → container environment (`RUSTYCLOUD_PUBLIC_URL`,
`RUSTYCLOUD_LOG__*`), image tag, `user:` and the `/data` mount. Replacing `compose.yaml` with a
newer version never touches `.env`.

Full contract: [contracts/compose-env.md](./contracts/compose-env.md).

# Contract: Compose example and `.env`

Implements FR-016 to FR-019, FR-017a and FR-017b. Rationale: [research.md](../research.md) R9.

## Files

| Path in repository | Operator copies to | Edited by operator |
|---|---|---|
| `docs/examples/docker/compose.yaml` | `<dir>/compose.yaml` | **never** (replaced on upgrade) |
| `docs/examples/docker/.env.example` | `<dir>/.env` | yes: only the values they change |

Needs Docker Compose ≥ 2.23 (inline `configs.content`). Commands run in `<dir>`.

## `.env` variables (exactly these; FR-017b)

| Variable | Required | Default | Effect |
|---|---|---|---|
| `DOMAIN` | **yes** | — | Caddy serves `https://$DOMAIN`; rustycloud gets `RUSTYCLOUD_PUBLIC_URL=https://$DOMAIN` (cookies `Secure`) |
| `ACME_EMAIL` | no | empty | Caddy global `email` for certificate expiry notices; omitted when empty |
| `DATA_LOCATION` | no | `rustycloud-data` | mounted at `/data`: a name → named volume; an absolute path → host folder |
| `IMAGE_TAG` | no | `latest` | `ghcr.io/jesuspinar/rustycloud:$IMAGE_TAG`; set to a version to pin |
| `PUID` | no | `10001` | user ID rustycloud runs as |
| `PGID` | no | `10001` | group ID rustycloud runs as |
| `LOG_LEVEL` | no | `info` | `RUSTYCLOUD_LOG__LEVEL` |
| `LOG_FORMAT` | no | `text` | `RUSTYCLOUD_LOG__FORMAT` |

`.env.example` lists each with a one-line comment and its default, `DOMAIN` uncommented and
empty, the rest commented out.

## Behavior

| Situation | Result |
|---|---|
| `DOMAIN` unset or empty | `docker compose up` fails before creating anything: `required variable DOMAIN is missing a value: Set DOMAIN in .env to the name people use to reach rustycloud, e.g. cloud.example.com` |
| Only `DOMAIN` set | Working HTTPS deployment (SC-002) |
| Setting changed in `.env` | `docker compose up -d` recreates the affected containers; data kept |
| `compose.yaml` replaced by a newer one | Same `.env` applies unchanged |
| `IMAGE_TAG` changed | `docker compose pull && docker compose up -d` upgrades; migrations automatic |

## Fixed in `compose.yaml` (not variables)

- Services `rustycloud` and `caddy` (`caddy:2`). Only Caddy publishes ports: `80/tcp`, `443/tcp`, `443/udp`.
- `rustycloud`: `read_only: true`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`,
  `stop_grace_period: 15s`, `restart: unless-stopped`, environment
  `RUSTYCLOUD_PUBLIC_URL`, `RUSTYCLOUD_TRUSTED_PROXIES='["172.31.240.0/28"]'`, `RUSTYCLOUD_LOG__LEVEL`, `RUSTYCLOUD_LOG__FORMAT`.
- `caddy`: `cap_drop: [ALL]`, `cap_add: [NET_BIND_SERVICE]`, volumes `caddy-data`, `caddy-config`,
  `depends_on: { rustycloud: { condition: service_healthy } }`, `restart: unless-stopped`,
  inline Caddyfile:

  ```text
  {
  	${ACME_EMAIL:+email $ACME_EMAIL}
  }
  ${DOMAIN}{
  	reverse_proxy rustycloud:8080 {
  		flush_interval -1
  	}
  }
  ```
- Networks: `backend` (`internal: true`, subnet `172.31.240.0/28`; rustycloud + caddy),
  `frontend` (default bridge; caddy only).
- Volumes: `rustycloud-data`, `caddy-data`, `caddy-config`.

The single documented reason to edit `compose.yaml` is a clash of `172.31.240.0/28` with an
existing network on the host; the subnet then changes in both places it appears.

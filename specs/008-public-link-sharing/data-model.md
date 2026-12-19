# Data Model: Public Link Sharing

Extends the spec 001 schema (`crates/rustycloud-core/migrations/0001_init.sql`). Timestamps are
RFC 3339 UTC strings with whole seconds, as in 0001, so they compare correctly as text.
Decisions are in [research.md](./research.md).

## Migration `0002_shares.sql`

Applied automatically at startup like 0001 (Principle II). It only adds tables, so an older
binary cannot be started on an upgraded database. That is the existing sqlx behavior and is
documented in the release notes.

```sql
CREATE TABLE shares (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id        INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token          TEXT    NOT NULL UNIQUE CHECK (length(token) = 43),
    token_hash     BLOB    NOT NULL UNIQUE CHECK (length(token_hash) = 32),
    path           TEXT    NOT NULL CHECK (substr(path, 1, 1) = '/' AND path != '/'),
    kind           TEXT    NOT NULL CHECK (kind IN ('file', 'folder')),
    allow_upload   INTEGER NOT NULL DEFAULT 0
                   CHECK (allow_upload IN (0, 1) AND (allow_upload = 0 OR kind = 'folder')),
    password_hash  TEXT    NULL CHECK (password_hash IS NULL OR password_hash LIKE '$argon2id$%'),
    expires_at     TEXT    NULL,
    created_at     TEXT    NOT NULL,
    last_opened_at TEXT    NULL,
    unavailable_at TEXT    NULL
);

CREATE INDEX shares_user_path ON shares (user_id, path);

CREATE TABLE share_unlocks (
    token_hash BLOB    PRIMARY KEY CHECK (length(token_hash) = 32),
    share_id   INTEGER NOT NULL REFERENCES shares (id) ON DELETE CASCADE,
    created_at TEXT    NOT NULL,
    expires_at TEXT    NOT NULL
) WITHOUT ROWID;

CREATE INDEX share_unlocks_share_id ON share_unlocks (share_id);
```

`db.rs`'s migration test lists the two new tables.

## Share link (`shares`)

| Field | Meaning | Rules |
|---|---|---|
| `id` | Stable id for the owner API (`/api/v1/shares/{id}`) | Never shown to visitors. |
| `user_id` | Owner | Cascade on account delete (FR-024). |
| `token` | The secret in `/s/<token>` | `tokens::random_token()`, 256 bits (FR-004). Shown only to the owner. Never logged or exported. |
| `token_hash` | SHA-256 of `token` | The only lookup key for public requests (R3). |
| `path` | Shared item, relative to the owner's `files/` | A valid `UserPath`, not the root (FR-001). Rewritten on move, row deleted on trash (R1). |
| `kind` | `file` or `folder`, as created | Must still match at access, otherwise the link becomes unavailable (R1). |
| `allow_upload` | Visitors may add files | Folder links only. Off when created (FR-025). |
| `password_hash` | Argon2id PHC string, or null | Set with `validate_password` rules (R5). Never returned by any API. |
| `expires_at` | End of validity, or null | Null by default (FR-021). Must be in the future when set (R8). |
| `created_at` | Creation time | |
| `last_opened_at` | Last share page open | Updated at most once per 60 s (R13). |
| `unavailable_at` | When the item was found missing or of the other kind | Once set, never cleared (R1). |

### Derived state

Computed on every read, never stored:

```text
item unavailable  ← unavailable_at IS NOT NULL
expired           ← else expires_at IS NOT NULL AND now >= expires_at
active            ← otherwise
```

These are the states the owner sees (Story 2). On top of that, the **gate** for visitors also
requires an enabled owner and `sharing.public_links = true` (R4, R9, R14). Those two
conditions are not shown as link states, because they are not about the link.

### State transitions

```text
            create (POST /shares)
                    │
                    ▼
   ┌────────────► active ◄──────────────┐
   │                │  │                │
   │  expiry moved  │  │ now ≥          │ PATCH expires_at
   │  into future / │  │ expires_at     │ (future / null)
   │  cleared       │  ▼                │
   │             expired ───────────────┘
   │                │
   │   item missing / other kind found (request, owner list, startup check)
   │                ▼
   │        item unavailable  (terminal: only revoking removes it)
   │
   └── moves and renames within rustycloud keep the state and rewrite `path`

From any state:
  revoke (DELETE /shares/{id})                 → row deleted
  item, or a folder above it, sent to trash    → row deleted (FR-023)
  owner account deleted                        → row deleted (cascade)
```

## Visitor unlock (`share_unlocks`)

| Field | Meaning | Rules |
|---|---|---|
| `token_hash` | SHA-256 of the `rc_share` cookie value | 256-bit random value (R5). |
| `share_id` | Link it unlocks | Cascade on link delete. All rows for a link are deleted when its password is set, changed or removed (FR-019). |
| `created_at` | Unlock time | |
| `expires_at` | `created_at + 24 h` | The cookie has no `Max-Age`, so it also ends with the browser session. |

Expired unlocks are purged by the existing hourly job, next to expired sessions.

## Changes to existing entities

- **Entry (owner API listings only)**: gains `shared: boolean`, true when at least one link on
  exactly that path is active (FR-015). It is computed per listing with one query for the
  folder's direct children. Public listings never include it.
- **Me**: gains `public_links: boolean` (R14).
- **Config**: gains `sharing.public_links: bool`, default `true` (R14).
- **Throttles**: gains `share: FailureLimiter` (R6).
- **UserDirs**: the commit lock becomes `Arc<tokio::sync::Mutex<()>>`. New
  `scoped(&UserPath) -> Result<UserDirs>` (R2).
- **Trash and move**: `trash_locked` and `move_item` change link rows in the same transaction
  as their rename (R1). `trash_locked` keeps inserting its `trash_entries` row in that
  transaction too, replacing today's insert-then-delete-on-failure.

## Path rules for link rows

For an owner `u`, an operation on path `p`:

```sql
-- links on p and everything inside it
WHERE user_id = :u AND (path = :p OR substr(path, 1, length(:p) + 1) = :p || '/')

-- move p → q (q is the final destination, after keep_both naming)
UPDATE shares SET path = :q || substr(path, length(:p) + 1)
WHERE user_id = :u AND (path = :p OR substr(path, 1, length(:p) + 1) = :p || '/');
```

These never match `/ab` for `p = /a`, and never treat `%` or `_` in names as wildcards.

## Export (format version 2)

`rustycloud export` raises `version` to `2` and adds a `shares` array to each user (FR-034).
`specs/001-personal-cloud-mvp/contracts/export.schema.json` is updated to match. Version 2 is a
superset of version 1.

```json
"shares": [
  {
    "path": "/Holiday 2026",
    "kind": "folder",
    "created_at": "2026-12-19T10:00:00Z",
    "expires_at": null,
    "has_password": true,
    "allow_upload": false,
    "last_opened_at": "2026-12-20T08:12:00Z",
    "unavailable_at": null
  }
]
```

The export contains no `token`, `token_hash`, `password_hash` or unlocks.

## Web interface state

- **Share page** (`/s/:token[/<folder path>][?view=<name>]`): `{ token, folderPath, info:
  ShareInfo | "locked" | "unavailable" | "rate_limited", listing?, uploads[] }`. Kept in
  component state only. Nothing is stored in IndexedDB, `localStorage` or Cache Storage.
- **Owner**: share lists are fetched when needed (dialog, *Shared links* page, delete
  confirmation). Nothing is cached offline. Spec 007 offline copies are unaffected.

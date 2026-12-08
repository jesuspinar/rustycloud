# Data Model: Personal Cloud MVP

**Feature**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

rustycloud keeps two kinds of state:

1. **The filesystem is the source of truth for files.** There is no file index table. Listings,
   sizes, modification times and ETags come from the disk on every request, so files changed
   outside rustycloud show up immediately (spec edge case, Principle III).
2. **SQLite (`<data_dir>/rustycloud.db`) holds everything else**: accounts, credentials, sessions
   and trash bookkeeping.

## On-disk layout

```text
<data_dir>/
├── rustycloud.db                 # SQLite metadata (WAL mode)
├── setup-token                   # only until first-run setup completes, mode 0600 (R8)
└── users/
    └── <username>/
        ├── files/                # the user's files, exactly as they see them (FR-006)
        ├── trash/                # trashed items, each at <trash_entry.id>/<original name>
        └── uploads/              # in-progress uploads (<uuid>.part), same filesystem as files/
```

- `files/`, `trash/` and `uploads/` are opened as cap-std `Dir` capabilities (research R3).
  Nothing outside them is reachable through a user's requests.
- `uploads/` must be on the same filesystem as `files/` so commits are atomic `rename`s. Stale
  `.part` files older than 24 h are removed at startup.
- A user's directory is created when the account is created and removed when it is deleted.

## Entities

### User (`users`)

| Field | Type | Rules |
|---|---|---|
| `id` | INTEGER PK | auto-increment |
| `username` | TEXT UNIQUE NOT NULL | `^[a-z0-9][a-z0-9._-]{0,31}$`, immutable (it names the on-disk directory) |
| `password_hash` | TEXT NOT NULL | Argon2id PHC string (R6) |
| `role` | TEXT NOT NULL | `admin` or `user` |
| `enabled` | INTEGER NOT NULL | 1 or 0, default 1 |
| `quota_bytes` | INTEGER NULL | NULL = unlimited, otherwise > 0 (FR-016) |
| `created_at` | TEXT NOT NULL | RFC 3339 UTC |
| `updated_at` | TEXT NOT NULL | RFC 3339 UTC |

**Validation and invariants**

- Password length 10–256 characters (R6).
- At least one enabled `admin` must always exist. Disabling, deleting or demoting the last one is
  refused (spec edge case "Last administrator").
- The first user ever created (via setup, R8) is an `admin`.
- `used_bytes` is **not** stored. It is derived from the in-memory usage counter (R12) and
  covers `files/` plus `trash/`.

**State transitions**

```text
            create (admin)                 disable (admin)
  (none) ───────────────▶ enabled ───────────────────────▶ disabled
                            ▲  │                             │
                            │  └──── delete (admin, confirm) │
                            │              ▼                 │
                            │          (deleted) ◀───────────┘ delete (admin, confirm)
                            └──────── re-enable (admin) ─────┘
```

- **disable**: all sessions deleted. App passwords are kept but rejected while disabled. Files
  are untouched (Story 3, scenario 4).
- **delete**: requires confirmation by retyping the username. Removes sessions, app passwords,
  trash rows and `users/<username>/`.
- **password reset** (admin or CLI) and **password change** (self): update `password_hash` and
  delete every session of that user. A self-service change keeps the current session.

### Session (`sessions`)

| Field | Type | Rules |
|---|---|---|
| `token_hash` | BLOB PK | SHA-256 of the 256-bit random cookie token |
| `user_id` | INTEGER NOT NULL FK → users ON DELETE CASCADE | |
| `created_at` | TEXT NOT NULL | |
| `last_seen_at` | TEXT NOT NULL | updated at most once per minute |
| `expires_at` | TEXT NOT NULL | `last_seen_at` + 14 days (sliding) |

Index: `(user_id)` for "end all sessions of user" (FR-015). Expired rows are purged hourly.

### AppPassword (`app_passwords`)

| Field | Type | Rules |
|---|---|---|
| `id` | INTEGER PK | |
| `user_id` | INTEGER NOT NULL FK → users ON DELETE CASCADE | |
| `name` | TEXT NOT NULL | 1–64 chars, e.g. "Laptop – Dolphin" |
| `token_hash` | BLOB UNIQUE NOT NULL | SHA-256 of the generated secret (R6) |
| `created_at` | TEXT NOT NULL | |
| `last_used_at` | TEXT NULL | updated at most every 5 minutes |

- The secret is returned exactly once, at creation.
- Lookup on WebDAV Basic auth: `token_hash = sha256(password)` **and** the row's user matches the
  Basic username **and** the user is enabled.
- Revocation deletes the row (FR-011, Story 2 scenario 4).

### Entry (a file or folder; filesystem, not a table)

Exposed through the API and WebDAV with these fields:

| Field | Source |
|---|---|
| `name` | directory entry name (any Unicode except `/` and NUL, max 255 bytes, not `.`/`..`) |
| `path` | `/`-separated path relative to `files/`, starting with `/` |
| `kind` | `file` or `folder` |
| `size` | file length in bytes (folders: omitted) |
| `modified` | mtime, RFC 3339 |
| `etag` | `<ino hex>-<len hex>-<ctime ns hex>`, from one function shared by the web API and WebDAV (R1.4). A rustycloud write always yields a new inode, and clients cannot set ctime. |

Writes go to `uploads/<uuid>.part` and are atomically renamed into place on completion. Errors
or aborts remove the `.part` file (edge cases "Disk full", "Interrupted upload").

### Committing a write

A write's precondition is checked twice: when the request arrives, so it fails before any bytes
are sent, and again at commit, which is the check that decides. The commit:

1. applies a client-supplied mtime (`X-OC-Mtime`) to the `.part` file and fsyncs it, outside
   any lock;
2. takes the user's **commit lock** (one async mutex per user, held only for steps 3–4);
3. stats the target again and checks the precondition:
   - `If-Match: <etag>`: the target's current ETag is still `<etag>`, else `412`;
   - `If-Match: *`: the target still exists, else `412`;
   - `If-None-Match: *` (WebDAV) or `conflict=fail` (web API): the target is still absent, else
     `412` (WebDAV) or `409 already_exists` (web API);
   - `conflict=keep_both`: the free name (`name (1).ext`, ...) is chosen now, not earlier;
4. renames the `.part` file into place and stats the result, which becomes the response's
   Entry and `ETag`.

A failed check removes the `.part` file. Moves, copies and restores check their destination and
rename under the same lock, so no rustycloud write can slip between another write's check and
its rename (FR-008, FR-012, SC-008).

### Replacing an existing item

One rule for every route that puts something where an item already exists:

| Operation | Previous item |
|---|---|
| New content for an existing file: web `PUT /content` replacing a file, WebDAV `PUT` | Overwritten by the atomic rename and not kept (version history is out of scope) |
| Moving or copying onto an existing destination: web `/move` and `/copy` with `conflict=replace`, WebDAV `MOVE` and `COPY` with `Overwrite: T` | Sent to the trash as one entry first, then the move or copy completes |

Quota counts only the size difference for an overwritten file. A replaced destination keeps
counting while it is in the trash.

### TrashEntry (`trash_entries`)

| Field | Type | Rules |
|---|---|---|
| `id` | TEXT PK | UUID v4, also the name of the item's folder inside `trash/` (`trash/<id>/<original name>`) |
| `user_id` | INTEGER NOT NULL FK → users ON DELETE CASCADE | |
| `original_path` | TEXT NOT NULL | path relative to `files/` at deletion time |
| `kind` | TEXT NOT NULL | `file` or `folder` |
| `size_bytes` | INTEGER NOT NULL | total size (recursive for folders) at deletion |
| `deleted_at` | TEXT NOT NULL | |

Derived: `expires_at = deleted_at + 30 days` (FR-007; fixed in v1).

Restoring is a rename back into `files/`. It never changes quota usage, so it is never refused
for quota (trashed bytes are already counted).

**State transitions**

```text
  item in files/ ──delete──▶ in trash ──restore──▶ item in files/ (original path, or "… (restored)")
                               │
                               ├──purge (expired, hourly)──▶ gone
                               └──delete permanently / empty trash──▶ gone
```

## In-memory state (not persisted)

| State | Purpose | Lifetime |
|---|---|---|
| Usage counters (`user_id → bytes`) | quota checks (R12) | rebuilt at start, rescanned every 6 h |
| Failed-attempt limiters (per client IP: one for web sign-in, one for WebDAV) | throttling (R7) | process |
| WebDAV locks (`MemLs`) | LOCK/UNLOCK (R1.5) | process |
| Commit locks (`user_id → mutex`) | serialize the re-check and rename of writes ("Committing a write") | process |
| Setup token | first-run admin creation (R8). Also written to `<data_dir>/setup-token` for the operator, never logged | until setup completes |

## Requirement traceability

| Requirement | Where it lives |
|---|---|
| FR-006, SC-007 | on-disk layout, `files/` |
| FR-007 | `trash_entries` + `trash/` |
| FR-011 | `app_passwords` |
| FR-012 | ETag on Entry + conditional headers, re-checked at commit ("Committing a write") |
| FR-013–FR-017 | `users`, `sessions`, usage counters |
| FR-022 | export of `users`, `app_passwords` (no secrets), `trash_entries` (contracts/export.schema.json) |

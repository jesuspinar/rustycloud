-- rustycloud schema v1 (data-model.md). Timestamps are RFC 3339 UTC strings with whole
-- seconds, so they compare correctly as text.

CREATE TABLE users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT    NOT NULL UNIQUE
                  CHECK (length(username) BETWEEN 1 AND 32
                         AND substr(username, 1, 1) GLOB '[a-z0-9]'
                         AND username NOT GLOB '*[^a-z0-9._-]*'),
    password_hash TEXT    NOT NULL CHECK (password_hash LIKE '$argon2id$%'),
    role          TEXT    NOT NULL CHECK (role IN ('admin', 'user')),
    enabled       INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    quota_bytes   INTEGER NULL CHECK (quota_bytes IS NULL OR quota_bytes > 0),
    created_at    TEXT    NOT NULL,
    updated_at    TEXT    NOT NULL
);

CREATE TABLE sessions (
    token_hash   BLOB    PRIMARY KEY CHECK (length(token_hash) = 32),
    user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at   TEXT    NOT NULL,
    last_seen_at TEXT    NOT NULL,
    expires_at   TEXT    NOT NULL
) WITHOUT ROWID;

CREATE INDEX sessions_user_id ON sessions (user_id);

CREATE TABLE app_passwords (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name         TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
    token_hash   BLOB    NOT NULL UNIQUE CHECK (length(token_hash) = 32),
    created_at   TEXT    NOT NULL,
    last_used_at TEXT    NULL
);

CREATE INDEX app_passwords_user_id ON app_passwords (user_id);

CREATE TABLE trash_entries (
    id            TEXT    PRIMARY KEY CHECK (length(id) = 36),
    user_id       INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    original_path TEXT    NOT NULL CHECK (substr(original_path, 1, 1) = '/'),
    kind          TEXT    NOT NULL CHECK (kind IN ('file', 'folder')),
    size_bytes    INTEGER NOT NULL CHECK (size_bytes >= 0),
    deleted_at    TEXT    NOT NULL
);

CREATE INDEX trash_entries_user_id ON trash_entries (user_id, deleted_at);

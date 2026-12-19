-- Public share links (spec 008 data-model.md). Timestamps are RFC 3339 UTC strings with whole
-- seconds, as in 0001.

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

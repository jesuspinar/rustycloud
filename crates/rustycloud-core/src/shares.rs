//! Public share links (spec 008): creating, listing, changing and revoking links, finding a link
//! by its secret, keeping link paths in step with moves and deletes, and visitor unlocks.
//!
//! Decisions are in specs/008-public-link-sharing/research.md (R1, R3, R5, R8, R9, R13) and the
//! schema in its data-model.md. Tokens, unlock values and passwords are never logged here: log
//! lines carry link ids only (contract §5).

use std::collections::HashSet;
use std::sync::Arc;

use sqlx::{SqliteConnection, SqlitePool};
use time::{Duration, OffsetDateTime};

use crate::auth::password::{PasswordHasher, validate_password};
use crate::auth::tokens::{hash_token, random_token};
use crate::clock::{format_rfc3339, parse_rfc3339};
use crate::storage::UserStore;
use crate::storage::dirs::blocking;
use crate::storage::entry::Kind;
use crate::storage::path::UserPath;
use crate::{Error, Result};

/// Length of a link secret: 256 bits in base64url without padding (data-model.md, "Share link.token").
pub const TOKEN_LEN: usize = 43;
/// How long an unlock lasts at most (data-model.md, Visitor unlock `expires_at`).
pub const UNLOCK_TTL: Duration = Duration::hours(24);
/// `last_opened_at` is written at most this often (research R13).
pub const OPENED_RESOLUTION: Duration = Duration::seconds(60);

/// What the owner sees (data-model.md "Derived state").
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Active,
    Expired,
    Unavailable,
}

impl State {
    pub fn as_str(self) -> &'static str {
        match self {
            State::Active => "active",
            State::Expired => "expired",
            State::Unavailable => "unavailable",
        }
    }
}

/// A row of `shares`.
#[derive(Clone, Debug)]
pub struct Share {
    pub id: i64,
    pub user_id: i64,
    /// The secret in `/s/<token>`. Shown only to the owner, never logged or exported.
    pub token: String,
    pub path: UserPath,
    pub kind: Kind,
    pub allow_upload: bool,
    pub password_hash: Option<String>,
    pub expires_at: Option<OffsetDateTime>,
    pub created_at: OffsetDateTime,
    pub last_opened_at: Option<OffsetDateTime>,
    pub unavailable_at: Option<OffsetDateTime>,
}

impl Share {
    /// data-model.md "Derived state".
    pub fn state(&self, now: OffsetDateTime) -> State {
        if self.unavailable_at.is_some() {
            State::Unavailable
        } else if self.expires_at.is_some_and(|e| now >= e) {
            State::Expired
        } else {
            State::Active
        }
    }

    pub fn has_password(&self) -> bool {
        self.password_hash.is_some()
    }

    /// The item's current name (the last segment of its path).
    pub fn name(&self) -> &str {
        self.path.name().unwrap_or("")
    }
}

/// Options when creating a link. All default to "none" (FR-021, FR-025).
#[derive(Clone, Debug, Default)]
pub struct Options {
    pub password: Option<String>,
    pub expires_at: Option<OffsetDateTime>,
    pub allow_upload: bool,
}

/// Changes to a link. `None` leaves a field as it is; `Some(None)` removes a password or expiry.
#[derive(Clone, Debug, Default)]
pub struct Changes {
    pub password: Option<Option<String>>,
    pub expires_at: Option<Option<OffsetDateTime>>,
    pub allow_upload: Option<bool>,
}

/// A link found by its secret, with what the gate needs about its owner.
#[derive(Clone, Debug)]
pub struct Found {
    pub share: Share,
    pub owner_enabled: bool,
}

type Row = (
    i64,
    i64,
    String,
    String,
    String,
    bool,
    Option<String>,
    Option<String>,
    String,
    Option<String>,
    Option<String>,
);

/// `SELECT` of a full row (`Row`) from `shares`, followed by `$rest`.
macro_rules! select {
    ($rest:literal) => {
        concat!(
            "SELECT id, user_id, token, path, kind, allow_upload, password_hash, expires_at, \
             created_at, last_opened_at, unavailable_at FROM shares ",
            $rest
        )
    };
}

/// `WHERE` condition matching a path and everything inside it (data-model.md "Path rules").
/// Binds: `user_id`, then the path three times. Never `LIKE`: names may contain `%` and `_`.
macro_rules! under {
    () => {
        "user_id = ? AND (path = ? OR substr(path, 1, length(?) + 1) = ? || '/')"
    };
}

fn time_of(s: &str) -> Result<OffsetDateTime> {
    parse_rfc3339(s).ok_or_else(|| Error::Internal(format!("bad timestamp in shares: {s}")))
}

fn opt_time(s: Option<&str>) -> Result<Option<OffsetDateTime>> {
    s.map(time_of).transpose()
}

fn from_row(row: Row) -> Result<Share> {
    let (
        id,
        user_id,
        token,
        path,
        kind,
        allow_upload,
        password_hash,
        expires,
        created,
        opened,
        gone,
    ) = row;
    Ok(Share {
        id,
        user_id,
        token,
        path: UserPath::parse(&path)?,
        kind: if kind == "folder" {
            Kind::Folder
        } else {
            Kind::File
        },
        allow_upload,
        password_hash,
        expires_at: opt_time(expires.as_deref())?,
        created_at: time_of(&created)?,
        last_opened_at: opt_time(opened.as_deref())?,
        unavailable_at: opt_time(gone.as_deref())?,
    })
}

/// Whether `s` looks like a link secret: 43 base64url characters (contract §1).
pub fn is_token_shaped(s: &str) -> bool {
    s.len() == TOKEN_LEN
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn check_expiry(expires_at: Option<OffsetDateTime>, now: OffsetDateTime) -> Result<()> {
    match expires_at {
        Some(t) if t <= now => Err(Error::Invalid("expires_at: must be in the future".into())),
        _ => Ok(()),
    }
}

fn check_upload(allow_upload: bool, kind: Kind) -> Result<()> {
    if allow_upload && kind != Kind::Folder {
        return Err(Error::Invalid(
            "allow_upload: only folder links can allow uploads".into(),
        ));
    }
    Ok(())
}

async fn hash_password(hasher: &PasswordHasher, password: &str) -> Result<String> {
    validate_password(password)?;
    hasher.hash(password).await
}

/// Creates a link on `path` in the owner's storage (`store` holds the owner's full handles).
pub async fn create(
    store: &UserStore,
    hasher: &PasswordHasher,
    path: &UserPath,
    opts: Options,
    now: OffsetDateTime,
) -> Result<Share> {
    if path.is_root() {
        return Err(Error::Invalid(
            "path: the top level of your storage cannot be shared".into(),
        ));
    }
    let (d, p) = (Arc::clone(&store.dirs), path.clone());
    let kind = blocking(move || Ok(Kind::of(&d.stat(&p)?))).await?;
    check_expiry(opts.expires_at, now)?;
    check_upload(opts.allow_upload, kind)?;
    let password_hash = match &opts.password {
        Some(pw) => Some(hash_password(hasher, pw).await?),
        None => None,
    };
    let token = random_token();
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO shares (user_id, token, token_hash, path, kind, allow_upload, password_hash, \
         expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(store.user_id())
    .bind(&token)
    .bind(&hash_token(&token)[..])
    .bind(path.to_string())
    .bind(kind.as_str())
    .bind(opts.allow_upload)
    .bind(&password_hash)
    .bind(opts.expires_at.map(format_rfc3339))
    .bind(format_rfc3339(now))
    .fetch_one(&store.pool)
    .await?;
    tracing::info!(
        id,
        user = store.user_id(),
        kind = kind.as_str(),
        upload = opts.allow_upload,
        password = password_hash.is_some(),
        "share created"
    );
    get_for_user(&store.pool, store.user_id(), id).await
}

/// All of a user's links, newest first.
pub async fn list_for_user(pool: &SqlitePool, user_id: i64) -> Result<Vec<Share>> {
    let rows: Vec<Row> = sqlx::query_as(select!("WHERE user_id = ? ORDER BY id DESC"))
        .bind(user_id)
        .fetch_all(pool)
        .await?;
    rows.into_iter().map(from_row).collect()
}

/// One of a user's links, or `NotFound` (also for another user's link).
pub async fn get_for_user(pool: &SqlitePool, user_id: i64, id: i64) -> Result<Share> {
    let row: Option<Row> = sqlx::query_as(select!("WHERE id = ? AND user_id = ?"))
        .bind(id)
        .bind(user_id)
        .fetch_optional(pool)
        .await?;
    row.map(from_row).ok_or(Error::NotFound)?
}

/// Revokes a link: the row is deleted, so the next request through it fails (FR-013).
pub async fn revoke(pool: &SqlitePool, user_id: i64, id: i64) -> Result<()> {
    let done = sqlx::query("DELETE FROM shares WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user_id)
        .execute(pool)
        .await?;
    if done.rows_affected() == 0 {
        return Err(Error::NotFound);
    }
    tracing::info!(id, user = user_id, "share revoked");
    Ok(())
}

/// Changes a link's expiry, password or upload setting. Setting, changing or removing the
/// password ends every unlock of the link in the same transaction (FR-019).
pub async fn update(
    pool: &SqlitePool,
    hasher: &PasswordHasher,
    user_id: i64,
    id: i64,
    changes: Changes,
    now: OffsetDateTime,
) -> Result<Share> {
    let share = get_for_user(pool, user_id, id).await?;
    if let Some(expires_at) = changes.expires_at {
        check_expiry(expires_at, now)?;
    }
    if let Some(allow) = changes.allow_upload {
        check_upload(allow, share.kind)?;
    }
    let password_hash = match &changes.password {
        Some(Some(pw)) => Some(Some(hash_password(hasher, pw).await?)),
        Some(None) => Some(None),
        None => None,
    };

    let mut tx = pool.begin().await?;
    if let Some(expires_at) = changes.expires_at {
        sqlx::query("UPDATE shares SET expires_at = ? WHERE id = ?")
            .bind(expires_at.map(format_rfc3339))
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(allow) = changes.allow_upload {
        sqlx::query("UPDATE shares SET allow_upload = ? WHERE id = ?")
            .bind(allow)
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(hash) = &password_hash {
        sqlx::query("UPDATE shares SET password_hash = ? WHERE id = ?")
            .bind(hash)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        clear_unlocks(&mut tx, id).await?;
    }
    tx.commit().await?;
    tracing::info!(
        id,
        user = user_id,
        expiry = changes.expires_at.is_some(),
        password = password_hash.is_some(),
        upload = ?changes.allow_upload,
        "share changed"
    );
    get_for_user(pool, user_id, id).await
}

/// Finds a link by its secret. Malformed secrets are `None` without a lookup. The lookup is by
/// SHA-256 only (research R3).
pub async fn find_by_token(pool: &SqlitePool, token: &str) -> Result<Option<Found>> {
    type FoundRow = (
        i64,
        i64,
        String,
        String,
        String,
        bool,
        Option<String>,
        Option<String>,
        String,
        Option<String>,
        Option<String>,
        bool,
    );
    if !is_token_shaped(token) {
        return Ok(None);
    }
    let row: Option<FoundRow> = sqlx::query_as(
        "SELECT s.id, s.user_id, s.token, s.path, s.kind, s.allow_upload, s.password_hash, \
             s.expires_at, s.created_at, s.last_opened_at, s.unavailable_at, u.enabled \
             FROM shares s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?",
    )
    .bind(&hash_token(token)[..])
    .fetch_optional(pool)
    .await?;
    let Some(r) = row else {
        return Ok(None);
    };
    let owner_enabled = r.11;
    let share = from_row((r.0, r.1, r.2, r.3, r.4, r.5, r.6, r.7, r.8, r.9, r.10))?;
    Ok(Some(Found {
        share,
        owner_enabled,
    }))
}

/// Marks a link's item unavailable, once (data-model.md, Share link `unavailable_at`). It never
/// works again (research R1).
pub async fn mark_unavailable(
    pool: &SqlitePool,
    id: i64,
    reason: &str,
    now: OffsetDateTime,
) -> Result<()> {
    let done =
        sqlx::query("UPDATE shares SET unavailable_at = ? WHERE id = ? AND unavailable_at IS NULL")
            .bind(format_rfc3339(now))
            .bind(id)
            .execute(pool)
            .await?;
    if done.rows_affected() > 0 {
        tracing::info!(id, reason, "share unavailable");
    }
    Ok(())
}

/// Checks that the link's item is still where it was, and of the same kind. Otherwise marks the
/// link unavailable and returns `false` (research R1, R9). `store` holds the owner's full
/// handles.
pub async fn check_item(store: &UserStore, share: &Share, now: OffsetDateTime) -> Result<bool> {
    if share.unavailable_at.is_some() {
        return Ok(false);
    }
    let (d, p) = (Arc::clone(&store.dirs), share.path.clone());
    let found = blocking(move || match d.stat_opt(&p) {
        Ok(md) => Ok(md.map(|md| Kind::of(&md))),
        // A path that now leads outside the storage area is as good as gone.
        Err(Error::PathRejected | Error::WrongKind(_)) => Ok(None),
        Err(e) => Err(e),
    })
    .await?;
    let reason = match found {
        Some(kind) if kind == share.kind => return Ok(true),
        Some(_) => "kind",
        None => "missing",
    };
    mark_unavailable(&store.pool, share.id, reason, now).await?;
    Ok(false)
}

/// Records that the share page was opened, at most once per `OPENED_RESOLUTION` (research R13).
pub async fn touch_opened(pool: &SqlitePool, share: &Share, now: OffsetDateTime) -> Result<()> {
    if share
        .last_opened_at
        .is_some_and(|t| now - t < OPENED_RESOLUTION)
    {
        return Ok(());
    }
    sqlx::query("UPDATE shares SET last_opened_at = ? WHERE id = ?")
        .bind(format_rfc3339(now))
        .bind(share.id)
        .execute(pool)
        .await?;
    Ok(())
}

/// Rewrites the paths of links on `from` and inside it to lie under `to` (a move or rename).
/// Runs in the caller's transaction, under the commit lock (research R1).
pub async fn rewrite_paths(
    conn: &mut SqliteConnection,
    user_id: i64,
    from: &UserPath,
    to: &UserPath,
) -> Result<u64> {
    let (from, to) = (from.to_string(), to.to_string());
    let done = sqlx::query(concat!(
        "UPDATE shares SET path = ? || substr(path, length(?) + 1) WHERE ",
        under!()
    ))
    .bind(&to)
    .bind(&from)
    .bind(user_id)
    .bind(&from)
    .bind(&from)
    .bind(&from)
    .execute(conn)
    .await?;
    Ok(done.rows_affected())
}

/// Deletes the links on `path` and inside it (the item went to the trash, FR-023). Runs in the
/// caller's transaction, under the commit lock. Returns the ids, for logging.
pub async fn delete_under(
    conn: &mut SqliteConnection,
    user_id: i64,
    path: &UserPath,
) -> Result<Vec<i64>> {
    let p = path.to_string();
    let ids: Vec<i64> = sqlx::query_scalar(concat!(
        "DELETE FROM shares WHERE ",
        under!(),
        " RETURNING id"
    ))
    .bind(user_id)
    .bind(&p)
    .bind(&p)
    .bind(&p)
    .fetch_all(conn)
    .await?;
    Ok(ids)
}

/// Names of the direct children of `folder` that have at least one active link
/// (data-model.md, "Entry.shared").
pub async fn shared_children(
    pool: &SqlitePool,
    user_id: i64,
    folder: &UserPath,
    now: OffsetDateTime,
) -> Result<HashSet<String>> {
    let prefix = if folder.is_root() {
        "/".to_string()
    } else {
        format!("{folder}/")
    };
    let paths: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT path FROM shares WHERE user_id = ? AND unavailable_at IS NULL \
         AND (expires_at IS NULL OR expires_at > ?) \
         AND substr(path, 1, length(?)) = ? AND instr(substr(path, length(?) + 1), '/') = 0",
    )
    .bind(user_id)
    .bind(format_rfc3339(now))
    .bind(&prefix)
    .bind(&prefix)
    .bind(&prefix)
    .fetch_all(pool)
    .await?;
    Ok(paths
        .into_iter()
        .map(|p| p[prefix.len()..].to_string())
        .collect())
}

/// Every link of every user, for the startup check (research R9).
pub async fn all(pool: &SqlitePool) -> Result<Vec<Share>> {
    let rows: Vec<Row> =
        sqlx::query_as(select!("WHERE unavailable_at IS NULL ORDER BY user_id, id"))
            .fetch_all(pool)
            .await?;
    rows.into_iter().map(from_row).collect()
}

/// Creates an unlock for a link and returns the cookie value. Only its hash is stored
/// (data-model.md, Visitor unlock `token_hash` and `expires_at`).
pub async fn create_unlock(
    pool: &SqlitePool,
    share_id: i64,
    now: OffsetDateTime,
) -> Result<String> {
    let value = random_token();
    sqlx::query(
        "INSERT INTO share_unlocks (token_hash, share_id, created_at, expires_at) \
         VALUES (?, ?, ?, ?)",
    )
    .bind(&hash_token(&value)[..])
    .bind(share_id)
    .bind(format_rfc3339(now))
    .bind(format_rfc3339(now + UNLOCK_TTL))
    .execute(pool)
    .await?;
    Ok(value)
}

/// Whether `value` is a current unlock of this link.
pub async fn validate_unlock(
    pool: &SqlitePool,
    share_id: i64,
    value: &str,
    now: OffsetDateTime,
) -> Result<bool> {
    let found: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM share_unlocks WHERE token_hash = ? AND share_id = ? AND expires_at > ?",
    )
    .bind(&hash_token(value)[..])
    .bind(share_id)
    .bind(format_rfc3339(now))
    .fetch_optional(pool)
    .await?;
    Ok(found.is_some())
}

/// Ends every unlock of a link (its password was set, changed or removed).
pub async fn clear_unlocks(conn: &mut SqliteConnection, share_id: i64) -> Result<u64> {
    let done = sqlx::query("DELETE FROM share_unlocks WHERE share_id = ?")
        .bind(share_id)
        .execute(conn)
        .await?;
    Ok(done.rows_affected())
}

/// Removes expired unlocks (hourly job).
pub async fn purge_expired_unlocks(pool: &SqlitePool, now: OffsetDateTime) -> Result<u64> {
    let done = sqlx::query("DELETE FROM share_unlocks WHERE expires_at <= ?")
        .bind(format_rfc3339(now))
        .execute(pool)
        .await?;
    Ok(done.rows_affected())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::Clock;
    use crate::quota::Usage;
    use crate::storage::dirs::Storage;
    use crate::{db, users};

    struct Fixture {
        data: tempfile::TempDir,
        store: UserStore,
        hasher: PasswordHasher,
        clock: Clock,
    }

    impl Fixture {
        fn files(&self) -> std::path::PathBuf {
            self.data.path().join("users/alice/files")
        }
    }

    async fn fixture() -> Fixture {
        let data = tempfile::tempdir().unwrap();
        let pool = db::open_in_memory().await.unwrap();
        let hasher = PasswordHasher::new();
        let clock = Clock::system();
        let storage = Storage::open(data.path()).unwrap();
        let user = users::create(
            &pool,
            &storage,
            "alice",
            "$argon2id$v=19$test",
            users::Role::User,
            None,
            clock.now(),
        )
        .await
        .unwrap();
        let dirs = storage.user(user.id, "alice").await.unwrap();
        let files = data.path().join("users/alice/files");
        std::fs::create_dir_all(files.join("a/x")).unwrap();
        std::fs::create_dir_all(files.join("ab")).unwrap();
        std::fs::create_dir_all(files.join("50%_off")).unwrap();
        std::fs::create_dir_all(files.join("50x_off")).unwrap();
        std::fs::write(files.join("a/x/f.txt"), b"f").unwrap();
        std::fs::write(files.join("file.txt"), b"x").unwrap();
        Fixture {
            data,
            store: UserStore {
                dirs,
                usage: Arc::new(Usage::new()),
                pool,
                quota: None,
                clock: clock.clone(),
            },
            hasher,
            clock,
        }
    }

    fn p(s: &str) -> UserPath {
        UserPath::parse(s).unwrap()
    }

    async fn make(f: &Fixture, path: &str) -> Share {
        create(
            &f.store,
            &f.hasher,
            &p(path),
            Options::default(),
            f.clock.now(),
        )
        .await
        .unwrap()
    }

    async fn paths(f: &Fixture) -> Vec<String> {
        let mut v: Vec<String> = list_for_user(&f.store.pool, f.store.user_id())
            .await
            .unwrap()
            .into_iter()
            .map(|s| s.path.to_string())
            .collect();
        v.sort();
        v
    }

    #[tokio::test]
    async fn create_and_find() {
        let f = fixture().await;
        let s = make(&f, "/a").await;
        assert_eq!(s.token.len(), TOKEN_LEN);
        assert!(is_token_shaped(&s.token));
        assert_eq!(s.kind, Kind::Folder);
        assert_eq!(make(&f, "/file.txt").await.kind, Kind::File);
        assert_ne!(
            s.token,
            make(&f, "/a").await.token,
            "several links per item"
        );
        let stored: Vec<u8> = sqlx::query_scalar("SELECT token_hash FROM shares WHERE id = ?")
            .bind(s.id)
            .fetch_one(&f.store.pool)
            .await
            .unwrap();
        assert_eq!(stored, hash_token(&s.token).to_vec());

        let found = find_by_token(&f.store.pool, &s.token)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(found.share.id, s.id);
        assert!(found.owner_enabled);
        assert!(
            find_by_token(&f.store.pool, &random_token())
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            find_by_token(&f.store.pool, "short")
                .await
                .unwrap()
                .is_none()
        );
        assert!(!is_token_shaped(&format!("{}!", &s.token[..42])));

        let root = create(
            &f.store,
            &f.hasher,
            &UserPath::root(),
            Options::default(),
            f.clock.now(),
        )
        .await;
        assert!(matches!(root, Err(Error::Invalid(_))));
        let missing = create(
            &f.store,
            &f.hasher,
            &p("/nope"),
            Options::default(),
            f.clock.now(),
        )
        .await;
        assert!(matches!(missing, Err(Error::NotFound)));
        let upload_on_file = create(
            &f.store,
            &f.hasher,
            &p("/file.txt"),
            Options {
                allow_upload: true,
                ..Options::default()
            },
            f.clock.now(),
        )
        .await;
        assert!(matches!(upload_on_file, Err(Error::Invalid(_))));
    }

    #[tokio::test]
    async fn states_follow_expiry_and_unavailability() {
        let f = fixture().await;
        let now = f.clock.now();
        let s = create(
            &f.store,
            &f.hasher,
            &p("/a"),
            Options {
                expires_at: Some(now + Duration::hours(1)),
                ..Options::default()
            },
            now,
        )
        .await
        .unwrap();
        assert_eq!(s.state(now), State::Active);
        assert_eq!(s.state(now + Duration::hours(1)), State::Expired);
        let past = create(
            &f.store,
            &f.hasher,
            &p("/a"),
            Options {
                expires_at: Some(now - Duration::seconds(1)),
                ..Options::default()
            },
            now,
        )
        .await;
        assert!(matches!(past, Err(Error::Invalid(_))));

        // Moving the expiry forward brings it back.
        let later = now + Duration::hours(2);
        let changes = Changes {
            expires_at: Some(Some(later + Duration::days(1))),
            ..Changes::default()
        };
        let s = update(&f.store.pool, &f.hasher, s.user_id, s.id, changes, later)
            .await
            .unwrap();
        assert_eq!(s.state(later), State::Active);
        let s = update(
            &f.store.pool,
            &f.hasher,
            s.user_id,
            s.id,
            Changes {
                expires_at: Some(None),
                ..Changes::default()
            },
            later,
        )
        .await
        .unwrap();
        assert_eq!(s.expires_at, None);

        // Unavailable is terminal.
        std::fs::remove_dir_all(f.files().join("a")).unwrap();
        assert!(!check_item(&f.store, &s, later).await.unwrap());
        std::fs::create_dir_all(f.files().join("a")).unwrap();
        let s = get_for_user(&f.store.pool, s.user_id, s.id).await.unwrap();
        assert_eq!(s.state(later), State::Unavailable);
        assert!(!check_item(&f.store, &s, later).await.unwrap());

        // An item of the other kind is unavailable too.
        let file = make(&f, "/file.txt").await;
        std::fs::remove_file(f.files().join("file.txt")).unwrap();
        std::fs::create_dir(f.files().join("file.txt")).unwrap();
        assert!(!check_item(&f.store, &file, later).await.unwrap());
    }

    #[tokio::test]
    async fn path_rules_match_prefixes_exactly() {
        let f = fixture().await;
        for path in ["/a", "/a/x", "/a/x/f.txt", "/ab", "/50%_off", "/50x_off"] {
            make(&f, path).await;
        }
        let mut conn = f.store.pool.acquire().await.unwrap();
        let n = rewrite_paths(&mut conn, f.store.user_id(), &p("/a"), &p("/moved/a (1)"))
            .await
            .unwrap();
        assert_eq!(n, 3);
        drop(conn);
        assert_eq!(
            paths(&f).await,
            [
                "/50%_off",
                "/50x_off",
                "/ab",
                "/moved/a (1)",
                "/moved/a (1)/x",
                "/moved/a (1)/x/f.txt"
            ]
        );

        let mut conn = f.store.pool.acquire().await.unwrap();
        // `%` and `_` are literal: deleting under `/50%_off` leaves `/50x_off`.
        let ids = delete_under(&mut conn, f.store.user_id(), &p("/50%_off"))
            .await
            .unwrap();
        assert_eq!(ids.len(), 1);
        let ids = delete_under(&mut conn, f.store.user_id(), &p("/moved/a (1)/x"))
            .await
            .unwrap();
        assert_eq!(ids.len(), 2);
        drop(conn);
        assert_eq!(paths(&f).await, ["/50x_off", "/ab", "/moved/a (1)"]);
    }

    #[tokio::test]
    async fn shared_children_lists_direct_children_with_active_links() {
        let f = fixture().await;
        make(&f, "/a").await;
        make(&f, "/a/x").await;
        make(&f, "/file.txt").await;
        let now = f.clock.now();
        let root = shared_children(&f.store.pool, f.store.user_id(), &UserPath::root(), now)
            .await
            .unwrap();
        assert_eq!(
            root,
            HashSet::from(["a".to_string(), "file.txt".to_string()])
        );
        let a = shared_children(&f.store.pool, f.store.user_id(), &p("/a"), now)
            .await
            .unwrap();
        assert_eq!(a, HashSet::from(["x".to_string()]));
    }

    #[tokio::test]
    async fn opened_time_is_written_at_most_once_a_minute() {
        let f = fixture().await;
        let s = make(&f, "/a").await;
        let now = f.clock.now();
        touch_opened(&f.store.pool, &s, now).await.unwrap();
        let s = get_for_user(&f.store.pool, s.user_id, s.id).await.unwrap();
        assert_eq!(
            s.last_opened_at.map(format_rfc3339),
            Some(format_rfc3339(now))
        );
        touch_opened(&f.store.pool, &s, now + Duration::seconds(30))
            .await
            .unwrap();
        let s2 = get_for_user(&f.store.pool, s.user_id, s.id).await.unwrap();
        assert_eq!(s2.last_opened_at, s.last_opened_at);
        touch_opened(&f.store.pool, &s2, now + Duration::seconds(61))
            .await
            .unwrap();
        let s3 = get_for_user(&f.store.pool, s.user_id, s.id).await.unwrap();
        assert!(s3.last_opened_at > s.last_opened_at);
    }

    #[tokio::test]
    async fn unlocks_are_hashed_expire_and_end_on_password_change() {
        let f = fixture().await;
        let now = f.clock.now();
        let s = create(
            &f.store,
            &f.hasher,
            &p("/a"),
            Options {
                password: Some("correct horse battery".into()),
                ..Options::default()
            },
            now,
        )
        .await
        .unwrap();
        assert!(
            s.password_hash
                .as_deref()
                .unwrap()
                .starts_with("$argon2id$")
        );
        let short = update(
            &f.store.pool,
            &f.hasher,
            s.user_id,
            s.id,
            Changes {
                password: Some(Some("short".into())),
                ..Changes::default()
            },
            now,
        )
        .await;
        assert!(matches!(short, Err(Error::Invalid(_))));

        let value = create_unlock(&f.store.pool, s.id, now).await.unwrap();
        let stored: Vec<u8> = sqlx::query_scalar("SELECT token_hash FROM share_unlocks")
            .fetch_one(&f.store.pool)
            .await
            .unwrap();
        assert_eq!(stored, hash_token(&value).to_vec());
        assert!(
            validate_unlock(&f.store.pool, s.id, &value, now)
                .await
                .unwrap()
        );
        assert!(
            !validate_unlock(&f.store.pool, s.id + 1, &value, now)
                .await
                .unwrap()
        );
        assert!(
            !validate_unlock(&f.store.pool, s.id, &value, now + UNLOCK_TTL)
                .await
                .unwrap()
        );
        assert_eq!(purge_expired_unlocks(&f.store.pool, now).await.unwrap(), 0);

        // Changing the password ends unlocks; so does removing it.
        let update_pw = |pw: Option<&str>| Changes {
            password: Some(pw.map(str::to_string)),
            ..Changes::default()
        };
        update(
            &f.store.pool,
            &f.hasher,
            s.user_id,
            s.id,
            update_pw(Some("another long one")),
            now,
        )
        .await
        .unwrap();
        assert!(
            !validate_unlock(&f.store.pool, s.id, &value, now)
                .await
                .unwrap()
        );
        let value = create_unlock(&f.store.pool, s.id, now).await.unwrap();
        let s = update(
            &f.store.pool,
            &f.hasher,
            s.user_id,
            s.id,
            update_pw(None),
            now,
        )
        .await
        .unwrap();
        assert!(!s.has_password());
        assert!(
            !validate_unlock(&f.store.pool, s.id, &value, now)
                .await
                .unwrap()
        );

        create_unlock(&f.store.pool, s.id, now).await.unwrap();
        assert_eq!(
            purge_expired_unlocks(&f.store.pool, now + UNLOCK_TTL)
                .await
                .unwrap(),
            1
        );
    }

    #[tokio::test]
    async fn revoke_is_per_owner() {
        let f = fixture().await;
        let s = make(&f, "/a").await;
        assert!(matches!(
            revoke(&f.store.pool, s.user_id + 1, s.id).await,
            Err(Error::NotFound)
        ));
        revoke(&f.store.pool, s.user_id, s.id).await.unwrap();
        assert!(
            find_by_token(&f.store.pool, &s.token)
                .await
                .unwrap()
                .is_none()
        );
        assert!(matches!(
            revoke(&f.store.pool, s.user_id, s.id).await,
            Err(Error::NotFound)
        ));
    }
}

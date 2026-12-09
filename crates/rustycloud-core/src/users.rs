//! User accounts (data-model.md User).

use serde::Serialize;
use sqlx::SqlitePool;
use time::OffsetDateTime;

use crate::auth::sessions;
use crate::clock::format_rfc3339;
use crate::storage::dirs::Storage;
use crate::{Error, Result};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Admin,
    User,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Role::Admin => "admin",
            Role::User => "user",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "admin" => Ok(Role::Admin),
            "user" => Ok(Role::User),
            _ => Err(Error::Invalid("role: must be \"admin\" or \"user\"".into())),
        }
    }
}

#[derive(Clone, Debug)]
pub struct User {
    pub id: i64,
    pub username: String,
    pub password_hash: String,
    pub role: Role,
    pub enabled: bool,
    pub quota_bytes: Option<i64>,
    pub created_at: String,
    pub updated_at: String,
}

impl User {
    pub fn is_admin(&self) -> bool {
        self.role == Role::Admin
    }

    /// The storage limit in bytes, if any.
    pub fn quota(&self) -> Option<u64> {
        self.quota_bytes.and_then(|q| u64::try_from(q).ok())
    }
}

/// `^[a-z0-9][a-z0-9._-]{0,31}$` (data-model.md User.username).
pub fn validate_username(username: &str) -> Result<()> {
    let bytes = username.as_bytes();
    let ok = !bytes.is_empty()
        && bytes.len() <= 32
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes.iter().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-')
        });
    if ok {
        Ok(())
    } else {
        Err(Error::Invalid(
            "username: use 1–32 lowercase letters, digits, '.', '_' or '-', starting with a \
             letter or digit"
                .into(),
        ))
    }
}

/// `NULL` (unlimited) or a positive number of bytes (data-model.md `User.quota_bytes`).
pub fn validate_quota(quota: Option<i64>) -> Result<()> {
    match quota {
        Some(q) if q <= 0 => Err(Error::Invalid(
            "quota_bytes: must be a positive number of bytes or null".into(),
        )),
        _ => Ok(()),
    }
}

type UserRow = (
    i64,
    String,
    String,
    String,
    bool,
    Option<i64>,
    String,
    String,
);

macro_rules! user_select {
    ($rest:literal) => {
        concat!(
            "SELECT id, username, password_hash, role, enabled, quota_bytes, created_at, updated_at FROM users ",
            $rest
        )
    };
}

fn from_row(row: UserRow) -> Result<User> {
    let (id, username, password_hash, role, enabled, quota_bytes, created_at, updated_at) = row;
    Ok(User {
        id,
        username,
        password_hash,
        role: Role::parse(&role)?,
        enabled,
        quota_bytes,
        created_at,
        updated_at,
    })
}

/// Creates an account and its directories. `password_hash` is an Argon2id PHC string.
pub async fn create(
    pool: &SqlitePool,
    storage: &Storage,
    username: &str,
    password_hash: &str,
    role: Role,
    quota_bytes: Option<i64>,
    now: OffsetDateTime,
) -> Result<User> {
    validate_username(username)?;
    validate_quota(quota_bytes)?;
    let now_s = format_rfc3339(now);
    let inserted = sqlx::query_scalar::<_, i64>(
        "INSERT INTO users (username, password_hash, role, enabled, quota_bytes, created_at, updated_at) \
         VALUES (?, ?, ?, 1, ?, ?, ?) RETURNING id",
    )
    .bind(username)
    .bind(password_hash)
    .bind(role.as_str())
    .bind(quota_bytes)
    .bind(&now_s)
    .bind(&now_s)
    .fetch_one(pool)
    .await;
    let id = match inserted {
        Ok(id) => id,
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
            return Err(Error::AlreadyExists(None));
        }
        Err(e) => return Err(e.into()),
    };
    if let Err(e) = storage.create_user_dirs(username).await {
        sqlx::query("DELETE FROM users WHERE id = ?")
            .bind(id)
            .execute(pool)
            .await?;
        return Err(e);
    }
    get(pool, id).await?.ok_or(Error::NotFound)
}

pub async fn get(pool: &SqlitePool, id: i64) -> Result<Option<User>> {
    let row: Option<UserRow> = sqlx::query_as(user_select!("WHERE id = ?"))
        .bind(id)
        .fetch_optional(pool)
        .await?;
    row.map(from_row).transpose()
}

pub async fn get_by_username(pool: &SqlitePool, username: &str) -> Result<Option<User>> {
    let row: Option<UserRow> = sqlx::query_as(user_select!("WHERE username = ?"))
        .bind(username)
        .fetch_optional(pool)
        .await?;
    row.map(from_row).transpose()
}

pub async fn list(pool: &SqlitePool) -> Result<Vec<User>> {
    let rows: Vec<UserRow> = sqlx::query_as(user_select!("ORDER BY username"))
        .fetch_all(pool)
        .await?;
    rows.into_iter().map(from_row).collect()
}

pub async fn count(pool: &SqlitePool) -> Result<i64> {
    Ok(sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(pool)
        .await?)
}

/// What an administrator changes about an account. `None` leaves a field as it is; for
/// `quota_bytes`, `Some(None)` removes the limit.
#[derive(Clone, Debug, Default)]
pub struct Changes {
    pub enabled: Option<bool>,
    pub role: Option<Role>,
    pub quota_bytes: Option<Option<i64>>,
}

/// Starts a write transaction that takes SQLite's write lock at once, so the last-admin check
/// and the change it guards cannot interleave with another change.
async fn begin_write(pool: &SqlitePool) -> Result<sqlx::Transaction<'static, sqlx::Sqlite>> {
    Ok(pool.begin_with("BEGIN IMMEDIATE").await?)
}

async fn get_in(conn: &mut sqlx::SqliteConnection, id: i64) -> Result<Option<User>> {
    let row: Option<UserRow> = sqlx::query_as(user_select!("WHERE id = ?"))
        .bind(id)
        .fetch_optional(conn)
        .await?;
    row.map(from_row).transpose()
}

/// Refuses a change that would leave no enabled administrator (data-model.md User).
async fn ensure_other_admin(conn: &mut sqlx::SqliteConnection, user: &User) -> Result<()> {
    if !(user.enabled && user.is_admin()) {
        return Ok(());
    }
    let others: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM users WHERE role = 'admin' AND enabled = 1 AND id != ?",
    )
    .bind(user.id)
    .fetch_one(conn)
    .await?;
    if others == 0 {
        Err(Error::LastAdmin)
    } else {
        Ok(())
    }
}

/// Enables or disables an account, changes its role or its storage limit (data-model.md User
/// state transitions). Disabling ends all of the user's sessions; app passwords are kept and
/// refused while the account is disabled. The last enabled admin cannot be disabled or
/// demoted.
pub async fn update(
    pool: &SqlitePool,
    id: i64,
    changes: Changes,
    now: OffsetDateTime,
) -> Result<User> {
    if let Some(quota) = changes.quota_bytes {
        validate_quota(quota)?;
    }
    let mut tx = begin_write(pool).await?;
    let user = get_in(&mut tx, id).await?.ok_or(Error::NotFound)?;
    let enabled = changes.enabled.unwrap_or(user.enabled);
    let role = changes.role.unwrap_or(user.role);
    let quota_bytes = changes.quota_bytes.unwrap_or(user.quota_bytes);
    if !(enabled && role == Role::Admin) {
        ensure_other_admin(&mut tx, &user).await?;
    }
    sqlx::query(
        "UPDATE users SET enabled = ?, role = ?, quota_bytes = ?, updated_at = ? WHERE id = ?",
    )
    .bind(enabled)
    .bind(role.as_str())
    .bind(quota_bytes)
    .bind(format_rfc3339(now))
    .bind(id)
    .execute(&mut *tx)
    .await?;
    if user.enabled && !enabled {
        sessions::delete_all_for_user(&mut *tx, id, None).await?;
    }
    let updated = get_in(&mut tx, id).await?.ok_or(Error::NotFound)?;
    tx.commit().await?;
    Ok(updated)
}

/// Sets a new password hash and ends the user's sessions, except `keep` (the session making a
/// self-service change). Used by the admin reset, the CLI reset and the password change.
pub async fn set_password(
    pool: &SqlitePool,
    id: i64,
    password_hash: &str,
    keep: Option<&str>,
    now: OffsetDateTime,
) -> Result<()> {
    let mut tx = pool.begin().await?;
    let done = sqlx::query("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?")
        .bind(password_hash)
        .bind(format_rfc3339(now))
        .bind(id)
        .execute(&mut *tx)
        .await?;
    if done.rows_affected() == 0 {
        return Err(Error::NotFound);
    }
    sessions::delete_all_for_user(&mut *tx, id, keep).await?;
    tx.commit().await?;
    Ok(())
}

/// Deletes an account: its row (sessions, app passwords and trash rows go with it through
/// `ON DELETE CASCADE`) and `users/<name>/`. The last enabled admin cannot be deleted. Returns
/// the deleted user.
///
/// The directory is first renamed out of the way inside the transaction, so either both the
/// row and the files are gone or neither is. Its contents are removed after the commit; if
/// that fails, the leftover is removed at the next startup.
pub async fn delete(pool: &SqlitePool, storage: &Storage, id: i64) -> Result<User> {
    let mut tx = begin_write(pool).await?;
    let user = get_in(&mut tx, id).await?.ok_or(Error::NotFound)?;
    ensure_other_admin(&mut tx, &user).await?;
    sqlx::query("DELETE FROM users WHERE id = ?")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let retired = storage.retire_user(user.id, &user.username).await?;
    if let Err(e) = tx.commit().await {
        if let Some(retired) = retired
            && let Err(undo) = storage.unretire_user(retired, &user.username).await
        {
            tracing::error!(user = %user.username, error = %undo, "could not restore the directory of an account whose deletion failed");
        }
        return Err(e.into());
    }
    if let Some(retired) = retired
        && let Err(e) = storage.remove_retired(retired).await
    {
        tracing::warn!(user = %user.username, error = %e, "could not remove a deleted account's files; they are removed at the next startup");
    }
    Ok(user)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    #[test]
    fn username_rules() {
        for ok in ["alice", "a", "0day", "bob.smith", "x_y-z", &"a".repeat(32)] {
            assert!(validate_username(ok).is_ok(), "{ok}");
        }
        for bad in [
            "",
            "Alice",
            ".alice",
            "-a",
            "_a",
            "al ice",
            "alice/..",
            "ali€e",
            &"a".repeat(33),
        ] {
            let err = validate_username(bad).unwrap_err().to_string();
            assert!(err.starts_with("username:"), "{bad}: {err}");
        }
    }

    #[test]
    fn roles_and_quota() {
        assert_eq!(Role::parse("admin").unwrap(), Role::Admin);
        assert!(Role::parse("root").is_err());
        assert!(validate_quota(None).is_ok());
        assert!(validate_quota(Some(1)).is_ok());
        assert!(validate_quota(Some(0)).is_err());
    }

    #[tokio::test]
    async fn create_get_list() {
        let pool = db::open_in_memory().await.unwrap();
        let data = tempfile::tempdir().unwrap();
        let storage = Storage::open(data.path()).unwrap();
        let now = OffsetDateTime::now_utc();
        let alice = create(
            &pool,
            &storage,
            "alice",
            "$argon2id$x",
            Role::Admin,
            None,
            now,
        )
        .await
        .unwrap();
        assert_eq!(alice.username, "alice");
        assert!(alice.is_admin() && alice.enabled);
        assert!(alice.created_at.ends_with('Z') && alice.created_at == alice.updated_at);
        assert!(data.path().join("users/alice/files").is_dir());
        let bob = create(
            &pool,
            &storage,
            "bob",
            "$argon2id$y",
            Role::User,
            Some(100),
            now,
        )
        .await
        .unwrap();
        assert_eq!(bob.quota(), Some(100));
        assert!(matches!(
            create(&pool, &storage, "bob", "$argon2id$z", Role::User, None, now).await,
            Err(Error::AlreadyExists(_))
        ));
        assert!(matches!(
            create(&pool, &storage, "Bad", "$argon2id$z", Role::User, None, now).await,
            Err(Error::Invalid(_))
        ));
        assert_eq!(
            get_by_username(&pool, "bob").await.unwrap().unwrap().id,
            bob.id
        );
        assert!(get(&pool, 999).await.unwrap().is_none());
        let names: Vec<_> = list(&pool)
            .await
            .unwrap()
            .into_iter()
            .map(|u| u.username)
            .collect();
        assert_eq!(names, ["alice", "bob"]);
        assert_eq!(count(&pool).await.unwrap(), 2);
    }

    async fn setup() -> (tempfile::TempDir, SqlitePool, Storage) {
        let data = tempfile::tempdir().unwrap();
        // A file database with several connections, so concurrent changes really interleave.
        let pool = db::open(data.path()).await.unwrap();
        let storage = Storage::open(data.path()).unwrap();
        (data, pool, storage)
    }

    async fn add(pool: &SqlitePool, storage: &Storage, name: &str, role: Role) -> User {
        create(
            pool,
            storage,
            name,
            "$argon2id$x",
            role,
            None,
            OffsetDateTime::now_utc(),
        )
        .await
        .unwrap()
    }

    fn set(enabled: Option<bool>, role: Option<Role>) -> Changes {
        Changes {
            enabled,
            role,
            quota_bytes: None,
        }
    }

    #[tokio::test]
    async fn update_changes_only_given_fields_and_ends_sessions_on_disable() {
        let (_d, pool, storage) = setup().await;
        let now = OffsetDateTime::now_utc();
        add(&pool, &storage, "alice", Role::Admin).await;
        let bob = add(&pool, &storage, "bob", Role::User).await;
        let token = sessions::create(&pool, bob.id, now).await.unwrap();

        let later = now + time::Duration::minutes(5);
        let changes = Changes {
            quota_bytes: Some(Some(500)),
            ..Changes::default()
        };
        let b = update(&pool, bob.id, changes, later).await.unwrap();
        assert_eq!(
            (b.quota_bytes, b.enabled, b.role),
            (Some(500), true, Role::User)
        );
        assert_ne!(b.updated_at, b.created_at);
        assert_eq!(
            sessions::validate(&pool, &token, now).await.unwrap(),
            Some(bob.id)
        );

        let b = update(&pool, bob.id, set(Some(false), None), now)
            .await
            .unwrap();
        assert!(!b.enabled && b.quota_bytes == Some(500));
        assert_eq!(sessions::validate(&pool, &token, now).await.unwrap(), None);

        let changes = Changes {
            quota_bytes: Some(None),
            ..set(Some(true), Some(Role::Admin))
        };
        let b = update(&pool, bob.id, changes, now).await.unwrap();
        assert!(b.enabled && b.is_admin() && b.quota_bytes.is_none());

        let bad = Changes {
            quota_bytes: Some(Some(0)),
            ..Changes::default()
        };
        assert!(matches!(
            update(&pool, bob.id, bad, now).await,
            Err(Error::Invalid(_))
        ));
        assert!(matches!(
            update(&pool, 999, Changes::default(), now).await,
            Err(Error::NotFound)
        ));
    }

    #[tokio::test]
    async fn the_last_enabled_admin_cannot_be_disabled_demoted_or_deleted() {
        let (_d, pool, storage) = setup().await;
        let now = OffsetDateTime::now_utc();
        let alice = add(&pool, &storage, "alice", Role::Admin).await;
        let carol = add(&pool, &storage, "carol", Role::Admin).await;
        update(&pool, carol.id, set(Some(false), None), now)
            .await
            .unwrap();

        for changes in [set(Some(false), None), set(None, Some(Role::User))] {
            assert!(matches!(
                update(&pool, alice.id, changes, now).await,
                Err(Error::LastAdmin)
            ));
        }
        assert!(matches!(
            delete(&pool, &storage, alice.id).await,
            Err(Error::LastAdmin)
        ));
        // Changes that keep her an enabled admin are fine.
        update(&pool, alice.id, set(Some(true), Some(Role::Admin)), now)
            .await
            .unwrap();
        // A disabled admin can be deleted.
        delete(&pool, &storage, carol.id).await.unwrap();
        assert!(get(&pool, alice.id).await.unwrap().unwrap().enabled);
    }

    #[tokio::test]
    async fn concurrent_changes_never_leave_zero_enabled_admins() {
        let (_d, pool, storage) = setup().await;
        let now = OffsetDateTime::now_utc();
        let a = add(&pool, &storage, "alice", Role::Admin).await;
        let c = add(&pool, &storage, "carol", Role::Admin).await;
        for round in 0..20 {
            let (x, y) = if round % 2 == 0 {
                tokio::join!(
                    update(&pool, a.id, set(Some(false), None), now),
                    update(&pool, c.id, set(None, Some(Role::User)), now),
                )
            } else {
                let (x, y) = tokio::join!(
                    update(&pool, a.id, set(Some(false), None), now),
                    delete(&pool, &storage, c.id),
                );
                (x, y.map(|_| c.clone()))
            };
            assert!(
                x.is_ok() || y.is_ok(),
                "one of them goes through: {x:?} {y:?}"
            );
            assert!(x.is_err() || y.is_err(), "round {round}: both went through");
            let left: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM users WHERE role = 'admin' AND enabled = 1",
            )
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(left, 1);
            if round % 2 == 1 && y.is_ok() {
                return; // carol is gone; nothing left to race.
            }
            sqlx::query("UPDATE users SET enabled = 1, role = 'admin'")
                .execute(&pool)
                .await
                .unwrap();
        }
    }

    #[tokio::test]
    async fn set_password_ends_sessions_except_the_kept_one() {
        let (_d, pool, storage) = setup().await;
        let now = OffsetDateTime::now_utc();
        let bob = add(&pool, &storage, "bob", Role::User).await;
        let s1 = sessions::create(&pool, bob.id, now).await.unwrap();
        let s2 = sessions::create(&pool, bob.id, now).await.unwrap();
        set_password(&pool, bob.id, "$argon2id$new", Some(&s1), now)
            .await
            .unwrap();
        assert_eq!(
            get(&pool, bob.id).await.unwrap().unwrap().password_hash,
            "$argon2id$new"
        );
        assert!(sessions::validate(&pool, &s1, now).await.unwrap().is_some());
        assert!(sessions::validate(&pool, &s2, now).await.unwrap().is_none());
        set_password(&pool, bob.id, "$argon2id$newer", None, now)
            .await
            .unwrap();
        assert!(sessions::validate(&pool, &s1, now).await.unwrap().is_none());
        assert!(matches!(
            set_password(&pool, 999, "$argon2id$x", None, now).await,
            Err(Error::NotFound)
        ));
    }

    #[tokio::test]
    async fn delete_removes_rows_and_files() {
        let (data, pool, storage) = setup().await;
        let now = OffsetDateTime::now_utc();
        add(&pool, &storage, "alice", Role::Admin).await;
        let bob = add(&pool, &storage, "bob", Role::User).await;
        std::fs::write(data.path().join("users/bob/files/a.txt"), b"a").unwrap();
        sessions::create(&pool, bob.id, now).await.unwrap();
        crate::auth::app_passwords::create(&pool, bob.id, "phone", now)
            .await
            .unwrap();

        let gone = delete(&pool, &storage, bob.id).await.unwrap();
        assert_eq!(gone.username, "bob");
        assert!(get(&pool, bob.id).await.unwrap().is_none());
        for table in ["sessions", "app_passwords", "trash_entries"] {
            let n: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                "SELECT COUNT(*) FROM {table} WHERE user_id = ?"
            )))
            .bind(bob.id)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(n, 0, "{table}");
        }
        let left: Vec<_> = std::fs::read_dir(data.path().join("users"))
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(left, ["alice"]);
        assert!(matches!(
            delete(&pool, &storage, bob.id).await,
            Err(Error::NotFound)
        ));
    }
}

//! User accounts (data-model.md User).

use serde::Serialize;
use sqlx::SqlitePool;
use time::OffsetDateTime;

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
}

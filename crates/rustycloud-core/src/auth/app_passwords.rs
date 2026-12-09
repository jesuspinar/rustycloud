//! App passwords: one generated secret per device, accepted only by WebDAV (FR-011,
//! research R6, data-model.md `AppPassword`).
//!
//! Secrets carry 150 bits and are stored as SHA-256 hashes (constitution Principle IV). The
//! secret is returned once, when it is created.

use serde::Serialize;
use sqlx::SqlitePool;
use time::{Duration, OffsetDateTime};

use crate::auth::tokens::{hash_token, new_app_password};
use crate::clock::format_rfc3339;
use crate::users::{self, User};
use crate::{Error, Result};

/// `last_used_at` is written at most this often.
pub const TOUCH_INTERVAL: Duration = Duration::minutes(5);
/// Longest name, in characters.
pub const MAX_NAME_CHARS: usize = 64;

/// An app password as listed (never with its secret).
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct AppPassword {
    pub id: i64,
    pub name: String,
    pub created_at: String,
    pub last_used_at: Option<String>,
}

/// A name of 1–64 characters, surrounding whitespace removed.
pub fn validate_name(name: &str) -> Result<String> {
    let name = name.trim();
    let chars = name.chars().count();
    if chars == 0 || chars > MAX_NAME_CHARS {
        return Err(Error::Invalid(format!(
            "name: use 1–{MAX_NAME_CHARS} characters, e.g. \"Laptop\" or \"Phone\""
        )));
    }
    Ok(name.to_string())
}

/// Creates an app password and returns it with its secret, which is not stored.
pub async fn create(
    pool: &SqlitePool,
    user_id: i64,
    name: &str,
    now: OffsetDateTime,
) -> Result<(AppPassword, String)> {
    let name = validate_name(name)?;
    let secret = new_app_password();
    let created_at = format_rfc3339(now);
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO app_passwords (user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?) \
         RETURNING id",
    )
    .bind(user_id)
    .bind(&name)
    .bind(&hash_token(&secret)[..])
    .bind(&created_at)
    .fetch_one(pool)
    .await?;
    Ok((
        AppPassword {
            id,
            name,
            created_at,
            last_used_at: None,
        },
        secret,
    ))
}

/// The user's app passwords, oldest first.
pub async fn list(pool: &SqlitePool, user_id: i64) -> Result<Vec<AppPassword>> {
    let rows: Vec<(i64, String, String, Option<String>)> = sqlx::query_as(
        "SELECT id, name, created_at, last_used_at FROM app_passwords WHERE user_id = ? \
         ORDER BY id",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, name, created_at, last_used_at)| AppPassword {
            id,
            name,
            created_at,
            last_used_at,
        })
        .collect())
}

/// Revokes one of the user's app passwords. `NotFound` if it is not theirs.
pub async fn revoke(pool: &SqlitePool, user_id: i64, id: i64) -> Result<()> {
    let done = sqlx::query("DELETE FROM app_passwords WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user_id)
        .execute(pool)
        .await?;
    if done.rows_affected() == 0 {
        return Err(Error::NotFound);
    }
    Ok(())
}

/// Checks WebDAV Basic credentials: `secret` must be an app password of the enabled user named
/// `username`. Records the use. The main account password never matches.
pub async fn verify(
    pool: &SqlitePool,
    username: &str,
    secret: &str,
    now: OffsetDateTime,
) -> Result<Option<User>> {
    // Secrets are lower case; accept them typed in upper case too.
    let hash = hash_token(&secret.trim().to_ascii_lowercase());
    let row: Option<(i64, i64, Option<String>)> = sqlx::query_as(
        "SELECT a.id, a.user_id, a.last_used_at FROM app_passwords a \
         JOIN users u ON u.id = a.user_id \
         WHERE a.token_hash = ? AND u.username = ? AND u.enabled = 1",
    )
    .bind(&hash[..])
    .bind(username)
    .fetch_optional(pool)
    .await?;
    let Some((id, user_id, last_used)) = row else {
        return Ok(None);
    };
    let stale = last_used.is_none_or(|t| t < format_rfc3339(now - TOUCH_INTERVAL));
    if stale {
        sqlx::query("UPDATE app_passwords SET last_used_at = ? WHERE id = ?")
            .bind(format_rfc3339(now))
            .bind(id)
            .execute(pool)
            .await?;
    }
    users::get(pool, user_id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::storage::dirs::Storage;
    use crate::users::Role;

    async fn setup() -> (tempfile::TempDir, SqlitePool, User) {
        let data = tempfile::tempdir().unwrap();
        let storage = Storage::open(data.path()).unwrap();
        let pool = db::open_in_memory().await.unwrap();
        let now = OffsetDateTime::now_utc();
        let user = users::create(
            &pool,
            &storage,
            "alice",
            "$argon2id$x",
            Role::User,
            None,
            now,
        )
        .await
        .unwrap();
        users::create(&pool, &storage, "bob", "$argon2id$y", Role::User, None, now)
            .await
            .unwrap();
        (data, pool, user)
    }

    #[tokio::test]
    async fn create_verify_revoke() {
        let (_data, pool, alice) = setup().await;
        let now = OffsetDateTime::now_utc();
        let (ap, secret) = create(&pool, alice.id, "  Laptop ", now).await.unwrap();
        assert_eq!(ap.name, "Laptop");
        assert_eq!(
            list(&pool, alice.id).await.unwrap(),
            std::slice::from_ref(&ap)
        );

        let verified = verify(&pool, "alice", &secret, now).await.unwrap().unwrap();
        assert_eq!(verified.id, alice.id);
        assert!(
            verify(&pool, "alice", &secret.to_uppercase(), now)
                .await
                .unwrap()
                .is_some()
        );
        assert!(
            verify(&pool, "bob", &secret, now).await.unwrap().is_none(),
            "another user's name"
        );
        assert!(verify(&pool, "alice", "nope", now).await.unwrap().is_none());
        let used = list(&pool, alice.id).await.unwrap()[0].last_used_at.clone();
        assert_eq!(used, Some(format_rfc3339(now)));

        // Written at most every 5 minutes.
        verify(&pool, "alice", &secret, now + Duration::minutes(1))
            .await
            .unwrap();
        assert_eq!(list(&pool, alice.id).await.unwrap()[0].last_used_at, used);
        verify(&pool, "alice", &secret, now + Duration::minutes(6))
            .await
            .unwrap();
        assert_ne!(list(&pool, alice.id).await.unwrap()[0].last_used_at, used);

        sqlx::query("UPDATE users SET enabled = 0 WHERE id = ?")
            .bind(alice.id)
            .execute(&pool)
            .await
            .unwrap();
        assert!(
            verify(&pool, "alice", &secret, now)
                .await
                .unwrap()
                .is_none(),
            "disabled"
        );

        assert!(matches!(
            revoke(&pool, alice.id + 1, ap.id).await,
            Err(Error::NotFound)
        ));
        revoke(&pool, alice.id, ap.id).await.unwrap();
        assert!(matches!(
            revoke(&pool, alice.id, ap.id).await,
            Err(Error::NotFound)
        ));
    }

    #[test]
    fn names() {
        assert!(validate_name("").is_err());
        assert!(validate_name("   ").is_err());
        assert!(validate_name(&"é".repeat(64)).is_ok());
        assert!(validate_name(&"é".repeat(65)).is_err());
    }
}

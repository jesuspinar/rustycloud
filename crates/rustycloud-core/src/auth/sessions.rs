//! Web sessions: a SHA-256 of a 256-bit cookie token, 14-day sliding expiry (research R6).

use sqlx::{SqliteExecutor, SqlitePool};
use time::{Duration, OffsetDateTime};

use crate::Result;
use crate::auth::tokens::{hash_token, new_session_token};
use crate::clock::format_rfc3339;

pub const SESSION_TTL: Duration = Duration::days(14);
/// `last_seen_at` (and so the sliding expiry) is written at most this often.
const TOUCH_INTERVAL: Duration = Duration::minutes(1);

/// Creates a session and returns the cookie token. Only its hash is stored.
pub async fn create(pool: &SqlitePool, user_id: i64, now: OffsetDateTime) -> Result<String> {
    let token = new_session_token();
    let now_s = format_rfc3339(now);
    sqlx::query(
        "INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at) \
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&hash_token(&token)[..])
    .bind(user_id)
    .bind(&now_s)
    .bind(&now_s)
    .bind(format_rfc3339(now + SESSION_TTL))
    .execute(pool)
    .await?;
    Ok(token)
}

/// Returns the session's user id if the token is valid and not expired, extending the expiry.
pub async fn validate(pool: &SqlitePool, token: &str, now: OffsetDateTime) -> Result<Option<i64>> {
    let hash = hash_token(token);
    let now_s = format_rfc3339(now);
    let row: Option<(i64, String)> = sqlx::query_as(
        "SELECT user_id, last_seen_at FROM sessions WHERE token_hash = ? AND expires_at > ?",
    )
    .bind(&hash[..])
    .bind(&now_s)
    .fetch_optional(pool)
    .await?;
    let Some((user_id, last_seen)) = row else {
        return Ok(None);
    };
    if last_seen < format_rfc3339(now - TOUCH_INTERVAL) {
        sqlx::query("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?")
            .bind(&now_s)
            .bind(format_rfc3339(now + SESSION_TTL))
            .bind(&hash[..])
            .execute(pool)
            .await?;
    }
    Ok(Some(user_id))
}

/// Ends one session (sign-out).
pub async fn delete(pool: &SqlitePool, token: &str) -> Result<()> {
    sqlx::query("DELETE FROM sessions WHERE token_hash = ?")
        .bind(&hash_token(token)[..])
        .execute(pool)
        .await?;
    Ok(())
}

/// Ends every session of a user, optionally keeping the one making the request (FR-015).
/// Takes a pool or a transaction, so it can be part of a larger change.
pub async fn delete_all_for_user(
    db: impl SqliteExecutor<'_>,
    user_id: i64,
    keep: Option<&str>,
) -> Result<()> {
    let keep_hash = keep.map_or([0; 32], hash_token);
    sqlx::query("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?")
        .bind(user_id)
        .bind(&keep_hash[..])
        .execute(db)
        .await?;
    Ok(())
}

/// Removes expired sessions. Returns how many were removed.
pub async fn purge_expired(pool: &SqlitePool, now: OffsetDateTime) -> Result<u64> {
    let done = sqlx::query("DELETE FROM sessions WHERE expires_at <= ?")
        .bind(format_rfc3339(now))
        .execute(pool)
        .await?;
    Ok(done.rows_affected())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    async fn pool_with_user() -> SqlitePool {
        let pool = db::open_in_memory().await.unwrap();
        for name in ["alice", "bob"] {
            sqlx::query(
                "INSERT INTO users (username, password_hash, role, created_at, updated_at) \
                 VALUES (?, '$argon2id$x', 'user', 'x', 'x')",
            )
            .bind(name)
            .execute(&pool)
            .await
            .unwrap();
        }
        pool
    }

    #[tokio::test]
    async fn create_validate_and_expire() {
        let pool = pool_with_user().await;
        let t0 = OffsetDateTime::now_utc();
        let token = create(&pool, 1, t0).await.unwrap();
        assert_eq!(validate(&pool, &token, t0).await.unwrap(), Some(1));
        assert_eq!(validate(&pool, "nope", t0).await.unwrap(), None);
        // Sliding: use at day 10 extends to day 24.
        let day10 = t0 + Duration::days(10);
        assert_eq!(validate(&pool, &token, day10).await.unwrap(), Some(1));
        assert_eq!(
            validate(&pool, &token, t0 + Duration::days(20))
                .await
                .unwrap(),
            Some(1)
        );
        // Idle for more than 14 days: expired, then purged.
        let late = t0 + Duration::days(20) + Duration::days(15);
        assert_eq!(validate(&pool, &token, late).await.unwrap(), None);
        assert_eq!(purge_expired(&pool, late).await.unwrap(), 1);
    }

    #[tokio::test]
    async fn token_is_stored_only_as_hash() {
        let pool = pool_with_user().await;
        let token = create(&pool, 1, OffsetDateTime::now_utc()).await.unwrap();
        let stored: Vec<u8> = sqlx::query_scalar("SELECT token_hash FROM sessions")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(stored, hash_token(&token));
    }

    #[tokio::test]
    async fn delete_one_and_all() {
        let pool = pool_with_user().await;
        let now = OffsetDateTime::now_utc();
        let a1 = create(&pool, 1, now).await.unwrap();
        let a2 = create(&pool, 1, now).await.unwrap();
        let a3 = create(&pool, 1, now).await.unwrap();
        let b1 = create(&pool, 2, now).await.unwrap();
        delete(&pool, &a1).await.unwrap();
        assert_eq!(validate(&pool, &a1, now).await.unwrap(), None);
        delete_all_for_user(&pool, 1, Some(&a2)).await.unwrap();
        assert_eq!(validate(&pool, &a2, now).await.unwrap(), Some(1));
        assert_eq!(validate(&pool, &a3, now).await.unwrap(), None);
        assert_eq!(validate(&pool, &b1, now).await.unwrap(), Some(2));
        delete_all_for_user(&pool, 1, None).await.unwrap();
        assert_eq!(validate(&pool, &a2, now).await.unwrap(), None);
    }
}

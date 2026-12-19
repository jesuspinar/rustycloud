//! The embedded SQLite database: pool setup and automatic migrations (Principle II).

use std::path::Path;
use std::str::FromStr;
use std::time::Duration;

use sqlx::SqlitePool;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};

pub const DB_FILE: &str = "rustycloud.db";

static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

/// Opens (creating if missing) `<data_dir>/rustycloud.db` and applies pending migrations.
pub async fn open(data_dir: &Path) -> Result<SqlitePool, sqlx::Error> {
    let options = SqliteConnectOptions::new()
        .filename(data_dir.join(DB_FILE))
        .create_if_missing(true);
    connect(options, 4).await
}

/// A private in-memory database, for unit tests.
pub async fn open_in_memory() -> Result<SqlitePool, sqlx::Error> {
    let options = SqliteConnectOptions::from_str("sqlite::memory:")?;
    connect(options, 1).await
}

async fn connect(options: SqliteConnectOptions, max: u32) -> Result<SqlitePool, sqlx::Error> {
    let options = options
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5));
    let pool = SqlitePoolOptions::new()
        .max_connections(max)
        // An in-memory database lives only as long as its connection.
        .min_connections(u32::from(max == 1))
        .idle_timeout(if max == 1 {
            None
        } else {
            Some(Duration::from_secs(600))
        })
        .max_lifetime(if max == 1 {
            None
        } else {
            Some(Duration::from_secs(3600))
        })
        .connect_with(options)
        .await?;
    MIGRATOR.run(&pool).await?;
    Ok(pool)
}

/// Whether the database answers a trivial query (`/healthz`).
pub async fn ping(pool: &SqlitePool) -> bool {
    sqlx::query_scalar::<_, i64>("SELECT 1")
        .fetch_one(pool)
        .await
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn migrates_a_new_database_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let pool = open(dir.path()).await.unwrap();
        assert!(ping(&pool).await);
        let tables: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' \
             AND name NOT LIKE '_sqlx%' ORDER BY name",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            tables,
            [
                "app_passwords",
                "sessions",
                "share_unlocks",
                "shares",
                "trash_entries",
                "users"
            ]
        );
        let fk: i64 = sqlx::query_scalar("PRAGMA foreign_keys")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(fk, 1);
        let mode: String = sqlx::query_scalar("PRAGMA journal_mode")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(mode, "wal");
        pool.close().await;
        // Reopening applies nothing new and keeps working.
        let pool = open(dir.path()).await.unwrap();
        assert!(ping(&pool).await);
    }

    #[tokio::test]
    async fn constraints_reject_bad_rows() {
        let pool = open_in_memory().await.unwrap();
        let bad_username = sqlx::query(
            "INSERT INTO users (username, password_hash, role, created_at, updated_at) \
             VALUES ('Bad Name', '$argon2id$x', 'user', 'now', 'now')",
        )
        .execute(&pool)
        .await;
        assert!(bad_username.is_err());
        let bad_role = sqlx::query(
            "INSERT INTO users (username, password_hash, role, created_at, updated_at) \
             VALUES ('alice', '$argon2id$x', 'root', 'now', 'now')",
        )
        .execute(&pool)
        .await;
        assert!(bad_role.is_err());
        let zero_quota = sqlx::query(
            "INSERT INTO users (username, password_hash, role, quota_bytes, created_at, updated_at) \
             VALUES ('alice', '$argon2id$x', 'user', 0, 'now', 'now')",
        )
        .execute(&pool)
        .await;
        assert!(zero_quota.is_err());
    }

    #[tokio::test]
    #[allow(clippy::too_many_lines)] // one row per CHECK constraint
    async fn share_constraints_reject_bad_rows() {
        let pool = open_in_memory().await.unwrap();
        sqlx::query(
            "INSERT INTO users (username, password_hash, role, created_at, updated_at) \
             VALUES ('alice', '$argon2id$x', 'user', 'now', 'now')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let token = "a".repeat(43);
        let insert =
            |token: String, hash: Vec<u8>, path: &str, kind: &str, up: i64, pw: Option<&str>| {
                let pool = pool.clone();
                let (path, kind, pw) = (path.to_string(), kind.to_string(), pw.map(str::to_string));
                async move {
                    sqlx::query(
                        "INSERT INTO shares (user_id, token, token_hash, path, kind, allow_upload, \
                     password_hash, created_at) VALUES (1, ?, ?, ?, ?, ?, ?, 'now')",
                    )
                    .bind(token)
                    .bind(hash)
                    .bind(path)
                    .bind(kind)
                    .bind(up)
                    .bind(pw)
                    .execute(&pool)
                    .await
                }
            };
        let h = |b: u8| vec![b; 32];
        assert!(
            insert(token.clone(), h(1), "/", "folder", 0, None)
                .await
                .is_err(),
            "root"
        );
        assert!(
            insert(token.clone(), h(1), "a", "folder", 0, None)
                .await
                .is_err(),
            "relative"
        );
        assert!(
            insert(token.clone(), h(1), "/a", "file", 1, None)
                .await
                .is_err(),
            "upload on file"
        );
        assert!(
            insert("a".repeat(42), h(1), "/a", "file", 0, None)
                .await
                .is_err(),
            "short token"
        );
        assert!(
            insert(token.clone(), vec![1; 31], "/a", "file", 0, None)
                .await
                .is_err(),
            "hash len"
        );
        assert!(
            insert(token.clone(), h(1), "/a", "dir", 0, None)
                .await
                .is_err(),
            "kind"
        );
        assert!(
            insert(token.clone(), h(1), "/a", "file", 0, Some("plain"))
                .await
                .is_err(),
            "pw"
        );
        insert(
            token.clone(),
            h(1),
            "/a",
            "folder",
            1,
            Some("$argon2id$v=19$x"),
        )
        .await
        .unwrap();
        assert!(
            insert(token, h(2), "/b", "file", 0, None).await.is_err(),
            "unique token"
        );
        // Deleting the owner removes the link and its unlocks.
        sqlx::query(
            "INSERT INTO share_unlocks (token_hash, share_id, created_at, expires_at) \
             VALUES (?, 1, 'now', 'later')",
        )
        .bind(h(9))
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("DELETE FROM users")
            .execute(&pool)
            .await
            .unwrap();
        let left: i64 = sqlx::query_scalar(
            "SELECT (SELECT COUNT(*) FROM shares) + (SELECT COUNT(*) FROM share_unlocks)",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(left, 0);
    }
}

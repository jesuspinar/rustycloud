//! The metadata export (FR-022, contracts/export.schema.json version 1).
//!
//! User files are not part of the export: they are plain files under
//! `<data_dir>/users/<username>/files/`. App-password hashes are never exported; Argon2id
//! password hashes only on request, for migration.

use serde::Serialize;
use sqlx::SqlitePool;
use time::OffsetDateTime;

use crate::Result;
use crate::clock::format_rfc3339;
use crate::storage::dirs::{FILES, TRASH, USERS_DIR};

pub const FORMAT: &str = "rustycloud-export";
/// Version 2 adds `shares` per user (spec 008 FR-034).
pub const VERSION: u32 = 2;

#[derive(Debug, Serialize)]
pub struct Export {
    pub format: &'static str,
    pub version: u32,
    pub exported_at: String,
    pub users: Vec<ExportedUser>,
}

#[derive(Debug, Serialize)]
pub struct ExportedUser {
    pub username: String,
    pub role: String,
    pub enabled: bool,
    pub quota_bytes: Option<i64>,
    pub created_at: String,
    pub files_dir: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password_hash: Option<String>,
    pub app_passwords: Vec<ExportedAppPassword>,
    pub trash: Vec<ExportedTrashEntry>,
    pub shares: Vec<ExportedShare>,
}

/// A share link, without its secret or password (spec 008 FR-034).
#[derive(Debug, Serialize)]
pub struct ExportedShare {
    pub path: String,
    pub kind: String,
    pub created_at: String,
    pub expires_at: Option<String>,
    pub has_password: bool,
    pub allow_upload: bool,
    pub last_opened_at: Option<String>,
    pub unavailable_at: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ExportedAppPassword {
    pub name: String,
    pub created_at: String,
    pub last_used_at: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ExportedTrashEntry {
    pub original_path: String,
    pub kind: String,
    pub size_bytes: i64,
    pub deleted_at: String,
    pub stored_at: String,
}

type UserRow = (i64, String, String, String, bool, Option<i64>, String);
type ExportedShareRow = (
    String,
    String,
    String,
    Option<String>,
    bool,
    bool,
    Option<String>,
    Option<String>,
);

/// Reads all account, app-password and trash metadata in one read transaction, so the export
/// is a consistent snapshot even while the server is running (SQLite WAL).
pub async fn export(
    pool: &SqlitePool,
    include_credentials: bool,
    now: OffsetDateTime,
) -> Result<Export> {
    let mut tx = pool.begin().await?;
    let rows: Vec<UserRow> = sqlx::query_as(
        "SELECT id, username, password_hash, role, enabled, quota_bytes, created_at FROM users \
         ORDER BY username",
    )
    .fetch_all(&mut *tx)
    .await?;
    let mut users = Vec::with_capacity(rows.len());
    for (id, username, password_hash, role, enabled, quota_bytes, created_at) in rows {
        // Only these three columns are selected: the token hash never leaves the database.
        let app_passwords: Vec<(String, String, Option<String>)> = sqlx::query_as(
            "SELECT name, created_at, last_used_at FROM app_passwords WHERE user_id = ? \
             ORDER BY id",
        )
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
        let trash: Vec<(String, String, String, i64, String)> = sqlx::query_as(
            "SELECT id, original_path, kind, size_bytes, deleted_at FROM trash_entries \
             WHERE user_id = ? ORDER BY deleted_at, id",
        )
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
        // Never the token, its hash or the password hash: only whether a password is set.
        let shares: Vec<ExportedShareRow> = sqlx::query_as(
            "SELECT path, kind, created_at, expires_at, password_hash IS NOT NULL, allow_upload, \
             last_opened_at, unavailable_at FROM shares WHERE user_id = ? ORDER BY id",
        )
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
        users.push(ExportedUser {
            shares: shares
                .into_iter()
                .map(
                    |(
                        path,
                        kind,
                        created_at,
                        expires_at,
                        has_password,
                        allow_upload,
                        last_opened_at,
                        unavailable_at,
                    )| {
                        ExportedShare {
                            path,
                            kind,
                            created_at,
                            expires_at,
                            has_password,
                            allow_upload,
                            last_opened_at,
                            unavailable_at,
                        }
                    },
                )
                .collect(),
            files_dir: format!("{USERS_DIR}/{username}/{FILES}"),
            password_hash: include_credentials.then_some(password_hash),
            app_passwords: app_passwords
                .into_iter()
                .map(|(name, created_at, last_used_at)| ExportedAppPassword {
                    name,
                    created_at,
                    last_used_at,
                })
                .collect(),
            trash: trash
                .into_iter()
                .map(
                    |(entry_id, original_path, kind, size_bytes, deleted_at)| ExportedTrashEntry {
                        original_path,
                        kind,
                        size_bytes,
                        deleted_at,
                        stored_at: format!("{USERS_DIR}/{username}/{TRASH}/{entry_id}"),
                    },
                )
                .collect(),
            username,
            role,
            enabled,
            quota_bytes,
            created_at,
        });
    }
    tx.commit().await?;
    Ok(Export {
        format: FORMAT,
        version: VERSION,
        exported_at: format_rfc3339(now),
        users,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::app_passwords;
    use crate::db;
    use crate::storage::dirs::Storage;
    use crate::users::{self, Role};

    #[tokio::test]
    async fn exports_users_and_app_passwords_without_secrets() {
        let pool = db::open_in_memory().await.unwrap();
        let data = tempfile::tempdir().unwrap();
        let storage = Storage::open(data.path()).unwrap();
        let now = OffsetDateTime::now_utc();
        let bob = users::create(
            &pool,
            &storage,
            "bob",
            "$argon2id$bob",
            Role::User,
            Some(5),
            now,
        )
        .await
        .unwrap();
        users::create(
            &pool,
            &storage,
            "alice",
            "$argon2id$alice",
            Role::Admin,
            None,
            now,
        )
        .await
        .unwrap();
        app_passwords::create(&pool, bob.id, "laptop", now)
            .await
            .unwrap();

        let out = export(&pool, false, now).await.unwrap();
        let json = serde_json::to_value(&out).unwrap();
        assert_eq!(json["format"], "rustycloud-export");
        assert_eq!(json["version"], 2);
        let names: Vec<_> = out.users.iter().map(|u| u.username.as_str()).collect();
        assert_eq!(names, ["alice", "bob"]);
        assert_eq!(json["users"][1]["files_dir"], "users/bob/files");
        assert_eq!(json["users"][1]["quota_bytes"], 5);
        assert_eq!(json["users"][1]["app_passwords"][0]["name"], "laptop");
        assert!(json["users"][1].get("password_hash").is_none());

        let with = export(&pool, true, now).await.unwrap();
        assert_eq!(
            with.users[1].password_hash.as_deref(),
            Some("$argon2id$bob")
        );
    }
}

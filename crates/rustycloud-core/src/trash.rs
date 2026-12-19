//! The per-user trash (FR-007, research R5, data-model.md `TrashEntry`).
//!
//! Trashing an item, file or whole folder, is one rename into `trash/<id>/<original name>`,
//! next to a `trash_entries` row. Trashed bytes keep counting toward the user's usage, so
//! trashing and restoring never change it, and restoring is never refused for quota.

use std::io;
use std::sync::Arc;

use serde::Serialize;
use sqlx::SqlitePool;
use time::{Duration, OffsetDateTime};
use tokio::sync::MutexGuard;
use uuid::Uuid;

use crate::clock::{format_rfc3339, parse_rfc3339};
use crate::quota::{Usage, dir_size};
use crate::storage::UserStore;
use crate::storage::dirs::{Storage, UserDirs, blocking};
use crate::storage::entry::{Entry, Kind};
use crate::storage::path::{UserPath, numbered_name, restored_name};
use crate::storage::upload::create_parents;
use crate::{Error, Result, users};

/// How long trashed items are kept (FR-007; fixed in v1).
pub const RETENTION: Duration = Duration::days(30);

/// A trashed item, as the API shows it (openapi `TrashEntry`).
#[derive(Clone, Debug, Serialize)]
pub struct TrashEntry {
    pub id: String,
    pub name: String,
    pub original_path: String,
    pub kind: Kind,
    pub size: u64,
    pub deleted_at: String,
    pub expires_at: String,
}

type Row = (String, String, String, i64, String);

macro_rules! select {
    ($rest:literal) => {
        concat!(
            "SELECT id, original_path, kind, size_bytes, deleted_at FROM trash_entries ",
            $rest
        )
    };
}

fn from_row((id, original_path, kind, size, deleted_at): Row) -> TrashEntry {
    let name = original_path
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .to_string();
    let expires_at = parse_rfc3339(&deleted_at)
        .map(|t| format_rfc3339(t + RETENTION))
        .unwrap_or_default();
    TrashEntry {
        id,
        name,
        original_path,
        kind: if kind == "folder" {
            Kind::Folder
        } else {
            Kind::File
        },
        size: u64::try_from(size).unwrap_or(0),
        deleted_at,
        expires_at,
    }
}

/// The user's trash, newest first.
pub async fn list(pool: &SqlitePool, user_id: i64) -> Result<Vec<TrashEntry>> {
    let rows: Vec<Row> = sqlx::query_as(select!("WHERE user_id = ? ORDER BY deleted_at DESC, id"))
        .bind(user_id)
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().map(from_row).collect())
}

async fn get(pool: &SqlitePool, user_id: i64, id: &str) -> Result<TrashEntry> {
    let row: Option<Row> = sqlx::query_as(select!("WHERE user_id = ? AND id = ?"))
        .bind(user_id)
        .bind(id)
        .fetch_optional(pool)
        .await?;
    row.map(from_row).ok_or(Error::NotFound)
}

/// Moves `path` to the trash, taking the user's commit lock.
pub async fn trash(store: &UserStore, path: &UserPath) -> Result<TrashEntry> {
    let dirs = Arc::clone(&store.dirs);
    let guard = dirs.commit_lock().await;
    trash_locked(store, path, &guard).await
}

/// Moves `path` to the trash. The caller holds the user's commit lock (the guard is the
/// proof), e.g. while replacing a move or copy destination.
pub async fn trash_locked(
    store: &UserStore,
    path: &UserPath,
    _guard: &MutexGuard<'_, ()>,
) -> Result<TrashEntry> {
    let name = path
        .name()
        .ok_or_else(|| Error::Invalid("path: the root folder cannot be deleted".into()))?
        .to_string();
    let (d, p) = (Arc::clone(&store.dirs), path.clone());
    let (kind, size) = blocking(move || {
        let md = d.stat(&p)?;
        let kind = Kind::of(&md);
        let size = match kind {
            Kind::File => md.len(),
            Kind::Folder => {
                let sub = d
                    .files
                    .open_dir(p.to_rel_path())
                    .map_err(|e| d.map_io(e, &p))?;
                dir_size(&sub)?
            }
        };
        Ok((kind, size))
    })
    .await?;

    let id = Uuid::new_v4().to_string();
    let deleted_at = format_rfc3339(store.clock.now());
    // The trash row, the end of the item's share links (spec 008 FR-023, research R1) and the
    // rename are one unit: the transaction commits only if the rename succeeded.
    let mut tx = store.pool.begin().await?;
    sqlx::query(
        "INSERT INTO trash_entries (id, user_id, original_path, kind, size_bytes, deleted_at) \
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(store.user_id())
    .bind(path.to_string())
    .bind(kind.as_str())
    .bind(i64::try_from(size).unwrap_or(i64::MAX))
    .bind(&deleted_at)
    .execute(&mut *tx)
    .await?;
    let removed = crate::shares::delete_under(&mut tx, store.user_id(), path).await?;

    let (d, p, folder, item) = (Arc::clone(&store.dirs), path.clone(), id.clone(), name);
    let moved = blocking(move || {
        d.trash.create_dir(&folder)?;
        let rel = std::path::Path::new(&folder).join(&item);
        if let Err(e) = d.files.rename(p.to_rel_path(), &d.trash, rel) {
            let _ = d.trash.remove_dir(&folder);
            return Err(d.map_io(e, &p));
        }
        Ok(())
    })
    .await;
    if let Err(e) = moved {
        tx.rollback().await?;
        return Err(e);
    }
    tx.commit().await?;
    for share in removed {
        tracing::info!(id = share, reason = "trashed", "share removed");
    }
    get(&store.pool, store.user_id(), &id).await
}

/// Moves a trashed item back to its original path, or to `name (restored).ext` if that is
/// taken, recreating missing parent folders. Never checks quota.
pub async fn restore(store: &UserStore, id: &str) -> Result<Entry> {
    let entry = get(&store.pool, store.user_id(), id).await?;
    let original = UserPath::parse(&entry.original_path)?;
    if let Some(parent) = original.parent() {
        create_parents(&store.dirs, &parent).await?;
    }
    let dirs = Arc::clone(&store.dirs);
    let guard = dirs.commit_lock().await;
    let (d, folder, name) = (Arc::clone(&dirs), entry.id.clone(), entry.name.clone());
    let restored = blocking(move || {
        let target = free_restore_path(&d, &original)?;
        let rel = std::path::Path::new(&folder).join(&name);
        d.trash
            .rename(&rel, &d.files, target.to_rel_path())
            .map_err(|e| d.map_io(e, &target))?;
        let _ = d.trash.remove_dir(&folder);
        let md = d.stat(&target)?;
        Ok(Entry::from_metadata(&target, &md))
    })
    .await?;
    drop(guard);
    delete_row(&store.pool, id).await?;
    Ok(restored)
}

fn free_restore_path(dirs: &UserDirs, original: &UserPath) -> Result<UserPath> {
    if !dirs.occupied(original)? {
        return Ok(original.clone());
    }
    let name = original.name().ok_or(Error::InvalidDestination)?;
    let restored = original.with_name(&restored_name(name))?;
    if !dirs.occupied(&restored)? {
        return Ok(restored);
    }
    let base = restored.name().unwrap_or_default().to_string();
    for n in 1.. {
        let candidate = original.with_name(&numbered_name(&base, n))?;
        if !dirs.occupied(&candidate)? {
            return Ok(candidate);
        }
    }
    unreachable!("the name space is not exhausted")
}

async fn delete_row(pool: &SqlitePool, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM trash_entries WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

/// Removes `trash/<id>` from disk and returns the bytes it held.
async fn remove_item(dirs: &Arc<UserDirs>, id: &str) -> Result<u64> {
    let (d, folder) = (Arc::clone(dirs), id.to_string());
    blocking(move || {
        let size = match d.trash.open_dir(&folder) {
            Ok(sub) => dir_size(&sub)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(0),
            Err(e) => return Err(e.into()),
        };
        d.trash.remove_dir_all(&folder)?;
        Ok(size)
    })
    .await
}

/// Permanently deletes one trash entry.
pub async fn delete(store: &UserStore, id: &str) -> Result<()> {
    let entry = get(&store.pool, store.user_id(), id).await?;
    store.usage.ensure(&store.dirs).await?;
    let freed = remove_item(&store.dirs, &entry.id).await?;
    delete_row(&store.pool, &entry.id).await?;
    store
        .usage
        .adjust(store.user_id(), -i64::try_from(freed).unwrap_or(0));
    Ok(())
}

/// Permanently deletes every trash entry of the user.
pub async fn empty(store: &UserStore) -> Result<()> {
    for entry in list(&store.pool, store.user_id()).await? {
        delete(store, &entry.id).await?;
    }
    Ok(())
}

/// Permanently deletes every entry deleted more than `RETENTION` before `now`, for all users.
/// Returns how many were removed.
pub async fn purge(
    pool: &SqlitePool,
    storage: &Storage,
    usage: &Usage,
    now: OffsetDateTime,
) -> Result<usize> {
    let cutoff = format_rfc3339(now - RETENTION);
    let rows: Vec<(String, i64)> =
        sqlx::query_as("SELECT id, user_id FROM trash_entries WHERE deleted_at <= ?")
            .bind(&cutoff)
            .fetch_all(pool)
            .await?;
    let mut purged = 0;
    for (id, user_id) in rows {
        let Some(user) = users::get(pool, user_id).await? else {
            continue;
        };
        let dirs = storage.user(user.id, &user.username).await?;
        usage.ensure(&dirs).await?;
        let freed = remove_item(&dirs, &id).await?;
        delete_row(pool, &id).await?;
        usage.adjust(user_id, -i64::try_from(freed).unwrap_or(0));
        purged += 1;
    }
    Ok(purged)
}

/// Startup check: drops rows whose item is gone from disk, and logs folders in `trash/` that
/// have no row (they are left alone). Returns the number of rows dropped.
pub async fn reconcile(pool: &SqlitePool, dirs: &Arc<UserDirs>) -> Result<usize> {
    let entries = list(pool, dirs.user_id).await?;
    let d = Arc::clone(dirs);
    let known: Vec<(String, String)> = entries
        .iter()
        .map(|e| (e.id.clone(), e.name.clone()))
        .collect();
    let (missing, orphans) = blocking(move || {
        let mut missing = Vec::new();
        for (id, name) in &known {
            let rel = std::path::Path::new(id).join(name);
            match d.trash.symlink_metadata(&rel) {
                Ok(_) => {}
                Err(e) if e.kind() == io::ErrorKind::NotFound => missing.push(id.clone()),
                Err(e) => return Err(e.into()),
            }
        }
        let mut orphans = Vec::new();
        for entry in d.trash.entries()? {
            let name = entry?.file_name().to_string_lossy().into_owned();
            if !known.iter().any(|(id, _)| *id == name) {
                orphans.push(name);
            }
        }
        Ok((missing, orphans))
    })
    .await?;
    for id in &missing {
        tracing::warn!(user = %dirs.username, trash_id = %id, "trash item missing on disk; dropping its entry");
        delete_row(pool, id).await?;
    }
    for name in orphans {
        tracing::warn!(user = %dirs.username, item = %name, "item in trash/ has no trash entry; leaving it in place");
    }
    Ok(missing.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::Clock;
    use crate::db;
    use crate::users::Role;

    async fn store() -> (tempfile::TempDir, UserStore, Storage) {
        let data = tempfile::tempdir().unwrap();
        let storage = Storage::open(data.path()).unwrap();
        let pool = db::open_in_memory().await.unwrap();
        let clock = Clock::system();
        let user = users::create(
            &pool,
            &storage,
            "alice",
            "$argon2id$x",
            Role::Admin,
            None,
            clock.now(),
        )
        .await
        .unwrap();
        let dirs = storage.user(user.id, "alice").await.unwrap();
        let store = UserStore {
            dirs,
            usage: Arc::new(Usage::new()),
            pool,
            quota: None,
            clock,
        };
        (data, store, storage)
    }

    fn p(s: &str) -> UserPath {
        UserPath::parse(s).unwrap()
    }

    #[tokio::test]
    async fn trash_restore_round_trip() {
        let (data, store, _storage) = store().await;
        let files = data.path().join("users/alice/files");
        std::fs::create_dir_all(files.join("docs/sub")).unwrap();
        std::fs::write(files.join("docs/sub/a.txt"), b"abc").unwrap();
        std::fs::write(files.join("docs/b.txt"), b"de").unwrap();
        assert_eq!(store.usage.used(&store.dirs).await.unwrap(), 5);

        let t = trash(&store, &p("/docs")).await.unwrap();
        assert_eq!(t.name, "docs");
        assert_eq!(t.kind, Kind::Folder);
        assert_eq!(t.size, 5);
        assert!(!files.join("docs").exists());
        let on_disk = data.path().join("users/alice/trash").join(&t.id);
        assert_eq!(
            std::fs::read(on_disk.join("docs/sub/a.txt")).unwrap(),
            b"abc"
        );
        assert_eq!(store.usage.used(&store.dirs).await.unwrap(), 5);

        let e = restore(&store, &t.id).await.unwrap();
        assert_eq!(e.path, "/docs");
        assert!(files.join("docs/sub/a.txt").exists());
        assert!(!on_disk.exists());
        assert!(list(&store.pool, store.user_id()).await.unwrap().is_empty());
        assert!(matches!(restore(&store, &t.id).await, Err(Error::NotFound)));
    }

    #[tokio::test]
    async fn restore_picks_a_free_name() {
        let (data, store, _storage) = store().await;
        let files = data.path().join("users/alice/files");
        let mut ids = Vec::new();
        for _ in 0..3 {
            std::fs::write(files.join("n.txt"), b"x").unwrap();
            ids.push(trash(&store, &p("/n.txt")).await.unwrap().id);
        }
        assert_eq!(restore(&store, &ids[0]).await.unwrap().name, "n.txt");
        assert_eq!(
            restore(&store, &ids[1]).await.unwrap().name,
            "n (restored).txt"
        );
        assert_eq!(
            restore(&store, &ids[2]).await.unwrap().name,
            "n (restored) (1).txt"
        );
    }

    #[tokio::test]
    async fn purge_respects_retention() {
        let (data, store, storage) = store().await;
        std::fs::write(data.path().join("users/alice/files/old.txt"), b"1234").unwrap();
        let t = trash(&store, &p("/old.txt")).await.unwrap();
        let now = store.clock.now();
        let n = purge(
            &store.pool,
            &storage,
            &store.usage,
            now + Duration::days(29),
        )
        .await
        .unwrap();
        assert_eq!(n, 0);
        let n = purge(
            &store.pool,
            &storage,
            &store.usage,
            now + Duration::days(31),
        )
        .await
        .unwrap();
        assert_eq!(n, 1);
        assert!(!data.path().join("users/alice/trash").join(&t.id).exists());
        assert!(list(&store.pool, store.user_id()).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn failed_moves_leave_no_row() {
        let (_data, store, _storage) = store().await;
        assert!(matches!(
            trash(&store, &p("/missing")).await,
            Err(Error::NotFound)
        ));
        assert!(matches!(
            trash(&store, &UserPath::root()).await,
            Err(Error::Invalid(_))
        ));
        assert!(list(&store.pool, store.user_id()).await.unwrap().is_empty());
    }
}

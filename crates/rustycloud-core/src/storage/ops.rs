//! File operations: list, stat, create folders, move and copy (FR-002–FR-004, FR-008).
//!
//! Every destination check, the trashing of a replaced destination and the final rename run
//! under the user's commit lock (data-model.md "Committing a write"), so no other rustycloud
//! write can slip in between. Copies are first staged in `uploads/` and renamed into place,
//! like uploads.

use std::io;
use std::sync::Arc;

use cap_std::fs::Dir;
use serde::{Deserialize, Serialize};

use crate::quota::dir_size;
use crate::storage::UserStore;
use crate::storage::dirs::{UserDirs, blocking, is_escape};
use crate::storage::entry::Entry;
use crate::storage::path::UserPath;
use crate::storage::upload::{create_parents, new_part_name};
use crate::trash::trash_locked;
use crate::{Error, Result};

/// What to do when the destination of an upload, move or copy is taken (FR-008).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Conflict {
    /// Refuse with `already_exists`.
    #[default]
    Fail,
    /// Uploads overwrite the file. Moves and copies send the destination to the trash first
    /// (data-model.md "Replacing an existing item").
    Replace,
    /// Use the first free `name (n).ext`.
    KeepBoth,
}

/// A folder and its entries (openapi `Listing`).
#[derive(Debug, Serialize)]
pub struct Listing {
    pub folder: Entry,
    pub entries: Vec<Entry>,
}

/// The entry at `path`.
pub async fn stat(store: &UserStore, path: &UserPath) -> Result<Entry> {
    let (d, p) = (Arc::clone(&store.dirs), path.clone());
    blocking(move || Ok(Entry::from_metadata(&p, &d.stat(&p)?))).await
}

/// Lists a folder. Symlinks that stay inside the user's area are shown as what they point to.
/// Symlinks that lead outside are skipped and logged (research R3), as are dangling symlinks
/// and special files.
pub async fn list(store: &UserStore, path: &UserPath) -> Result<Listing> {
    let (d, p) = (Arc::clone(&store.dirs), path.clone());
    blocking(move || list_blocking(&d, &p)).await
}

fn list_blocking(d: &UserDirs, path: &UserPath) -> Result<Listing> {
    let md = d.stat(path)?;
    if !md.is_dir() {
        return Err(Error::WrongKind("this is a file, not a folder"));
    }
    let folder = Entry::from_metadata(path, &md);
    let dir = d
        .files
        .open_dir(path.to_rel_path())
        .map_err(|e| d.map_io(e, path))?;
    let mut entries = Vec::new();
    for item in dir.entries()? {
        let item = item?;
        let Ok(name) = item.file_name().into_string() else {
            tracing::debug!("skipping a name that is not valid UTF-8");
            continue;
        };
        let Ok(child) = path.join(&name) else {
            continue;
        };
        let md = if item.file_type()?.is_symlink() {
            match d.files.metadata(child.to_rel_path()) {
                Ok(md) => md,
                Err(e) if is_escape(&e) => {
                    d.reject(&child);
                    continue;
                }
                Err(_) => continue,
            }
        } else {
            match item.metadata() {
                Ok(md) => md,
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.into()),
            }
        };
        if md.is_file() || md.is_dir() {
            entries.push(Entry::from_metadata(&child, &md));
        }
    }
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(Listing { folder, entries })
}

/// Creates a folder, and any missing parents.
pub async fn mkdir(store: &UserStore, path: &UserPath) -> Result<Entry> {
    if path.is_root() {
        return Err(Error::AlreadyExists(None));
    }
    if let Some(parent) = path.parent() {
        create_parents(&store.dirs, &parent).await?;
    }
    let (d, p) = (Arc::clone(&store.dirs), path.clone());
    blocking(move || {
        if let Err(e) = d.files.create_dir(p.to_rel_path()) {
            if e.kind() == io::ErrorKind::AlreadyExists {
                let existing = d
                    .stat_opt(&p)?
                    .map(|md| Box::new(Entry::from_metadata(&p, &md)));
                return Err(Error::AlreadyExists(existing));
            }
            return Err(d.map_io(e, &p));
        }
        Ok(Entry::from_metadata(&p, &d.stat(&p)?))
    })
    .await
}

/// Checks a move or copy request before touching anything.
fn check_transfer(from: &UserPath, to: &UserPath, conflict: Conflict) -> Result<()> {
    if from.is_root() || to.is_root() {
        return Err(Error::InvalidDestination);
    }
    if to.starts_with(from) {
        return Err(Error::InvalidDestination);
    }
    // Replacing a folder that contains the source would trash the source too.
    if conflict == Conflict::Replace && from.starts_with(to) {
        return Err(Error::InvalidDestination);
    }
    Ok(())
}

/// The source must exist and the destination's parent must be an existing folder.
fn check_ends(d: &UserDirs, from: &UserPath, to: &UserPath) -> Result<cap_std::fs::Metadata> {
    let md = d.stat(from)?;
    let parent = to.parent().unwrap_or_default();
    if !d.stat(&parent)?.is_dir() {
        return Err(Error::WrongKind("the destination folder is a file"));
    }
    Ok(md)
}

/// Where a move or copy lands, decided under the commit lock.
struct Destination {
    path: UserPath,
    /// Something is there and must go to the trash first (`replace`).
    displace: bool,
}

fn resolve_destination(d: &UserDirs, to: &UserPath, conflict: Conflict) -> Result<Destination> {
    if !d.occupied(to)? {
        return Ok(Destination {
            path: to.clone(),
            displace: false,
        });
    }
    match conflict {
        Conflict::Fail => {
            let existing = d
                .stat_opt(to)?
                .map(|md| Box::new(Entry::from_metadata(to, &md)));
            Err(Error::AlreadyExists(existing))
        }
        Conflict::KeepBoth => Ok(Destination {
            path: d.free_name(to)?,
            displace: false,
        }),
        Conflict::Replace => Ok(Destination {
            path: to.clone(),
            displace: true,
        }),
    }
}

/// Moves or renames `from` to `to`.
pub async fn move_item(
    store: &UserStore,
    from: &UserPath,
    to: &UserPath,
    conflict: Conflict,
) -> Result<Entry> {
    check_transfer(from, to, conflict)?;
    let (d, f, t) = (Arc::clone(&store.dirs), from.clone(), to.clone());
    blocking(move || check_ends(&d, &f, &t).map(drop)).await?;

    let dirs = Arc::clone(&store.dirs);
    let guard = dirs.commit_lock().await;
    let (d, t) = (Arc::clone(&dirs), to.clone());
    let dest = blocking(move || resolve_destination(&d, &t, conflict)).await?;
    if dest.displace {
        trash_locked(store, to, &guard).await?;
    }
    // Share links follow the item (spec 008 FR-022, research R1): their paths are rewritten in
    // a transaction that commits only if the rename succeeded.
    let mut tx = store.pool.begin().await?;
    crate::shares::rewrite_paths(&mut tx, store.user_id(), from, &dest.path).await?;
    let (d, f, final_path) = (Arc::clone(&dirs), from.clone(), dest.path.clone());
    let entry = blocking(move || {
        d.files
            .rename(f.to_rel_path(), &d.files, final_path.to_rel_path())
            .map_err(|e| d.map_io(e, &final_path))?;
        Ok(Entry::from_metadata(&final_path, &d.stat(&final_path)?))
    })
    .await;
    match entry {
        Ok(entry) => {
            tx.commit().await?;
            drop(guard);
            Ok(entry)
        }
        Err(e) => {
            tx.rollback().await?;
            Err(e)
        }
    }
}

/// A copy staged in `uploads/`, removed (with its quota reservation returned) unless it is
/// committed.
struct Staged {
    store: UserStore,
    name: String,
    reserved: u64,
    committed: bool,
}

impl Drop for Staged {
    fn drop(&mut self) {
        if !self.committed {
            let uploads = &self.store.dirs.uploads;
            let res = match uploads.symlink_metadata(&self.name) {
                Ok(md) if md.is_dir() => uploads.remove_dir_all(&self.name),
                Ok(_) => uploads.remove_file(&self.name),
                Err(_) => Ok(()),
            };
            if let Err(e) = res {
                tracing::warn!(error = %e, staged = %self.name, "cannot remove a staged copy");
            }
        }
        self.store
            .usage
            .release(self.store.user_id(), self.reserved);
    }
}

/// Copies a file or folder (recursively) to `to`. The whole size is reserved against the
/// storage limit first. Symlinks and special files inside a copied folder are skipped.
pub async fn copy(
    store: &UserStore,
    from: &UserPath,
    to: &UserPath,
    conflict: Conflict,
) -> Result<Entry> {
    check_transfer(from, to, conflict)?;
    store.usage.ensure(&store.dirs).await?;
    let (d, f, t) = (Arc::clone(&store.dirs), from.clone(), to.clone());
    let (is_dir, size) = blocking(move || {
        let md = check_ends(&d, &f, &t)?;
        let size = if md.is_dir() {
            let src = d
                .files
                .open_dir(f.to_rel_path())
                .map_err(|e| d.map_io(e, &f))?;
            dir_size(&src)?
        } else {
            md.len()
        };
        Ok((md.is_dir(), size))
    })
    .await?;

    store.usage.reserve(store.user_id(), store.quota, size)?;
    let mut staged = Staged {
        store: store.clone(),
        name: new_part_name(),
        reserved: size,
        committed: false,
    };
    let (d, f, name) = (Arc::clone(&store.dirs), from.clone(), staged.name.clone());
    let copied = blocking(move || {
        if is_dir {
            d.uploads.create_dir(&name)?;
            let src = d
                .files
                .open_dir(f.to_rel_path())
                .map_err(|e| d.map_io(e, &f))?;
            let dst = d.uploads.open_dir(&name)?;
            Ok(copy_tree(&src, &dst)?)
        } else {
            let src = d.files.open(f.to_rel_path()).map_err(|e| d.map_io(e, &f))?;
            let dst = d.uploads.create(&name)?;
            copy_file(src, dst)
        }
    })
    .await?;

    let dirs = Arc::clone(&store.dirs);
    let guard = dirs.commit_lock().await;
    let (d, t) = (Arc::clone(&dirs), to.clone());
    let dest = blocking(move || resolve_destination(&d, &t, conflict)).await?;
    if dest.displace {
        trash_locked(store, to, &guard).await?;
    }
    let (d, name) = (Arc::clone(&dirs), staged.name.clone());
    let entry = blocking(move || {
        d.uploads
            .rename(&name, &d.files, dest.path.to_rel_path())
            .map_err(|e| d.map_io(e, &dest.path))?;
        Ok(Entry::from_metadata(&dest.path, &d.stat(&dest.path)?))
    })
    .await?;
    drop(guard);

    staged.committed = true;
    store.usage.commit(
        store.user_id(),
        std::mem::take(&mut staged.reserved),
        i64::try_from(copied).unwrap_or(i64::MAX),
    );
    Ok(entry)
}

fn copy_file(src: cap_std::fs::File, dst: cap_std::fs::File) -> Result<u64> {
    let (mut src, mut dst) = (src.into_std(), dst.into_std());
    let n = io::copy(&mut src, &mut dst)?;
    dst.sync_all()?;
    Ok(n)
}

/// Copies the regular files and folders under `src` into `dst`. Returns the bytes copied.
fn copy_tree(src: &Dir, dst: &Dir) -> Result<u64> {
    let mut total = 0;
    for entry in src.entries()? {
        let entry = entry?;
        let name = entry.file_name();
        let ft = entry.file_type()?;
        if ft.is_dir() {
            dst.create_dir(&name)?;
            total += copy_tree(&entry.open_dir()?, &dst.open_dir(&name)?)?;
        } else if ft.is_file() {
            total += copy_file(entry.open()?, dst.create(&name)?)?;
        }
    }
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::Clock;
    use crate::quota::Usage;
    use crate::storage::dirs::Storage;
    use crate::users::{self, Role};
    use crate::{db, trash};

    async fn store(quota: Option<u64>) -> (tempfile::TempDir, UserStore) {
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
            quota,
            clock,
        };
        (data, store)
    }

    fn p(s: &str) -> UserPath {
        UserPath::parse(s).unwrap()
    }

    #[tokio::test]
    async fn lists_and_skips_escaping_symlinks() {
        let (data, store) = store(None).await;
        let files = data.path().join("users/alice/files");
        std::fs::write(files.join("b.txt"), b"bb").unwrap();
        std::fs::create_dir(files.join("a")).unwrap();
        std::os::unix::fs::symlink("/etc", files.join("etc")).unwrap();
        std::os::unix::fs::symlink("a", files.join("alias")).unwrap();
        std::os::unix::fs::symlink("nowhere", files.join("dangling")).unwrap();
        let l = list(&store, &UserPath::root()).await.unwrap();
        let names: Vec<_> = l.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["a", "alias", "b.txt"]);
        assert_eq!(l.folder.path, "/");
        assert!(matches!(
            list(&store, &p("/b.txt")).await,
            Err(Error::WrongKind(_))
        ));
        assert!(matches!(
            list(&store, &p("/etc")).await,
            Err(Error::PathRejected)
        ));
    }

    #[tokio::test]
    async fn move_with_each_conflict_policy() {
        let (data, store) = store(None).await;
        let files = data.path().join("users/alice/files");
        for (n, c) in [("a.txt", "A"), ("b.txt", "B"), ("c.txt", "C")] {
            std::fs::write(files.join(n), c).unwrap();
        }
        assert!(matches!(
            move_item(&store, &p("/a.txt"), &p("/b.txt"), Conflict::Fail).await,
            Err(Error::AlreadyExists(Some(_)))
        ));
        let e = move_item(&store, &p("/a.txt"), &p("/b.txt"), Conflict::KeepBoth)
            .await
            .unwrap();
        assert_eq!(e.name, "b (1).txt");
        let e = move_item(&store, &p("/c.txt"), &p("/b.txt"), Conflict::Replace)
            .await
            .unwrap();
        assert_eq!(e.name, "b.txt");
        assert_eq!(std::fs::read_to_string(files.join("b.txt")).unwrap(), "C");
        let t = trash::list(&store.pool, store.user_id()).await.unwrap();
        assert_eq!(t.len(), 1);
        assert_eq!(t[0].original_path, "/b.txt");

        std::fs::create_dir_all(files.join("d/e")).unwrap();
        assert!(matches!(
            move_item(&store, &p("/d"), &p("/d/e/d"), Conflict::Fail).await,
            Err(Error::InvalidDestination)
        ));
        assert!(matches!(
            move_item(&store, &p("/d/e"), &p("/d"), Conflict::Replace).await,
            Err(Error::InvalidDestination)
        ));
        assert!(matches!(
            move_item(&store, &p("/d"), &p("/nope/d"), Conflict::Fail).await,
            Err(Error::NotFound)
        ));
    }

    #[tokio::test]
    async fn copy_reserves_quota_and_counts_usage() {
        let (data, store) = store(Some(20)).await;
        let files = data.path().join("users/alice/files");
        std::fs::create_dir_all(files.join("dir/sub")).unwrap();
        std::fs::write(files.join("dir/a"), b"12345").unwrap();
        std::fs::write(files.join("dir/sub/b"), b"123").unwrap();
        std::os::unix::fs::symlink("/etc/passwd", files.join("dir/leak")).unwrap();
        let e = copy(&store, &p("/dir"), &p("/copy"), Conflict::Fail)
            .await
            .unwrap();
        assert_eq!(e.path, "/copy");
        assert_eq!(std::fs::read(files.join("copy/sub/b")).unwrap(), b"123");
        assert!(!files.join("copy/leak").exists(), "symlinks are not copied");
        assert_eq!(store.usage.used(&store.dirs).await.unwrap(), 16);
        let err = copy(&store, &p("/dir"), &p("/copy2"), Conflict::Fail)
            .await
            .unwrap_err();
        assert!(matches!(err, Error::QuotaExceeded { .. }));
        assert!(!files.join("copy2").exists());
        assert_eq!(
            std::fs::read_dir(data.path().join("users/alice/uploads"))
                .unwrap()
                .count(),
            0,
            "staging is cleaned up"
        );
        let e = copy(
            &store,
            &p("/dir/sub/b"),
            &p("/copy/sub/b"),
            Conflict::KeepBoth,
        )
        .await
        .unwrap();
        assert_eq!(e.name, "b (1)");
        assert_eq!(store.usage.used(&store.dirs).await.unwrap(), 19);
    }

    #[tokio::test]
    async fn mkdir_refuses_existing_items() {
        let (_data, store) = store(None).await;
        let e = mkdir(&store, &p("/x/y")).await.unwrap();
        assert_eq!(e.path, "/x/y");
        assert!(matches!(
            mkdir(&store, &p("/x/y")).await,
            Err(Error::AlreadyExists(Some(_)))
        ));
    }
}

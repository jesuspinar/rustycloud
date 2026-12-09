//! Uploads: a streaming writer into `uploads/<uuid>.part` and the commit that re-checks the
//! write's precondition under the user's commit lock (data-model.md "Committing a write",
//! research R1.8, R12).
//!
//! The `.part` file lives on the same filesystem as `files/`, so the commit is one atomic
//! rename. An upload that fails, is refused or is abandoned removes its `.part` file and
//! returns its quota reservation when the writer is dropped.

use std::io;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use bytes::Bytes;
use futures_util::{Stream, StreamExt};
use tokio::io::AsyncWriteExt;

use crate::storage::UserStore;
use crate::storage::dirs::{UserDirs, blocking};
use crate::storage::entry::{Entry, etag};
use crate::storage::path::UserPath;
use crate::{Error, Result};

/// Suffix of in-progress uploads and staged copies in `uploads/`.
pub const PART_SUFFIX: &str = ".part";

/// What must hold at commit time for the write to land.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Precondition {
    /// Create the file, or replace an existing file.
    Any,
    /// `If-Match: *`: a file must exist at the target.
    Exists,
    /// `If-None-Match: *` (WebDAV) or `conflict=fail` (web API): nothing may exist there.
    Absent,
    /// `If-Match: <etag>`: the target's current ETag must still be this one.
    Etag(String),
    /// `conflict=keep_both`: if the target is taken, use the first free `name (n).ext`, chosen
    /// at commit.
    KeepBoth,
}

/// The result of a commit: the entry as stat'ed under the lock, and whether it is new.
#[derive(Debug)]
pub struct Committed {
    pub entry: Entry,
    /// No item existed at the final path before this write.
    pub created: bool,
}

/// A new name for a staged file or folder in `uploads/`.
pub fn new_part_name() -> String {
    format!("{}{PART_SUFFIX}", uuid::Uuid::new_v4())
}

/// Streams one upload into `uploads/<uuid>.part`.
pub struct UploadWriter {
    store: UserStore,
    part: String,
    file: Option<tokio::fs::File>,
    written: u64,
    /// Bytes of the file this upload replaces: they are freed at commit, so only the size
    /// difference counts toward the limit (research R12).
    credit: u64,
    reserved: u64,
    finished: bool,
    #[cfg(test)]
    fail_after: Option<u64>,
}

impl UploadWriter {
    /// Starts an upload. `credit` is the size of the file it is expected to replace (0 for a new
    /// file). A known `expected_len` is reserved up front, so a too-large upload fails before
    /// any bytes are read.
    pub async fn create(store: &UserStore, credit: u64, expected_len: Option<u64>) -> Result<Self> {
        store.usage.ensure(&store.dirs).await?;
        let mut writer = Self {
            store: store.clone(),
            part: new_part_name(),
            file: None,
            written: 0,
            credit,
            reserved: 0,
            finished: false,
            #[cfg(test)]
            fail_after: None,
        };
        if let Some(len) = expected_len {
            writer.reserve_up_to(len)?;
        }
        let dirs = Arc::clone(&store.dirs);
        let name = writer.part.clone();
        let file = blocking(move || Ok(dirs.uploads.create(&name)?.into_std())).await?;
        writer.file = Some(tokio::fs::File::from_std(file));
        Ok(writer)
    }

    /// Bytes written so far.
    pub fn written(&self) -> u64 {
        self.written
    }

    fn reserve_up_to(&mut self, total: u64) -> Result<()> {
        let need = total.saturating_sub(self.credit);
        if need > self.reserved {
            self.store.usage.reserve(
                self.store.user_id(),
                self.store.quota,
                need - self.reserved,
            )?;
            self.reserved = need;
        }
        Ok(())
    }

    /// Appends one chunk, reserving quota for it first.
    pub async fn write(&mut self, chunk: &[u8]) -> Result<()> {
        let total = self.written + chunk.len() as u64;
        self.reserve_up_to(total)?;
        #[cfg(test)]
        if self.fail_after.is_some_and(|limit| total > limit) {
            return Err(io::Error::from_raw_os_error(28).into());
        }
        self.file
            .as_mut()
            .expect("the file is open until commit")
            .write_all(chunk)
            .await?;
        self.written = total;
        Ok(())
    }

    /// Writes a whole request body. A body error (the client went away) is `Interrupted`.
    pub async fn write_stream<S, E>(&mut self, mut body: S) -> Result<()>
    where
        S: Stream<Item = std::result::Result<Bytes, E>> + Unpin,
        E: std::fmt::Display,
    {
        while let Some(chunk) = body.next().await {
            let chunk = chunk.map_err(|e| {
                tracing::debug!(error = %e, "upload body ended early");
                Error::Interrupted
            })?;
            self.write(&chunk).await?;
        }
        Ok(())
    }

    /// Moves the upload into place at `target` if `pre` still holds (data-model.md
    /// "Committing a write"). Missing parent folders are created. `mtime` (`X-OC-Mtime`) is
    /// applied to the temp file before the rename.
    pub async fn commit(
        mut self,
        target: &UserPath,
        pre: Precondition,
        mtime: Option<SystemTime>,
    ) -> Result<Committed> {
        if target.is_root() {
            return Err(Error::Invalid(
                "path: the root folder cannot be a file".into(),
            ));
        }
        // Step 1, outside the lock: the client's mtime and fsync.
        let mut file = self.file.take().expect("commit runs once");
        file.flush().await?;
        let std_file = file.into_std().await;
        blocking(move || {
            if let Some(t) = mtime {
                std_file.set_modified(t)?;
            }
            std_file.sync_all()?;
            Ok(())
        })
        .await?;
        if let Some(parent) = target.parent() {
            create_parents(&self.store.dirs, &parent).await?;
        }

        // Steps 2–4: under the commit lock, re-check, rename and stat.
        let dirs = Arc::clone(&self.store.dirs);
        let guard = dirs.commit_lock().await;
        let (d, part, t) = (Arc::clone(&dirs), self.part.clone(), target.clone());
        let (entry, created, old_size) =
            blocking(move || commit_locked(&d, &part, &t, &pre)).await?;
        drop(guard);

        self.finished = true;
        let delta = i64::try_from(entry.size.unwrap_or(0)).unwrap_or(i64::MAX)
            - i64::try_from(old_size).unwrap_or(i64::MAX);
        self.store
            .usage
            .commit(self.store.user_id(), self.reserved, delta);
        self.reserved = 0;
        Ok(Committed { entry, created })
    }
}

impl Drop for UploadWriter {
    fn drop(&mut self) {
        if !self.finished {
            match self.store.dirs.uploads.remove_file(&self.part) {
                Ok(()) => {}
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => tracing::warn!(error = %e, part = %self.part, "cannot remove temp file"),
            }
        }
        if self.reserved > 0 {
            self.store
                .usage
                .release(self.store.user_id(), self.reserved);
        }
    }
}

/// Creates `folder` and its missing parents in `files/`.
pub async fn create_parents(dirs: &Arc<UserDirs>, folder: &UserPath) -> Result<()> {
    if folder.is_root() {
        return Ok(());
    }
    let (d, f) = (Arc::clone(dirs), folder.clone());
    blocking(move || {
        d.files
            .create_dir_all(f.to_rel_path())
            .map_err(|e| d.map_io(e, &f))
    })
    .await
}

/// Under the commit lock: checks `pre` against the target as it is now, renames the `.part`
/// file into place and stats the result. Returns the entry, whether it is new, and the size of
/// the file it replaced.
fn commit_locked(
    dirs: &UserDirs,
    part: &str,
    target: &UserPath,
    pre: &Precondition,
) -> Result<(Entry, bool, u64)> {
    let current = dirs.stat_opt(target)?;
    let existing = |md: &cap_std::fs::Metadata| {
        Error::AlreadyExists(Some(Box::new(Entry::from_metadata(target, md))))
    };
    let final_path = match (pre, &current) {
        (Precondition::Exists | Precondition::Etag(_), None) => {
            return Err(Error::PreconditionFailed);
        }
        (Precondition::Absent, Some(md)) => return Err(existing(md)),
        (Precondition::KeepBoth, Some(_)) => dirs.free_name(target)?,
        // A file never replaces a folder.
        (_, Some(md)) if md.is_dir() => return Err(existing(md)),
        (Precondition::Etag(tag), Some(md)) if etag(md) != *tag => {
            return Err(Error::PreconditionFailed);
        }
        _ => target.clone(),
    };
    let replaced = if final_path == *target {
        current.as_ref()
    } else {
        None
    };
    let old_size = replaced.map_or(0, cap_std::fs::Metadata::len);
    dirs.uploads
        .rename(part, &dirs.files, final_path.to_rel_path())
        .map_err(|e| dirs.map_io(e, &final_path))?;
    let md = dirs.stat(&final_path)?;
    Ok((
        Entry::from_metadata(&final_path, &md),
        replaced.is_none(),
        old_size,
    ))
}

/// Removes `.part` files and staged copies in `uploads/` older than `older_than`, left by a
/// crash or a lost connection (data-model.md On-disk layout). Returns how many were removed.
pub async fn cleanup_stale_uploads(dirs: &Arc<UserDirs>, older_than: Duration) -> Result<usize> {
    let d = Arc::clone(dirs);
    blocking(move || {
        let now = SystemTime::now();
        let mut removed = 0;
        for entry in d.uploads.entries()? {
            let entry = entry?;
            let name = entry.file_name();
            if !name.to_string_lossy().ends_with(PART_SUFFIX) {
                continue;
            }
            let md = entry.metadata()?;
            let modified = md.modified()?.into_std();
            if now.duration_since(modified).unwrap_or_default() < older_than {
                continue;
            }
            let res = if md.is_dir() {
                d.uploads.remove_dir_all(&name)
            } else {
                d.uploads.remove_file(&name)
            };
            match res {
                Ok(()) => removed += 1,
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.into()),
            }
        }
        Ok(removed)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::Clock;
    use crate::db;
    use crate::quota::Usage;
    use crate::storage::dirs::Storage;

    async fn store(quota: Option<u64>) -> (tempfile::TempDir, UserStore) {
        let data = tempfile::tempdir().unwrap();
        let storage = Storage::open(data.path()).unwrap();
        let dirs = storage.user(1, "alice").await.unwrap();
        let store = UserStore {
            dirs,
            usage: Arc::new(Usage::new()),
            pool: db::open_in_memory().await.unwrap(),
            quota,
            clock: Clock::system(),
        };
        (data, store)
    }

    fn uploads_empty(data: &tempfile::TempDir) -> bool {
        std::fs::read_dir(data.path().join("users/alice/uploads"))
            .unwrap()
            .count()
            == 0
    }

    async fn write(store: &UserStore, data: &[u8]) -> UploadWriter {
        let mut w = UploadWriter::create(store, 0, None).await.unwrap();
        w.write(data).await.unwrap();
        w
    }

    fn p(s: &str) -> UserPath {
        UserPath::parse(s).unwrap()
    }

    #[tokio::test]
    async fn commits_create_parents_and_count_usage() {
        let (data, store) = store(None).await;
        let w = write(&store, b"hello").await;
        let c = w
            .commit(&p("/a/b/c.txt"), Precondition::Absent, None)
            .await
            .unwrap();
        assert!(c.created);
        assert_eq!(c.entry.path, "/a/b/c.txt");
        assert_eq!(c.entry.size, Some(5));
        assert_eq!(
            std::fs::read(data.path().join("users/alice/files/a/b/c.txt")).unwrap(),
            b"hello"
        );
        assert!(uploads_empty(&data));
        assert_eq!(store.usage.used(&store.dirs).await.unwrap(), 5);

        // Replacing counts only the difference.
        let w = write(&store, b"hi").await;
        let c = w
            .commit(&p("/a/b/c.txt"), Precondition::Any, None)
            .await
            .unwrap();
        assert!(!c.created);
        assert_eq!(store.usage.used(&store.dirs).await.unwrap(), 2);
    }

    #[tokio::test]
    async fn two_writers_with_the_same_etag_cannot_both_commit() {
        let (data, store) = store(None).await;
        let base = write(&store, b"base")
            .await
            .commit(&p("/f.txt"), Precondition::Absent, None)
            .await
            .unwrap();
        let tag = base.entry.etag;
        let a = write(&store, b"from a").await;
        let b = write(&store, b"from b").await;
        let target = p("/f.txt");
        let (ra, rb) = tokio::join!(
            a.commit(&target, Precondition::Etag(tag.clone()), None),
            b.commit(&target, Precondition::Etag(tag.clone()), None),
        );
        let ok = [ra.is_ok(), rb.is_ok()];
        assert_eq!(ok.iter().filter(|x| **x).count(), 1, "{ra:?} {rb:?}");
        let failed = if ra.is_ok() { rb } else { ra };
        assert!(matches!(failed, Err(Error::PreconditionFailed)));
        assert!(uploads_empty(&data), "the losing .part is removed");
    }

    #[tokio::test]
    async fn two_writers_creating_one_name_cannot_both_commit() {
        let (data, store) = store(None).await;
        let a = write(&store, b"a").await;
        let b = write(&store, b"b").await;
        let target = p("/new.txt");
        let (ra, rb) = tokio::join!(
            a.commit(&target, Precondition::Absent, None),
            b.commit(&target, Precondition::Absent, None),
        );
        assert_eq!(usize::from(ra.is_ok()) + usize::from(rb.is_ok()), 1);
        let failed = if ra.is_ok() { rb } else { ra };
        assert!(matches!(failed, Err(Error::AlreadyExists(Some(_)))));
        assert!(uploads_empty(&data));
        assert_eq!(store.usage.used(&store.dirs).await.unwrap(), 1);
    }

    #[tokio::test]
    async fn keep_both_picks_the_free_name_at_commit() {
        let (_data, store) = store(None).await;
        for expected in ["x.txt", "x (1).txt", "x (2).txt"] {
            let c = write(&store, b"x")
                .await
                .commit(&p("/x.txt"), Precondition::KeepBoth, None)
                .await
                .unwrap();
            assert_eq!(c.entry.name, expected);
            assert!(c.created);
        }
    }

    #[tokio::test]
    async fn preconditions() {
        let (data, store) = store(None).await;
        let r = write(&store, b"x")
            .await
            .commit(&p("/f"), Precondition::Exists, None)
            .await;
        assert!(matches!(r, Err(Error::PreconditionFailed)));
        std::fs::create_dir(data.path().join("users/alice/files/dir")).unwrap();
        let r = write(&store, b"x")
            .await
            .commit(&p("/dir"), Precondition::Any, None)
            .await;
        assert!(
            matches!(r, Err(Error::AlreadyExists(_))),
            "a file never replaces a folder"
        );
        let mtime = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        let c = write(&store, b"x")
            .await
            .commit(&p("/m"), Precondition::Any, Some(mtime))
            .await
            .unwrap();
        assert_eq!(c.entry.modified, "2023-11-14T22:13:20Z");
    }

    #[tokio::test]
    async fn disk_full_fails_cleanly() {
        let (data, store) = store(None).await;
        let mut w = UploadWriter::create(&store, 0, None).await.unwrap();
        w.fail_after = Some(10);
        w.write(b"0123456789").await.unwrap();
        let err = w.write(b"more").await.unwrap_err();
        assert!(matches!(err, Error::InsufficientStorage), "{err:?}");
        drop(w);
        assert!(uploads_empty(&data), "no partial file is left");
        assert!(!data.path().join("users/alice/files/f").exists());
        // The reservation is returned.
        assert!(store.usage.check(1, Some(1), 1).is_ok());
    }

    #[tokio::test]
    async fn quota_is_reserved_while_writing() {
        let (data, store) = store(Some(10)).await;
        let mut w = UploadWriter::create(&store, 0, None).await.unwrap();
        w.write(b"12345678").await.unwrap();
        let err = w.write(b"abc").await.unwrap_err();
        assert_eq!(err.to_string(), "storage limit reached: 0 B of 10 B used");
        drop(w);
        assert!(uploads_empty(&data));
        assert!(matches!(
            UploadWriter::create(&store, 0, Some(11)).await,
            Err(Error::QuotaExceeded { .. })
        ));
        // A replacement only needs room for the difference.
        let c = write(&store, b"1234567890")
            .await
            .commit(&p("/f"), Precondition::Any, None)
            .await
            .unwrap();
        assert_eq!(c.entry.size, Some(10));
        let mut w = UploadWriter::create(&store, 10, Some(10)).await.unwrap();
        w.write(b"abcdefghij").await.unwrap();
        w.commit(&p("/f"), Precondition::Any, None).await.unwrap();
        assert_eq!(store.usage.used(&store.dirs).await.unwrap(), 10);
    }

    #[tokio::test]
    async fn stale_parts_are_cleaned_up() {
        let (data, store) = store(None).await;
        let uploads = data.path().join("users/alice/uploads");
        std::fs::write(uploads.join("old.part"), b"x").unwrap();
        let old = SystemTime::now() - Duration::from_hours(25);
        std::fs::File::options()
            .write(true)
            .open(uploads.join("old.part"))
            .unwrap()
            .set_modified(old)
            .unwrap();
        std::fs::write(uploads.join("new.part"), b"x").unwrap();
        let n = cleanup_stale_uploads(&store.dirs, Duration::from_hours(24))
            .await
            .unwrap();
        assert_eq!(n, 1);
        assert!(uploads.join("new.part").exists());
    }
}

//! Per-user cap-std directory capabilities (research R3, data-model.md On-disk layout).
//!
//! Every access to user files goes through a `Dir` opened on `users/<name>/files`, `trash` or
//! `uploads`. cap-std resolves paths beneath that directory with `openat2(RESOLVE_BENEATH)`, so
//! `..` and symlinks that lead outside are refused by the kernel.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use cap_std::ambient_authority;
use cap_std::fs::{Dir, Metadata};
use tokio::sync::MutexGuard;

use crate::storage::path::{UserPath, numbered_name};
use crate::{Error, Result};

pub const USERS_DIR: &str = "users";
pub const FILES: &str = "files";
pub const TRASH: &str = "trash";
pub const UPLOADS: &str = "uploads";

/// The storage root (`<data_dir>/users`) and a cache of opened per-user handles.
pub struct Storage {
    users_path: PathBuf,
    users: Arc<Dir>,
    cache: Mutex<HashMap<i64, Arc<UserDirs>>>,
}

/// One user's directory handles, plus the commit lock that serializes the final check and
/// rename of every write by this user (data-model.md "Committing a write").
pub struct UserDirs {
    pub user_id: i64,
    pub username: String,
    pub files: Dir,
    pub trash: Dir,
    pub uploads: Dir,
    commit_lock: tokio::sync::Mutex<()>,
}

impl Storage {
    /// Opens `<data_dir>/users`, creating it if missing.
    pub fn open(data_dir: &Path) -> io::Result<Self> {
        let users_path = data_dir.join(USERS_DIR);
        std::fs::create_dir_all(&users_path)?;
        let users = Dir::open_ambient_dir(&users_path, ambient_authority())?;
        Ok(Self {
            users_path,
            users: Arc::new(users),
            cache: Mutex::default(),
        })
    }

    /// `<data_dir>/users`.
    pub fn users_path(&self) -> &Path {
        &self.users_path
    }

    /// The handles for a user, opened (and created if missing) on first use, then cached.
    pub async fn user(&self, user_id: i64, username: &str) -> Result<Arc<UserDirs>> {
        if let Some(dirs) = self
            .cache
            .lock()
            .expect("storage cache poisoned")
            .get(&user_id)
        {
            return Ok(Arc::clone(dirs));
        }
        let users = Arc::clone(&self.users);
        let name = username.to_string();
        let opened = blocking(move || open_user(&users, user_id, &name)).await?;
        let mut cache = self.cache.lock().expect("storage cache poisoned");
        // Another request may have opened it meanwhile. Keep the first so the commit lock is
        // shared by everyone.
        Ok(Arc::clone(
            cache.entry(user_id).or_insert_with(|| Arc::new(opened)),
        ))
    }

    /// Creates `users/<name>/{files,trash,uploads}` for a new account.
    pub async fn create_user_dirs(&self, username: &str) -> Result<()> {
        let users = Arc::clone(&self.users);
        let name = username.to_string();
        blocking(move || {
            for sub in [FILES, TRASH, UPLOADS] {
                users.create_dir_all(Path::new(&name).join(sub))?;
            }
            Ok(())
        })
        .await
    }

    /// Deletes `users/<name>/` and everything in it, and forgets the cached handles.
    pub async fn remove_user(&self, user_id: i64, username: &str) -> Result<()> {
        self.cache
            .lock()
            .expect("storage cache poisoned")
            .remove(&user_id);
        let users = Arc::clone(&self.users);
        let name = username.to_string();
        blocking(move || match users.remove_dir_all(&name) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        })
        .await
    }

    /// Every cached user, for background jobs.
    pub fn cached(&self) -> Vec<Arc<UserDirs>> {
        self.cache
            .lock()
            .expect("storage cache poisoned")
            .values()
            .cloned()
            .collect()
    }
}

fn open_user(users: &Dir, user_id: i64, username: &str) -> Result<UserDirs> {
    // The username is validated against `^[a-z0-9][a-z0-9._-]{0,31}$` before it reaches here,
    // and cap-std confines it beneath `users/` regardless.
    let open = |sub: &str| -> Result<Dir> {
        let rel = Path::new(username).join(sub);
        users.create_dir_all(&rel)?;
        Ok(users.open_dir(&rel)?)
    };
    Ok(UserDirs {
        user_id,
        username: username.to_string(),
        files: open(FILES)?,
        trash: open(TRASH)?,
        uploads: open(UPLOADS)?,
        commit_lock: tokio::sync::Mutex::new(()),
    })
}

impl UserDirs {
    /// Takes this user's commit lock. Hold it only for a destination check and its rename.
    pub async fn commit_lock(&self) -> MutexGuard<'_, ()> {
        self.commit_lock.lock().await
    }

    /// Records a refused escape attempt and returns `PathRejected`.
    pub fn reject(&self, path: &dyn std::fmt::Display) -> Error {
        tracing::warn!(
            event = "security.path_rejected",
            user = %self.username,
            path = %path,
            "security.path_rejected: request tried to leave the user's storage area"
        );
        Error::PathRejected
    }

    /// Converts an I/O error on `path`, recognizing cap-std's sandbox escape errors.
    pub fn map_io(&self, err: io::Error, path: &UserPath) -> Error {
        if is_escape(&err) {
            self.reject(path)
        } else {
            err.into()
        }
    }

    /// Metadata of `path` in `files/`, following symlinks that stay inside. `None` if nothing
    /// is there. Blocking.
    pub fn stat_opt(&self, path: &UserPath) -> Result<Option<Metadata>> {
        match self.files.metadata(path.to_rel_path()) {
            Ok(md) => Ok(Some(md)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(self.map_io(e, path)),
        }
    }

    /// Metadata of `path` in `files/`, or `NotFound`. Blocking.
    pub fn stat(&self, path: &UserPath) -> Result<Metadata> {
        self.stat_opt(path)?.ok_or(Error::NotFound)
    }

    /// Whether anything, even a dangling symlink, has this name. Blocking.
    pub fn occupied(&self, path: &UserPath) -> Result<bool> {
        match self.files.symlink_metadata(path.to_rel_path()) {
            Ok(_) => Ok(true),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(self.map_io(e, path)),
        }
    }

    /// The first free sibling name for `path`: `name (1).ext`, `name (2).ext`, ...
    /// (data-model.md Entry.name). Call it under the commit lock. Blocking.
    pub fn free_name(&self, path: &UserPath) -> Result<UserPath> {
        let name = path.name().ok_or(Error::InvalidDestination)?;
        for n in 1.. {
            let candidate = path.with_name(&numbered_name(name, n))?;
            if !self.occupied(&candidate)? {
                return Ok(candidate);
            }
        }
        unreachable!("the name space is not exhausted")
    }
}

/// Whether cap-std refused a path because it led outside the directory (`..`, an absolute or
/// escaping symlink).
pub fn is_escape(err: &io::Error) -> bool {
    err.kind() == io::ErrorKind::PermissionDenied
        && err.to_string().contains("outside of the filesystem")
}

/// Runs blocking filesystem work on tokio's blocking pool, keeping the caller's tracing
/// subscriber so its log events are not lost.
pub async fn blocking<F, R>(f: F) -> Result<R>
where
    F: FnOnce() -> Result<R> + Send + 'static,
    R: Send + 'static,
{
    let dispatch = tracing::dispatcher::get_default(Clone::clone);
    tokio::task::spawn_blocking(move || tracing::dispatcher::with_default(&dispatch, f)).await?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn creates_and_caches_user_dirs() {
        let data = tempfile::tempdir().unwrap();
        let storage = Storage::open(data.path()).unwrap();
        storage.create_user_dirs("alice").await.unwrap();
        for sub in [FILES, TRASH, UPLOADS] {
            assert!(data.path().join("users/alice").join(sub).is_dir());
        }
        let a = storage.user(1, "alice").await.unwrap();
        let b = storage.user(1, "alice").await.unwrap();
        assert!(Arc::ptr_eq(&a, &b), "one handle (and commit lock) per user");
        storage.remove_user(1, "alice").await.unwrap();
        assert!(!data.path().join("users/alice").exists());
    }

    #[tokio::test]
    async fn escaping_paths_are_refused() {
        let data = tempfile::tempdir().unwrap();
        let storage = Storage::open(data.path()).unwrap();
        let alice = storage.user(1, "alice").await.unwrap();
        let _bob = storage.user(2, "bob").await.unwrap();
        std::fs::write(data.path().join("users/bob/files/secret.txt"), b"bob").unwrap();
        std::fs::write(data.path().join("outside.txt"), b"x").unwrap();

        let err = alice.files.open("../../bob/files/secret.txt").unwrap_err();
        assert!(is_escape(&err), "{err}");

        std::os::unix::fs::symlink(
            data.path().join("users/bob/files"),
            data.path().join("users/alice/files/link-abs"),
        )
        .unwrap();
        std::os::unix::fs::symlink(
            "../../bob/files",
            data.path().join("users/alice/files/link-rel"),
        )
        .unwrap();
        for p in ["link-abs/secret.txt", "link-rel/secret.txt"] {
            let err = alice.files.open(p).unwrap_err();
            assert!(is_escape(&err), "{p}: {err}");
        }

        // A symlink that stays inside is followed.
        std::fs::create_dir(data.path().join("users/alice/files/real")).unwrap();
        std::fs::write(data.path().join("users/alice/files/real/a.txt"), b"a").unwrap();
        std::os::unix::fs::symlink("real", data.path().join("users/alice/files/inside")).unwrap();
        assert!(alice.files.open("inside/a.txt").is_ok());

        let rejected = alice.map_io(err_for(&alice), &UserPath::parse("/x").unwrap());
        assert!(matches!(rejected, Error::PathRejected));
    }

    fn err_for(dirs: &UserDirs) -> io::Error {
        dirs.files.open("../x").unwrap_err()
    }
}

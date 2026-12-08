//! Storage usage accounting (research R12, FR-016).
//!
//! Each user has an in-memory counter covering `files/` and `trash/`. It is initialized by a
//! directory walk, adjusted by every write, delete and purge, and rescanned every 6 hours to
//! pick up changes made directly on disk. In-progress uploads hold reservations that count
//! toward the limit but are kept apart from the committed total, so a rescan never loses them.

use std::collections::HashMap;
use std::io;
use std::sync::{Arc, Mutex};

use cap_std::fs::Dir;

use crate::storage::dirs::{UserDirs, blocking};
use crate::{Error, Result};

#[derive(Clone, Copy, Debug, Default)]
struct Counter {
    /// Bytes in `files/` and `trash/`.
    committed: i64,
    /// Bytes reserved by writes that have not committed yet.
    inflight: u64,
}

#[derive(Default)]
pub struct Usage {
    counters: Mutex<HashMap<i64, Counter>>,
}

impl Usage {
    pub fn new() -> Self {
        Self::default()
    }

    fn with<R>(&self, user_id: i64, f: impl FnOnce(&mut Counter) -> R) -> R {
        let mut map = self.counters.lock().expect("usage lock poisoned");
        f(map.entry(user_id).or_default())
    }

    fn is_known(&self, user_id: i64) -> bool {
        self.counters
            .lock()
            .expect("usage lock poisoned")
            .contains_key(&user_id)
    }

    /// Committed bytes for a user (what `/me` reports as `used_bytes`). Scans the user's
    /// directories first if they were never counted.
    pub async fn used(&self, dirs: &Arc<UserDirs>) -> Result<u64> {
        self.ensure(dirs).await?;
        Ok(self.with(dirs.user_id, |c| u64::try_from(c.committed).unwrap_or(0)))
    }

    /// Counts a user's directories if no counter exists yet.
    pub async fn ensure(&self, dirs: &Arc<UserDirs>) -> Result<()> {
        if !self.is_known(dirs.user_id) {
            self.rescan(dirs).await?;
        }
        Ok(())
    }

    /// Recounts `files/` and `trash/` from disk.
    pub async fn rescan(&self, dirs: &Arc<UserDirs>) -> Result<u64> {
        let d = Arc::clone(dirs);
        let total = blocking(move || Ok(dir_size(&d.files)? + dir_size(&d.trash)?)).await?;
        self.with(dirs.user_id, |c| {
            c.committed = i64::try_from(total).unwrap_or(i64::MAX);
        });
        Ok(total)
    }

    /// Reserves `bytes` for a write, refusing if that would pass `limit`.
    pub fn reserve(&self, user_id: i64, limit: Option<u64>, bytes: u64) -> Result<()> {
        if bytes == 0 {
            return Ok(());
        }
        self.with(user_id, |c| {
            let used = u64::try_from(c.committed).unwrap_or(0);
            if let Some(limit) = limit
                && used.saturating_add(c.inflight).saturating_add(bytes) > limit
            {
                return Err(Error::QuotaExceeded {
                    used: human_bytes(used),
                    limit: human_bytes(limit),
                });
            }
            c.inflight += bytes;
            Ok(())
        })
    }

    /// Returns a reservation that was not used (the write failed or was abandoned).
    pub fn release(&self, user_id: i64, reserved: u64) {
        self.with(user_id, |c| {
            c.inflight = c.inflight.saturating_sub(reserved);
        });
    }

    /// Turns a reservation into committed usage: `delta` is the real change on disk.
    pub fn commit(&self, user_id: i64, reserved: u64, delta: i64) {
        self.with(user_id, |c| {
            c.inflight = c.inflight.saturating_sub(reserved);
            c.committed += delta;
        });
    }

    /// Changes committed usage directly (permanent deletes, purges).
    pub fn adjust(&self, user_id: i64, delta: i64) {
        self.with(user_id, |c| c.committed += delta);
    }

    /// Checks a limit without reserving, for early refusal before a body is read.
    pub fn check(&self, user_id: i64, limit: Option<u64>, bytes: u64) -> Result<()> {
        self.reserve(user_id, limit, bytes)?;
        self.release(user_id, bytes);
        Ok(())
    }

    pub fn forget(&self, user_id: i64) {
        self.counters
            .lock()
            .expect("usage lock poisoned")
            .remove(&user_id);
    }
}

/// Total size of the regular files under `dir`. Symlinks are not followed.
pub fn dir_size(dir: &Dir) -> io::Result<u64> {
    let mut total = 0u64;
    for entry in dir.entries()? {
        let entry = entry?;
        let ft = entry.file_type()?;
        if ft.is_dir() {
            match entry.open_dir() {
                Ok(sub) => total += dir_size(&sub)?,
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => return Err(e),
            }
        } else if ft.is_file() {
            match entry.metadata() {
                Ok(md) => total += md.len(),
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => return Err(e),
            }
        }
    }
    Ok(total)
}

/// Decimal units, as people read storage sizes: `9.8 GB`, `100 MB`, `512 B`.
#[allow(clippy::cast_precision_loss)]
pub fn human_bytes(n: u64) -> String {
    const UNITS: [&str; 6] = ["B", "KB", "MB", "GB", "TB", "PB"];
    if n < 1000 {
        return format!("{n} B");
    }
    let mut value = n as f64;
    let mut unit = 0;
    while value >= 1000.0 && unit < UNITS.len() - 1 {
        value /= 1000.0;
        unit += 1;
    }
    let text = if value < 10.0 {
        format!("{value:.1}")
    } else {
        format!("{value:.0}")
    };
    let text = text.strip_suffix(".0").unwrap_or(&text).to_string();
    format!("{text} {}", UNITS[unit])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::dirs::Storage;

    #[test]
    fn formats_sizes() {
        assert_eq!(human_bytes(0), "0 B");
        assert_eq!(human_bytes(999), "999 B");
        assert_eq!(human_bytes(1000), "1 KB");
        assert_eq!(human_bytes(9_800_000_000), "9.8 GB");
        assert_eq!(human_bytes(10_000_000_000), "10 GB");
        assert_eq!(human_bytes(100_000_000), "100 MB");
        assert_eq!(human_bytes(1_500_000), "1.5 MB");
    }

    #[test]
    fn reserve_release_commit() {
        let u = Usage::new();
        u.adjust(1, 90);
        assert!(u.reserve(1, Some(100), 10).is_ok());
        let err = u.reserve(1, Some(100), 1).unwrap_err();
        assert_eq!(err.to_string(), "storage limit reached: 90 B of 100 B used");
        u.release(1, 10);
        assert!(u.reserve(1, Some(100), 10).is_ok());
        u.commit(1, 10, 10);
        assert!(u.reserve(1, Some(100), 1).is_err());
        assert!(u.reserve(1, None, 1_000_000).is_ok(), "no limit");
        assert!(u.reserve(2, Some(5), 5).is_ok(), "users are independent");
        assert!(u.check(2, Some(5), 1).is_err());
        u.commit(2, 5, 0);
        assert!(u.check(2, Some(5), 5).is_ok());
    }

    #[tokio::test]
    async fn scans_files_and_trash_but_not_uploads() {
        let data = tempfile::tempdir().unwrap();
        let storage = Storage::open(data.path()).unwrap();
        let dirs = storage.user(1, "alice").await.unwrap();
        let base = data.path().join("users/alice");
        std::fs::create_dir_all(base.join("files/a/b")).unwrap();
        std::fs::write(base.join("files/one.bin"), vec![0u8; 100]).unwrap();
        std::fs::write(base.join("files/a/b/two.bin"), vec![0u8; 50]).unwrap();
        std::fs::create_dir_all(base.join("trash/x")).unwrap();
        std::fs::write(base.join("trash/x/old.bin"), vec![0u8; 7]).unwrap();
        std::fs::write(base.join("uploads/1.part"), vec![0u8; 1000]).unwrap();
        std::os::unix::fs::symlink("/etc", base.join("files/link")).unwrap();
        let usage = Usage::new();
        assert_eq!(usage.used(&dirs).await.unwrap(), 157);
        // Reservations survive a rescan.
        usage.reserve(1, Some(200), 40).unwrap();
        std::fs::write(base.join("files/three.bin"), vec![0u8; 3]).unwrap();
        assert_eq!(usage.rescan(&dirs).await.unwrap(), 160);
        assert!(usage.reserve(1, Some(200), 1).is_err());
    }
}

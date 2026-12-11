//! Startup checks about the process and its environment rather than domain logic
//! (specs/005-docker-deployment/research.md R6, R7):
//!
//! - [`DataDirLock`]: the data directory must be writable and used by one `serve` at a time.
//! - [`volume_warning`]: in a container, warn when the data directory is not a mounted volume.

use std::fs::{File, OpenOptions, TryLockError};
use std::io;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::Path;

use crate::state::StartupError;

/// The lock file inside the data directory (data-model.md "Data directory").
pub const LOCK_FILE: &str = "rustycloud.lock";

/// An exclusive lock on `<data_dir>/rustycloud.lock`, held for as long as this value lives.
/// The kernel releases it when the process exits for any reason, so it never goes stale.
pub struct DataDirLock {
    _file: File,
}

impl DataDirLock {
    /// Opens (creating, mode `0600`) the lock file and takes the lock without waiting.
    ///
    /// Opening for writing doubles as the writability check: a directory the process cannot
    /// write fails here, before the database is touched. The file is never deleted; a leftover
    /// unlocked file is harmless and reused.
    pub fn acquire(data_dir: &Path) -> Result<Self, StartupError> {
        let path = || data_dir.display().to_string();
        let file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .open(data_dir.join(LOCK_FILE))
            .map_err(|source| StartupError::DataDirNotWritable {
                path: path(),
                ids: process_ids(),
                source,
            })?;
        match file.try_lock() {
            Ok(()) => Ok(Self { _file: file }),
            Err(TryLockError::WouldBlock) => Err(StartupError::DataDirInUse { path: path() }),
            Err(TryLockError::Error(e)) => Err(StartupError::Io(io::Error::new(
                e.kind(),
                format!("cannot lock {}: {e}", data_dir.join(LOCK_FILE).display()),
            ))),
        }
    }
}

/// The user and group IDs this process runs as, read as the owner of `/proc/self` (Linux).
/// No `unsafe` libc call is needed this way.
pub fn process_ids() -> Option<(u32, u32)> {
    std::fs::metadata("/proc/self")
        .ok()
        .map(|m| (m.uid(), m.gid()))
}

/// Whether this process runs in a container: Docker creates `/.dockerenv`, Podman
/// `/run/.containerenv`. `root` is `/` outside of tests.
pub fn in_container(root: &Path) -> bool {
    root.join(".dockerenv").exists() || root.join("run/.containerenv").exists()
}

/// Whether `data_dir` is a mounted volume, i.e. on another device than `root`. When either
/// cannot be inspected, it is assumed to be one, so that no false warning is logged.
pub fn is_mounted_volume(data_dir: &Path, root: &Path) -> bool {
    match (std::fs::metadata(data_dir), std::fs::metadata(root)) {
        (Ok(data), Ok(root)) => data.dev() != root.dev(),
        _ => true,
    }
}

/// The startup warning for a container whose data directory is not a mounted volume, if due.
pub fn volume_warning(data_dir: &Path, root: &Path) -> Option<String> {
    (in_container(root) && !is_mounted_volume(data_dir, root)).then(|| {
        let dir = data_dir.display();
        format!(
            "data directory {dir} is not a mounted volume: everything stored is lost when the \
             container is removed. Mount a volume or host folder at {dir} (see docs/docker.md)"
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn outside_a_container_there_is_no_warning() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        std::fs::create_dir(&data).unwrap();
        assert!(!in_container(root.path()));
        assert_eq!(volume_warning(&data, root.path()), None);
    }

    #[test]
    fn docker_without_a_mounted_volume_warns() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join(".dockerenv"), "").unwrap();
        let data = root.path().join("data");
        std::fs::create_dir(&data).unwrap();
        assert!(in_container(root.path()));
        // A directory inside the root is on the same device: not a mounted volume.
        assert!(!is_mounted_volume(&data, root.path()));
        assert_eq!(
            volume_warning(&data, root.path()).as_deref(),
            Some(
                format!(
                    "data directory {} is not a mounted volume: everything stored is lost when \
                     the container is removed. Mount a volume or host folder at {} (see \
                     docs/docker.md)",
                    data.display(),
                    data.display()
                )
                .as_str()
            )
        );
    }

    #[test]
    fn podman_counts_as_a_container() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("run")).unwrap();
        std::fs::write(root.path().join("run/.containerenv"), "").unwrap();
        assert!(in_container(root.path()));
    }

    #[test]
    fn a_directory_on_another_device_is_a_mounted_volume() {
        // /proc is its own file system on every Linux system.
        assert!(is_mounted_volume(Path::new("/proc"), Path::new("/")));
    }

    #[test]
    fn process_ids_are_known_on_linux() {
        assert!(process_ids().is_some());
    }
}

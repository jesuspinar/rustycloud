//! Startup checks on the data directory (specs/005-docker-deployment, FR-010, research R6):
//! one `serve` per data directory, and a clear error when the directory is not writable.

use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::Path;

use rustycloud::AppState;
use rustycloud::state::StartupError;
use rustycloud_core::config::Config;

fn config(data_dir: &Path) -> Config {
    Config {
        data_dir: data_dir.to_path_buf(),
        ..Config::default()
    }
}

#[tokio::test]
async fn a_second_server_on_the_same_data_directory_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let first = AppState::prepare(config(dir.path())).await.unwrap();

    let second = AppState::prepare(config(dir.path())).await;
    let Err(err) = second else {
        panic!("a second server started on a data directory that is in use");
    };
    assert!(
        matches!(err, StartupError::DataDirInUse { .. }),
        "unexpected error: {err}"
    );
    let msg = err.to_string();
    assert!(msg.contains(&dir.path().display().to_string()), "{msg}");
    assert!(msg.contains("rustycloud.lock"), "{msg}");
    assert!(msg.contains("already in use"), "{msg}");

    // Once the first server is gone, the directory is free again. Its background usage scan
    // holds a clone of the state for a moment after startup, so allow it to finish.
    drop(first);
    let mut again = AppState::prepare(config(dir.path())).await;
    for _ in 0..20 {
        if !matches!(again, Err(StartupError::DataDirInUse { .. })) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        again = AppState::prepare(config(dir.path())).await;
    }
    assert!(again.is_ok(), "{:?}", again.err().map(|e| e.to_string()));
}

#[tokio::test]
async fn the_lock_file_is_private() {
    let dir = tempfile::tempdir().unwrap();
    let _state = AppState::prepare(config(dir.path())).await.unwrap();
    let lock = dir.path().join("rustycloud.lock");
    let meta = std::fs::metadata(&lock).expect("lock file exists while serving");
    assert!(meta.is_file());
    assert_eq!(meta.permissions().mode() & 0o777, 0o600);
}

#[tokio::test]
async fn a_data_directory_that_is_not_writable_is_reported_clearly() {
    // Root ignores file permissions, so the directory would still be writable.
    if std::fs::metadata("/proc/self").is_ok_and(|m| m.uid() == 0) {
        eprintln!("skipped: running as root, permissions are not enforced");
        return;
    }
    let parent = tempfile::tempdir().unwrap();
    let dir = parent.path().join("data");
    std::fs::create_dir(&dir).unwrap();
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o500)).unwrap();

    let result = AppState::prepare(config(&dir)).await;
    // Restore permissions so the temporary directory can be removed.
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();

    let Err(err) = result else {
        panic!("started on a read-only data directory");
    };
    assert!(
        matches!(err, StartupError::DataDirNotWritable { .. }),
        "unexpected error: {err}"
    );
    let msg = err.to_string();
    assert!(msg.contains(&dir.display().to_string()), "{msg}");
    assert!(msg.contains("is not writable by uid "), "{msg}");
    assert!(msg.contains("chown -R "), "{msg}");
    // Nothing was created in it.
    assert!(!dir.join("rustycloud.db").exists());
}

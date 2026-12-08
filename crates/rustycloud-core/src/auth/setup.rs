//! The first-run setup token (research R8, FR-014).
//!
//! While no user exists, a one-time 256-bit token is written to `<data_dir>/setup-token` with
//! mode `0600`. The server compares against its in-memory copy, and deletes the file once the
//! first administrator exists. The token value is never logged.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use tokio::sync::{Mutex, MutexGuard};

use crate::auth::tokens::{ct_eq, hash_token, random_token};

pub const SETUP_TOKEN_FILE: &str = "setup-token";

pub struct SetupToken {
    file: PathBuf,
    /// `None` once setup is done (or was never needed).
    token: Mutex<Option<String>>,
}

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum SetupError {
    #[error("setup has already been completed")]
    Done,
    #[error("the setup token is not valid")]
    InvalidToken,
}

impl SetupToken {
    /// Generates a token and writes it to `<data_dir>/setup-token`, replacing any earlier file.
    pub fn generate(data_dir: &Path) -> io::Result<Self> {
        let file = data_dir.join(SETUP_TOKEN_FILE);
        let token = random_token();
        // Remove first so the new file is always created with mode 0600, even if an operator
        // changed the old file's permissions.
        match fs::remove_file(&file) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&file)?;
        f.write_all(token.as_bytes())?;
        f.write_all(b"\n")?;
        f.sync_all()?;
        Ok(Self {
            file,
            token: Mutex::new(Some(token)),
        })
    }

    /// Setup is not needed (users exist). Removes a leftover token file, if any.
    pub fn completed(data_dir: &Path) -> io::Result<Self> {
        let file = data_dir.join(SETUP_TOKEN_FILE);
        match fs::remove_file(&file) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
        Ok(Self {
            file,
            token: Mutex::new(None),
        })
    }

    /// Path of the token file, for the startup log line.
    pub fn file(&self) -> &Path {
        &self.file
    }

    pub async fn is_pending(&self) -> bool {
        self.token.lock().await.is_some()
    }

    /// Checks `candidate` and, if it matches, holds the token until the guard is finished or
    /// dropped. Concurrent setup attempts wait, then see `Done`.
    pub async fn begin(&self, candidate: &str) -> Result<SetupGuard<'_>, SetupError> {
        let guard = self.token.lock().await;
        let Some(expected) = guard.as_deref() else {
            return Err(SetupError::Done);
        };
        if !ct_eq(&hash_token(candidate.trim()), &hash_token(expected)) {
            return Err(SetupError::InvalidToken);
        }
        Ok(SetupGuard {
            guard,
            file: &self.file,
        })
    }
}

/// Proof that the setup token was presented. `finish` uses it up.
pub struct SetupGuard<'a> {
    guard: MutexGuard<'a, Option<String>>,
    file: &'a Path,
}

impl SetupGuard<'_> {
    /// Single use: forgets the token and deletes the file.
    pub fn finish(mut self) -> io::Result<()> {
        *self.guard = None;
        match fs::remove_file(self.file) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    fn file_token(dir: &Path) -> String {
        fs::read_to_string(dir.join(SETUP_TOKEN_FILE))
            .unwrap()
            .trim()
            .to_string()
    }

    #[tokio::test]
    async fn file_has_mode_0600_and_is_replaced_on_restart() {
        let dir = tempfile::tempdir().unwrap();
        let first = SetupToken::generate(dir.path()).unwrap();
        let path = dir.path().join(SETUP_TOKEN_FILE);
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let t1 = file_token(dir.path());
        assert_eq!(t1.len(), 43);
        drop(first);
        // A loosened file is replaced by a fresh 0600 one with a new token.
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        let second = SetupToken::generate(dir.path()).unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let t2 = file_token(dir.path());
        assert_ne!(t1, t2);
        assert_eq!(
            second.begin(&t1).await.err(),
            Some(SetupError::InvalidToken)
        );
        assert!(second.begin(&t2).await.is_ok());
    }

    #[tokio::test]
    async fn single_use_and_file_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let setup = SetupToken::generate(dir.path()).unwrap();
        let token = file_token(dir.path());
        assert!(setup.is_pending().await);
        assert_eq!(
            setup.begin("wrong").await.err(),
            Some(SetupError::InvalidToken)
        );
        // Dropping the guard without finishing keeps the token usable.
        drop(setup.begin(&token).await.unwrap());
        setup.begin(&token).await.unwrap().finish().unwrap();
        assert!(!dir.path().join(SETUP_TOKEN_FILE).exists());
        assert!(!setup.is_pending().await);
        assert_eq!(setup.begin(&token).await.err(), Some(SetupError::Done));
    }

    #[tokio::test]
    async fn completed_removes_leftover_file() {
        let dir = tempfile::tempdir().unwrap();
        SetupToken::generate(dir.path()).unwrap();
        let setup = SetupToken::completed(dir.path()).unwrap();
        assert!(!dir.path().join(SETUP_TOKEN_FILE).exists());
        assert_eq!(setup.begin("x").await.err(), Some(SetupError::Done));
    }
}

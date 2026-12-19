//! Shared application state and the startup steps both `serve` and the tests run.

use std::collections::HashMap;
use std::ops::Deref;
use std::path::Path;
use std::sync::{Arc, Mutex};

use dav_server::memls::MemLs;
use rustycloud_core::auth::password::PasswordHasher;
use rustycloud_core::auth::setup::SetupToken;
use rustycloud_core::auth::throttle::Throttles;
use rustycloud_core::clock::Clock;
use rustycloud_core::config::Config;
use rustycloud_core::quota::Usage;
use rustycloud_core::storage::UserStore;
use rustycloud_core::storage::dirs::{Storage, UserDirs};
use rustycloud_core::users::User;
use rustycloud_core::{db, users};

use crate::startup::{self, DataDirLock};
use sqlx::SqlitePool;

#[derive(Clone)]
pub struct AppState(Arc<AppInner>);

pub struct AppInner {
    pub config: Config,
    pub pool: SqlitePool,
    pub storage: Storage,
    pub usage: Arc<Usage>,
    pub throttles: Throttles,
    pub setup: SetupToken,
    pub hasher: PasswordHasher,
    pub clock: Clock,
    /// Exclusive lock on the data directory, held while this state lives (research R6).
    _data_dir_lock: DataDirLock,
    /// WebDAV locks, one in-memory lock manager per user so that equal paths of different users
    /// never share a lock. dav-server and our DELETE handler use the same instance.
    dav_locks: Mutex<HashMap<i64, Box<MemLs>>>,
}

impl Deref for AppState {
    type Target = AppInner;

    fn deref(&self) -> &AppInner {
        &self.0
    }
}

#[derive(Debug, thiserror::Error)]
pub enum StartupError {
    #[error("cannot create data directory {path}: {source}")]
    DataDir {
        path: String,
        source: std::io::Error,
    },
    #[error(
        "data directory {path} is not writable{by}: {source}. Make it writable for that user, \
         e.g. chown -R {fix} <host folder>, or run the container with --user matching the \
         folder's owner",
        by = .ids.map(|(u, g)| format!(" by uid {u}, gid {g}")).unwrap_or_default(),
        fix = .ids.map_or_else(|| "<uid>:<gid>".into(), |(u, g)| format!("{u}:{g}")),
    )]
    DataDirNotWritable {
        path: String,
        ids: Option<(u32, u32)>,
        source: std::io::Error,
    },
    #[error(
        "data directory {path} is already in use by another running rustycloud (lock: {path}/{lock})",
        lock = crate::startup::LOCK_FILE
    )]
    DataDirInUse { path: String },
    #[error("cannot open the database: {0}")]
    Database(#[from] sqlx::Error),
    #[error("{0}")]
    Core(#[from] rustycloud_core::Error),
    #[error("cannot prepare storage: {0}")]
    Io(#[from] std::io::Error),
}

impl AppState {
    /// Startup steps 2–5 of contracts/cli-and-config.md: data directory, database and
    /// migrations, background bookkeeping, the first-run setup token and its log line, and the
    /// HTTPS warning.
    pub async fn prepare(config: Config) -> Result<Self, StartupError> {
        Self::prepare_with_clock(config, Clock::system()).await
    }

    pub async fn prepare_with_clock(config: Config, clock: Clock) -> Result<Self, StartupError> {
        // Step 2: data directory and database (migrations are applied automatically).
        let data_dir = config.data_dir.clone();
        std::fs::create_dir_all(&data_dir).map_err(|source| StartupError::DataDir {
            path: data_dir.display().to_string(),
            source,
        })?;
        // One server per data directory; also the check that it is writable (research R6).
        let data_dir_lock = DataDirLock::acquire(&data_dir)?;
        if let Some(warning) = startup::volume_warning(&data_dir, Path::new("/")) {
            tracing::warn!("{warning}");
        }
        let pool = db::open(&data_dir).await?;
        let storage = Storage::open(&data_dir)?;

        // Step 4: first-run setup token. The token itself is never logged.
        let setup = if users::count(&pool).await? == 0 {
            let setup = SetupToken::generate(&data_dir)?;
            tracing::warn!(
                "First-run setup: open {}/setup and enter the token from {} \
                 (or print it with: rustycloud setup-token)",
                config.display_url(),
                setup.file().display()
            );
            setup
        } else {
            SetupToken::completed(&data_dir)?
        };

        // Step 5: HTTPS recommendation.
        if !config.public_url_is_https() {
            tracing::warn!(
                "public_url is not an https:// URL. Serve rustycloud through an HTTPS reverse \
                 proxy before exposing it beyond your local network (see docs/install.md)"
            );
        }

        let state = Self(Arc::new(AppInner {
            config,
            pool,
            storage,
            usage: Arc::new(Usage::new()),
            throttles: Throttles::default(),
            setup,
            hasher: PasswordHasher::new(),
            clock,
            _data_dir_lock: data_dir_lock,
            dav_locks: Mutex::default(),
        }));

        // Step 3: startup bookkeeping (trash reconcile, stale uploads, usage scan).
        crate::tasks::startup(&state).await;
        Ok(state)
    }

    pub fn data_dir(&self) -> &Path {
        &self.config.data_dir
    }

    /// The storage handles of a user.
    pub async fn dirs(&self, user: &User) -> rustycloud_core::Result<Arc<UserDirs>> {
        self.storage.user(user.id, &user.username).await
    }

    /// Everything a storage operation for this user needs (storage core `UserStore`).
    pub async fn store(&self, user: &User) -> rustycloud_core::Result<UserStore> {
        Ok(UserStore {
            dirs: self.dirs(user).await?,
            usage: Arc::clone(&self.usage),
            pool: self.pool.clone(),
            quota: user.quota(),
            clock: self.clock.clone(),
        })
    }

    /// The store a visitor of `share` browses (spec 008 research R2): for a folder link, the
    /// owner's store with its `files` handle opened on the shared folder, so the kernel confines
    /// every path to it; for a file link, the owner's full store. `full` is the owner's store.
    pub async fn share_store(
        &self,
        full: &UserStore,
        share: &rustycloud_core::shares::Share,
    ) -> rustycloud_core::Result<UserStore> {
        if share.kind != rustycloud_core::storage::entry::Kind::Folder {
            return Ok(full.clone());
        }
        // Count usage on the full handles first, so nothing ever rescans a scoped view.
        full.usage.ensure(&full.dirs).await?;
        let (d, p) = (Arc::clone(&full.dirs), share.path.clone());
        let scoped = rustycloud_core::storage::dirs::blocking(move || d.scoped(&p)).await?;
        Ok(UserStore {
            dirs: Arc::new(scoped),
            ..full.clone()
        })
    }

    /// The WebDAV lock manager of a user.
    pub fn dav_locks(&self, user_id: i64) -> Box<MemLs> {
        self.dav_locks
            .lock()
            .expect("dav lock map poisoned")
            .entry(user_id)
            .or_insert_with(MemLs::new)
            .clone()
    }

    /// Forgets everything cached for a deleted user.
    pub fn forget_user(&self, user_id: i64) {
        self.dav_locks
            .lock()
            .expect("dav lock map poisoned")
            .remove(&user_id);
        self.usage.forget(user_id);
    }
}

#[cfg(test)]
mod tests {
    use super::StartupError;

    fn denied() -> std::io::Error {
        std::io::Error::from(std::io::ErrorKind::PermissionDenied)
    }

    #[test]
    fn data_dir_messages_match_the_contract() {
        let with_ids = StartupError::DataDirNotWritable {
            path: "/data".into(),
            ids: Some((10001, 10001)),
            source: denied(),
        }
        .to_string();
        assert!(
            with_ids.starts_with("data directory /data is not writable by uid 10001, gid 10001: "),
            "{with_ids}"
        );
        assert!(
            with_ids.ends_with(
                ". Make it writable for that user, e.g. chown -R 10001:10001 <host folder>, or \
                 run the container with --user matching the folder's owner"
            ),
            "{with_ids}"
        );

        let without_ids = StartupError::DataDirNotWritable {
            path: "/data".into(),
            ids: None,
            source: denied(),
        }
        .to_string();
        assert!(
            without_ids.starts_with("data directory /data is not writable: "),
            "{without_ids}"
        );
        assert!(
            without_ids.contains("chown -R <uid>:<gid>"),
            "{without_ids}"
        );

        let in_use = StartupError::DataDirInUse {
            path: "/data".into(),
        }
        .to_string();
        assert_eq!(
            in_use,
            "data directory /data is already in use by another running rustycloud \
             (lock: /data/rustycloud.lock)"
        );
    }
}

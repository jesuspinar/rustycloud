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
        let pool = db::open(&data_dir).await?;
        let storage = Storage::open(&data_dir)?;

        // Step 4: first-run setup token. The token itself is never logged.
        let setup = if users::count(&pool).await? == 0 {
            let setup = SetupToken::generate(&data_dir)?;
            tracing::warn!(
                "First-run setup: open {}/setup and enter the token from {}",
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

//! Per-user file storage confined with cap-std (research R3).

pub mod archive;
pub mod dirs;
pub mod entry;
pub mod ops;
pub mod path;
pub mod upload;

use std::sync::Arc;

use sqlx::SqlitePool;

use crate::clock::Clock;
use crate::quota::Usage;
use dirs::UserDirs;

/// Everything a storage operation for one user needs: their directory handles (and commit
/// lock), the usage counters, their storage limit, the database (trash rows) and the clock.
#[derive(Clone)]
pub struct UserStore {
    pub dirs: Arc<UserDirs>,
    pub usage: Arc<Usage>,
    pub pool: SqlitePool,
    /// The storage limit in bytes (`None` = unlimited).
    pub quota: Option<u64>,
    pub clock: Clock,
}

impl UserStore {
    pub fn user_id(&self) -> i64 {
        self.dirs.user_id
    }
}

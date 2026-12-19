//! Startup bookkeeping and periodic background jobs.

use std::time::Duration;

use rustycloud_core::storage::upload;
use rustycloud_core::{shares, trash, users};
use tracing::Instrument as _;

use crate::AppState;

/// `.part` files and staged copies older than this are leftovers of a crash or a lost
/// connection (data-model.md On-disk layout).
pub const STALE_UPLOAD_AGE: Duration = Duration::from_hours(24);

/// Startup step 3: runs before the server accepts requests. Trash reconcile and stale upload
/// cleanup finish first; the usage scan continues in the background.
pub async fn startup(state: &AppState) {
    reconcile_trash(state).await;
    check_share_links(state).await;
    cleanup_stale_uploads(state).await;
    remove_deleted_accounts(state).await;
    let s = state.clone();
    tokio::spawn(
        async move {
            if let Err(e) = rescan_usage(&s).await {
                tracing::warn!(error = %e, "initial usage scan failed");
            }
        }
        .in_current_span(),
    );
}

/// Removes the files of deleted accounts whose removal did not finish (`users::delete`).
pub async fn remove_deleted_accounts(state: &AppState) {
    match state.storage.remove_all_retired().await {
        Ok(0) => {}
        Ok(n) => tracing::info!(count = n, "removed leftover files of deleted accounts"),
        Err(e) => tracing::warn!(error = %e, "could not remove leftover files of deleted accounts"),
    }
}

/// Recounts every user's storage usage (research R12).
pub async fn rescan_usage(state: &AppState) -> rustycloud_core::Result<()> {
    for user in users::list(&state.pool).await? {
        let dirs = state.dirs(&user).await?;
        state.usage.rescan(&dirs).await?;
    }
    Ok(())
}

/// Drops trash entries whose item is gone from disk (research R5).
pub async fn reconcile_trash(state: &AppState) {
    let result: rustycloud_core::Result<usize> = async {
        let mut dropped = 0;
        for user in users::list(&state.pool).await? {
            let dirs = state.dirs(&user).await?;
            dropped += trash::reconcile(&state.pool, &dirs).await?;
        }
        Ok(dropped)
    }
    .await;
    match result {
        Ok(0) => {}
        Ok(n) => tracing::info!(count = n, "trash reconcile dropped entries"),
        Err(e) => tracing::warn!(error = %e, "trash reconcile failed"),
    }
}

/// Marks share links whose item is gone, or of the other kind, unavailable: changes made on
/// disk while the server was stopped, or a crash between a rename and its commit (spec 008
/// research R9).
pub async fn check_share_links(state: &AppState) {
    let result: rustycloud_core::Result<usize> = async {
        let now = state.clock.now();
        let mut lost = 0;
        for share in shares::all(&state.pool).await? {
            let Some(owner) = users::get(&state.pool, share.user_id).await? else {
                continue;
            };
            let store = state.store(&owner).await?;
            if !shares::check_item(&store, &share, now).await? {
                lost += 1;
            }
        }
        Ok(lost)
    }
    .await;
    match result {
        Ok(0) => {}
        Ok(n) => tracing::info!(count = n, "share links whose item is gone"),
        Err(e) => tracing::warn!(error = %e, "share link check failed"),
    }
}

/// Removes stale `.part` files from every user's `uploads/`.
pub async fn cleanup_stale_uploads(state: &AppState) {
    let result: rustycloud_core::Result<usize> = async {
        let mut removed = 0;
        for user in users::list(&state.pool).await? {
            let dirs = state.dirs(&user).await?;
            removed += upload::cleanup_stale_uploads(&dirs, STALE_UPLOAD_AGE).await?;
        }
        Ok(removed)
    }
    .await;
    match result {
        Ok(0) => {}
        Ok(n) => tracing::info!(count = n, "removed stale uploads"),
        Err(e) => tracing::warn!(error = %e, "stale upload cleanup failed"),
    }
}

/// Permanently deletes trash entries past the 30-day retention (FR-007).
pub async fn purge_trash(state: &AppState) {
    let now = state.clock.now();
    match trash::purge(&state.pool, &state.storage, &state.usage, now).await {
        Ok(0) => {}
        Ok(n) => tracing::info!(count = n, "purged expired trash entries"),
        Err(e) => tracing::warn!(error = %e, "trash purge failed"),
    }
}

/// Starts the periodic jobs: hourly trash and session purge and throttle pruning, 6-hourly
/// usage rescan.
pub fn spawn_periodic(state: AppState) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut hourly = tokio::time::interval(Duration::from_hours(1));
        hourly.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut ticks: u64 = 0;
        loop {
            hourly.tick().await;
            ticks += 1;
            hourly_jobs(&state).await;
            if ticks.is_multiple_of(6)
                && let Err(e) = rescan_usage(&state).await
            {
                tracing::warn!(error = %e, "usage rescan failed");
            }
        }
    })
}

/// The jobs that run every hour.
pub async fn hourly_jobs(state: &AppState) {
    purge_trash(state).await;
    let now = state.clock.now();
    match rustycloud_core::auth::sessions::purge_expired(&state.pool, now).await {
        Ok(0) => {}
        Ok(n) => tracing::info!(count = n, "purged expired sessions"),
        Err(e) => tracing::warn!(error = %e, "session purge failed"),
    }
    match shares::purge_expired_unlocks(&state.pool, now).await {
        Ok(0) => {}
        Ok(n) => tracing::info!(count = n, "purged expired share unlocks"),
        Err(e) => tracing::warn!(error = %e, "share unlock purge failed"),
    }
    state.throttles.prune();
}

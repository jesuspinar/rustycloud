//! Startup bookkeeping and periodic background jobs.

use std::time::Duration;

use tracing::Instrument as _;

use crate::AppState;

/// Startup step 3: runs before the server accepts requests. The usage scan continues in the
/// background.
pub async fn startup(state: &AppState) {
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

/// Recounts every user's storage usage (research R12).
pub async fn rescan_usage(state: &AppState) -> rustycloud_core::Result<()> {
    for user in rustycloud_core::users::list(&state.pool).await? {
        let dirs = state.dirs(&user).await?;
        state.usage.rescan(&dirs).await?;
    }
    Ok(())
}

/// Starts the periodic jobs: hourly session purge and throttle pruning, 6-hourly usage rescan.
pub fn spawn_periodic(state: AppState) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut hourly = tokio::time::interval(Duration::from_secs(3600));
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
    let now = state.clock.now();
    match rustycloud_core::auth::sessions::purge_expired(&state.pool, now).await {
        Ok(0) => {}
        Ok(n) => tracing::info!(count = n, "purged expired sessions"),
        Err(e) => tracing::warn!(error = %e, "session purge failed"),
    }
    state.throttles.prune();
}

//! WebDAV at `/dav/` (contracts/webdav.md). Mounted in a later task.

use axum::Router;

use crate::AppState;

pub fn router(_state: &AppState) -> Router<AppState> {
    Router::new()
}

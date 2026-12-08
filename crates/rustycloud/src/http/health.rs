//! `GET /healthz`: public, `200 ok` while the database answers, otherwise `503`.

use axum::extract::State;
use axum::http::StatusCode;

use crate::AppState;

pub async fn healthz(State(state): State<AppState>) -> (StatusCode, &'static str) {
    if rustycloud_core::db::ping(&state.pool).await {
        (StatusCode::OK, "ok")
    } else {
        (StatusCode::SERVICE_UNAVAILABLE, "unavailable")
    }
}

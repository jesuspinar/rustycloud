//! Sign-in and sign-out (research R6, R7, FR-019).

use axum::Json;
use axum::extract::State;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use rustycloud_core::auth::sessions;
use rustycloud_core::auth::throttle::retry_after_secs;
use rustycloud_core::users;
use serde::Deserialize;

use crate::AppState;
use crate::http::api::Me;
use crate::http::api::setup::Https;
use crate::http::error::{ApiError, ApiResult};
use crate::http::middleware::{AuthUser, ClientIp, clear_session_cookie, session_cookie};

#[derive(Deserialize)]
pub struct LoginRequest {
    username: String,
    password: String,
}

pub async fn login(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Https(https): Https,
    Json(req): Json<LoginRequest>,
) -> ApiResult<Response> {
    // Over the limit: refuse before checking the password.
    if let Err(wait) = state.throttles.web.check(ip) {
        return Err(ApiError::rate_limited(retry_after_secs(wait)));
    }
    let user = users::get_by_username(&state.pool, &req.username).await?;
    let ok = match &user {
        Some(u) => state.hasher.verify(&req.password, &u.password_hash).await? && u.enabled,
        None => state.hasher.verify_dummy(&req.password).await?,
    };
    let Some(user) = user.filter(|_| ok) else {
        // Never the password (FR-020).
        tracing::warn!(
            event = "auth.failed",
            username = %req.username,
            ip = %ip,
            interface = "web",
            "auth.failed: sign-in refused"
        );
        if let Some(wait) = state.throttles.web.record_failure(ip) {
            tracing::warn!(ip = %ip, interface = "web", retry_after = wait.as_secs(), "too many failed sign-ins; throttling");
        }
        // Wrong password and disabled account are deliberately indistinguishable.
        return Err(ApiError::invalid_credentials(StatusCode::UNAUTHORIZED));
    };
    let token = sessions::create(&state.pool, user.id, state.clock.now()).await?;
    let me = Me::of(&state, &user).await?;
    Ok((
        [(header::SET_COOKIE, session_cookie(&token, https))],
        Json(me),
    )
        .into_response())
}

pub async fn logout(State(state): State<AppState>, auth: AuthUser) -> ApiResult<Response> {
    sessions::delete(&state.pool, &auth.token).await?;
    Ok((
        StatusCode::NO_CONTENT,
        [(header::SET_COOKIE, clear_session_cookie())],
    )
        .into_response())
}

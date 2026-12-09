//! The signed-in user's account.

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use rustycloud_core::auth::password::validate_password;
use rustycloud_core::auth::throttle::retry_after_secs;
use rustycloud_core::users;
use serde::Deserialize;

use crate::AppState;
use crate::http::api::{ApiJson, Me};
use crate::http::error::{ApiError, ApiResult};
use crate::http::middleware::{AuthUser, ClientIp};

pub async fn get_me(State(state): State<AppState>, auth: AuthUser) -> ApiResult<Json<Me>> {
    Ok(Json(Me::of(&state, &auth.user).await?))
}

#[derive(Deserialize)]
pub struct PasswordChange {
    current_password: String,
    new_password: String,
}

/// `PUT /me/password`: needs the current password, and ends every other session (FR-015).
/// Wrong current passwords count toward the sign-in limiter, so a stolen session cannot be used
/// to guess the password.
pub async fn change_password(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    auth: AuthUser,
    ApiJson(req): ApiJson<PasswordChange>,
) -> ApiResult<StatusCode> {
    if let Err(wait) = state.throttles.web.check(ip) {
        return Err(ApiError::rate_limited(retry_after_secs(wait)));
    }
    if !state
        .hasher
        .verify(&req.current_password, &auth.user.password_hash)
        .await?
    {
        tracing::warn!(
            event = "auth.failed",
            username = %auth.user.username,
            ip = %ip,
            interface = "password-change",
            "auth.failed: wrong current password"
        );
        state.throttles.web.record_failure(ip);
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "invalid_credentials",
            "Your current password is not correct.",
        ));
    }
    validate_password(&req.new_password)?;
    let hash = state.hasher.hash(&req.new_password).await?;
    users::set_password(
        &state.pool,
        auth.user.id,
        &hash,
        Some(&auth.token),
        state.clock.now(),
    )
    .await?;
    tracing::info!(user = %auth.user.username, "password changed; other sessions ended");
    Ok(StatusCode::NO_CONTENT)
}

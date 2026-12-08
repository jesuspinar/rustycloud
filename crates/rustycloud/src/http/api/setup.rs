//! First-run setup (FR-014, research R8).

use axum::Json;
use axum::extract::{FromRequestParts, State};
use axum::http::request::Parts;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use rustycloud_core::auth::password::validate_password;
use rustycloud_core::auth::sessions;
use rustycloud_core::auth::setup::SetupError;
use rustycloud_core::auth::throttle::retry_after_secs;
use rustycloud_core::users::{self, Role, validate_username};
use serde::Deserialize;
use serde_json::json;

use crate::AppState;
use crate::http::api::Me;
use crate::http::error::{ApiError, ApiResult};
use crate::http::middleware::{ClientIp, is_https, session_cookie};

pub async fn status(State(state): State<AppState>) -> Json<serde_json::Value> {
    Json(json!({ "required": state.setup.is_pending().await }))
}

#[derive(Deserialize)]
pub struct SetupRequest {
    token: String,
    username: String,
    password: String,
}

/// Whether the request came over HTTPS, for the cookie's `Secure` flag.
pub struct Https(pub bool);

impl FromRequestParts<AppState> for Https {
    type Rejection = std::convert::Infallible;

    fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> impl Future<Output = Result<Self, Self::Rejection>> + Send {
        std::future::ready(Ok(Https(is_https(parts, state))))
    }
}

pub async fn create_admin(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Https(https): Https,
    Json(req): Json<SetupRequest>,
) -> ApiResult<Response> {
    if let Err(wait) = state.throttles.web.check(ip) {
        return Err(ApiError::rate_limited(retry_after_secs(wait)));
    }
    let guard = match state.setup.begin(&req.token).await {
        Ok(guard) => guard,
        Err(SetupError::Done) => {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "setup_done",
                "Setup has already been completed.",
            ));
        }
        Err(SetupError::InvalidToken) => {
            tracing::warn!(event = "auth.failed", ip = %ip, interface = "setup", "auth.failed: wrong setup token");
            state.throttles.web.record_failure(ip);
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "setup_token_invalid",
                "The setup token is not valid. Copy it from the setup-token file in the data directory.",
            ));
        }
    };
    validate_username(&req.username)?;
    validate_password(&req.password)?;
    let hash = state.hasher.hash(&req.password).await?;
    let now = state.clock.now();
    let user = users::create(
        &state.pool,
        &state.storage,
        &req.username,
        &hash,
        Role::Admin,
        None,
        now,
    )
    .await?;
    if let Err(e) = guard.finish() {
        tracing::warn!(error = %e, "could not delete the setup-token file");
    }
    tracing::info!(username = %user.username, "first-run setup completed");
    let token = sessions::create(&state.pool, user.id, now).await?;
    let me = Me::of(&state, &user).await?;
    Ok((
        StatusCode::CREATED,
        [(header::SET_COOKIE, session_cookie(&token, https))],
        Json(me),
    )
        .into_response())
}

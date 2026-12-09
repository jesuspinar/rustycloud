//! App-password endpoints (contracts/openapi.yaml `/me/app-passwords`, FR-011).

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rustycloud_core::auth::app_passwords::{self, AppPassword};
use serde::{Deserialize, Serialize};

use crate::AppState;
use crate::http::error::ApiResult;
use crate::http::middleware::AuthUser;

#[derive(Deserialize)]
pub struct CreateRequest {
    #[serde(default)]
    name: String,
}

/// The creation response: the only time the secret is shown.
#[derive(Serialize)]
pub struct Created {
    #[serde(flatten)]
    app_password: AppPassword,
    secret: String,
}

/// `GET /me/app-passwords`.
pub async fn list(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Vec<AppPassword>>> {
    Ok(Json(app_passwords::list(&state.pool, auth.user.id).await?))
}

/// `POST /me/app-passwords`.
pub async fn create(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<CreateRequest>,
) -> ApiResult<Response> {
    let (app_password, secret) =
        app_passwords::create(&state.pool, auth.user.id, &req.name, state.clock.now()).await?;
    tracing::info!(user = %auth.user.username, name = %app_password.name, "app password created");
    Ok((
        StatusCode::CREATED,
        Json(Created {
            app_password,
            secret,
        }),
    )
        .into_response())
}

/// `DELETE /me/app-passwords/{id}`.
pub async fn revoke(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<i64>,
) -> ApiResult<StatusCode> {
    app_passwords::revoke(&state.pool, auth.user.id, id).await?;
    tracing::info!(user = %auth.user.username, id, "app password revoked");
    Ok(StatusCode::NO_CONTENT)
}

//! The JSON web API under `/api/v1` (contracts/openapi.yaml).

use std::sync::Arc;

use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::extract::rejection::JsonRejection;
use axum::extract::{FromRequest, Request};
use axum::middleware::from_fn_with_state;
use axum::routing::{delete, get, post};
use rustycloud_core::users::User;
use serde::Serialize;

use crate::AppState;
use crate::http::error::{ApiError, ApiResult};
use crate::http::middleware::{csrf, require_auth};

pub mod admin;
pub mod app_passwords;
pub mod files;
pub mod me;
pub mod session;
pub mod setup;
pub mod trash;

pub fn router(state: &AppState) -> Router<AppState> {
    // Everything that is not explicitly public sits behind `require_auth`, including the
    // fallback, so unknown routes also answer 401 to anonymous requests.
    let protected = Router::new()
        .route("/me", get(me::get_me))
        .route("/me/password", axum::routing::put(me::change_password))
        .route(
            "/me/app-passwords",
            get(app_passwords::list).post(app_passwords::create),
        )
        .route("/me/app-passwords/{id}", delete(app_passwords::revoke))
        .route("/tree", get(files::tree))
        .route("/tree/", get(files::tree))
        .route("/tree/{*path}", get(files::tree))
        .route(
            "/content/{*path}",
            get(files::download)
                .put(files::upload)
                .layer(DefaultBodyLimit::disable()),
        )
        .route("/folders", post(files::create_folder))
        .route("/move", post(files::move_item))
        .route("/copy", post(files::copy))
        .route("/delete", post(files::delete))
        .route("/archive", get(files::archive))
        .route("/trash", get(trash::list).delete(trash::empty))
        .route("/trash/{id}", delete(trash::delete))
        .route("/trash/{id}/restore", post(trash::restore))
        .route("/admin/users", get(admin::list).post(admin::create))
        .route(
            "/admin/users/{id}",
            axum::routing::patch(admin::update).delete(admin::delete),
        )
        .route("/admin/users/{id}/password", post(admin::reset_password))
        .fallback(async || ApiError::not_found())
        .layer(from_fn_with_state(state.clone(), require_auth))
        .with_state(state.clone());

    Router::new()
        .route("/setup", get(setup::status).post(setup::create_admin))
        .route("/session", post(session::login).delete(session::logout))
        .fallback_service(protected)
        .layer(csrf(state))
}

/// The `Me` schema.
#[derive(Serialize)]
pub struct Me {
    pub id: i64,
    pub username: String,
    pub role: &'static str,
    pub quota_bytes: Option<i64>,
    pub used_bytes: u64,
}

impl Me {
    pub async fn of(state: &AppState, user: &User) -> ApiResult<Self> {
        let dirs = state.dirs(user).await?;
        let used_bytes = state.usage.used(&Arc::clone(&dirs)).await?;
        Ok(Self {
            id: user.id,
            username: user.username.clone(),
            role: user.role.as_str(),
            quota_bytes: user.quota_bytes,
            used_bytes,
        })
    }
}

/// `Json` whose rejections (malformed JSON, a missing or mistyped field) are `400
/// invalid_request` with the reason, as contracts/openapi.yaml `Invalid` says.
pub struct ApiJson<T>(pub T);

impl<T, S> FromRequest<S> for ApiJson<T>
where
    axum::Json<T>: FromRequest<S, Rejection = JsonRejection>,
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        match axum::Json::<T>::from_request(req, state).await {
            Ok(axum::Json(value)) => Ok(Self(value)),
            Err(rejection) => Err(ApiError::invalid_request(rejection.body_text())),
        }
    }
}

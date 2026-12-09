//! Account administration (contracts/openapi.yaml `/admin/users`, FR-013–FR-016). Every
//! handler takes `AdminUser`, so other users get `403 forbidden`.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rustycloud_core::auth::password::validate_password;
use rustycloud_core::users::{self, Changes, Role, User, validate_quota, validate_username};
use serde::{Deserialize, Deserializer, Serialize};

use crate::AppState;
use crate::http::api::ApiJson;
use crate::http::error::{ApiError, ApiResult};
use crate::http::middleware::AdminUser;

/// The `AdminUser` schema: an account as the admin sees it, with its usage.
#[derive(Serialize)]
pub struct Account {
    id: i64,
    username: String,
    role: &'static str,
    quota_bytes: Option<i64>,
    used_bytes: u64,
    enabled: bool,
    created_at: String,
}

impl Account {
    async fn of(state: &AppState, user: User) -> ApiResult<Self> {
        let dirs = state.dirs(&user).await?;
        let used_bytes = state.usage.used(&Arc::clone(&dirs)).await?;
        Ok(Self {
            id: user.id,
            role: user.role.as_str(),
            quota_bytes: user.quota_bytes,
            used_bytes,
            enabled: user.enabled,
            created_at: user.created_at,
            username: user.username,
        })
    }
}

fn parse_role(role: Option<&str>) -> ApiResult<Option<Role>> {
    Ok(role.map(Role::parse).transpose()?)
}

/// A JSON field that may be absent, which is not the same as `null` (PATCH semantics).
#[derive(Default)]
pub enum Field<T> {
    #[default]
    Absent,
    Present(T),
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Field<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        T::deserialize(d).map(Field::Present)
    }
}

impl<T> Field<T> {
    fn into_option(self) -> Option<T> {
        match self {
            Field::Absent => None,
            Field::Present(v) => Some(v),
        }
    }
}

/// `GET /admin/users`.
pub async fn list(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> ApiResult<Json<Vec<Account>>> {
    let mut out = Vec::new();
    for user in users::list(&state.pool).await? {
        out.push(Account::of(&state, user).await?);
    }
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct CreateRequest {
    username: String,
    password: String,
    role: Option<String>,
    quota_bytes: Option<i64>,
}

/// `POST /admin/users`.
pub async fn create(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    ApiJson(req): ApiJson<CreateRequest>,
) -> ApiResult<Response> {
    validate_username(&req.username)?;
    validate_password(&req.password)?;
    validate_quota(req.quota_bytes)?;
    let role = parse_role(req.role.as_deref())?.unwrap_or(Role::User);
    let hash = state.hasher.hash(&req.password).await?;
    let user = users::create(
        &state.pool,
        &state.storage,
        &req.username,
        &hash,
        role,
        req.quota_bytes,
        state.clock.now(),
    )
    .await?;
    tracing::info!(admin = %admin.user.username, user = %user.username, role = user.role.as_str(), "account created");
    Ok((StatusCode::CREATED, Json(Account::of(&state, user).await?)).into_response())
}

#[derive(Deserialize)]
pub struct UpdateRequest {
    enabled: Option<bool>,
    role: Option<String>,
    /// `null` removes the limit; leaving the field out keeps it.
    #[serde(default)]
    quota_bytes: Field<Option<i64>>,
}

/// `PATCH /admin/users/{id}`.
pub async fn update(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(id): Path<i64>,
    ApiJson(req): ApiJson<UpdateRequest>,
) -> ApiResult<Json<Account>> {
    let changes = Changes {
        enabled: req.enabled,
        role: parse_role(req.role.as_deref())?,
        quota_bytes: req.quota_bytes.into_option(),
    };
    let user = users::update(&state.pool, id, changes, state.clock.now()).await?;
    tracing::info!(
        admin = %admin.user.username,
        user = %user.username,
        enabled = user.enabled,
        role = user.role.as_str(),
        quota_bytes = ?user.quota_bytes,
        "account updated"
    );
    Ok(Json(Account::of(&state, user).await?))
}

#[derive(Deserialize)]
pub struct DeleteRequest {
    #[serde(default)]
    confirm_username: String,
}

/// `DELETE /admin/users/{id}`: needs the username retyped.
pub async fn delete(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(id): Path<i64>,
    ApiJson(req): ApiJson<DeleteRequest>,
) -> ApiResult<StatusCode> {
    let user = users::get(&state.pool, id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    if req.confirm_username != user.username {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "confirmation_mismatch",
            "Type the account's username exactly to confirm.",
        ));
    }
    let user = users::delete(&state.pool, &state.storage, id).await?;
    state.forget_user(user.id);
    tracing::info!(admin = %admin.user.username, user = %user.username, "account deleted");
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct PasswordRequest {
    new_password: String,
}

/// `POST /admin/users/{id}/password`: ends all of that user's sessions.
pub async fn reset_password(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(id): Path<i64>,
    ApiJson(req): ApiJson<PasswordRequest>,
) -> ApiResult<StatusCode> {
    validate_password(&req.new_password)?;
    let user = users::get(&state.pool, id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let hash = state.hasher.hash(&req.new_password).await?;
    users::set_password(&state.pool, id, &hash, None, state.clock.now()).await?;
    tracing::info!(admin = %admin.user.username, user = %user.username, "password reset by admin");
    Ok(StatusCode::NO_CONTENT)
}

//! The owner's share links (spec 008 contracts/openapi-shares.yaml tag `shares`).

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rustycloud_core::Error as CoreError;
use rustycloud_core::clock::{format_rfc3339, parse_rfc3339};
use rustycloud_core::shares::{self, Changes, Options, Share};
use serde::{Deserialize, Deserializer, Serialize};
use time::OffsetDateTime;

use crate::AppState;
use crate::http::api::ApiJson;
use crate::http::api::files::json_path;
use crate::http::error::{ApiError, ApiResult};
use crate::http::middleware::AuthUser;

/// The `Share` schema.
#[derive(Serialize)]
pub struct ShareJson {
    id: i64,
    url: String,
    path: String,
    name: String,
    kind: &'static str,
    state: &'static str,
    has_password: bool,
    allow_upload: bool,
    expires_at: Option<String>,
    created_at: String,
    last_opened_at: Option<String>,
}

impl ShareJson {
    fn of(state: &AppState, s: &Share, now: OffsetDateTime) -> Self {
        let base = state.config.public_url.as_deref().unwrap_or("");
        Self {
            id: s.id,
            url: format!("{base}/s/{}", s.token),
            path: s.path.to_string(),
            name: s.name().to_string(),
            kind: s.kind.as_str(),
            state: s.state(now).as_str(),
            has_password: s.has_password(),
            allow_upload: s.allow_upload,
            expires_at: s.expires_at.map(format_rfc3339),
            created_at: format_rfc3339(s.created_at),
            last_opened_at: s.last_opened_at.map(format_rfc3339),
        }
    }
}

#[derive(Serialize)]
pub struct ShareList {
    sharing_enabled: bool,
    shares: Vec<ShareJson>,
}

/// `GET /shares`: every link of the caller, newest first. Items are checked on disk first, so
/// missing ones show as unavailable (research R9).
pub async fn list(State(state): State<AppState>, auth: AuthUser) -> ApiResult<Json<ShareList>> {
    let now = state.clock.now();
    let store = state.store(&auth.user).await?;
    for s in shares::list_for_user(&state.pool, auth.user.id).await? {
        shares::check_item(&store, &s, now).await?;
    }
    let list = shares::list_for_user(&state.pool, auth.user.id).await?;
    Ok(Json(ShareList {
        sharing_enabled: state.config.sharing.public_links,
        shares: list.iter().map(|s| ShareJson::of(&state, s, now)).collect(),
    }))
}

fn parse_expiry(raw: Option<String>) -> ApiResult<Option<OffsetDateTime>> {
    raw.map(|s| {
        parse_rfc3339(&s)
            .ok_or_else(|| ApiError::invalid_request("expires_at: must be an RFC 3339 date-time"))
    })
    .transpose()
}

#[derive(Deserialize)]
pub struct CreateRequest {
    path: String,
    password: Option<String>,
    expires_at: Option<String>,
    #[serde(default)]
    allow_upload: bool,
}

/// `POST /shares`.
pub async fn create(
    State(state): State<AppState>,
    auth: AuthUser,
    ApiJson(req): ApiJson<CreateRequest>,
) -> ApiResult<Response> {
    if !state.config.sharing.public_links {
        return Err(CoreError::SharingDisabled.into());
    }
    let path = json_path(&auth, &req.path)?;
    let opts = Options {
        password: req.password,
        expires_at: parse_expiry(req.expires_at)?,
        allow_upload: req.allow_upload,
    };
    let store = state.store(&auth.user).await?;
    let now = state.clock.now();
    let share = shares::create(&store, &state.hasher, &path, opts, now).await?;
    Ok((
        StatusCode::CREATED,
        Json(ShareJson::of(&state, &share, now)),
    )
        .into_response())
}

/// `Some(None)` for an explicit `null`, `Some(Some(v))` for a value; absent fields use the
/// `#[serde(default)]` `None`. JSON PATCH bodies need all three (absent, `null`, a value).
#[allow(clippy::option_option)]
fn present<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[allow(clippy::option_option)] // absent, null or a value
pub struct UpdateRequest {
    #[serde(default, deserialize_with = "present")]
    password: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    expires_at: Option<Option<String>>,
    allow_upload: Option<bool>,
}

/// `PATCH /shares/{id}`.
pub async fn update(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<i64>,
    ApiJson(req): ApiJson<UpdateRequest>,
) -> ApiResult<Json<ShareJson>> {
    let expires_at = match req.expires_at {
        Some(raw) => Some(parse_expiry(raw)?),
        None => None,
    };
    let changes = Changes {
        password: req.password,
        expires_at,
        allow_upload: req.allow_upload,
    };
    let now = state.clock.now();
    let share = shares::update(&state.pool, &state.hasher, auth.user.id, id, changes, now).await?;
    Ok(Json(ShareJson::of(&state, &share, now)))
}

/// `DELETE /shares/{id}`.
pub async fn revoke(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<i64>,
) -> ApiResult<StatusCode> {
    shares::revoke(&state.pool, auth.user.id, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

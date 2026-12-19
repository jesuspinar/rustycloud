//! `GET /public/s/{token}` (what the link points to) and `POST …/unlock` (spec 008 research R5,
//! R13).

use axum::Json;
use axum::extract::State;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use rustycloud_core::Error as CoreError;
use rustycloud_core::shares;
use rustycloud_core::storage::entry::Kind;
use rustycloud_core::storage::ops;
use serde::{Deserialize, Serialize};

use crate::AppState;
use crate::http::api::ApiJson;
use crate::http::api::setup::Https;
use crate::http::error::ApiResult;
use crate::http::middleware::share_cookie;
use crate::http::public::{Link, OpenLink};

/// The `ShareInfo` schema: what a visitor may know. Never the owner or the item's location
/// (FR-009).
#[derive(Serialize)]
pub struct ShareInfo {
    name: String,
    kind: Kind,
    #[serde(skip_serializing_if = "Option::is_none")]
    size: Option<u64>,
    modified: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    etag: Option<String>,
    allow_upload: bool,
}

/// `GET /public/s/{token}`. Records the last-opened time (research R13).
pub async fn info(State(state): State<AppState>, link: Link) -> ApiResult<Json<ShareInfo>> {
    let entry = ops::stat(&link.store, &link.share.path).await?;
    shares::touch_opened(&state.pool, &link.share, state.clock.now()).await?;
    let is_file = entry.kind == Kind::File;
    Ok(Json(ShareInfo {
        name: entry.name,
        kind: entry.kind,
        size: entry.size,
        modified: entry.modified,
        etag: is_file.then_some(entry.etag),
        allow_upload: link.share.allow_upload,
    }))
}

#[derive(Deserialize)]
pub struct UnlockRequest {
    password: String,
}

/// `POST /public/s/{token}/unlock`: checks the link password and sets the unlock cookie
/// (contract §3). Wrong passwords count toward the share throttle (FR-030).
pub async fn unlock(
    State(state): State<AppState>,
    OpenLink(link): OpenLink,
    Https(https): Https,
    ApiJson(req): ApiJson<UnlockRequest>,
) -> ApiResult<Response> {
    let Some(hash) = &link.share.password_hash else {
        return Ok(StatusCode::NO_CONTENT.into_response());
    };
    if !state.hasher.verify(&req.password, hash).await? {
        state.throttles.share.record_failure(link.ip);
        tracing::warn!(ip = %link.ip, reason = "wrong_password", share = link.share.id, "share access refused");
        return Err(CoreError::WrongPassword.into());
    }
    let value = shares::create_unlock(&state.pool, link.share.id, state.clock.now()).await?;
    Ok((
        StatusCode::NO_CONTENT,
        [(header::SET_COOKIE, share_cookie(&value, &link.token, https))],
    )
        .into_response())
}

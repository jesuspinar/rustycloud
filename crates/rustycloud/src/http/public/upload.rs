//! Visitor uploads into a folder link that allows them (spec 008 Story 4, research R10).
//!
//! Always keeps both: a visitor can never change or replace an existing item (FR-027). Uploads
//! count toward the owner's storage limit, and running out of room never reveals usage or limit
//! (FR-028).

use axum::Json;
use axum::body::Body;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use rustycloud_core::Error as CoreError;
use rustycloud_core::storage::entry::Kind;
use rustycloud_core::storage::ops;
use rustycloud_core::storage::path::UserPath;
use rustycloud_core::storage::upload::{Precondition, UploadWriter};
use serde::Deserialize;

use crate::AppState;
use crate::http::api::ApiJson;
use crate::http::error::{ApiError, ApiResult};
use crate::http::public::Link;

/// `no_room` for a full owner or disk; everything else as usual.
fn visitor_error(err: CoreError) -> ApiError {
    match err {
        CoreError::QuotaExceeded { .. } | CoreError::InsufficientStorage => ApiError::no_room(),
        e => e.into(),
    }
}

fn require_uploads(link: &Link) -> ApiResult<()> {
    if link.is_folder() && link.share.allow_upload {
        Ok(())
    } else {
        Err(CoreError::UploadsNotAllowed.into())
    }
}

/// `PUT /public/s/{token}/content/{path}`: stores a new file, under the first free
/// `name (n).ext` when the name is taken. `conflict`, `If-Match` and `If-None-Match` are ignored.
pub async fn put(
    State(state): State<AppState>,
    link: Link,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    require_uploads(&link)?;
    let path = link.sub_path("/content")?;
    if path.is_root() {
        return Err(ApiError::invalid_request("path: name the file to upload"));
    }
    let store = link.browse_store(&state).await?;
    let expected_len = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    let mut writer = UploadWriter::create(&store, 0, expected_len)
        .await
        .map_err(visitor_error)?;
    writer
        .write_stream(body.into_data_stream())
        .await
        .map_err(visitor_error)?;
    let committed = writer
        .commit(&path, Precondition::KeepBoth, None)
        .await
        .map_err(visitor_error)?;
    tracing::info!(share = link.share.id, "share upload");
    let tag = HeaderValue::from_str(&format!("\"{}\"", committed.entry.etag))
        .expect("etags are hex and dashes");
    Ok((
        StatusCode::CREATED,
        [(header::ETAG, tag)],
        Json(committed.entry),
    )
        .into_response())
}

#[derive(Deserialize)]
pub struct FolderRequest {
    path: String,
}

/// `POST /public/s/{token}/folders`: creates a folder (and parents). An existing folder is `200`
/// and unchanged.
pub async fn create_folder(
    State(state): State<AppState>,
    link: Link,
    ApiJson(req): ApiJson<FolderRequest>,
) -> ApiResult<Response> {
    require_uploads(&link)?;
    let path = UserPath::parse(&req.path).map_err(|e| link.path_error(&req.path, e))?;
    if path.is_root() {
        return Err(ApiError::invalid_request("path: name the folder to create"));
    }
    let store = link.browse_store(&state).await?;
    match ops::mkdir(&store, &path).await {
        Ok(entry) => Ok((StatusCode::CREATED, Json(entry)).into_response()),
        Err(CoreError::AlreadyExists(Some(existing))) if existing.kind == Kind::Folder => {
            Ok((StatusCode::OK, Json(*existing)).into_response())
        }
        Err(e) => Err(visitor_error(e)),
    }
}

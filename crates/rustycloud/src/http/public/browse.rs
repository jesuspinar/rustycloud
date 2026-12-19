//! Browsing through a link: folder listings, file downloads (with `Range`) and ZIP archives
//! (spec 008 Story 1, research R2).

use axum::Json;
use axum::extract::{RawQuery, State};
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Response};
use rustycloud_core::Error as CoreError;
use rustycloud_core::storage::ops;
use rustycloud_core::storage::path::{UserPath, validate_name};

use crate::AppState;
use crate::http::api::files::{archive_query, file_response, zip_response};
use crate::http::error::ApiResult;
use crate::http::public::Link;

/// `GET /public/s/{token}/tree/{path}`: a folder inside a folder link. Paths are relative to the
/// shared folder, and the root carries the shared folder's name.
pub async fn tree(State(state): State<AppState>, link: Link) -> ApiResult<Response> {
    if !link.is_folder() {
        return Err(CoreError::WrongKind("this link is to a file, not a folder").into());
    }
    let path = link.sub_path("/tree")?;
    let store = link.browse_store(&state).await?;
    let mut listing = ops::list(&store, &path).await?;
    if path.is_root() {
        listing.folder.name = link.share.name().to_string();
    }
    Ok(Json(listing).into_response())
}

/// `GET /public/s/{token}/content/{path}`: the shared file (empty path) of a file link, or a file
/// inside a folder link.
pub async fn content(
    State(state): State<AppState>,
    link: Link,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let path = link.sub_path("/content")?;
    if link.is_folder() {
        if path.is_root() {
            return Err(CoreError::WrongKind("this is a folder, not a file").into());
        }
        let store = link.browse_store(&state).await?;
        return file_response(&store, &path, &headers).await;
    }
    if !path.is_root() {
        return Err(CoreError::WrongKind("this link is to one file").into());
    }
    file_response(&link.store, &link.share.path, &headers).await
}

/// `GET /public/s/{token}/archive?dir=…&name=…`: a ZIP of a folder inside a folder link.
pub async fn archive(
    State(state): State<AppState>,
    link: Link,
    RawQuery(query): RawQuery,
) -> ApiResult<Response> {
    if !link.is_folder() {
        return Err(CoreError::WrongKind("this link is to a file, not a folder").into());
    }
    let (dir, names) = archive_query(query.as_deref())?;
    let raw = dir.unwrap_or_else(|| "/".to_string());
    let dir = UserPath::parse(&raw).map_err(|e| link.path_error(&raw, e))?;
    for name in &names {
        if let Err(e) = validate_name(name) {
            return Err(link.path_error(name, e));
        }
    }
    let folder_name = if dir.is_root() {
        link.share.name().to_string()
    } else {
        dir.name().unwrap_or("files").to_string()
    };
    let store = link.browse_store(&state).await?;
    zip_response(&store, &dir, names, &folder_name).await
}

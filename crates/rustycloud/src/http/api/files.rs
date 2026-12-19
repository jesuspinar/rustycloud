//! File endpoints (contracts/openapi.yaml tag `files`): listings, downloads, uploads, folders,
//! move, copy, delete and ZIP archives.

use std::io::SeekFrom;
use std::sync::Arc;

use axum::Json;
use axum::body::Body;
use axum::extract::{Query, RawQuery, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use percent_encoding::{NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use rustycloud_core::Error as CoreError;
use rustycloud_core::storage::dirs::blocking;
use rustycloud_core::storage::entry::{Entry, etag};
use rustycloud_core::storage::ops::{self, Conflict};
use rustycloud_core::storage::path::{PathError, UserPath};
use rustycloud_core::storage::upload::{Precondition, UploadWriter};
use rustycloud_core::storage::{UserStore, archive};
use rustycloud_core::trash::{self, TrashEntry};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

use crate::AppState;
use crate::http::error::{ApiError, ApiResult};
use crate::http::middleware::{AuthUser, content_headers};

// --- Paths -------------------------------------------------------------------------------------

/// Whether a path error looks like an attempt to leave the user's area, rather than an odd
/// but harmless name.
fn is_manipulation(err: &PathError) -> bool {
    matches!(
        err,
        PathError::DotSegment
            | PathError::Slash
            | PathError::NotAbsolute
            | PathError::EmptySegment
            | PathError::Nul
    )
}

/// `400 invalid_path`, logging `security.path_rejected` for traversal-like paths (spec edge
/// case "Path manipulation").
pub fn path_error(auth: &AuthUser, raw: &str, err: PathError) -> ApiError {
    if is_manipulation(&err) {
        tracing::warn!(
            event = "security.path_rejected",
            user = %auth.user.username,
            path = ?raw,
            reason = %err,
            "security.path_rejected: request tried to leave the user's storage area"
        );
    }
    CoreError::InvalidPath(err).into()
}

/// A `/`-separated JSON path.
pub fn json_path(auth: &AuthUser, raw: &str) -> ApiResult<UserPath> {
    UserPath::parse(raw).map_err(|e| path_error(auth, raw, e))
}

/// The percent-encoded path after `/<route>/` in the request URI, decoded segment by segment
/// (so `%2F` cannot smuggle a separator). The raw URI is used because axum's path parameters
/// are already decoded.
fn url_path(auth: &AuthUser, uri: &Uri, route: &str) -> ApiResult<UserPath> {
    let path = uri.path();
    let path = path.strip_prefix("/api/v1").unwrap_or(path);
    let tail = path
        .strip_prefix(route)
        .map(|rest| rest.strip_prefix('/').unwrap_or(rest))
        .unwrap_or_default();
    // A leading slash here means an empty segment (`/tree//etc`).
    if tail.starts_with('/') {
        return Err(path_error(auth, tail, PathError::EmptySegment));
    }
    UserPath::from_url_tail(tail).map_err(|e| path_error(auth, tail, e))
}

async fn store(state: &AppState, auth: &AuthUser) -> ApiResult<UserStore> {
    Ok(state.store(&auth.user).await?)
}

// --- Listings ----------------------------------------------------------------------------------

/// `GET /tree/{path}`: a folder listing, or one file's entry.
pub async fn tree(State(state): State<AppState>, auth: AuthUser, uri: Uri) -> ApiResult<Response> {
    let path = url_path(&auth, &uri, "/tree")?;
    let store = store(&state, &auth).await?;
    match ops::list(&store, &path).await {
        Ok(mut listing) => {
            // Which entries have an active share link (spec 008 FR-015).
            let shared = rustycloud_core::shares::shared_children(
                &state.pool,
                auth.user.id,
                &path,
                state.clock.now(),
            )
            .await?;
            for entry in &mut listing.entries {
                entry.shared = Some(shared.contains(&entry.name));
            }
            Ok(Json(listing).into_response())
        }
        Err(CoreError::WrongKind(_)) => Ok(Json(ops::stat(&store, &path).await?).into_response()),
        Err(e) => Err(e.into()),
    }
}

// --- Downloads ---------------------------------------------------------------------------------

/// `Content-Disposition: attachment` with the name in RFC 5987 form.
pub fn attachment(name: &str) -> HeaderValue {
    let ascii: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_graphic() && c != '"' && c != '\\' || c == ' ' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let encoded = utf8_percent_encode(name, NON_ALPHANUMERIC);
    HeaderValue::from_str(&format!(
        "attachment; filename=\"{ascii}\"; filename*=UTF-8''{encoded}"
    ))
    .unwrap_or_else(|_| HeaderValue::from_static("attachment"))
}

fn quoted_etag(tag: &str) -> HeaderValue {
    HeaderValue::from_str(&format!("\"{tag}\"")).expect("etags are hex and dashes")
}

/// A single byte range `bytes=a-b`, `bytes=a-` or `bytes=-n`. `Ok(None)` means "send it all"
/// (no header, or a form we do not serve such as several ranges), `Err` means unsatisfiable.
fn parse_range(header: Option<&HeaderValue>, len: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(spec) = header
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().strip_prefix("bytes="))
    else {
        return Ok(None);
    };
    if spec.contains(',') {
        return Ok(None);
    }
    let Some((start, end)) = spec.split_once('-') else {
        return Ok(None);
    };
    let (start, end) = (start.trim(), end.trim());
    let range = if start.is_empty() {
        let Ok(n) = end.parse::<u64>() else {
            return Ok(None);
        };
        if n == 0 || len == 0 {
            return Err(());
        }
        (len.saturating_sub(n), len - 1)
    } else {
        let Ok(s) = start.parse::<u64>() else {
            return Ok(None);
        };
        let e = if end.is_empty() {
            len.saturating_sub(1)
        } else {
            match end.parse::<u64>() {
                Ok(e) => e.min(len.saturating_sub(1)),
                Err(_) => return Ok(None),
            }
        };
        if s >= len || e < s {
            return Err(());
        }
        (s, e)
    };
    Ok(Some(range))
}

/// `GET /content/{path}`: downloads a file, with a single `Range`.
pub async fn download(
    State(state): State<AppState>,
    auth: AuthUser,
    uri: Uri,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let path = url_path(&auth, &uri, "/content")?;
    let store = store(&state, &auth).await?;
    file_response(&store, &path, &headers).await
}

/// The download response for `path` in `store`: attachment, content headers, ETag and a single
/// `Range`. Shared by owner downloads and share links (spec 008 research R2).
pub async fn file_response(
    store: &UserStore,
    path: &UserPath,
    headers: &HeaderMap,
) -> ApiResult<Response> {
    let (d, p) = (Arc::clone(&store.dirs), path.clone());
    let (file, md) = blocking(move || {
        let f = d.files.open(p.to_rel_path()).map_err(|e| d.map_io(e, &p))?;
        let md = f.metadata()?;
        if md.is_dir() {
            return Err(CoreError::NotFound);
        }
        Ok((f.into_std(), md))
    })
    .await?;
    let len = md.len();
    let tag = etag(&md);

    let mut res_headers = HeaderMap::new();
    content_headers(&mut res_headers);
    res_headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    res_headers.insert(
        header::CONTENT_DISPOSITION,
        attachment(path.name().unwrap_or("download")),
    );
    res_headers.insert(header::ETAG, quoted_etag(&tag));
    res_headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    res_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-cache"),
    );

    let Ok(range) = parse_range(headers.get(header::RANGE), len) else {
        res_headers.insert(
            header::CONTENT_RANGE,
            HeaderValue::from_str(&format!("bytes */{len}")).expect("ascii"),
        );
        return Ok((StatusCode::RANGE_NOT_SATISFIABLE, res_headers).into_response());
    };
    let mut file = tokio::fs::File::from_std(file);
    let (status, start, count) = match range {
        Some((start, end)) => {
            res_headers.insert(
                header::CONTENT_RANGE,
                HeaderValue::from_str(&format!("bytes {start}-{end}/{len}")).expect("ascii"),
            );
            (StatusCode::PARTIAL_CONTENT, start, end - start + 1)
        }
        None => (StatusCode::OK, 0, len),
    };
    if start > 0 {
        file.seek(SeekFrom::Start(start))
            .await
            .map_err(CoreError::from)?;
    }
    res_headers.insert(header::CONTENT_LENGTH, HeaderValue::from(count));
    let body = Body::from_stream(ReaderStream::with_capacity(file.take(count), 64 * 1024));
    Ok((status, res_headers, body).into_response())
}

// --- Uploads -----------------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct UploadQuery {
    #[serde(default)]
    conflict: Conflict,
}

/// The `If-Match` precondition: `None` if absent, `Exists` for `*`, else the unquoted ETag.
fn if_match(headers: &HeaderMap) -> ApiResult<Option<Precondition>> {
    let Some(value) = headers.get(header::IF_MATCH) else {
        return Ok(None);
    };
    let value = value
        .to_str()
        .map_err(|_| ApiError::invalid_request("If-Match: not a valid header value"))?
        .trim();
    if value == "*" {
        return Ok(Some(Precondition::Exists));
    }
    let tag = value.strip_prefix("W/").unwrap_or(value).trim_matches('"');
    Ok(Some(Precondition::Etag(tag.to_string())))
}

/// `PUT /content/{path}`: streams a new file into place (data-model.md "Committing a write").
pub async fn upload(
    State(state): State<AppState>,
    auth: AuthUser,
    uri: Uri,
    Query(query): Query<UploadQuery>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    let path = url_path(&auth, &uri, "/content")?;
    if path.is_root() {
        return Err(ApiError::invalid_request("path: name the file to upload"));
    }
    let store = store(&state, &auth).await?;
    let pre = match if_match(&headers)? {
        Some(pre) => pre,
        None => match query.conflict {
            Conflict::Fail => Precondition::Absent,
            Conflict::Replace => Precondition::Any,
            Conflict::KeepBoth => Precondition::KeepBoth,
        },
    };

    // The early check, before any byte is read, so the request fails fast. commit() decides.
    let (d, p) = (Arc::clone(&store.dirs), path.clone());
    let current = blocking(move || d.stat_opt(&p)).await?;
    let existing = |md: &cap_std::fs::Metadata| {
        CoreError::AlreadyExists(Some(Box::new(Entry::from_metadata(&path, md))))
    };
    let credit = match (&pre, &current) {
        (Precondition::Exists | Precondition::Etag(_), None) => {
            return Err(CoreError::PreconditionFailed.into());
        }
        (Precondition::Absent, Some(md)) => return Err(existing(md).into()),
        (Precondition::KeepBoth, _) | (_, None) => 0,
        (_, Some(md)) if md.is_dir() => return Err(existing(md).into()),
        (Precondition::Etag(tag), Some(md)) if etag(md) != *tag => {
            return Err(CoreError::PreconditionFailed.into());
        }
        (_, Some(md)) => md.len(),
    };
    let expected_len = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());

    let mut writer = UploadWriter::create(&store, credit, expected_len).await?;
    writer.write_stream(body.into_data_stream()).await?;
    let committed = writer.commit(&path, pre, None).await?;

    let status = if committed.created {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    let tag = quoted_etag(&committed.entry.etag);
    Ok((status, [(header::ETAG, tag)], Json(committed.entry)).into_response())
}

// --- Folders, move, copy, delete ---------------------------------------------------------------

#[derive(Deserialize)]
pub struct FolderRequest {
    path: String,
}

/// `POST /folders`.
pub async fn create_folder(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<FolderRequest>,
) -> ApiResult<Response> {
    let path = json_path(&auth, &req.path)?;
    let store = store(&state, &auth).await?;
    let entry = ops::mkdir(&store, &path).await?;
    Ok((StatusCode::CREATED, Json(entry)).into_response())
}

#[derive(Deserialize)]
pub struct TransferRequest {
    from: String,
    to: String,
    #[serde(default)]
    conflict: Conflict,
}

/// `POST /move`.
pub async fn move_item(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<TransferRequest>,
) -> ApiResult<Json<Entry>> {
    let from = json_path(&auth, &req.from)?;
    let to = json_path(&auth, &req.to)?;
    let store = store(&state, &auth).await?;
    Ok(Json(
        ops::move_item(&store, &from, &to, req.conflict).await?,
    ))
}

/// `POST /copy`.
pub async fn copy(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<TransferRequest>,
) -> ApiResult<Response> {
    let from = json_path(&auth, &req.from)?;
    let to = json_path(&auth, &req.to)?;
    let store = store(&state, &auth).await?;
    let entry = ops::copy(&store, &from, &to, req.conflict).await?;
    Ok((StatusCode::CREATED, Json(entry)).into_response())
}

#[derive(Deserialize)]
pub struct DeleteRequest {
    paths: Vec<String>,
}

#[derive(Serialize)]
pub struct DeleteFailure {
    path: String,
    error: Value,
}

#[derive(Serialize)]
pub struct DeleteResult {
    trashed: Vec<TrashEntry>,
    failed: Vec<DeleteFailure>,
}

/// `POST /delete`: moves each item to the trash, reporting per-item results.
pub async fn delete(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<DeleteRequest>,
) -> ApiResult<Json<DeleteResult>> {
    if req.paths.is_empty() {
        return Err(ApiError::invalid_request("paths: list at least one item"));
    }
    let store = store(&state, &auth).await?;
    let mut result = DeleteResult {
        trashed: Vec::new(),
        failed: Vec::new(),
    };
    for raw in req.paths {
        let outcome = match json_path(&auth, &raw) {
            Ok(path) => trash::trash(&store, &path).await.map_err(ApiError::from),
            Err(e) => Err(e),
        };
        match outcome {
            Ok(entry) => result.trashed.push(entry),
            Err(e) => result.failed.push(DeleteFailure {
                path: raw,
                error: serde_json::json!({"code": e.code, "message": e.message}),
            }),
        }
    }
    Ok(Json(result))
}

// --- Archives ----------------------------------------------------------------------------------

/// Decodes one `application/x-www-form-urlencoded` component.
fn form_decode(s: &str) -> Option<String> {
    let s = s.replace('+', " ");
    percent_decode_str(&s)
        .decode_utf8()
        .ok()
        .map(std::borrow::Cow::into_owned)
}

/// `GET /archive?dir=…&name=…&name=…`: a streamed ZIP of a folder or a selection.
pub async fn archive(
    State(state): State<AppState>,
    auth: AuthUser,
    RawQuery(query): RawQuery,
) -> ApiResult<Response> {
    let (dir, names) = archive_query(query.as_deref())?;
    let dir = dir.ok_or_else(|| ApiError::invalid_request("dir: name the folder to download"))?;
    let dir = json_path(&auth, &dir)?;
    for name in &names {
        if let Err(e) = rustycloud_core::storage::path::validate_name(name) {
            return Err(path_error(&auth, name, e));
        }
    }
    let store = store(&state, &auth).await?;
    let folder_name = dir.name().unwrap_or("files").to_string();
    zip_response(&store, &dir, names, &folder_name).await
}

/// The `dir` and `name` values of an archive query string.
pub fn archive_query(query: Option<&str>) -> ApiResult<(Option<String>, Vec<String>)> {
    let mut dir = None;
    let mut names = Vec::new();
    for pair in query.unwrap_or_default().split('&') {
        let Some((key, value)) = pair.split_once('=') else {
            continue;
        };
        let value = form_decode(value)
            .ok_or_else(|| ApiError::invalid_request("the query is not valid UTF-8"))?;
        match key {
            "dir" => dir = Some(value),
            "name" => names.push(value),
            _ => {}
        }
    }
    Ok((dir, names))
}

/// A streamed ZIP of `names` in `dir` (the whole folder when empty), named after the one
/// selected item or `folder_name`. Shared by owners and share links (spec 008).
pub async fn zip_response(
    store: &UserStore,
    dir: &UserPath,
    names: Vec<String>,
    folder_name: &str,
) -> ApiResult<Response> {
    let file_name = match names.as_slice() {
        [one] => format!("{one}.zip"),
        _ => format!("{folder_name}.zip"),
    };
    let names = (!names.is_empty()).then_some(names);
    let stream = archive::stream_zip(store, dir, names).await?;
    let mut headers = HeaderMap::new();
    content_headers(&mut headers);
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/zip"),
    );
    headers.insert(header::CONTENT_DISPOSITION, attachment(&file_name));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok((headers, Body::from_stream(stream)).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges() {
        let h = |s: &str| HeaderValue::from_str(s).unwrap();
        assert_eq!(parse_range(None, 10), Ok(None));
        assert_eq!(parse_range(Some(&h("bytes=2-5")), 10), Ok(Some((2, 5))));
        assert_eq!(parse_range(Some(&h("bytes=8-")), 10), Ok(Some((8, 9))));
        assert_eq!(parse_range(Some(&h("bytes=-3")), 10), Ok(Some((7, 9))));
        assert_eq!(parse_range(Some(&h("bytes=-30")), 10), Ok(Some((0, 9))));
        assert_eq!(parse_range(Some(&h("bytes=5-100")), 10), Ok(Some((5, 9))));
        assert_eq!(parse_range(Some(&h("bytes=10-")), 10), Err(()));
        assert_eq!(parse_range(Some(&h("bytes=0-1,3-4")), 10), Ok(None));
        assert_eq!(parse_range(Some(&h("items=0-1")), 10), Ok(None));
    }

    #[test]
    fn attachment_names() {
        assert_eq!(
            attachment("a b.txt").to_str().unwrap(),
            "attachment; filename=\"a b.txt\"; filename*=UTF-8''a%20b%2Etxt"
        );
        assert!(
            attachment("é\"\n.txt")
                .to_str()
                .unwrap()
                .starts_with("attachment; filename=\"___.txt\"")
        );
    }
}

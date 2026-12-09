//! WebDAV at `/dav/` (contracts/webdav.md): dav-server over the rustycloud filesystem, with
//! rustycloud's own authentication, `DELETE`, and destination handling for `COPY`/`MOVE`.

pub mod auth;
pub mod delete;
pub mod file;
pub mod fs;

use std::time::{Duration, SystemTime};

use axum::Router;
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use dav_server::davpath::DavPath;
use dav_server::ls::DavLockSystem;
use dav_server::{DavHandler, DavMethod, DavMethodSet};
use percent_encoding::percent_decode_str;
use rustycloud_core::storage::dirs::blocking;
use rustycloud_core::storage::ops;
use rustycloud_core::trash;
use rustycloud_core::users::User;

use crate::AppState;
use crate::http::dav::delete::{check_locks, status_of};
use crate::http::dav::fs::{DavCtx, RustycloudFs, fs_err, user_path};
use crate::http::middleware::{ClientIp, content_headers};

const PREFIX: &str = "/dav";

pub fn router(_state: &AppState) -> Router<AppState> {
    Router::new()
        .route("/dav", any(handle))
        .route("/dav/", any(handle))
        .route("/dav/{*path}", any(handle))
        // Uploads stream to disk; there is no size limit and no timeout (research R2).
        .layer(DefaultBodyLimit::disable())
}

/// Whether a raw request path tries to climb out with `..` or smuggle a separator (`%2F`) or
/// NUL into a name. dav-server would refuse these too, but silently.
fn is_traversal(raw: &str) -> bool {
    raw.split('/').any(|seg| {
        let decoded = percent_decode_str(seg).decode_utf8_lossy();
        decoded == ".." || decoded.contains('/') || decoded.contains('\0')
    })
}

/// The single ETag of an `If-Match` header, unquoted (`None` for `*` or a list).
fn single_if_match(headers: &HeaderMap) -> Option<String> {
    let value = headers.get(header::IF_MATCH)?.to_str().ok()?.trim();
    if value == "*" || value.contains(',') {
        return None;
    }
    Some(value.trim_start_matches("W/").trim_matches('"').to_string())
}

/// `X-OC-Mtime`: seconds since the epoch.
fn oc_mtime(headers: &HeaderMap) -> Option<SystemTime> {
    let secs: f64 = headers
        .get("x-oc-mtime")?
        .to_str()
        .ok()?
        .trim()
        .parse()
        .ok()?;
    (secs.is_finite() && secs >= 0.0)
        .then(|| SystemTime::UNIX_EPOCH + Duration::from_secs_f64(secs))
}

/// The request path as dav-server will see it (`/dav` stripped, decoded, normalized).
fn dav_path(uri: &Uri) -> Option<DavPath> {
    let mut path = DavPath::new(uri.path()).ok()?;
    path.set_prefix(PREFIX).ok()?;
    Some(path)
}

/// `COPY`/`MOVE` with `Overwrite: T` onto an existing item: dav-server would empty the
/// destination file by file, so it goes to the trash here, as one entry, after the lock checks
/// dav-server makes (data-model.md "Replacing an existing item"). Returns whether something
/// was displaced.
async fn displace_destination(
    ls: &dyn DavLockSystem,
    source: &DavPath,
    method: &Method,
    headers: &HeaderMap,
    ctx: &DavCtx,
) -> Result<bool, Response> {
    let overwrite = headers
        .get("overwrite")
        .is_none_or(|v| !v.as_bytes().eq_ignore_ascii_case(b"F"));
    let Some(dest) = headers
        .get("destination")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<Uri>().ok())
        .and_then(|uri| dav_path(&uri))
    else {
        return Ok(false);
    };
    let (Ok(from), Ok(to)) = (user_path(ctx, source), user_path(ctx, &dest)) else {
        return Ok(false);
    };
    if !overwrite || to.is_root() || from == to || to.starts_with(&from) {
        // dav-server answers these (412, 403).
        return Ok(false);
    }
    if ops::stat(&ctx.store, &from).await.is_err() {
        return Ok(false);
    }
    if from.starts_with(&to) {
        // Replacing a folder that contains the source would trash the source too.
        return Err(StatusCode::FORBIDDEN.into_response());
    }
    let (d, t) = (std::sync::Arc::clone(&ctx.store.dirs), to.clone());
    let exists = blocking(move || d.occupied(&t))
        .await
        .map_err(|e| status_of(fs_err(e)))?;
    if !exists {
        return Ok(false);
    }
    check_locks(ls, &dest, ctx, headers).await?;
    if method.as_str() == "MOVE" {
        check_locks(ls, source, ctx, headers).await?;
    }
    trash::trash(&ctx.store, &to)
        .await
        .map_err(|e| status_of(fs_err(e)))?;
    let _ = ls.delete(&dest).await;
    Ok(true)
}

fn handler(ls: Box<dyn DavLockSystem>) -> DavHandler<DavCtx> {
    let mut methods = DavMethodSet::all();
    // Partial updates are not supported (research R1.2).
    methods.remove(DavMethod::Patch);
    DavHandler::builder()
        .strip_prefix(PREFIX)
        .filesystem(Box::new(RustycloudFs))
        .locksystem(ls)
        .methods(methods)
        .autoindex(false)
        .hide_symlinks(false)
        .build_handler()
}

/// Every request under `/dav`.
async fn handle(State(state): State<AppState>, ClientIp(ip): ClientIp, req: Request) -> Response {
    let user = match auth::authenticate(&state, req.headers(), ip).await {
        Ok(user) => user,
        Err(res) => return res,
    };
    let mut res = serve(&state, user, req).await;
    content_headers(res.headers_mut());
    res
}

async fn serve(state: &AppState, user: User, req: Request) -> Response {
    if is_traversal(req.uri().path()) {
        tracing::warn!(
            event = "security.path_rejected",
            user = %user.username,
            path = ?req.uri().path(),
            "security.path_rejected: request tried to leave the user's storage area"
        );
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(path) = dav_path(req.uri()) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let store = match state.store(&user).await {
        Ok(s) => s,
        Err(e) => return status_of(fs_err(e)),
    };
    let ls = state.dav_locks(user.id);
    let username = user.username.clone();
    let method = req.method().clone();
    let mut ctx = DavCtx::new(user, store);
    ctx.locking = method.as_str() == "LOCK";

    let mut displaced = false;
    match method.as_str() {
        "DELETE" => return delete::delete(ls.as_ref(), &path, &ctx, req.headers()).await,
        "COPY" | "MOVE" => {
            match displace_destination(ls.as_ref(), &path, &method, req.headers(), &ctx).await {
                Ok(d) => displaced = d,
                Err(res) => return res,
            }
        }
        "PUT" => {
            let mut put = ctx.put();
            put.if_match = single_if_match(req.headers());
            put.oc_mtime = oc_mtime(req.headers());
        }
        _ => {}
    }

    let res = handler(ls).handle_guarded(req, username, ctx.clone()).await;
    let mut res = res.map(Body::new);

    match method.as_str() {
        "PUT" => {
            let put = ctx.put();
            if put.refused {
                return (
                    StatusCode::PRECONDITION_FAILED,
                    [(header::CONNECTION, "close")],
                )
                    .into_response();
            }
            if let Some((_, etag)) = &put.committed
                && let Ok(v) = HeaderValue::from_str(&format!("\"{etag}\""))
            {
                // The version this request committed, not whatever is there now (R1.8).
                res.headers_mut().insert(header::ETAG, v);
            }
        }
        "OPTIONS" => {
            res.headers_mut()
                .insert("dav", HeaderValue::from_static("1, 2"));
        }
        // `Depth: infinity` is refused; RFC 4918 §9.1 says 403 with `propfind-finite-depth`,
        // which dav-server puts in the body of a 501.
        "PROPFIND" if res.status() == StatusCode::NOT_IMPLEMENTED => {
            *res.status_mut() = StatusCode::FORBIDDEN;
        }
        "COPY" | "MOVE" if displaced && res.status() == StatusCode::CREATED => {
            *res.status_mut() = StatusCode::NO_CONTENT;
        }
        _ => {}
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn traversal_detection() {
        assert!(is_traversal("/dav/../alice"));
        assert!(is_traversal("/dav/%2e%2e/alice"));
        assert!(is_traversal("/dav/a/..%2f..%2fb"));
        assert!(is_traversal("/dav/a%00b"));
        assert!(!is_traversal("/dav/a..b/c"));
        assert!(!is_traversal("/dav/100%25%20done"));
    }

    #[test]
    fn headers() {
        let mut h = HeaderMap::new();
        h.insert(header::IF_MATCH, HeaderValue::from_static("\"abc-1\""));
        h.insert("x-oc-mtime", HeaderValue::from_static("1700000000"));
        assert_eq!(single_if_match(&h).as_deref(), Some("abc-1"));
        assert_eq!(
            oc_mtime(&h),
            Some(SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000))
        );
        h.insert(header::IF_MATCH, HeaderValue::from_static("*"));
        assert_eq!(single_if_match(&h), None);
        h.insert("x-oc-mtime", HeaderValue::from_static("soon"));
        assert_eq!(oc_mtime(&h), None);
    }
}

//! WebDAV `DELETE`, handled by rustycloud instead of dav-server (research R1.3): the whole item
//! goes to the trash in one rename, after the same lock check dav-server would make.

use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use dav_server::davpath::DavPath;
use dav_server::ls::DavLockSystem;
use rustycloud_core::storage::ops;
use rustycloud_core::trash;

use crate::http::dav::fs::{DavCtx, fs_err, user_path};

/// The lock tokens submitted in `If:` headers: every `<…>` inside a `( … )` list that is not
/// negated with `Not`. Resource tags (outside lists) and `[etag]`s are skipped.
pub fn submitted_tokens(headers: &HeaderMap) -> Vec<String> {
    let mut tokens = Vec::new();
    for value in headers.get_all("if") {
        let Ok(text) = value.to_str() else { continue };
        let mut chars = text.chars().peekable();
        let mut in_list = false;
        let mut negated = false;
        let mut word = String::new();
        while let Some(c) = chars.next() {
            match c {
                '(' => {
                    in_list = true;
                    negated = false;
                }
                ')' => in_list = false,
                '<' => {
                    let token: String = chars.by_ref().take_while(|c| *c != '>').collect();
                    if in_list && !negated {
                        tokens.push(token);
                    }
                    negated = false;
                }
                '[' => {
                    chars.by_ref().take_while(|c| *c != ']').for_each(drop);
                    negated = false;
                }
                c if c.is_alphabetic() => word.push(c),
                _ => {
                    if in_list && word.eq_ignore_ascii_case("not") {
                        negated = true;
                    }
                    word.clear();
                }
            }
        }
    }
    tokens
}

/// Checks that every lock on `path` and below is held by this request (its token is in the
/// `If:` header). `Err` is the `423 Locked` response.
pub async fn check_locks(
    ls: &dyn DavLockSystem,
    path: &DavPath,
    ctx: &DavCtx,
    headers: &HeaderMap,
) -> Result<(), Response> {
    let tokens = submitted_tokens(headers);
    ls.check(path, Some(&ctx.user.username), false, true, &tokens)
        .await
        .map_err(|_| StatusCode::LOCKED.into_response())
}

/// `DELETE /dav/{path}`.
pub async fn delete(
    ls: &dyn DavLockSystem,
    path: &DavPath,
    ctx: &DavCtx,
    headers: &HeaderMap,
) -> Response {
    let Ok(p) = user_path(ctx, path) else {
        return StatusCode::FORBIDDEN.into_response();
    };
    if p.is_root() {
        return StatusCode::FORBIDDEN.into_response();
    }
    let entry = match ops::stat(&ctx.store, &p).await {
        Ok(e) => e,
        Err(e) => return status_of(fs_err(e)),
    };
    if let Some(expected) = headers.get(header::IF_MATCH).and_then(|v| v.to_str().ok()) {
        let ok = expected
            .split(',')
            .map(|t| t.trim().trim_start_matches("W/").trim_matches('"'))
            .any(|t| t == "*" || t == entry.etag);
        if !ok {
            return StatusCode::PRECONDITION_FAILED.into_response();
        }
    }
    if let Err(locked) = check_locks(ls, path, ctx, headers).await {
        return locked;
    }
    match trash::trash(&ctx.store, &p).await {
        Ok(_) => {
            // The locks of a deleted item go with it.
            let _ = ls.delete(path).await;
            StatusCode::NO_CONTENT.into_response()
        }
        Err(e) => status_of(fs_err(e)),
    }
}

/// The status dav-server would give a filesystem error.
pub fn status_of(e: dav_server::fs::FsError) -> Response {
    use dav_server::fs::FsError;
    let status = match e {
        FsError::NotFound => StatusCode::NOT_FOUND,
        FsError::Forbidden => StatusCode::FORBIDDEN,
        FsError::Exists => StatusCode::CONFLICT,
        FsError::InsufficientStorage => StatusCode::INSUFFICIENT_STORAGE,
        FsError::NotImplemented => StatusCode::NOT_IMPLEMENTED,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    status.into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn tokens(value: &str) -> Vec<String> {
        let mut h = HeaderMap::new();
        h.insert("if", HeaderValue::from_str(value).unwrap());
        submitted_tokens(&h)
    }

    #[test]
    fn parses_if_headers() {
        assert_eq!(tokens("(<urn:uuid:1>)"), ["urn:uuid:1"]);
        assert_eq!(
            tokens("</dav/a.txt> (<urn:uuid:1>) (<urn:uuid:2> [\"etag\"])"),
            ["urn:uuid:1", "urn:uuid:2"]
        );
        assert_eq!(tokens("(Not <urn:uuid:1>)"), Vec::<String>::new());
        assert_eq!(tokens("([\"etag\"])"), Vec::<String>::new());
        assert_eq!(tokens("(Not <urn:uuid:1> <urn:uuid:2>)"), ["urn:uuid:2"]);
        assert_eq!(submitted_tokens(&HeaderMap::new()), Vec::<String>::new());
    }
}

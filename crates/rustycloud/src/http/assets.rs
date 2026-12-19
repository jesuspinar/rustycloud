//! The embedded web UI (research R9): `/assets/*` with immutable caching, other client routes
//! fall back to `index.html`.

use axum::body::Body;
use axum::http::{HeaderName, HeaderValue, Method, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use rust_embed::RustEmbed;

#[derive(RustEmbed)]
#[folder = "../../frontend/dist"]
#[allow_missing = true]
struct Assets;

const NOT_BUILT: &str = "<!doctype html><meta charset=utf-8><title>rustycloud</title>\
<p>The web interface was not built into this binary. Run <code>npm run build</code> in \
<code>frontend/</code> and rebuild.</p>";

/// The fallback service for every path outside `/api`, `/dav` and `/healthz`.
pub fn service() -> axum::routing::MethodRouter {
    axum::routing::get(spa)
        .head(spa)
        .layer(crate::http::middleware::security_headers())
}

async fn spa(method: Method, uri: Uri) -> Response {
    let mut res = spa_response(&method, &uri);
    // Share pages are never indexed (spec 008 contract §2).
    if uri.path().starts_with("/s/") {
        res.headers_mut().insert(
            HeaderName::from_static("x-robots-tag"),
            HeaderValue::from_static(crate::http::middleware::ROBOTS),
        );
    }
    res
}

fn spa_response(method: &Method, uri: &Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    if path.starts_with("assets/") {
        return match Assets::get(path) {
            Some(file) => file_response(path, file.data.into_owned(), true, method),
            None => StatusCode::NOT_FOUND.into_response(),
        };
    }
    // Other files from the build root (e.g. favicon.svg), but never `index.html` by name or
    // dotfiles.
    if !path.is_empty()
        && path != "index.html"
        && !path.starts_with('.')
        && let Some(file) = Assets::get(path)
    {
        return file_response(path, file.data.into_owned(), false, method);
    }
    match Assets::get("index.html") {
        Some(file) => file_response("index.html", file.data.into_owned(), false, method),
        None => (
            [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
            NOT_BUILT,
        )
            .into_response(),
    }
}

fn file_response(path: &str, data: Vec<u8>, immutable: bool, method: &Method) -> Response {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let cache = if immutable {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    let len = data.len();
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        Body::from(data)
    };
    let mut res = Response::new(body);
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(mime.as_ref())
            .unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(len));
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::middleware::SPA_CSP;
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    // Spec 007 contract §2: the offline shell's service worker is a build-root file. It must be
    // served as JavaScript and revalidated on every load (`no-cache`), or browsers would keep an
    // old worker and its old shell after an upgrade.
    #[test]
    fn service_worker_is_javascript_and_never_cached_as_is() {
        let res = file_response(
            "sw.js",
            b"self.addEventListener".to_vec(),
            false,
            &Method::GET,
        );
        let h = res.headers();
        assert_eq!(h[header::CONTENT_TYPE], "text/javascript");
        assert_eq!(h[header::CACHE_CONTROL], "no-cache");
    }

    // Build-root files, the worker included, carry the app's security headers.
    #[tokio::test]
    async fn build_root_responses_carry_the_spa_csp() {
        let app = axum::Router::new().fallback_service(service());
        let res = app
            .oneshot(Request::get("/sw.js").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.headers()[header::CONTENT_SECURITY_POLICY], SPA_CSP);
    }

    // Spec 008 contract §2: share pages ask search engines not to index them; other pages do not.
    #[tokio::test]
    async fn share_pages_are_not_indexed() {
        let app = axum::Router::new().fallback_service(service());
        let token = "A".repeat(43);
        let res = app
            .clone()
            .oneshot(
                Request::get(format!("/s/{token}/Sub"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            res.headers()["x-robots-tag"],
            "noindex, nofollow, noarchive"
        );
        assert_eq!(res.headers()[header::REFERRER_POLICY], "no-referrer");
        let res = app
            .oneshot(Request::get("/files").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert!(res.headers().get("x-robots-tag").is_none());
    }
}

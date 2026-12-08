//! The embedded web UI (research R9): `/assets/*` with immutable caching, other client routes
//! fall back to `index.html`.

use axum::body::Body;
use axum::http::{HeaderValue, Method, StatusCode, Uri, header};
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
    let path = uri.path().trim_start_matches('/');
    if path.starts_with("assets/") {
        return match Assets::get(path) {
            Some(file) => file_response(path, file.data.into_owned(), true, &method),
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
        return file_response(path, file.data.into_owned(), false, &method);
    }
    match Assets::get("index.html") {
        Some(file) => file_response("index.html", file.data.into_owned(), false, &method),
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

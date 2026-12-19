//! rustycloud HTTP layer: the web API, WebDAV and the embedded web UI.
#![forbid(unsafe_code)]

pub mod cli;
pub mod http;
pub mod startup;
pub mod state;
pub mod tasks;

use axum::Router;
use axum::http::{HeaderName, Request};
use axum::routing::get;
use tower::ServiceBuilder;
use tower_http::request_id::{
    MakeRequestUuid, PropagateRequestIdLayer, RequestId, SetRequestIdLayer,
};
use tower_http::trace::{DefaultOnResponse, TraceLayer};
use tracing::Level;

pub use state::AppState;

const REQUEST_ID: HeaderName = HeaderName::from_static("x-request-id");

/// The whole HTTP surface (contracts/cli-and-config.md "HTTP surface").
pub fn app(state: AppState) -> Router {
    Router::new()
        .route("/healthz", get(http::health::healthz))
        .nest("/api/v1", http::api::router(&state))
        .merge(http::dav::router(&state))
        .fallback_service(http::assets::service())
        .layer(
            ServiceBuilder::new()
                .layer(SetRequestIdLayer::new(REQUEST_ID, MakeRequestUuid))
                .layer(
                    // Method, path, status and latency only: never headers, query strings or
                    // bodies, which can carry credentials (FR-020).
                    TraceLayer::new_for_http()
                        .make_span_with(|req: &Request<_>| {
                            let id = req
                                .extensions()
                                .get::<RequestId>()
                                .and_then(|id| id.header_value().to_str().ok())
                                .unwrap_or("-")
                                .to_owned();
                            tracing::info_span!(
                                "request",
                                method = %req.method(),
                                path = %http::middleware::redact_path(req.uri().path()),
                                id = %id,
                            )
                        })
                        .on_request(())
                        .on_response(DefaultOnResponse::new().level(Level::INFO)),
                )
                .layer(PropagateRequestIdLayer::new(REQUEST_ID)),
        )
        .with_state(state)
}

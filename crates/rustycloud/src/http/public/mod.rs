//! The public share-link API at `/api/v1/public/s/{token}` (spec 008 contracts/openapi-shares.yaml,
//! research R4).
//!
//! Every route takes a `Link` (or `OpenLink` for `POST /unlock`), whose extractor runs the
//! link gate: throttle → lookup → active → item → password. A route that does not take one is
//! a security bug. Every response, errors included, carries `public_headers()`.

pub mod browse;
pub mod info;
pub mod upload;

use std::convert::Infallible;
use std::net::IpAddr;

use axum::Router;
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, FromRequestParts, OriginalUri};
use axum::extract::{Request, State};
use axum::http::request::Parts;
use axum::http::{StatusCode, Uri};
use axum::middleware::{Next, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use rustycloud_core::Error as CoreError;
use rustycloud_core::auth::throttle::retry_after_secs;
use rustycloud_core::shares::{self, Share, State as ShareState};
use rustycloud_core::storage::UserStore;
use rustycloud_core::storage::entry::Kind;
use rustycloud_core::storage::path::{PathError, UserPath};
use rustycloud_core::users::{self, User};
use tower::{Layer, ServiceExt, service_fn};

use crate::AppState;
use crate::http::error::ApiError;
use crate::http::middleware::{client_ip, csrf, public_headers, share_cookie_value};

/// Where the public routes are mounted, as the browser sees it.
pub const PREFIX: &str = "/api/v1/public/s/";

pub fn router(state: &AppState) -> Router<AppState> {
    Router::new()
        .route("/", get(info::info))
        .route("/unlock", post(info::unlock))
        .route("/tree", get(browse::tree))
        .route("/tree/", get(browse::tree))
        .route("/tree/{*path}", get(browse::tree))
        .route(
            "/content",
            get(browse::content)
                .put(upload::put)
                .layer(DefaultBodyLimit::disable()),
        )
        .route(
            "/content/",
            get(browse::content)
                .put(upload::put)
                .layer(DefaultBodyLimit::disable()),
        )
        .route(
            "/content/{*path}",
            get(browse::content)
                .put(upload::put)
                .layer(DefaultBodyLimit::disable()),
        )
        .route("/archive", get(browse::archive))
        .route("/folders", post(upload::create_folder))
        .fallback(async || ApiError::not_found())
        .layer(from_fn_with_state(state.clone(), public_csrf))
        .layer(public_headers())
        .with_state(state.clone())
}

/// The `/api` CSRF check (001 research R6) for public routes. tower-http's check logs the path
/// of every request it sees, so it is run on a stand-in request that has the same method and
/// headers but no link secret in its path (spec 008 FR-031).
pub async fn public_csrf(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let mut probe = Request::new(Body::empty());
    *probe.method_mut() = req.method().clone();
    *probe.uri_mut() = Uri::from_static("/api/v1/public/s/[link]");
    *probe.headers_mut() = req.headers().clone();
    let check = csrf(&state).layer(service_fn(async |_: Request| {
        Ok::<_, Infallible>(StatusCode::NO_CONTENT.into_response())
    }));
    match check.oneshot(probe).await {
        Ok(res) if res.status() == StatusCode::NO_CONTENT => next.run(req).await,
        Ok(rejected) => rejected,
        Err(never) => match never {},
    }
}

/// The token and the rest of the path of a public request, from the original URI (nesting
/// strips the prefix from `Uri`).
fn split_uri(parts: &Parts) -> (String, String) {
    let full = parts
        .extensions
        .get::<OriginalUri>()
        .map_or_else(|| parts.uri.path().to_string(), |u| u.0.path().to_string());
    let rest = full.strip_prefix(PREFIX).unwrap_or_default();
    match rest.split_once('/') {
        Some((token, tail)) => (token.to_string(), format!("/{tail}")),
        None => (rest.to_string(), String::new()),
    }
}

/// An active link that passed the gate, with its owner and the owner's full store.
pub struct Link {
    pub share: Share,
    pub owner: User,
    pub store: UserStore,
    pub token: String,
    /// The request path after `/api/v1/public/s/<token>`, still percent-encoded.
    pub tail: String,
    pub ip: IpAddr,
}

impl Link {
    /// The store visitors browse: scoped to the shared folder for folder links (research R2),
    /// the owner's full store for file links.
    pub async fn browse_store(&self, state: &AppState) -> Result<UserStore, ApiError> {
        Ok(state.share_store(&self.store, &self.share).await?)
    }

    pub fn is_folder(&self) -> bool {
        self.share.kind == Kind::Folder
    }

    /// The path after `/<route>` in `tail`, relative to the shared folder (`/` is the folder
    /// itself). Decoded per segment, so `%2F` cannot smuggle a separator.
    pub fn sub_path(&self, route: &str) -> Result<UserPath, ApiError> {
        let rest = self.tail.strip_prefix(route).unwrap_or_default();
        let rest = rest.strip_prefix('/').unwrap_or(rest);
        if rest.starts_with('/') {
            return Err(self.path_error(rest, PathError::EmptySegment));
        }
        UserPath::from_url_tail(rest).map_err(|e| self.path_error(rest, e))
    }

    /// `400 invalid_path`, logging traversal-like paths (FR-008) with the link id only.
    pub fn path_error(&self, raw: &str, err: PathError) -> ApiError {
        if matches!(
            err,
            PathError::DotSegment
                | PathError::Slash
                | PathError::NotAbsolute
                | PathError::EmptySegment
                | PathError::Nul
        ) {
            tracing::warn!(
                event = "security.path_rejected",
                share = self.share.id,
                ip = %self.ip,
                path = ?raw,
                reason = %err,
                "security.path_rejected: request tried to leave the shared item"
            );
        }
        CoreError::InvalidPath(err).into()
    }
}

/// Why the gate refused a link, for the log line (contract §4).
fn refuse(state: &AppState, ip: IpAddr, reason: &'static str, count: bool) -> ApiError {
    if count {
        state.throttles.share.record_failure(ip);
    }
    tracing::warn!(%ip, reason, "share access refused");
    CoreError::LinkUnavailable.into()
}

/// Steps 1–4 of the gate (research R4). The password step is separate.
async fn open_link(parts: &Parts, state: &AppState) -> Result<Link, ApiError> {
    let ip = client_ip(parts, state);
    if let Err(wait) = state.throttles.share.check(ip) {
        return Err(ApiError::rate_limited(retry_after_secs(wait)));
    }
    let (token, tail) = split_uri(parts);
    let Some(found) = shares::find_by_token(&state.pool, &token).await? else {
        return Err(refuse(state, ip, "unknown", true));
    };
    let now = state.clock.now();
    let share = found.share;
    if share.state(now) != ShareState::Active
        || !found.owner_enabled
        || !state.config.sharing.public_links
    {
        return Err(refuse(state, ip, "inactive", true));
    }
    let owner = users::get(&state.pool, share.user_id)
        .await?
        .filter(|u| u.enabled)
        .ok_or_else(|| refuse(state, ip, "inactive", true))?;
    let store = state.store(&owner).await?;
    if !shares::check_item(&store, &share, now).await? {
        return Err(refuse(state, ip, "inactive", false));
    }
    Ok(Link {
        share,
        owner,
        store,
        token,
        tail,
        ip,
    })
}

/// A link that passed the whole gate, including its password (FR-018).
impl FromRequestParts<AppState> for Link {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let link = open_link(parts, state).await?;
        if link.share.has_password() {
            let unlocked = match share_cookie_value(&parts.headers) {
                Some(value) => {
                    shares::validate_unlock(&state.pool, link.share.id, &value, state.clock.now())
                        .await?
                }
                None => false,
            };
            if !unlocked {
                return Err(CoreError::LinkLocked.into());
            }
        }
        Ok(link)
    }
}

/// A link that passed the gate up to, not including, its password: for `POST /unlock`.
pub struct OpenLink(pub Link);

impl FromRequestParts<AppState> for OpenLink {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        Ok(OpenLink(open_link(parts, state).await?))
    }
}

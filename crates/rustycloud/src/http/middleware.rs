//! Request extractors and layers: client IP, authentication, CSRF and security headers
//! (research R6, R7, R13).

use std::net::{IpAddr, Ipv4Addr, SocketAddr};

use axum::extract::{ConnectInfo, FromRequestParts, Request, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderName, HeaderValue, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use rustycloud_core::auth::sessions;
use rustycloud_core::users::{self, User};
use tower::ServiceBuilder;
use tower::layer::util::{Identity, Stack};
use tower_http::csrf::{CsrfLayer, ProtectionError};
use tower_http::set_header::SetResponseHeaderLayer;

use crate::AppState;
use crate::http::error::ApiError;

pub const SESSION_COOKIE: &str = "rc_session";

/// The client's IP: the socket peer, or the nearest untrusted address in `X-Forwarded-For`
/// when the peer is one of `trusted_proxies` (research R7).
#[derive(Clone, Copy, Debug)]
pub struct ClientIp(pub IpAddr);

impl FromRequestParts<AppState> for ClientIp {
    type Rejection = std::convert::Infallible;

    fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> impl Future<Output = Result<Self, Self::Rejection>> + Send {
        std::future::ready(Ok(ClientIp(client_ip(parts, state))))
    }
}

pub fn client_ip(parts: &Parts, state: &AppState) -> IpAddr {
    let peer = parts
        .extensions
        .get::<ConnectInfo<SocketAddr>>()
        .map_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED), |c| c.0.ip());
    if !state.config.is_trusted_proxy(peer) {
        return peer;
    }
    // Walk X-Forwarded-For from the right, skipping our own proxies.
    let forwarded: Vec<IpAddr> = parts
        .headers
        .get_all("x-forwarded-for")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .filter_map(|s| s.trim().parse().ok())
        .collect();
    forwarded
        .into_iter()
        .rev()
        .find(|ip| !state.config.is_trusted_proxy(*ip))
        .unwrap_or(peer)
}

/// Whether the browser talks to us over HTTPS: the request's `Origin` is `https://…`, a trusted
/// proxy says `X-Forwarded-Proto: https`, or `public_url` is `https://…` (research R6).
pub fn is_https(parts: &Parts, state: &AppState) -> bool {
    if state.config.public_url_is_https() {
        return true;
    }
    let origin_https = parts
        .headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|o| o.starts_with("https://"));
    if origin_https {
        return true;
    }
    let peer_trusted = parts
        .extensions
        .get::<ConnectInfo<SocketAddr>>()
        .is_some_and(|c| state.config.is_trusted_proxy(c.0.ip()));
    peer_trusted
        && parts
            .headers
            .get("x-forwarded-proto")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|p| p.trim().eq_ignore_ascii_case("https"))
}

/// The `rc_session` cookie value, if present.
pub fn session_token(headers: &HeaderMap) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(name, _)| *name == SESSION_COOKIE)
        .map(|(_, value)| value.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// `Set-Cookie` for a new session (research R6): always `HttpOnly; SameSite=Lax`, plus
/// `Secure` whenever the browser is on HTTPS.
pub fn session_cookie(token: &str, secure: bool) -> HeaderValue {
    let max_age = rustycloud_core::auth::sessions::SESSION_TTL.whole_seconds();
    let secure = if secure { "; Secure" } else { "" };
    HeaderValue::from_str(&format!(
        "{SESSION_COOKIE}={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={max_age}{secure}"
    ))
    .expect("session tokens are base64url")
}

/// `Set-Cookie` that removes the session cookie.
pub fn clear_session_cookie() -> HeaderValue {
    HeaderValue::from_static("rc_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0")
}

/// A signed-in, enabled user and their session token.
#[derive(Clone, Debug)]
pub struct AuthUser {
    pub user: User,
    pub token: String,
}

impl AuthUser {
    async fn from_headers(headers: &HeaderMap, state: &AppState) -> Result<Self, ApiError> {
        let token = session_token(headers).ok_or_else(ApiError::unauthenticated)?;
        let user_id = sessions::validate(&state.pool, &token, state.clock.now())
            .await?
            .ok_or_else(ApiError::unauthenticated)?;
        let user = users::get(&state.pool, user_id)
            .await?
            .filter(|u| u.enabled)
            .ok_or_else(ApiError::unauthenticated)?;
        Ok(Self { user, token })
    }
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        if let Some(user) = parts.extensions.get::<AuthUser>() {
            return Ok(user.clone());
        }
        let user = Self::from_headers(&parts.headers, state).await?;
        parts.extensions.insert(user.clone());
        Ok(user)
    }
}

/// An `AuthUser` with the admin role; others get `403 forbidden`.
#[derive(Clone, Debug)]
pub struct AdminUser(pub AuthUser);

impl FromRequestParts<AppState> for AdminUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let user = AuthUser::from_request_parts(parts, state).await?;
        if user.user.is_admin() {
            Ok(AdminUser(user))
        } else {
            Err(ApiError::forbidden())
        }
    }
}

/// Middleware for every non-public `/api/v1` route, including unknown ones, so that nothing is
/// revealed without a session (FR-018).
pub async fn require_auth(State(state): State<AppState>, mut req: Request, next: Next) -> Response {
    match AuthUser::from_headers(req.headers(), &state).await {
        Ok(user) => {
            req.extensions_mut().insert(user);
            next.run(req).await
        }
        Err(e) => e.into_response(),
    }
}

/// Cross-site request protection for `/api` (research R6): `Sec-Fetch-Site`, then `Origin`
/// against `Host` or `public_url`. Requests without either header are not from a browser.
pub fn csrf(state: &AppState) -> CsrfLayer<impl Fn(ProtectionError) -> Response + Clone + use<>> {
    let mut layer = CsrfLayer::new();
    if let Some(url) = &state.config.public_url {
        match layer.clone().add_trusted_origin(url) {
            Ok(l) => layer = l,
            Err(e) => tracing::warn!(error = ?e, "public_url cannot be used as a trusted origin"),
        }
    }
    layer.with_rejection_response(|_err: ProtectionError| ApiError::csrf_rejected().into_response())
}

type HeaderLayers = Stack<
    SetResponseHeaderLayer<HeaderValue>,
    Stack<
        SetResponseHeaderLayer<HeaderValue>,
        Stack<
            SetResponseHeaderLayer<HeaderValue>,
            Stack<SetResponseHeaderLayer<HeaderValue>, Identity>,
        >,
    >,
>;

/// The web app's Content Security Policy. Radix UI sets inline `style` attributes, hence
/// `'unsafe-inline'` for styles only; scripts come from `'self'` alone.
pub const SPA_CSP: &str = "default-src 'self'; style-src 'self' 'unsafe-inline'; \
img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; \
frame-ancestors 'none'";

/// Security headers for SPA responses (research R13).
pub fn security_headers() -> ServiceBuilder<HeaderLayers> {
    let h = |name: HeaderName, value: &'static str| {
        SetResponseHeaderLayer::overriding(name, HeaderValue::from_static(value))
    };
    ServiceBuilder::new()
        .layer(h(header::CONTENT_SECURITY_POLICY, SPA_CSP))
        .layer(h(header::REFERRER_POLICY, "no-referrer"))
        .layer(h(header::X_CONTENT_TYPE_OPTIONS, "nosniff"))
        .layer(h(header::X_FRAME_OPTIONS, "DENY"))
}

/// Headers for every response that carries user file content (research R13).
pub fn content_headers(headers: &mut HeaderMap) {
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("sandbox"),
    );
}

// ── Share links (spec 008) ─────────────────────────────────────────────────────────────────

/// The unlock cookie of a password-protected link (contract §3).
pub const SHARE_COOKIE: &str = "rc_share";

/// Prefixes after which a path segment is a link secret.
const SECRET_PREFIXES: [&str; 2] = ["/api/v1/public/s/", "/s/"];

/// The request path with any link secret replaced by `[link]`, for logs (research R11).
pub fn redact_path(path: &str) -> std::borrow::Cow<'_, str> {
    for prefix in SECRET_PREFIXES {
        if let Some(rest) = path.strip_prefix(prefix) {
            let tail = rest.find('/').map_or("", |i| &rest[i..]);
            return std::borrow::Cow::Owned(format!("{prefix}[link]{tail}"));
        }
    }
    std::borrow::Cow::Borrowed(path)
}

type PublicHeaderLayers = Stack<
    SetResponseHeaderLayer<HeaderValue>,
    Stack<
        SetResponseHeaderLayer<HeaderValue>,
        Stack<SetResponseHeaderLayer<HeaderValue>, Identity>,
    >,
>;

/// `X-Robots-Tag`, as on every public share response and `/s/*` page (contract §2).
pub const ROBOTS: &str = "noindex, nofollow, noarchive";

/// Headers for every `/api/v1/public/*` response, errors included (contract §2, research R12).
pub fn public_headers() -> ServiceBuilder<PublicHeaderLayers> {
    let h = |name: HeaderName, value: &'static str| {
        SetResponseHeaderLayer::overriding(name, HeaderValue::from_static(value))
    };
    ServiceBuilder::new()
        .layer(h(HeaderName::from_static("x-robots-tag"), ROBOTS))
        .layer(h(header::REFERRER_POLICY, "no-referrer"))
        .layer(h(header::CACHE_CONTROL, "private, no-store"))
}

/// `Set-Cookie` for a link unlock (contract §3): scoped to the link's API path, `HttpOnly`,
/// `SameSite=Strict`, `Secure` on HTTPS, and no `Max-Age`, so it ends with the browser session.
pub fn share_cookie(value: &str, token: &str, secure: bool) -> HeaderValue {
    let secure = if secure { "; Secure" } else { "" };
    HeaderValue::from_str(&format!(
        "{SHARE_COOKIE}={value}; Path=/api/v1/public/s/{token}; HttpOnly; SameSite=Strict{secure}"
    ))
    .expect("unlock values and tokens are base64url")
}

/// The `rc_share` cookie value, if present.
pub fn share_cookie_value(headers: &HeaderMap) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(name, _)| *name == SHARE_COOKIE)
        .map(|(_, value)| value.trim().to_string())
        .filter(|v| !v.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_secrets_are_redacted_from_paths() {
        let t = "A".repeat(43);
        assert_eq!(redact_path(&format!("/s/{t}")), "/s/[link]");
        assert_eq!(redact_path(&format!("/s/{t}/Day%202")), "/s/[link]/Day%202");
        assert_eq!(
            redact_path(&format!("/api/v1/public/s/{t}/content/x")),
            "/api/v1/public/s/[link]/content/x"
        );
        assert_eq!(redact_path("/s/not-a-token"), "/s/[link]");
        assert_eq!(redact_path("/s/"), "/s/[link]");
        for unchanged in [
            "/files/s/abc",
            "/api/v1/tree/s",
            "/api/v1/shares",
            "/",
            "/sx/abc",
        ] {
            assert_eq!(redact_path(unchanged), unchanged);
        }
    }

    #[test]
    fn share_cookies_are_scoped_and_session_only() {
        let c = share_cookie("v", "tok", false);
        assert_eq!(
            c,
            "rc_share=v; Path=/api/v1/public/s/tok; HttpOnly; SameSite=Strict"
        );
        assert!(
            share_cookie("v", "tok", true)
                .to_str()
                .unwrap()
                .ends_with("; Secure")
        );
        let mut h = HeaderMap::new();
        h.insert(
            header::COOKIE,
            HeaderValue::from_static("a=1; rc_share=xyz; b=2"),
        );
        assert_eq!(share_cookie_value(&h).as_deref(), Some("xyz"));
        assert_eq!(share_cookie_value(&HeaderMap::new()), None);
    }
}

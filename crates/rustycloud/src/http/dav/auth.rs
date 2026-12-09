//! WebDAV Basic authentication with app passwords only (FR-011, research R6, R7).

use std::net::IpAddr;

use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use rustycloud_core::auth::app_passwords;
use rustycloud_core::auth::throttle::retry_after_secs;
use rustycloud_core::users::User;

use crate::AppState;

pub const CHALLENGE: &str = "Basic realm=\"rustycloud\", charset=\"UTF-8\"";

/// `401` with the Basic challenge.
pub fn challenge() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        [(
            header::WWW_AUTHENTICATE,
            HeaderValue::from_static(CHALLENGE),
        )],
    )
        .into_response()
}

/// The username and password of an `Authorization: Basic` header. `Err` when the header is
/// present but malformed, `Ok(None)` when it is absent.
#[allow(clippy::result_unit_err)]
pub fn basic_credentials(headers: &HeaderMap) -> Result<Option<(String, String)>, ()> {
    let Some(value) = headers.get(header::AUTHORIZATION) else {
        return Ok(None);
    };
    let value = value.to_str().map_err(|_| ())?;
    let (scheme, encoded) = value.trim().split_once(' ').ok_or(())?;
    if !scheme.eq_ignore_ascii_case("basic") {
        return Err(());
    }
    let decoded = STANDARD.decode(encoded.trim()).map_err(|_| ())?;
    let text = String::from_utf8(decoded).map_err(|_| ())?;
    let (user, pass) = text.split_once(':').ok_or(())?;
    Ok(Some((user.to_string(), pass.to_string())))
}

/// Authenticates a WebDAV request, or returns the response to send instead.
///
/// The app password is checked first, so valid credentials always pass, even from an IP that is
/// being throttled (research R7). Failures count toward the WebDAV-only limiter; once an IP is
/// over it, further failures get `429` with `Retry-After` instead of a challenge. A request
/// without credentials (clients probe like that first) only gets the challenge.
pub async fn authenticate(
    state: &AppState,
    headers: &HeaderMap,
    ip: IpAddr,
) -> Result<User, Response> {
    let (username, password) = match basic_credentials(headers) {
        Ok(Some(creds)) => creds,
        Ok(None) => return Err(challenge()),
        Err(()) => (String::new(), String::new()),
    };
    if !username.is_empty() {
        match app_passwords::verify(&state.pool, &username, &password, state.clock.now()).await {
            Ok(Some(user)) => return Ok(user),
            Ok(None) => {}
            Err(e) => {
                tracing::error!(error = %e, "app password check failed");
                return Err(StatusCode::INTERNAL_SERVER_ERROR.into_response());
            }
        }
    }
    // Never the password (FR-020).
    tracing::warn!(
        event = "auth.failed",
        username = %username,
        ip = %ip,
        interface = "webdav",
        "auth.failed: WebDAV credentials refused"
    );
    if let Err(wait) = state.throttles.dav.check(ip) {
        let secs = retry_after_secs(wait);
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            [(header::RETRY_AFTER, HeaderValue::from(secs))],
        )
            .into_response());
    }
    if let Some(wait) = state.throttles.dav.record_failure(ip) {
        tracing::warn!(ip = %ip, interface = "webdav", retry_after = wait.as_secs(), "too many failed WebDAV sign-ins; throttling");
    }
    Err(challenge())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(value: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(header::AUTHORIZATION, HeaderValue::from_str(value).unwrap());
        h
    }

    #[test]
    fn parses_basic_credentials() {
        assert_eq!(basic_credentials(&HeaderMap::new()), Ok(None));
        let v = format!("Basic {}", STANDARD.encode("alice:pa:ss"));
        assert_eq!(
            basic_credentials(&headers(&v)),
            Ok(Some(("alice".into(), "pa:ss".into())))
        );
        let v = format!("basic {}", STANDARD.encode("bob:x"));
        assert!(basic_credentials(&headers(&v)).unwrap().is_some());
        assert_eq!(basic_credentials(&headers("Bearer abc")), Err(()));
        assert_eq!(basic_credentials(&headers("Basic !!!")), Err(()));
        let v = format!("Basic {}", STANDARD.encode("no-colon"));
        assert_eq!(basic_credentials(&headers(&v)), Err(()));
    }
}

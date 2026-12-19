//! API errors: every `Error.code` in contracts/openapi.yaml, with its status and JSON body.

use axum::Json;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use rustycloud_core::Error as CoreError;
use rustycloud_core::storage::entry::Entry;
use serde::Serialize;

#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
    /// The entry already at the destination, for `already_exists` on upload.
    pub existing: Option<Box<Entry>>,
    /// Seconds for `Retry-After` (`rate_limited`).
    pub retry_after: Option<u64>,
}

#[derive(Serialize)]
struct Body<'a> {
    code: &'a str,
    message: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    existing: Option<&'a Entry>,
}

impl ApiError {
    pub fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
            existing: None,
            retry_after: None,
        }
    }

    pub fn unauthenticated() -> Self {
        Self::new(
            StatusCode::UNAUTHORIZED,
            "unauthenticated",
            "Sign in to continue.",
        )
    }

    pub fn forbidden() -> Self {
        Self::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            "You do not have permission to do this.",
        )
    }

    pub fn csrf_rejected() -> Self {
        Self::new(
            StatusCode::FORBIDDEN,
            "csrf_rejected",
            "Cross-site requests are not allowed.",
        )
    }

    pub fn invalid_credentials(status: StatusCode) -> Self {
        Self::new(status, "invalid_credentials", "Wrong username or password.")
    }

    pub fn rate_limited(retry_after: u64) -> Self {
        let mut e = Self::new(
            StatusCode::TOO_MANY_REQUESTS,
            "rate_limited",
            format!("Too many failed attempts. Try again in {retry_after} seconds."),
        );
        e.retry_after = Some(retry_after);
        e
    }

    pub fn invalid_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "invalid_request", message)
    }

    pub fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found", "Not found.")
    }

    /// `507 no_room` for visitor uploads (spec 008 research R10): the owner's storage limit or
    /// the disk is full. It never states usage or limit.
    pub fn no_room() -> Self {
        Self::new(
            StatusCode::INSUFFICIENT_STORAGE,
            "no_room",
            "This folder has no room left.",
        )
    }

    pub fn internal() -> Self {
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "Something went wrong on the server.",
        )
    }
}

impl From<CoreError> for ApiError {
    fn from(err: CoreError) -> Self {
        match err {
            CoreError::InvalidPath(e) => Self::new(
                StatusCode::BAD_REQUEST,
                "invalid_path",
                format!("Invalid name: {e}."),
            ),
            // An escape attempt looks like a missing item: nothing about the outside leaks.
            CoreError::PathRejected => Self::new(
                StatusCode::FORBIDDEN,
                "forbidden",
                "This path is not allowed.",
            ),
            CoreError::Invalid(msg) => Self::invalid_request(msg),
            CoreError::NotFound => Self::not_found(),
            CoreError::AlreadyExists(existing) => {
                let mut e = Self::new(
                    StatusCode::CONFLICT,
                    "already_exists",
                    "An item with this name already exists.",
                );
                e.existing = existing;
                e
            }
            CoreError::InvalidDestination => Self::new(
                StatusCode::CONFLICT,
                "invalid_destination",
                "A folder cannot be moved or copied into itself.",
            ),
            CoreError::WrongKind(msg) => {
                Self::new(StatusCode::CONFLICT, "invalid_destination", msg)
            }
            CoreError::PreconditionFailed => Self::new(
                StatusCode::PRECONDITION_FAILED,
                "precondition_failed",
                "The file changed since you last loaded it.",
            ),
            CoreError::QuotaExceeded { used, limit } => Self::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "quota_exceeded",
                format!("Storage limit reached: {used} of {limit} used."),
            ),
            CoreError::InsufficientStorage => Self::new(
                StatusCode::INSUFFICIENT_STORAGE,
                "insufficient_storage",
                "The server is out of disk space.",
            ),
            CoreError::Interrupted => Self::invalid_request("The upload was interrupted."),
            CoreError::LastAdmin => Self::new(
                StatusCode::CONFLICT,
                "last_admin",
                "The last enabled administrator cannot be disabled, demoted or deleted.",
            ),
            CoreError::LinkUnavailable => Self::new(
                StatusCode::NOT_FOUND,
                "link_unavailable",
                "This link is not available.",
            ),
            CoreError::LinkLocked => Self::new(
                StatusCode::UNAUTHORIZED,
                "link_locked",
                "This link is protected. Enter its password.",
            ),
            CoreError::WrongPassword => Self::new(
                StatusCode::UNAUTHORIZED,
                "wrong_password",
                "That password is not right.",
            ),
            CoreError::UploadsNotAllowed => Self::new(
                StatusCode::FORBIDDEN,
                "uploads_not_allowed",
                "Uploads are not allowed through this link.",
            ),
            CoreError::SharingDisabled => Self::new(
                StatusCode::FORBIDDEN,
                "sharing_disabled",
                "Public links are turned off on this server.",
            ),
            CoreError::Io(_) | CoreError::Db(_) | CoreError::Internal(_) => {
                tracing::error!(error = %err, "request failed");
                Self::internal()
            }
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = Body {
            code: self.code,
            message: &self.message,
            existing: self.existing.as_deref(),
        };
        let mut res = (self.status, Json(body)).into_response();
        if let Some(secs) = self.retry_after {
            res.headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from(secs));
        }
        res
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

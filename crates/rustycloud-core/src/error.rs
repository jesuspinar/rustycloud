//! The core error type. The HTTP layer maps each variant to a status and an API error code.

use std::io;

use crate::storage::entry::Entry;
use crate::storage::path::PathError;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// A name or path breaks one of the naming rules (data-model.md Entry.name, Entry.path).
    #[error("{0}")]
    InvalidPath(#[from] PathError),
    /// A path tried to leave the user's storage area (`..`, escaping symlink). Logged as
    /// `security.path_rejected` where it is detected.
    #[error("path rejected")]
    PathRejected,
    /// Invalid input other than a path; the message names the field and the rule.
    #[error("{0}")]
    Invalid(String),
    #[error("not found")]
    NotFound,
    /// Something already exists at the destination. Carries the existing entry when known.
    #[error("an item with this name already exists")]
    AlreadyExists(Option<Box<Entry>>),
    /// A folder cannot be moved or copied into itself.
    #[error("the destination is inside the source")]
    InvalidDestination,
    /// The target is not what the operation needs (a folder where a file is expected, or the
    /// reverse).
    #[error("{0}")]
    WrongKind(&'static str),
    /// `If-Match`, `If-None-Match` or `conflict=fail` no longer holds at commit time.
    #[error("the file changed since it was read")]
    PreconditionFailed,
    #[error("storage limit reached: {used} of {limit} used")]
    QuotaExceeded { used: String, limit: String },
    #[error("the server is out of disk space")]
    InsufficientStorage,
    /// The client stopped sending the request body before it was complete.
    #[error("the upload was interrupted")]
    Interrupted,
    #[error("the last enabled administrator cannot be disabled, demoted or deleted")]
    LastAdmin,
    /// A share link that is unknown, revoked, expired, unavailable, whose owner is disabled, or
    /// while public links are off. One error for all of them (spec 008 FR-012).
    #[error("this link is not available")]
    LinkUnavailable,
    /// The link has a password and this browser has not unlocked it.
    #[error("this link is protected")]
    LinkLocked,
    #[error("wrong link password")]
    WrongPassword,
    /// Visitor upload on a file link or a folder link without uploads.
    #[error("uploads are not allowed through this link")]
    UploadsNotAllowed,
    /// Creating a link while the operator turned public links off.
    #[error("public links are turned off on this server")]
    SharingDisabled,
    #[error("io error: {0}")]
    Io(io::Error),
    #[error("database error: {0}")]
    Db(#[from] sqlx::Error),
    #[error("internal error: {0}")]
    Internal(String),
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

/// `ENOSPC` and `EDQUOT`.
fn is_out_of_space(err: &io::Error) -> bool {
    matches!(err.raw_os_error(), Some(28 | 122)) || err.kind() == io::ErrorKind::StorageFull
}

impl From<io::Error> for Error {
    fn from(err: io::Error) -> Self {
        if is_out_of_space(&err) {
            return Error::InsufficientStorage;
        }
        match err.kind() {
            io::ErrorKind::NotFound => Error::NotFound,
            io::ErrorKind::AlreadyExists | io::ErrorKind::DirectoryNotEmpty => {
                Error::AlreadyExists(None)
            }
            io::ErrorKind::NotADirectory => Error::WrongKind("a folder in this path is a file"),
            io::ErrorKind::IsADirectory => Error::WrongKind("this is a folder, not a file"),
            _ => Error::Io(err),
        }
    }
}

impl From<tokio::task::JoinError> for Error {
    fn from(err: tokio::task::JoinError) -> Self {
        Error::Internal(format!("background task failed: {err}"))
    }
}

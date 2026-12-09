//! The rustycloud filesystem behind dav-server: `GuardedFileSystem<DavCtx>` over the storage
//! core, so WebDAV gets the same confinement, quota, trash and ETags as the web API
//! (research R1).

use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::SystemTime;

use axum::http::StatusCode;
use dav_server::davpath::DavPath;
use dav_server::fs::{
    DavDirEntry, DavFile, DavMetaData, DavProp, FsError, FsFuture, FsResult, FsStream,
    GuardedFileSystem, OpenOptions, ReadDirMeta,
};
use futures_util::{FutureExt, stream};
use rustycloud_core::Error as CoreError;
use rustycloud_core::clock::parse_rfc3339;
use rustycloud_core::storage::UserStore;
use rustycloud_core::storage::dirs::blocking;
use rustycloud_core::storage::entry::{Entry, Kind};
use rustycloud_core::storage::ops::{self, Conflict};
use rustycloud_core::storage::path::{PathError, UserPath};
use rustycloud_core::storage::upload::{Precondition, UploadWriter};
use rustycloud_core::trash;
use rustycloud_core::users::User;

use crate::http::dav::file::{DavReadFile, DavWriteFile};

/// What a PUT handled by dav-server needs from, and reports back to, our `/dav` handler
/// (research R1.8). Clones share it.
#[derive(Debug, Default)]
pub struct PutState {
    /// The request's `If-Match` ETag, re-checked at commit.
    pub if_match: Option<String>,
    /// `X-OC-Mtime`, applied to the temp file before the commit.
    pub oc_mtime: Option<SystemTime>,
    /// The path and ETag this request committed.
    pub committed: Option<(UserPath, String)>,
    /// The commit-time re-check failed: answer `412`.
    pub refused: bool,
}

/// The per-request credentials dav-server passes to every filesystem call.
#[derive(Clone)]
pub struct DavCtx {
    pub user: User,
    pub store: UserStore,
    /// The request is a LOCK, which may create an empty file at an unmapped URL.
    pub locking: bool,
    put: Arc<Mutex<PutState>>,
}

impl fmt::Debug for DavCtx {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DavCtx")
            .field("user", &self.user.username)
            .finish_non_exhaustive()
    }
}

impl DavCtx {
    pub fn new(user: User, store: UserStore) -> Self {
        Self {
            user,
            store,
            locking: false,
            put: Arc::default(),
        }
    }

    pub fn put(&self) -> MutexGuard<'_, PutState> {
        self.put.lock().expect("put state poisoned")
    }
}

/// Maps a storage error to the result code dav-server turns into a status.
pub fn fs_err(err: CoreError) -> FsError {
    match err {
        CoreError::NotFound => FsError::NotFound,
        CoreError::AlreadyExists(_) | CoreError::PreconditionFailed => FsError::Exists,
        CoreError::InvalidPath(PathError::NameTooLong | PathError::PathTooLong) => {
            FsError::PathTooLong
        }
        CoreError::PathRejected
        | CoreError::InvalidPath(_)
        | CoreError::Invalid(_)
        | CoreError::InvalidDestination
        | CoreError::WrongKind(_) => FsError::Forbidden,
        CoreError::QuotaExceeded { .. } | CoreError::InsufficientStorage => {
            FsError::InsufficientStorage
        }
        CoreError::Interrupted => FsError::GeneralFailure,
        other => {
            tracing::error!(error = %other, "WebDAV request failed");
            FsError::GeneralFailure
        }
    }
}

/// The user path for a dav-server path (already percent-decoded and normalized, without the
/// `/dav` prefix).
pub fn user_path(ctx: &DavCtx, path: &DavPath) -> FsResult<UserPath> {
    let Ok(text) = std::str::from_utf8(path.as_bytes()) else {
        return Err(FsError::NotFound);
    };
    UserPath::parse(text).map_err(|e| {
        tracing::warn!(
            event = "security.path_rejected",
            user = %ctx.user.username,
            path = ?text,
            reason = %e,
            "security.path_rejected: request tried to leave the user's storage area"
        );
        FsError::Forbidden
    })
}

/// Metadata as dav-server sees it. The ETag is the storage core's (research R1.4).
#[derive(Clone, Debug)]
pub struct DavMeta {
    len: u64,
    modified: SystemTime,
    is_dir: bool,
    etag: String,
}

impl DavMeta {
    pub fn from_entry(entry: &Entry) -> Self {
        Self {
            len: entry.size.unwrap_or(0),
            modified: parse_rfc3339(&entry.modified)
                .map_or(SystemTime::UNIX_EPOCH, SystemTime::from),
            is_dir: entry.kind == Kind::Folder,
            etag: entry.etag.clone(),
        }
    }
}

impl DavMetaData for DavMeta {
    fn len(&self) -> u64 {
        self.len
    }
    fn modified(&self) -> FsResult<SystemTime> {
        Ok(self.modified)
    }
    fn is_dir(&self) -> bool {
        self.is_dir
    }
    /// Symlinks that stay inside are shown as what they point to; others are never shown.
    fn is_symlink(&self) -> bool {
        false
    }
    fn etag(&self) -> Option<String> {
        Some(self.etag.clone())
    }
}

struct DirEntry {
    name: String,
    meta: DavMeta,
}

impl DavDirEntry for DirEntry {
    fn name(&self) -> Vec<u8> {
        self.name.as_bytes().to_vec()
    }
    fn metadata(&'_ self) -> FsFuture<'_, Box<dyn DavMetaData>> {
        let meta: Box<dyn DavMetaData> = Box::new(self.meta.clone());
        futures_util::future::ready(Ok(meta)).boxed()
    }
}

/// The filesystem. Everything user-specific comes from the request's `DavCtx`.
#[derive(Clone, Copy, Debug, Default)]
pub struct RustycloudFs;

async fn stat(ctx: &DavCtx, path: &DavPath) -> FsResult<Box<dyn DavMetaData>> {
    let p = user_path(ctx, path)?;
    let entry = ops::stat(&ctx.store, &p).await.map_err(fs_err)?;
    Ok(Box::new(DavMeta::from_entry(&entry)))
}

impl GuardedFileSystem<DavCtx> for RustycloudFs {
    fn open<'a>(
        &'a self,
        path: &'a DavPath,
        options: OpenOptions,
        ctx: &'a DavCtx,
    ) -> FsFuture<'a, Box<dyn DavFile>> {
        async move {
            let p = user_path(ctx, path)?;
            if !options.write {
                return DavReadFile::open(&ctx.store, &p)
                    .await
                    .map(|f| Box::new(f) as Box<dyn DavFile>);
            }
            if ctx.locking && !options.truncate {
                return lock_create(ctx, &p).await;
            }
            // Partial updates (`Content-Range`, `X-Update-Range`, append) are not supported.
            if !options.truncate || options.append {
                return Err(FsError::NotImplemented);
            }
            if p.is_root() {
                return Err(FsError::Forbidden);
            }
            let pre = if options.create_new {
                Precondition::Absent
            } else if !options.create {
                Precondition::Exists
            } else if let Some(tag) = ctx.put().if_match.clone() {
                Precondition::Etag(tag)
            } else {
                Precondition::Any
            };

            // The early check; commit() re-checks under the commit lock.
            let (d, target) = (Arc::clone(&ctx.store.dirs), p.clone());
            let (current, parent_ok) = blocking(move || {
                let parent = target.parent().unwrap_or_default();
                let parent_ok = d.stat_opt(&parent)?.is_some_and(|md| md.is_dir());
                Ok((d.stat_opt(&target)?, parent_ok))
            })
            .await
            .map_err(fs_err)?;
            if !parent_ok {
                // dav-server answers 409 Conflict for a missing parent.
                return Err(FsError::NotFound);
            }
            let credit = match (&pre, &current) {
                (_, Some(md)) if md.is_dir() => return Err(FsError::Forbidden),
                (Precondition::Exists | Precondition::Etag(_), None) => {
                    return Err(FsError::NotFound);
                }
                (Precondition::Absent, Some(_)) => return Err(FsError::Exists),
                (_, Some(md)) => md.len(),
                (_, None) => 0,
            };
            let writer = UploadWriter::create(&ctx.store, credit, options.size)
                .await
                .map_err(fs_err)?;
            Ok(Box::new(DavWriteFile::new(writer, p, pre, ctx.clone())) as Box<dyn DavFile>)
        }
        .boxed()
    }

    fn read_dir<'a>(
        &'a self,
        path: &'a DavPath,
        _meta: ReadDirMeta,
        ctx: &'a DavCtx,
    ) -> FsFuture<'a, FsStream<Box<dyn DavDirEntry>>> {
        async move {
            let p = user_path(ctx, path)?;
            let listing = ops::list(&ctx.store, &p).await.map_err(fs_err)?;
            let entries: Vec<FsResult<Box<dyn DavDirEntry>>> = listing
                .entries
                .iter()
                .map(|e| {
                    Ok(Box::new(DirEntry {
                        name: e.name.clone(),
                        meta: DavMeta::from_entry(e),
                    }) as Box<dyn DavDirEntry>)
                })
                .collect();
            Ok(Box::pin(stream::iter(entries)) as FsStream<Box<dyn DavDirEntry>>)
        }
        .boxed()
    }

    fn metadata<'a>(
        &'a self,
        path: &'a DavPath,
        ctx: &'a DavCtx,
    ) -> FsFuture<'a, Box<dyn DavMetaData>> {
        stat(ctx, path).boxed()
    }

    fn symlink_metadata<'a>(
        &'a self,
        path: &'a DavPath,
        ctx: &'a DavCtx,
    ) -> FsFuture<'a, Box<dyn DavMetaData>> {
        stat(ctx, path).boxed()
    }

    fn create_dir<'a>(&'a self, path: &'a DavPath, ctx: &'a DavCtx) -> FsFuture<'a, ()> {
        async move {
            let p = user_path(ctx, path)?;
            if p.is_root() {
                return Err(FsError::Exists);
            }
            let d = Arc::clone(&ctx.store.dirs);
            blocking(move || {
                d.files
                    .create_dir(p.to_rel_path())
                    .map_err(|e| d.map_io(e, &p))
            })
            .await
            .map_err(fs_err)
        }
        .boxed()
    }

    // DELETE never reaches dav-server (delete.rs), and COPY/MOVE onto an existing destination
    // trash it first (mod.rs). These remain for anything else dav-server removes.
    fn remove_dir<'a>(&'a self, path: &'a DavPath, ctx: &'a DavCtx) -> FsFuture<'a, ()> {
        self.remove_file(path, ctx)
    }

    fn remove_file<'a>(&'a self, path: &'a DavPath, ctx: &'a DavCtx) -> FsFuture<'a, ()> {
        async move {
            let p = user_path(ctx, path)?;
            trash::trash(&ctx.store, &p).await.map(drop).map_err(fs_err)
        }
        .boxed()
    }

    fn rename<'a>(
        &'a self,
        from: &'a DavPath,
        to: &'a DavPath,
        ctx: &'a DavCtx,
    ) -> FsFuture<'a, ()> {
        async move {
            let (f, t) = (user_path(ctx, from)?, user_path(ctx, to)?);
            ops::move_item(&ctx.store, &f, &t, Conflict::Fail)
                .await
                .map(drop)
                .map_err(fs_err)
        }
        .boxed()
    }

    fn copy<'a>(&'a self, from: &'a DavPath, to: &'a DavPath, ctx: &'a DavCtx) -> FsFuture<'a, ()> {
        async move {
            let (f, t) = (user_path(ctx, from)?, user_path(ctx, to)?);
            ops::copy(&ctx.store, &f, &t, Conflict::Fail)
                .await
                .map(drop)
                .map_err(fs_err)
        }
        .boxed()
    }

    /// `X-OC-Mtime` after a PUT (already applied before that PUT's commit, so a no-op for the
    /// path it committed) and Win32 timestamps from PROPPATCH.
    fn set_modified<'a>(
        &'a self,
        path: &'a DavPath,
        tm: SystemTime,
        ctx: &'a DavCtx,
    ) -> FsFuture<'a, ()> {
        async move {
            let p = user_path(ctx, path)?;
            if ctx.put().committed.as_ref().is_some_and(|(c, _)| *c == p) {
                return Ok(());
            }
            let d = Arc::clone(&ctx.store.dirs);
            blocking(move || {
                let md = d.stat(&p)?;
                if md.is_dir() {
                    return Ok(());
                }
                let f = d
                    .files
                    .open_with(p.to_rel_path(), cap_std::fs::OpenOptions::new().write(true))
                    .map_err(|e| d.map_io(e, &p))?;
                f.into_std().set_modified(tm)?;
                Ok(())
            })
            .await
            .map_err(fs_err)
        }
        .boxed()
    }

    /// Dead properties are not stored in v1 (research R1.6): each one gets 403.
    fn patch_props<'a>(
        &'a self,
        _path: &'a DavPath,
        patch: Vec<(bool, DavProp)>,
        _ctx: &'a DavCtx,
    ) -> FsFuture<'a, Vec<(StatusCode, DavProp)>> {
        let refused = patch
            .into_iter()
            .map(|(_, p)| (StatusCode::FORBIDDEN, p))
            .collect();
        futures_util::future::ready(Ok(refused)).boxed()
    }

    fn get_quota<'a>(&'a self, ctx: &'a DavCtx) -> FsFuture<'a, (u64, Option<u64>)> {
        async move {
            let used = ctx
                .store
                .usage
                .used(&ctx.store.dirs)
                .await
                .map_err(fs_err)?;
            Ok((used, ctx.store.quota))
        }
        .boxed()
    }
}

/// `LOCK` on an unmapped URL creates an empty file there (RFC 4918 §9.10.4), committed like
/// any write. A missing parent is a conflict.
async fn lock_create(ctx: &DavCtx, path: &UserPath) -> FsResult<Box<dyn DavFile>> {
    if path.is_root() {
        return Err(FsError::Exists);
    }
    let (d, parent) = (
        Arc::clone(&ctx.store.dirs),
        path.parent().unwrap_or_default(),
    );
    let parent_ok = blocking(move || Ok(d.stat_opt(&parent)?.is_some_and(|md| md.is_dir())))
        .await
        .map_err(fs_err)?;
    if !parent_ok {
        return Err(FsError::NotFound);
    }
    let writer = UploadWriter::create(&ctx.store, 0, Some(0))
        .await
        .map_err(fs_err)?;
    writer
        .commit(path, Precondition::Absent, None)
        .await
        .map_err(fs_err)?;
    DavReadFile::open(&ctx.store, path)
        .await
        .map(|f| Box::new(f) as Box<dyn DavFile>)
}

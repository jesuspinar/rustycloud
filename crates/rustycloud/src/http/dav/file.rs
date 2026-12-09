//! `DavFile`s: reads through the user's `Dir` handle, and atomic writes on top of the upload
//! writer, committed with a re-checked precondition in `flush()` (research R1.1, R1.8).

use std::fmt;
use std::io::SeekFrom;
use std::sync::Arc;

use bytes::{Buf, Bytes};
use dav_server::fs::{DavFile, DavMetaData, FsError, FsFuture};
use futures_util::FutureExt;
use rustycloud_core::Error as CoreError;
use rustycloud_core::storage::UserStore;
use rustycloud_core::storage::dirs::blocking;
use rustycloud_core::storage::entry::Entry;
use rustycloud_core::storage::path::UserPath;
use rustycloud_core::storage::upload::{Precondition, UploadWriter};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

use crate::http::dav::fs::{DavCtx, DavMeta, fs_err};

/// A file opened for GET.
pub struct DavReadFile {
    file: tokio::fs::File,
    meta: DavMeta,
}

impl fmt::Debug for DavReadFile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DavReadFile").finish_non_exhaustive()
    }
}

impl DavReadFile {
    pub async fn open(store: &UserStore, path: &UserPath) -> Result<Self, FsError> {
        let (d, p) = (Arc::clone(&store.dirs), path.clone());
        let (file, entry) = blocking(move || {
            let f = d.files.open(p.to_rel_path()).map_err(|e| d.map_io(e, &p))?;
            let md = f.metadata()?;
            if md.is_dir() {
                return Err(CoreError::WrongKind("this is a folder"));
            }
            Ok((f.into_std(), Entry::from_metadata(&p, &md)))
        })
        .await
        .map_err(fs_err)?;
        Ok(Self {
            file: tokio::fs::File::from_std(file),
            meta: DavMeta::from_entry(&entry),
        })
    }
}

impl DavFile for DavReadFile {
    fn metadata(&'_ mut self) -> FsFuture<'_, Box<dyn DavMetaData>> {
        let meta: Box<dyn DavMetaData> = Box::new(self.meta.clone());
        futures_util::future::ready(Ok(meta)).boxed()
    }
    fn write_buf(&'_ mut self, _buf: Box<dyn Buf + Send>) -> FsFuture<'_, ()> {
        futures_util::future::ready(Err(FsError::Forbidden)).boxed()
    }
    fn write_bytes(&'_ mut self, _buf: Bytes) -> FsFuture<'_, ()> {
        futures_util::future::ready(Err(FsError::Forbidden)).boxed()
    }
    fn read_bytes(&'_ mut self, count: usize) -> FsFuture<'_, Bytes> {
        async move {
            let mut buf = vec![0u8; count];
            let n = self
                .file
                .read(&mut buf)
                .await
                .map_err(|e| fs_err(e.into()))?;
            buf.truncate(n);
            Ok(Bytes::from(buf))
        }
        .boxed()
    }
    fn seek(&'_ mut self, pos: SeekFrom) -> FsFuture<'_, u64> {
        async move { self.file.seek(pos).await.map_err(|e| fs_err(e.into())) }.boxed()
    }
    fn flush(&'_ mut self) -> FsFuture<'_, ()> {
        futures_util::future::ready(Ok(())).boxed()
    }
}

/// A PUT in progress: bytes go to `uploads/<uuid>.part`, and `flush()` commits them. Dropping
/// it without a commit (a lost connection) removes the temp file.
pub struct DavWriteFile {
    writer: Option<UploadWriter>,
    target: UserPath,
    pre: Precondition,
    ctx: DavCtx,
}

impl fmt::Debug for DavWriteFile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DavWriteFile")
            .field("target", &self.target)
            .finish_non_exhaustive()
    }
}

impl DavWriteFile {
    pub fn new(writer: UploadWriter, target: UserPath, pre: Precondition, ctx: DavCtx) -> Self {
        Self {
            writer: Some(writer),
            target,
            pre,
            ctx,
        }
    }

    async fn write(&mut self, data: &[u8]) -> Result<(), FsError> {
        let writer = self.writer.as_mut().ok_or(FsError::GeneralFailure)?;
        writer.write(data).await.map_err(fs_err)
    }
}

impl DavFile for DavWriteFile {
    fn metadata(&'_ mut self) -> FsFuture<'_, Box<dyn DavMetaData>> {
        futures_util::future::ready(Err(FsError::NotImplemented)).boxed()
    }
    fn write_buf(&'_ mut self, mut buf: Box<dyn Buf + Send>) -> FsFuture<'_, ()> {
        async move {
            let bytes = buf.copy_to_bytes(buf.remaining());
            self.write(&bytes).await
        }
        .boxed()
    }
    fn write_bytes(&'_ mut self, buf: Bytes) -> FsFuture<'_, ()> {
        async move { self.write(&buf).await }.boxed()
    }
    fn read_bytes(&'_ mut self, _count: usize) -> FsFuture<'_, Bytes> {
        futures_util::future::ready(Err(FsError::NotImplemented)).boxed()
    }
    fn seek(&'_ mut self, _pos: SeekFrom) -> FsFuture<'_, u64> {
        futures_util::future::ready(Err(FsError::NotImplemented)).boxed()
    }
    /// The commit (data-model.md "Committing a write"). A failed re-check is recorded in the
    /// request's `DavCtx`, because dav-server would turn the error into a 500; the `/dav`
    /// handler answers 412 instead.
    fn flush(&'_ mut self) -> FsFuture<'_, ()> {
        async move {
            let Some(writer) = self.writer.take() else {
                return Ok(());
            };
            let mtime = self.ctx.put().oc_mtime;
            match writer.commit(&self.target, self.pre.clone(), mtime).await {
                Ok(committed) => {
                    self.ctx.put().committed = Some((self.target.clone(), committed.entry.etag));
                    Ok(())
                }
                Err(CoreError::PreconditionFailed | CoreError::AlreadyExists(_)) => {
                    self.ctx.put().refused = true;
                    Err(FsError::GeneralFailure)
                }
                Err(e) => Err(fs_err(e)),
            }
        }
        .boxed()
    }
}

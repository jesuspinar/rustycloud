//! Streaming ZIP downloads of folders and selections (research R11).
//!
//! Entries are Stored (no compression) and `async_zip` switches to ZIP64 on its own for entries or
//! archives past 4 GiB. A background task walks the selection through the user's `Dir` handle
//! and writes the archive into a pipe that the HTTP layer streams, so nothing is buffered on
//! disk or in memory. Symlinks inside selected folders and special files are skipped.

use std::io;
use std::sync::Arc;
use std::time::SystemTime;

use async_zip::base::write::ZipFileWriter;
use async_zip::{Compression, ZipDateTime, ZipDateTimeBuilder, ZipEntryBuilder};
use bytes::Bytes;
use futures_util::{Stream, StreamExt, stream};
use time::OffsetDateTime;
use tokio_util::compat::FuturesAsyncWriteCompatExt;
use tokio_util::io::ReaderStream;
use tracing::Instrument as _;

use crate::storage::UserStore;
use crate::storage::dirs::{UserDirs, blocking};
use crate::storage::entry::Kind;
use crate::storage::path::{UserPath, validate_name};
use crate::{Error, Result};

/// Pipe buffer between the ZIP writer task and the response.
const PIPE_BYTES: usize = 256 * 1024;

/// One item to archive: where it is, its name inside the ZIP, and what it is.
struct Item {
    path: UserPath,
    zip_name: String,
    kind: Kind,
    modified: Option<SystemTime>,
}

/// Validates the selection and starts streaming a ZIP of `names` inside `dir` (the whole
/// folder when `names` is `None`). Missing items are `NotFound` before any byte is sent.
pub async fn stream_zip(
    store: &UserStore,
    dir: &UserPath,
    names: Option<Vec<String>>,
) -> Result<impl Stream<Item = io::Result<Bytes>> + Send + 'static> {
    let (d, folder) = (Arc::clone(&store.dirs), dir.clone());
    let items = blocking(move || select(&d, &folder, names)).await?;

    let (reader, writer) = tokio::io::duplex(PIPE_BYTES);
    let dirs = Arc::clone(&store.dirs);
    let task = tokio::spawn(write_zip(dirs, items, writer).in_current_span());
    let tail = stream::once(async move {
        match task.await {
            Ok(Ok(())) => None,
            Ok(Err(e)) => {
                tracing::warn!(error = %e, "zip download stopped");
                Some(Err(io::Error::other("the archive could not be completed")))
            }
            Err(e) => Some(Err(io::Error::other(e.to_string()))),
        }
    })
    .filter_map(std::future::ready);
    Ok(ReaderStream::with_capacity(reader, 64 * 1024).chain(tail))
}

fn select(d: &UserDirs, dir: &UserPath, names: Option<Vec<String>>) -> Result<Vec<Item>> {
    let md = d.stat(dir)?;
    if !md.is_dir() {
        return Err(Error::WrongKind("this is a file, not a folder"));
    }
    match names {
        None => children(d, dir, ""),
        Some(names) => names
            .into_iter()
            .map(|name| {
                validate_name(&name)?;
                let path = dir.join(&name)?;
                let md = d.stat(&path)?;
                Ok(Item {
                    path,
                    zip_name: name,
                    kind: Kind::of(&md),
                    modified: md.modified().ok().map(cap_std::time::SystemTime::into_std),
                })
            })
            .collect(),
    }
}

/// The regular files and folders directly inside `dir`, sorted by name.
fn children(d: &UserDirs, dir: &UserPath, prefix: &str) -> Result<Vec<Item>> {
    let handle = d
        .files
        .open_dir(dir.to_rel_path())
        .map_err(|e| d.map_io(e, dir))?;
    let mut items = Vec::new();
    for entry in handle.entries()? {
        let entry = entry?;
        let ft = entry.file_type()?;
        if !(ft.is_dir() || ft.is_file()) {
            continue;
        }
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let Ok(path) = dir.join(&name) else {
            continue;
        };
        let modified = entry
            .metadata()
            .ok()
            .and_then(|md| md.modified().ok())
            .map(cap_std::time::SystemTime::into_std);
        items.push(Item {
            path,
            zip_name: format!("{prefix}{name}"),
            kind: if ft.is_dir() {
                Kind::Folder
            } else {
                Kind::File
            },
            modified,
        });
    }
    items.sort_by(|a, b| a.zip_name.cmp(&b.zip_name));
    Ok(items)
}

fn zip_err(e: async_zip::error::ZipError) -> Error {
    match e {
        async_zip::error::ZipError::UpstreamReadError(io) => Error::Io(io),
        other => Error::Io(io::Error::other(other.to_string())),
    }
}

fn zip_date(t: Option<SystemTime>) -> ZipDateTime {
    let t = OffsetDateTime::from(t.unwrap_or(SystemTime::UNIX_EPOCH));
    // DOS timestamps start in 1980.
    let t = t.max(time::macros::datetime!(1980-01-01 0:00 UTC));
    ZipDateTimeBuilder::new()
        .year(t.year())
        .month(u32::from(u8::from(t.month())))
        .day(u32::from(t.day()))
        .hour(u32::from(t.hour()))
        .minute(u32::from(t.minute()))
        .second(u32::from(t.second()))
        .build()
}

async fn write_zip(
    dirs: Arc<UserDirs>,
    items: Vec<Item>,
    out: tokio::io::DuplexStream,
) -> Result<()> {
    let mut zip = ZipFileWriter::with_tokio(out);
    let mut stack: Vec<Item> = items.into_iter().rev().collect();
    while let Some(item) = stack.pop() {
        match item.kind {
            Kind::Folder => {
                let entry =
                    ZipEntryBuilder::new(format!("{}/", item.zip_name).into(), Compression::Stored)
                        .last_modification_date(zip_date(item.modified))
                        .unix_permissions(0o755);
                zip.write_entry_whole(entry, &[]).await.map_err(zip_err)?;
                let (d, path, prefix) = (
                    Arc::clone(&dirs),
                    item.path.clone(),
                    format!("{}/", item.zip_name),
                );
                let inner = blocking(move || children(&d, &path, &prefix)).await?;
                stack.extend(inner.into_iter().rev());
            }
            Kind::File => {
                let (d, path) = (Arc::clone(&dirs), item.path.clone());
                let file = blocking(move || {
                    let f = d
                        .files
                        .open(path.to_rel_path())
                        .map_err(|e| d.map_io(e, &path))?;
                    Ok(f.into_std())
                })
                .await?;
                let mut source = tokio::fs::File::from_std(file);
                let entry = ZipEntryBuilder::new(item.zip_name.into(), Compression::Stored)
                    .last_modification_date(zip_date(item.modified))
                    .unix_permissions(0o644);
                let mut sink = zip
                    .write_entry_stream(entry)
                    .await
                    .map_err(zip_err)?
                    .compat_write();
                tokio::io::copy(&mut source, &mut sink).await?;
                sink.into_inner().close().await.map_err(zip_err)?;
            }
        }
    }
    zip.close().await.map_err(zip_err)?;
    Ok(())
}

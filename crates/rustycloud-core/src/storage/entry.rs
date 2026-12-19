//! `Entry` (a file or folder as the API and WebDAV show it) and the one ETag function
//! (data-model.md Entry, research R1.4).

use cap_std::fs::{Metadata, MetadataExt};
use serde::Serialize;

use crate::clock::format_system_time;
use crate::storage::path::UserPath;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    File,
    Folder,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::File => "file",
            Kind::Folder => "folder",
        }
    }

    pub fn of(md: &Metadata) -> Self {
        if md.is_dir() {
            Kind::Folder
        } else {
            Kind::File
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub kind: Kind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    pub modified: String,
    pub etag: String,
    /// Owner listings only: at least one active share link on exactly this item (spec 008
    /// data-model.md Entry.shared). Absent everywhere else.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shared: Option<bool>,
}

impl Entry {
    /// Builds the entry for `path` from its (symlink-followed) metadata.
    pub fn from_metadata(path: &UserPath, md: &Metadata) -> Self {
        let kind = Kind::of(md);
        Self {
            name: path.name().unwrap_or("").to_string(),
            path: path.to_string(),
            kind,
            size: (kind == Kind::File).then(|| md.len()),
            modified: md
                .modified()
                .map(|t| format_system_time(t.into_std()))
                .unwrap_or_default(),
            etag: etag(md),
            shared: None,
        }
    }
}

/// `<ino hex>-<len hex>-<ctime ns hex>`: the ETag for both the web API and WebDAV.
///
/// Every rustycloud write renames a new file into place, so the inode changes. Clients cannot
/// set ctime (`X-OC-Mtime` only sets mtime), and edits made directly on disk change ctime too.
pub fn etag(md: &Metadata) -> String {
    let ctime_ns = i128::from(md.ctime()) * 1_000_000_000 + i128::from(md.ctime_nsec());
    format!("{:x}-{:x}-{:x}", md.ino(), md.len(), ctime_ns)
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, SystemTime};

    use cap_std::ambient_authority;
    use cap_std::fs::Dir;

    use super::*;

    fn dir() -> (tempfile::TempDir, Dir) {
        let t = tempfile::tempdir().unwrap();
        let d = Dir::open_ambient_dir(t.path(), ambient_authority()).unwrap();
        (t, d)
    }

    fn set_mtime(d: &Dir, name: &str, t: SystemTime) {
        let f = d
            .open_with(name, cap_std::fs::OpenOptions::new().write(true))
            .unwrap();
        f.into_std().set_modified(t).unwrap();
    }

    #[test]
    fn unchanged_file_keeps_its_etag() {
        let (_t, d) = dir();
        d.write("a.txt", b"hello").unwrap();
        assert_eq!(
            etag(&d.metadata("a.txt").unwrap()),
            etag(&d.metadata("a.txt").unwrap())
        );
    }

    #[test]
    fn replacing_by_rename_with_same_size_and_mtime_changes_etag() {
        let (_t, d) = dir();
        let mtime = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        d.write("a.txt", b"version-1").unwrap();
        set_mtime(&d, "a.txt", mtime);
        let before = etag(&d.metadata("a.txt").unwrap());
        // What a commit does: write a temp file, apply X-OC-Mtime, rename over the target.
        d.write("a.part", b"version-2").unwrap();
        set_mtime(&d, "a.part", mtime);
        d.rename("a.part", &d, "a.txt").unwrap();
        let md = d.metadata("a.txt").unwrap();
        assert_eq!(md.len(), 9);
        assert_eq!(md.modified().unwrap().into_std(), mtime);
        assert_ne!(before, etag(&md));
    }

    #[test]
    fn in_place_edit_on_disk_changes_etag() {
        let (_t, d) = dir();
        d.write("a.txt", b"aaaa").unwrap();
        let before = etag(&d.metadata("a.txt").unwrap());
        // ctime has coarse granularity on some filesystems.
        std::thread::sleep(Duration::from_millis(20));
        d.write("a.txt", b"bbbb").unwrap();
        assert_ne!(before, etag(&d.metadata("a.txt").unwrap()));
    }

    #[test]
    fn entry_fields() {
        let (_t, d) = dir();
        d.write("a b.txt", b"12345").unwrap();
        d.create_dir("sub").unwrap();
        let p = UserPath::parse("/a b.txt").unwrap();
        let e = Entry::from_metadata(&p, &d.metadata("a b.txt").unwrap());
        assert_eq!(e.name, "a b.txt");
        assert_eq!(e.path, "/a b.txt");
        assert_eq!(e.kind, Kind::File);
        assert_eq!(e.size, Some(5));
        assert!(e.modified.ends_with('Z'));
        let f = Entry::from_metadata(
            &UserPath::parse("/sub").unwrap(),
            &d.metadata("sub").unwrap(),
        );
        assert_eq!(f.kind, Kind::Folder);
        assert_eq!(f.size, None);
        let json = serde_json::to_value(&f).unwrap();
        assert!(json.get("size").is_none());
        assert_eq!(json["kind"], "folder");
    }
}

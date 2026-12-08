//! `UserPath`: a validated path inside one user's `files/` folder (research R3).
//!
//! It is the only path type the storage API accepts. A `UserPath` never contains empty, `.` or
//! `..` segments, `/` inside a segment, or NUL, and respects the length limits of
//! data-model.md Entry.name and Entry.path.

use std::fmt;
use std::path::PathBuf;

use percent_encoding::percent_decode_str;

/// Longest allowed name, in bytes (one path segment).
pub const MAX_NAME_BYTES: usize = 255;
/// Longest allowed path, in bytes.
pub const MAX_PATH_BYTES: usize = 4096;

/// Why a name or path was rejected. The message names the rule (spec edge case "Unusual file
/// names").
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum PathError {
    #[error("the path must start with '/'")]
    NotAbsolute,
    #[error("names must not be empty (the path contains '//')")]
    EmptySegment,
    #[error("names must not be '.' or '..'")]
    DotSegment,
    #[error("names must not contain a NUL character")]
    Nul,
    #[error("names must not contain '/'")]
    Slash,
    #[error("names must be at most 255 bytes long")]
    NameTooLong,
    #[error("paths must be at most 4096 bytes long")]
    PathTooLong,
    #[error("the path is not valid UTF-8 after percent-decoding")]
    NotUtf8,
}

/// A validated, normalized path relative to a user's root. The root has no segments.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct UserPath {
    segments: Vec<String>,
}

/// Checks one name against data-model.md Entry.name.
pub fn validate_name(name: &str) -> Result<(), PathError> {
    if name.is_empty() {
        return Err(PathError::EmptySegment);
    }
    if name == "." || name == ".." {
        return Err(PathError::DotSegment);
    }
    if name.contains('\0') {
        return Err(PathError::Nul);
    }
    if name.contains('/') {
        return Err(PathError::Slash);
    }
    if name.len() > MAX_NAME_BYTES {
        return Err(PathError::NameTooLong);
    }
    Ok(())
}

impl UserPath {
    pub fn root() -> Self {
        Self::default()
    }

    /// Parses a JSON path such as `/Photos/2026/beach day.jpg`. `/` is the root. One trailing
    /// slash is accepted.
    pub fn parse(s: &str) -> Result<Self, PathError> {
        if s.len() > MAX_PATH_BYTES {
            return Err(PathError::PathTooLong);
        }
        let rest = s.strip_prefix('/').ok_or(PathError::NotAbsolute)?;
        Self::from_segments(split_segments(rest).map(str::to_string))
    }

    /// Parses the percent-encoded tail of a URL, e.g. `Photos/beach%20day.jpg`. Each segment is
    /// decoded on its own, so `%2F` inside a segment is rejected instead of becoming a separator.
    /// An empty tail is the root.
    pub fn from_url_tail(raw: &str) -> Result<Self, PathError> {
        let rest = raw.strip_prefix('/').unwrap_or(raw);
        let segments = split_segments(rest)
            .map(|seg| {
                percent_decode_str(seg)
                    .decode_utf8()
                    .map(std::borrow::Cow::into_owned)
                    .map_err(|_| PathError::NotUtf8)
            })
            .collect::<Result<Vec<_>, _>>()?;
        Self::from_segments(segments)
    }

    fn from_segments(segments: impl IntoIterator<Item = String>) -> Result<Self, PathError> {
        let segments: Vec<String> = segments.into_iter().collect();
        let mut total = 0;
        for seg in &segments {
            validate_name(seg)?;
            total += seg.len() + 1;
        }
        if total > MAX_PATH_BYTES {
            return Err(PathError::PathTooLong);
        }
        Ok(Self { segments })
    }

    pub fn is_root(&self) -> bool {
        self.segments.is_empty()
    }

    /// The last segment, or `None` for the root.
    pub fn name(&self) -> Option<&str> {
        self.segments.last().map(String::as_str)
    }

    /// The parent folder, or `None` for the root.
    pub fn parent(&self) -> Option<UserPath> {
        if self.is_root() {
            return None;
        }
        Some(Self {
            segments: self.segments[..self.segments.len() - 1].to_vec(),
        })
    }

    /// This path with one more segment.
    pub fn join(&self, name: &str) -> Result<UserPath, PathError> {
        let mut segments = self.segments.clone();
        segments.push(name.to_string());
        Self::from_segments(segments)
    }

    /// A sibling with a different last segment.
    pub fn with_name(&self, name: &str) -> Result<UserPath, PathError> {
        self.parent().unwrap_or_default().join(name)
    }

    pub fn segments(&self) -> &[String] {
        &self.segments
    }

    /// Whether `self` is `other` or lies inside it.
    pub fn starts_with(&self, other: &UserPath) -> bool {
        self.segments.starts_with(&other.segments)
    }

    /// The relative filesystem path for cap-std (`.` for the root).
    pub fn to_rel_path(&self) -> PathBuf {
        if self.is_root() {
            return PathBuf::from(".");
        }
        self.segments.iter().collect()
    }
}

/// Splits on `/`, ignoring one trailing slash.
fn split_segments(rest: &str) -> impl Iterator<Item = &str> {
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let empty = rest.is_empty();
    rest.split('/').filter(move |_| !empty)
}

impl fmt::Display for UserPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.is_root() {
            return f.write_str("/");
        }
        for seg in &self.segments {
            write!(f, "/{seg}")?;
        }
        Ok(())
    }
}

/// `name (1).ext`, `name (2).ext`, ... for `keep_both` (data-model.md Entry.name). A name that
/// starts with a dot and has no other dot (`.bashrc`) has no extension.
pub fn numbered_name(name: &str, n: u32) -> String {
    let (stem, ext) = split_extension(name);
    format!("{stem} ({n}){ext}")
}

/// `name (restored).ext`, used when a trash restore finds its original path taken.
pub fn restored_name(name: &str) -> String {
    let (stem, ext) = split_extension(name);
    format!("{stem} (restored){ext}")
}

fn split_extension(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_json_paths() {
        assert!(UserPath::parse("/").unwrap().is_root());
        let p = UserPath::parse("/Photos/2026/beach day.jpg").unwrap();
        assert_eq!(p.segments(), ["Photos", "2026", "beach day.jpg"]);
        assert_eq!(p.to_string(), "/Photos/2026/beach day.jpg");
        assert_eq!(p.name(), Some("beach day.jpg"));
        assert_eq!(p.parent().unwrap().to_string(), "/Photos/2026");
        assert_eq!(p.to_rel_path(), PathBuf::from("Photos/2026/beach day.jpg"));
        assert_eq!(UserPath::parse("/a/").unwrap().to_string(), "/a");
        assert_eq!(UserPath::root().to_rel_path(), PathBuf::from("."));
    }

    #[test]
    fn rejects_traversal_and_bad_names() {
        assert_eq!(UserPath::parse("a"), Err(PathError::NotAbsolute));
        assert_eq!(UserPath::parse("/a/../b"), Err(PathError::DotSegment));
        assert_eq!(UserPath::parse("/.."), Err(PathError::DotSegment));
        assert_eq!(UserPath::parse("/./a"), Err(PathError::DotSegment));
        assert_eq!(UserPath::parse("/a//b"), Err(PathError::EmptySegment));
        assert_eq!(UserPath::parse("/a\0b"), Err(PathError::Nul));
        assert_eq!(
            UserPath::parse(&format!("/{}", "x".repeat(256))),
            Err(PathError::NameTooLong)
        );
        assert!(UserPath::parse(&format!("/{}", "x".repeat(255))).is_ok());
        let long = format!("/{}", vec!["y".repeat(200); 21].join("/"));
        assert_eq!(UserPath::parse(&long), Err(PathError::PathTooLong));
    }

    #[test]
    fn url_tails_decode_per_segment() {
        let p = UserPath::from_url_tail("Photos/beach%20day.jpg").unwrap();
        assert_eq!(p.to_string(), "/Photos/beach day.jpg");
        assert!(UserPath::from_url_tail("").unwrap().is_root());
        assert_eq!(
            UserPath::from_url_tail("%2e%2e/alice"),
            Err(PathError::DotSegment)
        );
        assert_eq!(
            UserPath::from_url_tail("%2E%2E"),
            Err(PathError::DotSegment)
        );
        assert_eq!(UserPath::from_url_tail("a%2f..%2fb"), Err(PathError::Slash));
        assert_eq!(UserPath::from_url_tail("a%00b"), Err(PathError::Nul));
        assert_eq!(UserPath::from_url_tail("%ff"), Err(PathError::NotUtf8));
        assert_eq!(
            UserPath::from_url_tail("a/../b"),
            Err(PathError::DotSegment)
        );
    }

    #[test]
    fn unicode_and_emoji_names_round_trip() {
        for name in [
            "Ünïcödé.txt",
            "写真.jpg",
            "🎉 party 🎈.png",
            "spaces  and\ttabs",
            "a\\b:c*?",
        ] {
            let p = UserPath::root().join(name).unwrap();
            assert_eq!(p.name(), Some(name));
            let encoded: String =
                percent_encoding::utf8_percent_encode(name, percent_encoding::NON_ALPHANUMERIC)
                    .to_string();
            assert_eq!(UserPath::from_url_tail(&encoded).unwrap(), p);
        }
        // 255 bytes made of 4-byte emoji is too long only past the byte limit.
        let emoji = "😀".repeat(63); // 252 bytes
        assert!(validate_name(&emoji).is_ok());
        assert_eq!(validate_name(&"😀".repeat(64)), Err(PathError::NameTooLong));
    }

    #[test]
    fn prefixes_and_names() {
        let a = UserPath::parse("/a").unwrap();
        let ab = UserPath::parse("/a/b").unwrap();
        let abc = UserPath::parse("/abc").unwrap();
        assert!(ab.starts_with(&a));
        assert!(a.starts_with(&a));
        assert!(!abc.starts_with(&a));
        assert!(a.starts_with(&UserPath::root()));
        assert_eq!(numbered_name("report.pdf", 1), "report (1).pdf");
        assert_eq!(numbered_name("archive.tar.gz", 2), "archive.tar (2).gz");
        assert_eq!(numbered_name(".bashrc", 1), ".bashrc (1)");
        assert_eq!(numbered_name("Folder", 3), "Folder (3)");
        assert_eq!(restored_name("notes.txt"), "notes (restored).txt");
        assert_eq!(ab.with_name("c").unwrap().to_string(), "/a/c");
    }
}

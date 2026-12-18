//! The frontend's files, embedded at build time by `build.rs` from
//! `web/dist`, which `check` builds before the component.

/// How an embedded body is encoded.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Encoding {
    /// The file's own bytes.
    Identity,
    /// The file's bytes, gzip-compressed.
    Gzip,
}

/// One embedded file.
#[derive(Debug, Clone, Copy)]
pub struct Asset {
    /// The URL path, starting with `/`.
    pub path: &'static str,
    /// The `Content-Type` it is served with.
    pub content_type: &'static str,
    /// The file's bytes as stored: see `encoding`.
    pub body: &'static [u8],
    /// How `body` is encoded.
    pub encoding: Encoding,
}

/// The embedded file at `path`, if the frontend has one.
#[must_use]
pub fn find(path: &str) -> Option<&'static Asset> {
    ASSETS.iter().find(|asset| asset.path == path)
}

include!(concat!(env!("OUT_DIR"), "/assets.rs"));

#[cfg(test)]
mod tests {
    use super::{ASSETS, find};

    #[test]
    fn every_asset_is_found_by_its_path() {
        for asset in ASSETS {
            assert!(asset.path.starts_with('/'), "{} is a URL path", asset.path);
            assert!(find(asset.path).is_some(), "{} is found", asset.path);
        }
        assert!(find("/no-such-file").is_none(), "an unknown path is none");
    }
}

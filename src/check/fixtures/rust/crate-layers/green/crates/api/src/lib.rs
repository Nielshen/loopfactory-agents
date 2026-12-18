#![forbid(unsafe_code, missing_debug_implementations)]
//! The request and response types.

/// A note.
#[derive(Debug)]
pub struct Note {
    /// Its title.
    pub title: String,
}

//! The request and response types, without the forbid: deny can be
//! lifted by an `allow` further down, forbid cannot.
#![deny(unsafe_code)]
#![cfg_attr(not(test), forbid(unsafe_code))]

/// A note.
pub struct Note {
    /// Its title.
    pub title: String,
}

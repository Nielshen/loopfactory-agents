//! The app. The host is in `host.rs`, which uses wasmcloud::nats and
//! wit_bindgen::generate!( for it; comments do not count.
/* Nor do block comments: wasmcloud:nats/core. */
#[cfg(target_arch = "wasm32")]
mod host;

/// A string that only looks like a comment start hides nothing after it.
pub const URL: &str = "https://example.com/a";

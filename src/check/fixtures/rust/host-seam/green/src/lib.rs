//! The app. The host is in `host.rs`, which uses wasmcloud::nats and
//! wit_bindgen::generate!( for it; comments do not count.
/* Nor do block comments: wasmcloud:nats/core. */
#[cfg(target_arch = "wasm32")]
mod host;

/// A string that only looks like a comment start hides nothing after it.
pub const URL: &str = "https://example.com/a";

/// A binding named `wasmcloud` with a type, and a macro whose name ends in
/// generate, are no host bindings.
pub fn wrap(wasmcloud: u8) -> u8 {
    regenerate!(wasmcloud)
}

//! The host: the only module with the bindings.
mod bindings {
    wit_bindgen::generate!({ world: "app", path: "wit" });
}

use bindings::wasmcloud::nats::core;

//! The host traits and their fakes. The app reaches the host only through
//! these traits; the component implements them in `host.rs`, and native
//! tests use the fakes. It depends on no other crate of the app.

#![forbid(unsafe_code)]

/// The clock the app reads.
pub trait Clock {
    /// Milliseconds since the Unix epoch.
    fn now_ms(&self) -> u64;
}

/// A clock that always tells the same time: the fake of [`Clock`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FixedClock(pub u64);

impl Clock for FixedClock {
    fn now_ms(&self) -> u64 {
        self.0
    }
}

#[cfg(test)]
mod tests {
    use super::{Clock as _, FixedClock};

    #[test]
    fn the_fake_tells_its_time() {
        assert_eq!(FixedClock(42).now_ms(), 42, "the fixed time");
    }
}

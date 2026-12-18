//! A name the rule cannot read.
pub const OTHER_SUBJECT: &str = concat!("greeter", ".greet");
/// Pairs are no names.
pub const PAIR_HOSTS: &[(&str, u16)] = &[("evil.example.net", 443)];

mod a {
    pub const PREFIX: &str = "notes";
}

mod b {
    pub const PREFIX: &str = "drafts";
    /// Two constants of that name in this file: which one is meant is not read.
    pub const X_BUCKET: &str = PREFIX;
}

//! Names app.toml does not have.
pub const AUDIT_STREAM: &str = "audit";
pub const BILLING_SUBJECT: &str = "billing.invoice.create";
pub const PAY_HOST: &str = "pay.example.net";
pub const DEEP_HOSTS: &[&str] = &["a.b.example.org:8443"];
pub const INSIGHT_CAPABILITY: &str = "insight";
/// One variant of an enum, read through as_str.
pub const LOG_STREAM: Stream = Stream::Audit;
/// A type alias of &str.
pub const EVIL_HOST: Name = "evil.example.net";

type Name = &'static str;

pub enum Stream {
    Audit,
}

impl Stream {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Audit => "audit-log",
        }
    }
}

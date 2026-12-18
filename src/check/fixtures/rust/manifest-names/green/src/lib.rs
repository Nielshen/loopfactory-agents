//! The app's names, as constants.
pub mod platform;

/// The notes bucket.
pub const NOTES_BUCKET: &str = "notes";
/// Another app's subject.
pub const GREETER_SUBJECT: &str = "greeter.greet";
/// An outgoing host; the port is the default.
pub const API_HOST: &str = "api.example.com";
/// Hosts under a wildcard entry, on its port.
pub const MIRROR_HOSTS: [&str; 2] = ["eu.example.org:8443", r"us.example.org:8443"];
/// Where the app is served.
pub const PUBLIC_HOST: &str = "app.example.com";
/// A capability's subject is granted with the capability.
pub const SESSION_SUBJECT: &str = "lf.cap.identity.v1.session.get";
// Commented out, so not a name: const OLD_BUCKET: &str = "old";

/// Numbers and options are no names, whatever their constant is called.
pub const MAX_STREAMS: usize = 8;
/// No host by default.
pub const DEFAULT_HOSTS: Option<&str> = None;
/// The same name as in `platform`; this file's one counts.
const PREFIX: &str = "greeter.greet";
/// Read through the constant of this file.
pub const ALSO_SUBJECT: &str = PREFIX;

#[cfg(test)]
mod tests {
    // Test names stay out.
    const SCRATCH_BUCKET: &str = "scratch";
}

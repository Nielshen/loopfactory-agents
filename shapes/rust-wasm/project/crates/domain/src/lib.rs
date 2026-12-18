//! The app's rules and types: pure, with no I/O and no host. The component
//! and `api` build on it; it depends on no other crate of the app.

#![forbid(unsafe_code)]

/// The greeting for `name`: the domain's first rule.
#[must_use]
pub fn greeting(name: &str) -> String {
    format!("Hello, {name}")
}

#[cfg(test)]
mod tests {
    use super::greeting;

    #[test]
    fn greets_by_name() {
        assert_eq!(
            greeting("Ada"),
            "Hello, Ada",
            "the name follows the greeting"
        );
    }
}

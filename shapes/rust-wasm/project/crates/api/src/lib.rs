//! The request and response types of the app's HTTP API. It builds on
//! `domain` and never names the host or the HTTP frame.

#![forbid(unsafe_code)]

/// The body of the greeting the app answers with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Greeting {
    /// The text to show.
    pub text: String,
}

impl Greeting {
    /// The greeting for `name`, by the domain's rule.
    #[must_use]
    pub fn for_name(name: &str) -> Self {
        Self {
            text: domain::greeting(name),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Greeting;

    #[test]
    fn carries_the_domain_greeting() {
        assert_eq!(
            Greeting::for_name("Ada").text,
            "Hello, Ada",
            "the text is the domain's greeting"
        );
    }
}

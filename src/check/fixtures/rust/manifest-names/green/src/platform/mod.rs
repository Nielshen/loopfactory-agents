//! The platform capabilities, as an enum.
use self::wire::Capability;

/// The capabilities, in the order of app.toml.
pub const CAPABILITIES: [Capability; 2] = wire::Capability::ALL;

pub mod wire {
    #[derive(Debug, Clone, Copy)]
    pub enum Capability {
        Identity,
        Delivery,
    }

    impl Capability {
        pub const ALL: [Self; 2] = [Self::Identity, Self::Delivery];

        pub const fn as_str(self) -> &'static str {
            match self {
                Self::Identity => "identity",
                Self::Delivery => "delivery",
            }
        }
    }
}

//! Stand-ins for tests (cargo feature `testing`): no Cloudflare, no network
//! beyond this computer, no sound device.
//!
//! - [`SfuCore`] / [`StandInSfu`]: an SFU shaped like Cloudflare Realtime SFU,
//!   without input or output (for simulations) or on a real UDP socket.
//! - [`Switchboard`]: the signalling the relay does for a 1-to-1 call.
//! - [`fake_realtime`]: Cloudflare's Realtime HTTP API in front of a
//!   [`StandInSfu`], for the real-app tests (the `fake-realtime` program).

pub mod fake_realtime;
mod sfu;
mod switchboard;

pub use sfu::{ApiError, SfuCore, StandInSfu};
pub use switchboard::Switchboard;

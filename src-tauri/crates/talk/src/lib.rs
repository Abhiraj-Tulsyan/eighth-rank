//! 8th Rank's voice channel (docs/voice-channel-plan.md, §4.2).
//!
//! One [`Channel`] is one person's side of a call through a WebRTC SFU
//! (Cloudflare Realtime): it publishes the microphone as one Opus track and
//! plays the friend's track, which the SFU offers on the same peer
//! connection. Every Opus frame is encrypted end to end with SFrame
//! (RFC 9605) under keys the owner gives, so the SFU (and whoever carries the
//! signalling) can never hear the call.
//!
//! The crate knows nothing about chess, games, rooms or the relay: its owner
//! carries [`SignalOut`] to the signalling server and feeds back what it
//! answers as [`SignalIn`].
//!
//! - [`core`]: the protocol without input or output (str0m, SFrame, Opus,
//!   jitter buffer, levels); tests drive it with any clock.
//! - [`channel`]: the thread that owns the UDP socket, the core and the audio.
//! - [`audio`]: the [`AudioIo`] the channel reads and plays, and a test one.
//! - [`devices`]: the computer's microphones and speakers (cpal).
//!
//! **Reconnecting** (docs/voice-channel-plan.md §4.6): a connection that was
//! up and goes quiet (nothing from the server for [`JoinOptions::lost_after`],
//! or ICE says it is gone) is told as [`ChannelState::Reconnecting`]. The
//! owner decides when to try again ([`Channel::replace`]): a new socket on
//! this computer's address now, a new peer connection and a new publish offer
//! ([`SignalOut::Replace`]); the server makes a new session of it and offers
//! the friend's track again. The SFrame counters and keys go on, so nothing
//! is ever sealed twice under one key.
//!
//! **Devices**: the microphone and speaker are chosen by id ([`devices`]) and
//! can be switched while the call goes on ([`Channel::set_device`]). One that
//! is not there, or stops working, is replaced by the system's default and
//! told ([`Event::Device`]).

pub mod audio;
pub mod channel;
pub(crate) mod codec;
pub(crate) mod core;
pub mod devices;
pub(crate) mod e2ee;
pub mod echo;
pub(crate) mod jitter;
pub(crate) mod level;
pub(crate) mod net;
pub(crate) mod sdp;
#[cfg(any(test, feature = "testing"))]
pub mod testing;

#[cfg(test)]
mod call_tests;
#[cfg(test)]
mod fake_realtime_tests;
#[cfg(test)]
mod sim_tests;

pub use audio::{AudioIo, OpenError, TestAudio, Which};
pub use channel::{Channel, ChannelHandle, JoinOptions, LOCALHOST};
pub use devices::{Device, Devices, devices};

/// Every sample inside the crate is mono at this rate.
pub const SAMPLE_RATE: u32 = 48_000;
/// One frame: 20 ms.
pub const FRAME: usize = 960;

/// The SFrame base keys of one call (32 bytes each), from the owner.
#[derive(Clone)]
pub struct ChannelKeys {
    /// Our frames are sealed with this.
    pub send: [u8; 32],
    /// The friend's frames open with this.
    pub receive: [u8; 32],
}

impl std::fmt::Debug for ChannelKeys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ChannelKeys(..)")
    }
}

/// How to join.
#[derive(Clone, Debug)]
pub struct ChannelConfig {
    /// The SFrame key id of our frames (0 or 1); the friend's is `1 - me`.
    pub me: u8,
    pub keys: ChannelKeys,
    /// A microphone by id ([`devices`]); None: the system's default.
    pub input: Option<String>,
    /// A speaker by id; None: the system's default.
    pub output: Option<String>,
}

/// What the owner carries to the signalling server.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SignalOut {
    /// Our first offer: the microphone's track (sent once, soon after joining).
    Publish { offer: String },
    /// Our answer to an offer from the server (the friend's track).
    Answer { sdp: String },
    /// After [`Channel::replace`]: a new peer connection's publish offer,
    /// for a new session that replaces the lost one (answered with
    /// [`SignalIn::Answer`]; the friend's track is offered again).
    Replace { offer: String },
}

/// What the signalling server said.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SignalIn {
    /// The server's answer to [`SignalOut::Publish`].
    Answer { sdp: String },
    /// The server offers a track to hear (answered with [`SignalOut::Answer`]).
    Offer { sdp: String },
}

/// Whose sound a [`Event::Level`] measures.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Who {
    Me,
    Friend,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChannelState {
    Connecting,
    /// ICE and DTLS are up: our track is going out.
    Connected,
    /// It was connected and is lost (nothing came from the server for a
    /// while, or ICE failed): waiting for [`Channel::replace`]. Back to
    /// `Connected` when it comes back by itself or a replacement connects.
    Reconnecting,
    Closed,
}

/// Why a device other than the one asked for is used: the system's default
/// took its place.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fallback {
    /// The device asked for is not on this computer now (or would not open).
    Missing,
    /// The device in use stopped working (unplugged, taken away).
    Lost,
}

/// What the channel tells its owner (from the channel's thread).
#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    State(ChannelState),
    /// About 10 a second for each side: `level` 0.0–1.0 for a meter, and
    /// whether that side is speaking (with a short hangover).
    Level {
        who: Who,
        level: f32,
        speaking: bool,
    },
    /// The friend's audio started arriving, or stopped (nothing for 3 s).
    Hearing {
        ok: bool,
    },
    /// The system's default microphone or speaker is used instead of the
    /// one asked for (the call goes on).
    Device {
        which: Which,
        why: Fallback,
    },
    Error(ChannelError),
}

#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum ChannelError {
    #[error("no microphone was found")]
    NoMicrophone,
    #[error("no speaker was found")]
    NoSpeaker,
    #[error("the microphone or speaker stopped working")]
    DeviceLost,
    /// ICE/DTLS did not come up in time (UDP blocked; there is no TURN yet).
    #[error("voice could not connect from this network")]
    CannotConnect,
    /// The SDP from the server could not be used.
    #[error("the voice server's answer could not be used: {0}")]
    BadSignal(String),
    #[error("voice failed: {0}")]
    Internal(String),
}

/// Counters of one channel (no addresses, no content).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Stats {
    /// Opus frames sent (after SFrame) and their bytes.
    pub packets_sent: u64,
    pub bytes_sent: u64,
    /// Frames received from the friend and their bytes (before decryption).
    pub packets_received: u64,
    pub bytes_received: u64,
    /// Frames that did not decrypt (wrong key, tampering): never played.
    pub decrypt_failures: u64,
    /// 20 ms frames played from the friend's audio, and how many of them
    /// were concealed (lost or late).
    pub frames_played: u64,
    pub frames_concealed: u64,
    /// Frames that came after their time to play had passed.
    pub late: u64,
    /// Frames whose SFrame counter had already been opened: not played again.
    pub replayed: u64,
    /// The jitter buffer's delay now (ms).
    pub delay_ms: u32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_never_show_in_debug_output() {
        let cfg = ChannelConfig {
            me: 0,
            keys: ChannelKeys {
                send: [0xAB; 32],
                receive: [0xCD; 32],
            },
            input: None,
            output: None,
        };
        let text = format!("{cfg:?}");
        assert!(text.contains("ChannelKeys(..)"), "{text}");
        assert!(!text.contains("171") && !text.contains("205"), "{text}");
        assert_eq!(
            ChannelError::CannotConnect.to_string(),
            "voice could not connect from this network"
        );
    }
}

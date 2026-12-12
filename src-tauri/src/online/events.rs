//! What the window gets and gives (docs/online-bindings.md). These types are
//! generated into `src/lib/bindings.ts`; the doc shows them as TypeScript.

use serde::{Deserialize, Serialize};

use super::Role;
use super::message::{Color, GameSetup, OnlineMessage, TimeControl};

/// The creator's colour choice.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum ColorChoice {
    White,
    Black,
    Random,
}

/// What the creator chose on the Create screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OnlineSetup {
    pub time_control: TimeControl,
    pub color: ColorChoice,
}

/// Where a sent message went.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SentMessage {
    pub game: u32,
    pub seq: u64,
}

/// A game that can be returned to after a restart.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedOnline {
    pub role: Role,
    pub game: u32,
    pub setup: GameSetup,
    pub you: Color,
    pub started_at: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum WaitingReason {
    New,
    WrongCode,
    FriendLeft,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum ConnectionState {
    Connecting,
    Connected,
    Reconnecting,
}

/// One message in a game's ordered log.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OnlineLogEntry {
    pub mine: bool,
    pub seq: u64,
    pub stamp: Option<u64>,
    pub delivered: bool,
    pub message: OnlineMessage,
}

/// Why online play in this room is over.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OnlineEnd {
    Left,
    FriendLeft,
    CodeExpired,
    WrongCode,
    NotFound,
    Busy,
    AlreadyStarted,
    CreatorAway,
    ConnectionLost,
    /// The relay could not be reached (three tries) before the game began.
    Unreachable,
    Full {
        #[serde(rename = "opensAt")]
        opens_at: u64,
        now: u64,
    },
    UpdateNeeded,
    /// The code's room was made by an app of an older protocol: the friend must update.
    FriendUpdateNeeded,
    RateLimited,
    RelayError,
    Replaced,
    CannotResume,
    RoomExpired,
    ProtocolError {
        detail: String,
    },
}

/// A position as a `sync` states it: the moves played and the board's fingerprint.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BoardAt {
    pub plies: u32,
    /// 16 hex digits (`message::BOARD_LEN` bytes).
    pub board: String,
}

/// Everything Rust tells the window about online play.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum OnlineEvent {
    Waiting {
        code: String,
        #[serde(rename = "expiresAt")]
        expires_at: u64,
        reason: WaitingReason,
    },
    Joining,
    Invitation {
        setup: GameSetup,
        you: Color,
    },
    Started {
        game: u32,
        role: Role,
        you: Color,
        setup: GameSetup,
        /// Relay ms when the room's first game started (the same on both
        /// apps; keys the Games row).
        #[serde(rename = "startedAt")]
        started_at: u64,
    },
    Log {
        game: u32,
        entries: Vec<OnlineLogEntry>,
        settled: bool,
        horizon: Option<u64>,
        /// The friend's position in its latest `sync` of this game (protocol
        /// 2): the window compares it with its own board after as many moves.
        #[serde(rename = "friendBoard")]
        friend_board: Option<BoardAt>,
    },
    Connection {
        state: ConnectionState,
        #[serde(rename = "retryAt")]
        retry_at: Option<u64>,
        /// The median round trip to the relay (send to receipt) over the
        /// last 32 frames, for "Connected · 120 ms".
        #[serde(rename = "latencyMs")]
        latency_ms: Option<u64>,
    },
    Friend {
        here: bool,
        /// The relay says the friend's app is connected, but nothing has come
        /// from it for 45 s: it seems lost (a sleeping laptop, a dead line).
        lost: bool,
        since: u64,
    },
    /// Relay time ≈ the window's `Date.now()` + `offsetMs`; `rttMs`: the round
    /// trip now; `upMs`: how long a message takes to reach the relay now
    /// (docs/online-play.md §6).
    Clock {
        #[serde(rename = "offsetMs")]
        offset_ms: i64,
        #[serde(rename = "rttMs")]
        rtt_ms: u64,
        #[serde(rename = "upMs")]
        up_ms: u64,
    },
    Ended {
        reason: OnlineEnd,
    },
    /// Chat's consent: whether chat can ask, where it is (idle, inviting,
    /// invited, open) and the last notice (chat.rs). Sent when any of it changes.
    Chat {
        chat: super::chat::ChatView,
    },
    /// The voice call: whether Talk can be offered, where the call is, mute
    /// states and the last notice (call.rs). Sent when any of it changes.
    Call {
        call: super::call::CallView,
    },
    /// About 10 a second for each side during a call: a level 0–100 for the
    /// meter, and whether that side is speaking.
    CallLevel {
        me: bool,
        level: u8,
        speaking: bool,
    },
    /// During a call, the system's default microphone or speaker took the
    /// chosen one's place (not there when the call started, or stopped
    /// working): the call goes on.
    CallDevice {
        notice: super::media::DeviceNotice,
    },
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The JSON the window gets is what docs/online-bindings.md shows.
    #[test]
    fn events_are_the_json_the_bindings_doc_shows() {
        let setup = GameSetup {
            time_control: TimeControl {
                minutes: 5,
                increment: 3,
            },
            creator_color: Color::White,
        };
        let cases = [
            (
                OnlineEvent::Waiting {
                    code: "7KQ2-M9XA-3FD8".into(),
                    expires_at: 9,
                    reason: WaitingReason::WrongCode,
                },
                json!({"type":"waiting","code":"7KQ2-M9XA-3FD8","expiresAt":9,"reason":"wrongCode"}),
            ),
            (OnlineEvent::Joining, json!({"type":"joining"})),
            (
                OnlineEvent::Invitation {
                    setup,
                    you: Color::Black,
                },
                json!({"type":"invitation","setup":{"timeControl":{"minutes":5,"increment":3},"creatorColor":"white"},"you":"black"}),
            ),
            (
                OnlineEvent::Started {
                    game: 2,
                    role: Role::Joiner,
                    you: Color::White,
                    setup,
                    started_at: 77,
                },
                json!({"type":"started","game":2,"role":"joiner","you":"white","setup":{"timeControl":{"minutes":5,"increment":3},"creatorColor":"white"},"startedAt":77}),
            ),
            (
                OnlineEvent::Log {
                    game: 1,
                    entries: vec![OnlineLogEntry {
                        mine: true,
                        seq: 3,
                        stamp: None,
                        delivered: false,
                        message: OnlineMessage::Move {
                            ply: 0,
                            uci: "e2e4".into(),
                            think_ms: 800,
                            board: crate::online::message::TEST_BOARD.into(),
                        },
                    }],
                    settled: false,
                    horizon: Some(5),
                    friend_board: Some(BoardAt {
                        plies: 0,
                        board: "05bd4852088c5cfd".into(),
                    }),
                },
                json!({"type":"log","game":1,"entries":[{"mine":true,"seq":3,"stamp":null,"delivered":false,"message":{"type":"move","ply":0,"uci":"e2e4","thinkMs":800,"board":"0123456789abcdef"}}],"settled":false,"horizon":5,"friendBoard":{"plies":0,"board":"05bd4852088c5cfd"}}),
            ),
            (
                OnlineEvent::Log {
                    game: 2,
                    entries: vec![OnlineLogEntry {
                        mine: false,
                        seq: 4,
                        stamp: Some(1_765_400_000_123),
                        delivered: true,
                        message: OnlineMessage::Chat {
                            text: "<b>gg</b> 👋".into(),
                        },
                    }],
                    settled: true,
                    horizon: None,
                    friend_board: None,
                },
                json!({"type":"log","game":2,"entries":[{"mine":false,"seq":4,"stamp":1_765_400_000_123u64,"delivered":true,"message":{"type":"chat","text":"<b>gg</b> 👋"}}],"settled":true,"horizon":null,"friendBoard":null}),
            ),
            (
                OnlineEvent::Connection {
                    state: ConnectionState::Reconnecting,
                    retry_at: Some(4),
                    latency_ms: Some(120),
                },
                json!({"type":"connection","state":"reconnecting","retryAt":4,"latencyMs":120}),
            ),
            (
                OnlineEvent::Friend {
                    here: true,
                    lost: true,
                    since: 7,
                },
                json!({"type":"friend","here":true,"lost":true,"since":7}),
            ),
            (
                OnlineEvent::Clock {
                    offset_ms: -12,
                    rtt_ms: 80,
                    up_ms: 30,
                },
                json!({"type":"clock","offsetMs":-12,"rttMs":80,"upMs":30}),
            ),
            (
                OnlineEvent::Ended {
                    reason: OnlineEnd::Full {
                        opens_at: 10,
                        now: 3,
                    },
                },
                json!({"type":"ended","reason":{"kind":"full","opensAt":10,"now":3}}),
            ),
            (
                OnlineEvent::Ended {
                    reason: OnlineEnd::ProtocolError { detail: "x".into() },
                },
                json!({"type":"ended","reason":{"kind":"protocolError","detail":"x"}}),
            ),
            (
                OnlineEvent::Ended {
                    reason: OnlineEnd::AlreadyStarted,
                },
                json!({"type":"ended","reason":{"kind":"alreadyStarted"}}),
            ),
            (
                OnlineEvent::Chat {
                    chat: crate::online::chat::ChatView {
                        available: crate::online::chat::ChatAvailability::Yes,
                        phase: crate::online::chat::ChatPhase::Invited,
                        notice: Some(crate::online::chat::ChatNotice::NoAnswer),
                    },
                },
                json!({"type":"chat","chat":{"available":"yes","phase":"invited","notice":"noAnswer"}}),
            ),
            (
                OnlineEvent::Chat {
                    chat: crate::online::chat::ChatView {
                        available: crate::online::chat::ChatAvailability::FriendOld,
                        phase: crate::online::chat::ChatPhase::Open,
                        notice: None,
                    },
                },
                json!({"type":"chat","chat":{"available":"friendOld","phase":"open","notice":null}}),
            ),
            (
                OnlineEvent::Call {
                    call: crate::online::call::CallView {
                        available: crate::online::call::CallAvailability::Yes,
                        phase: crate::online::call::CallPhase::InCall,
                        muted: true,
                        friend_muted: false,
                        hearing: true,
                        not_arriving: false,
                        notice: Some(crate::online::call::CallNotice::NotThisMonth),
                    },
                },
                json!({"type":"call","call":{"available":"yes","phase":"inCall","muted":true,"friendMuted":false,"hearing":true,"notArriving":false,"notice":"notThisMonth"}}),
            ),
            (
                OnlineEvent::Call {
                    call: crate::online::call::CallView {
                        available: crate::online::call::CallAvailability::Yes,
                        phase: crate::online::call::CallPhase::Reconnecting,
                        muted: false,
                        friend_muted: false,
                        hearing: false,
                        not_arriving: false,
                        notice: None,
                    },
                },
                json!({"type":"call","call":{"available":"yes","phase":"reconnecting","muted":false,"friendMuted":false,"hearing":false,"notArriving":false,"notice":null}}),
            ),
            (
                OnlineEvent::CallDevice {
                    notice: crate::online::media::DeviceNotice {
                        kind: crate::online::media::DeviceKind::Microphone,
                        why: crate::online::media::DeviceFallback::Missing,
                    },
                },
                json!({"type":"callDevice","notice":{"kind":"microphone","why":"missing"}}),
            ),
            (
                OnlineEvent::CallLevel {
                    me: false,
                    level: 42,
                    speaking: true,
                },
                json!({"type":"callLevel","me":false,"level":42,"speaking":true}),
            ),
            (
                OnlineEvent::Ended {
                    reason: OnlineEnd::Unreachable,
                },
                json!({"type":"ended","reason":{"kind":"unreachable"}}),
            ),
        ];
        for (event, want) in cases {
            assert_eq!(serde_json::to_value(&event).unwrap(), want);
            let back: OnlineEvent = serde_json::from_value(want).unwrap();
            assert_eq!(back, event);
        }
    }

    #[test]
    fn inputs_are_the_json_the_bindings_doc_shows() {
        let setup: OnlineSetup = serde_json::from_value(
            json!({"timeControl":{"minutes":10,"increment":5},"color":"random"}),
        )
        .unwrap();
        assert_eq!(setup.color, ColorChoice::Random);
        assert_eq!(
            serde_json::to_value(SentMessage { game: 1, seq: 4 }).unwrap(),
            json!({"game":1,"seq":4})
        );
        assert_eq!(
            serde_json::to_value(SavedOnline {
                role: Role::Creator,
                game: 3,
                setup: GameSetup {
                    time_control: TimeControl {
                        minutes: 3,
                        increment: 2
                    },
                    creator_color: Color::Black
                },
                you: Color::White,
                started_at: 11,
            })
            .unwrap(),
            json!({"role":"creator","game":3,"setup":{"timeControl":{"minutes":3,"increment":2},"creatorColor":"black"},"you":"white","startedAt":11})
        );
    }
}

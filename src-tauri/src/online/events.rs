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

/// Names one online game on this computer: 128 random bits, as 32 lowercase
/// hex digits (docs/online-multi-game-plan.md §5.1). Made by Rust at Create
/// or Join; it names the game's file and keys every
/// map. Never sent to the relay or the friend, never in a report; not a
/// secret, and not the room (rooms are freed and come back; an id never does).
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, specta::Type)]
#[serde(try_from = "String", into = "String")]
#[specta(transparent)]
pub struct GameId(String);

impl GameId {
    /// A new id from the operating system's random numbers.
    pub fn random() -> GameId {
        let mut b = [0u8; 16];
        getrandom::fill(&mut b).expect("the operating system's random numbers");
        GameId::from_bytes(b)
    }

    pub fn from_bytes(b: [u8; 16]) -> GameId {
        GameId(b.iter().map(|x| format!("{x:02x}")).collect())
    }

    /// An id as the window or a file name gives it: exactly 32 lowercase hex digits.
    pub fn parse(text: &str) -> Option<GameId> {
        (text.len() == 32
            && text
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)))
        .then(|| GameId(text.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for GameId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "GameId({})", self.0)
    }
}

impl std::fmt::Display for GameId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl TryFrom<String> for GameId {
    type Error = String;
    fn try_from(text: String) -> Result<GameId, String> {
        GameId::parse(&text).ok_or_else(|| "a game id is 32 lowercase hex digits".to_owned())
    }
}

impl From<GameId> for String {
    fn from(id: GameId) -> String {
        id.0
    }
}

/// Every event Rust sends the window about online play: which game (its id),
/// which life of that game's task (1, then 2 after it was restarted from its
/// file), and the event. The window applies an event only to the game of its
/// id, and drops one of an older life than the game's (the "join reference"
/// of Phoenix channels).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GameEvent {
    pub game: GameId,
    pub life: u32,
    pub event: OnlineEvent,
}

/// One online game on this computer, for the window's list (`online_games`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OnlineGameInfo {
    pub id: GameId,
    /// The name only this computer knows (the code's first group unless renamed).
    pub name: String,
    /// Its task runs (connected or reconnecting by itself); otherwise it is
    /// kept on disk to return to (stopped after a problem, or after the relay's).
    pub running: bool,
    /// It ended while no window had its events (the friend left, its room
    /// expired): its end waits for the window ([`online_resume`] sends it).
    pub over: bool,
    /// What a saved game holds, or held last for one that is over (None for
    /// a code still waiting for its friend, and for a game that was left).
    pub saved: Option<SavedOnline>,
    pub life: u32,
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
    /// The current game's own id, as its `started` event gives it.
    pub online_game_id: String,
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
    RateLimited,
    RelayError,
    Replaced,
    CannotResume,
    RoomExpired,
    ProtocolError {
        detail: String,
    },
    /// This game's task failed (a bug in 8th Rank) more often than it may be
    /// restarted (3 times in 10 minutes): it stopped, the other games go on,
    /// and it stays saved to return to later.
    Stopped,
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
    /// The friend's name as its player chose it, cleaned (message.rs
    /// `clean_name`), each time it changes; null when it sent none or took it
    /// back. Only an app whose `hello` takes names sends one (0.8.4).
    FriendName {
        name: Option<String>,
    },
    Started {
        game: u32,
        role: Role,
        you: Color,
        setup: GameSetup,
        /// Relay ms when the room's first game started (the same on both
        /// apps).
        #[serde(rename = "startedAt")]
        started_at: u64,
        /// This game's own id, the same on both apps (`RoomKeys::online_game_id`):
        /// its Games row is saved under it.
        #[serde(rename = "onlineGameId")]
        online_game_id: String,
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
                OnlineEvent::FriendName {
                    name: Some("Asha".into()),
                },
                json!({"type":"friendName","name":"Asha"}),
            ),
            (
                OnlineEvent::FriendName { name: None },
                json!({"type":"friendName","name":null}),
            ),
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
                    online_game_id: "9f86d081884c7d659a2feaa0c55ad015".into(),
                },
                json!({"type":"started","game":2,"role":"joiner","you":"white","setup":{"timeControl":{"minutes":5,"increment":3},"creatorColor":"white"},"startedAt":77,"onlineGameId":"9f86d081884c7d659a2feaa0c55ad015"}),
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
                        paused: true,
                        friend_paused: false,
                        hearing: true,
                        not_arriving: false,
                        notice: Some(crate::online::call::CallNotice::NotThisMonth),
                    },
                },
                json!({"type":"call","call":{"available":"yes","phase":"inCall","paused":true,"friendPaused":false,"hearing":true,"notArriving":false,"notice":"notThisMonth"}}),
            ),
            (
                OnlineEvent::Call {
                    call: crate::online::call::CallView {
                        available: crate::online::call::CallAvailability::Yes,
                        phase: crate::online::call::CallPhase::Reconnecting,
                        paused: false,
                        friend_paused: false,
                        hearing: false,
                        not_arriving: false,
                        notice: None,
                    },
                },
                json!({"type":"call","call":{"available":"yes","phase":"reconnecting","paused":false,"friendPaused":false,"hearing":false,"notArriving":false,"notice":null}}),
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
                online_game_id: "9f86d081884c7d659a2feaa0c55ad015".into(),
            })
            .unwrap(),
            json!({"role":"creator","game":3,"setup":{"timeControl":{"minutes":3,"increment":2},"creatorColor":"black"},"you":"white","startedAt":11,"onlineGameId":"9f86d081884c7d659a2feaa0c55ad015"})
        );
    }
}

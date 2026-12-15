//! The connection diary: the last [`DIARY_LEN`] things that happened to the
//! connection, for "Copy diagnostics" and for error reports.
//!
//! Every event is a fixed label with numbers (sequence numbers, close codes,
//! milliseconds). There is no field that could hold a move, a chat message's
//! words, the game code, a key, a ticket, a receipt's MAC or an address: the
//! types below have no free text, and a test plays long games and scans the
//! diary for them. A chat frame is noted only as `kind=chat`.
//! Times are milliseconds since the session began on this computer.

use std::collections::VecDeque;

use serde::{Deserialize, Serialize};

/// How many events are kept.
pub const DIARY_LEN: usize = 200;

/// Why a frame went out again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum ResendWhy {
    /// After a reconnect.
    Reconnect,
    /// The friend's app came back.
    FriendBack,
    /// No acknowledgement within 35 s.
    NoAck,
    /// The friend's app reported a gap.
    Gap,
    /// The relay dropped it for the rate.
    Rate,
}

/// One thing that happened. Labels and numbers only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum DiaryEvent {
    Connecting {
        endpoint: Endpoint,
    },
    Connected,
    /// The connection closed: the relay's close code, or none (lost, or no
    /// pong within 10 s when `no_pong`).
    Dropped {
        code: Option<u16>,
        #[serde(rename = "noPong")]
        no_pong: bool,
    },
    Reconnect {
        attempt: u32,
        #[serde(rename = "backoffMs")]
        backoff_ms: u64,
    },
    Seated {
        resumed: bool,
    },
    Sent {
        game: u32,
        seq: u64,
        kind: Kind,
    },
    Receipt {
        game: u32,
        seq: u64,
        #[serde(rename = "latencyMs")]
        latency_ms: Option<u64>,
        here: bool,
    },
    Resent {
        game: u32,
        seq: u64,
        why: ResendWhy,
    },
    Gap {
        game: u32,
        from: u64,
        to: u64,
    },
    GapRepaired {
        game: u32,
        upto: u64,
    },
    /// The friend's app's copy of our frame's stamp replaced ours (by `delta` ms).
    StampCorrected {
        game: u32,
        seq: u64,
        delta: i64,
    },
    StampRefused {
        game: u32,
        seq: u64,
    },
    /// A friend's chat line came while chat was not open here: not shown
    /// (its words are dropped; only its place is noted).
    ChatDropped {
        game: u32,
        seq: u64,
    },
    /// Our flag claim was stamped, and whether everything before it is known.
    Claim {
        game: u32,
        seq: u64,
        confirmed: bool,
    },
    Friend {
        here: bool,
    },
    RateError {
        game: Option<u32>,
        seq: Option<u64>,
    },
    ProtocolError {
        what: Problem,
    },
    GameStarted {
        game: u32,
    },
    Ended {
        reason: EndLabel,
    },
}

/// The relay's endpoints, as diary labels.
pub use super::relay::Endpoint;

/// What a frame was, by its type only.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Hello,
    Ready,
    Move,
    Sync,
    DrawOffer,
    DrawDecline,
    DrawAccept,
    Resign,
    Abort,
    FlagClaim,
    RematchOffer,
    RematchAccept,
    RematchDecline,
    Leave,
    /// A chat message (its words are never noted).
    Chat,
    /// A board mismatch (protocol 2): the game stopped.
    BoardMismatch,
    /// A call's request, answer, end or mute (which call is never noted).
    Call,
    /// A chat invitation, its answer or a chat's end (which chat is never noted).
    ChatSignal,
    /// A player's name (the name itself is never noted).
    Name,
    Handshake,
    Control,
}

impl Kind {
    pub fn of(message: &super::message::Message) -> Kind {
        use super::message::{Message, OnlineMessage as M};
        match message {
            Message::Hello(_) => Kind::Hello,
            Message::Ready => Kind::Ready,
            Message::Name(_) => Kind::Name,
            Message::Sync(_) => Kind::Sync,
            Message::Game(g) => match g {
                M::Move { .. } => Kind::Move,
                M::DrawOffer { .. } => Kind::DrawOffer,
                M::DrawDecline { .. } => Kind::DrawDecline,
                M::DrawAccept { .. } => Kind::DrawAccept,
                M::Resign => Kind::Resign,
                M::Abort => Kind::Abort,
                M::FlagClaim => Kind::FlagClaim,
                M::RematchOffer => Kind::RematchOffer,
                M::RematchAccept => Kind::RematchAccept,
                M::RematchDecline => Kind::RematchDecline,
                M::Leave => Kind::Leave,
                M::Chat { .. } => Kind::Chat,
                M::BoardMismatch { .. } => Kind::BoardMismatch,
            },
            Message::Call(_) => Kind::Call,
            Message::ChatSignal(_) => Kind::ChatSignal,
        }
    }
}

/// Protocol problems, as labels.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, specta::Type,
)]
#[serde(rename_all = "camelCase")]
pub enum Problem {
    /// A frame the relay forwarded did not open with the game's key.
    DecryptFailed,
    /// A frame opened but its message is not one this version knows.
    UnknownMessage,
    /// The same sequence number came with other bytes.
    Conflict,
    /// The two logs' hashes differ for the same cut.
    LogMismatch,
    /// A message that is not allowed where it came.
    Unexpected,
    /// The friend's app runs another protocol version.
    Version,
    /// The relay closed with a code that means a bug.
    UnexpectedClose,
    /// The relay had a problem (4500).
    RelayError,
    /// The saved session could not be read.
    SavedDamaged,
    /// The two apps' boards differed (a fingerprint did not match): the game stopped.
    BoardMismatch,
    /// A game's task failed (panicked) more often than it may be restarted:
    /// it stopped, kept on disk (the panics themselves are reported as panics).
    GameStopped,
    /// More saved games than the limit were found at start: the extra ones
    /// were not started (they stay on disk).
    TooManySaved,
}

impl Problem {
    pub fn label(self) -> &'static str {
        match self {
            Problem::DecryptFailed => "decrypt-failed",
            Problem::UnknownMessage => "unknown-message",
            Problem::Conflict => "conflict",
            Problem::LogMismatch => "log-mismatch",
            Problem::Unexpected => "unexpected-message",
            Problem::Version => "version",
            Problem::UnexpectedClose => "unexpected-close",
            Problem::RelayError => "relay-error",
            Problem::SavedDamaged => "session-file-damaged",
            Problem::BoardMismatch => "board-mismatch",
            Problem::GameStopped => "game-stopped",
            Problem::TooManySaved => "too-many-saved-games",
        }
    }
}

/// Why the session ended, as a label (the window's `OnlineEnd` kind).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum EndLabel {
    Left,
    FriendLeft,
    CodeExpired,
    WrongCode,
    NotFound,
    Busy,
    AlreadyStarted,
    CreatorAway,
    ConnectionLost,
    Unreachable,
    Full,
    UpdateNeeded,
    RateLimited,
    RelayError,
    Replaced,
    CannotResume,
    RoomExpired,
    ProtocolError,
    Stopped,
}

/// One diary line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DiaryEntry {
    /// Milliseconds since the session began on this computer.
    pub at: i64,
    #[serde(flatten)]
    pub event: DiaryEvent,
}

/// The bounded diary, with counters for the summary.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Diary {
    pub entries: VecDeque<DiaryEntry>,
    pub reconnects: u32,
    pub resends: u32,
    pub gaps: u32,
}

impl Diary {
    pub fn note(&mut self, at: i64, event: DiaryEvent) {
        match &event {
            DiaryEvent::Reconnect { .. } => self.reconnects += 1,
            DiaryEvent::Resent { .. } => self.resends += 1,
            DiaryEvent::Gap { .. } => self.gaps += 1,
            _ => {}
        }
        if self.entries.len() == DIARY_LEN {
            self.entries.pop_front();
        }
        self.entries.push_back(DiaryEntry { at, event });
    }

    /// One line per event, oldest first: `+12.345s sent g1 #14 move`.
    pub fn lines(&self) -> Vec<String> {
        self.entries.iter().map(line).collect()
    }

    /// The newest `n` lines.
    pub fn tail(&self, n: usize) -> Vec<String> {
        let skip = self.entries.len().saturating_sub(n);
        self.entries.iter().skip(skip).map(line).collect()
    }
}

fn label<T: Serialize>(value: &T) -> String {
    serde_json::to_value(value)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default()
}

/// A diary line: the time, the event's name, then its fields as `key=value`.
pub fn line(entry: &DiaryEntry) -> String {
    let sign = if entry.at < 0 { "-" } else { "+" };
    let ms = entry.at.unsigned_abs();
    let mut out = format!("{sign}{}.{:03}s", ms / 1000, ms % 1000);
    let value = serde_json::to_value(&entry.event).unwrap_or_default();
    if let Some(map) = value.as_object() {
        if let Some(name) = map.get("event").and_then(|v| v.as_str()) {
            out.push(' ');
            out.push_str(name);
        }
        for (k, v) in map.iter().filter(|(k, _)| *k != "event") {
            let text = match v {
                serde_json::Value::String(s) => s.clone(),
                serde_json::Value::Null => "-".into(),
                other => other.to_string(),
            };
            out.push_str(&format!(" {k}={text}"));
        }
    }
    out
}

/// Latencies (send to receipt) over the last [`LATENCY_WINDOW`] frames.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Latency {
    samples: VecDeque<u64>,
}

pub const LATENCY_WINDOW: usize = 32;

/// How many of the latest frames the connection line follows, so a connection that turns slow
/// or fast shows so within two frames. The whole window stays for diagnostics.
pub const LATENCY_RECENT: usize = 3;

impl Latency {
    pub fn add(&mut self, ms: u64) {
        if self.samples.len() == LATENCY_WINDOW {
            self.samples.pop_front();
        }
        self.samples.push_back(ms);
    }

    fn rank(&self, percent: usize) -> Option<u64> {
        if self.samples.is_empty() {
            return None;
        }
        let mut sorted: Vec<u64> = self.samples.iter().copied().collect();
        sorted.sort_unstable();
        // Nearest rank: the smallest value with at least `percent` % at or below it.
        let rank = (percent * sorted.len()).div_ceil(100).max(1);
        Some(sorted[rank - 1])
    }

    pub fn median(&self) -> Option<u64> {
        self.rank(50)
    }

    /// The median of the latest [`LATENCY_RECENT`] frames: what the connection line shows.
    pub fn recent(&self) -> Option<u64> {
        if self.samples.is_empty() {
            return None;
        }
        let mut last: Vec<u64> = self
            .samples
            .iter()
            .rev()
            .take(LATENCY_RECENT)
            .copied()
            .collect();
        last.sort_unstable();
        let rank = (50 * last.len()).div_ceil(100).max(1);
        Some(last[rank - 1])
    }

    pub fn p90(&self) -> Option<u64> {
        self.rank(90)
    }
}

/// Re-exported for labels in reports.
pub fn kind_label(kind: Kind) -> String {
    label(&kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_diary_keeps_its_bound_and_its_counts() {
        let mut d = Diary::default();
        for i in 0..(DIARY_LEN as u64 * 3) {
            d.note(
                i as i64,
                DiaryEvent::Resent {
                    game: 1,
                    seq: i,
                    why: ResendWhy::NoAck,
                },
            );
        }
        d.note(
            1,
            DiaryEvent::Gap {
                game: 1,
                from: 2,
                to: 3,
            },
        );
        d.note(
            2,
            DiaryEvent::Reconnect {
                attempt: 1,
                backoff_ms: 500,
            },
        );
        assert_eq!(d.entries.len(), DIARY_LEN);
        assert_eq!(d.resends, DIARY_LEN as u32 * 3);
        assert_eq!((d.gaps, d.reconnects), (1, 1));
        // The oldest went first.
        assert_eq!(d.entries.back().unwrap().at, 2);
        assert_eq!(d.tail(2).len(), 2);
        assert_eq!(d.lines().len(), DIARY_LEN);
    }

    #[test]
    fn lines_are_labels_and_numbers() {
        let mut d = Diary::default();
        d.note(
            12_345,
            DiaryEvent::Sent {
                game: 1,
                seq: 14,
                kind: Kind::Move,
            },
        );
        d.note(
            12_400,
            DiaryEvent::Receipt {
                game: 1,
                seq: 14,
                latency_ms: Some(55),
                here: true,
            },
        );
        d.note(
            -5,
            DiaryEvent::Dropped {
                code: None,
                no_pong: true,
            },
        );
        d.note(
            13_000,
            DiaryEvent::ProtocolError {
                what: Problem::DecryptFailed,
            },
        );
        assert_eq!(
            d.lines(),
            vec![
                "+12.345s sent game=1 kind=move seq=14",
                "+12.400s receipt game=1 here=true latencyMs=55 seq=14",
                "-0.005s dropped code=- noPong=true",
                "+13.000s protocolError what=decryptFailed",
            ]
        );
        assert_eq!(kind_label(Kind::FlagClaim), "flagClaim");
        // A chat invitation: its kind, never which chat.
        let invite =
            super::super::message::Message::ChatSignal(super::super::message::ChatSignal::Invite {
                chat: [0xAB; 16],
            });
        assert_eq!(kind_label(Kind::of(&invite)), "chatSignal");
        let mut d = Diary::default();
        d.note(2, DiaryEvent::ChatDropped { game: 1, seq: 9 });
        assert_eq!(d.lines(), vec!["+0.002s chatDropped game=1 seq=9"]);
        // A chat frame: its kind, never its words.
        let chat =
            super::super::message::Message::Game(super::super::message::OnlineMessage::Chat {
                text: "meet me at 5".into(),
            });
        let mut d = Diary::default();
        d.note(
            1,
            DiaryEvent::Sent {
                game: 2,
                seq: 7,
                kind: Kind::of(&chat),
            },
        );
        assert_eq!(d.lines(), vec!["+0.001s sent game=2 kind=chat seq=7"]);
        assert_eq!(Problem::SavedDamaged.label(), "session-file-damaged");
    }

    #[test]
    fn the_recent_latency_is_the_median_of_the_last_three_frames() {
        let mut l = Latency::default();
        assert_eq!(l.recent(), None);
        for _ in 0..LATENCY_WINDOW {
            l.add(50);
        }
        // One slow frame of the last three: the median of those three is still fast.
        l.add(1_650);
        assert_eq!((l.recent(), l.median()), (Some(50), Some(50)));
        // A second slow frame: two of the last three are slow, so the line follows them.
        l.add(1_650);
        assert_eq!((l.recent(), l.median()), (Some(1_650), Some(50)));
        // Back to fast for two frames: the line is fast again.
        l.add(60);
        assert_eq!(l.recent(), Some(1_650));
        l.add(60);
        assert_eq!(l.recent(), Some(60));
        // Fewer than three frames: the median of those there are (the lower of two).
        let mut l = Latency::default();
        l.add(300);
        l.add(100);
        assert_eq!(l.recent(), Some(100));
    }

    #[test]
    fn latency_is_the_median_and_90th_percentile_of_the_window() {
        let mut l = Latency::default();
        assert_eq!((l.median(), l.p90()), (None, None));
        l.add(100);
        assert_eq!((l.median(), l.p90()), (Some(100), Some(100)));
        // 1..=10: nearest-rank median 5, 90th percentile 9.
        let mut l = Latency::default();
        for ms in (1..=10).rev() {
            l.add(ms);
        }
        assert_eq!((l.median(), l.p90()), (Some(5), Some(9)));
        // Only the last 32 count.
        for _ in 0..LATENCY_WINDOW {
            l.add(1000);
        }
        assert_eq!((l.median(), l.p90()), (Some(1000), Some(1000)));
    }

    #[test]
    fn a_diary_saves_and_loads() {
        let mut d = Diary::default();
        d.note(1, DiaryEvent::Connected);
        d.note(
            2,
            DiaryEvent::Ended {
                reason: EndLabel::Left,
            },
        );
        let json = serde_json::to_string(&d).unwrap();
        assert_eq!(serde_json::from_str::<Diary>(&json).unwrap(), d);
    }
}

//! The relay's side of the wire (docs/online-relay-protocol.md, protocol 1):
//! addresses, control messages and close codes. Everything the session knows
//! about the relay's JSON is in this file.

use base64::Engine as _;
use serde::{Deserialize, Serialize};

use super::Role;
use super::code::Room;
use super::frame::RECEIPT_LEN;

/// Where the relay is (contract §1).
pub const RELAY_BASE: &str = "wss://relay.8thrank.app";
/// The WebSocket subprotocol the app offers (protocol 2: every move and sync
/// carries the board's fingerprint).
pub const SUBPROTOCOL: &str = "eighth-rank.2";
/// Most bytes in one control message (contract §2).
pub const MAX_CONTROL: usize = 256;
/// Most bytes in one voice control message (`voice-*`, contract §11.2).
pub const MAX_VOICE_CONTROL: usize = 4_096;
/// Most bytes of a relay message the app reads (a `voice-offer` carries an SDP).
pub const MAX_CONTROL_IN: usize = 16_384;

/// The three ways into a room.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum Endpoint {
    Create,
    Join,
    Resume,
}

impl Endpoint {
    pub fn path(self) -> &'static str {
        match self {
            Endpoint::Create => "create",
            Endpoint::Join => "join",
            Endpoint::Resume => "resume",
        }
    }
}

/// `<base>/v2/<endpoint>/<room>`.
pub fn url(base: &str, endpoint: Endpoint, room: &Room) -> String {
    format!(
        "{base}/v{}/{}/{}",
        super::PROTOCOL_VERSION,
        endpoint.path(),
        room.as_str()
    )
}

/// App → relay (contract §4.1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ControlOut {
    Resume {
        ticket: String,
        /// A stamp floor: base64url of a receipt and its frame's SHA-256.
        #[serde(skip_serializing_if = "Option::is_none")]
        floor: Option<String>,
    },
    /// After the creator's confirmation, for join attempt `attempt`.
    Start {
        attempt: u8,
    },
    /// The joiner's confirmation was wrong (join attempt `attempt`).
    Failed {
        attempt: u8,
    },
    Cancel,
    /// Could a call start now? (Before ringing the friend; contract §11.)
    #[serde(rename = "voice-check")]
    VoiceCheck {
        call: String,
    },
    /// This seat joins call `call`: publish its microphone (`sdp`: our offer).
    #[serde(rename = "voice-open")]
    VoiceOpen {
        call: String,
        sdp: String,
    },
    /// Our answer to the relay's `voice-offer`.
    #[serde(rename = "voice-answer")]
    VoiceAnswer {
        call: String,
        sdp: String,
    },
    /// Our voice connection was lost: a new session with this offer replaces
    /// this seat's (contract §11.3; docs/voice-channel-plan.md §4.6).
    #[serde(rename = "voice-replace")]
    VoiceReplace {
        call: String,
        sdp: String,
    },
    /// Hang up.
    #[serde(rename = "voice-close")]
    VoiceClose {
        call: String,
    },
}

impl ControlOut {
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("control messages always serialise")
    }
}

/// Where the other seat is, as the relay says it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PeerState {
    Joining,
    Left,
    Here,
    Away,
    /// `resumed` while waiting: nobody in the other seat.
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RoomState {
    Waiting,
    Started,
}

/// Relay → app (contract §4.2). Unknown fields are ignored.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ControlIn {
    Created {
        ticket: String,
        expires: u64,
        now: u64,
    },
    Joined {
        ticket: String,
        expires: u64,
        now: u64,
        /// This join attempt (1–3).
        #[serde(default)]
        attempt: Option<u8>,
    },
    Peer {
        state: PeerState,
        now: u64,
        /// With `joining`: the join attempt (1–3).
        #[serde(default)]
        attempt: Option<u8>,
        /// With `left`: join attempts used.
        #[serde(default)]
        attempts: Option<u32>,
    },
    Ticket {
        role: Role,
        ticket: String,
        started: u64,
        expires: u64,
        now: u64,
        /// The relay understands `voice-*` (contract §11).
        #[serde(default)]
        voice: bool,
    },
    Receipt {
        game: u32,
        seq: u64,
        stamp: u64,
        peer: PeerState,
        receipt: String,
    },
    Resumed {
        role: Role,
        state: RoomState,
        peer: PeerState,
        expires: u64,
        now: u64,
        #[serde(default)]
        voice: bool,
    },
    #[serde(rename = "voice-ready")]
    VoiceReady { call: String },
    /// The SFU's answer to our publish offer.
    #[serde(rename = "voice-answer")]
    VoiceAnswer { call: String, sdp: String },
    /// The SFU's offer of the friend's track.
    #[serde(rename = "voice-offer")]
    VoiceOffer { call: String, sdp: String },
    #[serde(rename = "voice-peer")]
    VoicePeer { call: String, state: String },
    #[serde(rename = "voice-unavailable")]
    VoiceUnavailable { call: String, reason: String },
    #[serde(rename = "voice-closed")]
    VoiceClosed { call: String, why: String },
    Error {
        code: String,
        #[serde(default)]
        now: Option<u64>,
        #[serde(default)]
        reason: Option<String>,
        #[serde(default, rename = "opensAt")]
        opens_at: Option<u64>,
        /// With `rate`: the dropped sealed frame's game and seq.
        #[serde(default)]
        game: Option<u32>,
        #[serde(default)]
        seq: Option<u64>,
    },
}

/// Reads a control message; `None` for `pong`, an unknown `type` or anything
/// unreadable (the contract says to ignore unknown messages).
pub fn read_control(text: &str) -> Option<ControlIn> {
    if text.len() > MAX_CONTROL_IN {
        return None;
    }
    serde_json::from_str(text).ok()
}

/// A receipt's 24 bytes from its base64url text; `None` if it is not one.
pub fn receipt_bytes(text: &str) -> Option<[u8; RECEIPT_LEN]> {
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(text)
        .ok()?;
    bytes.try_into().ok()
}

/// A receipt's 24 bytes as base64url text (tests and the relay model).
pub fn receipt_text(bytes: &[u8; RECEIPT_LEN]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// A stamp floor for `resume` (contract §4.1): base64url of a receipt and
/// the SHA-256 of its 296-byte frame (56 bytes, 75 characters).
pub fn floor_text(receipt: &[u8; RECEIPT_LEN], frame_hash: &[u8; 32]) -> String {
    let mut bytes = receipt.to_vec();
    bytes.extend_from_slice(frame_hash);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// Why the relay closed a socket (contract §7). The close code decides.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum Closed {
    /// 1000: after the creator's `cancel` or `failed`.
    Done,
    /// 4001: a newer connection with a ticket took the seat (the app's own).
    Replaced,
    /// 4400: the app broke the contract (a bug).
    Protocol,
    /// 4401: the creator found the joiner's confirmation wrong.
    WrongCode,
    /// 4402: the creator's connection dropped during the join.
    CreatorAway,
    /// 4403: a ticket that is not valid.
    BadTicket,
    /// 4404: no creator is waiting with this code.
    NotFound,
    /// 4408: `resume` not sent in time, a newer join replaced an idle one, or
    /// (`not-yet`) a joiner's code ticket reached an empty room: try again.
    Timeout,
    /// 4409: the room is in use (create), or holds another session (resume).
    InUse,
    /// 4410: expired, used up or cancelled.
    Expired,
    /// 4423: someone else is joining right now.
    Busy,
    /// 4424: the game already started.
    Started,
    /// 4426: this protocol version is not served (or the room is of a newer one).
    Version,
    /// 4427: the room was made by an app of an older protocol (the friend must update).
    FriendVersion,
    /// 4429: too many new connections from this address.
    RateLimited,
    /// 4500: the relay had a problem.
    RelayError,
    /// 4503: online play is full for today.
    Full,
    /// 1001, 1006 or anything else: the connection was lost; resume.
    Lost,
}

impl Closed {
    /// The close an `error` message announces (contract §7): the app acts on
    /// the message at once, without waiting for the close itself.
    pub fn from_error(code: &str) -> Option<Closed> {
        Some(match code {
            "done" => Closed::Done,
            "replaced" => Closed::Replaced,
            "protocol" | "bad-frame" | "bad-json" | "not-allowed" | "too-fast" | "bad-first" => {
                Closed::Protocol
            }
            "wrong-code" => Closed::WrongCode,
            "creator-away" => Closed::CreatorAway,
            "bad-ticket" => Closed::BadTicket,
            "not-found" => Closed::NotFound,
            "timeout" | "not-yet" => Closed::Timeout,
            "in-use" => Closed::InUse,
            "expired" | "used-up" | "cancelled" => Closed::Expired,
            "busy" => Closed::Busy,
            "started" => Closed::Started,
            "version" => Closed::Version,
            "friend-version" => Closed::FriendVersion,
            "rate-limited" => Closed::RateLimited,
            "relay-error" | "not-configured" => Closed::RelayError,
            "full" => Closed::Full,
            _ => return None,
        })
    }

    pub fn from_code(code: Option<u16>) -> Closed {
        match code {
            Some(1000) => Closed::Done,
            Some(4001) => Closed::Replaced,
            Some(4400) => Closed::Protocol,
            Some(4401) => Closed::WrongCode,
            Some(4402) => Closed::CreatorAway,
            Some(4403) => Closed::BadTicket,
            Some(4404) => Closed::NotFound,
            Some(4408) => Closed::Timeout,
            Some(4409) => Closed::InUse,
            Some(4410) => Closed::Expired,
            Some(4423) => Closed::Busy,
            Some(4424) => Closed::Started,
            Some(4426) => Closed::Version,
            Some(4427) => Closed::FriendVersion,
            Some(4429) => Closed::RateLimited,
            Some(4500) => Closed::RelayError,
            Some(4503) => Closed::Full,
            _ => Closed::Lost,
        }
    }

    pub fn code(self) -> Option<u16> {
        Some(match self {
            Closed::Done => 1000,
            Closed::Replaced => 4001,
            Closed::Protocol => 4400,
            Closed::WrongCode => 4401,
            Closed::CreatorAway => 4402,
            Closed::BadTicket => 4403,
            Closed::NotFound => 4404,
            Closed::Timeout => 4408,
            Closed::InUse => 4409,
            Closed::Expired => 4410,
            Closed::Busy => 4423,
            Closed::Started => 4424,
            Closed::Version => 4426,
            Closed::FriendVersion => 4427,
            Closed::RateLimited => 4429,
            Closed::RelayError => 4500,
            Closed::Full => 4503,
            Closed::Lost => return None,
        })
    }
}

/// The contract's rate per connection: a bucket of 20, refilled at 5 a
/// second. The app keeps below it (18 and 4 a second) so a resend burst after
/// a reconnect never closes the socket.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pacer {
    tokens: f64,
    at: u64,
    burst: f64,
    per_second: f64,
}

pub const PACE_BURST: f64 = 18.0;
pub const PACE_PER_SECOND: f64 = 4.0;

impl Pacer {
    pub fn new(now: u64) -> Pacer {
        Pacer::with(now, PACE_BURST, PACE_PER_SECOND)
    }

    /// A pacer of `burst` tokens refilled at `per_second`.
    pub fn with(now: u64, burst: f64, per_second: f64) -> Pacer {
        Pacer {
            tokens: burst,
            at: now,
            burst,
            per_second,
        }
    }

    fn refill(&mut self, now: u64) {
        let elapsed = now.saturating_sub(self.at) as f64 / 1000.0;
        self.tokens = (self.tokens + elapsed * self.per_second).min(self.burst);
        self.at = self.at.max(now);
    }

    /// Takes a token if one is there.
    pub fn take(&mut self, now: u64) -> bool {
        self.refill(now);
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            true
        } else {
            false
        }
    }

    /// When the next token will be there.
    pub fn next_at(&mut self, now: u64) -> u64 {
        self.refill(now);
        if self.tokens >= 1.0 {
            now
        } else {
            now + ((1.0 - self.tokens) / self.per_second * 1000.0).ceil() as u64
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_the_contracts() {
        let room = Room::parse("7KQ2M").unwrap();
        assert_eq!(
            url(RELAY_BASE, Endpoint::Create, &room),
            "wss://relay.8thrank.app/v2/create/7KQ2M"
        );
        assert_eq!(
            url("ws://127.0.0.1:8787", Endpoint::Join, &room),
            "ws://127.0.0.1:8787/v2/join/7KQ2M"
        );
        assert_eq!(
            url(RELAY_BASE, Endpoint::Resume, &room),
            "wss://relay.8thrank.app/v2/resume/7KQ2M"
        );
        assert_eq!(SUBPROTOCOL, "eighth-rank.2");
    }

    #[test]
    fn app_messages_are_the_contracts_json() {
        assert_eq!(
            ControlOut::Resume {
                ticket: "abc".into(),
                floor: None
            }
            .to_json(),
            r#"{"type":"resume","ticket":"abc"}"#
        );
        assert_eq!(
            ControlOut::Resume {
                ticket: "abc".into(),
                floor: Some("F".into())
            }
            .to_json(),
            r#"{"type":"resume","ticket":"abc","floor":"F"}"#
        );
        assert_eq!(
            ControlOut::Start { attempt: 1 }.to_json(),
            r#"{"type":"start","attempt":1}"#
        );
        assert_eq!(
            ControlOut::Failed { attempt: 3 }.to_json(),
            r#"{"type":"failed","attempt":3}"#
        );
        assert_eq!(
            read_control(r#"{"type":"peer","state":"joining","now":5,"attempt":2}"#),
            Some(ControlIn::Peer {
                state: PeerState::Joining,
                now: 5,
                attempt: Some(2),
                attempts: None
            })
        );
        assert_eq!(
            read_control(r#"{"type":"joined","ticket":"T","expires":9,"attempt":3,"now":5}"#),
            Some(ControlIn::Joined {
                ticket: "T".into(),
                expires: 9,
                now: 5,
                attempt: Some(3)
            })
        );
        assert_eq!(ControlOut::Cancel.to_json(), r#"{"type":"cancel"}"#);
        let long = ControlOut::Resume {
            ticket: "x".repeat(38),
            floor: Some(floor_text(&[0xFF; 24], &[0xFF; 32])),
        };
        assert!(long.to_json().len() <= MAX_CONTROL);
    }

    #[test]
    fn the_contracts_examples_are_read() {
        assert_eq!(
            read_control(
                r#"{"type":"created","ticket":"T","expires":1765401800000,"now":1765400000000}"#
            ),
            Some(ControlIn::Created {
                ticket: "T".into(),
                expires: 1_765_401_800_000,
                now: 1_765_400_000_000
            })
        );
        assert_eq!(
            read_control(
                r#"{"type":"receipt","game":1,"seq":7,"stamp":1765400012345,"peer":"here","receipt":"R"}"#
            ),
            Some(ControlIn::Receipt {
                game: 1,
                seq: 7,
                stamp: 1_765_400_012_345,
                peer: PeerState::Here,
                receipt: "R".into()
            })
        );
        assert_eq!(
            read_control(
                r#"{"type":"error","code":"full","reason":"cap","opensAt":1765411200000,"now":1765400000000}"#
            ),
            Some(ControlIn::Error {
                code: "full".into(),
                now: Some(1_765_400_000_000),
                reason: Some("cap".into()),
                opens_at: Some(1_765_411_200_000),
                game: None,
                seq: None
            })
        );
        assert_eq!(
            read_control(r#"{"type":"error","code":"rate","game":2,"seq":9,"now":5}"#),
            Some(ControlIn::Error {
                code: "rate".into(),
                now: Some(5),
                reason: None,
                opens_at: None,
                game: Some(2),
                seq: Some(9)
            })
        );
        assert_eq!(
            read_control(r#"{"type":"peer","state":"left","now":5,"attempts":2}"#),
            Some(ControlIn::Peer {
                state: PeerState::Left,
                now: 5,
                attempt: None,
                attempts: Some(2)
            })
        );
        assert_eq!(
            read_control(
                r#"{"type":"ticket","role":"joiner","ticket":"S","started":4,"expires":43200004,"now":5}"#
            ),
            Some(ControlIn::Ticket {
                role: Role::Joiner,
                ticket: "S".into(),
                started: 4,
                expires: 43_200_004,
                now: 5,
                voice: false
            })
        );
        assert_eq!(
            read_control(
                r#"{"type":"resumed","role":"creator","state":"waiting","peer":"none","expires":9,"now":5}"#
            ),
            Some(ControlIn::Resumed {
                role: Role::Creator,
                state: RoomState::Waiting,
                peer: PeerState::None,
                expires: 9,
                now: 5,
                voice: false
            })
        );
    }

    /// Contract §11.2: the voice messages, both ways.
    #[test]
    fn voice_messages_are_the_contracts_json() {
        let call = "AAAAAAAAAAAAAAAAAAAAAA".to_owned();
        assert_eq!(
            ControlOut::VoiceCheck { call: call.clone() }.to_json(),
            format!(r#"{{"type":"voice-check","call":"{call}"}}"#)
        );
        assert_eq!(
            ControlOut::VoiceOpen {
                call: call.clone(),
                sdp: "v=0".into()
            }
            .to_json(),
            format!(r#"{{"type":"voice-open","call":"{call}","sdp":"v=0"}}"#)
        );
        assert_eq!(
            ControlOut::VoiceAnswer {
                call: call.clone(),
                sdp: "v=0".into()
            }
            .to_json(),
            format!(r#"{{"type":"voice-answer","call":"{call}","sdp":"v=0"}}"#)
        );
        assert_eq!(
            ControlOut::VoiceReplace {
                call: call.clone(),
                sdp: "v=0".into()
            }
            .to_json(),
            format!(r#"{{"type":"voice-replace","call":"{call}","sdp":"v=0"}}"#)
        );
        assert_eq!(
            ControlOut::VoiceClose { call: call.clone() }.to_json(),
            format!(r#"{{"type":"voice-close","call":"{call}"}}"#)
        );
        let cases = [
            (
                r#"{"type":"voice-ready","call":"C","now":5}"#,
                ControlIn::VoiceReady { call: "C".into() },
            ),
            (
                r#"{"type":"voice-answer","call":"C","sdp":"v=0\r\n","now":5}"#,
                ControlIn::VoiceAnswer {
                    call: "C".into(),
                    sdp: "v=0\r\n".into(),
                },
            ),
            (
                r#"{"type":"voice-offer","call":"C","sdp":"v=0","now":5}"#,
                ControlIn::VoiceOffer {
                    call: "C".into(),
                    sdp: "v=0".into(),
                },
            ),
            (
                r#"{"type":"voice-peer","call":"C","state":"on","now":5}"#,
                ControlIn::VoicePeer {
                    call: "C".into(),
                    state: "on".into(),
                },
            ),
            (
                r#"{"type":"voice-unavailable","call":"C","reason":"month","now":5}"#,
                ControlIn::VoiceUnavailable {
                    call: "C".into(),
                    reason: "month".into(),
                },
            ),
            (
                r#"{"type":"voice-closed","call":"C","why":"max-length","now":5}"#,
                ControlIn::VoiceClosed {
                    call: "C".into(),
                    why: "max-length".into(),
                },
            ),
        ];
        for (text, want) in cases {
            assert_eq!(read_control(text), Some(want), "{text}");
        }
        // The relay says it understands voice in `ticket` and `resumed`.
        assert!(matches!(
            read_control(
                r#"{"type":"resumed","role":"joiner","state":"started","peer":"here","expires":9,"now":5,"voice":true}"#
            ),
            Some(ControlIn::Resumed { voice: true, .. })
        ));
        assert!(matches!(
            read_control(
                r#"{"type":"ticket","role":"joiner","ticket":"S","started":4,"expires":9,"now":5,"voice":true}"#
            ),
            Some(ControlIn::Ticket { voice: true, .. })
        ));
        // An offer of a few kilobytes is read; something absurd is not.
        let big = format!(
            r#"{{"type":"voice-offer","call":"C","sdp":"{}"}}"#,
            "a".repeat(8_000)
        );
        assert!(read_control(&big).is_some());
        let huge = format!(
            r#"{{"type":"voice-offer","call":"C","sdp":"{}"}}"#,
            "a".repeat(MAX_CONTROL_IN)
        );
        assert_eq!(read_control(&huge), None);
        // A voice message the relay may send later is ignored.
        assert_eq!(read_control(r#"{"type":"voice-turn","call":"C"}"#), None);
    }

    #[test]
    fn unknown_messages_and_fields_are_ignored() {
        assert_eq!(read_control("pong"), None);
        assert_eq!(read_control(r#"{"type":"lobby","x":1}"#), None);
        assert_eq!(read_control("{}"), None);
        assert_eq!(read_control(""), None);
        assert_eq!(read_control(&"x".repeat(MAX_CONTROL_IN + 1)), None);
        assert_eq!(
            read_control(r#"{"type":"peer","state":"away","now":7,"extra":[1,2]}"#),
            Some(ControlIn::Peer {
                state: PeerState::Away,
                now: 7,
                attempt: None,
                attempts: None
            })
        );
    }

    #[test]
    fn receipts_are_24_bytes_of_base64url() {
        let bytes: [u8; 24] = std::array::from_fn(|i| (i * 11) as u8 | 0x80);
        let text = receipt_text(&bytes);
        assert_eq!(text.len(), 32);
        assert!(!text.contains('=') && !text.contains('+') && !text.contains('/'));
        assert_eq!(receipt_bytes(&text), Some(bytes));
        assert_eq!(receipt_bytes("AAAA"), None);
        assert_eq!(receipt_bytes("not base64!"), None);
        assert_eq!(floor_text(&bytes, &[7; 32]).len(), 75);
    }

    #[test]
    fn close_codes_mean_what_the_contract_says() {
        let all = [
            (1000, Closed::Done),
            (4001, Closed::Replaced),
            (4400, Closed::Protocol),
            (4401, Closed::WrongCode),
            (4402, Closed::CreatorAway),
            (4403, Closed::BadTicket),
            (4404, Closed::NotFound),
            (4408, Closed::Timeout),
            (4409, Closed::InUse),
            (4410, Closed::Expired),
            (4423, Closed::Busy),
            (4424, Closed::Started),
            (4426, Closed::Version),
            (4427, Closed::FriendVersion),
            (4429, Closed::RateLimited),
            (4500, Closed::RelayError),
            (4503, Closed::Full),
        ];
        for (code, closed) in all {
            assert_eq!(Closed::from_code(Some(code)), closed);
            assert_eq!(closed.code(), Some(code));
        }
        for lost in [None, Some(1001), Some(1006), Some(4999)] {
            assert_eq!(Closed::from_code(lost), Closed::Lost);
        }
        // Each error code names the close that follows it.
        let errors = [
            ("done", 1000),
            ("replaced", 4001),
            ("bad-frame", 4400),
            ("bad-json", 4400),
            ("not-allowed", 4400),
            ("too-fast", 4400),
            ("bad-first", 4400),
            ("wrong-code", 4401),
            ("creator-away", 4402),
            ("bad-ticket", 4403),
            ("not-found", 4404),
            ("timeout", 4408),
            ("not-yet", 4408),
            ("in-use", 4409),
            ("expired", 4410),
            ("used-up", 4410),
            ("cancelled", 4410),
            ("busy", 4423),
            ("started", 4424),
            ("version", 4426),
            ("friend-version", 4427),
            ("rate-limited", 4429),
            ("relay-error", 4500),
            ("not-configured", 4500),
            ("full", 4503),
        ];
        for (text, code) in errors {
            assert_eq!(
                Closed::from_error(text).and_then(Closed::code),
                Some(code),
                "{text}"
            );
        }
        assert_eq!(Closed::from_error("rate"), None);
        assert_eq!(Closed::from_error("something new"), None);
        assert_eq!(Closed::Lost.code(), None);
    }

    #[test]
    fn the_pacer_stays_under_the_relays_bucket() {
        // Model the relay's bucket (20, +5/s) and send whenever the pacer
        // allows: the relay's bucket never runs dry.
        let mut pacer = Pacer::new(0);
        let mut relay = 20.0f64;
        let mut last = 0u64;
        let mut sent = 0;
        let mut now = 0u64;
        while now < 60_000 {
            relay = (relay + (now - last) as f64 / 1000.0 * 5.0).min(20.0);
            last = now;
            if pacer.take(now) {
                relay -= 1.0;
                sent += 1;
                assert!(relay >= 0.0, "relay bucket empty at {now} ms");
            } else {
                let next = pacer.next_at(now);
                assert!(next > now);
                now = next;
                continue;
            }
        }
        // 18 at once, then 4 a second.
        assert!((250..=260).contains(&sent), "{sent}");
        let mut p = Pacer::new(1000);
        for _ in 0..18 {
            assert!(p.take(1000));
        }
        assert!(!p.take(1000));
        assert_eq!(p.next_at(1000), 1250);
        assert!(p.take(1250));
    }
}

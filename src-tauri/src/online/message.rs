//! What a sealed frame says (docs/online-play.md, §7): its type and body.
//!
//! The window sends and receives [`OnlineMessage`]s; Rust adds `hello`, `ready`
//! and `sync`. Rust does not know the rules of chess: it checks only that a
//! message is well formed (a move is four or five UCI characters, a time
//! control is in range), carries it, orders it and delivers it once.
//!
//! Each body is written into the plaintext's 512 body bytes, integers
//! big-endian, and the rest stays zero. Reading is strict: an unknown type, a
//! value out of range or a non-zero byte after the body is refused, so one
//! message has exactly one encoding.
//!
//! **Chat** (`0x60`, in the range §7 keeps for it): a line of plain text, a
//! length byte then its UTF-8, at most [`MAX_CHAT_BYTES`] bytes and
//! [`MAX_CHAT_CHARS`] characters (Unicode scalar values), not blank, with no
//! control characters. It travels, is sequenced, acknowledged and resent like
//! a move, but nothing about the game reads it, and its text is never saved
//! or written to the diary (see `log.rs` and docs/online-play.md §7).
//!
//! **Chat invitations** (`0x61–0x64`, in chat's range): chat asks first
//! (owner, 2026-12-12). An invitation, its acceptance, a decline and the end
//! of a chat, each naming the chat by its 16 random bytes; they travel like
//! a call's messages and are not part of the game ([`Message::ChatSignal`]).
//! A friend's app takes them only if its `hello` said so ([`asks_before_chat`]);
//! with an app that cannot (0.6.0), chat is open without asking, as it was.
//!
//! **Calls** (`0x80–0x85`, from the reserved `0x80–0xFF`; docs/voice-channel-plan.md):
//! a call's request, accept, decline, end, mute, and "your voice is not
//! arriving here: connect again" (reconnect). Each names the call by
//! its 16 random bytes; they travel, are sequenced, acknowledged and resent
//! like chat, but they are not part of the game ([`Message::Call`], never an
//! [`OnlineMessage`]), so the window's game log never sees them. A friend's
//! app takes them only if its `hello` said it can ([`supports_calls`]): an
//! app that cannot would refuse an unknown type and end the game.
//!
//! **Names** (`0x03`, in `hello`'s range; owner, 2026-12-15, 0.8.4): the
//! sender's name as its player chose it (Settings → Your name), a length byte
//! then its UTF-8, at most [`MAX_NAME_BYTES`] bytes; empty: no name (one sent
//! before is taken back). It travels like chat and is not part of the game
//! ([`Message::Name`]). A friend's app gets it only if its `hello` said it
//! takes names ([`takes_names`]), as for calls; both apps show a name cleaned
//! ([`clean_name`]).

use serde::{Deserialize, Serialize};

pub const BODY_LEN: usize = 512;
/// Longest app version carried in `hello`.
pub const MAX_APP_VERSION: usize = 32;
/// The rules version this app's window applies (see [`Hello::rules`]).
pub const RULES_VERSION: u8 = 1;
/// Most stamps one `sync` reports.
pub const MAX_SYNC_STAMPS: usize = 16;
/// A chat message: at most this many bytes of UTF-8…
pub const MAX_CHAT_BYTES: usize = 200;
/// …and at most this many characters (Unicode scalar values), whichever comes first.
pub const MAX_CHAT_CHARS: usize = 100;
/// A player's name: at most this many characters (Unicode scalar values)…
pub const MAX_NAME_CHARS: usize = 20;
/// …so at most this many bytes of UTF-8 in a `name` message.
pub const MAX_NAME_BYTES: usize = 4 * MAX_NAME_CHARS;
/// Time controls, as "Play a friend here" allows them (clock.ts).
pub const MIN_MINUTES: u32 = 1;
pub const MAX_MINUTES: u32 = 180;
pub const MAX_INCREMENT: u32 = 60;

/// A board's fingerprint (protocol 2): the first [`BOARD_LEN`] bytes of the
/// SHA-256 of the position's FEN, its first four fields (placement, side to
/// move, castling, en passant as chessops writes it), as the window computes
/// it with chessops. Rust knows no chess: it only carries these bytes.
pub const BOARD_LEN: usize = 8;
/// The fingerprint of the usual starting position (no move played yet):
/// what a `sync` carries before the first move.
pub const START_FEN4: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";

/// The fingerprint of a FEN's first four fields (as the window computes it).
pub fn board_of(fen4: &str) -> [u8; BOARD_LEN] {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(fen4.as_bytes());
    let mut out = [0u8; BOARD_LEN];
    out.copy_from_slice(&digest[..BOARD_LEN]);
    out
}

/// Tests: a board fingerprint where its value does not matter.
#[cfg(test)]
pub const TEST_BOARD: &str = "0123456789abcdef";

/// A fingerprint as the window writes it: 16 lowercase hex digits.
pub fn board_hex(board: &[u8; BOARD_LEN]) -> String {
    board.iter().map(|b| format!("{b:02x}")).collect()
}

/// A fingerprint read from the window's 16 lowercase hex digits.
pub fn board_from_hex(text: &str) -> Option<[u8; BOARD_LEN]> {
    if text.len() != 2 * BOARD_LEN
        || !text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return None;
    }
    let mut out = [0u8; BOARD_LEN];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(out)
}

/// Where a board mismatch was found: the friend's move (its fingerprint), or
/// the friend's `sync` (the fingerprint of its current position).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum MismatchOn {
    Move,
    Sync,
}

pub mod kind {
    pub const HELLO: u8 = 0x01;
    pub const READY: u8 = 0x02;
    /// The sender's name (0.8.4): only to an app whose `hello` takes names.
    pub const NAME: u8 = 0x03;
    pub const MOVE: u8 = 0x10;
    pub const SYNC: u8 = 0x11;
    pub const DRAW_OFFER: u8 = 0x20;
    pub const DRAW_DECLINE: u8 = 0x21;
    pub const DRAW_ACCEPT: u8 = 0x22;
    pub const RESIGN: u8 = 0x23;
    pub const ABORT: u8 = 0x24;
    pub const FLAG_CLAIM: u8 = 0x25;
    /// The boards differ (protocol 2): the game stops on both sides.
    pub const BOARD_MISMATCH: u8 = 0x26;
    pub const REMATCH_OFFER: u8 = 0x30;
    pub const REMATCH_ACCEPT: u8 = 0x31;
    pub const REMATCH_DECLINE: u8 = 0x32;
    pub const LEAVE: u8 = 0x33;
    /// The first of the range `0x60–0x7F` kept for chat (§7).
    pub const CHAT: u8 = 0x60;
    /// Chat asks first (chat.rs): an invitation and its answers.
    pub const CHAT_INVITE: u8 = 0x61;
    pub const CHAT_ACCEPT: u8 = 0x62;
    pub const CHAT_DECLINE: u8 = 0x63;
    pub const CHAT_END: u8 = 0x64;
    /// Calls (`0x80–0x8F`, from the reserved range; docs/voice-channel-plan.md).
    pub const CALL_REQUEST: u8 = 0x80;
    pub const CALL_ACCEPT: u8 = 0x81;
    pub const CALL_DECLINE: u8 = 0x82;
    pub const CALL_END: u8 = 0x83;
    pub const CALL_PAUSE: u8 = 0x84;
    pub const CALL_RECONNECT: u8 = 0x85;
}

/// The build metadata an app that can take calls adds to its version in
/// `hello` (`0.7.0+calls.chat`). Apps of 0.6.0 read the friend's version and
/// ignore it, so this tells nothing to them and everything to us.
pub const CALLS_MARK: &str = "calls";
/// The build metadata an app adds when its chat asks first: it takes chat
/// invitations (`0x61–0x64`) and shows the friend's chat only once both agreed.
pub const CHAT_MARK: &str = "chat";
/// The build metadata an app adds when it takes the friend's name (`0x03`)
/// and sends its own (0.8.4).
pub const NAMES_MARK: &str = "names";

/// The version this app says in `hello`: its own, marked as able to take
/// calls, chat invitations and names. A version too long to carry all the
/// marks (hello's limit is [`MAX_APP_VERSION`] bytes) goes without any, so the
/// friend's app treats it as an old one: no calls, chat open without asking,
/// no names.
pub fn hello_version(app_version: &str) -> String {
    let joiner = if app_version.contains('+') { '.' } else { '+' };
    let marked = format!("{app_version}{joiner}{CALLS_MARK}.{CHAT_MARK}.{NAMES_MARK}");
    if marked.len() <= MAX_APP_VERSION {
        marked
    } else {
        app_version.chars().take(MAX_APP_VERSION).collect()
    }
}

/// Whether a version's build metadata (the part after `+`) holds `mark` as
/// one of its dot-separated identifiers.
fn has_mark(app_version: &str, mark: &str) -> bool {
    app_version
        .split_once('+')
        .is_some_and(|(_, build)| build.split('.').any(|id| id == mark))
}

/// Whether a friend's `hello` version says its app takes calls.
pub fn supports_calls(app_version: &str) -> bool {
    has_mark(app_version, CALLS_MARK)
}

/// Whether a friend's `hello` version says its chat asks first (it takes
/// chat invitations). Without it the friend's app is older: chat is open
/// without asking, and no invitation is ever sent to it.
pub fn asks_before_chat(app_version: &str) -> bool {
    has_mark(app_version, CHAT_MARK)
}

/// Whether a friend's `hello` version says its app takes names (0.8.4).
/// Without it no `name` is ever sent to it: it would end the game.
pub fn takes_names(app_version: &str) -> bool {
    has_mark(app_version, NAMES_MARK)
}

/// A name as both apps show it: no control characters, nor the invisible
/// ones that hide or reorder text (direction marks, embeddings, overrides and
/// isolates, zero-width spaces, a byte order mark, a soft hyphen); white space
/// as single spaces, none at either end; at most [`MAX_NAME_CHARS`]
/// characters. The joiners (U+200C, U+200D) stay: Devanagari and emoji need
/// them. None when nothing is left. The window's `cleanName`
/// (src/features/settings/playerName.ts) is the same rule.
pub fn clean_name(raw: &str) -> Option<String> {
    let hidden = |c: char| {
        c.is_control()
            || matches!(
                c,
                '\u{00AD}'
                    | '\u{061C}'
                    | '\u{180E}'
                    | '\u{200B}'
                    | '\u{200E}'
                    | '\u{200F}'
                    | '\u{202A}'..='\u{202E}'
                    | '\u{2060}'..='\u{2064}'
                    | '\u{2066}'..='\u{2069}'
                    | '\u{FEFF}'
            )
    };
    let mut name = String::new();
    let mut count = 0;
    let mut gap = false;
    for c in raw.chars() {
        if c.is_whitespace() {
            gap = count > 0;
            continue;
        }
        if hidden(c) {
            continue;
        }
        // A space only with the character after it: a name never ends with one.
        let room = if gap { 2 } else { 1 };
        if count + room > MAX_NAME_CHARS {
            break;
        }
        if gap {
            name.push(' ');
            count += 1;
            gap = false;
        }
        name.push(c);
        count += 1;
    }
    (count > 0).then_some(name)
}

/// A chat's id: 16 random bytes, new for every invitation.
pub type ChatId = [u8; 16];

/// What a chat invitation message says (chat.rs).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ChatSignal {
    /// "I want to chat."
    Invite {
        chat: ChatId,
    },
    /// Consent: the friend pressed Accept (or both invited at once).
    Accept {
        chat: ChatId,
    },
    Decline {
        chat: ChatId,
    },
    /// The chat ends for both (End chat), or an invitation is taken back.
    End {
        chat: ChatId,
    },
}

impl ChatSignal {
    pub fn chat(&self) -> ChatId {
        match *self {
            ChatSignal::Invite { chat }
            | ChatSignal::Accept { chat }
            | ChatSignal::Decline { chat }
            | ChatSignal::End { chat } => chat,
        }
    }

    pub fn kind(&self) -> u8 {
        match self {
            ChatSignal::Invite { .. } => kind::CHAT_INVITE,
            ChatSignal::Accept { .. } => kind::CHAT_ACCEPT,
            ChatSignal::Decline { .. } => kind::CHAT_DECLINE,
            ChatSignal::End { .. } => kind::CHAT_END,
        }
    }
}

/// A call's id: 16 random bytes, new for every call (its keys come from it).
pub type CallId = [u8; 16];

/// Why a call ended, as the side that ended it says.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CallEndWhy {
    /// Someone pressed Hang up (or left the game).
    HangUp,
    /// Nobody answered in time (the caller gave up).
    NoAnswer,
    /// Voice could not start or went wrong on this side.
    Failed,
    /// Voice was lost and did not come back (reconnecting gave up).
    Lost,
}

/// What a call message says (docs/voice-channel-plan.md, §4.3).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CallMessage {
    /// "I want to talk."
    Request {
        call: CallId,
    },
    /// Consent: the friend pressed Accept (or both pressed Talk at once).
    Accept {
        call: CallId,
    },
    Decline {
        call: CallId,
    },
    End {
        call: CallId,
        why: CallEndWhy,
    },
    /// The sender turned its voice off (Voice off: the call is silent both
    /// ways, and on hold for the friend), or on again.
    Pause {
        call: CallId,
        paused: bool,
    },
    /// "Your voice has not been arriving here (and nobody paused the call):
    /// make a new voice connection." (docs/voice-channel-plan.md §4.6)
    Reconnect {
        call: CallId,
    },
}

impl CallMessage {
    pub fn call(&self) -> CallId {
        match *self {
            CallMessage::Request { call }
            | CallMessage::Accept { call }
            | CallMessage::Decline { call }
            | CallMessage::End { call, .. }
            | CallMessage::Pause { call, .. }
            | CallMessage::Reconnect { call } => call,
        }
    }

    pub fn kind(&self) -> u8 {
        match self {
            CallMessage::Request { .. } => kind::CALL_REQUEST,
            CallMessage::Accept { .. } => kind::CALL_ACCEPT,
            CallMessage::Decline { .. } => kind::CALL_DECLINE,
            CallMessage::End { .. } => kind::CALL_END,
            CallMessage::Pause { .. } => kind::CALL_PAUSE,
            CallMessage::Reconnect { .. } => kind::CALL_RECONNECT,
        }
    }
}

/// A colour.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum Color {
    White,
    Black,
}

impl Color {
    pub fn other(self) -> Color {
        match self {
            Color::White => Color::Black,
            Color::Black => Color::White,
        }
    }
}

/// Minutes for each side and seconds added after each move (clock.ts's `TimeControl`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TimeControl {
    pub minutes: u32,
    pub increment: u32,
}

impl TimeControl {
    pub fn valid(&self) -> bool {
        (MIN_MINUTES..=MAX_MINUTES).contains(&self.minutes) && self.increment <= MAX_INCREMENT
    }
}

/// What the creator chose: the time control and the creator's colour in the
/// first game (colours swap in each rematch).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GameSetup {
    pub time_control: TimeControl,
    pub creator_color: Color,
}

impl GameSetup {
    /// The creator's colour in game `game` (1 is the first; colours swap).
    pub fn creator_color_in(&self, game: u32) -> Color {
        if game % 2 == 1 {
            self.creator_color
        } else {
            self.creator_color.other()
        }
    }
}

/// A message of the game, from the window or to it. `ply` counts half-moves
/// from 0 (White's first move is ply 0); an offer is answered by naming the
/// sequence number of the offer's frame.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum OnlineMessage {
    /// A move in UCI (`e2e4`, `e7e8q`), with the mover's own think time and
    /// the fingerprint of the board after it (16 hex digits; see [`BOARD_LEN`]).
    Move {
        ply: u32,
        uci: String,
        #[serde(rename = "thinkMs")]
        think_ms: u32,
        board: String,
    },
    /// A draw offer, made when `ply` half-moves had been played.
    DrawOffer {
        ply: u32,
    },
    DrawDecline {
        #[serde(rename = "offerSeq")]
        offer_seq: u64,
    },
    DrawAccept {
        #[serde(rename = "offerSeq")]
        offer_seq: u64,
    },
    Resign,
    Abort,
    /// The sender's opponent's flag has fallen (§6).
    FlagClaim,
    RematchOffer,
    RematchAccept,
    RematchDecline,
    /// The sender left the room: no rematch, nothing more from them.
    Leave,
    /// A chat message: plain text, one line (see [`chat_ok`]). Not part of
    /// the game. A chat restored from the session file has an empty text:
    /// the file keeps its place in the log, never its words.
    Chat {
        text: String,
    },
    /// The sender's window found that the two boards differ (a move's or a
    /// sync's fingerprint is not its own board's): the game stops on both
    /// sides, unfinished. `ply`: the moves played when it was found.
    BoardMismatch {
        ply: u32,
        on: MismatchOn,
    },
}

impl OnlineMessage {
    pub fn kind(&self) -> u8 {
        match self {
            OnlineMessage::Move { .. } => kind::MOVE,
            OnlineMessage::DrawOffer { .. } => kind::DRAW_OFFER,
            OnlineMessage::DrawDecline { .. } => kind::DRAW_DECLINE,
            OnlineMessage::DrawAccept { .. } => kind::DRAW_ACCEPT,
            OnlineMessage::Resign => kind::RESIGN,
            OnlineMessage::Abort => kind::ABORT,
            OnlineMessage::FlagClaim => kind::FLAG_CLAIM,
            OnlineMessage::RematchOffer => kind::REMATCH_OFFER,
            OnlineMessage::RematchAccept => kind::REMATCH_ACCEPT,
            OnlineMessage::RematchDecline => kind::REMATCH_DECLINE,
            OnlineMessage::Leave => kind::LEAVE,
            OnlineMessage::Chat { .. } => kind::CHAT,
            OnlineMessage::BoardMismatch { .. } => kind::BOARD_MISMATCH,
        }
    }

    /// Whether it is a chat message.
    pub fn is_chat(&self) -> bool {
        matches!(self, OnlineMessage::Chat { .. })
    }

    /// Whether it is well formed (not whether it is legal in the game).
    pub fn check(&self) -> Result<(), MessageError> {
        match self {
            OnlineMessage::Move {
                ply, uci, board, ..
            } => {
                if *ply > u32::from(u16::MAX) {
                    return Err(MessageError::BadBody("ply out of range"));
                }
                if !uci_ok(uci.as_bytes()) {
                    return Err(MessageError::BadBody("not a UCI move"));
                }
                if board_from_hex(board).is_none() {
                    return Err(MessageError::BadBody("not a board fingerprint"));
                }
                Ok(())
            }
            OnlineMessage::DrawOffer { ply } | OnlineMessage::BoardMismatch { ply, .. }
                if *ply > u32::from(u16::MAX) =>
            {
                Err(MessageError::BadBody("ply out of range"))
            }
            OnlineMessage::DrawDecline { offer_seq } | OnlineMessage::DrawAccept { offer_seq }
                if *offer_seq == 0 || *offer_seq >= super::MAX_SEQ =>
            {
                Err(MessageError::BadBody("offer out of range"))
            }
            OnlineMessage::Chat { text } => chat_ok(text),
            _ => Ok(()),
        }
    }
}

/// A chat text that can be sent: not blank, at most [`MAX_CHAT_BYTES`] bytes
/// of UTF-8 and [`MAX_CHAT_CHARS`] characters, and no control characters (one
/// line of plain text; the window never renders it as anything else).
pub fn chat_ok(text: &str) -> Result<(), MessageError> {
    if text.trim().is_empty() {
        return Err(MessageError::BadBody("an empty chat message"));
    }
    if text.len() > MAX_CHAT_BYTES {
        return Err(MessageError::BadBody("a chat message over 200 bytes"));
    }
    if text.chars().count() > MAX_CHAT_CHARS {
        return Err(MessageError::BadBody("a chat message over 100 characters"));
    }
    if text.chars().any(char::is_control) {
        return Err(MessageError::BadBody(
            "a control character in a chat message",
        ));
    }
    Ok(())
}

/// `e2e4` or `e7e8q`: squares a1–h8, an optional promotion piece.
pub(super) fn uci_ok(u: &[u8]) -> bool {
    let square = |f: u8, r: u8| (b'a'..=b'h').contains(&f) && (b'1'..=b'8').contains(&r);
    match u {
        [a, b, c, d] => square(*a, *b) && square(*c, *d),
        [a, b, c, d, p] => square(*a, *b) && square(*c, *d) && b"qrbn".contains(p),
        _ => false,
    }
}

/// The first message each side sends in the room's first game.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hello {
    pub protocol: u8,
    /// The version of the game rules the window applies to the log (`log.ts`):
    /// both apps must compute the same game from the same log.
    pub rules: u8,
    pub app_version: String,
    /// The creator's choice; `None` from the joiner.
    pub setup: Option<GameSetup>,
}

/// Agreement data, sent when a side has been quiet for 15–30 s, after a
/// reconnect, and when asked (§8). Not part of the game's log.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Sync {
    /// The highest sequence number the sender has sent in this game.
    pub sent_hi: u64,
    /// The sender's own frames covered by the header's log hash: 1..=own_upto
    /// (those the receiver has acknowledged; the receiver's covered frames
    /// are 1..=the header's `ack`).
    pub own_upto: u64,
    /// "Tell me the stamps you hold for my frames from this one" (0: no).
    pub want_from: u64,
    /// The stamps the sender holds for the receiver's frames, from
    /// `stamps_from` on (0 where it has none).
    pub stamps_from: u64,
    pub stamps: Vec<u64>,
    /// The sender's current position (protocol 2): the moves played in
    /// this game as its log holds them, and the fingerprint of the board
    /// after them (the start position's before any move).
    pub plies: u16,
    pub board: [u8; BOARD_LEN],
}

/// Everything a sealed frame can say.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Message {
    Hello(Hello),
    Ready,
    Sync(Sync),
    Game(OnlineMessage),
    /// A call's signal: logged, but not part of the game.
    Call(CallMessage),
    /// A chat invitation or its answer: logged, but not part of the game.
    ChatSignal(ChatSignal),
    /// The sender's name (empty: none): logged, but not part of the game.
    Name(String),
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum MessageError {
    #[error("unknown message type {0:#04x}")]
    UnknownType(u8),
    #[error("malformed message: {0}")]
    BadBody(&'static str),
}

impl Message {
    pub fn kind(&self) -> u8 {
        match self {
            Message::Hello(_) => kind::HELLO,
            Message::Ready => kind::READY,
            Message::Sync(_) => kind::SYNC,
            Message::Game(g) => g.kind(),
            Message::Call(c) => c.kind(),
            Message::ChatSignal(c) => c.kind(),
            Message::Name(_) => kind::NAME,
        }
    }

    /// Whether it goes in the game's log (with a sequence number): all but `sync`.
    pub fn logged(&self) -> bool {
        !matches!(self, Message::Sync(_))
    }

    /// What the log hash covers of it (`log.rs`): its body, except that a
    /// chat message counts by its place only (zeros), so the hash never
    /// depends on words the session file does not keep.
    pub fn log_body(&self) -> [u8; BODY_LEN] {
        match self {
            Message::Game(OnlineMessage::Chat { .. }) => [0; BODY_LEN],
            // Logged messages always encode (they were read or written as such).
            m => m.encode_body().unwrap_or([0; BODY_LEN]),
        }
    }

    /// Its body bytes (always [`BODY_LEN`]).
    pub fn encode_body(&self) -> Result<[u8; BODY_LEN], MessageError> {
        let mut w = Writer::default();
        match self {
            Message::Hello(h) => {
                let v = h.app_version.as_bytes();
                if v.len() > MAX_APP_VERSION {
                    return Err(MessageError::BadBody("app version too long"));
                }
                w.u8(h.protocol);
                w.u8(h.rules);
                w.u8(v.len() as u8);
                w.bytes(v);
                match &h.setup {
                    None => w.u8(0),
                    Some(s) => {
                        if !s.time_control.valid() {
                            return Err(MessageError::BadBody("time control out of range"));
                        }
                        w.u8(1);
                        w.u16(s.time_control.minutes as u16);
                        w.u16(s.time_control.increment as u16);
                        w.u8(match s.creator_color {
                            Color::White => 0,
                            Color::Black => 1,
                        });
                    }
                }
            }
            Message::Ready => {}
            Message::Sync(s) => {
                if s.stamps.len() > MAX_SYNC_STAMPS {
                    return Err(MessageError::BadBody("too many stamps"));
                }
                w.u64(s.sent_hi);
                w.u64(s.own_upto);
                w.u64(s.want_from);
                w.u64(s.stamps_from);
                w.u16(s.plies);
                w.bytes(&s.board);
                w.u8(s.stamps.len() as u8);
                for &t in &s.stamps {
                    w.u64(t);
                }
            }
            Message::Game(g) => {
                g.check()?;
                match g {
                    OnlineMessage::Move {
                        ply,
                        uci,
                        think_ms,
                        board,
                    } => {
                        w.u16(*ply as u16);
                        w.u8(uci.len() as u8);
                        w.bytes(uci.as_bytes());
                        w.u32(*think_ms);
                        // Checked above: 16 hex digits.
                        w.bytes(&board_from_hex(board).unwrap_or_default());
                    }
                    OnlineMessage::BoardMismatch { ply, on } => {
                        w.u16(*ply as u16);
                        w.u8(match on {
                            MismatchOn::Move => 0,
                            MismatchOn::Sync => 1,
                        });
                    }
                    OnlineMessage::DrawOffer { ply } => w.u16(*ply as u16),
                    OnlineMessage::DrawDecline { offer_seq }
                    | OnlineMessage::DrawAccept { offer_seq } => w.u64(*offer_seq),
                    OnlineMessage::Chat { text } => {
                        // At most 200 bytes (checked above): one length byte.
                        w.u8(text.len() as u8);
                        w.bytes(text.as_bytes());
                    }
                    _ => {}
                }
            }
            Message::Call(c) => {
                w.bytes(&c.call());
                match c {
                    CallMessage::End { why, .. } => w.u8(match why {
                        CallEndWhy::HangUp => 0,
                        CallEndWhy::NoAnswer => 1,
                        CallEndWhy::Failed => 2,
                        CallEndWhy::Lost => 3,
                    }),
                    CallMessage::Pause { paused, .. } => w.u8(u8::from(*paused)),
                    _ => {}
                }
            }
            Message::ChatSignal(c) => w.bytes(&c.chat()),
            Message::Name(name) => {
                if name.len() > MAX_NAME_BYTES {
                    return Err(MessageError::BadBody("name too long"));
                }
                w.u8(name.len() as u8);
                w.bytes(name.as_bytes());
            }
        }
        Ok(w.finish())
    }

    /// Reads a message of type `kind` from its body.
    pub fn decode(kind: u8, body: &[u8; BODY_LEN]) -> Result<Message, MessageError> {
        let mut r = Reader { b: body, at: 0 };
        let m = match kind {
            kind::HELLO => {
                let protocol = r.u8()?;
                let rules = r.u8()?;
                let len = usize::from(r.u8()?);
                if len > MAX_APP_VERSION {
                    return Err(MessageError::BadBody("app version too long"));
                }
                let app_version = std::str::from_utf8(r.bytes(len)?)
                    .map_err(|_| MessageError::BadBody("app version is not UTF-8"))?
                    .to_owned();
                let setup = match r.u8()? {
                    0 => None,
                    1 => {
                        let time_control = TimeControl {
                            minutes: u32::from(r.u16()?),
                            increment: u32::from(r.u16()?),
                        };
                        if !time_control.valid() {
                            return Err(MessageError::BadBody("time control out of range"));
                        }
                        let creator_color = match r.u8()? {
                            0 => Color::White,
                            1 => Color::Black,
                            _ => return Err(MessageError::BadBody("not a colour")),
                        };
                        Some(GameSetup {
                            time_control,
                            creator_color,
                        })
                    }
                    _ => return Err(MessageError::BadBody("bad setup flag")),
                };
                Message::Hello(Hello {
                    protocol,
                    rules,
                    app_version,
                    setup,
                })
            }
            kind::READY => Message::Ready,
            kind::NAME => {
                let len = usize::from(r.u8()?);
                if len > MAX_NAME_BYTES {
                    return Err(MessageError::BadBody("name too long"));
                }
                let name = std::str::from_utf8(r.bytes(len)?)
                    .map_err(|_| MessageError::BadBody("name is not UTF-8"))?
                    .to_owned();
                Message::Name(name)
            }
            kind::SYNC => {
                let sent_hi = r.u64()?;
                let own_upto = r.u64()?;
                let want_from = r.u64()?;
                let stamps_from = r.u64()?;
                let plies = r.u16()?;
                let mut board = [0u8; BOARD_LEN];
                board.copy_from_slice(r.bytes(BOARD_LEN)?);
                let count = usize::from(r.u8()?);
                if count > MAX_SYNC_STAMPS {
                    return Err(MessageError::BadBody("too many stamps"));
                }
                let stamps = (0..count).map(|_| r.u64()).collect::<Result<_, _>>()?;
                Message::Sync(Sync {
                    sent_hi,
                    own_upto,
                    want_from,
                    stamps_from,
                    stamps,
                    plies,
                    board,
                })
            }
            kind::MOVE => {
                let ply = u32::from(r.u16()?);
                let len = usize::from(r.u8()?);
                if !(4..=5).contains(&len) {
                    return Err(MessageError::BadBody("not a UCI move"));
                }
                let uci = String::from_utf8_lossy(r.bytes(len)?).into_owned();
                let think_ms = r.u32()?;
                let mut board = [0u8; BOARD_LEN];
                board.copy_from_slice(r.bytes(BOARD_LEN)?);
                Message::Game(OnlineMessage::Move {
                    ply,
                    uci,
                    think_ms,
                    board: board_hex(&board),
                })
            }
            kind::BOARD_MISMATCH => Message::Game(OnlineMessage::BoardMismatch {
                ply: u32::from(r.u16()?),
                on: match r.u8()? {
                    0 => MismatchOn::Move,
                    1 => MismatchOn::Sync,
                    _ => return Err(MessageError::BadBody("not where a mismatch was found")),
                },
            }),
            kind::DRAW_OFFER => Message::Game(OnlineMessage::DrawOffer {
                ply: u32::from(r.u16()?),
            }),
            kind::DRAW_DECLINE => Message::Game(OnlineMessage::DrawDecline {
                offer_seq: r.u64()?,
            }),
            kind::DRAW_ACCEPT => Message::Game(OnlineMessage::DrawAccept {
                offer_seq: r.u64()?,
            }),
            kind::RESIGN => Message::Game(OnlineMessage::Resign),
            kind::ABORT => Message::Game(OnlineMessage::Abort),
            kind::FLAG_CLAIM => Message::Game(OnlineMessage::FlagClaim),
            kind::REMATCH_OFFER => Message::Game(OnlineMessage::RematchOffer),
            kind::REMATCH_ACCEPT => Message::Game(OnlineMessage::RematchAccept),
            kind::REMATCH_DECLINE => Message::Game(OnlineMessage::RematchDecline),
            kind::LEAVE => Message::Game(OnlineMessage::Leave),
            kind::CHAT => {
                let len = usize::from(r.u8()?);
                if len > MAX_CHAT_BYTES {
                    return Err(MessageError::BadBody("a chat message over 200 bytes"));
                }
                let text = std::str::from_utf8(r.bytes(len)?)
                    .map_err(|_| MessageError::BadBody("a chat message that is not UTF-8"))?
                    .to_owned();
                Message::Game(OnlineMessage::Chat { text })
            }
            kind::CHAT_INVITE..=kind::CHAT_END => {
                let mut chat = [0u8; 16];
                chat.copy_from_slice(r.bytes(16)?);
                Message::ChatSignal(match kind {
                    kind::CHAT_INVITE => ChatSignal::Invite { chat },
                    kind::CHAT_ACCEPT => ChatSignal::Accept { chat },
                    kind::CHAT_DECLINE => ChatSignal::Decline { chat },
                    _ => ChatSignal::End { chat },
                })
            }
            kind::CALL_REQUEST..=kind::CALL_RECONNECT => {
                let mut call = [0u8; 16];
                call.copy_from_slice(r.bytes(16)?);
                Message::Call(match kind {
                    kind::CALL_REQUEST => CallMessage::Request { call },
                    kind::CALL_ACCEPT => CallMessage::Accept { call },
                    kind::CALL_DECLINE => CallMessage::Decline { call },
                    kind::CALL_RECONNECT => CallMessage::Reconnect { call },
                    kind::CALL_END => CallMessage::End {
                        call,
                        why: match r.u8()? {
                            0 => CallEndWhy::HangUp,
                            1 => CallEndWhy::NoAnswer,
                            2 => CallEndWhy::Failed,
                            3 => CallEndWhy::Lost,
                            _ => return Err(MessageError::BadBody("not a reason to end a call")),
                        },
                    },
                    _ => CallMessage::Pause {
                        call,
                        paused: match r.u8()? {
                            0 => false,
                            1 => true,
                            _ => return Err(MessageError::BadBody("not a mute state")),
                        },
                    },
                })
            }
            other => return Err(MessageError::UnknownType(other)),
        };
        if body[r.at..].iter().any(|&b| b != 0) {
            return Err(MessageError::BadBody("bytes after the body"));
        }
        if let Message::Game(g) = &m {
            g.check()?;
        }
        Ok(m)
    }
}

#[derive(Default)]
struct Writer(Vec<u8>);

impl Writer {
    fn u8(&mut self, v: u8) {
        self.0.push(v);
    }
    fn u16(&mut self, v: u16) {
        self.0.extend(v.to_be_bytes());
    }
    fn u32(&mut self, v: u32) {
        self.0.extend(v.to_be_bytes());
    }
    fn u64(&mut self, v: u64) {
        self.0.extend(v.to_be_bytes());
    }
    fn bytes(&mut self, b: &[u8]) {
        self.0.extend_from_slice(b);
    }
    fn finish(self) -> [u8; BODY_LEN] {
        let mut out = [0u8; BODY_LEN];
        // Every body above is at most 1 + 1 + 32 + 1 + 5 (hello),
        // 8 × 4 + 2 + 8 + 1 + 16 × 8 = 171 (sync) or 1 + 200 (chat) bytes.
        out[..self.0.len()].copy_from_slice(&self.0);
        out
    }
}

struct Reader<'a> {
    b: &'a [u8; BODY_LEN],
    at: usize,
}

impl Reader<'_> {
    fn bytes(&mut self, n: usize) -> Result<&[u8], MessageError> {
        let end = self.at + n;
        if end > BODY_LEN {
            return Err(MessageError::BadBody("body too short"));
        }
        let s = &self.b[self.at..end];
        self.at = end;
        Ok(s)
    }
    fn u8(&mut self) -> Result<u8, MessageError> {
        Ok(self.bytes(1)?[0])
    }
    fn u16(&mut self) -> Result<u16, MessageError> {
        let s = self.bytes(2)?;
        Ok(u16::from_be_bytes([s[0], s[1]]))
    }
    fn u32(&mut self) -> Result<u32, MessageError> {
        let s = self.bytes(4)?;
        Ok(u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
    }
    fn u64(&mut self) -> Result<u64, MessageError> {
        let s = self.bytes(8)?;
        let mut a = [0u8; 8];
        a.copy_from_slice(s);
        Ok(u64::from_be_bytes(a))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn every_message() -> Vec<Message> {
        let setup = GameSetup {
            time_control: TimeControl {
                minutes: 5,
                increment: 3,
            },
            creator_color: Color::Black,
        };
        let mut all = vec![
            Message::Hello(Hello {
                protocol: 1,
                rules: 1,
                app_version: "0.6.0".into(),
                setup: Some(setup),
            }),
            Message::Hello(Hello {
                protocol: 1,
                rules: 1,
                app_version: "0.6.0-rc.1".into(),
                setup: None,
            }),
            Message::Ready,
            Message::Name("Asha".into()),
            Message::Name(String::new()),
            Message::Name("अभिराज".into()),
            // The longest: 20 characters of 4 bytes each.
            Message::Name("😀".repeat(MAX_NAME_CHARS)),
            Message::Sync(Sync::default()),
            Message::Sync(Sync {
                sent_hi: 11,
                own_upto: 9,
                want_from: 3,
                stamps_from: 2,
                plies: 65_535,
                board: [0xFF; BOARD_LEN],
                stamps: (0..16).map(|i| 1_765_400_000_000 + i).collect(),
            }),
        ];
        for g in [
            OnlineMessage::Move {
                ply: 0,
                uci: "e2e4".into(),
                think_ms: 1234,
                board: crate::online::message::TEST_BOARD.into(),
            },
            OnlineMessage::Move {
                ply: 65535,
                uci: "a7a8n".into(),
                think_ms: u32::MAX,
                board: crate::online::message::TEST_BOARD.into(),
            },
            OnlineMessage::DrawOffer { ply: 17 },
            OnlineMessage::DrawDecline { offer_seq: 4 },
            OnlineMessage::DrawAccept { offer_seq: 9 },
            OnlineMessage::Resign,
            OnlineMessage::Abort,
            OnlineMessage::FlagClaim,
            OnlineMessage::RematchOffer,
            OnlineMessage::RematchAccept,
            OnlineMessage::RematchDecline,
            OnlineMessage::Leave,
            OnlineMessage::BoardMismatch {
                ply: 0,
                on: MismatchOn::Move,
            },
            OnlineMessage::BoardMismatch {
                ply: 65_535,
                on: MismatchOn::Sync,
            },
            OnlineMessage::Chat { text: "gg".into() },
            OnlineMessage::Chat {
                text: "नमस्ते, good game! 👋".into(),
            },
            OnlineMessage::Chat {
                text: "x".repeat(MAX_CHAT_CHARS),
            },
        ] {
            all.push(Message::Game(g));
        }
        let call = [0xA5; 16];
        for c in [
            CallMessage::Request { call },
            CallMessage::Accept { call },
            CallMessage::Decline { call },
            CallMessage::End {
                call,
                why: CallEndWhy::HangUp,
            },
            CallMessage::End {
                call,
                why: CallEndWhy::NoAnswer,
            },
            CallMessage::End {
                call,
                why: CallEndWhy::Failed,
            },
            CallMessage::End {
                call,
                why: CallEndWhy::Lost,
            },
            CallMessage::Pause { call, paused: true },
            CallMessage::Pause {
                call,
                paused: false,
            },
            CallMessage::Reconnect { call },
        ] {
            all.push(Message::Call(c));
        }
        let chat = [0x5A; 16];
        for c in [
            ChatSignal::Invite { chat },
            ChatSignal::Accept { chat },
            ChatSignal::Decline { chat },
            ChatSignal::End { chat },
        ] {
            all.push(Message::ChatSignal(c));
        }
        all
    }

    fn chat(text: &str) -> Message {
        Message::Game(OnlineMessage::Chat { text: text.into() })
    }

    /// A chat body written by hand: the length byte, then these bytes.
    fn chat_body(bytes: &[u8]) -> [u8; BODY_LEN] {
        let mut body = [0u8; BODY_LEN];
        body[0] = bytes.len() as u8;
        body[1..=bytes.len()].copy_from_slice(bytes);
        body
    }

    #[test]
    fn every_message_round_trips_through_its_body() {
        for m in every_message() {
            let body = m.encode_body().unwrap();
            assert_eq!(Message::decode(m.kind(), &body).unwrap(), m, "{m:?}");
        }
    }

    #[test]
    fn types_are_in_the_designs_ranges() {
        // §7: 0x01–0x0F hello/ready, 0x10–0x1F move/sync, 0x20–0x2F offers,
        // resign, abort, flag claim; 0x30–0x3F rematch and leave; 0x60–0x7F chat;
        // calls 0x80–0x8F (voice-channel-plan.md), outside the lobby's 0x40–0x5F.
        for m in every_message() {
            let k = m.kind();
            let range = match &m {
                Message::Call(_) => 0x80..=0x8F,
                Message::Game(OnlineMessage::Chat { .. }) | Message::ChatSignal(_) => 0x60..=0x7F,
                Message::Hello(_) | Message::Ready | Message::Name(_) => 0x01..=0x0F,
                Message::Sync(_) | Message::Game(OnlineMessage::Move { .. }) => 0x10..=0x1F,
                Message::Game(
                    OnlineMessage::RematchOffer
                    | OnlineMessage::RematchAccept
                    | OnlineMessage::RematchDecline
                    | OnlineMessage::Leave,
                ) => 0x30..=0x3F,
                Message::Game(_) => 0x20..=0x2F,
            };
            assert!(range.contains(&k), "{m:?} is {k:#x}");
        }
        assert!(!Message::Sync(Sync::default()).logged());
        assert!(Message::Ready.logged());
    }

    /// Hand-written bytes for every message (online-testing.md, 12): a change
    /// to any encoding, or to the rules version, must show up here.
    #[test]
    fn golden_vectors() {
        let setup = GameSetup {
            time_control: TimeControl {
                minutes: 5,
                increment: 3,
            },
            creator_color: Color::Black,
        };
        let cases: Vec<(Message, u8, &str)> = vec![
            (
                Message::Hello(Hello {
                    protocol: 1,
                    rules: RULES_VERSION,
                    app_version: "0.6.0".into(),
                    setup: Some(setup),
                }),
                0x01,
                // protocol 1, rules 1, "0.6.0" (5 bytes), setup: 5 min, 3 s, black
                "01 01 05 302e362e30 01 0005 0003 01",
            ),
            (
                Message::Hello(Hello {
                    protocol: 1,
                    rules: RULES_VERSION,
                    app_version: "1".into(),
                    setup: None,
                }),
                0x01,
                "01 01 01 31 00",
            ),
            (Message::Ready, 0x02, ""),
            (
                Message::Game(OnlineMessage::Move {
                    ply: 3,
                    uci: "g1f3".into(),
                    think_ms: 1500,
                    board: crate::online::message::TEST_BOARD.into(),
                }),
                0x10,
                // ply, the UCI's length and letters, think ms, the board's 8 bytes.
                "0003 04 67316633 000005dc 0123456789abcdef",
            ),
            (
                Message::Sync(Sync {
                    sent_hi: 7,
                    own_upto: 6,
                    want_from: 2,
                    stamps_from: 5,
                    stamps: vec![0x0102],
                    plies: 0x0115,
                    board: [0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5, 0xA6, 0xA7],
                }),
                0x11,
                // four seqs, then the plies and the board, then the stamps.
                "0000000000000007 0000000000000006 0000000000000002 0000000000000005 0115 a0a1a2a3a4a5a6a7 01 0000000000000102",
            ),
            (
                Message::Game(OnlineMessage::BoardMismatch {
                    ply: 0x0102,
                    on: MismatchOn::Move,
                }),
                0x26,
                "0102 00",
            ),
            (
                Message::Game(OnlineMessage::BoardMismatch {
                    ply: 7,
                    on: MismatchOn::Sync,
                }),
                0x26,
                "0007 01",
            ),
            (
                Message::Game(OnlineMessage::DrawOffer { ply: 9 }),
                0x20,
                "0009",
            ),
            (
                Message::Game(OnlineMessage::DrawDecline { offer_seq: 4 }),
                0x21,
                "0000000000000004",
            ),
            (
                Message::Game(OnlineMessage::DrawAccept { offer_seq: 4 }),
                0x22,
                "0000000000000004",
            ),
            (Message::Game(OnlineMessage::Resign), 0x23, ""),
            (Message::Game(OnlineMessage::Abort), 0x24, ""),
            (Message::Game(OnlineMessage::FlagClaim), 0x25, ""),
            (Message::Game(OnlineMessage::RematchOffer), 0x30, ""),
            (Message::Game(OnlineMessage::RematchAccept), 0x31, ""),
            (Message::Game(OnlineMessage::RematchDecline), 0x32, ""),
            (Message::Game(OnlineMessage::Leave), 0x33, ""),
            // Chat: the length, then the UTF-8 ("gg"; "é" is two bytes, "👋" four).
            (chat("gg"), 0x60, "02 6767"),
            (chat("é👋"), 0x60, "06 c3a9 f09f918b"),
            // Chat invitations: the chat's 16 bytes, nothing more.
            (
                Message::ChatSignal(ChatSignal::Invite { chat: CALL }),
                0x61,
                "000102030405060708090a0b0c0d0e0f",
            ),
            (
                Message::ChatSignal(ChatSignal::Accept { chat: CALL }),
                0x62,
                "000102030405060708090a0b0c0d0e0f",
            ),
            (
                Message::ChatSignal(ChatSignal::Decline { chat: CALL }),
                0x63,
                "000102030405060708090a0b0c0d0e0f",
            ),
            (
                Message::ChatSignal(ChatSignal::End { chat: CALL }),
                0x64,
                "000102030405060708090a0b0c0d0e0f",
            ),
            // Calls: the call's 16 bytes, then the reason or the mute state.
            (
                Message::Call(CallMessage::Request { call: CALL }),
                0x80,
                "000102030405060708090a0b0c0d0e0f",
            ),
            (
                Message::Call(CallMessage::Accept { call: CALL }),
                0x81,
                "000102030405060708090a0b0c0d0e0f",
            ),
            (
                Message::Call(CallMessage::Decline { call: CALL }),
                0x82,
                "000102030405060708090a0b0c0d0e0f",
            ),
            (
                Message::Call(CallMessage::End {
                    call: CALL,
                    why: CallEndWhy::NoAnswer,
                }),
                0x83,
                "000102030405060708090a0b0c0d0e0f 01",
            ),
            (
                Message::Call(CallMessage::End {
                    call: CALL,
                    why: CallEndWhy::Failed,
                }),
                0x83,
                "000102030405060708090a0b0c0d0e0f 02",
            ),
            (
                Message::Call(CallMessage::Pause {
                    call: CALL,
                    paused: true,
                }),
                0x84,
                "000102030405060708090a0b0c0d0e0f 01",
            ),
            (
                Message::Call(CallMessage::End {
                    call: CALL,
                    why: CallEndWhy::Lost,
                }),
                0x83,
                "000102030405060708090a0b0c0d0e0f 03",
            ),
            (
                Message::Call(CallMessage::Reconnect { call: CALL }),
                0x85,
                "000102030405060708090a0b0c0d0e0f",
            ),
        ];
        assert_eq!(RULES_VERSION, 1);
        for (m, k, hex_text) in cases {
            let want = hex::decode(hex_text.replace(' ', "")).unwrap();
            let body = m.encode_body().unwrap();
            assert_eq!(m.kind(), k, "{m:?}");
            assert_eq!(&body[..want.len()], &want[..], "{m:?}");
            assert!(body[want.len()..].iter().all(|&b| b == 0), "{m:?}");
            assert_eq!(Message::decode(k, &body).unwrap(), m);
        }
    }

    const CALL: CallId = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

    #[test]
    fn call_bodies_with_a_bad_reason_or_mute_state_are_refused() {
        let mut body = [0u8; BODY_LEN];
        body[16] = 4;
        assert_eq!(
            Message::decode(kind::CALL_END, &body),
            Err(MessageError::BadBody("not a reason to end a call"))
        );
        body[16] = 2;
        assert!(Message::decode(kind::CALL_PAUSE, &body).is_err());
        // A request has nothing after the call.
        body[16] = 1;
        assert!(Message::decode(kind::CALL_REQUEST, &body).is_err());
        body[16] = 0;
        assert_eq!(
            Message::decode(kind::CALL_REQUEST, &body),
            Ok(Message::Call(CallMessage::Request { call: [0; 16] }))
        );
        assert!(Message::Call(CallMessage::Decline { call: CALL }).logged());
    }

    #[test]
    fn a_chat_signal_is_its_chat_and_nothing_after() {
        let mut body = [0u8; BODY_LEN];
        body[..16].copy_from_slice(&CALL);
        for k in kind::CHAT_INVITE..=kind::CHAT_END {
            let m = Message::decode(k, &body).unwrap();
            assert!(matches!(m, Message::ChatSignal(s) if s.chat() == CALL && s.kind() == k));
            assert!(m.logged());
            // Its body counts in the log hash as it is (no words in it).
            assert_eq!(m.log_body(), body);
        }
        body[16] = 1;
        for k in kind::CHAT_INVITE..=kind::CHAT_END {
            assert_eq!(
                Message::decode(k, &body),
                Err(MessageError::BadBody("bytes after the body"))
            );
        }
    }

    #[test]
    fn the_hello_version_says_the_app_takes_calls_chat_invitations_and_names_and_old_ones_do_not() {
        assert_eq!(hello_version("0.8.4"), "0.8.4+calls.chat.names");
        assert_eq!(hello_version("0.7.0+abc"), "0.7.0+abc.calls.chat.names");
        assert!(supports_calls(&hello_version("0.7.0")));
        assert!(asks_before_chat(&hello_version("0.7.0")));
        assert!(takes_names(&hello_version("0.7.0")));
        // 0.7.0 to 0.8.3 said calls and chat: they take no names.
        assert!(!takes_names("0.8.3+calls.chat"));
        assert!(supports_calls("0.8.3+calls.chat") && asks_before_chat("0.8.3+calls.chat"));
        assert!(takes_names("0.8.4+names") && !supports_calls("0.8.4+names"));
        assert!(supports_calls("0.7.0+abc.calls"));
        assert!(supports_calls("1.0.0-rc.1+calls.more"));
        // Each mark on its own: one does not imply the other.
        assert!(asks_before_chat("0.7.0+chat") && !supports_calls("0.7.0+chat"));
        assert!(!asks_before_chat("0.7.0+calls"));
        // 0.6.0 (and anything without the mark) cannot.
        for old in [
            "0.6.0",
            "0.6.0-rc.1",
            "calls",
            "chat",
            "0.7.0-chat",
            "0.7.0+call",
            "0.7.0+callsx",
            "0.7.0+chats",
            "0.7.0+xchat",
            "0.8.4+name",
            "0.8.4-names",
            "",
        ] {
            assert!(!supports_calls(old), "{old}");
            assert!(!asks_before_chat(old), "{old}");
            assert!(!takes_names(old), "{old}");
        }
        // Too long to carry the marks: the version alone (hello's limit is
        // 32 bytes), never some marks without the others.
        let longest = "1".repeat(15);
        assert_eq!(
            hello_version(&longest),
            format!("{longest}+calls.chat.names")
        );
        assert_eq!(hello_version(&longest).len(), MAX_APP_VERSION);
        let too_long = "1".repeat(16);
        assert_eq!(hello_version(&too_long), too_long);
        assert!(!supports_calls(&hello_version(&too_long)));
        assert!(!asks_before_chat(&hello_version(&too_long)));
        assert!(!takes_names(&hello_version(&too_long)));
        let long = "1".repeat(30);
        assert_eq!(hello_version(&long), long);
        assert!(!supports_calls(&hello_version(&long)));
        // The marked version still fits in a hello.
        let hello = Message::Hello(Hello {
            protocol: 1,
            rules: RULES_VERSION,
            app_version: hello_version("0.7.0"),
            setup: None,
        });
        assert_eq!(
            Message::decode(kind::HELLO, &hello.encode_body().unwrap()).unwrap(),
            hello
        );
    }

    #[test]
    fn a_name_is_a_length_byte_and_its_utf8_at_most_80_bytes_and_anything_else_is_refused() {
        let body = Message::Name("Asha".into()).encode_body().unwrap();
        assert_eq!(&body[..5], &[4, b'A', b's', b'h', b'a']);
        assert!(body[5..].iter().all(|&b| b == 0));
        // 81 bytes: never written, never read.
        assert!(
            Message::Name("a".repeat(MAX_NAME_BYTES + 1))
                .encode_body()
                .is_err()
        );
        let mut long = [0u8; BODY_LEN];
        long[0] = (MAX_NAME_BYTES + 1) as u8;
        long[1..=MAX_NAME_BYTES + 1].fill(b'a');
        assert!(Message::decode(kind::NAME, &long).is_err());
        let mut not_text = [0u8; BODY_LEN];
        not_text[..3].copy_from_slice(&[2, 0xC3, 0x28]);
        assert!(Message::decode(kind::NAME, &not_text).is_err());
        // A byte after the name: refused, as for every message.
        let mut after = Message::Name("Asha".into()).encode_body().unwrap();
        after[6] = 1;
        assert!(Message::decode(kind::NAME, &after).is_err());
        // Logged like chat and calls (sequenced, acknowledged, resent), never part of the game.
        assert!(Message::Name("Asha".into()).logged());
    }

    #[test]
    fn a_name_is_shown_cleaned_the_same_way_as_the_window_cleans_it() {
        // The same cases as src/features/settings/playerName.test.ts.
        for (raw, shown) in [
            ("Asha", Some("Asha")),
            ("  Asha   Rao  ", Some("Asha Rao")),
            ("Asha\tRao\n", Some("Asha Rao")),
            ("अभिराज", Some("अभिराज")),
            // Devanagari keeps its joiners; emoji sequences too.
            ("क्\u{200D}ष", Some("क्\u{200D}ष")),
            ("👩\u{200D}💻 Asha", Some("👩\u{200D}💻 Asha")),
            // Text that hides or reorders itself loses those characters.
            ("Asha\u{202E}ahsA", Some("AshaahsA")),
            ("\u{2066}Asha\u{2069}", Some("Asha")),
            ("A\u{200B}sha\u{FEFF}", Some("Asha")),
            ("Asha\u{0007}", Some("Asha")),
            // At most 20 characters, never ending with a space.
            ("abcdefghijklmnopqrstuvwxyz", Some("abcdefghijklmnopqrst")),
            ("abcdefghijklmnopqrs tuv", Some("abcdefghijklmnopqrs")),
            ("abcdefghijklmnopqr stuv", Some("abcdefghijklmnopqr s")),
            (
                "😀".repeat(25).leak(),
                Some("😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀"),
            ),
            ("", None),
            ("   ", None),
            ("\u{202E}\u{200B}", None),
        ] {
            assert_eq!(clean_name(raw).as_deref(), shown, "{raw:?}");
        }
    }

    #[test]
    fn a_move_is_written_as_the_design_says() {
        let body = Message::Game(OnlineMessage::Move {
            ply: 0x0102,
            uci: "e7e8q".into(),
            think_ms: 0x0A0B0C0D,
            board: crate::online::message::TEST_BOARD.into(),
        })
        .encode_body()
        .unwrap();
        assert_eq!(
            &body[..20],
            &[
                0x01, 0x02, 5, b'e', b'7', b'e', b'8', b'q', 0x0A, 0x0B, 0x0C, 0x0D, 0x01, 0x23,
                0x45, 0x67, 0x89, 0xAB, 0xCD, 0xEF
            ]
        );
        assert!(body[20..].iter().all(|&b| b == 0));
    }

    #[test]
    fn a_board_is_16_lowercase_hex_digits_and_the_start_position_has_a_known_one() {
        // SHA-256 of the starting position's first four FEN fields, its first
        // 8 bytes (worked out separately: Python's hashlib, and the window's
        // own SHA-256 with chessops' FEN in board.test.ts).
        assert_eq!(board_hex(&board_of(START_FEN4)), "05bd4852088c5cfd");
        assert_eq!(
            board_from_hex("05bd4852088c5cfd"),
            Some(board_of(START_FEN4))
        );
        for bad in [
            "",
            "05bd4852088c5cf",
            "05bd4852088c5cfd0",
            "05BD4852088C5CFD",
            "05bd4852088c5cfg",
            "05bd4852088c5cf ",
        ] {
            assert_eq!(board_from_hex(bad), None, "{bad:?}");
            let m = OnlineMessage::Move {
                ply: 0,
                uci: "e2e4".into(),
                think_ms: 0,
                board: bad.into(),
            };
            assert_eq!(
                m.check(),
                Err(MessageError::BadBody("not a board fingerprint"))
            );
        }
        // A mismatch's place byte: 0 move, 1 sync, nothing else.
        let mut body = [0u8; BODY_LEN];
        body[2] = 2;
        assert_eq!(
            Message::decode(kind::BOARD_MISMATCH, &body),
            Err(MessageError::BadBody("not where a mismatch was found"))
        );
        assert!(
            OnlineMessage::BoardMismatch {
                ply: 70_000,
                on: MismatchOn::Move
            }
            .check()
            .is_err()
        );
        // JSON for the window.
        assert_eq!(
            serde_json::to_string(&OnlineMessage::BoardMismatch {
                ply: 12,
                on: MismatchOn::Sync
            })
            .unwrap(),
            r#"{"type":"boardMismatch","ply":12,"on":"sync"}"#
        );
    }

    #[test]
    fn reserved_and_unknown_types_are_refused() {
        // Lobby (0x40–0x5F), the rest of chat's range (0x65–0x7F), the rest of
        // the calls' (0x86–0x8F) and 0x90–0xFF are reserved; so are the unused
        // numbers inside the other ranges.
        let known = [
            0x01, 0x02, 0x03, 0x10, 0x11, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x30, 0x31,
            0x32, 0x33, 0x60, 0x61, 0x62, 0x63, 0x64, 0x80, 0x81, 0x82, 0x83, 0x84, 0x85,
        ];
        for k in 0..=255u8 {
            if known.contains(&k) {
                continue;
            }
            assert_eq!(
                Message::decode(k, &[0; BODY_LEN]),
                Err(MessageError::UnknownType(k))
            );
        }
    }

    #[test]
    fn bytes_after_the_body_are_refused() {
        for m in every_message() {
            let mut body = m.encode_body().unwrap();
            body[BODY_LEN - 1] = 1;
            assert!(Message::decode(m.kind(), &body).is_err(), "{m:?}");
        }
    }

    #[test]
    fn malformed_moves_and_setups_are_refused() {
        for uci in ["e2e", "e2e4e5", "i2e4", "e9e4", "e2e4k", "E2E4", "e2e4Q"] {
            let m = OnlineMessage::Move {
                ply: 1,
                uci: uci.into(),
                think_ms: 0,
                board: crate::online::message::TEST_BOARD.into(),
            };
            assert!(m.check().is_err(), "{uci}");
            assert!(Message::Game(m).encode_body().is_err());
        }
        let m = OnlineMessage::Move {
            ply: 65536,
            uci: "e2e4".into(),
            think_ms: 0,
            board: crate::online::message::TEST_BOARD.into(),
        };
        assert!(m.check().is_err());
        assert!(OnlineMessage::DrawOffer { ply: 70000 }.check().is_err());
        assert!(OnlineMessage::DrawAccept { offer_seq: 0 }.check().is_err());
        assert!(
            OnlineMessage::DrawDecline {
                offer_seq: super::super::MAX_SEQ
            }
            .check()
            .is_err()
        );
        for (minutes, increment) in [(0, 0), (181, 0), (5, 61)] {
            let hello = Message::Hello(Hello {
                protocol: 1,
                rules: 1,
                app_version: "x".into(),
                setup: Some(GameSetup {
                    time_control: TimeControl { minutes, increment },
                    creator_color: Color::White,
                }),
            });
            assert!(hello.encode_body().is_err());
            // And written by hand: refused when read.
            let mut body = [0u8; BODY_LEN];
            body[..10].copy_from_slice(&[
                1,
                1,
                1,
                b'x',
                1,
                (minutes >> 8) as u8,
                minutes as u8,
                0,
                increment as u8,
                0,
            ]);
            assert!(Message::decode(kind::HELLO, &body).is_err());
        }
        let long = Message::Hello(Hello {
            protocol: 1,
            rules: 1,
            app_version: "x".repeat(33),
            setup: None,
        });
        assert!(long.encode_body().is_err());
        let mut body = [0u8; BODY_LEN];
        body[2] = 33;
        assert!(Message::decode(kind::HELLO, &body).is_err());
        // A bad colour and a bad setup flag.
        let mut body = [0u8; BODY_LEN];
        body[..10].copy_from_slice(&[1, 1, 0, 1, 0, 5, 0, 0, 7, 0]);
        assert!(Message::decode(kind::HELLO, &body).is_err());
        body[..4].copy_from_slice(&[1, 1, 0, 2]);
        assert!(Message::decode(kind::HELLO, &body).is_err());
        // Invalid UTF-8 in the version.
        let mut body = [0u8; BODY_LEN];
        body[..5].copy_from_slice(&[1, 1, 1, 0xFF, 0]);
        assert!(Message::decode(kind::HELLO, &body).is_err());
        // A sync claiming 17 stamps (after its four seqs, plies and board).
        let mut body = [0u8; BODY_LEN];
        body[42] = 17;
        assert!(Message::decode(kind::SYNC, &body).is_err());
        let too_many = Message::Sync(Sync {
            stamps: vec![1; 17],
            ..Sync::default()
        });
        assert!(too_many.encode_body().is_err());
    }

    #[test]
    fn a_chat_of_100_ascii_characters_fits_and_101_does_not() {
        let hundred = "a".repeat(100);
        let m = chat(&hundred);
        let body = m.encode_body().unwrap();
        assert_eq!(body[0], 100);
        assert_eq!(&body[1..101], hundred.as_bytes());
        assert!(body[101..].iter().all(|&b| b == 0));
        assert_eq!(Message::decode(kind::CHAT, &body).unwrap(), m);
        let over = "a".repeat(101);
        assert!(chat(&over).encode_body().is_err());
        assert!(Message::decode(kind::CHAT, &chat_body(over.as_bytes())).is_err());
    }

    #[test]
    fn hindi_fits_by_bytes_66_three_byte_characters_but_not_67() {
        // "क" (U+0915) is three bytes of UTF-8: 66 of them are 198 bytes and
        // 66 characters; 67 are 201 bytes, over the 200 bytes, though under 100 characters.
        let ka = "क";
        assert_eq!(ka.len(), 3);
        let fits = ka.repeat(66);
        assert_eq!((fits.len(), fits.chars().count()), (198, 66));
        let m = chat(&fits);
        let body = m.encode_body().unwrap();
        assert_eq!(body[0], 198);
        assert_eq!(Message::decode(kind::CHAT, &body).unwrap(), m);
        let over = ka.repeat(67);
        assert_eq!((over.len(), over.chars().count()), (201, 67));
        assert_eq!(
            chat(&over).encode_body(),
            Err(MessageError::BadBody("a chat message over 200 bytes"))
        );
        // Written by hand, 201 bytes cannot even be stated in its length
        // byte without going past 200: refused when read.
        let mut body = [0u8; BODY_LEN];
        body[0] = 201;
        body[1..202].copy_from_slice(over.as_bytes());
        assert!(Message::decode(kind::CHAT, &body).is_err());
    }

    #[test]
    fn emoji_count_as_one_character_each_and_four_bytes() {
        let wave = "👋";
        assert_eq!((wave.len(), wave.chars().count()), (4, 1));
        // 50 emoji: 200 bytes, 50 characters: fits exactly.
        let fifty = wave.repeat(50);
        let m = chat(&fifty);
        assert_eq!(
            Message::decode(kind::CHAT, &m.encode_body().unwrap()).unwrap(),
            m
        );
        assert!(chat(&wave.repeat(51)).encode_body().is_err());
        // A flag and a family are several characters each (scalar values, as
        // the window counts them too).
        let family = "👨‍👩‍👧";
        assert_eq!(family.chars().count(), 5);
        let m = chat(family);
        assert_eq!(
            Message::decode(kind::CHAT, &m.encode_body().unwrap()).unwrap(),
            m
        );
    }

    #[test]
    fn a_chat_over_100_characters_is_refused_even_within_200_bytes() {
        // 101 two-byte characters would be 202 bytes; 99 ASCII + 2 "é" is 101
        // characters in 103 bytes: refused by its characters.
        let text = format!("{}éé", "a".repeat(99));
        assert_eq!((text.len(), text.chars().count()), (103, 101));
        assert_eq!(
            chat(&text).encode_body(),
            Err(MessageError::BadBody("a chat message over 100 characters"))
        );
        assert!(Message::decode(kind::CHAT, &chat_body(text.as_bytes())).is_err());
    }

    #[test]
    fn invalid_utf8_is_refused_when_read() {
        for bytes in [
            &[0xFF][..],
            &[0xC3][..],                   // a two-byte character cut short
            &[0xE0, 0x80, 0x80][..],       // an overlong encoding
            &[0xED, 0xA0, 0x80][..],       // a UTF-16 surrogate
            &[b'o', b'k', 0xF0, 0x9F][..], // an emoji cut short
        ] {
            assert_eq!(
                Message::decode(kind::CHAT, &chat_body(bytes)),
                Err(MessageError::BadBody("a chat message that is not UTF-8")),
                "{bytes:?}"
            );
        }
    }

    #[test]
    fn empty_blank_and_control_characters_are_refused() {
        for text in [
            "",
            " ",
            "   \u{3000}",
            "two\nlines",
            "tab\there",
            "nul\0",
            "bell\u{7}",
            "c1\u{85}",
        ] {
            assert!(chat(text).encode_body().is_err(), "{text:?}");
            assert!(
                Message::decode(kind::CHAT, &chat_body(text.as_bytes())).is_err(),
                "{text:?}"
            );
        }
        // A length of zero, read.
        assert!(Message::decode(kind::CHAT, &[0; BODY_LEN]).is_err());
        // Markup is just text: it travels as typed, and the window shows it as text.
        let m = chat("<b>bold</b> <a href=\"https://x\">x</a>");
        assert_eq!(
            Message::decode(kind::CHAT, &m.encode_body().unwrap()).unwrap(),
            m
        );
    }

    #[test]
    fn the_log_hash_counts_a_chat_by_its_place_not_its_words() {
        assert_eq!(chat("gg").log_body(), [0; BODY_LEN]);
        assert_eq!(chat("gg").log_body(), chat("well played").log_body());
        let mv = Message::Game(OnlineMessage::Move {
            ply: 0,
            uci: "e2e4".into(),
            think_ms: 1,
            board: crate::online::message::TEST_BOARD.into(),
        });
        assert_eq!(mv.log_body(), mv.encode_body().unwrap());
    }

    #[test]
    fn colours_swap_each_game() {
        let s = GameSetup {
            time_control: TimeControl {
                minutes: 3,
                increment: 2,
            },
            creator_color: Color::White,
        };
        assert_eq!(s.creator_color_in(1), Color::White);
        assert_eq!(s.creator_color_in(2), Color::Black);
        assert_eq!(s.creator_color_in(3), Color::White);
        assert_eq!(Color::Black.other(), Color::White);
    }

    #[test]
    fn game_messages_are_json_for_the_window() {
        let m = OnlineMessage::Move {
            ply: 3,
            uci: "g1f3".into(),
            think_ms: 1500,
            board: crate::online::message::TEST_BOARD.into(),
        };
        assert_eq!(
            serde_json::to_string(&m).unwrap(),
            r#"{"type":"move","ply":3,"uci":"g1f3","thinkMs":1500,"board":"0123456789abcdef"}"#
        );
        assert_eq!(
            serde_json::to_string(&OnlineMessage::DrawAccept { offer_seq: 4 }).unwrap(),
            r#"{"type":"drawAccept","offerSeq":4}"#
        );
        assert_eq!(
            serde_json::to_string(&OnlineMessage::FlagClaim).unwrap(),
            r#"{"type":"flagClaim"}"#
        );
        let back: OnlineMessage = serde_json::from_str(r#"{"type":"drawOffer","ply":12}"#).unwrap();
        assert_eq!(back, OnlineMessage::DrawOffer { ply: 12 });
        assert_eq!(
            serde_json::to_string(&OnlineMessage::Chat {
                text: "<b>hi</b>".into()
            })
            .unwrap(),
            r#"{"type":"chat","text":"<b>hi</b>"}"#
        );
    }

    proptest! {
        /// Any text either goes and comes back unchanged or is refused, by
        /// the same rule on both ends; nothing panics.
        #[test]
        fn any_chat_text_round_trips_or_is_refused(text in "\\PC{0,120}|.{0,80}|[\\x00-\\x7F]{0,210}|\\p{Devanagari}{0,70}") {
            let m = chat(&text);
            match m.encode_body() {
                Ok(body) => {
                    prop_assert!(chat_ok(&text).is_ok());
                    prop_assert!(text.len() <= MAX_CHAT_BYTES && text.chars().count() <= MAX_CHAT_CHARS);
                    prop_assert_eq!(Message::decode(kind::CHAT, &body), Ok(m));
                }
                Err(_) => {
                    prop_assert!(chat_ok(&text).is_err());
                    let fits = text.len() <= MAX_CHAT_BYTES
                        && text.chars().count() <= MAX_CHAT_CHARS
                        && !text.trim().is_empty()
                        && !text.chars().any(char::is_control);
                    prop_assert!(!fits, "refused though it fits: {:?}", text);
                }
            }
        }

        /// Any chat body bytes: read, or refused, never a panic; what reads writes back the same.
        #[test]
        fn any_chat_body_reads_or_is_refused(len in 0usize..=255, bytes in proptest::collection::vec(any::<u8>(), 255)) {
            let mut body = [0u8; BODY_LEN];
            body[0] = len as u8;
            body[1..=len].copy_from_slice(&bytes[..len]);
            if let Ok(m) = Message::decode(kind::CHAT, &body) {
                prop_assert_eq!(m.encode_body().unwrap(), body);
            }
        }

        #[test]
        fn decoding_any_body_never_panics(k in any::<u8>(), bytes in proptest::collection::vec(any::<u8>(), BODY_LEN)) {
            let mut body = [0u8; BODY_LEN];
            body.copy_from_slice(&bytes);
            if let Ok(m) = Message::decode(k, &body) {
                // Whatever reads must write back to the same bytes.
                prop_assert_eq!(m.encode_body().unwrap(), body);
            }
        }
    }
}

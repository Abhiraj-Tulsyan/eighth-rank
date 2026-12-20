//! Teacher/student sessions. One WebSocket, one independent authenticated
//! channel per student. Only the teacher publishes positions and the roster.
//! A new student receives both boards directly. The session stays in memory.
use super::{
    PROTOCOL_VERSION, Role,
    code::GameCode,
    frame::{self, Handshake, Plaintext},
    keys::{self, RoomKeys},
    message::{BODY_LEN, board_from_hex, board_hex, board_of, chat_ok, clean_name, uci_ok},
    pake::{DefaultPake, Pake},
    relay::{PACE_BURST, PACE_PER_SECOND, Pacer},
    transport::{Connector, Incoming, Link, Outgoing},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::Mutex, time::Duration};
use tokio::sync::mpsc;

const DISCONNECTED: &str = "The session disconnected. Start or join again.";
const INVALID: &str = "The session sent an invalid update.";
const WRONG: &str = "The session code is incorrect. Check it with the teacher.";
// Students in one class (owner, 2026-12-20). The relay's maximum: the create
// URL asks for it and the relay sizes the teacher's allowance to match.
const LIMIT: usize = 25;
// Score rows in one packet. Worst-case rows fill BODY_LEN at 22, and 0.9.5
// students accept at most 10, so larger classes send several packets.
const SCORE_ROWS: usize = 10;
const MAX_ANNOTATIONS: usize = 12;
// Bound an unfinished history even if the sender never sends its board.
// Larger than a legal game of 150 plies between each pawn move or capture.
const MAX_LINE_BYTES: usize = 128 * 1024;
const INLINE_LINE_BYTES: usize = 64;

// The window packs two six-bit squares and a two-bit brush. Two equal
// squares make a circle. The remaining two bits must be zero.
fn valid_annotations(items: &[u16]) -> bool {
    items.len() <= MAX_ANNOTATIONS && items.iter().all(|&item| item < 1 << 14)
}

#[derive(Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum ClassroomUpdate {
    Board(SessionPosition),
    Background(SessionPosition),
    Propose(SessionMove),
    Attempt(PuzzleAttempt),
    Puzzle { to: u32, notice: PuzzleNotice },
    Chat { to: Option<u32>, text: String },
    Mute(bool),
    Annotations(Vec<u16>),
}

/// Only these two requests can come from a solver. The encrypted channel
/// identifies the student, and a retry has its own sequence number.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct PuzzleAttempt {
    pub round: u32,
    pub step: u8,
    pub seq: u32,
    pub action: PuzzleAction,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PuzzleAction {
    Move { uci: String },
    Hint { grant: u32 },
}

impl PuzzleAttempt {
    fn valid(&self) -> bool {
        self.round > 0
            && self.seq > 0
            && self.step < 59
            && self.step.is_multiple_of(2)
            && match &self.action {
                PuzzleAction::Move { uci } => uci_ok(uci.as_bytes()),
                PuzzleAction::Hint { .. } => true,
            }
    }
}

/// A message for exactly one student. Start contains no answers. During
/// play even a correct attempt can receive at most one opponent reply.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct PuzzleNotice {
    pub round: u32,
    pub data: PuzzleData,
}

// Only a seat and signed points may cross the classroom connection.
// Attempts, mistakes, hints and time stay on the teacher's device.
type PuzzleRow = (u32, i32);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PuzzleData {
    Start {
        fen: String,
        goal: u8,
        total: u8,
        remaining: u32,
        allowed: bool,
        active: bool,
        closed: bool,
    },
    Tab {
        active: bool,
    },
    Allow {
        grant: u32,
        allowed: bool,
    },
    Hint {
        seq: u32,
        step: u8,
        grant: u32,
        mark: String,
    },
    Answer {
        seq: u32,
        step: u8,
        correct: bool,
        reply: String,
    },
    Stop,
    Review {
        line: String,
        motif: u8,
    },
    Drawings {
        ply: u8,
        marks: Vec<u16>,
    },
    // A replacement can join mid-round. Keep the same per-packet bound
    // even when more than SCORE_ROWS different seats played over the whole round.
    ScorePart {
        scores: Vec<PuzzleRow>,
    },
    // A published score can refer to someone outside the live roster.
    ScoreName {
        id: u32,
        name: String,
    },
    Results {
        scores: Vec<PuzzleRow>,
    },
    Recap {
        // Late joiners get one entry per completed round. None means private.
        scores: Option<Vec<PuzzleRow>>,
    },
    Solution {
        // Sent only after Reveal. Independent of the teacher's review cursor.
        fen: String,
        line: String,
        notify: bool,
    },
    Clear,
}

impl PuzzleNotice {
    fn valid(&self) -> bool {
        self.round > 0
            && match &self.data {
                PuzzleData::Start {
                    fen,
                    total,
                    remaining,
                    closed,
                    ..
                } => {
                    fen.len() <= 100
                        && fen.split(' ').count() == 6
                        && (1..=30).contains(total)
                        && *closed == (*remaining == 0)
                        && *remaining <= 600_000
                }
                PuzzleData::Hint { mark, .. } => match mark.as_bytes() {
                    [b'a'..=b'h', b'1'..=b'8'] => true,
                    m => m.len() == 4 && uci_ok(m),
                },
                PuzzleData::Answer { correct, reply, .. } => {
                    reply.is_empty() || (*correct && uci_ok(reply.as_bytes()))
                }
                PuzzleData::Review { line, .. } => {
                    line.is_empty()
                        || (line.split(' ').count() <= 59
                            && line.split(' ').all(|m| uci_ok(m.as_bytes())))
                }
                PuzzleData::Drawings { ply, marks } => *ply <= 59 && valid_annotations(marks),
                PuzzleData::Solution { fen, line, .. } => {
                    fen.len() <= 100
                        && fen.split(' ').count() == 6
                        && line.split(' ').count() <= 59
                        && line.split(' ').all(|m| uci_ok(m.as_bytes()))
                        && serde_json::to_vec(&Packet::Puzzle(self.clone()))
                            .is_ok_and(|body| body.len() <= BODY_LEN)
                }
                PuzzleData::ScoreName { id, name } => {
                    *id > 0 && clean_name(name).as_ref() == Some(name)
                }
                PuzzleData::ScorePart { scores }
                | PuzzleData::Results { scores }
                | PuzzleData::Recap {
                    scores: Some(scores),
                } => {
                    scores.len() <= SCORE_ROWS
                        && scores.iter().enumerate().all(|(i, &(id, points))| {
                            id > 0
                                && (-65_535..=10).contains(&points)
                                && !scores[..i].iter().any(|row| row.0 == id)
                        })
                }
                _ => true,
            }
    }
}

/// A side belongs to seat zero (teacher) until the teacher assigns it.
/// The revision identifies a visit to a position with these permissions.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct SessionControl {
    pub white: u32,
    pub black: u32,
    pub revision: u32,
}

/// Only a proposal. The sender's seat comes from the authenticated channel.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct SessionMove {
    pub uci: String,
    pub fingerprint: String,
    pub revision: u32,
}

impl SessionMove {
    fn valid(&self) -> bool {
        uci_ok(self.uci.as_bytes()) && board_from_hex(&self.fingerprint).is_some()
    }
}

// The only engine data a teacher can publish. No line or suggested move.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum SessionScore {
    Cp(i32),
    Mate(i32),
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum SessionQuality {
    Best,
    Excellent,
    Good,
    Inaccuracy,
    Miss,
    Mistake,
    Blunder,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct SessionPosition {
    pub fen: String,
    pub fingerprint: String,
    pub last: String,
    /// The selected Proper path in UCI, separated by spaces. Empty on Free.
    pub line: String,
    pub flipped: bool,
    pub proper: bool,
    // A student joining mid-line cannot infer repetition from the FEN alone.
    pub fivefold: bool,
    pub bar: bool,
    pub score: Option<SessionScore>,
    pub quality: Option<SessionQuality>,
    pub control: Option<SessionControl>,
}

impl SessionPosition {
    fn valid(&self) -> bool {
        if (!self.proper && (self.bar || self.quality.is_some() || self.control.is_some()))
            || (!self.bar && self.score.is_some())
            || (self.last.is_empty() && self.quality.is_some())
        {
            return false;
        }
        // Free mode sends a placement. Proper mode sends a complete FEN,
        // with Online's fingerprint of the first four fields and a UCI move.
        let key = if self.proper {
            if self.fen.len() > 96
                || self.fen.split(' ').count() != 6
                || self.line.len() > MAX_LINE_BYTES
                || self.line.rsplit(' ').next() != Some(self.last.as_str())
                || (!self.line.is_empty() && !self.line.split(' ').all(|m| uci_ok(m.as_bytes())))
            {
                return false;
            }
            let Some(fields) = self.fen.rsplitn(3, ' ').nth(2) else {
                return false;
            };
            fields
        } else {
            if !self.line.is_empty()
                || self.fivefold
                || self.fen.len() > 71
                || self.fen.contains(' ')
                || self.last.len() > 4
            {
                return false;
            }
            &self.fen
        };
        self.fingerprint == board_hex(&board_of(key))
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct Participant {
    pub id: u32,
    pub name: Option<String>,
}

/// No recipient means group chat. A private conversation always includes
/// seat zero. Only the teacher distributes and acknowledges accepted lines.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct SessionChatLine {
    pub from: u32,
    pub to: Option<u32>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ClassroomEvent {
    Chat {
        line: SessionChatLine,
    },
    Muted {
        muted: bool,
    },
    ChatFailed {
        message: String,
    },
    Created {
        code: String,
    },
    Previous {
        position: SessionPosition,
        annotations: Vec<u16>,
    },
    View {
        me: u32,
        people: Vec<Participant>,
        position: SessionPosition,
        annotations: Vec<u16>,
    },
    Attempt {
        id: u32,
        attempt: PuzzleAttempt,
    },
    Puzzle {
        notice: PuzzleNotice,
    },
    Proposed {
        id: u32,
        proposal: SessionMove,
    },
    Ended {
        message: String,
    },
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
enum Packet {
    Chat(SessionChatLine),
    Muted(bool),
    ChatBusy,
    ChatMuted,
    Attempt(PuzzleAttempt),
    Puzzle(PuzzleNotice),
    Name(Option<String>),
    Propose(SessionMove),
    Member(Participant),
    Left(u32),
    // Byte count shared with the last Proper line, then the changed suffix.
    Previous(usize, SessionPosition),
    Board(usize, SessionPosition),
    Moves(String),
    Annotations { board: String, data: String },
}

/// Ordinary moves, Back and feedback still cost one frame per student.
/// A late join or jump may need more. Only the final packet displays the
/// new line and position. UCI paths are validated ASCII before splitting.
fn position_packets(known: &str, mut board: SessionPosition, previous: bool) -> Vec<Packet> {
    let line = std::mem::take(&mut board.line);
    let keep = known
        .bytes()
        .zip(line.bytes())
        .take_while(|(a, b)| a == b)
        .count();
    let mut suffix = &line[keep..];
    let mut packets = Vec::new();
    while suffix.len() > INLINE_LINE_BYTES {
        // Leave room for the JSON envelope around the unescaped move text.
        let (part, rest) = suffix.split_at(suffix.len().min(BODY_LEN - 16));
        packets.push(Packet::Moves(part.into()));
        suffix = rest;
    }
    board.line = suffix.into();
    packets.push(if previous {
        Packet::Previous(keep, board)
    } else {
        Packet::Board(keep, board)
    });
    packets
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Notice {
    Created,
    Joined { id: u32 },
    Join { id: u32 },
    Left { id: u32 },
    Error { code: String },
}

type Failure = &'static str;
type Result<T> = std::result::Result<T, Failure>;

/// A fresh SPAKE2 exchange for every join. The purpose and seat are bound
/// into the password so that game and session handshakes cannot be swapped.
enum Stage {
    Exchange(DefaultPake, Vec<u8>),
    Confirm(RoomKeys, Vec<u8>),
    Ready(RoomKeys),
}
struct Peer {
    id: u32,
    role: Role,
    stage: Stage,
    sent: u64,
    received: u64,
    chat: Pacer,
}

fn routed(id: u32, data: &[u8]) -> Outgoing {
    Outgoing::Binary([id.to_be_bytes().as_slice(), data].concat())
}

impl Peer {
    fn new(role: Role, id: u32, code: GameCode) -> (Self, Outgoing) {
        let password = [
            b"8th Rank session 1".as_slice(),
            &id.to_be_bytes(),
            &code.password(),
        ]
        .concat();
        let (exchange, ours) = DefaultPake::start(role, &password);
        let first = frame::handshake(role, 1, &Handshake::Pake(ours.clone()));
        (
            Self {
                id,
                role,
                stage: Stage::Exchange(exchange, ours),
                sent: 0,
                received: 0,
                chat: Pacer::with(0, 2.0, 1.0),
            },
            routed(id, &first),
        )
    }

    fn handshake(mut self, code: GameCode, data: &[u8]) -> Result<(Self, Option<Outgoing>)> {
        let (sender, attempt, step) = frame::read_handshake(data).map_err(|_| INVALID)?;
        if sender != self.role.other() || attempt != 1 {
            return Err(INVALID);
        }
        let confirm = |keys: &RoomKeys, transcript: &[u8]| {
            let proof = keys::confirmation(&keys.confirm_key(self.role), transcript);
            routed(
                self.id,
                &frame::handshake(self.role, 1, &Handshake::Confirm(proof.to_vec())),
            )
        };
        let reply = match (self.stage, step) {
            (Stage::Exchange(state, ours), Handshake::Pake(theirs)) => {
                let room = code.room();
                let keys = RoomKeys::derive(&state.finish(&theirs).map_err(|_| INVALID)?, &room);
                let transcript = if self.role == Role::Creator {
                    keys::transcript(&room, &ours, &theirs)
                } else {
                    keys::transcript(&room, &theirs, &ours)
                };
                let reply = (self.role == Role::Joiner).then(|| confirm(&keys, &transcript));
                self.stage = Stage::Confirm(keys, transcript);
                reply
            }
            (Stage::Confirm(keys, transcript), Handshake::Confirm(proof)) => {
                if !keys::confirmation_ok(&keys.confirm_key(sender), &transcript, &proof) {
                    return Err(WRONG);
                }
                let reply = (self.role == Role::Creator).then(|| confirm(&keys, &transcript));
                self.stage = Stage::Ready(keys);
                reply
            }
            _ => return Err(INVALID),
        };
        Ok((self, reply))
    }
    fn seal(&mut self, code: GameCode, packet: &Packet) -> Result<Outgoing> {
        let Stage::Ready(keys) = &self.stage else {
            return Err(INVALID);
        };
        let encoded = serde_json::to_vec(packet).map_err(|_| INVALID)?;
        let mut plain = Plaintext {
            kind: 1,
            flags: 0,
            ack: 0,
            plies: 0,
            log_hash: [0; 8],
            body: [0; BODY_LEN],
        };
        plain
            .body
            .get_mut(..encoded.len())
            .ok_or(INVALID)?
            .copy_from_slice(&encoded);
        self.sent += 1;
        let bytes = frame::seal(
            &keys.game_key(self.id, self.role),
            &code.room(),
            self.role,
            self.id,
            self.sent,
            &plain,
        );
        Ok(routed(self.id, &bytes))
    }
    fn open(&mut self, code: GameCode, bytes: &[u8]) -> Result<Option<Packet>> {
        let Stage::Ready(keys) = &self.stage else {
            return Err(INVALID);
        };
        let other = self.role.other();
        let (header, plain) = frame::open(&keys.game_key(self.id, other), &code.room(), bytes)
            .map_err(|_| INVALID)?;
        if header.game != self.id || header.sender != other || header.seq == 0 {
            return Err(INVALID);
        }
        // Authenticate first. An already delivered student frame must not
        // remove the seat or advance the receive counter a second time.
        if self.role == Role::Creator && header.seq <= self.received {
            return Ok(None);
        }
        if header.seq != self.received + 1 {
            return Err(INVALID);
        }
        self.received = header.seq;
        let end = plain.body.iter().position(|&b| b == 0).unwrap_or(BODY_LEN);
        serde_json::from_slice(&plain.body[..end])
            .map(Some)
            .map_err(|_| INVALID)
    }
}

type Sink = Box<dyn Fn(ClassroomEvent) + Send + Sync>;

struct Class {
    code: GameCode,
    role: Role,
    me: u32,
    name: Option<String>,
    peers: BTreeMap<u32, Peer>,
    people: BTreeMap<u32, Option<String>>,
    // The teacher keeps the last view of the other tab for new students.
    // A student can play on Proper while the live tab is Free.
    previous: Option<(SessionPosition, Vec<u16>)>,
    pending_line: String,
    position: Option<SessionPosition>,
    annotations: Vec<u16>,
    emit: Sink,
    ready: bool,
    muted: bool,
    started: tokio::time::Instant,
    group_chat: Pacer,
}

impl Class {
    fn proper_line(&self) -> &str {
        self.position
            .as_ref()
            .filter(|p| p.proper)
            .or_else(|| self.previous.as_ref().map(|(p, _)| p))
            .map_or("", |p| p.line.as_str())
    }
    fn view(&self) {
        if let Some(position) = &self.position {
            (self.emit)(ClassroomEvent::View {
                me: self.me,
                position: position.clone(),
                annotations: self.annotations.clone(),
                people: self
                    .people
                    .iter()
                    .map(|(&id, name)| Participant {
                        id,
                        name: name.clone(),
                    })
                    .collect(),
            });
        }
    }
    fn broadcast(&mut self, packet: Packet, out: &mut Vec<Outgoing>) -> Result<()> {
        for (&id, peer) in &mut self.peers {
            if self.people.contains_key(&id) {
                out.push(peer.seal(self.code, &packet)?);
            }
        }
        Ok(())
    }
    fn mute(&mut self, muted: bool, out: &mut Vec<Outgoing>) -> Result<()> {
        if self.role != Role::Creator {
            return Err(INVALID);
        }
        if self.muted != muted {
            self.muted = muted;
            self.broadcast(Packet::Muted(muted), out)?;
            (self.emit)(ClassroomEvent::Muted { muted });
        }
        Ok(())
    }

    fn send_chat(&mut self, to: Option<u32>, text: String, out: &mut Vec<Outgoing>) -> Result<()> {
        if !self.ready || chat_ok(&text).is_err() || to == Some(self.me) {
            return Err(INVALID);
        }
        let line = SessionChatLine {
            from: self.me,
            to,
            text,
        };
        if self.role == Role::Creator {
            return self.distribute_chat(line, out);
        }
        if to.is_some_and(|id| id != 0) {
            return Err(INVALID);
        }
        if self.muted && to.is_none() {
            self.chat_muted();
            return Ok(());
        }
        let peer = self.peers.get_mut(&self.me).ok_or(INVALID)?;
        out.push(peer.seal(self.code, &Packet::Chat(line))?);
        Ok(())
    }

    fn chat_muted(&self) {
        (self.emit)(ClassroomEvent::ChatFailed {
            message: "Group message not sent. The teacher muted the group.".into(),
        });
    }

    fn distribute_chat(&mut self, line: SessionChatLine, out: &mut Vec<Outgoing>) -> Result<()> {
        let packet = Packet::Chat(line.clone());
        if let Some(to) = line.to {
            // Echo a student's private message solely to its sender.
            let id = if to == 0 { line.from } else { to };
            if !self.people.contains_key(&id) {
                (self.emit)(ClassroomEvent::ChatFailed {
                    message: "Private message not sent. The student left.".into(),
                });
                return Ok(());
            }
            let peer = self.peers.get_mut(&id).ok_or(INVALID)?;
            out.push(peer.seal(self.code, &packet)?);
        } else {
            self.broadcast(packet, out)?;
        }
        (self.emit)(ClassroomEvent::Chat { line });
        Ok(())
    }
    fn remove(&mut self, id: u32, out: &mut Vec<Outgoing>) -> Result<()> {
        self.peers.remove(&id);
        if self.people.remove(&id).is_some() {
            self.broadcast(Packet::Left(id), out)?;
            self.view();
        }
        Ok(())
    }
    fn notice(&mut self, text: &str, out: &mut Vec<Outgoing>) -> Result<()> {
        let notice = serde_json::from_str::<Notice>(text).map_err(|_| INVALID)?;
        match notice {
            Notice::Error { code } => {
                return Err(match code.as_str() {
                    "wrong-code" => WRONG,
                    "not-found" | "creator-away" => {
                        "Session not found. Check the code with the teacher."
                    }
                    "busy" => "This session is full.",
                    "full" => "Online sessions are full for today. Try again tomorrow.",
                    "rate-limited" => "Too many joins. Try again in a minute.",
                    "cancelled" => "The teacher ended the session.",
                    "expired" => "The session expired.",
                    "in-use" => "That room is in use. Start a new session.",
                    _ => DISCONNECTED,
                });
            }
            Notice::Created if self.role == Role::Creator && !self.ready => {
                self.ready = true;
                self.people.insert(0, self.name.clone());
                (self.emit)(ClassroomEvent::Created {
                    code: self.code.display(),
                });
                self.view();
            }
            Notice::Left { id } if self.role == Role::Creator && id > 0 => self.remove(id, out)?,
            Notice::Join { id } if self.role == Role::Creator && self.ready => self.add(id, out)?,
            Notice::Joined { id } if self.role == Role::Joiner && self.me == 0 => {
                self.me = id;
                self.add(id, out)?;
            }
            _ => return Err(INVALID),
        }
        Ok(())
    }
    fn add(&mut self, id: u32, out: &mut Vec<Outgoing>) -> Result<()> {
        if id == 0 || self.peers.len() >= LIMIT || self.peers.contains_key(&id) {
            return Err(INVALID);
        }
        let (peer, first) = Peer::new(self.role, id, self.code);
        self.peers.insert(id, peer);
        out.push(first);
        Ok(())
    }
    fn binary(&mut self, bytes: &[u8], out: &mut Vec<Outgoing>) -> Result<()> {
        let (id, frame) = bytes.split_at_checked(4).ok_or(INVALID)?;
        let id = u32::from_be_bytes(id.try_into().map_err(|_| INVALID)?);
        let Some(mut peer) = self.peers.remove(&id) else {
            return Ok(());
        };
        if !matches!(peer.stage, Stage::Ready(_)) {
            let (mut next, reply) = peer.handshake(self.code, frame)?;
            if let Some(reply) = reply {
                out.push(reply)
            }
            if matches!(next.stage, Stage::Ready(_)) && self.role == Role::Joiner {
                out.push(next.seal(self.code, &Packet::Name(self.name.clone()))?);
            }
            self.peers.insert(id, next);
            return Ok(());
        }
        let Some(packet) = peer.open(self.code, frame)? else {
            self.peers.insert(id, peer);
            return Ok(());
        };
        if self.role == Role::Creator {
            if let Packet::Chat(line) = packet {
                // Authenticate the author and enforce group mute here, even
                // if a student's old or modified UI still lets them send.
                if !self.people.contains_key(&id)
                    || line.from != id
                    || line.to.is_some_and(|to| to != 0)
                    || chat_ok(&line.text).is_err()
                {
                    return Err(INVALID);
                }
                if self.muted && line.to.is_none() {
                    out.push(peer.seal(self.code, &Packet::ChatMuted)?);
                    self.peers.insert(id, peer);
                    return Ok(());
                }
                // A group post costs up to LIMIT encrypted copies, so group posts
                // are paced too. At 25 students a post from everyone in the same
                // second (625 copies) can hold a board update back about 1.75 s.
                let now = self.started.elapsed().as_millis() as u64;
                if !peer.chat.take(now) || (line.to.is_none() && !self.group_chat.take(now)) {
                    out.push(peer.seal(self.code, &Packet::ChatBusy)?);
                    self.peers.insert(id, peer);
                    return Ok(());
                }
                self.peers.insert(id, peer);
                return self.distribute_chat(line, out);
            }
            if let Packet::Attempt(attempt) = packet {
                if !self.people.contains_key(&id) || !attempt.valid() {
                    return Err(INVALID);
                }
                self.peers.insert(id, peer);
                (self.emit)(ClassroomEvent::Attempt { id, attempt });
                return Ok(());
            }
            if let Packet::Propose(proposal) = packet {
                if !self.people.contains_key(&id) || !proposal.valid() {
                    return Err(INVALID);
                }
                self.peers.insert(id, peer);
                // The window owns the chess rules and the latest permissions.
                (self.emit)(ClassroomEvent::Proposed { id, proposal });
                return Ok(());
            }
            let Packet::Name(name) = packet else {
                return Err(INVALID);
            };
            // A seat has one name for its lifetime, even with a modified client.
            if self.people.contains_key(&id) {
                self.peers.insert(id, peer);
                return Ok(());
            }
            let name = name.as_deref().and_then(clean_name);
            for (&other, label) in &self.people {
                out.push(peer.seal(
                    self.code,
                    &Packet::Member(Participant {
                        id: other,
                        name: label.clone(),
                    }),
                )?);
            }
            self.peers.insert(id, peer);
            self.people.insert(id, name.clone());
            self.broadcast(Packet::Member(Participant { id, name }), out)?;
            let peer = self.peers.get_mut(&id).ok_or(INVALID)?;
            if let Some((position, marks)) = &self.previous {
                for packet in position_packets("", position.clone(), true) {
                    out.push(peer.seal(self.code, &packet)?);
                }
                if !marks.is_empty() {
                    out.push(peer.seal(self.code, &Self::annotation_packet(position, marks))?);
                }
            }
            let position = self.position.as_ref().ok_or(INVALID)?;
            for packet in position_packets("", position.clone(), false) {
                out.push(peer.seal(self.code, &packet)?);
            }
            if self.muted {
                out.push(peer.seal(self.code, &Packet::Muted(true))?);
            }
            if !self.annotations.is_empty() {
                out.push(peer.seal(
                    self.code,
                    &Self::annotation_packet(position, &self.annotations),
                )?);
            }
        } else {
            self.peers.insert(id, peer);
            let mut packet = packet;
            match &mut packet {
                Packet::Moves(part) => {
                    if part.is_empty()
                        || !part.is_ascii()
                        || self.pending_line.len() + part.len() > MAX_LINE_BYTES
                    {
                        return Err(INVALID);
                    }
                    self.pending_line.push_str(part);
                    return Ok(());
                }
                Packet::Board(keep, position) | Packet::Previous(keep, position) => {
                    let base = self.proper_line().get(..*keep).ok_or(INVALID)?;
                    if position.line.len() > INLINE_LINE_BYTES
                        || base.len() + self.pending_line.len() + position.line.len()
                            > MAX_LINE_BYTES
                    {
                        return Err(INVALID);
                    }
                    position.line = [base, &self.pending_line, &position.line].concat();
                    self.pending_line.clear();
                }
                _ if !self.pending_line.is_empty() => return Err(INVALID),
                _ => {}
            }
            match packet {
                Packet::Chat(line)
                    if self.ready
                        && self.people.contains_key(&line.from)
                        && chat_ok(&line.text).is_ok()
                        && (line.to.is_none()
                            || (line.from == 0 && line.to == Some(self.me))
                            || (line.from == self.me && line.to == Some(0))) =>
                {
                    (self.emit)(ClassroomEvent::Chat { line });
                    return Ok(());
                }
                Packet::Muted(muted) if self.ready => {
                    self.muted = muted;
                    (self.emit)(ClassroomEvent::Muted { muted });
                    return Ok(());
                }
                Packet::ChatBusy if self.ready => {
                    (self.emit)(ClassroomEvent::ChatFailed {
                        message: "Message not sent. Please try again in a moment.".into(),
                    });
                    return Ok(());
                }
                Packet::ChatMuted if self.ready => {
                    self.chat_muted();
                    return Ok(());
                }
                Packet::Puzzle(notice) if self.ready && notice.valid() => {
                    (self.emit)(ClassroomEvent::Puzzle { notice });
                    return Ok(());
                }
                Packet::Member(p)
                    if self.people.len() <= LIMIT && !self.people.contains_key(&p.id) =>
                {
                    self.people
                        .insert(p.id, p.name.as_deref().and_then(clean_name));
                }
                Packet::Left(id) if id != 0 && id != self.me => {
                    self.people.remove(&id);
                }
                Packet::Previous(_, position) if self.ready => {
                    self.update_previous(position)?;
                    self.show_previous();
                    return Ok(());
                }
                Packet::Previous(_, position)
                    if !self.ready && self.previous.is_none() && position.valid() =>
                {
                    self.previous = Some((position, vec![]));
                }
                Packet::Board(_, position)
                    if position.valid()
                        && self.people.contains_key(&0)
                        && self.people.contains_key(&self.me) =>
                {
                    if !self.ready {
                        if self
                            .previous
                            .as_ref()
                            .is_some_and(|(other, _)| other.proper == position.proper)
                        {
                            return Err(INVALID);
                        }
                        self.show_previous();
                    }
                    self.set_position(position);
                    self.ready = true;
                }
                Packet::Annotations { board, data } => {
                    let (position, marks) = match self.previous.as_mut().filter(|_| !self.ready) {
                        Some((position, marks)) => (&*position, marks),
                        None => (
                            self.position.as_ref().ok_or(INVALID)?,
                            &mut self.annotations,
                        ),
                    };
                    if position.fingerprint != board {
                        return Err(INVALID);
                    }
                    let bytes = URL_SAFE_NO_PAD.decode(data).map_err(|_| INVALID)?;
                    let (pairs, extra) = bytes.as_chunks::<2>();
                    let annotations: Vec<_> =
                        pairs.iter().copied().map(u16::from_be_bytes).collect();
                    if !extra.is_empty() || !valid_annotations(&annotations) {
                        return Err(INVALID);
                    }
                    *marks = annotations;
                }
                _ => return Err(INVALID),
            }
        }
        self.view();
        Ok(())
    }
    fn send_puzzle(
        &mut self,
        to: u32,
        notice: PuzzleNotice,
        out: &mut Vec<Outgoing>,
    ) -> Result<()> {
        if self.role != Role::Creator || to == 0 || !notice.valid() {
            return Err(INVALID);
        }
        // A departure can cross a queued answer or timeout.
        if self.people.contains_key(&to) {
            let peer = self.peers.get_mut(&to).ok_or(INVALID)?;
            out.push(peer.seal(self.code, &Packet::Puzzle(notice))?);
        }
        Ok(())
    }
    fn attempt(&mut self, attempt: PuzzleAttempt, out: &mut Vec<Outgoing>) -> Result<()> {
        if self.role != Role::Joiner || !self.ready || !attempt.valid() {
            return Err(INVALID);
        }
        let peer = self.peers.get_mut(&self.me).ok_or(INVALID)?;
        out.push(peer.seal(self.code, &Packet::Attempt(attempt))?);
        Ok(())
    }
    fn propose(&mut self, proposal: SessionMove, out: &mut Vec<Outgoing>) -> Result<()> {
        if self.role != Role::Joiner || !self.ready || !proposal.valid() {
            return Err(INVALID);
        }
        let peer = self.peers.get_mut(&self.me).ok_or(INVALID)?;
        out.push(peer.seal(self.code, &Packet::Propose(proposal))?);
        Ok(())
    }
    fn show_previous(&self) {
        if let Some((position, annotations)) = &self.previous {
            (self.emit)(ClassroomEvent::Previous {
                position: position.clone(),
                annotations: annotations.clone(),
            });
        }
    }
    fn update_previous(&mut self, board: SessionPosition) -> Result<()> {
        if !board.proper || !board.valid() || self.position.as_ref().is_none_or(|p| p.proper) {
            return Err(INVALID);
        }
        let (old, marks) = self.previous.as_mut().ok_or(INVALID)?;
        if old.fen != board.fen || old.last != board.last {
            marks.clear();
        }
        *old = board;
        Ok(())
    }
    fn background(&mut self, board: SessionPosition, out: &mut Vec<Outgoing>) -> Result<()> {
        if self.role != Role::Creator {
            return Err(INVALID);
        }
        if !board.valid() {
            return Err(INVALID);
        }
        let packets = position_packets(self.proper_line(), board.clone(), true);
        self.update_previous(board)?;
        for packet in packets {
            self.broadcast(packet, out)?;
        }
        Ok(())
    }
    fn set_position(&mut self, board: SessionPosition) {
        // Flips preserve drawings. On a mode switch the teacher sends the
        // saved drawings for the newly visible position separately.
        if self.position.as_ref().is_none_or(|old| {
            old.proper != board.proper || old.fen != board.fen || old.last != board.last
        }) {
            if let Some(old) = &self.position
                && old.proper != board.proper
            {
                self.previous = Some((old.clone(), std::mem::take(&mut self.annotations)));
            }
            self.annotations.clear();
        }
        self.position = Some(board);
    }
    fn annotation_packet(position: &SessionPosition, annotations: &[u16]) -> Packet {
        let bytes: Vec<u8> = annotations.iter().flat_map(|a| a.to_be_bytes()).collect();
        Packet::Annotations {
            board: position.fingerprint.clone(),
            data: URL_SAFE_NO_PAD.encode(bytes),
        }
    }
    fn annotate(&mut self, annotations: Vec<u16>, out: &mut Vec<Outgoing>) -> Result<()> {
        if self.role != Role::Creator || !valid_annotations(&annotations) {
            return Err(INVALID);
        }
        if self.annotations == annotations {
            return Ok(());
        }
        self.annotations = annotations;
        let position = self.position.as_ref().ok_or(INVALID)?;
        self.broadcast(Self::annotation_packet(position, &self.annotations), out)
    }
    fn publish(&mut self, board: SessionPosition, out: &mut Vec<Outgoing>) -> Result<()> {
        if self.role != Role::Creator || !board.valid() {
            return Err(INVALID);
        }
        for packet in position_packets(self.proper_line(), board.clone(), false) {
            self.broadcast(packet, out)?;
        }
        self.set_position(board);
        Ok(())
    }

    // A failed join cannot end a class or disturb another student's keys.
    fn receive(&mut self, event: Incoming, out: &mut Vec<Outgoing>) -> Result<()> {
        match event {
            Incoming::Opened => Ok(()),
            Incoming::Text(text) => self.notice(&text, out),
            Incoming::Closed { .. } => Err(DISCONNECTED),
            Incoming::Binary(bytes) => {
                if let Err(error) = self.binary(&bytes, out) {
                    if self.role != Role::Creator || bytes.len() < 4 {
                        return Err(error);
                    }
                    let id = u32::from_be_bytes(bytes[..4].try_into().map_err(|_| INVALID)?);
                    self.remove(id, out)?;
                    out.push(Outgoing::Text(
                        serde_json::json!({"type":"reject","id":id}).to_string(),
                    ));
                }
                Ok(())
            }
        }
    }

    async fn run(
        &mut self,
        mut link: Link,
        mut input: mpsc::Receiver<ClassroomUpdate>,
    ) -> Result<()> {
        let timeout = tokio::time::sleep(Duration::from_secs(30));
        tokio::pin!(timeout);
        // The relay gives the teacher one shared allowance scaled by the
        // room capacity. Each encrypted copy, including roster traffic, counts.
        let start = tokio::time::Instant::now();
        let scale = if self.role == Role::Creator {
            LIMIT as f64
        } else {
            1.0
        };
        let mut pacer = Pacer::with(0, PACE_BURST * scale, PACE_PER_SECOND * scale);
        loop {
            let mut out = Vec::new();
            tokio::select! {
                _ = &mut timeout, if !self.ready => return Err("The session did not answer. Try again."),
                // Leaving or reloading drops the sender. Discard any edits
                // still waiting instead of keeping the room open to send them.
                command = input.recv() => match command.filter(|_| !input.is_closed()) {
                    Some(ClassroomUpdate::Chat{to,text}) => self.send_chat(to,text,&mut out)?,
                    Some(ClassroomUpdate::Mute(muted)) => self.mute(muted,&mut out)?,
                    Some(ClassroomUpdate::Puzzle{to,notice}) => self.send_puzzle(to,notice,&mut out)?,
                    Some(ClassroomUpdate::Attempt(attempt)) => self.attempt(attempt,&mut out)?,
                    Some(ClassroomUpdate::Propose(proposal)) => self.propose(proposal,&mut out)?,
                    Some(ClassroomUpdate::Background(board)) => self.background(board,&mut out)?,
                    Some(ClassroomUpdate::Board(board)) => self.publish(board, &mut out)?,
                    Some(ClassroomUpdate::Annotations(marks)) => self.annotate(marks, &mut out)?,
                    None => {
                        let _ = link.tx.try_send(Outgoing::Close { for_good: true });
                        return Ok(());
                    }
                },
                event = link.rx.recv() => self.receive(event.ok_or(DISCONNECTED)?, &mut out)?,
            }
            for frame in out {
                // Wait for the writer to take the previous frame before
                // charging this one. Otherwise a stall lets the allowance
                // refill while a whole queue of charged copies waits to go.
                let mut slots = tokio::time::timeout(
                    Duration::from_secs(5),
                    link.tx.reserve_many(link.tx.max_capacity()),
                )
                .await
                .map_err(|_| DISCONNECTED)?
                .map_err(|_| DISCONNECTED)?;
                loop {
                    let now = start.elapsed().as_millis() as u64;
                    if pacer.take(now) {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(pacer.next_at(now) - now)).await;
                }
                let slot = slots.next().ok_or(DISCONNECTED)?;
                if input.is_closed() {
                    slot.send(Outgoing::Close { for_good: true });
                    return Ok(());
                }
                slot.send(frame);
            }
        }
    }
}

/// One in-memory room per app. The window supplies a generation so that
/// leaving an old room can never close a newer one.
#[derive(Default)]
pub struct Classroom(Mutex<WindowState>);
#[derive(Default)]
struct WindowState {
    page: u64,
    active: Option<(u32, mpsc::Sender<ClassroomUpdate>)>,
}
#[derive(Deserialize, specta::Type)]
pub struct ClassroomStart {
    pub id: u32,
    pub code: Option<String>,
    pub position: SessionPosition,
}
impl Classroom {
    pub fn page(&self) -> u64 {
        self.0.lock().unwrap().page
    }
    pub fn reload(&self) {
        let mut window = self.0.lock().unwrap();
        window.page += 1;
        window.active.take();
    }
    pub fn start(
        &self,
        page: u64,
        start: ClassroomStart,
        name: Option<String>,
        base: &str,
        connector: &dyn Connector,
        emit: Sink,
    ) -> Result<()> {
        let ClassroomStart { id, code, position } = start;
        let (role, code, endpoint, position) = match code {
            Some(code) => (
                Role::Joiner,
                GameCode::parse(&code).map_err(|_| WRONG)?,
                "join",
                None,
            ),
            None if position.valid() => (
                Role::Creator,
                GameCode::random().map_err(|_| DISCONNECTED)?,
                "create",
                Some(position),
            ),
            _ => return Err(INVALID),
        };
        let (tx, rx) = mpsc::channel(64);
        let mut window = self.0.lock().unwrap();
        // A reload during the online version check supersedes that request.
        if window.page != page {
            return Err(DISCONNECTED);
        }
        if window
            .active
            .as_ref()
            .is_some_and(|(_, tx)| !tx.is_closed())
        {
            return Err("Leave the current session first.");
        }
        window.active = Some((id, tx));
        // Only a new class states its size. The relay keeps it for the room's
        // life and gives 10 to a create without one (0.9.5 apps).
        let size = match role {
            Role::Creator => format!("?students={LIMIT}"),
            Role::Joiner => String::new(),
        };
        let link = connector.connect(&format!(
            "{base}/v{PROTOCOL_VERSION}/{endpoint}/session/{}{size}",
            code.room()
        ));
        let mut class = Class {
            code,
            role,
            me: 0,
            name: name.as_deref().and_then(clean_name),
            people: BTreeMap::new(),
            peers: BTreeMap::new(),
            previous: None,
            pending_line: String::new(),
            position,
            annotations: vec![],
            emit,
            ready: false,
            muted: false,
            started: tokio::time::Instant::now(),
            group_chat: Pacer::with(0, LIMIT as f64, 2.0),
        };
        tokio::spawn(async move {
            if let Err(message) = class.run(link, rx).await {
                (class.emit)(ClassroomEvent::Ended {
                    message: message.into(),
                });
            }
        });
        Ok(())
    }
    pub fn leave(&self, id: u32) {
        let active = &mut self.0.lock().unwrap().active;
        if active.as_ref().is_some_and(|(current, _)| *current == id) {
            active.take();
        }
    }
    pub async fn update(&self, id: u32, update: ClassroomUpdate) -> Result<()> {
        let tx = self
            .0
            .lock()
            .unwrap()
            .active
            .clone()
            .filter(|(current, _)| *current == id)
            .ok_or(DISCONNECTED)?
            .1;
        tx.send(update).await.map_err(|_| DISCONNECTED)
    }
}

#[cfg(test)]
mod tests {
    use super::super::transport::LinkEnds;
    use super::*;

    fn position(fen: &str) -> SessionPosition {
        SessionPosition {
            fen: fen.into(),
            fingerprint: board_hex(&board_of(fen)),
            last: String::new(),
            line: String::new(),
            flipped: false,
            proper: false,
            fivefold: false,
            bar: false,
            score: None,
            quality: None,
            control: None,
        }
    }

    fn app(role: Role, name: &str) -> Class {
        let mut class = Class {
            code: GameCode::new(42, 12).unwrap(),
            role,
            me: 0,
            name: Some(name.into()),
            people: BTreeMap::new(),
            peers: BTreeMap::new(),
            previous: None,
            pending_line: String::new(),
            position: (role == Role::Creator).then(|| position("8/8/8/8/8/8/8/8")),
            annotations: vec![],
            emit: Box::new(|_| {}),
            ready: false,
            muted: false,
            started: tokio::time::Instant::now(),
            group_chat: Pacer::with(0, LIMIT as f64, 2.0),
        };
        if role == Role::Creator {
            class.notice(r#"{"type":"created"}"#, &mut vec![]).unwrap();
        }
        class
    }

    fn binary(out: Outgoing) -> Vec<u8> {
        let Outgoing::Binary(bytes) = out else {
            panic!("expected binary data")
        };
        bytes
    }

    /// Deliver data by the outer routing number just as the Worker does.
    fn deliver(students: &mut [Class], frames: Vec<Outgoing>) {
        for frame in frames {
            let bytes = binary(frame);
            let id = u32::from_be_bytes(bytes[..4].try_into().unwrap());
            let mut replies = vec![];
            students[id as usize - 1]
                .binary(&bytes, &mut replies)
                .unwrap();
            assert!(replies.is_empty());
        }
    }

    fn join(teacher: &mut Class, students: &mut Vec<Class>, mut student: Class) -> Vec<Outgoing> {
        let id = students.len() + 1;
        let mut to_student = vec![];
        let mut to_teacher = vec![];
        teacher
            .notice(&format!(r#"{{"type":"join","id":{id}}}"#), &mut to_student)
            .unwrap();
        student
            .notice(
                &format!(r#"{{"type":"joined","id":{id}}}"#),
                &mut to_teacher,
            )
            .unwrap();
        // Both sides send their first frame before reading the other's.
        teacher
            .binary(&binary(to_teacher.pop().unwrap()), &mut to_student)
            .unwrap();
        student
            .binary(&binary(to_student.pop().unwrap()), &mut to_teacher)
            .unwrap();
        teacher
            .receive(
                Incoming::Binary(binary(to_teacher.pop().unwrap())),
                &mut to_student,
            )
            .unwrap();
        if !matches!(to_student.last(), Some(Outgoing::Binary(_))) {
            return to_student;
        }
        student
            .binary(&binary(to_student.pop().unwrap()), &mut to_teacher)
            .unwrap();
        teacher
            .binary(&binary(to_teacher.pop().unwrap()), &mut to_student)
            .unwrap();
        students.push(student);
        deliver(students, to_student);
        vec![]
    }

    #[test]
    fn session_chat_delivers_only_to_the_group_or_the_named_pair_and_rechecks_mute() {
        let mut teacher = app(Role::Creator, "Teacher");
        let mut students = vec![];
        for name in ["One", "Two"] {
            join(&mut teacher, &mut students, app(Role::Joiner, name));
        }
        let (tx, mut rx) = mpsc::unbounded_channel();
        teacher.emit = Box::new(move |event| {
            if let ClassroomEvent::Chat { line } = event {
                tx.send(line).unwrap();
            }
        });
        let mut out = vec![];
        let mut input = vec![];
        students[0]
            .send_chat(None, "Hello everyone".into(), &mut input)
            .unwrap();
        let first = binary(input.pop().unwrap());
        teacher.binary(&first, &mut out).unwrap();
        teacher.binary(&first, &mut out).unwrap();
        assert_eq!(out.len(), 2);
        assert_eq!(
            rx.try_recv().unwrap(),
            SessionChatLine {
                from: 1,
                to: None,
                text: "Hello everyone".into()
            }
        );
        assert!(rx.try_recv().is_err());
        deliver(&mut students, std::mem::take(&mut out));
        students[1]
            .send_chat(None, "Already on the way".into(), &mut input)
            .unwrap();
        teacher.mute(true, &mut out).unwrap();
        deliver(&mut students, std::mem::take(&mut out));
        teacher
            .binary(&binary(input.pop().unwrap()), &mut out)
            .unwrap();
        assert!(rx.try_recv().is_err());
        assert_eq!(out.len(), 1);
        let (tx, mut blocked) = mpsc::unbounded_channel();
        students[1].emit = Box::new(move |event| {
            if let ClassroomEvent::ChatFailed { message } = event {
                tx.send(message).unwrap();
            }
        });
        deliver(&mut students, std::mem::take(&mut out));
        assert!(blocked.try_recv().unwrap().contains("muted"));
        join(&mut teacher, &mut students, app(Role::Joiner, "Late"));
        assert!(students.iter().all(|s| s.muted));
        students[1]
            .send_chat(None, "Muted".into(), &mut input)
            .unwrap();
        assert!(input.is_empty());
        assert!(blocked.try_recv().unwrap().contains("muted"));
        assert!(students[0].mute(false, &mut input).is_err());
        assert!(
            students[0]
                .send_chat(Some(2), "Forbidden".into(), &mut input)
                .is_err()
        );
        students[0]
            .send_chat(Some(0), "Private".into(), &mut input)
            .unwrap();
        teacher
            .binary(&binary(input.pop().unwrap()), &mut out)
            .unwrap();
        assert_eq!(rx.try_recv().unwrap().to, Some(0));
        assert_eq!(out.len(), 1);
        assert_eq!(&binary(out.pop().unwrap())[..4], &1u32.to_be_bytes());
        teacher
            .send_chat(Some(2), "Private reply".into(), &mut out)
            .unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(&binary(out.pop().unwrap())[..4], &2u32.to_be_bytes());
        teacher
            .send_chat(None, "Class announcement".into(), &mut out)
            .unwrap();
        assert_eq!(out.len(), 3);
        out.clear();
        teacher.mute(false, &mut out).unwrap();
        assert_eq!(out.len(), 3);
    }

    #[test]
    fn chat_rejects_impersonation_cross_student_posts_and_invalid_text_before_forwarding() {
        for (from, to, text) in [
            (0, None, "Spoof"),
            (1, Some(2), "Cross"),
            (1, None, "\n"),
            (1, None, ""),
        ] {
            let mut teacher = app(Role::Creator, "T");
            let mut students = vec![];
            join(&mut teacher, &mut students, app(Role::Joiner, "A"));
            join(&mut teacher, &mut students, app(Role::Joiner, "B"));
            let message = Packet::Chat(SessionChatLine {
                from,
                to,
                text: text.into(),
            });
            let fake = students[0]
                .peers
                .get_mut(&1)
                .unwrap()
                .seal(teacher.code, &message)
                .unwrap();
            let mut out = vec![];
            assert!(teacher.binary(&binary(fake), &mut out).is_err());
            assert!(out.is_empty());
        }
    }

    #[tokio::test(start_paused = true)]
    async fn group_chat_limits_bursts_and_does_not_drop_the_class() {
        let mut teacher = app(Role::Creator, "T");
        let mut students = vec![];
        for _ in 0..LIMIT {
            join(&mut teacher, &mut students, app(Role::Joiner, "A"));
        }
        let mut out = vec![];
        let mut input = vec![];
        for student in &mut students {
            student
                .send_chat(None, "🙂".repeat(50), &mut input)
                .unwrap();
            teacher
                .binary(&binary(input.pop().unwrap()), &mut out)
                .unwrap();
        }
        assert_eq!(out.len(), LIMIT * LIMIT);
        deliver(&mut students, std::mem::take(&mut out));
        students[0]
            .send_chat(None, "Too many".into(), &mut input)
            .unwrap();
        teacher
            .binary(&binary(input.pop().unwrap()), &mut out)
            .unwrap();
        assert_eq!(out.len(), 1);
        let (tx, mut rx) = mpsc::unbounded_channel();
        students[0].emit = Box::new(move |event| tx.send(event).unwrap());
        deliver(&mut students, std::mem::take(&mut out));
        assert!(
            matches!(rx.try_recv(), Ok(ClassroomEvent::ChatFailed{message}) if message.contains("try again"))
        );
        teacher.annotate(vec![1], &mut out).unwrap();
        assert_eq!(out.len(), LIMIT);
        deliver(&mut students, out);
        assert!(students.iter().all(|s| s.annotations == [1]));
    }

    #[test]
    fn session_chat_commands_distinguish_group_from_a_teacher_message() {
        for input in [
            serde_json::json!({"chat":{"to":null,"text":"Hello class"}}),
            serde_json::json!({"chat":{"to":0,"text":"A question"}}),
            serde_json::json!({"mute":true}),
        ] {
            assert!(serde_json::from_value::<ClassroomUpdate>(input).is_ok());
        }
    }

    #[test]
    fn a_full_class_of_separate_channels_follows_the_latest_board_and_each_others_names() {
        let mut teacher = app(Role::Creator, "Asha");
        let mut students = vec![];
        let mut out = vec![];
        let mut board = position("8/8/8/8/3N4/8/8/8");
        board.last = "d4".into();
        teacher.publish(board.clone(), &mut out).unwrap();
        for i in 1..=LIMIT {
            let student = app(Role::Joiner, &format!("Student {i}"));
            assert!(join(&mut teacher, &mut students, student).is_empty());
            for s in &students {
                assert!(s.ready);
                assert_eq!(s.people, teacher.people);
                assert_eq!(s.position.as_ref(), Some(&board));
            }
        }
        // The class holds 25 students (owner). The relay refuses the next
        // one with "busy" and the teacher never takes a seat past the cap.
        assert_eq!(students.len(), 25);
        assert_eq!(teacher.add(LIMIT as u32 + 1, &mut out), Err(INVALID));
        assert!(out.is_empty());
        assert_eq!(
            app(Role::Joiner, "Late").notice(r#"{"type":"error","code":"busy"}"#, &mut out),
            Err("This session is full.")
        );
        teacher
            .notice(&format!(r#"{{"type":"left","id":{LIMIT}}}"#), &mut out)
            .unwrap();
        board.flipped = true;
        board.fen = ["QQQQQQQQ"; 8].join("/");
        board.fingerprint = board_hex(&board_of(&board.fen));
        teacher.publish(board.clone(), &mut out).unwrap();
        deliver(&mut students, out);
        for s in &students[..LIMIT - 1] {
            assert_eq!(s.people, teacher.people);
            assert_eq!(s.people[&4].as_deref(), Some("Student 4"));
            assert_eq!(s.people[&0].as_deref(), Some("Asha"));
            assert!(!s.people.contains_key(&(LIMIT as u32)));
            assert_eq!(s.position.as_ref(), Some(&board));
        }
    }

    #[test]
    fn a_failed_join_and_a_forged_edit_cannot_change_the_teachers_board() {
        let mut teacher = app(Role::Creator, "Asha");
        let mut students = vec![];
        let mut wrong = app(Role::Joiner, "Wrong");
        wrong.code = GameCode::new(42, 13).unwrap();
        let result = join(&mut teacher, &mut students, wrong);
        assert!(matches!(&result[..],[Outgoing::Text(s)] if s.contains("reject")));
        assert!(teacher.peers.is_empty());
        assert_eq!(teacher.people.len(), 1);
        join(&mut teacher, &mut students, app(Role::Joiner, "Meera"));
        let original = teacher.position.clone();
        let fake = position("8/8/8/8/3N4/8/8/8");
        let mut out = vec![];
        assert_eq!(students[0].publish(fake.clone(), &mut out), Err(INVALID));
        let forged = students[0]
            .peers
            .get_mut(&1)
            .unwrap()
            .seal(teacher.code, &Packet::Board(0, fake))
            .unwrap();
        teacher
            .receive(Incoming::Binary(binary(forged)), &mut out)
            .unwrap();
        assert_eq!(teacher.position, original);
        assert_eq!(teacher.people.len(), 1);
        assert!(matches!(&out[..],[Outgoing::Text(s)] if s.contains("reject")));
    }

    #[test]
    fn puzzle_messages_use_the_authenticated_seat_and_one_private_copy() {
        use std::sync::Arc;
        let mut teacher = app(Role::Creator, "Teacher");
        let mut students = vec![];
        for _ in 0..LIMIT {
            join(&mut teacher, &mut students, app(Role::Joiner, "Same name"));
        }
        let attempt = PuzzleAttempt {
            round: 5,
            step: 0,
            seq: 1,
            action: PuzzleAction::Move { uci: "e2e4".into() },
        };
        let notice = PuzzleNotice {
            round: 5,
            data: PuzzleData::Hint {
                step: 0,
                seq: 2,
                grant: 1,
                mark: "e2".into(),
            },
        };
        let mut out = vec![];
        assert_eq!(teacher.attempt(attempt.clone(), &mut out), Err(INVALID));
        assert_eq!(
            students[0].send_puzzle(2, notice.clone(), &mut out),
            Err(INVALID)
        );
        // A student's own channel exists. Role checks must reject the send
        // even when looking up the target alone would succeed.
        assert_eq!(
            students[0].send_puzzle(1, notice.clone(), &mut out),
            Err(INVALID)
        );
        let events = Arc::new(Mutex::new(vec![]));
        let sink = events.clone();
        teacher.emit = Box::new(move |e| sink.lock().unwrap().push(e));
        students[8].attempt(attempt.clone(), &mut out).unwrap();
        let bytes = binary(out.pop().unwrap());
        teacher.binary(&bytes, &mut out).unwrap();
        teacher.binary(&bytes, &mut out).unwrap();
        assert!(
            matches!(events.lock().unwrap().as_slice(),[ClassroomEvent::Attempt{id:9,attempt:a}] if a==&attempt)
        );
        assert!(out.is_empty());
        let sink = events.clone();
        students[8].emit = Box::new(move |e| sink.lock().unwrap().push(e));
        teacher.send_puzzle(9, notice.clone(), &mut out).unwrap();
        assert_eq!(out.len(), 1);
        deliver(&mut students, out);
        assert!(
            matches!(events.lock().unwrap().last(), Some(ClassroomEvent::Puzzle{notice:n}) if n==&notice)
        );
        teacher.remove(9, &mut vec![]).unwrap();
        let mut out = vec![];
        teacher.send_puzzle(9, notice, &mut out).unwrap();
        assert!(out.is_empty());
    }

    #[test]
    fn active_puzzles_need_time_and_closed_puzzles_have_none() {
        let valid = |remaining, closed| {
            PuzzleNotice {
                round: 1,
                data: PuzzleData::Start {
                    fen: "7k/P7/8/8/8/8/8/4K3 w - - 0 1".into(),
                    goal: 0,
                    total: 1,
                    remaining,
                    allowed: false,
                    active: true,
                    closed,
                },
            }
            .valid()
        };
        assert!(valid(1, false));
        assert!(valid(600_000, false));
        assert!(!valid(600_001, false));
        assert!(!valid(0, false));
        assert!(valid(0, true));
        assert!(!valid(1, true));
    }

    #[test]
    fn published_puzzle_scores_and_review_drawings_are_bounded() {
        let valid = |data| {
            serde_json::from_value::<PuzzleNotice>(serde_json::json!({"round": 1, "data": data}))
                .is_ok_and(|notice| notice.valid())
        };
        assert!(valid(
            serde_json::json!({"kind":"scoreName","id":3,"name":"Ravi"})
        ));
        assert!(!valid(
            serde_json::json!({"kind":"scoreName","id":0,"name":"Ravi"})
        ));
        assert!(!valid(
            serde_json::json!({"kind":"scoreName","id":1,"name":"abcd".repeat(6)})
        ));
        for kind in ["results", "recap", "scorePart"] {
            assert!(valid(
                serde_json::json!({"kind":kind,"scores":[[1,9],[2,-1]]})
            ));
            assert!(!valid(serde_json::json!({"kind":kind,"scores":[[1,11]]})));
            assert!(!valid(
                serde_json::json!({"kind":kind,"scores":[[1,9],[1,5]]})
            ));
            // The backend rejects any row carrying a pupil's private performance data.
            assert!(!valid(
                serde_json::json!({"kind":kind,"scores":[[1,2,1,1,46000]]})
            ));
        }
        assert!(valid(
            serde_json::json!({"kind":"drawings","ply":59,"marks":vec![16383;12]})
        ));
        assert!(!valid(
            serde_json::json!({"kind":"drawings","ply":60,"marks":[]})
        ));
        assert!(!valid(
            serde_json::json!({"kind":"drawings","ply":1,"marks":vec![0;13]})
        ));
        assert!(!valid(
            serde_json::json!({"kind":"drawings","ply":1,"marks":[16384]})
        ));
    }

    #[test]
    fn round_recap_never_needs_private_totals_or_an_unrevealed_solution() {
        let read = |data| {
            serde_json::from_value::<PuzzleNotice>(serde_json::json!({"round": 4, "data": data}))
        };
        for data in [
            serde_json::json!({"kind":"recap","scores":null}),
            serde_json::json!({"kind":"recap","scores":[[2,-2]]}),
            serde_json::json!({"kind":"results","scores":[[1,9],[2,-2]]}),
            serde_json::json!({"kind":"solution","fen":"7k/P7/8/8/8/8/8/4K3 w - - 0 1","line":"a7a8n","notify":true}),
        ] {
            assert!(read(data).unwrap().valid());
        }
        assert!(read(serde_json::json!({"kind":"results","scores":[[1,9,19]]})).is_err());
    }

    #[test]
    fn puzzle_limits_cover_full_solutions_and_ten_named_results() {
        let review = |n| PuzzleNotice {
            round: u32::MAX,
            data: PuzzleData::Review {
                line: vec!["a7a8q"; n].join(" "),
                motif: u8::MAX,
            },
        };
        let results = |n| PuzzleNotice {
            round: u32::MAX,
            data: PuzzleData::Results {
                scores: (0..n).map(|i| (u32::MAX - i as u32, -65_535)).collect(),
            },
        };
        let solution = |moves: Vec<&str>| PuzzleNotice {
            round: u32::MAX,
            data: PuzzleData::Solution {
                notify: false,
                fen: format!("{} w KQkq - 100 200", "P".repeat(82)),
                line: moves.join(" "),
            },
        };
        // A 59-ply line can promote each of the 16 pawns once.
        let mut moves = vec!["a7a8q"; 16];
        moves.extend(["b1c3"; 43]);
        // 0.9.5 students accept at most ten score rows in one packet.
        assert_eq!(SCORE_ROWS, 10);
        for notice in [review(59), results(SCORE_ROWS), solution(moves)] {
            assert!(notice.valid());
            assert!(serde_json::to_vec(&Packet::Puzzle(notice)).unwrap().len() <= BODY_LEN);
        }
        let hint = |mark: &str| PuzzleNotice {
            round: 1,
            data: PuzzleData::Hint {
                seq: 1,
                step: 0,
                grant: 1,
                mark: mark.into(),
            },
        };
        assert!(hint("a7a8").valid());
        assert!(!hint("a7a8n").valid());
        assert!(!review(60).valid());
        assert!(!solution(vec!["b1c3"; 60]).valid());
        assert!(!solution(vec!["a7a8q"; 59]).valid());
        assert!(!solution(vec!["a7a8x"]).valid());
        assert!(!results(SCORE_ROWS + 1).valid());
        for scores in [vec![(0, 0)], vec![(1, -65_536)], vec![(1, 10), (1, 0)]] {
            assert!(
                !PuzzleNotice {
                    round: 1,
                    data: PuzzleData::Results { scores }
                }
                .valid()
            );
        }
        for (step, uci) in [(1, "e2e4"), (60, "a2a4"), (0, "e7e8x")] {
            assert!(
                !PuzzleAttempt {
                    round: 1,
                    step,
                    seq: 1,
                    action: PuzzleAction::Move { uci: uci.into() }
                }
                .valid()
            );
        }
    }
    #[test]
    fn puzzle_commands_address_one_seat_without_a_library_key() {
        let input = serde_json::json!({"puzzle":{"to":3,"notice":{"round":2,"data":{"kind":"hint","step":0,"seq":7,"grant":1,"mark":"d8"}}}});
        assert!(serde_json::from_value::<ClassroomUpdate>(input).is_ok());
        let input = serde_json::json!({"attempt":{"round":2,"step":0,"seq":7,"action":{"kind":"move","uci":"d8d1"}}});
        assert!(serde_json::from_value::<ClassroomUpdate>(input).is_ok());
    }

    #[test]
    fn proper_line_reaches_late_students_in_order_and_one_more_move_costs_one_frame() {
        let mut teacher = app(Role::Creator, "Teacher");
        let mut students = vec![];
        join(&mut teacher, &mut students, app(Role::Joiner, "Ravi"));
        let mut out = vec![];
        let mut root = position("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -");
        root.fen.push_str(" 0 1");
        root.proper = true;
        // Stress the transport with a syntactically valid line beyond one body.
        // Legality and the resulting position are checked by the window.
        let line = "g1f3 g8f6 f3g1 f6g8 ".repeat(60);
        let mut board = root.clone();
        board.last = "f6g8".into();
        board.line = line.trim_end().into();
        teacher.publish(board.clone(), &mut out).unwrap();
        assert!(out.len() >= 3);
        let end = out.pop().unwrap();
        deliver(&mut students, out);
        assert!(!students[0].position.as_ref().unwrap().proper);
        deliver(&mut students, vec![end]);
        join(&mut teacher, &mut students, app(Role::Joiner, "Meera"));
        for student in &students {
            assert_eq!(student.position.as_ref(), Some(&board));
        }
        let mut out = vec![];
        board.last = "e2e4".into();
        board.line = format!("{line}e2e4");
        teacher.publish(board.clone(), &mut out).unwrap();
        assert_eq!(out.len(), 2);
        deliver(&mut students, out);
        for student in &students {
            assert_eq!(student.position.as_ref(), Some(&board));
        }
        let mut out = vec![];
        teacher.publish(root.clone(), &mut out).unwrap();
        assert_eq!(out.len(), 2);
        deliver(&mut students, out);
        for student in &students {
            assert_eq!(student.position.as_ref(), Some(&root));
        }
    }

    #[test]
    fn invalid_line_fragments_cannot_change_the_position() {
        fn send(pending: &str, packet: Packet) {
            let mut teacher = app(Role::Creator, "Teacher");
            let mut students = vec![];
            join(&mut teacher, &mut students, app(Role::Joiner, "Ravi"));
            let student = &mut students[0];
            let old = student.position.clone();
            student.pending_line = pending.into();
            let frame = teacher
                .peers
                .get_mut(&1)
                .unwrap()
                .seal(teacher.code, &packet)
                .unwrap();
            assert_eq!(student.binary(&binary(frame), &mut vec![]), Err(INVALID));
            assert_eq!(student.position, old);
        }
        let mut board = position("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -");
        board.fen.push_str(" 0 1");
        board.proper = true;
        send("", Packet::Board(1, board.clone()));
        send("e2e4", Packet::Left(2));
        send("", Packet::Moves(String::new()));
        send("", Packet::Moves("♟".into()));
        let full = "x".repeat(MAX_LINE_BYTES);
        send(&full, Packet::Moves("a".into()));
        board.last = "e2e4".into();
        board.line = "e2e4".into();
        send(&full, Packet::Board(0, board.clone()));
        board.line = "e2e4 ".repeat(14).trim_end().into();
        assert!(board.valid());
        assert!(board.line.len() > INLINE_LINE_BYTES);
        send("", Packet::Board(0, board));
    }

    #[test]
    fn improper_lines_are_rejected_before_they_reach_a_student() {
        let mut board = position("8/8/8/8/8/8/8/8");
        board.line = "e2e4".into();
        assert!(!board.valid());
        board.proper = true;
        board.fen.push_str(" w KQkq - 0 1");
        board.fingerprint = board_hex(&board_of("8/8/8/8/8/8/8/8 w KQkq -"));
        board.last = "e2e4".into();
        assert!(board.valid());
        for bad in ["", "a7b8x e2e4", "e2e4 e7e5", "a2a3  e2e4", "e2e4 "] {
            board.line = bad.into();
            assert!(!board.valid());
        }
    }

    #[test]
    fn proper_positions_use_the_online_fingerprint_and_fit_the_existing_frame() {
        let fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";
        let mut board = position(fen);
        board.fen.push_str(" 0 1");
        board.proper = true;
        assert!(board.valid());
        let mut teacher = app(Role::Creator, "Teacher");
        let mut students = vec![];
        let mut out = vec![];
        teacher.annotate(vec![1], &mut out).unwrap();
        teacher.publish(board.clone(), &mut out).unwrap();
        assert!(teacher.annotations.is_empty());
        join(&mut teacher, &mut students, app(Role::Joiner, "Student"));
        assert_eq!(students[0].position.as_ref(), Some(&board));
        board.fen = board.fen.replace(" w ", " b ");
        assert!(!board.valid());
        board.proper = false;
        board.fingerprint = board_hex(&board_of(&board.fen));
        assert!(!board.valid());
        // Exercise the transport's length limit, even beyond a real game's counters.
        let mut max = position(&format!("{} b KQkq a3", "P".repeat(71)));
        max.proper = true;
        max.fen.push_str(" 149 1234567890");
        max.last = "a7b8n".into();
        max.line = max.last.clone();
        assert_eq!(max.fen.len(), 96);
        assert!(max.valid());
        assert!(
            serde_json::to_vec(&Packet::Previous(0, max.clone()))
                .unwrap()
                .len()
                <= BODY_LEN
        );
        assert!(
            serde_json::to_vec(&Packet::Board(0, max.clone()))
                .unwrap()
                .len()
                <= BODY_LEN
        );
        max.fen.push('0');
        assert!(!max.valid());
    }

    #[test]
    fn sessions_and_games_share_512_body_bytes_and_reject_one_more() {
        let mut teacher = app(Role::Creator, "Teacher");
        let mut students = vec![];
        join(&mut teacher, &mut students, app(Role::Joiner, "Student"));
        let code = teacher.code;
        let sender = teacher.peers.get_mut(&1).unwrap();
        let receiver = students[0].peers.get_mut(&1).unwrap();
        // Exercise the encrypted transport directly with synthetic JSON.
        // The UI and the participant list still enforce their own name limit.
        let padding = |n| Packet::Name(Some("x".repeat(n)));
        let n = 512 - serde_json::to_vec(&padding(0)).unwrap().len();
        assert!(sender.seal(code, &padding(n + 1)).is_err());
        let packet = padding(n);
        let bytes = binary(sender.seal(code, &packet).unwrap());
        assert_eq!(bytes.len(), 4 + 588);
        let frame = &bytes[4..];
        assert!(receiver.open(code, &frame[..587]).is_err());
        let mut tampered = frame.to_vec();
        tampered[40 + 20 + 511] ^= 1;
        assert!(receiver.open(code, &tampered).is_err());
        assert_eq!(receiver.open(code, frame).unwrap(), Some(packet));
        assert!(receiver.open(code, frame).is_err());
    }

    #[test]
    fn shared_feedback_fits_both_snapshots_and_cannot_leak_when_hidden() {
        let mut board = position(&format!("{} b KQkq a3", "P".repeat(71)));
        board.fen.push_str(" 149 1234567890");
        board.last = "a7b8n".into();
        board.line = board.last.clone();
        board.proper = true;
        board.quality = Some(SessionQuality::Inaccuracy);
        assert!(board.valid());
        board.control = Some(SessionControl {
            white: u32::MAX,
            black: u32::MAX,
            revision: u32::MAX,
        });
        board.score = Some(SessionScore::Mate(i32::MIN));
        assert!(!board.valid());
        board.bar = true;
        assert!(board.valid());
        let mut full = board.clone();
        full.line = "x".repeat(INLINE_LINE_BYTES);
        for packet in [
            Packet::Board(MAX_LINE_BYTES, full.clone()),
            Packet::Previous(MAX_LINE_BYTES, full),
        ] {
            let bytes = serde_json::to_vec(&packet).unwrap();
            assert!(bytes.len() <= BODY_LEN);
            assert_eq!(serde_json::from_slice::<Packet>(&bytes).unwrap(), packet);
        }
        board.last.clear();
        assert!(!board.valid());
        let mut free = position("8/8/8/8/8/8/8/8");
        free.bar = true;
        assert!(!free.valid());
        free.bar = false;
        free.quality = Some(SessionQuality::Good);
        assert!(!free.valid());
    }

    #[test]
    fn late_students_receive_the_other_board_and_marks_before_the_first_live_view() {
        let mut teacher = app(Role::Creator, "Teacher");
        let mut students = vec![];
        let mut out = vec![];
        let mut free = position("8/8/8/8/3N4/8/8/8");
        free.flipped = true;
        let mut proper = position("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -");
        proper.fen.push_str(" 0 1");
        proper.proper = true;
        teacher.publish(free.clone(), &mut out).unwrap();
        teacher.annotate(vec![65], &mut out).unwrap();
        teacher.publish(proper.clone(), &mut out).unwrap();
        teacher.annotate(vec![0], &mut out).unwrap();
        let mut student = app(Role::Joiner, "Student");
        let (tx, mut rx) = mpsc::unbounded_channel();
        student.emit = Box::new(move |event| tx.send(event).unwrap());
        join(&mut teacher, &mut students, student);
        assert!(
            matches!(rx.try_recv(), Ok(ClassroomEvent::Previous { position, annotations })
            if position == free && annotations == [65])
        );
        assert!(
            matches!(rx.try_recv(), Ok(ClassroomEvent::View { position, .. }) if position == proper)
        );
        assert_eq!(students[0].annotations, [0]);
        teacher.publish(free.clone(), &mut out).unwrap();
        deliver(&mut students, out);
        let mut later = app(Role::Joiner, "Later");
        let (tx, mut rx) = mpsc::unbounded_channel();
        later.emit = Box::new(move |event| tx.send(event).unwrap());
        join(&mut teacher, &mut students, later);
        assert!(
            matches!(rx.try_recv(), Ok(ClassroomEvent::Previous { position, annotations })
            if position == proper && annotations == [0])
        );
        assert_eq!(students[1].position.as_ref(), Some(&free));
        assert!(students[1].annotations.is_empty());
    }

    #[test]
    fn drawings_fit_one_packet_reach_late_joiners_and_follow_the_position() {
        let mut teacher = app(Role::Creator, "Asha");
        let mut students = vec![];
        let mut out = vec![];
        join(&mut teacher, &mut students, app(Role::Joiner, "Ravi"));
        let drawings: Vec<u16> = (0..12).map(|i| 0x3fff - i).collect();
        teacher.annotate(drawings.clone(), &mut out).unwrap();
        assert_eq!(out.len(), 1);
        deliver(&mut students, std::mem::take(&mut out));
        join(&mut teacher, &mut students, app(Role::Joiner, "Meera"));
        let mut board = teacher.position.clone().unwrap();
        board.flipped = true;
        teacher.publish(board, &mut out).unwrap();
        deliver(&mut students, std::mem::take(&mut out));
        assert!(students.iter().all(|s| s.annotations == drawings));
        teacher.annotate(vec![], &mut out).unwrap();
        deliver(&mut students, std::mem::take(&mut out));
        assert!(students.iter().all(|s| s.annotations.is_empty()));
        teacher.annotate(vec![0], &mut out).unwrap();
        teacher
            .publish(position("8/8/8/8/3N4/8/8/8"), &mut out)
            .unwrap();
        deliver(&mut students, out);
        assert!(students.iter().all(|s| s.annotations.is_empty()));
        assert!(teacher.annotations.is_empty());
    }

    #[test]
    fn reject_forged_oversized_malformed_and_stale_drawings() {
        let mut teacher = app(Role::Creator, "Asha");
        let mut students = vec![];
        let mut out = vec![];
        join(&mut teacher, &mut students, app(Role::Joiner, "Ravi"));
        assert_eq!(teacher.annotate(vec![1; 13], &mut out), Err(INVALID));
        assert_eq!(teacher.annotate(vec![0x4000], &mut out), Err(INVALID));
        assert_eq!(students[0].annotate(vec![0], &mut out), Err(INVALID));
        assert!(out.is_empty());
        let hash = teacher.position.as_ref().unwrap().fingerprint.clone();
        for (board, data) in [
            (hash.clone(), "wrong!".into()),
            (hash.clone(), "AA".into()),
            (hash.clone(), "QAA".into()),
            (hash.clone(), URL_SAFE_NO_PAD.encode([0; 26])),
            ("0000000000000000".into(), "AAA".into()),
        ] {
            let packet = Packet::Annotations { board, data };
            let bytes = binary(
                teacher
                    .peers
                    .get_mut(&1)
                    .unwrap()
                    .seal(teacher.code, &packet)
                    .unwrap(),
            );
            assert_eq!(students[0].binary(&bytes, &mut out), Err(INVALID));
        }
        let forged = students[0]
            .peers
            .get_mut(&1)
            .unwrap()
            .seal(
                teacher.code,
                &Packet::Annotations {
                    board: hash,
                    data: "AAA".into(),
                },
            )
            .unwrap();
        teacher
            .receive(Incoming::Binary(binary(forged)), &mut out)
            .unwrap();
        assert!(teacher.annotations.is_empty());
        assert!(matches!(&out[..],[Outgoing::Text(s)] if s.contains("reject")));
    }

    #[test]
    fn a_student_name_is_accepted_only_once_in_a_session() {
        let mut teacher = app(Role::Creator, "Asha");
        let mut students = vec![];
        join(&mut teacher, &mut students, app(Role::Joiner, "Meera"));
        let repeated = students[0]
            .peers
            .get_mut(&1)
            .unwrap()
            .seal(teacher.code, &Packet::Name(Some("Raj".into())))
            .unwrap();
        let mut out = vec![];
        teacher
            .receive(Incoming::Binary(binary(repeated)), &mut out)
            .unwrap();
        assert_eq!(teacher.people[&1].as_deref(), Some("Meera"));
        assert!(out.is_empty());
    }

    #[test]
    fn a_student_move_has_an_authenticated_sender_and_a_duplicate_does_not_remove_the_student() {
        let mut teacher = app(Role::Creator, "Teacher");
        let mut students = vec![];
        join(&mut teacher, &mut students, app(Role::Joiner, "Student"));
        let student = &mut students[0];
        let (tx, mut rx) = mpsc::unbounded_channel();
        teacher.emit = Box::new(move |event| {
            tx.send(event).unwrap();
        });
        let proposal = SessionMove {
            uci: "e2e4".into(),
            fingerprint: "05bd4852088c5cfd".into(),
            revision: 5,
        };
        let mut out = vec![];
        assert!(teacher.propose(proposal.clone(), &mut out).is_err());
        student.propose(proposal.clone(), &mut out).unwrap();
        let frame = binary(out.pop().unwrap());
        for _ in 0..2 {
            teacher
                .receive(Incoming::Binary(frame.clone()), &mut out)
                .unwrap();
        }
        assert!(
            matches!(rx.try_recv(), Ok(ClassroomEvent::Proposed{id:1,proposal:p}) if p==proposal)
        );
        assert!(rx.try_recv().is_err());
        assert!(out.is_empty());
        assert_eq!(teacher.people.len(), 2);
        // The next new message on this encrypted channel must still work.
        student
            .propose(
                SessionMove {
                    uci: "d2d4".into(),
                    ..proposal
                },
                &mut out,
            )
            .unwrap();
        teacher
            .receive(Incoming::Binary(binary(out.pop().unwrap())), &mut out)
            .unwrap();
        assert!(
            matches!(rx.try_recv(),Ok(ClassroomEvent::Proposed{id:1,proposal}) if proposal.uci=="d2d4")
        );
        let mut tampered = frame;
        tampered[64] ^= 1;
        teacher
            .receive(Incoming::Binary(tampered), &mut out)
            .unwrap();
        assert_eq!(teacher.people.len(), 1);
    }

    #[test]
    fn proper_moves_in_the_background_keep_free_live_for_current_and_late_students() {
        let mut teacher = app(Role::Creator, "Teacher");
        let mut students = vec![];
        let mut board = position("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -");
        board.fen.push_str(" 0 1");
        board.proper = true;
        board.control = Some(SessionControl {
            white: 1,
            black: 2,
            revision: 1,
        });
        teacher.publish(board.clone(), &mut vec![]).unwrap();
        teacher.annotate(vec![1], &mut vec![]).unwrap();
        let free = position("8/8/8/8/8/8/8/8");
        teacher.publish(free.clone(), &mut vec![]).unwrap();
        teacher.annotate(vec![2], &mut vec![]).unwrap();
        join(&mut teacher, &mut students, app(Role::Joiner, "One"));
        let (tx, mut rx) = mpsc::unbounded_channel();
        students[0].emit = Box::new(move |event| {
            tx.send(event).unwrap();
        });
        let mut after = position("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -");
        after.fen.push_str(" 0 1");
        after.proper = true;
        after.last = "e2e4".into();
        after.line = after.last.clone();
        after.control = Some(SessionControl {
            white: 1,
            black: 2,
            revision: 2,
        });
        let mut out = vec![];
        assert!(students[0].background(after.clone(), &mut out).is_err());
        assert!(teacher.background(free.clone(), &mut out).is_err());
        teacher.background(after.clone(), &mut out).unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(teacher.previous, Some((after.clone(), vec![])));
        deliver(&mut students, out);
        assert!(
            matches!(rx.try_recv(),Ok(ClassroomEvent::Previous{position,annotations}) if position==after && annotations.is_empty())
        );
        let mut later = app(Role::Joiner, "Two");
        let (tx, mut late) = mpsc::unbounded_channel();
        later.emit = Box::new(move |event| {
            tx.send(event).unwrap();
        });
        join(&mut teacher, &mut students, later);
        assert!(
            matches!(late.try_recv(),Ok(ClassroomEvent::Previous{position,annotations}) if position==after && annotations.is_empty())
        );
        for student in &students {
            assert_eq!(student.position.as_ref(), Some(&free));
            assert_eq!(student.annotations, [2]);
        }
    }

    #[test]
    fn a_valid_snapshot_applies_once_and_its_replay_is_rejected() {
        let mut teacher = app(Role::Creator, "Asha");
        let mut students = vec![];
        join(&mut teacher, &mut students, app(Role::Joiner, "Meera"));
        let next = position("8/8/8/8/3N4/8/8/8");
        let mut out = vec![];
        teacher.publish(next.clone(), &mut out).unwrap();
        let bytes = binary(out.pop().unwrap());
        let student = &mut students[0];
        student.binary(&bytes, &mut vec![]).unwrap();
        assert_eq!(student.position, Some(next));
        assert_eq!(student.binary(&bytes, &mut vec![]), Err(INVALID));
    }

    #[test]
    fn tampering_and_incorrect_fingerprints_are_rejected() {
        let mut teacher = app(Role::Creator, "Asha");
        let mut students = vec![];
        join(&mut teacher, &mut students, app(Role::Joiner, "Meera"));
        let mut next = position("8/8/8/8/3N4/8/8/8");
        next.fingerprint = "0000000000000000".into();
        assert_eq!(teacher.publish(next.clone(), &mut vec![]), Err(INVALID));
        let frame = teacher
            .peers
            .get_mut(&1)
            .unwrap()
            .seal(teacher.code, &Packet::Board(0, next))
            .unwrap();
        let bytes = binary(frame);
        let mut corrupt = bytes.clone();
        corrupt[60] ^= 1;
        let student = &mut students[0];
        let peer = student.peers.get_mut(&1).unwrap();
        assert_eq!(peer.open(student.code, &corrupt[4..]), Err(INVALID));
        assert_eq!(student.binary(&bytes, &mut vec![]), Err(INVALID));
        assert_eq!(student.position, teacher.position);
    }

    #[tokio::test(start_paused = true)]
    async fn a_full_class_can_receive_rapid_drawings_and_the_next_move() {
        rapid_drawings(false).await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_stalled_writer_does_not_release_an_oversized_burst() {
        rapid_drawings(true).await;
    }

    async fn rapid_drawings(stall: bool) {
        let mut teacher = app(Role::Creator, "Asha");
        let mut students = vec![];
        for _ in 0..LIMIT {
            join(&mut teacher, &mut students, app(Role::Joiner, "Student"));
        }
        let (link, mut wire) = Link::pair();
        let (tx, rx) = mpsc::channel(64);
        // Fill the board, erase each mark and fill it again.
        for n in (1..=12).chain((0..12).rev()).chain(1..=12) {
            tx.try_send(ClassroomUpdate::Annotations((0..n).collect()))
                .unwrap();
        }
        tx.try_send(ClassroomUpdate::Annotations(vec![])).unwrap();
        let next = position("8/8/8/8/3N4/8/8/8");
        tx.try_send(ClassroomUpdate::Board(next.clone())).unwrap();
        let task = tokio::spawn(async move { teacher.run(link, rx).await });
        if stall {
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        let start = tokio::time::Instant::now();
        // Same per-teacher burst and refill as the Worker for a room created
        // with ?students=LIMIT: BUCKET_SIZE 20 and 5 per second per student.
        let mut allowance = Pacer::with(0, 20.0 * LIMIT as f64, 5.0 * LIMIT as f64);
        for sent in 1..=38 * LIMIT {
            let frame = tokio::time::timeout(Duration::from_secs(1), wire.out.recv())
                .await
                .unwrap_or_else(|_| panic!("missing frame {sent}"))
                .expect("teacher disconnected");
            if sent <= 18 * LIMIT {
                assert_eq!(start.elapsed(), Duration::ZERO);
            }
            assert!(
                allowance.take(start.elapsed().as_millis() as u64),
                "relay would disconnect the class on frame {sent}"
            );
            deliver(&mut students, vec![frame]);
            if sent == 36 * LIMIT {
                assert!(start.elapsed() < Duration::from_secs(5));
                assert!(students.iter().all(|s| s.annotations.len() == 12));
            }
        }
        drop(tx);
        task.await.unwrap().unwrap();
        assert_eq!(
            wire.out.recv().await,
            Some(Outgoing::Close { for_good: true })
        );
        for student in students {
            assert_eq!(student.position.as_ref(), Some(&next));
            assert!(student.annotations.is_empty());
        }
    }

    #[tokio::test(start_paused = true)]
    async fn leave_does_not_keep_a_room_open_to_drain_pending_drawings() {
        let mut teacher = app(Role::Creator, "Asha");
        let mut students = vec![];
        join(&mut teacher, &mut students, app(Role::Joiner, "Ravi"));
        let (link, mut wire) = Link::pair();
        let (tx, rx) = mpsc::channel(1);
        tx.try_send(ClassroomUpdate::Annotations(vec![0])).unwrap();
        drop(tx);
        teacher.run(link, rx).await.unwrap();
        assert_eq!(
            wire.out.recv().await,
            Some(Outgoing::Close { for_good: true })
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_silent_relay_gives_up_after_thirty_seconds() {
        let mut student = app(Role::Joiner, "Ravi");
        let (link, _ends) = Link::pair();
        let (_tx, rx) = mpsc::channel(1);
        let start = tokio::time::Instant::now();
        let result = tokio::time::timeout(Duration::from_secs(31), student.run(link, rx)).await;
        assert_eq!(
            result.unwrap(),
            Err("The session did not answer. Try again.")
        );
        assert_eq!(start.elapsed(), Duration::from_secs(30));
    }

    #[tokio::test(start_paused = true)]
    async fn a_blocked_writer_disconnects_after_five_seconds() {
        let mut teacher = app(Role::Creator, "Asha");
        let (link, ends) = Link::pair();
        while link.tx.try_send(Outgoing::Ping).is_ok() {}
        ends.incoming
            .send(Incoming::Text(r#"{"type":"join","id":1}"#.into()))
            .await
            .unwrap();
        let (_tx, rx) = mpsc::channel(1);
        let start = tokio::time::Instant::now();
        let result = tokio::time::timeout(Duration::from_secs(6), teacher.run(link, rx)).await;
        assert_eq!(result.unwrap(), Err(DISCONNECTED));
        assert_eq!(start.elapsed(), Duration::from_secs(5));
    }

    struct Local(mpsc::UnboundedSender<(String, LinkEnds)>);
    impl Connector for Local {
        fn connect(&self, url: &str) -> Link {
            let (link, ends) = Link::pair();
            self.0.send((url.into(), ends)).unwrap();
            link
        }
    }

    #[tokio::test]
    async fn one_room_per_app_and_only_the_public_room_goes_in_the_url() {
        let (tx, mut sockets) = mpsc::unbounded_channel();
        let connector = Local(tx);
        let (events, mut rx) = mpsc::unbounded_channel();
        let room = Classroom::default();
        let start = |page, id| {
            room.start(
                page,
                ClassroomStart {
                    id,
                    code: None,
                    position: position("8/8/8/8/8/8/8/8"),
                },
                None,
                "ws://local",
                &connector,
                Box::new({
                    let tx = events.clone();
                    move |e| tx.send(e).unwrap()
                }),
            )
        };
        let old = room.page();
        room.reload();
        assert_eq!(start(old, 1), Err(DISCONNECTED));
        assert!(sockets.try_recv().is_err());
        start(room.page(), 1).unwrap();
        assert!(start(room.page(), 2).is_err());
        let (url, mut socket) = sockets.recv().await.unwrap();
        socket.incoming.send(Incoming::Opened).await.unwrap();
        socket
            .incoming
            .send(Incoming::Text(r#"{"type":"created"}"#.into()))
            .await
            .unwrap();
        let Some(ClassroomEvent::Created { code }) = rx.recv().await else {
            panic!()
        };
        // A new class asks the relay for 25 students (owner, 2026-12-20).
        assert_eq!(
            url,
            format!(
                "ws://local/v2/create/session/{}?students=25",
                GameCode::parse(&code).unwrap().room()
            )
        );
        assert!(matches!(
            rx.recv().await,
            Some(ClassroomEvent::View { me: 0, .. })
        ));
        room.leave(2);
        let board = position("8/8/8/8/3N4/8/8/8");
        assert!(
            room.update(2, ClassroomUpdate::Board(board.clone()))
                .await
                .is_err()
        );
        room.update(1, ClassroomUpdate::Board(board)).await.unwrap();
        room.leave(1);
        assert_eq!(
            socket.out.recv().await,
            Some(Outgoing::Close { for_good: true })
        );
        start(room.page(), 2).unwrap();
        let (_, socket) = sockets.recv().await.unwrap();
        drop(socket);
        assert!(matches!(
            rx.recv().await,
            Some(ClassroomEvent::Ended { .. })
        ));
    }

    #[tokio::test]
    async fn a_student_joins_without_stating_a_class_size() {
        let (tx, mut sockets) = mpsc::unbounded_channel();
        let room = Classroom::default();
        let code = GameCode::new(42, 12).unwrap();
        room.start(
            room.page(),
            ClassroomStart {
                id: 1,
                code: Some(code.display()),
                position: position("8/8/8/8/8/8/8/8"),
            },
            None,
            "ws://local",
            &Local(tx),
            Box::new(|_| {}),
        )
        .unwrap();
        let (url, _socket) = sockets.recv().await.unwrap();
        assert_eq!(url, format!("ws://local/v2/join/session/{}", code.room()));
    }
}

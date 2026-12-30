//! Tests only: a simulated network for whole online games.
//!
//! - **The relay model** follows docs/online-relay-protocol.md: rooms, seats,
//!   handshake forwarding during a join, `start` and seat tickets, stamps
//!   strictly increasing within one life of the room (and above a valid stamp
//!   floor or the ticket's issue time after a restart), receipts and tickets
//!   signed with HMAC-SHA256 as the contract says, `peer` notices, `resume`,
//!   the rate bucket (20, 5 a second; over it a frame is dropped with `error
//!   rate`), and its close codes.
//! - **The network** keeps each connection in order (TCP) with a seeded delay,
//!   and injects faults: cut connections that one side notices only later
//!   (half-open), relay restarts (with its clock set back), apps that crash
//!   (in the middle of their actions too: between sealing and saving), sleep,
//!   or stay away; a misbehaving relay that sends a frame twice or late.
//! - **Players** play like the window does: a move on their turn (ply count
//!   from their own log), draw offers and answers, flag claims, resignation,
//!   a rematch, and leaving; and, in rooms that chat, chat messages at any
//!   time (ASCII, Hindi, emoji, markup, the longest allowed).
//! - **Chat asks first**: in rooms that chat, the players invite, accept,
//!   decline, take back and end chat at any time (both at once too), and
//!   try to send lines in every state (refused unless chat is open). Some
//!   rooms have an older app on one side (no mark in its hello): chat is
//!   open there without asking, and no invitation is ever sent.
//! - **The window** of each app records every chat message of the friend as
//!   it is shown: each once, never with other words, in order, and only ones
//!   the friend sent while its chat was open, shown while this window was
//!   told chat is open here too. After the room, the two agree on whether
//!   chat is open (the same chat, or none), and every line sent in a chat
//!   the friend is still in was shown to the friend.
//!
//! Everything random comes from the seed, which a failing test prints.

use std::cmp::Reverse;
use std::collections::{BTreeMap, BinaryHeap, HashMap};

use hmac::{Hmac, KeyInit, Mac};
use sha2::{Digest, Sha256};

use super::Role;
use super::code::{GameCode, Room};
use super::events::{OnlineEnd, OnlineEvent, OnlineLogEntry};
use super::frame::{FRAME_LEN, Header, RECEIPT_LEN, RESEND_LEN};
use super::message::{Color, GameSetup, OnlineMessage, TimeControl};
use super::relay::{self, Endpoint};
use super::saved::SavedSession;
use super::session::{Action, Input, Jitter, Session};

/// Relay time = simulated time + this (a plausible Unix time in ms).
pub const EPOCH: u64 = 1_765_400_000_000;
const SECRET: &[u8] = b"simulated relay secret";
pub const APP_VERSION: &str = "0.6.0";
/// An app whose hello carries no marks (too long for them), as a 0.6.0 app's
/// carries none: chat is open without asking with it, and it takes no calls.
pub const OLD_APP_VERSION: &str = "0.6.0-an-app-from-before-0.7";

fn mac16(parts: &[&[u8]]) -> [u8; 16] {
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(SECRET).unwrap();
    for p in parts {
        mac.update(p);
    }
    let full = mac.finalize().into_bytes();
    let mut out = [0u8; 16];
    out.copy_from_slice(&full[..16]);
    out
}

fn b64(bytes: &[u8]) -> String {
    use base64::Engine as _;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn unb64(text: &str) -> Option<Vec<u8>> {
    use base64::Engine as _;
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(text)
        .ok()
}

/// A seeded random source for the network and the players.
#[derive(Debug, Clone)]
pub struct Dice(Jitter);

impl Dice {
    pub fn new(seed: u64) -> Dice {
        Dice(Jitter::new(seed.wrapping_mul(0x2545_F491_4F6C_DD1D)))
    }
    pub fn between(&mut self, lo: u64, hi: u64) -> u64 {
        self.0.between(lo, hi)
    }
    /// True with probability `per_mille` / 1000.
    pub fn chance(&mut self, per_mille: u64) -> bool {
        self.between(0, 1000) < per_mille
    }
}

// ---------------------------------------------------------------------------
// The relay model
// ---------------------------------------------------------------------------

type ConnId = u64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RoomStage {
    Waiting,
    Joining,
    Started,
}

#[derive(Debug, Clone)]
struct RoomModel {
    stage: RoomStage,
    created: u64,
    join_started: u64,
    session: u64,
    creator: Option<ConnId>,
    joiner: Option<ConnId>,
    attempts: u32,
    last_stamp: u64,
}

/// A room's call as the relay keeps it (contract §11): its tag, which
/// seats published, and what each published last (the SDP's words after
/// `offer `, so an offer names the track it carries). Kept apart from the
/// rooms, as the Budget's ledger is (it outlives a restart of the room and
/// a seat's lost connection; a seat that comes back finds its part there).
#[derive(Debug, Clone, Default)]
pub struct VoiceRoom {
    pub call: String,
    pub opened: [bool; 2],
    pub tracks: [Option<String>; 2],
}

#[derive(Debug, Clone)]
struct ConnModel {
    app: usize,
    room: String,
    role: Option<Role>,
    endpoint: Endpoint,
    seated: bool,
    tokens: f64,
    at: u64,
    drops_in_row: u32,
}

/// What the relay sends: to an app on a connection, or a close.
#[derive(Debug, Clone)]
pub enum RelayOut {
    Binary(ConnId, Vec<u8>),
    Text(ConnId, String),
    Close(ConnId, u16),
}

#[derive(Default)]
pub struct RelayModel {
    rooms: BTreeMap<String, RoomModel>,
    conns: BTreeMap<ConnId, ConnModel>,
    /// Added to the relay's clock (a restarted object on another machine may be behind).
    pub skew: i64,
    /// Misbehaving relay: send this forwarded frame twice.
    pub duplicate_next: bool,
    /// Tests: forward this many more syncs (seq 0) into nothing.
    pub drop_syncs: u32,
    /// Tests: forward this many more logged frames into nothing (lost on the
    /// way to the other app; the sender still gets its receipt).
    pub drop_logged: u32,
    /// Tests: forward nothing to this app (a dead line the relay does not
    /// know about yet); receipts still say "here".
    pub void: Option<usize>,
    pub stats: RelayStats,
    /// Voice (contract §11): None, a relay from before calls (no `voice`
    /// flag, and `voice-*` closes 4400); otherwise how it answers.
    pub voice: Option<VoiceModel>,
    /// The rooms' calls (the Budget's ledger: never cleared by a restart).
    pub calls: BTreeMap<String, VoiceRoom>,
    /// Connections whose app closed them for good (left the room): their
    /// seat's call ends. Any other close is a lost line: the call stays.
    left: std::collections::HashSet<ConnId>,
}

/// How the relay model answers calls: the signalling of contract §11 with a
/// stand-in for Cloudflare (SDP texts that name the seat), no audio.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VoiceModel {
    On,
    /// Refuses every call with this reason (`off`, `month`, `service`).
    Refuse(&'static str),
}

#[derive(Debug, Default, Clone)]
pub struct RelayStats {
    pub frames: u64,
    /// Stale handshake frames, `start` or `failed` of an ended join attempt.
    pub quiet_drops: u64,
    /// Sockets closed 4400: an honest app never gets one.
    pub protocol_closes: u64,
    pub resends_with_receipt: u64,
    pub rate_drops: u64,
    pub restarts: u64,
}

fn ticket(room: &str, kind: u8, role: Role, issued: u64) -> String {
    let mut t = vec![1, kind, role.rank(), 0];
    t.extend(issued.to_be_bytes());
    let mac = mac16(&[b"eighth-rank ticket 1", room.as_bytes(), &t]);
    t.extend(mac);
    b64(&t)
}

/// The `ticket` message giving a seat ticket of `session`.
fn seat_ticket(
    room: &str,
    conn: ConnId,
    role: Role,
    session: u64,
    t: u64,
    voice: bool,
) -> RelayOut {
    RelayOut::Text(
        conn,
        format!(
            r#"{{"type":"ticket","role":"{}","ticket":"{}","started":{session},"expires":{},"now":{t}{}}}"#,
            role.word(),
            ticket(room, 2, role, session),
            session + 43_200_000,
            if voice { r#","voice":true"# } else { "" }
        ),
    )
}

fn read_ticket(room: &str, text: &str) -> Option<(u8, Role, u64)> {
    let t = unb64(text)?;
    if t.len() != 28 || t[0] != 1 || t[3] != 0 {
        return None;
    }
    if mac16(&[b"eighth-rank ticket 1", room.as_bytes(), &t[..12]]) != t[12..28] {
        return None;
    }
    let role = match t[2] {
        0 => Role::Creator,
        1 => Role::Joiner,
        _ => return None,
    };
    let mut issued = [0u8; 8];
    issued.copy_from_slice(&t[4..12]);
    Some((t[1], role, u64::from_be_bytes(issued)))
}

fn receipt_mac(room: &str, session: u64, stamp: u64, frame: &[u8]) -> [u8; 16] {
    let hash: [u8; 32] = Sha256::digest(frame).into();
    mac16(&[
        b"eighth-rank receipt 1",
        room.as_bytes(),
        &session.to_be_bytes(),
        &stamp.to_be_bytes(),
        &hash,
    ])
}

impl RelayModel {
    fn time(&self, now: u64) -> u64 {
        (EPOCH as i64 + now as i64 + self.skew) as u64
    }

    /// A new connection reaches the relay.
    pub fn open(
        &mut self,
        now: u64,
        conn: ConnId,
        app: usize,
        endpoint: Endpoint,
        room: &str,
    ) -> Vec<RelayOut> {
        let t = self.time(now);
        self.conns.insert(
            conn,
            ConnModel {
                app,
                room: room.to_owned(),
                role: None,
                endpoint,
                seated: false,
                tokens: 20.0,
                at: now,
                drops_in_row: 0,
            },
        );
        let mut out = Vec::new();
        match endpoint {
            Endpoint::Create => {
                let taken = self
                    .rooms
                    .get(room)
                    .is_some_and(|r| r.creator.is_some() || r.joiner.is_some());
                if taken {
                    return self.refuse(conn, 4409, "in-use", t);
                }
                self.rooms.insert(
                    room.to_owned(),
                    RoomModel {
                        stage: RoomStage::Waiting,
                        created: t,
                        join_started: 0,
                        session: 0,
                        creator: Some(conn),
                        joiner: None,
                        attempts: 0,
                        last_stamp: 0,
                    },
                );
                let c = self.conns.get_mut(&conn).unwrap();
                c.role = Some(Role::Creator);
                c.seated = true;
                out.push(RelayOut::Text(
                    conn,
                    format!(
                        r#"{{"type":"created","ticket":"{}","expires":{},"now":{t}}}"#,
                        ticket(room, 1, Role::Creator, t),
                        t + 1_800_000
                    ),
                ));
            }
            Endpoint::Join => {
                let Some(r) = self.rooms.get_mut(room) else {
                    return self.refuse(conn, 4404, "not-found", t);
                };
                match r.stage {
                    RoomStage::Started => return self.refuse(conn, 4424, "started", t),
                    RoomStage::Joining => return self.refuse(conn, 4423, "busy", t),
                    RoomStage::Waiting if r.creator.is_none() => {
                        return self.refuse(conn, 4404, "not-found", t);
                    }
                    RoomStage::Waiting if r.attempts >= 3 => {
                        return self.refuse(conn, 4410, "used-up", t);
                    }
                    RoomStage::Waiting => {}
                }
                r.stage = RoomStage::Joining;
                r.attempts += 1;
                r.join_started = t;
                r.joiner = Some(conn);
                let creator = r.creator.unwrap();
                let c = self.conns.get_mut(&conn).unwrap();
                c.role = Some(Role::Joiner);
                c.seated = true;
                out.push(RelayOut::Text(
                    conn,
                    format!(
                        r#"{{"type":"joined","ticket":"{}","expires":{},"attempt":{},"now":{t}}}"#,
                        ticket(room, 1, Role::Joiner, t),
                        t + 1_800_000,
                        r.attempts
                    ),
                ));
                out.push(RelayOut::Text(
                    creator,
                    format!(
                        r#"{{"type":"peer","state":"joining","attempt":{},"now":{t}}}"#,
                        r.attempts
                    ),
                ));
            }
            Endpoint::Resume => {}
        }
        out
    }

    fn refuse(&mut self, conn: ConnId, code: u16, text: &str, t: u64) -> Vec<RelayOut> {
        if code == 4400 {
            self.stats.protocol_closes += 1;
        }
        self.conns.remove(&conn);
        vec![
            RelayOut::Text(
                conn,
                format!(r#"{{"type":"error","code":"{text}","now":{t}}}"#),
            ),
            RelayOut::Close(conn, code),
        ]
    }

    /// The app closes this connection for good (it leaves the room): the
    /// close, when noticed, ends its seat's call.
    pub fn will_leave(&mut self, conn: ConnId) {
        self.left.insert(conn);
    }

    /// The relay notices a connection closed.
    pub fn closed(&mut self, now: u64, conn: ConnId) -> Vec<RelayOut> {
        let out = self.closed_inner(now, conn);
        // The last connection gone: the room keeps nothing (contract item 18).
        let empty: Vec<String> = self
            .rooms
            .iter()
            .filter(|(_, r)| r.creator.is_none() && r.joiner.is_none())
            .map(|(k, _)| k.clone())
            .collect();
        for k in empty {
            self.rooms.remove(&k);
        }
        out
    }

    fn closed_inner(&mut self, now: u64, conn: ConnId) -> Vec<RelayOut> {
        let t = self.time(now);
        let Some(c) = self.conns.remove(&conn) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        let Some(r) = self.rooms.get_mut(&c.room) else {
            return out;
        };
        let is_creator = r.creator == Some(conn);
        let is_joiner = r.joiner == Some(conn);
        if !is_creator && !is_joiner {
            return out;
        }
        match r.stage {
            RoomStage::Joining => {
                if is_joiner {
                    r.joiner = None;
                    r.stage = RoomStage::Waiting;
                    let used_up = r.attempts >= 3;
                    if let Some(creator) = r.creator {
                        out.push(RelayOut::Text(
                            creator,
                            format!(
                                r#"{{"type":"peer","state":"left","now":{t},"attempts":{}}}"#,
                                r.attempts
                            ),
                        ));
                        if used_up {
                            let room = c.room.clone();
                            self.rooms.remove(&room);
                            out.extend(self.refuse(creator, 4410, "used-up", t));
                        }
                    }
                } else {
                    r.creator = None;
                    if let Some(joiner) = r.joiner.take() {
                        self.conns.remove(&joiner);
                        out.push(RelayOut::Text(
                            joiner,
                            format!(r#"{{"type":"error","code":"creator-away","now":{t}}}"#),
                        ));
                        out.push(RelayOut::Close(joiner, 4402));
                    }
                    r.stage = RoomStage::Waiting;
                }
            }
            RoomStage::Waiting => {
                if is_creator {
                    r.creator = None;
                }
            }
            RoomStage::Started => {
                let other = if is_creator {
                    r.creator = None;
                    r.joiner
                } else {
                    r.joiner = None;
                    r.creator
                };
                if let Some(other) = other {
                    out.push(RelayOut::Text(
                        other,
                        format!(r#"{{"type":"peer","state":"away","now":{t}}}"#),
                    ));
                }
                // A seat that leaves the room ends its call (contract §11.3,
                // 6); one whose line was lost keeps it (the media does not go
                // through the relay; its part waits in the ledger).
                if self.left.remove(&conn)
                    && let Some(v) = self.calls.remove(&c.room)
                    && let Some(other) = other
                {
                    out.push(RelayOut::Text(
                        other,
                        format!(
                            r#"{{"type":"voice-closed","call":"{}","why":"left","now":{t}}}"#,
                            v.call
                        ),
                    ));
                }
            }
        }
        out
    }

    /// A seat's `voice-*` message (contract §11.3), Cloudflare stood in for:
    /// an answer names the offer it answers (`v=0 answer to <offer>`), an
    /// offer of a track names what was published (`v=0 offer of <offer>`).
    fn voice_text(
        &mut self,
        room: &str,
        role: Role,
        kind: &str,
        v: &serde_json::Value,
        t: u64,
    ) -> Vec<RelayOut> {
        let refusal = match self.voice {
            Some(VoiceModel::Refuse(reason)) => Some(reason),
            _ => None,
        };
        let r = self.rooms.get(room).expect("the caller found it");
        let seats = [r.creator, r.joiner];
        let me = seats[role.rank() as usize];
        let mine = role.rank() as usize;
        let Some(call) = v["call"].as_str().map(str::to_owned) else {
            let conn = me.expect("the sender is seated");
            return self.refuse(conn, 4400, "bad-json", t);
        };
        let say = |conn: Option<ConnId>, body: String| {
            conn.map(|c| RelayOut::Text(c, format!(r#"{{{body},"now":{t}}}"#)))
        };
        let track = |sdp: &serde_json::Value| {
            sdp.as_str()
                .unwrap_or("")
                .strip_prefix("v=0 offer ")
                .unwrap_or("?")
                .to_owned()
        };
        let mut out = Vec::new();
        // Each seat hears the other's newest track (once both published).
        let offers = |v: &VoiceRoom, to: Option<usize>| -> Vec<RelayOut> {
            let mut out = Vec::new();
            if v.opened != [true, true] {
                return out;
            }
            for (seat, from) in [(0usize, 1usize), (1, 0)] {
                if to.is_some_and(|x| x != seat) {
                    continue;
                }
                let of = v.tracks[from].clone().unwrap_or_default();
                out.extend(say(
                    seats[seat],
                    format!(
                        r#""type":"voice-offer","call":"{}","sdp":"v=0 offer of {of}""#,
                        v.call
                    ),
                ));
            }
            out
        };
        match kind {
            "voice-check" => out.extend(say(
                me,
                match refusal {
                    Some(reason) => {
                        format!(r#""type":"voice-unavailable","call":"{call}","reason":"{reason}""#)
                    }
                    None => format!(r#""type":"voice-ready","call":"{call}""#),
                },
            )),
            "voice-open" | "voice-replace" => {
                if let Some(reason) = refusal {
                    out.extend(say(
                        me,
                        format!(
                            r#""type":"voice-unavailable","call":"{call}","reason":"{reason}""#
                        ),
                    ));
                    return out;
                }
                let current = self.calls.get(room).map(|v| v.call.clone());
                if kind == "voice-replace" && current.as_deref() != Some(call.as_str()) {
                    // A call the room no longer has: the app settles.
                    out.extend(say(
                        me,
                        format!(r#""type":"voice-closed","call":"{call}","why":"hangup""#),
                    ));
                    return out;
                }
                if current.as_deref() != Some(call.as_str()) {
                    if let Some(old) = current {
                        for seat in seats {
                            out.extend(say(
                                seat,
                                format!(r#""type":"voice-closed","call":"{old}","why":"replaced""#),
                            ));
                        }
                    }
                    self.calls.insert(
                        room.to_owned(),
                        VoiceRoom {
                            call: call.clone(),
                            ..VoiceRoom::default()
                        },
                    );
                }
                let published = track(&v["sdp"]);
                let room_call = self.calls.get_mut(room).expect("just made");
                room_call.opened[mine] = true;
                room_call.tracks[mine] = Some(published);
                let v = room_call;
                out.extend(say(
                    me,
                    format!(
                        r#""type":"voice-answer","call":"{call}","sdp":"v=0 answer to {}""#,
                        v.tracks[mine].clone().unwrap_or_default()
                    ),
                ));
                let v = v.clone();
                out.extend(offers(&v, None));
            }
            "voice-answer" => {
                if self.calls.get(room).is_some_and(|v| v.call == call) {
                    out.extend(say(
                        me,
                        format!(r#""type":"voice-peer","call":"{call}","state":"on""#),
                    ));
                }
            }
            "voice-close" => {
                if self.calls.get(room).is_some_and(|v| v.call == call) {
                    self.calls.remove(room);
                    for seat in seats {
                        out.extend(say(
                            seat,
                            format!(r#""type":"voice-closed","call":"{call}","why":"hangup""#),
                        ));
                    }
                } else {
                    out.extend(say(
                        me,
                        format!(r#""type":"voice-closed","call":"{call}","why":"hangup""#),
                    ));
                }
            }
            _ => {
                let conn = me.expect("the sender is seated");
                return self.refuse(conn, 4400, "not-allowed", t);
            }
        }
        out
    }

    /// One room's object was restarted (evicted, or moved to another
    /// machine): that room and its connections are gone; every other room
    /// is as it was (one Durable Object per room).
    pub fn restart_room(&mut self, room: &str) -> Vec<ConnId> {
        self.stats.restarts += 1;
        self.rooms.remove(room);
        let conns: Vec<ConnId> = self
            .conns
            .iter()
            .filter(|(_, c)| c.room == room)
            .map(|(id, _)| *id)
            .collect();
        for c in &conns {
            self.conns.remove(c);
        }
        conns
    }

    /// The room a connection is in.
    pub fn room_of(&self, conn: ConnId) -> Option<&str> {
        self.conns.get(&conn).map(|c| c.room.as_str())
    }

    /// The relay was restarted: every room and connection is gone.
    pub fn restart(&mut self) -> Vec<ConnId> {
        self.stats.restarts += 1;
        self.rooms.clear();
        let conns: Vec<ConnId> = self.conns.keys().copied().collect();
        self.conns.clear();
        conns
    }

    fn take_token(&mut self, now: u64, conn: ConnId) -> bool {
        let c = self.conns.get_mut(&conn).unwrap();
        c.tokens = (c.tokens + (now.saturating_sub(c.at)) as f64 / 1000.0 * 5.0).min(20.0);
        c.at = now;
        if c.tokens >= 1.0 {
            c.tokens -= 1.0;
            c.drops_in_row = 0;
            true
        } else {
            c.drops_in_row += 1;
            false
        }
    }

    pub fn text(&mut self, now: u64, conn: ConnId, text: &str) -> Vec<RelayOut> {
        let t = self.time(now);
        if !self.conns.contains_key(&conn) {
            return Vec::new();
        }
        if text == "ping" {
            return vec![RelayOut::Text(conn, "pong".into())];
        }
        if !self.take_token(now, conn) {
            return self.rate_drop(conn, t, None);
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(text) else {
            return self.refuse(conn, 4400, "bad-json", t);
        };
        let c = self.conns[&conn].clone();
        let kind = v["type"].as_str().unwrap_or("");
        if c.endpoint == Endpoint::Resume && !c.seated {
            if kind != "resume" {
                return self.refuse(conn, 4400, "bad-first", t);
            }
            return self.resume(now, conn, &v);
        }
        let room = c.room.clone();
        let Some(r) = self.rooms.get_mut(&room) else {
            return self.refuse(conn, 4400, "not-allowed", t);
        };
        // `start` and `failed` name their join attempt (contract item 16).
        if matches!(kind, "start" | "failed") && c.role == Some(Role::Creator) {
            let Some(attempt) = v["attempt"].as_u64() else {
                return self.refuse(conn, 4400, "not-allowed", t);
            };
            let current = u64::from(r.attempts);
            if attempt < current || (attempt == current && r.stage != RoomStage::Joining) {
                // An attempt that already ended: dropped quietly.
                self.stats.quiet_drops += 1;
                return Vec::new();
            }
            if attempt > current || attempt == 0 {
                return self.refuse(conn, 4400, "not-allowed", t);
            }
        }
        let voice = self.voice.is_some();
        if kind.starts_with("voice-")
            && voice
            && r.stage == RoomStage::Started
            && let Some(role) = c.role
        {
            return self.voice_text(&room, role, kind, &v, t);
        }
        match (kind, c.role) {
            ("start", Some(Role::Creator)) if r.stage == RoomStage::Joining => {
                // The session is the joiner's attempt (contract §3.5, item 17).
                r.stage = RoomStage::Started;
                r.session = r.join_started;
                r.last_stamp = r.last_stamp.max(t);
                let session = r.session;
                let mut out = Vec::new();
                for (seat, role) in [(r.creator, Role::Creator), (r.joiner, Role::Joiner)] {
                    if let Some(seat) = seat {
                        out.push(seat_ticket(&room, seat, role, session, t, voice));
                    }
                }
                out
            }
            ("failed", Some(Role::Creator)) if r.stage == RoomStage::Joining => {
                let joiner = r.joiner;
                self.rooms.remove(&room);
                self.conns.remove(&conn);
                let mut out = Vec::new();
                if let Some(j) = joiner {
                    self.conns.remove(&j);
                    out.push(RelayOut::Text(
                        j,
                        format!(r#"{{"type":"error","code":"wrong-code","now":{t}}}"#),
                    ));
                    out.push(RelayOut::Close(j, 4401));
                }
                out.push(RelayOut::Close(conn, 1000));
                out
            }
            ("cancel", Some(Role::Creator)) if r.stage != RoomStage::Started => {
                let joiner = r.joiner;
                self.rooms.remove(&room);
                self.conns.remove(&conn);
                let mut out = Vec::new();
                if let Some(j) = joiner {
                    self.conns.remove(&j);
                    out.push(RelayOut::Text(
                        j,
                        format!(r#"{{"type":"error","code":"cancelled","now":{t}}}"#),
                    ));
                    out.push(RelayOut::Close(j, 4410));
                }
                out.push(RelayOut::Close(conn, 1000));
                out
            }
            _ => self.refuse(conn, 4400, "not-allowed", t),
        }
    }

    fn resume(&mut self, now: u64, conn: ConnId, v: &serde_json::Value) -> Vec<RelayOut> {
        let voice = self.voice.is_some();
        const CODE_LIFE: u64 = 1_800_000;
        const SEAT_LIFE: u64 = 43_200_000;
        const NOT_YET: u64 = 300_000;
        let t = self.time(now);
        let room = self.conns[&conn].room.clone();
        let Some((kind, role, issued)) = v["ticket"].as_str().and_then(|x| read_ticket(&room, x))
        else {
            return self.refuse(conn, 4403, "bad-ticket", t);
        };
        let life = if kind == 1 { CODE_LIFE } else { SEAT_LIFE };
        if t > issued + life {
            return self.refuse(conn, 4410, "expired", t);
        }
        let blank = |stage: RoomStage, created: u64, session: u64| RoomModel {
            stage,
            created,
            join_started: 0,
            session,
            creator: None,
            joiner: None,
            attempts: 0,
            last_stamp: 0,
        };
        // What the room becomes if the ticket is accepted (contract §5.4);
        // a refused resume changes nothing. `created` 0: not known (rebuilt
        // from a seat ticket).
        enum Seat {
            Plain(RoomModel),
            /// A joiner's seat ticket brings a waiting creator into the game.
            BringCreator(RoomModel, ConnId),
            /// A creator's code ticket into the started game it made.
            CreatorIntoGame(RoomModel),
        }
        let existing = self.rooms.get(&room).cloned();
        let decision = match (kind, role, existing) {
            (2, _, None) => Seat::Plain(blank(RoomStage::Started, 0, issued)),
            (2, _, Some(r)) if r.stage == RoomStage::Started => {
                if r.session != issued {
                    return self.refuse(conn, 4409, "in-use", t);
                }
                Seat::Plain(r)
            }
            (2, Role::Joiner, Some(r))
                if r.stage == RoomStage::Waiting
                    && r.creator.is_some()
                    && issued >= r.created
                    && issued <= r.created + CODE_LIFE =>
            {
                let creator = r.creator.unwrap();
                let mut g = r;
                g.stage = RoomStage::Started;
                g.session = issued;
                Seat::BringCreator(g, creator)
            }
            (2, _, Some(_)) => return self.refuse(conn, 4409, "in-use", t),
            (1, Role::Creator, None) => Seat::Plain(blank(RoomStage::Waiting, issued, 0)),
            (1, Role::Creator, Some(r))
                if matches!(r.stage, RoomStage::Waiting | RoomStage::Joining)
                    && r.created == issued =>
            {
                // Its three attempts used while its old line was still held.
                if r.attempts >= 3 {
                    return self.refuse(conn, 4410, "used-up", t);
                }
                Seat::Plain(r)
            }
            (1, Role::Creator, Some(r))
                if r.stage == RoomStage::Started
                    && (r.created == issued
                        || (r.created == 0
                            && r.session >= issued
                            && r.session <= issued + CODE_LIFE)) =>
            {
                Seat::CreatorIntoGame(r)
            }
            (1, Role::Creator, Some(_)) => return self.refuse(conn, 4409, "in-use", t),
            (1, Role::Joiner, Some(r)) if r.stage == RoomStage::Started && r.session == issued => {
                Seat::Plain(r)
            }
            (1, Role::Joiner, None) if t < issued + NOT_YET => {
                return self.refuse(conn, 4408, "not-yet", t);
            }
            (1, Role::Joiner, _) => return self.refuse(conn, 4410, "expired", t),
            _ => return self.refuse(conn, 4403, "bad-ticket", t),
        };
        let mut out = Vec::new();
        let (mut r, brought, creator_ticket) = match decision {
            Seat::Plain(r) => (r, None, false),
            Seat::BringCreator(r, c) => (r, Some(c), false),
            Seat::CreatorIntoGame(r) => (r, None, true),
        };
        // A creator back to a room with a join in progress ends that join.
        let mut ended_join = None;
        if kind == 1 && role == Role::Creator && r.stage == RoomStage::Joining {
            ended_join = r.joiner.take();
            r.stage = RoomStage::Waiting;
        }
        // The ticket's issue time and a valid floor keep new stamps above.
        r.last_stamp = r.last_stamp.max(issued);
        if let Some(floor) = v["floor"].as_str().and_then(unb64)
            && floor.len() == 56
        {
            let mut stamp = [0u8; 8];
            stamp.copy_from_slice(&floor[..8]);
            let stamp = u64::from_be_bytes(stamp);
            let want = mac16(&[
                b"eighth-rank receipt 1",
                room.as_bytes(),
                &r.session.to_be_bytes(),
                &stamp.to_be_bytes(),
                &floor[24..56],
            ]);
            if want == floor[8..24] {
                r.last_stamp = r.last_stamp.max(stamp);
            }
        }
        let old = match role {
            Role::Creator => r.creator.replace(conn),
            Role::Joiner => r.joiner.replace(conn),
        };
        let other = match role {
            Role::Creator => r.joiner,
            Role::Joiner => r.creator,
        };
        let stage = r.stage;
        let session = r.session;
        // Never a time below a stamp given (#77).
        let t = t.max(r.last_stamp);
        self.rooms.insert(room.clone(), r);
        let c = self.conns.get_mut(&conn).unwrap();
        c.role = Some(role);
        c.seated = true;
        if let Some(j) = ended_join {
            self.conns.remove(&j);
            out.push(RelayOut::Text(
                j,
                format!(r#"{{"type":"error","code":"creator-away","now":{t}}}"#),
            ));
            out.push(RelayOut::Close(j, 4402));
        }
        let replaced = old.is_some_and(|o| o != conn);
        if let Some(old) = old.filter(|o| *o != conn) {
            self.conns.remove(&old);
            out.push(RelayOut::Text(
                old,
                format!(r#"{{"type":"error","code":"replaced","now":{t}}}"#),
            ));
            out.push(RelayOut::Close(old, 4001));
        }
        // A code ticket into a started game: its seat ticket first.
        if kind == 1 && stage == RoomStage::Started || creator_ticket {
            out.push(seat_ticket(&room, conn, role, session, t, voice));
        }
        let (state, peer) = match stage {
            RoomStage::Started => ("started", if other.is_some() { "here" } else { "away" }),
            _ => ("waiting", "none"),
        };
        out.push(RelayOut::Text(
            conn,
            format!(
                r#"{{"type":"resumed","role":"{}","state":"{state}","peer":"{peer}","expires":{},"now":{t}{}}}"#,
                role.word(),
                session + SEAT_LIFE,
                if voice { r#","voice":true"# } else { "" }
            ),
        ));
        // A seat taken by a new connection keeps the room's call (its part
        // goes to the new connection: contract §11.3, 6).
        let _ = replaced;
        if let Some(c) = brought {
            // The waiting creator takes its seat: its ticket, then peer here.
            out.push(seat_ticket(&room, c, Role::Creator, session, t, voice));
            out.push(RelayOut::Text(
                c,
                format!(r#"{{"type":"peer","state":"here","now":{t}}}"#),
            ));
        } else if stage == RoomStage::Started
            && let Some(other) = other
        {
            out.push(RelayOut::Text(
                other,
                format!(r#"{{"type":"peer","state":"here","now":{t}}}"#),
            ));
        }
        out
    }

    fn rate_drop(&mut self, conn: ConnId, t: u64, frame: Option<(u32, u64)>) -> Vec<RelayOut> {
        self.stats.rate_drops += 1;
        if self.conns[&conn].drops_in_row >= 50 {
            return self.refuse(conn, 4400, "too-fast", t);
        }
        let text = match frame {
            Some((g, s)) => {
                format!(r#"{{"type":"error","code":"rate","game":{g},"seq":{s},"now":{t}}}"#)
            }
            None => format!(r#"{{"type":"error","code":"rate","now":{t}}}"#),
        };
        vec![RelayOut::Text(conn, text)]
    }

    pub fn binary(&mut self, now: u64, conn: ConnId, bytes: &[u8]) -> Vec<RelayOut> {
        let t = self.time(now);
        let Some(c) = self.conns.get(&conn).cloned() else {
            return Vec::new();
        };
        let room = c.room.clone();
        let Some(role) = c.role else {
            return self.refuse(conn, 4400, "bad-first", t);
        };
        // Handshake frames: during a join only, forwarded unchanged.
        if (5..=64).contains(&bytes.len()) {
            if !self.take_token(now, conn) {
                return self.rate_drop(conn, t, None);
            }
            let Some(r) = self.rooms.get(&room) else {
                return self.refuse(conn, 4400, "not-allowed", t);
            };
            if bytes[0] != super::PROTOCOL_VERSION || bytes[1] != 1 || bytes[2] != role.rank() {
                return self.refuse(conn, 4400, "bad-frame", t);
            }
            // Byte 3: the join attempt (contract item 16).
            let attempt = u32::from(bytes[3]);
            if role == Role::Creator
                && attempt >= 1
                && (attempt < r.attempts
                    || (attempt == r.attempts && r.stage != RoomStage::Joining))
            {
                // Of an attempt that already ended: dropped quietly.
                self.stats.quiet_drops += 1;
                return Vec::new();
            }
            if r.stage != RoomStage::Joining || attempt != r.attempts {
                return self.refuse(conn, 4400, "not-allowed", t);
            }
            let other = if role == Role::Creator {
                r.joiner
            } else {
                r.creator
            };
            return other
                .map(|o| vec![RelayOut::Binary(o, bytes.to_vec())])
                .unwrap_or_default();
        }
        if bytes.len() != FRAME_LEN && bytes.len() != RESEND_LEN {
            return self.refuse(conn, 4400, "bad-frame", t);
        }
        let frame = &bytes[..FRAME_LEN];
        let header = Header::read(frame);
        let Ok(header) = header else {
            return self.refuse(conn, 4400, "bad-frame", t);
        };
        if header.sender != role
            || self
                .rooms
                .get(&room)
                .is_none_or(|r| r.stage != RoomStage::Started)
        {
            return self.refuse(conn, 4400, "not-allowed", t);
        }
        if !self.take_token(now, conn) {
            return self.rate_drop(conn, t, Some((header.game, header.seq)));
        }
        self.stats.frames += 1;
        let r = self.rooms.get_mut(&room).unwrap();
        let mut stamp = None;
        if bytes.len() == RESEND_LEN {
            let receipt = &bytes[FRAME_LEN..];
            let mut st = [0u8; 8];
            st.copy_from_slice(&receipt[..8]);
            let st = u64::from_be_bytes(st);
            if receipt_mac(&room, r.session, st, frame) == receipt[8..24] {
                stamp = Some(st);
                self.stats.resends_with_receipt += 1;
            }
        }
        let stamp = stamp.unwrap_or_else(|| {
            let s = t.max(r.last_stamp + 1);
            r.last_stamp = s;
            s
        });
        let mut receipt = stamp.to_be_bytes().to_vec();
        receipt.extend(receipt_mac(&room, r.session, stamp, frame));
        let other = if role == Role::Creator {
            r.joiner
        } else {
            r.creator
        };
        let mut out = Vec::new();
        let dropped_sync = header.seq == 0 && self.drop_syncs > 0;
        if dropped_sync {
            self.drop_syncs -= 1;
        }
        let dropped_logged = header.seq > 0 && self.drop_logged > 0;
        if dropped_logged {
            self.drop_logged -= 1;
        }
        let dropped_sync = dropped_sync || dropped_logged;
        let into_void = other
            .and_then(|o| self.conns.get(&o))
            .is_some_and(|c| Some(c.app) == self.void);
        if let Some(o) = other.filter(|_| !dropped_sync && !into_void) {
            let mut forwarded = receipt.clone();
            forwarded.extend_from_slice(frame);
            out.push(RelayOut::Binary(o, forwarded.clone()));
            if self.duplicate_next {
                self.duplicate_next = false;
                out.push(RelayOut::Binary(o, forwarded));
            }
        }
        out.push(RelayOut::Text(
            conn,
            format!(
                r#"{{"type":"receipt","game":{},"seq":{},"stamp":{stamp},"peer":"{}","receipt":"{}"}}"#,
                header.game,
                header.seq,
                if other.is_some() { "here" } else { "away" },
                b64(&receipt)
            ),
        ));
        out
    }

    pub fn app_of(&self, conn: ConnId) -> Option<usize> {
        self.conns.get(&conn).map(|c| c.app)
    }
}

// ---------------------------------------------------------------------------
// The network and the apps
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
enum Event {
    /// A connection attempt reaches the relay.
    Open {
        app: usize,
        conn: ConnId,
        endpoint: Endpoint,
        room: String,
    },
    ToRelayBinary(ConnId, Vec<u8>),
    ToRelayText(ConnId, String),
    RelayNoticesClose(ConnId),
    ToAppConnected(usize, ConnId),
    ToAppBinary(usize, ConnId, Vec<u8>),
    ToAppText(usize, ConnId, String),
    ToAppClosed(usize, ConnId, Option<u16>, bool),
    Wake(usize),
    Restart(usize),
    Player(usize),
    /// An app's call machine is due (call.rs `next_wake`).
    CallWake(usize),
    /// An app's voice connection has heard nothing for a while: lost, if
    /// its network is still blocked (the generation it was up on).
    MediaQuiet(usize, u32),
    /// A first voice connection that never came up: `talk` gives up.
    MediaGiveUp(usize, u32),
}

/// One app's voice call in the simulation: the call machine as the runner
/// drives it, and a stand-in voice channel (no audio) that behaves as
/// `talk` does on the network the test gives it: up once the server
/// answered its offer (unless its network is blocked), lost when its
/// network has been blocked for [`MEDIA_LOST_AFTER`], up again only with a
/// new offer (a replacement), and hearing the friend while both are up and
/// it answered the offer of the friend's newest track.
#[derive(Debug)]
pub struct SimCall {
    pub machine: super::call::Call,
    pending: std::collections::VecDeque<super::call::CallInput>,
    /// The open channel's call, if one is open.
    pub media: Option<super::message::CallId>,
    /// Every call this app joined, in order.
    pub joins: Vec<super::message::CallId>,
    /// What the window shows.
    pub view: Option<super::call::CallView>,
    wake_at: Option<u64>,
    /// The channel's peer connections so far (each offer names its own).
    pub generation: u32,
    /// The current one is up; one was up before (a loss is then Reconnecting).
    pub up: bool,
    was_up: bool,
    /// The offer of the friend's track this channel answered (what it hears).
    listening_to: Option<String>,
    /// What the channel last said about hearing the friend.
    hearing: bool,
    /// Replacements made (all calls).
    pub replaces: u32,
}

/// The stand-in voice channel says it lost a connection whose network has
/// been blocked this long (`talk`'s `lost_after`).
pub const MEDIA_LOST_AFTER: u64 = 4_000;
/// A first connection that never comes up is given up after this (`talk`'s connect timeout).
pub const MEDIA_CONNECT_TIMEOUT: u64 = 15_000;

impl SimCall {
    /// Call ids from a seed, so a seed's story is the same every run.
    pub fn new(seed: u64) -> SimCall {
        let mut dice = Dice::new(seed ^ 0xCA11);
        SimCall {
            machine: super::call::Call::new(move || {
                std::array::from_fn(|_| dice.between(0, 256) as u8)
            }),
            pending: std::collections::VecDeque::new(),
            media: None,
            joins: Vec::new(),
            view: None,
            wake_at: None,
            generation: 0,
            up: false,
            was_up: false,
            listening_to: None,
            hearing: false,
            replaces: 0,
        }
    }

    /// The offer of this app's current peer connection.
    fn offer(&self, app: usize) -> String {
        format!("{app} g{}", self.generation)
    }
}

/// How rough the network is (per mille per event, and delays in ms).
#[derive(Debug, Clone, Copy)]
pub struct Faults {
    pub latency: (u64, u64),
    /// Chance per message that the connection is cut after it.
    pub cut: u64,
    /// When cut, how long until the app notices (half-open), max.
    pub notice_max: u64,
    /// Chance per relay event that the relay restarts.
    pub restart: u64,
    /// Chance per relay restart that its clock comes back behind.
    pub skew_back: u64,
    /// By less than this. (Both apps end every game the same however far it is; for what else
    /// holds, see `Faults::put_in_order`.)
    pub skew_max: u64,
    /// Chance per app step that it crashes (and comes back from its file).
    pub crash: u64,
    /// Chance per player step that the app sleeps or goes away for long.
    pub sleep: u64,
    /// Chance per forwarded frame that the relay sends it twice.
    pub duplicate: u64,
    /// Chance per message to an app that it comes late (out of order).
    pub late: u64,
}

impl Faults {
    pub const CALM: Faults = Faults {
        latency: (20, 80),
        cut: 0,
        notice_max: 0,
        restart: 0,
        skew_back: 0,
        skew_max: 2_000,
        crash: 0,
        sleep: 0,
        duplicate: 0,
        late: 0,
    };

    pub const ROUGH: Faults = Faults {
        latency: (10, 400),
        cut: 8,
        notice_max: 35_000,
        restart: 2,
        skew_back: 500,
        skew_max: 2_000,
        crash: 3,
        sleep: 4,
        duplicate: 10,
        late: 10,
    };

    /// These faults without `late`, and with a relay clock that comes back less far behind after a
    /// restart than an app needs to come back (after its resume reaches the relay, a round trip
    /// more). The window's finality relies on the relay sending each socket its messages in stamp
    /// order (docs/online-testing.md §4.4), which the real relay keeps and its tests pin; `late`
    /// breaks that order on purpose, so a window could show a result final too early (#69). With
    /// the clock further behind, a result final before the restart can change (#146), which is
    /// accepted.
    pub fn put_in_order(self) -> Faults {
        Faults {
            late: 0,
            skew_max: 2 * self.latency.0,
            ..self
        }
    }

    /// Whether they are as [`Faults::put_in_order`] leaves them.
    fn in_order(&self) -> bool {
        self.late == 0 && (self.skew_back == 0 || self.skew_max <= 2 * self.latency.0)
    }
}

/// What a player does.
#[derive(Debug, Clone, Default)]
struct Player {
    /// Its colour per game.
    color: BTreeMap<u32, Color>,
    game: u32,
    view: BTreeMap<u32, Vec<OnlineLogEntry>>,
    /// The plies at which this player stops (resigns) per game.
    plies_wanted: BTreeMap<u32, u32>,
    ply_sent: Option<(u32, u32)>,
    answered: Vec<(u32, u64)>,
    resigned: Vec<u32>,
    rematch_sent: Vec<u32>,
    next_at: u64,
    invited: bool,
    ended: Option<OnlineEnd>,
    retries: u32,
    /// The latest relay-time estimate the window got (`Clock`).
    clock: Option<OnlineEvent>,
    /// When the window last saw it become this app's turn: (game, plies, sim ms).
    turn: Option<(u32, usize, u64)>,
    /// Impolite rooms (`sim_impolite.rs`): the latest `settled` and `horizon`
    /// the window got, per game.
    evidence: BTreeMap<u32, (bool, Option<u64>)>,
    /// When the window first saw each game's end final (sim ms), and when it
    /// presses Rematch.
    final_seen: BTreeMap<u32, u64>,
    rematch_at: BTreeMap<u32, u64>,
    /// Games whose rematch this window accepted (an offer, or crossing offers).
    accepted: Vec<u32>,
    /// The turn being played.
    plan: Option<impolite::Plan>,
    /// The friend's draw offers: how each is answered, by (game, seq).
    draw_answers: BTreeMap<(u32, u64), impolite::Answer>,
    /// When the window last claimed the friend's flag (sim ms).
    last_claim: u64,
    /// Impolite rooms: on the friend's turn (game, plies), the sim ms at which
    /// this player resigns as the friend's flag nears, or None (rolled once).
    friend_turn_resign: Option<((u32, u32), Option<u64>)>,
}

impl App {
    /// Tests: how online play ended for this app, as the window was told.
    pub fn player_ended(&self) -> Option<OnlineEnd> {
        self.player.ended.clone()
    }
}

pub struct App {
    pub role: Role,
    pub session: Option<Session>,
    pub saved: Option<SavedSession>,
    pub conn: Option<ConnId>,
    wake: Option<u64>,
    asleep_until: u64,
    player: Player,
    /// Everything the window sent and Rust accepted: (game, seq, message).
    pub sent: Vec<(u32, u64, OnlineMessage)>,
    pub reports: Vec<super::diary::Problem>,
    pub crashes: u32,
    pub restarting: bool,
    /// Bumped whenever a new session takes the app.
    pub generation: u64,
    seed: u64,
    /// The friend's chat messages this window has shown since it last
    /// started, by (game, seq), and every one it ever showed.
    pub chat_life: BTreeMap<(u32, u64), String>,
    pub chat_shown: BTreeMap<(u32, u64), String>,
    /// Voice calls (only when the relay model answers them).
    pub call: SimCall,
    /// The version this app says it is (its hello is marked unless it is too long).
    pub version: &'static str,
    /// The player's name in this app's settings, given to each new session
    /// as a game's task gives it (`runner.rs`); None: no name.
    pub name: Option<&'static str>,
    /// The latest friend's name this app's window was told (None: never).
    pub friend_name_told: Option<Option<String>>,
    /// Every chat this app's chat machine was open in, across restarts.
    pub chat_opened: std::collections::BTreeSet<super::message::ChatId>,
    /// For each chat line this app sent: the chat open here when it went
    /// (none with an older friend's app, where chat is open without asking).
    pub chat_sent_in: BTreeMap<(u32, u64), Option<super::message::ChatId>>,
    /// The latest chat view the window was given.
    pub chat_view: Option<super::chat::ChatView>,
    /// Tests: the next move this app's window sends claims a wrong board
    /// (a modified or broken app).
    pub corrupt_next_board: bool,
    /// The games in which this app's window found the boards differ, and
    /// where (move or sync).
    pub mismatches: BTreeMap<u32, super::message::MismatchOn>,
    /// Whether the window was told chat is open in the batch of events it
    /// is taking now (at its start, or by one of them).
    chat_told_open: bool,
    /// The games the window has been shown a log of.
    shown_games: std::collections::BTreeSet<u32>,
    /// For each game, the highest horizon the window was given (in any life of the app), and what
    /// that was just before each of the friend's frames was here, in their order.
    horizons: BTreeMap<u32, (u64, Vec<u64>)>,
    /// Impolite rooms: every Started, Log and Ended event the window got, compactly
    /// (`Net::record_event`), the app's life it was recorded in, and the
    /// entries of each game's last Log event in that life.
    pub trace: Vec<serde_json::Value>,
    trace_generation: u64,
    /// The app was killed with a save still to do: its file lacks what was just shown.
    killed_unsaved: bool,
    trace_prev: BTreeMap<u32, TracedEntries>,
}

/// A game's log entries as last recorded: (mine, seq) to (stamp, compact message).
type TracedEntries = BTreeMap<(bool, u64), (Option<u64>, serde_json::Value)>;

pub struct Net {
    pub seed: u64,
    pub now: u64,
    dice: Dice,
    pub relay: RelayModel,
    pub apps: Vec<App>,
    queue: BinaryHeap<Reverse<(u64, u64, u64)>>,
    events: HashMap<u64, Event>,
    order: u64,
    next_conn: ConnId,
    /// Per connection and direction: when the last message arrives (FIFO).
    fifo: HashMap<(ConnId, bool), u64>,
    pub faults: Faults,
    pub trace: Vec<String>,
    /// Games to play before the end: the last one is resigned and nobody
    /// offers a rematch.
    pub games: u32,
    pub plies: (u32, u32),
    joiner_code: Option<GameCode>,
    pub healed: bool,
    ticks_now: u32,
    /// Tests: the players do nothing by themselves; the test acts.
    pub scripted: bool,
    /// The players chat too (with their own dice, so the rest of a seed's
    /// story starts the same).
    pub chat: bool,
    /// What the chatting players did (for the run's counts).
    pub chat_stats: ChatStats,
    talk: Dice,
    /// Connections cut but maybe not noticed yet by their app.
    dead: std::collections::HashSet<ConnId>,
    /// Tests: a fixed delay for one app's link, (to the relay, from the relay) in ms,
    /// instead of the random latency (a slow line, possibly lopsided).
    pub links: [Option<(u64, u64)>; 2],
    /// Each app's voice network (UDP to the SFU) is blocked (both ways).
    pub media_blocked: [bool; 2],
    /// The players are impolite (`sim_impolite.rs`), and the windows' events
    /// are recorded for the replay through `log.ts`.
    pub impolite: bool,
    pub record: bool,
    /// The time control the creator chooses.
    pub time_control: TimeControl,
    /// The impolite players' own dice, and what they did.
    rude: Dice,
    pub rudeness: impolite::Rudeness,
    /// Several rooms at once (`sim_rooms.rs`): the door every connection of
    /// this room's apps goes through (the app's spacer, the relay's limit per
    /// address), and this room's number there.
    pub door: Option<(std::sync::Arc<std::sync::Mutex<rooms::Door>>, usize)>,
}

fn setup() -> GameSetup {
    GameSetup {
        time_control: TimeControl {
            minutes: 5,
            increment: 3,
        },
        creator_color: Color::White,
    }
}

/// Moves in a window's view of a game.
fn moves_in(entries: &[OnlineLogEntry]) -> usize {
    entries
        .iter()
        .filter(|e| matches!(e.message, OnlineMessage::Move { .. }))
        .count()
}

/// The moves of a window's view in ply order, as far as they go without a gap.
pub fn moves_by_ply(entries: &[OnlineLogEntry]) -> Vec<String> {
    let mut moves: Vec<(u32, String)> = entries
        .iter()
        .filter_map(|e| match &e.message {
            OnlineMessage::Move { ply, uci, .. } => Some((*ply, uci.clone())),
            _ => None,
        })
        .collect();
    moves.sort();
    moves
        .into_iter()
        .enumerate()
        .take_while(|(i, (ply, _))| *ply as usize == *i)
        .map(|(_, (_, uci))| uci)
        .collect()
}

/// The simulated window's board fingerprint after `moves`. The simulation
/// plays no chess (the window does, with chessops), so the move list stands
/// in for the position: two windows that agree on the moves agree on it. Before
/// any move it is the real starting position's, as Rust's `sync` says.
pub fn sim_board(moves: &[String]) -> String {
    use super::message::{START_FEN4, board_hex, board_of};
    if moves.is_empty() {
        board_hex(&board_of(START_FEN4))
    } else {
        board_hex(&board_of(&moves.join(" ")))
    }
}

/// The network allowance per move (docs/online-play.md §6), as `onlineClock.ts` has it.
pub const LAG_MS: i64 = 500;

/// The running clock as one app's window draws it (`clockShown` in
/// onlineStore.ts, `displayClock` in onlineClock.ts): whose clock runs, and
/// from when in this app's own time (sim ms), counting down from the same
/// stamped time left on both apps.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Shown {
    pub color: Color,
    /// The local time the clock counts from: later means more time shown.
    pub since: i64,
    /// The relay's stamp of the move that started it.
    pub stamp: u64,
    pub plies: usize,
}

const UCI: [&str; 8] = [
    "e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "g8f6", "d2d3", "f8c5",
];

/// How often a player step sends a chat message (per mille).
const CHAT_PER_MILLE: u64 = 80;
/// How many different chat lines the players use.
pub const CHAT_LINES: usize = 6;

/// The players' chat lines: ASCII, Hindi, emoji, markup that must stay
/// text, and the longest a message can be (100 characters; 66 three-byte
/// Hindi characters, 198 bytes).
pub fn chat_line(i: u64) -> String {
    match i as usize % CHAT_LINES {
        0 => "good game, well played!".into(),
        1 => "नमस्ते, अच्छी चाल 👋".into(),
        2 => "<b>not bold</b> & <a href=\"https://example.org\">no link</a>".into(),
        3 => "Z".repeat(100),
        4 => "क".repeat(66),
        _ => "🙂 take your time 🙂".into(),
    }
}

/// A view with every chat's words left out: the place of a chat is the
/// same on both apps, its words only where they have not been restarted.
pub fn without_chat_words(view: Vec<ViewEntry>) -> Vec<ViewEntry> {
    view.into_iter()
        .map(|(r, s, t, m)| match m {
            OnlineMessage::Chat { .. } => (
                r,
                s,
                t,
                OnlineMessage::Chat {
                    text: String::new(),
                },
            ),
            m => (r, s, t, m),
        })
        .collect()
}

impl Net {
    pub fn new(seed: u64, faults: Faults) -> Net {
        let apps = [Role::Creator, Role::Joiner]
            .into_iter()
            .enumerate()
            .map(|(i, role)| App {
                role,
                session: None,
                saved: None,
                conn: None,
                wake: None,
                asleep_until: 0,
                player: Player::default(),
                sent: Vec::new(),
                reports: Vec::new(),
                crashes: 0,
                restarting: false,
                generation: 0,
                seed: seed.wrapping_add(i as u64 * 7919),
                chat_life: BTreeMap::new(),
                chat_shown: BTreeMap::new(),
                call: SimCall::new(seed.wrapping_add(i as u64)),
                version: APP_VERSION,
                name: None,
                friend_name_told: None,
                chat_opened: std::collections::BTreeSet::new(),
                chat_sent_in: BTreeMap::new(),
                chat_view: None,
                chat_told_open: false,
                shown_games: std::collections::BTreeSet::new(),
                horizons: BTreeMap::new(),
                corrupt_next_board: false,
                mismatches: BTreeMap::new(),
                trace: Vec::new(),
                trace_generation: 0,
                killed_unsaved: false,
                trace_prev: BTreeMap::new(),
            })
            .collect();
        Net {
            seed,
            now: 0,
            dice: Dice::new(seed),
            relay: RelayModel::default(),
            apps,
            queue: BinaryHeap::new(),
            events: HashMap::new(),
            order: 0,
            next_conn: 1,
            fifo: HashMap::new(),
            faults,
            trace: Vec::new(),
            games: 2,
            plies: (6, 40),
            joiner_code: None,
            healed: false,
            ticks_now: 0,
            scripted: false,
            dead: std::collections::HashSet::new(),
            links: [None, None],
            media_blocked: [false, false],
            chat: false,
            chat_stats: ChatStats::default(),
            talk: Dice::new(seed ^ 0x7A1C),
            impolite: false,
            record: false,
            time_control: setup().time_control,
            rude: Dice::new(seed ^ 0x5255_4445),
            rudeness: impolite::Rudeness::default(),
            door: None,
        }
    }

    fn at(&mut self, at: u64, event: Event) {
        self.order += 1;
        self.events.insert(self.order, event);
        self.queue.push(Reverse((at, self.order, self.order)));
    }

    fn delay(&mut self) -> u64 {
        self.dice
            .between(self.faults.latency.0, self.faults.latency.1 + 1)
    }

    /// In order on its connection and direction.
    fn fifo_at(&mut self, conn: ConnId, to_relay: bool) -> u64 {
        let link = self.app_for(conn).and_then(|app| self.links[app]);
        let d = match link {
            Some((up, down)) => {
                if to_relay {
                    up
                } else {
                    down
                }
            }
            None => self.delay(),
        };
        let at = (self.now + d).max(self.fifo.get(&(conn, to_relay)).copied().unwrap_or(0) + 1);
        self.fifo.insert((conn, to_relay), at);
        at
    }

    fn trace(&mut self, line: String) {
        if self.trace.len() > 4000 {
            self.trace.drain(..1000);
        }
        self.trace.push(format!("{:>9} {line}", self.now));
    }

    /// Starts: the creator makes a code; the joiner types it.
    pub fn start(&mut self) {
        self.trace("the creator makes a code".into());
        let mut dice = Dice::new(self.seed ^ 0xC0DE ^ self.order);
        let codes: super::session::CodeSource = Box::new(move || {
            GameCode::new(
                dice.between(0, super::code::ROOM_LIMIT as u64) as u32,
                dice.between(0, super::code::SECRET_LIMIT as u64) as u32,
            )
            .unwrap()
        });
        let (mut s, mut actions) = Session::create(
            self.now,
            GameSetup {
                time_control: self.time_control,
                ..setup()
            },
            self.apps[0].version,
            self.apps[0].seed,
            codes,
        );
        if let Some(name) = self.apps[0].name {
            actions.extend(s.set_my_name(self.now, Some(name)));
        }
        self.apps[0].session = Some(s);
        self.apps[0].generation += 1;
        self.run_actions(0, actions);
    }

    fn join(&mut self, code: GameCode) {
        let (mut s, mut actions) =
            Session::join(self.now, code, self.apps[1].version, self.apps[1].seed);
        if let Some(name) = self.apps[1].name {
            actions.extend(s.set_my_name(self.now, Some(name)));
        }
        self.apps[1].session = Some(s);
        self.apps[1].generation += 1;
        self.apps[1].player.ended = None;
        self.run_actions(1, actions);
    }

    /// Runs the actions of `app` in order; a crash may stop them part way.
    fn run_actions(&mut self, app: usize, actions: Vec<Action>) {
        let crash_at = if !self.healed && self.dice.chance(self.faults.crash) && !actions.is_empty()
        {
            Some(self.dice.between(0, actions.len() as u64) as usize)
        } else {
            None
        };
        let generation = self.apps[app].generation;
        self.apps[app].chat_told_open = self.apps[app]
            .chat_view
            .is_some_and(|v| v.phase == super::chat::ChatPhase::Open);
        let last_save = actions.iter().rposition(|a| matches!(a, Action::Save(_)));
        for (i, action) in actions.into_iter().enumerate() {
            if Some(i) == crash_at {
                self.apps[app].killed_unsaved |= last_save.is_some_and(|s| i <= s);
                self.crash(app);
                return;
            }
            self.action(app, action);
            // Gone, or replaced by a new session (a new code): the rest of
            // these actions were the old session's.
            if self.apps[app].session.is_none() || self.apps[app].generation != generation {
                return;
            }
        }
    }

    fn action(&mut self, app: usize, action: Action) {
        match action {
            Action::Connect { endpoint, room } => {
                let conn = self.next_conn;
                self.next_conn += 1;
                self.apps[app].conn = Some(conn);
                let delay = self.delay();
                let (at, refused) = match &self.door {
                    Some((door, index)) => {
                        door.lock().unwrap().connect(*index, app, self.now, delay)
                    }
                    None => (self.now + delay, false),
                };
                if refused {
                    // Refused at the Worker's door (4429): the room never sees it.
                    self.trace(format!("app {app} conn {conn} refused 4429"));
                    self.at(at, Event::ToAppConnected(app, conn));
                    self.at(at + 1, Event::ToAppClosed(app, conn, Some(4429), false));
                } else {
                    self.at(
                        at,
                        Event::Open {
                            app,
                            conn,
                            endpoint,
                            room: room.as_str().to_owned(),
                        },
                    );
                }
            }
            Action::Disconnect { for_good } => {
                if let Some(conn) = self.apps[app].conn.take() {
                    if for_good {
                        self.relay.will_leave(conn);
                    }
                    let at = self.now + self.delay();
                    self.at(at, Event::RelayNoticesClose(conn));
                }
            }
            Action::SendBinary(bytes) => {
                self.check_saved_before_send(app, &bytes);
                if let Some(conn) = self.apps[app].conn {
                    let at = self.fifo_at(conn, true);
                    self.at(at, Event::ToRelayBinary(conn, bytes));
                    self.maybe_cut(app);
                }
            }
            Action::SendText(text) => {
                if let Some(conn) = self.apps[app].conn {
                    let at = self.fifo_at(conn, true);
                    self.at(at, Event::ToRelayText(conn, text));
                }
            }
            Action::Save(snapshot) => self.apps[app].saved = Some(*snapshot),
            Action::DeleteSaved => self.apps[app].saved = None,
            Action::Emit(event) => self.on_event(app, event),
            Action::Report(problem) => self.apps[app].reports.push(problem),
            Action::Ping => {}
            Action::Call { stamp, message } => self.apps[app]
                .call
                .pending
                .push_back(super::call::CallInput::Peer { stamp, message }),
            Action::Voice(v) => self.apps[app]
                .call
                .pending
                .push_back(super::call::CallInput::Relay(v)),
            Action::Wake(at) => {
                // A time already past means "now" (the runner's sleep returns at once).
                let at = at.map(|t| t.max(self.now));
                self.apps[app].wake = at;
                if let Some(at) = at {
                    self.at(at, Event::Wake(app));
                }
            }
            Action::Finished => {
                self.apps[app].session = None;
                self.apps[app].conn = None;
            }
        }
    }

    /// Research item 8: no frame leaves whose content and acknowledgement
    /// are not in the last save.
    fn check_saved_before_send(&mut self, app: usize, bytes: &[u8]) {
        if bytes.len() != FRAME_LEN && bytes.len() != RESEND_LEN {
            return;
        }
        let frame = &bytes[..FRAME_LEN];
        let header = Header::read(frame).expect("our own frame");
        let saved = self.apps[app].saved.as_ref().unwrap_or_else(|| {
            panic!("seed {}: app {app} sent a frame before any save", self.seed)
        });
        let shared: [u8; 32] = saved.shared_key.as_slice().try_into().unwrap();
        let room = Room::parse(&saved.room).unwrap();
        let keys = super::keys::RoomKeys::derive(&shared, &room);
        let (_, plain) =
            super::frame::open(&keys.game_key(header.game, header.sender), &room, frame)
                .unwrap_or_else(|_| {
                    panic!(
                        "seed {}: our frame does not open with the saved key",
                        self.seed
                    )
                });
        let log = saved.logs.iter().find(|l| l.game == header.game);
        let saved_ack = log.map_or(0, |l| l.peer.len() as u64);
        assert!(
            plain.ack <= saved_ack,
            "seed {}: app {app} sent ack {} with only {saved_ack} saved",
            self.seed,
            plain.ack
        );
        if header.seq > 0 {
            let entry = log
                .and_then(|l| l.own.get(header.seq as usize - 1))
                .unwrap_or_else(|| {
                    panic!(
                        "seed {}: app {app} sent seq {} not saved",
                        self.seed, header.seq
                    )
                });
            assert_eq!(
                entry.frame_hash,
                Sha256::digest(frame).to_vec(),
                "seed {}: a sequence number sealed twice",
                self.seed
            );
        }
    }

    fn maybe_cut(&mut self, app: usize) {
        if self.healed || !self.dice.chance(self.faults.cut) {
            return;
        }
        let Some(conn) = self.apps[app].conn else {
            return;
        };
        self.cut(app, conn);
    }

    /// The connection breaks: the relay notices soon, the app only when its
    /// ping goes unanswered (up to `notice_max` later): a half-open socket.
    fn cut(&mut self, app: usize, conn: ConnId) {
        self.trace(format!("cut app {app} conn {conn}"));
        self.dead.insert(conn);
        // Nothing more arrives on it.
        self.fifo.insert((conn, true), u64::MAX / 2);
        self.fifo.insert((conn, false), u64::MAX / 2);
        let relay_at = self.now + self.dice.between(0, 5_000);
        self.at(relay_at, Event::RelayNoticesClose(conn));
        let app_at = self.now + self.dice.between(100, self.faults.notice_max.max(101));
        let no_pong = self.dice.chance(500);
        self.at(app_at, Event::ToAppClosed(app, conn, None, no_pong));
    }

    fn crash(&mut self, app: usize) {
        self.trace(format!("crash app {app}"));
        let a = &mut self.apps[app];
        a.session = None;
        a.crashes += 1;
        a.restarting = true;
        // What was never saved never left (it is saved before it is sent):
        // the window starts again from the saved log.
        let kept: Vec<(u32, u64, OnlineMessage)> = a
            .sent
            .iter()
            .filter(|(game, seq, _)| {
                a.saved.as_ref().is_some_and(|s| {
                    s.logs
                        .iter()
                        .any(|l| l.game == *game && l.own.len() as u64 >= *seq)
                })
            })
            .cloned()
            .collect();
        a.chat_sent_in
            .retain(|k, _| kept.iter().any(|(g, s, _)| (*g, *s) == *k));
        a.sent = kept;
        a.chat_view = None;
        a.shown_games.clear();
        a.player.ply_sent = None;
        a.player.answered.clear();
        a.player.resigned.clear();
        a.player.rematch_sent.clear();
        a.player.invited = false;
        a.player.view.clear();
        a.player.evidence.clear();
        a.player.final_seen.clear();
        a.player.rematch_at.clear();
        a.player.accepted.clear();
        a.player.plan = None;
        a.player.draw_answers.clear();
        // The window starts again: the chat it showed is gone, and so is
        // its call (the voice channel dies with the app).
        a.chat_life.clear();
        a.call = SimCall::new(a.seed.wrapping_add(u64::from(a.crashes) * 31));
        if let Some(conn) = a.conn.take() {
            self.fifo.insert((conn, true), u64::MAX / 2);
            self.fifo.insert((conn, false), u64::MAX / 2);
            let at = self.now + self.dice.between(0, 3_000);
            self.at(at, Event::RelayNoticesClose(conn));
        }
        let back = self.now + self.dice.between(500, 20_000);
        self.at(back, Event::Restart(app));
    }

    fn restore(&mut self, app: usize) {
        self.apps[app].restarting = false;
        let Some(saved) = self.apps[app].saved.clone() else {
            // Crashed before anything was saved: the user starts again.
            if self.apps[app].role == Role::Joiner {
                if let Some(code) = self.joiner_code {
                    self.join(code);
                }
            } else {
                // The creator's app restarted before the game: a new code
                // (the friend is told it and types it).
                self.apps[app].player = Player {
                    retries: self.apps[app].player.retries,
                    ..Player::default()
                };
                self.start();
            }
            return;
        };
        let (mut s, mut actions) = Session::restore(
            self.now,
            &saved,
            self.apps[app].version,
            self.apps[app].seed + self.now,
        )
        .unwrap_or_else(|e| panic!("seed {}: restore failed: {e}", self.seed));
        if let Some(name) = self.apps[app].name {
            actions.extend(s.set_my_name(self.now, Some(name)));
        }
        self.apps[app].session = Some(s);
        self.apps[app].generation += 1;
        self.run_actions(app, actions);
    }

    fn on_event(&mut self, app: usize, event: OnlineEvent) {
        if self.record {
            self.record_event(app, &event);
        }
        let now = self.now;
        let p = &mut self.apps[app].player;
        match event {
            OnlineEvent::Waiting { code, reason, .. } => {
                self.trace(format!("app {app} shows a code ({reason:?})"));
                let code = GameCode::parse(&code).unwrap();
                // The friend types the code (again after a new one).
                self.joiner_code = Some(code);
                if !self.scripted && self.apps[1].session.is_none() && !self.apps[1].restarting {
                    self.join(code);
                }
            }
            OnlineEvent::FriendName { name } => {
                self.apps[app].friend_name_told = Some(name);
            }
            OnlineEvent::Invitation { .. } => {
                p.invited = true;
                p.next_at = now + 500;
                let at = p.next_at;
                self.at(at, Event::Player(app));
            }
            OnlineEvent::Started { game, you, .. } => {
                p.color.insert(game, you);
                p.game = game;
                let (lo, hi) = self.plies;
                let wanted = self.dice.between(u64::from(lo), u64::from(hi) + 1) as u32;
                let p = &mut self.apps[app].player;
                p.plies_wanted.entry(game).or_insert(wanted);
                let at = now + 100;
                self.at(at, Event::Player(app));
            }
            OnlineEvent::Log {
                game,
                entries,
                friend_board,
                settled,
                horizon,
            } => {
                p.evidence.insert(game, (settled, horizon));
                let plies = moves_in(&entries);
                let mine = p.color.get(&game).copied();
                let to_move = if plies.is_multiple_of(2) {
                    Color::White
                } else {
                    Color::Black
                };
                if mine == Some(to_move) && p.turn.is_none_or(|(g, n, _)| (g, n) != (game, plies)) {
                    p.turn = Some((game, plies, now));
                }
                let chats: Vec<(u64, String)> = entries
                    .iter()
                    .filter(|e| !e.mine)
                    .filter_map(|e| match &e.message {
                        OnlineMessage::Chat { text } if !text.is_empty() => {
                            Some((e.seq, text.clone()))
                        }
                        _ => None,
                    })
                    .collect();
                p.view.insert(game, entries.clone());
                let at = now + 50;
                self.at(at, Event::Player(app));
                self.check_horizon(app, game, horizon.filter(|_| settled));
                self.check_boards(app, game, &entries, friend_board.as_ref());
                if self.apps[app].session.is_none() {
                    return; // crashed while saying so
                }
                self.note_chats_opened(app);
                let first_view = self.apps[app].shown_games.insert(game);
                self.chat_shown(app, game, chats, first_view);
            }
            OnlineEvent::Chat { chat } => {
                let a = &mut self.apps[app];
                a.chat_view = Some(chat);
                a.chat_told_open |= chat.phase == super::chat::ChatPhase::Open;
                self.note_chats_opened(app);
            }
            // The window keeps the estimate with its game: before one starts it has nowhere to go.
            OnlineEvent::Clock { .. } if !p.color.is_empty() => p.clock = Some(event),
            OnlineEvent::Ended { reason } => {
                self.trace(format!("app {app} ended: {reason:?}"));
                if app == 1
                    && matches!(reason, OnlineEnd::NotFound)
                    && self.apps[1].player.retries > 3
                {
                    // Retried enough with this code: wait for a new one.
                }
                let retry = matches!(
                    reason,
                    OnlineEnd::ConnectionLost
                        | OnlineEnd::CreatorAway
                        | OnlineEnd::NotFound
                        | OnlineEnd::Busy
                ) && app == 1;
                // The creator's code ended before a game: a new code.
                if app == 0
                    && self.apps[0].saved.is_none()
                    && matches!(reason, OnlineEnd::CodeExpired)
                    && self.apps[0].player.retries < 20
                {
                    self.apps[0].player.retries += 1;
                    self.apps[0].player = Player {
                        retries: self.apps[0].player.retries,
                        ..Player::default()
                    };
                    self.apps[0].session = None;
                    self.start();
                    return;
                }
                // The joiner's app stopped during the join and the game
                // started without it: the two agree on a new code.
                if app == 1
                    && matches!(reason, OnlineEnd::AlreadyStarted)
                    && self.apps[1].saved.is_none()
                    && self.apps[0].player.retries < 20
                {
                    self.trace("a new code after a lost join".into());
                    self.apps[0].player.retries += 1;
                    if let Some(s) = self.apps[0].session.as_mut() {
                        let actions = s.leave(now);
                        self.run_actions(0, actions);
                    }
                    self.apps[0].session = None;
                    self.apps[0].saved = None;
                    self.apps[0].sent.clear();
                    self.apps[0].player = Player {
                        retries: self.apps[0].player.retries,
                        ..Player::default()
                    };
                    self.apps[1].player = Player::default();
                    self.start();
                    return;
                }
                self.apps[app].player.ended = Some(reason);
                // A person tries again, less often as it keeps failing.
                if retry && self.apps[1].player.retries < 400 {
                    self.apps[1].player.retries += 1;
                    let wait = (2_000 * u64::from(self.apps[1].player.retries)).min(30_000);
                    let at = now + wait;
                    self.at(at, Event::Player(1));
                }
            }
            _ => {}
        }
    }

    /// The window checks the boards (protocol 2): each of the friend's moves
    /// claims the board after it, and its latest sync the board after as many
    /// moves; this window's own board (here: the move list) must be the same.
    /// The first difference stops the game: the window says so to the friend.
    fn check_boards(
        &mut self,
        app: usize,
        game: u32,
        entries: &[OnlineLogEntry],
        friend_board: Option<&super::events::BoardAt>,
    ) {
        use super::message::MismatchOn;
        if self.apps[app].mismatches.contains_key(&game)
            || entries
                .iter()
                .any(|e| matches!(e.message, OnlineMessage::BoardMismatch { .. }))
        {
            return;
        }
        let line = moves_by_ply(entries);
        let mut found = None;
        for e in entries.iter().filter(|e| !e.mine) {
            if let OnlineMessage::Move { ply, board, .. } = &e.message
                && (*ply as usize) < line.len()
                && *board != sim_board(&line[..=*ply as usize])
            {
                found = Some((*ply + 1, MismatchOn::Move));
                break;
            }
        }
        if found.is_none()
            && let Some(at) = friend_board
            && (at.plies as usize) <= line.len()
            && at.board != sim_board(&line[..at.plies as usize])
        {
            found = Some((at.plies, MismatchOn::Sync));
        }
        if let Some((ply, on)) = found {
            self.trace(format!(
                "app {app} finds the boards differ at {ply} ({on:?})"
            ));
            self.apps[app].mismatches.insert(game, on);
            self.send(app, OnlineMessage::BoardMismatch { ply, on });
        }
    }

    /// A horizon given to a window with a settled log is a promise (`Session::horizon`): a frame of
    /// the friend's that is not here yet will be placed no earlier (#78). A flag falls, and a result
    /// is final, only before the horizon, so a frame placed there later would change it. The place
    /// is the one the window goes by (`GameLog::effective`), not the relay's own stamp: a frame whose
    /// first copy was lost is stamped again, later than those sent after it.
    ///
    /// With many times the usual faults this still finds the known case of #149 (2).
    fn check_horizon(&mut self, app: usize, game: u32, horizon: Option<u64>) {
        let a = &mut self.apps[app];
        let Some(log) = a.session.as_ref().and_then(|s| s.log(game)) else {
            return;
        };
        let (given, before) = a.horizons.entry(game).or_default();
        if before.len() < log.peer.len() {
            before.resize(log.peer.len(), *given);
        }
        *given = horizon.unwrap_or(0).max(*given);
        let placed = log.effective().1.into_iter().zip(before);
        let broken = (1..)
            .zip(placed)
            .find_map(|(seq, (at, before))| Some((seq, at.filter(|at| *at < *before)?, *before)));
        if let Some((seq, at, given)) = broken
            && self.faults.in_order()
        {
            self.fail(&format!(
                "app {app}: the friend's {game}/{seq}, placed at {at}, came after the horizon {given} was given"
            ));
        }
    }

    /// The window shows the friend's chat messages of a log: each once, with
    /// the words it came with, in the order they were sent.
    fn chat_shown(&mut self, app: usize, game: u32, chats: Vec<(u64, String)>, first_view: bool) {
        let mut last = self.apps[app]
            .chat_life
            .range((game, 0)..=(game, u64::MAX))
            .next_back()
            .map_or(0, |((_, seq), _)| *seq);
        for (seq, text) in chats {
            let a = &self.apps[app];
            match a.chat_life.get(&(game, seq)) {
                Some(seen) if *seen != text => {
                    self.fail(&format!("app {app}: chat {game}/{seq} changed its words"))
                }
                Some(_) => {}
                None => {
                    if seq < last {
                        self.fail(&format!(
                            "app {app}: chat {game}/{seq} shown after {game}/{last}"
                        ));
                    }
                    // Shown only when both agreed: the friend sent it while its
                    // chat was open, and this window was told chat is open as
                    // it was shown (or, with an older app on either side, chat
                    // is open without asking). A game's first view may carry
                    // lines that came before it started here, while chat was
                    // open (chat_shown_after_the_rematch_starts... in session_tests).
                    match self.apps[1 - app].chat_sent_in.get(&(game, seq)).copied() {
                        Some(None) if !self.legacy() => self.fail(&format!(
                            "app {app}: chat {game}/{seq} was sent outside any chat, and shown"
                        )),
                        None => self.fail(&format!(
                            "app {app}: chat {game}/{seq} shown, but the friend never sent it"
                        )),
                        _ => {}
                    }
                    if !self.legacy() && !a.chat_told_open && !first_view {
                        self.fail(&format!(
                            "app {app}: chat {game}/{seq} shown while the window was not told chat is open"
                        ));
                    }
                    if a.chat_shown.get(&(game, seq)).is_some_and(|t| *t != text) {
                        self.fail(&format!(
                            "app {app}: chat {game}/{seq} came again with other words"
                        ));
                    }
                    last = seq;
                    let a = &mut self.apps[app];
                    a.chat_life.insert((game, seq), text.clone());
                    a.chat_shown.insert((game, seq), text);
                }
            }
        }
    }

    /// What a chatting player does now, from what its window shows.
    fn chat_step(&mut self, app: usize) {
        use super::chat::{ChatAction, ChatPhase};
        let phase = self.apps[app].chat_view.map(|v| v.phase);
        let roll = self.talk.between(0, 100);
        let mut action = match phase {
            Some(ChatPhase::Open) => (roll < 8).then_some(ChatAction::End),
            Some(ChatPhase::Invited) if roll < 60 => Some(ChatAction::Accept),
            Some(ChatPhase::Invited) if roll < 80 => Some(ChatAction::Decline),
            // Otherwise the invitation is left to lapse.
            Some(ChatPhase::Invited) => None,
            Some(ChatPhase::Inviting) => (roll < 10).then_some(ChatAction::Cancel),
            _ => (roll < 50).then_some(ChatAction::Invite),
        };
        // Now and then any press at all (refused when it does not fit).
        if self.talk.chance(60) {
            action = Some(match self.talk.between(0, 6) {
                0 => ChatAction::Invite,
                1 => ChatAction::Accept,
                2 => ChatAction::Decline,
                3 => ChatAction::Cancel,
                4 => ChatAction::End,
                _ => ChatAction::Dismiss,
            });
        }
        match action {
            Some(action) => {
                let ok = self.chat_press(app, action).is_ok();
                if ok
                    && action == ChatAction::Invite
                    && self.apps[1 - app].session.as_ref().is_some_and(|s| {
                        matches!(s.chat().state(), super::chat::ChatState::Inviting { .. })
                    })
                {
                    self.chat_stats.both_inviting += 1;
                }
            }
            None => {
                let text = chat_line(self.talk.between(0, CHAT_LINES as u64));
                if !self.send(app, OnlineMessage::Chat { text }) && self.apps[app].session.is_some()
                {
                    self.chat_stats.refused += 1;
                }
            }
        }
    }

    /// The scripted window.
    fn play(&mut self, app: usize) {
        let now = self.now;
        if self.scripted {
            if self.apps[app].player.invited && app == 1 {
                self.apps[1].player.invited = false;
                if let Some(s) = self.apps[1].session.as_mut()
                    && let Ok(actions) = s.accept(now)
                {
                    self.run_actions(1, actions);
                }
            }
            return;
        }
        if self.apps[app].session.is_none() {
            // A joiner that failed to get in tries the code again.
            if app == 1
                && !self.apps[1].restarting
                && self.apps[1].saved.is_none()
                && matches!(
                    self.apps[1].player.ended,
                    Some(
                        OnlineEnd::ConnectionLost
                            | OnlineEnd::CreatorAway
                            | OnlineEnd::NotFound
                            | OnlineEnd::Busy
                    )
                )
                && let Some(code) = self.joiner_code
            {
                self.join(code);
            }
            return;
        }
        if self.apps[app].asleep_until > now {
            return;
        }
        // Sleep or wander off now and then (the connection dies meanwhile).
        if !self.healed && self.dice.chance(self.faults.sleep) {
            let long = self.dice.between(5_000, 120_000);
            self.apps[app].asleep_until = now + long;
            self.trace(format!("app {app} sleeps {long} ms"));
            if let Some(conn) = self.apps[app].conn {
                self.cut(app, conn);
            }
            self.at(now + long + 1, Event::Player(app));
            return;
        }
        // Chat now and then, during the game and after it: invitations and
        // their answers, ending it, and lines in every state (refused unless
        // chat is open, or too soon after the last).
        if self.chat && !self.healed && self.talk.chance(CHAT_PER_MILLE) {
            self.chat_step(app);
            if self.apps[app].session.is_none() {
                return;
            }
        }
        let p = self.apps[app].player.clone();
        if p.invited && app == 1 {
            self.apps[1].player.invited = false;
            let s = self.apps[1].session.as_mut().unwrap();
            if let Ok(actions) = s.accept(now) {
                self.run_actions(1, actions);
            }
            if self.apps[1].session.is_none() {
                // Crashed while accepting: the invitation shows again after the restart.
                return;
            }
            return;
        }
        if self.impolite {
            return self.play_impolite(app);
        }
        let game = p.game;
        let Some(&color) = p.color.get(&game) else {
            return;
        };
        let view = p.view.get(&game).cloned().unwrap_or_default();
        if view.iter().any(|e| {
            matches!(
                e.message,
                OnlineMessage::Resign | OnlineMessage::Leave | OnlineMessage::BoardMismatch { .. }
            )
        }) {
            // Game over: the loser offers a rematch; the other accepts.
            if game < self.games {
                let offer = view
                    .iter()
                    .find(|e| e.message == OnlineMessage::RematchOffer);
                let msg = match offer {
                    Some(e) if !e.mine => Some(OnlineMessage::RematchAccept),
                    None if !p.rematch_sent.contains(&game)
                        && !view
                            .iter()
                            .any(|e| e.mine && e.message == OnlineMessage::RematchOffer)
                        && view
                            .iter()
                            .any(|e| e.mine && e.message == OnlineMessage::Resign) =>
                    {
                        Some(OnlineMessage::RematchOffer)
                    }
                    _ => None,
                };
                if let Some(msg) = msg
                    && self.send(app, msg.clone())
                    && msg == OnlineMessage::RematchOffer
                {
                    self.apps[app].player.rematch_sent.push(game);
                }
            }
            return;
        }
        let moves = view
            .iter()
            .filter(|e| matches!(e.message, OnlineMessage::Move { .. }))
            .count() as u32;
        // Answer a standing draw offer.
        let offers: Vec<u64> = view
            .iter()
            .filter(|e| !e.mine && matches!(e.message, OnlineMessage::DrawOffer { .. }))
            .map(|e| e.seq)
            .filter(|seq| !p.answered.contains(&(game, *seq)))
            .filter(|seq| {
                !view
                    .iter()
                    .any(|e| e.mine && e.message == OnlineMessage::DrawDecline { offer_seq: *seq })
            })
            .collect();
        for seq in offers {
            if self.send(app, OnlineMessage::DrawDecline { offer_seq: seq }) {
                self.apps[app].player.answered.push((game, seq));
            }
        }
        let my_turn = moves.is_multiple_of(2) == (color == Color::White);
        let wanted = p.plies_wanted.get(&game).copied().unwrap_or(10);
        if !my_turn || p.ply_sent == Some((game, moves)) {
            return;
        }
        if now < p.next_at {
            let at = p.next_at;
            self.at(at, Event::Player(app));
            return;
        }
        if moves >= wanted {
            let resigned = view
                .iter()
                .any(|e| e.mine && e.message == OnlineMessage::Resign);
            if !resigned && !p.resigned.contains(&game) && self.send(app, OnlineMessage::Resign) {
                self.apps[app].player.resigned.push(game);
            }
            return;
        }
        // Think, then move (sometimes long, so syncs go out meanwhile).
        let think = if self.dice.chance(100) {
            self.dice.between(16_000, 70_000)
        } else {
            self.dice.between(200, 6_000)
        };
        if p.next_at == 0 || p.ply_sent.is_none_or(|(g, m)| (g, m + 1) != (game, moves)) {
            // A new turn: start thinking.
        }
        if self.dice.chance(40) {
            self.send(app, OnlineMessage::DrawOffer { ply: moves });
        }
        if self.dice.chance(20) {
            self.send(app, OnlineMessage::FlagClaim);
        }
        let uci = UCI[moves as usize % UCI.len()].to_owned();
        let mut line = moves_by_ply(&view);
        line.push(uci.clone());
        let board = if self.apps[app].corrupt_next_board {
            // A modified app (tests): the board it claims is not the one played.
            self.apps[app].corrupt_next_board = false;
            sim_board(&["not", "this", "board"].map(String::from))
        } else {
            sim_board(&line)
        };
        let mv = OnlineMessage::Move {
            ply: moves,
            uci,
            think_ms: think as u32,
            board,
        };
        if self.send(app, mv) {
            let p = &mut self.apps[app].player;
            p.ply_sent = Some((game, moves));
            p.next_at = now + think;
        } else {
            let at = now + 1_000;
            self.at(at, Event::Player(app));
        }
    }

    /// Tests: the window sends `message` now.
    pub fn send_now(
        &mut self,
        app: usize,
        message: OnlineMessage,
    ) -> Result<super::events::SentMessage, String> {
        let now = self.now;
        let s = self.apps[app].session.as_mut().ok_or("no session")?;
        let open = s.chat().open_chat();
        let (sent, actions) = s.send(now, message.clone())?;
        if sent.seq > 0 {
            if message.is_chat() {
                self.apps[app]
                    .chat_sent_in
                    .insert((sent.game, sent.seq), open);
            }
            self.apps[app].sent.push((sent.game, sent.seq, message));
        }
        self.run_actions(app, actions);
        Ok(sent)
    }

    /// Tests: a press on app `app`'s chat header (an error when it does not fit).
    pub fn chat_press(
        &mut self,
        app: usize,
        action: super::chat::ChatAction,
    ) -> Result<(), String> {
        let now = self.now;
        if self.apps[app].asleep_until > now {
            return Err("the app is asleep".into());
        }
        let s = self.apps[app].session.as_mut().ok_or("no session")?;
        let actions = s.chat_press(now, action)?;
        self.trace(format!("chat {app} pressed {action:?}"));
        self.run_actions(app, actions);
        self.note_chats_opened(app);
        Ok(())
    }

    /// Tests: A invites, B accepts; both are in the same open chat.
    pub fn open_chat_now(&mut self) {
        use super::chat::ChatAction;
        self.chat_press(0, ChatAction::Invite).unwrap();
        self.run_for(2_000);
        self.chat_press(1, ChatAction::Accept).unwrap();
        self.run_for(2_000);
        let open: Vec<_> = (0..2).map(|a| self.open_chat(a)).collect();
        if open[0].is_none() || open[0] != open[1] {
            self.fail(&format!("chat did not open on both: {open:?}"));
        }
    }

    /// The chat app `app` is open in, if any.
    pub fn open_chat(&self, app: usize) -> Option<super::message::ChatId> {
        self.apps[app]
            .session
            .as_ref()
            .and_then(|s| s.chat().open_chat())
    }

    /// Keeps the chats app `app` was open in (its machine forgets them when it restarts).
    fn note_chats_opened(&mut self, app: usize) {
        if let Some(s) = &self.apps[app].session {
            let opened: Vec<_> = s.chat().opened().to_vec();
            self.apps[app].chat_opened.extend(opened);
        }
    }

    /// Whether an older app is on either side (chat open without asking).
    pub fn legacy(&self) -> bool {
        self.apps
            .iter()
            .any(|a| !super::message::asks_before_chat(&super::message::hello_version(a.version)))
    }

    /// Tests: runs a session's actions as the app would.
    pub fn run_actions_for(&mut self, app: usize, actions: Vec<Action>) {
        self.run_actions(app, actions);
    }

    /// Tests: the code the creator shows now.
    pub fn joiner_code_for_tests(&self) -> Option<GameCode> {
        self.joiner_code
    }

    /// Tests: the joiner types the code again.
    pub fn join_again(&mut self) {
        if let Some(code) = self.joiner_code {
            self.join(code);
        }
    }

    /// Tests: the app's line dies; the relay notices after `relay_ms`, the
    /// app after `app_ms` (by its ping).
    pub fn cut_now(&mut self, app: usize, relay_ms: u64, app_ms: u64) {
        let Some(conn) = self.apps[app].conn else {
            return;
        };
        self.fifo.insert((conn, true), u64::MAX / 2);
        self.fifo.insert((conn, false), u64::MAX / 2);
        let now = self.now;
        self.at(now + relay_ms, Event::RelayNoticesClose(conn));
        self.at(now + app_ms, Event::ToAppClosed(app, conn, None, true));
    }

    /// Tests: the app crashes now and comes back from its file a little later.
    pub fn crash_now(&mut self, app: usize) {
        self.crash(app);
    }

    /// Tests: the relay restarts now (every connection closes 1001).
    pub fn restart_relay_now(&mut self) {
        self.restart_relay();
    }

    /// Tests: the person leaves the room in app `app` (the window's Leave).
    pub fn leave_now(&mut self, app: usize) {
        let now = self.now;
        if let Some(s) = self.apps[app].session.as_mut() {
            let actions = s.leave(now);
            self.run_actions(app, actions);
        }
    }

    /// Tests: the app sleeps (no ticks, nothing processed) until `until`.
    pub fn sleep_now(&mut self, app: usize, ms: u64) {
        self.apps[app].asleep_until = self.now + ms;
    }

    /// Tests: runs `ms` more simulated milliseconds.
    pub fn run_for(&mut self, ms: u64) {
        let until = self.now + ms;
        self.run_until(until);
    }

    /// Tests: the latest Log event's view (as the window holds it).
    pub fn window_view(&self, app: usize, game: u32) -> Vec<OnlineLogEntry> {
        self.apps[app]
            .player
            .view
            .get(&game)
            .cloned()
            .unwrap_or_default()
    }

    /// Tests: the moves `app`'s window shows in `game`.
    pub fn plies_shown(&self, app: usize, game: u32) -> usize {
        self.apps[app]
            .player
            .view
            .get(&game)
            .map_or(0, |v| moves_in(v))
    }

    /// Tests: when `app`'s window saw its current turn begin (sim ms), if it is its turn.
    pub fn turn_since(&self, app: usize, game: u32) -> Option<u64> {
        let p = &self.apps[app].player;
        let plies = self.plies_shown(app, game);
        p.turn
            .filter(|(g, n, _)| (*g, *n) == (game, plies))
            .map(|(_, _, t)| t)
    }

    /// Tests: the latest relay-time estimate `app`'s window got.
    pub fn clock_seen(&self, app: usize) -> Option<OnlineEvent> {
        self.apps[app].player.clock.clone()
    }

    /// Tests: the running clock as `app`'s window draws it, while every move it
    /// shows is stamped (an own move not stamped yet counts from the local
    /// move, and a clock moving between two apps' moves is not compared).
    pub fn shown_clock(&self, app: usize, game: u32) -> Option<Shown> {
        let p = &self.apps[app].player;
        let view = p.view.get(&game)?;
        let stamps: Vec<Option<u64>> = view
            .iter()
            .filter(|e| matches!(e.message, OnlineMessage::Move { .. }))
            .map(|e| e.stamp)
            .collect();
        let plies = stamps.len();
        // No clock runs before White's first move.
        let stamp = stamps
            .iter()
            .copied()
            .collect::<Option<Vec<u64>>>()?
            .into_iter()
            .max()?;
        let color = if plies.is_multiple_of(2) {
            Color::White
        } else {
            Color::Black
        };
        let Some(OnlineEvent::Clock {
            offset_ms, up_ms, ..
        }) = p.clock
        else {
            return None;
        };
        let one_way = up_ms as i64;
        let friend_since = stamp as i64 - offset_ms;
        let since = if Some(color) == p.color.get(&game).copied() {
            let turn = self.turn_since(app, game)? as i64;
            turn.min(friend_since + LAG_MS - one_way)
        } else {
            friend_since
        };
        Some(Shown {
            color,
            since,
            stamp,
            plies,
        })
    }

    /// Tests: the relay's time minus the apps' (sim) time: the true offset.
    pub fn true_offset(&self) -> i64 {
        EPOCH as i64 + self.relay.skew
    }

    /// Tests: both apps playing game 1 (scripted).
    pub fn started(seed: u64, latency: (u64, u64)) -> Net {
        Net::started_on(seed, latency, [None, None])
    }

    /// Tests: both apps playing game 1 (scripted), each app's link fixed by
    /// `links` from the start (see [`Net::links`]).
    pub fn started_on(seed: u64, latency: (u64, u64), links: [Option<(u64, u64)>; 2]) -> Net {
        Net::started_as(seed, latency, links, [APP_VERSION; 2])
    }

    /// Tests: [`Net::started_on`], each app saying `versions` in its hello.
    pub fn started_as(
        seed: u64,
        latency: (u64, u64),
        links: [Option<(u64, u64)>; 2],
        versions: [&'static str; 2],
    ) -> Net {
        Net::started_named(seed, latency, links, versions, [None, None])
    }

    /// Tests: [`Net::started_as`], each app's settings holding `names`.
    pub fn started_named(
        seed: u64,
        latency: (u64, u64),
        links: [Option<(u64, u64)>; 2],
        versions: [&'static str; 2],
        names: [Option<&'static str>; 2],
    ) -> Net {
        let mut net = Net::new(
            seed,
            Faults {
                latency,
                ..Faults::CALM
            },
        );
        net.apps[0].version = versions[0];
        net.apps[1].version = versions[1];
        net.apps[0].name = names[0];
        net.apps[1].name = names[1];
        net.links = links;
        net.scripted = true;
        net.start();
        for _ in 0..200 {
            net.run_for(100);
            if net.apps[1].session.is_none() && net.joiner_code.is_some() {
                net.join_again();
            }
            let playing = (0..2).all(|a| {
                net.apps[a].session.as_ref().is_some_and(|s| {
                    s.log(1)
                        .is_some_and(|l| l.own.len() >= if a == 0 { 1 } else { 2 })
                })
            }) && net.apps[0].player.color.contains_key(&1)
                && net.apps[1].player.color.contains_key(&1);
            if playing {
                return net;
            }
        }
        net.fail("the scripted room did not start");
    }

    fn send(&mut self, app: usize, message: OnlineMessage) -> bool {
        let now = self.now;
        let Some(s) = self.apps[app].session.as_mut() else {
            return false;
        };
        let open = s.chat().open_chat();
        match s.send(now, message.clone()) {
            Ok((sent, actions)) => {
                // A flag claim is an asking sync (seq 0), not in the log.
                if sent.seq > 0 {
                    if message.is_chat() {
                        self.apps[app]
                            .chat_sent_in
                            .insert((sent.game, sent.seq), open);
                    }
                    self.apps[app].sent.push((sent.game, sent.seq, message));
                }
                self.run_actions(app, actions);
                // A crash part way: the window starts again from the file.
                self.apps[app].session.is_some()
            }
            Err(_) => false,
        }
    }

    fn step(&mut self, event: Event) {
        let now = self.now;
        // On a line that stays open while the app sleeps, nothing is lost: it comes on waking.
        // (On one that was cut, `input` drops it.)
        if let Event::ToAppBinary(app, conn, _) | Event::ToAppText(app, conn, _) = event
            && self.apps[app].asleep_until > now
            && self
                .fifo
                .get(&(conn, false))
                .is_none_or(|t| *t < u64::MAX / 2)
        {
            return self.at(self.apps[app].asleep_until, event);
        }
        match event {
            Event::Open {
                app,
                conn,
                endpoint,
                room,
            } => {
                if self.apps[app].conn != Some(conn) {
                    return;
                }
                if !self.healed && self.dice.chance(self.faults.restart) {
                    self.restart_relay();
                }
                let at = self.now + self.delay();
                self.at(at, Event::ToAppConnected(app, conn));
                // The relay sees the connection right after the app does.
                let out = self.relay.open(now + 1, conn, app, endpoint, &room);
                self.relay_out_after(out, at);
            }
            Event::ToRelayBinary(conn, bytes) => {
                if !self.healed && self.dice.chance(self.faults.restart) {
                    self.restart_relay();
                    return;
                }
                if !self.healed && self.dice.chance(self.faults.duplicate) {
                    self.relay.duplicate_next = true;
                }
                let out = self.relay.binary(now, conn, &bytes);
                self.relay_out(out);
            }
            Event::ToRelayText(conn, text) => {
                let out = self.relay.text(now, conn, &text);
                self.relay_out(out);
            }
            Event::RelayNoticesClose(conn) => {
                let out = self.relay.closed(now, conn);
                self.relay_out(out);
            }
            Event::ToAppConnected(app, conn) => self.input(app, conn, Input::Connected),
            Event::ToAppBinary(app, conn, bytes) => self.input(app, conn, Input::Binary(bytes)),
            Event::ToAppText(app, conn, text) => self.input(app, conn, Input::Text(text)),
            Event::ToAppClosed(app, conn, code, no_pong) => {
                if self.apps[app].conn == Some(conn) {
                    if self.apps[app].asleep_until > now {
                        // Noticed on waking.
                        let at = self.apps[app].asleep_until;
                        self.at(at, Event::ToAppClosed(app, conn, code, no_pong));
                        return;
                    }
                    self.input(app, conn, Input::Closed { code, no_pong });
                    if self.apps[app].conn == Some(conn) {
                        self.apps[app].conn = None;
                    }
                }
            }
            Event::Wake(app) => {
                if self.apps[app].wake == Some(now) && self.apps[app].asleep_until <= now {
                    let conn = self.apps[app].conn.unwrap_or(0);
                    self.input(app, conn, Input::Tick);
                    // A tick must move its deadline on, or the runner would spin.
                    if self.apps[app].session.is_some()
                        && self.apps[app].wake == Some(now)
                        && self.apps[app].asleep_until <= now
                    {
                        self.ticks_now += 1;
                        if self.ticks_now > 50 {
                            self.fail(
                                "the session asks to wake up now again and again (a busy loop)",
                            );
                        }
                    } else {
                        self.ticks_now = 0;
                    }
                } else if self.apps[app].asleep_until > now {
                    let at = self.apps[app].asleep_until;
                    self.apps[app].wake = Some(at);
                    self.at(at, Event::Wake(app));
                }
            }
            Event::Restart(app) => self.restore(app),
            Event::Player(app) => self.play(app),
            Event::CallWake(app) => {
                if self.apps[app].call.wake_at.is_some_and(|t| t <= now) {
                    self.apps[app].call.wake_at = None;
                    self.apps[app]
                        .call
                        .pending
                        .push_back(super::call::CallInput::Tick);
                }
            }
            Event::MediaQuiet(app, generation) => {
                let c = &mut self.apps[app].call;
                if self.media_blocked[app] && c.up && c.generation == generation {
                    c.up = false;
                    // As `talk`: a loss starts hearing again from nothing.
                    c.hearing = false;
                    c.pending.push_back(super::call::CallInput::Media(
                        super::call::MediaEvent::Reconnecting,
                    ));
                }
            }
            Event::MediaGiveUp(app, generation) => {
                let c = &mut self.apps[app].call;
                if c.media.is_some() && !c.up && !c.was_up && c.generation == generation {
                    c.pending.push_back(super::call::CallInput::Media(
                        super::call::MediaEvent::Failed(super::call::MediaProblem::CannotConnect),
                    ));
                }
            }
        }
        if self.relay.voice.is_some() {
            for app in 0..self.apps.len() {
                self.hear(app);
                self.drive_call(app);
            }
        }
    }

    /// Whether app `app` hears its friend now: both channels in the same
    /// call and up, neither network blocked, and it answered the offer of
    /// the friend's current track. Said to the call machine when it changes.
    fn hear(&mut self, app: usize) {
        let friend = 1 - app;
        let (me, them) = (&self.apps[app].call, &self.apps[friend].call);
        let hears = me.media.is_some()
            && me.media == them.media
            && me.up
            && them.up
            && !self.media_blocked[app]
            && !self.media_blocked[friend]
            && self.apps[friend].session.is_some()
            && me.listening_to.as_deref() == Some(them.offer(friend).as_str());
        let c = &mut self.apps[app].call;
        if c.media.is_some() && hears != c.hearing {
            c.hearing = hears;
            c.pending.push_back(super::call::CallInput::Media(
                super::call::MediaEvent::Hearing(hears),
            ));
        }
    }

    /// Tests: app `app`'s voice network (UDP to the SFU) is blocked or open
    /// again. A connection that was up is lost after [`MEDIA_LOST_AFTER`]
    /// if it is still blocked then.
    pub fn block_media(&mut self, app: usize, blocked: bool) {
        self.trace(format!("media of app {app} blocked: {blocked}"));
        self.media_blocked[app] = blocked;
        let c = &self.apps[app].call;
        if blocked && c.up {
            let (at, g) = (self.now + MEDIA_LOST_AFTER, c.generation);
            self.at(at, Event::MediaQuiet(app, g));
        }
    }

    /// Feeds an app's call machine what waits for it, as the runner does,
    /// and carries out what it says; the voice channel answers at once.
    fn drive_call(&mut self, app: usize) {
        use super::call::CallInput;
        let now = self.now;
        if self.apps[app].asleep_until > now {
            return;
        }
        let link = match self.apps[app].session.as_ref() {
            Some(s) if !s.ended() => s.call_link(now),
            _ => super::call::CallLink::default(),
        };
        self.apps[app]
            .call
            .pending
            .push_front(CallInput::Link(link));
        let generation = self.apps[app].generation;
        let mut guard = 0;
        while let Some(input) = self.apps[app].call.pending.pop_front() {
            guard += 1;
            if guard > 1_000 {
                self.fail("the call machine never settles (a loop)");
            }
            let traced = !matches!(input, CallInput::Link(_) | CallInput::Tick);
            let line = format!("call {app} <- {input:?}");
            let outputs = self.apps[app]
                .call
                .machine
                .handle(now, input)
                .unwrap_or_default();
            if traced
                || outputs
                    .iter()
                    .any(|o| !matches!(o, super::call::CallOutput::View(_)))
            {
                self.trace(line);
                for o in &outputs {
                    self.trace(format!("call {app} -> {o:?}"));
                }
            }
            if !self.call_outputs(app, generation, outputs) {
                return;
            }
        }
        if self.apps[app].call.media.is_some() != self.apps[app].call.machine.live() {
            self.fail("the voice channel is open while the call is not (or the other way)");
        }
        let wake = self.apps[app].call.machine.next_wake();
        if wake != self.apps[app].call.wake_at {
            self.apps[app].call.wake_at = wake;
            if let Some(at) = wake {
                self.at(at.max(now + 1), Event::CallWake(app));
            }
        }
    }

    /// Carries out a call machine's outputs; false when the app crashed on
    /// the way (its call went with it).
    fn call_outputs(
        &mut self,
        app: usize,
        generation: u64,
        outputs: Vec<super::call::CallOutput>,
    ) -> bool {
        use super::call::{CallInput, CallOutput, MediaEvent, MediaSignalIn, MediaSignalOut};
        let now = self.now;
        for output in outputs {
            match output {
                CallOutput::SendPeer(message) => {
                    let result = self.apps[app]
                        .session
                        .as_mut()
                        .map(|s| s.send_call(now, message));
                    match result {
                        Some(Ok(actions)) => self.run_actions(app, actions),
                        _ => self.apps[app].call.pending.push_back(CallInput::SendFailed),
                    }
                }
                CallOutput::SendRelay(control) => {
                    if let Some(s) = self.apps[app].session.as_mut() {
                        let actions = s.send_voice(now, control);
                        self.run_actions(app, actions);
                    }
                }
                CallOutput::Join { call } => {
                    if self.apps[app].call.media.is_some() {
                        self.fail("a second voice channel opened before the first closed");
                    }
                    let c = &mut self.apps[app].call;
                    c.media = Some(call);
                    c.joins.push(call);
                    c.generation += 1;
                    c.up = false;
                    c.was_up = false;
                    c.listening_to = None;
                    c.hearing = false;
                    let offer = c.offer(app);
                    let g = c.generation;
                    c.pending.push_back(CallInput::Media(MediaEvent::Signal(
                        MediaSignalOut::Publish {
                            offer: format!("v=0 offer {offer}"),
                        },
                    )));
                    let at = now + MEDIA_CONNECT_TIMEOUT;
                    self.at(at, Event::MediaGiveUp(app, g));
                }
                CallOutput::Replace => {
                    let c = &mut self.apps[app].call;
                    if c.media.is_some() {
                        c.generation += 1;
                        c.replaces += 1;
                        c.up = false;
                        c.listening_to = None;
                        // As `talk`: the new connection's first frame is said as heard.
                        c.hearing = false;
                        let offer = c.offer(app);
                        c.pending.push_back(CallInput::Media(MediaEvent::Signal(
                            MediaSignalOut::Replace {
                                offer: format!("v=0 offer {offer}"),
                            },
                        )));
                    }
                }
                CallOutput::Signal(signal) => {
                    let blocked = self.media_blocked[app];
                    let c = &mut self.apps[app].call;
                    if c.media.is_some() {
                        match signal {
                            // Up, if the answer is to our current offer and
                            // the network lets it through.
                            MediaSignalIn::Answer { sdp } => {
                                let current = format!("v=0 answer to {}", c.offer(app));
                                if sdp == current && !blocked {
                                    c.up = true;
                                    c.was_up = true;
                                    c.pending.push_back(CallInput::Media(MediaEvent::Connected));
                                }
                            }
                            MediaSignalIn::Offer { sdp } => {
                                c.listening_to =
                                    sdp.strip_prefix("v=0 offer of ").map(str::to_owned);
                                c.pending.push_back(CallInput::Media(MediaEvent::Signal(
                                    MediaSignalOut::Answer {
                                        sdp: format!("v=0 answer {app}"),
                                    },
                                )));
                            }
                        }
                    }
                }
                CallOutput::Silent(_) => {}
                CallOutput::Leave => {
                    let c = &mut self.apps[app].call;
                    c.media = None;
                    c.up = false;
                    c.listening_to = None;
                    c.hearing = false;
                }
                CallOutput::View(view) => self.apps[app].call.view = Some(view),
            }
            // A crash while sending took the app (and its call) away.
            if self.apps[app].generation != generation || self.apps[app].session.is_none() {
                return false;
            }
        }
        true
    }

    /// Tests: a press on app `app`'s call bar (an error when it does not fit).
    pub fn call_press(
        &mut self,
        app: usize,
        action: super::call::CallAction,
    ) -> Result<(), String> {
        if self.apps[app].session.is_none() || self.apps[app].asleep_until > self.now {
            return Err("the app is not running".into());
        }
        self.drive_call(app);
        let now = self.now;
        let generation = self.apps[app].generation;
        let outputs = self.apps[app]
            .call
            .machine
            .handle(now, super::call::CallInput::Press(action))?;
        self.trace(format!("call {app} pressed {action:?}"));
        for o in &outputs {
            self.trace(format!("call {app} -> {o:?}"));
        }
        if self.call_outputs(app, generation, outputs) {
            self.drive_call(app);
        }
        Ok(())
    }

    fn input(&mut self, app: usize, conn: ConnId, input: Input) {
        if !matches!(input, Input::Tick) && self.apps[app].conn != Some(conn) {
            return;
        }
        if self.apps[app].asleep_until > self.now {
            // Asleep: nothing is processed; what arrives is lost with the
            // connection the sleep cut.
            return;
        }
        let now = self.now;
        let Some(s) = self.apps[app].session.as_mut() else {
            return;
        };
        let actions = s.handle(now, input);
        self.run_actions(app, actions);
    }

    fn restart_relay(&mut self) {
        self.trace("relay restarts".into());
        let conns = self.relay.restart();
        if self.dice.chance(self.faults.skew_back) {
            self.relay.skew -= self.dice.between(1, self.faults.skew_max) as i64;
        }
        for conn in conns {
            for app in 0..self.apps.len() {
                if self.apps[app].conn == Some(conn) {
                    self.fifo.insert((conn, true), u64::MAX / 2);
                    self.fifo.insert((conn, false), u64::MAX / 2);
                    let at = self.now + self.delay();
                    self.at(at, Event::ToAppClosed(app, conn, Some(1001), false));
                }
            }
        }
    }

    fn relay_out(&mut self, out: Vec<RelayOut>) {
        self.relay_out_after(out, 0);
    }

    fn relay_out_after(&mut self, out: Vec<RelayOut>, after: u64) {
        for o in out {
            let (conn, event) = match o {
                RelayOut::Binary(c, b) => (c, Some(b)),
                RelayOut::Text(c, t) => {
                    let Some(app) = self.app_for(c) else { continue };
                    let at = self.fifo_at(c, false).max(after + 1);
                    self.fifo.insert((c, false), at);
                    self.at(at, Event::ToAppText(app, c, t));
                    continue;
                }
                RelayOut::Close(c, code) => {
                    let Some(app) = self.app_for(c) else { continue };
                    let at = self.fifo_at(c, false).max(after + 1);
                    self.fifo.insert((c, false), at);
                    self.at(at, Event::ToAppClosed(app, c, Some(code), false));
                    continue;
                }
            };
            let Some(app) = self.app_for(conn) else {
                continue;
            };
            let bytes = event.unwrap();
            let mut at = self.fifo_at(conn, false).max(after + 1);
            if !self.healed && self.dice.chance(self.faults.late) {
                // A misbehaving relay: this frame comes after the next ones.
                at += self.dice.between(500, 3_000);
            } else {
                self.fifo.insert((conn, false), at);
            }
            self.at(at, Event::ToAppBinary(app, conn, bytes));
        }
    }

    fn app_for(&self, conn: ConnId) -> Option<usize> {
        self.apps
            .iter()
            .position(|a| a.conn == Some(conn))
            .or_else(|| self.relay.app_of(conn))
    }

    /// When the next event is due (several rooms run in one time order).
    pub fn next_at(&self) -> Option<u64> {
        self.queue.peek().map(|Reverse((at, _, _))| *at)
    }

    /// Runs the next event only.
    pub fn step_one(&mut self) {
        if let Some(Reverse((at, _, idx))) = self.queue.pop() {
            self.now = self.now.max(at);
            if let Some(event) = self.events.remove(&idx) {
                self.step(event);
            }
        }
    }

    /// Runs until `until` (simulated ms) or nothing is left to do.
    pub fn run_until(&mut self, until: u64) {
        while let Some(Reverse((at, _, idx))) = self.queue.peek().copied() {
            if at > until {
                break;
            }
            self.queue.pop();
            self.now = self.now.max(at);
            if let Some(event) = self.events.remove(&idx) {
                self.step(event);
            }
        }
        self.now = self.now.max(until);
    }

    /// Stops the faults and lets everything settle.
    pub fn heal(&mut self) {
        self.healed = true;
        self.media_blocked = [false, false];
        for app in 0..self.apps.len() {
            self.apps[app].asleep_until = 0;
            // A dead line is noticed now (its ping would fail on waking).
            if let Some(conn) = self.apps[app].conn.filter(|c| self.dead.contains(c)) {
                let at = self.now + 1;
                self.at(at, Event::ToAppClosed(app, conn, None, true));
            }
            let at = self.now + 1;
            self.at(at, Event::Player(app));
            if self.apps[app].session.is_none()
                && self.apps[app].saved.is_some()
                && !self.apps[app].restarting
            {
                self.at(at, Event::Restart(app));
            }
            if self.apps[app].wake.is_some() {
                // Awake now: a tick right away (the session says what is due).
                let at = self.now + 1;
                self.apps[app].wake = Some(at);
                self.at(at, Event::Wake(app));
            }
        }
    }

    /// The window's view of a game on one app, as (role, seq, stamp, message).
    pub fn view(&self, app: usize, game: u32) -> Option<Vec<ViewEntry>> {
        let s = self.apps[app].session.as_ref()?;
        let OnlineEvent::Log { entries, .. } = s.view(game)? else {
            return None;
        };
        let me = self.apps[app].role;
        Some(
            entries
                .into_iter()
                .map(|e| {
                    (
                        if e.mine { me } else { me.other() },
                        e.seq,
                        e.stamp,
                        e.message,
                    )
                })
                .collect(),
        )
    }

    /// The state of both apps, for a failure message.
    pub fn describe(&self) -> String {
        let mut out = String::new();
        for (i, a) in self.apps.iter().enumerate() {
            out.push_str(&format!(
                "app {i} ({:?}): conn {:?}, asleep until {}, restarting {}, ended {:?}, saved {}\n",
                a.role,
                a.conn,
                a.asleep_until,
                a.restarting,
                a.player.ended,
                a.saved.is_some()
            ));
            out.push_str(&format!(
                "  player: game {}, ply sent {:?}, next at {}, wanted {:?}\n",
                a.player.game, a.player.ply_sent, a.player.next_at, a.player.plies_wanted
            ));
            if let Some(s) = &a.session {
                out.push_str(&format!(
                    "  session: {s:?}, link {}\n",
                    s.connection_label()
                ));
                for g in 1..=s.current_game() {
                    if let Some(l) = s.log(g) {
                        out.push_str(&format!(
                            "  game {g}: sent {} acked {} | received {} buffered {:?} peer sent {} | settled {}\n",
                            l.sent_hi(),
                            l.peer_ack,
                            l.recv_upto(),
                            l.buffered.keys().collect::<Vec<_>>(),
                            l.peer_sent_hi,
                            l.settled()
                        ));
                        for e in l.own.iter().filter(|e| !e.certain()) {
                            out.push_str(&format!(
                                "    uncertain own #{}: receipt {:?} peer {:?} uncertain {} sends {} ack {} acked {}\n",
                                e.seq, e.receipt_stamp, e.peer_stamp, e.uncertain, e.sends_without_receipt, e.ack, e.seq <= l.peer_ack
                            ));
                            let other = &self.apps[1 - i];
                            if let Some(ol) = other.session.as_ref().and_then(|s| s.log(g)) {
                                out.push_str(&format!(
                                    "      friend holds {:?}; friend frames around: {:?}\n",
                                    ol.peer_entry(e.seq).map(|p| p.stamp),
                                    ol.own
                                        .iter()
                                        .map(|o| (o.seq, o.ack, o.stamp()))
                                        .collect::<Vec<_>>()
                                ));
                            }
                        }
                    }
                    if let Some(v) = self.view(i, g) {
                        let tail: Vec<String> = v
                            .iter()
                            .rev()
                            .take(6)
                            .rev()
                            .map(|e| format!("{:?}#{}@{:?}:{:?}", e.0, e.1, e.2, e.3))
                            .collect();
                        out.push_str(&format!("    last: {}\n", tail.join(" | ")));
                    }
                }
                for line in s.diary().tail(
                    std::env::var("SIM_DIARY")
                        .ok()
                        .and_then(|v| v.parse().ok())
                        .unwrap_or(12),
                ) {
                    out.push_str(&format!("    {line}\n"));
                }
            }
        }
        out
    }

    pub fn fail(&self, what: &str) -> ! {
        let keep = std::env::var("SIM_TRACE")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(25);
        let tail: Vec<&String> = self.trace.iter().rev().take(keep).collect();
        panic!(
            "seed {} failed: {what}\n(replay: SIM_SEED={}{} cargo test --lib online::session::tests::replay_one_seed -- --ignored --nocapture)\nlast events:\n{}\n{}",
            self.seed,
            self.seed,
            if self.chat { " SIM_CHAT=1" } else { "" },
            tail.into_iter()
                .rev()
                .cloned()
                .collect::<Vec<_>>()
                .join("\n"),
            self.describe()
        );
    }
}

/// What the chatting players did in a room.
#[derive(Debug, Default, Clone, Copy)]
pub struct ChatStats {
    /// An invitation pressed while the friend's was out (they cross unless one arrived first).
    pub both_inviting: u32,
    /// Lines the session refused (chat not open, or too soon).
    pub refused: u32,
}

/// One entry of a game as both apps must see it: (sender, seq, stamp, message).
pub type ViewEntry = (Role, u64, Option<u64>, OnlineMessage);

/// The result of one simulated room.
#[derive(Debug, Default, Clone)]
pub struct Outcome {
    pub games: u32,
    pub quiet_drops: u64,
    pub plies: usize,
    pub messages: usize,
    /// Chat messages sent (and checked to have reached the friend's window
    /// when both were in the same chat).
    pub chats: usize,
    /// Chats opened (by consent), lines shown to a friend, lines refused
    /// (chat not open), invitations pressed while the friend's was out.
    pub chats_opened: usize,
    pub chat_lines_shown: usize,
    pub chat_refused: u32,
    /// The friend's lines dropped because chat was not open on arrival.
    pub chat_dropped: u32,
    pub both_inviting: u32,
    /// Rooms with an older app on one side (chat open without asking).
    pub legacy_rooms: u32,
    pub frames: u64,
    pub resends_with_receipt: u64,
    pub rate_drops: u64,
    pub restarts: u64,
    pub crashes: u32,
    pub reconnects: u32,
    pub gaps: u32,
    pub resends: u32,
    /// What the impolite players did (impolite rooms only).
    pub rudeness: impolite::Rudeness,
}

/// Plays a whole room with `faults` and checks the invariants.
pub fn play_room(seed: u64, faults: Faults, games: u32) -> Outcome {
    play_room_with(seed, faults, games, false)
}

/// The same, with the players chatting when `chat`. One chatting room in
/// ten has an older app on the joiner's side.
pub fn play_room_with(seed: u64, faults: Faults, games: u32, chat: bool) -> Outcome {
    let mut net = Net::new(seed, faults);
    net.games = games;
    run_room(net, chat).0
}

/// Plays the room `net` is set up for, then checks the invariants; returns
/// the outcome and the network as it ended.
fn run_room(mut net: Net, chat: bool) -> (Outcome, Net) {
    let (seed, games) = (net.seed, net.games);
    net.chat = chat;
    if chat && seed % 10 == 7 {
        net.apps[1].version = OLD_APP_VERSION;
    }
    net.start();
    // Play with faults for up to 3 simulated hours, then heal and settle.
    let mut until = 0;
    while until < 3 * 3_600_000 {
        until += 60_000;
        net.run_until(until);
        if finished_playing(&net) {
            break;
        }
    }
    net.heal();
    let mut settled = false;
    for _ in 0..240 {
        until += 30_000;
        net.run_until(until);
        if finished_playing(&net) && agreed(&net).is_ok() {
            settled = true;
            break;
        }
    }
    if !settled {
        let why = if finished_playing(&net) {
            agreed(&net).err().unwrap_or_default()
        } else {
            format!(
                "the games did not finish (creator game {:?}, joiner game {:?})",
                net.apps[0].session.as_ref().map(Session::current_game),
                net.apps[1].session.as_ref().map(Session::current_game)
            )
        };
        net.fail(&why);
    }
    check(&net);
    if net.relay.stats.protocol_closes > 0 {
        net.fail("the relay closed an honest app with 4400");
    }
    let mut o = Outcome {
        games,
        frames: net.relay.stats.frames,
        resends_with_receipt: net.relay.stats.resends_with_receipt,
        rate_drops: net.relay.stats.rate_drops,
        quiet_drops: net.relay.stats.quiet_drops,
        restarts: net.relay.stats.restarts,
        crashes: net.apps.iter().map(|a| a.crashes).sum(),
        messages: net.apps.iter().map(|a| a.sent.len()).sum(),
        chats: net
            .apps
            .iter()
            .flat_map(|a| &a.sent)
            .filter(|(_, _, m)| m.is_chat())
            .count(),
        chats_opened: net
            .apps
            .iter()
            .flat_map(|a| &a.chat_opened)
            .collect::<std::collections::BTreeSet<_>>()
            .len(),
        chat_lines_shown: net.apps.iter().map(|a| a.chat_shown.len()).sum(),
        chat_refused: net.chat_stats.refused,
        both_inviting: net.chat_stats.both_inviting,
        legacy_rooms: u32::from(chat && net.legacy()),
        ..Outcome::default()
    };
    for a in &net.apps {
        if let Some(s) = &a.session {
            o.chat_dropped += s.chat_dropped();
            o.reconnects += s.diary().reconnects;
            o.gaps += s.diary().gaps;
            o.resends += s.diary().resends;
        }
    }
    for g in 1..=games {
        o.plies += net
            .view(0, g)
            .unwrap_or_default()
            .iter()
            .filter(|e| matches!(e.3, OnlineMessage::Move { .. }))
            .count();
    }
    // The joiner leaves at the end, connected: the friend's app hears it.
    for _ in 0..60 {
        if net.apps.iter().all(|a| {
            a.session
                .as_ref()
                .is_some_and(|s| s.connection_label() == "connected")
        }) {
            break;
        }
        until += 1_000;
        net.run_until(until);
    }
    let now = net.now;
    if let Some(s) = net.apps[1].session.as_mut() {
        let actions = s.leave(now);
        net.run_actions(1, actions);
    }
    net.run_until(until + 60_000);
    if net.apps[1].session.is_some() || net.apps[1].saved.is_some() {
        net.fail("the leaver's session did not end and remove its file");
    }
    if !matches!(net.apps[0].player.ended, Some(OnlineEnd::FriendLeft)) {
        net.fail("the creator was not told that the friend left");
    }
    if net.apps[0].saved.is_some() {
        net.fail("the creator's session file was not removed");
    }
    (o, net)
}

fn finished_playing(net: &Net) -> bool {
    (0..2).all(|app| {
        let a = &net.apps[app];
        a.session
            .as_ref()
            .is_some_and(|s| s.current_game() == net.games)
            && if net.impolite {
                // Over as the window sees it, and final.
                net.judged(app, net.games).is_some_and(|j| j.final_)
            } else {
                net.view(app, net.games)
                    .is_some_and(|v| v.iter().any(|e| e.3 == OnlineMessage::Resign))
            }
    })
}

/// Both logs equal for every game, settled, nothing waiting; chat open in
/// the same chat on both, or on neither.
fn agreed(net: &Net) -> Result<(), String> {
    if !net.legacy() {
        use super::chat::ChatState;
        let state = |app: usize| net.apps[app].session.as_ref().map(|s| s.chat().state());
        match (state(0), state(1)) {
            (Some(ChatState::Idle), Some(ChatState::Idle)) => {}
            (Some(ChatState::Open { chat: a }), Some(ChatState::Open { chat: b })) if a == b => {}
            (a, b) => return Err(format!("chat: the apps disagree: {a:?} vs {b:?}")),
        }
    }
    for g in 1..=net.games {
        // A chat's words may be gone on an app restarted from its file.
        let a = without_chat_words(net.view(0, g).ok_or(format!("creator has no game {g}"))?);
        let b = without_chat_words(net.view(1, g).ok_or(format!("joiner has no game {g}"))?);
        if a != b {
            let first = a
                .iter()
                .zip(&b)
                .position(|(x, y)| x != y)
                .unwrap_or(a.len().min(b.len()));
            return Err(format!(
                "game {g}: the logs differ at entry {first}: {:?} vs {:?} (lengths {} and {})",
                a.get(first),
                b.get(first),
                a.len(),
                b.len()
            ));
        }
        for app in 0..2 {
            let s = net.apps[app]
                .session
                .as_ref()
                .ok_or("an app has no session")?;
            let log = s.log(g).ok_or("no log")?;
            if !log.settled() || !log.own.iter().all(|e| e.certain()) {
                return Err(format!("game {g} not settled on app {app}"));
            }
            if log.unacked_count() > 0 {
                return Err(format!("game {g}: app {app} still has frames waiting"));
            }
        }
    }
    Ok(())
}

/// The invariants after a room (beyond equal logs).
fn check(net: &Net) {
    for (app, a) in net.apps.iter().enumerate() {
        if !a.reports.is_empty() {
            net.fail(&format!(
                "app {app} filed reports in a healthy room: {:?}",
                a.reports
            ));
        }
        let s = a.session.as_ref().unwrap();
        for g in 1..=net.games {
            let view = net.view(app, g).unwrap();
            // Nothing lost: every message the window sent is there, once.
            for (game, seq, msg) in a.sent.iter().filter(|(game, _, _)| *game == g) {
                let found: Vec<_> = view
                    .iter()
                    .filter(|e| e.0 == a.role && e.1 == *seq)
                    .collect();
                // A chat keeps its words, or (on an app restarted from its
                // file, which never holds them) its place only.
                let same = |shown: &OnlineMessage| {
                    shown == msg
                        || (a.crashes > 0
                            && msg.is_chat()
                            && *shown
                                == OnlineMessage::Chat {
                                    text: String::new(),
                                })
                };
                if found.len() != 1 || !same(&found[0].3) {
                    net.fail(&format!(
                        "app {app}: game {game} seq {seq} found {found:?}, sent {msg:?}"
                    ));
                }
            }
            // Nothing twice, every seq in order, stamps strictly rising.
            for role in [Role::Creator, Role::Joiner] {
                let seqs: Vec<u64> = view.iter().filter(|e| e.0 == role).map(|e| e.1).collect();
                let mut sorted = seqs.clone();
                sorted.sort_unstable();
                sorted.dedup();
                if sorted != seqs {
                    net.fail(&format!(
                        "app {app} game {g}: {role:?}'s seqs out of order: {seqs:?}"
                    ));
                }
            }
            // Ordered by (stamp, creator first, seq): two senders may share
            // a stamp (relay restarts, contract §3.3), one sender never.
            let key = |e: &ViewEntry| (e.2.unwrap_or(0), e.0.rank(), e.1);
            if view.windows(2).any(|w| key(&w[0]) >= key(&w[1])) {
                net.fail(&format!(
                    "app {app} game {g}: not in (stamp, sender, seq) order"
                ));
            }
            for role in [Role::Creator, Role::Joiner] {
                let own: Vec<u64> = view
                    .iter()
                    .filter(|e| e.0 == role)
                    .map(|e| e.2.unwrap_or(0))
                    .collect();
                if own.windows(2).any(|w| w[0] >= w[1]) {
                    net.fail(&format!(
                        "app {app} game {g}: {role:?}'s stamps not rising: {own:?}"
                    ));
                }
            }
            // Moves alternate, ply by ply.
            let plies: Vec<u32> = view
                .iter()
                .filter_map(|e| match &e.3 {
                    OnlineMessage::Move { ply, .. } => Some(*ply),
                    _ => None,
                })
                .collect();
            if plies.iter().enumerate().any(|(i, p)| *p != i as u32) {
                net.fail(&format!("app {app} game {g}: plies {plies:?}"));
            }
        }
        // The boards always agreed: both windows play the same moves (protocol 2).
        if !a.mismatches.is_empty() {
            net.fail(&format!(
                "app {app} found the boards differ in an honest room: {:?}",
                a.mismatches
            ));
        }
        // The diary never holds secrets or moves.
        let lines = s.diary().lines().join("\n");
        let saved = a.saved.as_ref().unwrap();
        let mut secrets = vec![
            saved.seat_ticket.clone().unwrap_or_default(),
            saved.room.clone(),
        ];
        secrets.push(super::log::hex_bytes::encode(&saved.shared_key));
        for uci in UCI.iter().chain(if net.impolite {
            &impolite::LONG_LINE[..]
        } else {
            &[]
        }) {
            secrets.push((*uci).to_owned());
        }
        for i in 0..CHAT_LINES as u64 {
            secrets.push(chat_line(i));
        }
        for secret in secrets {
            if !secret.is_empty() && lines.contains(&secret) {
                net.fail(&format!(
                    "app {app}'s diary holds a secret or a move: {secret}"
                ));
            }
        }
        // Every chat line went in a chat (or with an older app, open without
        // asking), and each sent in the chat the friend is still in reached
        // the friend's window, with its words.
        let friend = &net.apps[1 - app];
        let friend_open = net.open_chat(1 - app);
        for (game, seq, msg) in &a.sent {
            let OnlineMessage::Chat { text } = msg else {
                continue;
            };
            let sent_in = a.chat_sent_in.get(&(*game, *seq)).copied().flatten();
            if sent_in.is_none() && !net.legacy() {
                net.fail(&format!(
                    "app {app}'s chat {game}/{seq} was sent while chat was not open"
                ));
            }
            let must_arrive = net.legacy() || (sent_in.is_some() && sent_in == friend_open);
            if must_arrive && friend.chat_shown.get(&(*game, *seq)) != Some(text) {
                net.fail(&format!(
                    "app {app}'s chat {game}/{seq} never reached the friend's window ({:?})",
                    friend.chat_shown.get(&(*game, *seq))
                ));
            }
        }
        // Nothing about inviting is ever sent to (or by) an older app.
        if net.legacy() {
            for g in 1..=net.games {
                if let Some(l) = s.log(g)
                    && (l
                        .own
                        .iter()
                        .any(|e| matches!(e.message, super::message::Message::ChatSignal(_)))
                        || l.peer
                            .iter()
                            .any(|e| matches!(e.message, super::message::Message::ChatSignal(_))))
                {
                    net.fail(&format!(
                        "app {app}: a chat invitation went to an older app"
                    ));
                }
            }
        }
        // The session file never holds a chat's words.
        let file = serde_json::to_string(saved).unwrap();
        for i in 0..CHAT_LINES as u64 {
            let line = chat_line(i);
            if file.contains(&line)
                || file.contains(&super::log::hex_bytes::encode(line.as_bytes()))
            {
                net.fail(&format!("app {app}'s session file holds a chat message"));
            }
        }
    }
}

#[cfg(test)]
#[path = "call_sim_tests.rs"]
mod call_sim_tests;

#[path = "sim_impolite.rs"]
pub mod impolite;

#[path = "sim_rooms.rs"]
pub mod rooms;

#[cfg(test)]
mod tests {
    use super::*;

    /// The relay's conformance scenarios for resuming (contract §5.4, items
    /// 17–18), on this model: so the model the simulation trusts does not
    /// drift from the relay.
    mod conformance {
        use super::*;

        fn texts(out: &[RelayOut], conn: ConnId) -> Vec<String> {
            out.iter()
                .filter_map(|o| match o {
                    RelayOut::Text(c, t) if *c == conn => Some(t.clone()),
                    _ => None,
                })
                .collect()
        }

        fn closed(out: &[RelayOut], conn: ConnId) -> Option<u16> {
            out.iter().find_map(|o| match o {
                RelayOut::Close(c, code) if *c == conn => Some(*code),
                _ => None,
            })
        }

        fn resume(
            m: &mut RelayModel,
            now: u64,
            conn: ConnId,
            app: usize,
            room: &str,
            ticket: &str,
        ) -> Vec<RelayOut> {
            m.open(now, conn, app, Endpoint::Resume, room);
            m.text(
                now,
                conn,
                &format!(r#"{{"type":"resume","ticket":"{ticket}"}}"#),
            )
        }

        fn ticket_of(text: &str) -> String {
            serde_json::from_str::<serde_json::Value>(text).unwrap()["ticket"]
                .as_str()
                .unwrap()
                .to_owned()
        }

        /// A game started in room R: returns the creator's code ticket, the
        /// joiner's code ticket and the two seat tickets.
        fn started(m: &mut RelayModel) -> (String, String, String, String) {
            let c = m.open(0, 1, 0, Endpoint::Create, "ROOM1");
            let code_c = ticket_of(&texts(&c, 1)[0]);
            let j = m.open(10, 2, 1, Endpoint::Join, "ROOM1");
            let code_j = ticket_of(&texts(&j, 2)[0]);
            let out = m.text(20, 1, r#"{"type":"start","attempt":1}"#);
            (
                code_c,
                code_j,
                ticket_of(&texts(&out, 1)[0]),
                ticket_of(&texts(&out, 2)[0]),
            )
        }

        #[test]
        fn the_session_is_the_joiners_attempt() {
            let mut m = RelayModel::default();
            let (_, code_j, seat_c, seat_j) = started(&mut m);
            let issued = |t: &str| read_ticket("ROOM1", t).unwrap().2;
            assert_eq!(issued(&seat_c), issued(&code_j));
            assert_eq!(issued(&seat_j), issued(&code_j));
        }

        #[test]
        fn a_joiners_code_ticket_into_an_empty_room_is_not_yet_then_expired() {
            let mut m = RelayModel::default();
            let (_, code_j, _, _) = started(&mut m);
            m.restart();
            let out = resume(&mut m, 100, 3, 1, "ROOM1", &code_j);
            assert_eq!(closed(&out, 3), Some(4408));
            let out = resume(&mut m, 10 + 300_000, 4, 1, "ROOM1", &code_j);
            assert_eq!(closed(&out, 4), Some(4410));
        }

        #[test]
        fn after_a_restart_the_joiners_code_ticket_finds_its_game_rebuilt_by_the_creator() {
            let mut m = RelayModel::default();
            let (_, code_j, seat_c, _) = started(&mut m);
            m.restart();
            let out = resume(&mut m, 100, 3, 0, "ROOM1", &seat_c);
            assert!(
                texts(&out, 3)
                    .iter()
                    .any(|t| t.contains(r#""state":"started""#))
            );
            let out = resume(&mut m, 110, 4, 1, "ROOM1", &code_j);
            assert_eq!(closed(&out, 4), None);
            let mine = texts(&out, 4);
            assert!(mine[0].contains(r#""type":"ticket""#), "{mine:?}");
            assert!(mine[1].contains(r#""type":"resumed""#));
        }

        #[test]
        fn a_joiners_seat_ticket_brings_a_creator_that_came_back_first() {
            let mut m = RelayModel::default();
            let (code_c, _, _, seat_j) = started(&mut m);
            m.restart();
            let out = resume(&mut m, 100, 3, 0, "ROOM1", &code_c);
            assert!(
                texts(&out, 3)
                    .iter()
                    .any(|t| t.contains(r#""state":"waiting""#))
            );
            let out = resume(&mut m, 110, 4, 1, "ROOM1", &seat_j);
            let creator = texts(&out, 3);
            assert!(creator[0].contains(r#""type":"ticket""#), "{creator:?}");
            assert!(creator[1].contains(r#""state":"here""#));
            assert!(
                texts(&out, 4)
                    .iter()
                    .any(|t| t.contains(r#""peer":"here""#))
            );
        }

        #[test]
        fn a_creators_code_ticket_into_a_game_rebuilt_from_the_joiner_takes_its_seat() {
            let mut m = RelayModel::default();
            let (code_c, _, _, seat_j) = started(&mut m);
            m.restart();
            resume(&mut m, 100, 3, 1, "ROOM1", &seat_j);
            let out = resume(&mut m, 110, 4, 0, "ROOM1", &code_c);
            let mine = texts(&out, 4);
            assert!(mine[0].contains(r#""type":"ticket""#), "{mine:?}");
        }

        #[test]
        fn a_held_room_keeps_its_join_attempts_and_an_empty_one_forgets_them() {
            let mut m = RelayModel::default();
            let c = m.open(0, 1, 0, Endpoint::Create, "ROOM2");
            let code_c = ticket_of(&texts(&c, 1)[0]);
            for (i, conn) in [10u64, 11].into_iter().enumerate() {
                m.open(10 + i as u64, conn, 1, Endpoint::Join, "ROOM2");
                m.closed(20 + i as u64, conn);
            }
            // Back with its code ticket while the old line is still held: the
            // room keeps its two attempts; the third used up closes it.
            let out = resume(&mut m, 30, 20, 0, "ROOM2", &code_c);
            assert!(
                texts(&out, 20)
                    .iter()
                    .any(|t| t.contains(r#""state":"waiting""#))
            );
            assert_eq!(closed(&out, 1), Some(4001));
            m.open(40, 12, 1, Endpoint::Join, "ROOM2");
            let out = m.closed(41, 12);
            assert_eq!(closed(&out, 20), Some(4410));
            // Now nobody is in the room: it keeps nothing, and the code
            // starts again from the ticket.
            assert!(m.rooms.is_empty());
            let out = resume(&mut m, 50, 21, 0, "ROOM2", &code_c);
            assert!(
                texts(&out, 21)
                    .iter()
                    .any(|t| t.contains(r#""state":"waiting""#))
            );
            let j = m.open(60, 22, 1, Endpoint::Join, "ROOM2");
            assert_eq!(closed(&j, 22), None, "a join works again");
        }

        #[test]
        fn a_refused_resume_changes_nothing() {
            let mut m = RelayModel::default();
            let (_, code_j, _, _) = started(&mut m);
            m.restart();
            resume(&mut m, 100, 3, 1, "ROOM1", &code_j);
            assert!(m.rooms.is_empty());
        }
    }

    #[test]
    fn tickets_and_receipts_are_signed_as_the_contract_says() {
        let t = ticket("7KQ2M", 2, Role::Joiner, 1234);
        assert_eq!(t.len(), 38);
        assert_eq!(read_ticket("7KQ2M", &t), Some((2, Role::Joiner, 1234)));
        assert_eq!(read_ticket("7KQ2N", &t), None);
        let mac = receipt_mac("7KQ2M", 1, 2, &[0; FRAME_LEN]);
        assert_ne!(mac, receipt_mac("7KQ2M", 1, 3, &[0; FRAME_LEN]));
        assert_eq!(relay::floor_text(&[0; RECEIPT_LEN], &[0; 32]).len(), 75);
    }
}

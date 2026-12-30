//! The protocol as a state machine without input or output (sans-IO): the
//! caller passes in what happened (bytes, connected, closed, time, the
//! person's actions) with the time, and gets back what to do (connect, send,
//! save, tell the window, wake up at). The same code runs in the app
//! (`runner.rs`) and in the simulated network the tests use.
//!
//! The flow (docs/online-play.md §4, docs/online-relay-protocol.md §5):
//!
//! ```text
//! creator: /create ── created ── peer joining ── SPAKE2 ⇄ ── joiner's confirmation
//!          ── own confirmation ── start ── ticket ── hello ── … ready → game 1
//! joiner:  /join ── joined ── SPAKE2 ⇄ ── own confirmation ── creator's confirmation
//!          ── ticket ── hello ── (creator's hello: invitation) ── Join: ready → game 1
//! ```
//!
//! Reliability (§8 and docs/online-testing.md): every logged frame is saved
//! before it is sent and resent until acknowledged (after a reconnect, when
//! the friend comes back, after 35 s, or when the friend reports a gap), at
//! most 16 waiting and 4 resends a second; a `sync` (sequence 0, never saved
//! or resent) goes out after 15–30 s of quiet, after a reconnect and when
//! asked; frames after a gap wait; the same frame twice is dropped; the
//! receiver's copy of a stamp wins.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use sha2::{Digest, Sha256};

use super::call::{CallLink, VoiceIn};
use super::chat::{Chat, ChatAction, ChatInput, ChatLink, ChatView};
use super::code::{GameCode, Room};
use super::diary::{Diary, DiaryEvent, EndLabel, Kind, Latency, Problem, ResendWhy};
use super::events::{
    BoardAt, ConnectionState, OnlineEnd, OnlineEvent, OnlineLogEntry, SavedOnline, SentMessage,
    WaitingReason,
};
use super::frame::{self, FLAG_ASK, FLAG_GAP, Handshake, Header, Incoming, Plaintext, RECEIPT_LEN};
use super::keys::{self, RoomKeys};
use super::log::{Arrival, GameLog, OwnEntry, PeerEntry};
use super::message::{
    CallMessage, Color, GameSetup, Hello, MAX_SYNC_STAMPS, Message, OnlineMessage, Sync,
};
use super::pake::{DefaultPake, Pake};
use super::relay::{self, Closed, ControlIn, ControlOut, Endpoint, Pacer, PeerState, RoomState};
use super::relay_clock::{RelayClock, RoundTrip};
use super::saved::{FORMAT, SavedPhase, SavedSession};
use super::{PROTOCOL_VERSION, Role};

/// Most of our frames waiting for the friend's acknowledgement.
pub const MAX_PENDING: usize = 16;
/// A chat message is refused while this many of our frames wait, so chat can
/// never take the room a move, an offer or a resignation needs.
pub const MAX_PENDING_CHAT: usize = 8;
/// A call message is refused while this many of our frames wait (moves keep room).
pub const MAX_PENDING_CALL: usize = 12;
/// At most one chat message a second from each player (owner, 2026-12-12).
pub const CHAT_GAP: u64 = 1_000;
/// A frame not acknowledged goes out again after 10 s, then 20 s, then
/// every 30 s, each ±20% (online-testing.md, 9).
pub const RESEND_SCHEDULE: [u64; 3] = [10_000, 20_000, 30_000];
/// The same frame goes out at most once in this long.
pub const RESEND_MIN_GAP: u64 = 2_000;
/// A frame received and not yet acknowledged by anything we sent: a sync
/// goes out after this (the owed acknowledgement).
pub const ACK_DUE: u64 = 5_000;
/// No receipt this long after a send: ask the transport to ping now.
pub const RECEIPT_DUE: u64 = 5_000;
/// Nothing from the friend's app this long while the relay says it is
/// there: the window shows that the friend seems lost.
pub const FRIEND_QUIET: u64 = 45_000;
/// Join attempts the creator allows per code, counted by itself.
pub const MAX_ATTEMPTS: u32 = 3;
/// How long a confirmed creator, back in a waiting room after a restart,
/// keeps its keys for a joiner returning with a seat ticket.
pub const CONFIRMED_WAIT: u64 = 300_000;
/// A sync goes out after this much quiet (a random time in between).
pub const SYNC_MIN: u64 = 15_000;
pub const SYNC_MAX: u64 = 30_000;
/// Prompt syncs (answers, gaps) at most this often.
pub const SOON_GAP: u64 = 1_000;
/// Reconnect delays (ms), then every 10 s; each with ±20% jitter.
pub const BACKOFF: [u64; 5] = [500, 1_000, 2_000, 4_000, 8_000];
pub const BACKOFF_LAST: u64 = 10_000;
/// How long leaving waits for the friend's acknowledgement.
pub const LEAVE_WAIT: u64 = 3_000;
/// After a failed save, the next try (nothing is sent meanwhile).
pub const SAVE_RETRY: u64 = 5_000;
/// The relay's own errors (4500) are retried, but this many within
/// [`RELAY_ERROR_WINDOW`] end the game: a relay bug that repeats would
/// otherwise keep a stuck game reconnecting for hours, using up the free
/// plan's requests (docs/online-play.md §14). The game stays saved, to be
/// returned to later.
pub const RELAY_ERRORS_MAX: usize = 3;
pub const RELAY_ERROR_WINDOW: u64 = 600_000;
/// After the relay refused this address for too many new connections
/// (4429), the next try waits at least this long, plus up to
/// [`RATE_LIMITED_JITTER`] (docs/online-testing.md R4): the relay counts a
/// minute, and trying sooner only keeps the address over its limit, for
/// this game and every other game on the same network. A code waiting for
/// its friend waits too: one 4429 never ends it.
pub const RATE_LIMITED_WAIT: u64 = 60_000;
pub const RATE_LIMITED_JITTER: u64 = 10_000;
/// The backoff starts again from its first step only after a connection
/// stayed seated this long: a room that seats and drops at once keeps
/// backing off (0.5, 1, 2, 4, 8, then 10 s) instead of retrying every 0.6 s.
pub const STABLE_LINK: u64 = 10_000;
/// Leaving while the connection is down: the app reconnects at once (and
/// again after an attempt that failed), and waits this long (instead of
/// [`LEAVE_WAIT`]) for the friend's acknowledgement, so the friend is told
/// even when the line was away.
pub const LEAVE_WAIT_RECONNECTING: u64 = 15_000;
/// Resends: at most 4 a second.
pub const RESEND_BURST: f64 = 1.0;
pub const RESEND_RATE: f64 = 4.0;

/// What happened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Input {
    /// The WebSocket opened (to the endpoint of the last `Connect`).
    Connected,
    /// It closed: the relay's close code, or none (lost); `no_pong` when the
    /// transport gave up after a ping went unanswered.
    Closed {
        code: Option<u16>,
        no_pong: bool,
    },
    Binary(Vec<u8>),
    Text(String),
    /// Time passed (a `Wake` came due).
    Tick,
    /// The last `Save` failed: nothing after it in that batch was sent.
    SaveFailed,
}

/// What to do, in order.
#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    Connect {
        endpoint: Endpoint,
        room: Room,
    },
    /// Close the connection: `for_good` (code 1000) when leaving the room,
    /// otherwise as a lost connection.
    Disconnect {
        for_good: bool,
    },
    SendBinary(Vec<u8>),
    SendText(String),
    /// Write this to the session file (atomically) before anything after it.
    Save(Box<SavedSession>),
    DeleteSaved,
    Emit(OnlineEvent),
    /// A failure worth an error report (one per kind per session).
    Report(Problem),
    /// Send a WebSocket ping now (a receipt is late): the transport closes
    /// the connection if no pong comes within 10 s.
    Ping,
    /// Call `handle(Tick)` at this time (or never).
    Wake(Option<u64>),
    /// The session is over: stop.
    Finished,
    /// A friend's call message was delivered (with the relay's stamp), for
    /// the call machine (`call.rs`).
    Call {
        stamp: u64,
        message: CallMessage,
    },
    /// The relay's `voice-*` message, for the call machine.
    Voice(VoiceIn),
}

/// Where we are.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    /// Creator: the code is shown; nobody is joining.
    Waiting,
    /// SPAKE2 and confirmation running.
    Exchanging,
    /// Confirmed; waiting for the seat tickets.
    Starting,
    /// Joiner: waiting for the creator's hello.
    AwaitHello,
    /// Joiner: the invitation is shown.
    Invited,
    /// Creator: waiting for the joiner's ready.
    AwaitReady,
    Playing,
    /// Leave sent; waiting for its acknowledgement until `leave_by`.
    Leaving,
    Ended,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Link {
    Down,
    Connecting(Endpoint),
    /// Open; `seated` once the relay accepted us (created, joined, resumed).
    Open {
        endpoint: Endpoint,
        seated: bool,
    },
}

/// Something queued to go out on the current connection.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Out {
    /// A new logged frame (first send).
    Fresh {
        game: u32,
        seq: u64,
    },
    /// A logged frame again.
    Again {
        game: u32,
        seq: u64,
        why: ResendWhy,
    },
    Sync {
        game: u32,
    },
    Bytes(Vec<u8>),
    Text(String),
}

/// A small, seedable random source for timing (jitter, sync intervals).
/// Secrets never come from it: codes, keys and nonces use the OS.
#[derive(Debug, Clone)]
pub struct Jitter(u64);

impl Jitter {
    pub fn new(seed: u64) -> Jitter {
        Jitter(seed ^ 0x9E37_79B9_7F4A_7C15)
    }

    fn next(&mut self) -> u64 {
        // splitmix64
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// A number in `lo..hi`.
    pub fn between(&mut self, lo: u64, hi: u64) -> u64 {
        lo + self.next() % (hi - lo).max(1)
    }
}

/// How many receipts [`Session::clock_trace`] keeps.
pub const CLOCK_TRACE_LEN: usize = 64;

/// A receipt for a frame or sync of ours, and what the relay-time estimate
/// made of it (the test log; docs/online-bindings.md, "Test builds").
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct ClockTrace {
    /// The frame's seq (0: a sync).
    pub seq: u64,
    /// When it went out, the relay's stamp, and when the receipt came (ms).
    pub sent: u64,
    pub stamp: u64,
    pub received: u64,
    /// The receipt answers exactly that send, stamped as it arrived: a round
    /// trip for the estimate (not a resend that keeps its first stamp, nor a
    /// frame or sync sent again before its receipt came).
    pub clean: bool,
    /// The estimate after it: relay time − our time, and the way up (ms).
    pub offset: Option<i64>,
    pub up: Option<u64>,
}

/// One of our frames or syncs whose receipt is awaited on this connection.
#[derive(Debug, Clone, Copy)]
struct Probe {
    sent: u64,
    /// Sent without a receipt, so the relay stamps it as it arrives (a resend
    /// with its receipt keeps its first stamp).
    fresh: bool,
    /// Sent again before its receipt came: which send the receipt answers is unknown.
    twice: bool,
}

/// Where new codes come from (the OS in the app; seeded in tests).
pub type CodeSource = Box<dyn FnMut() -> GameCode + Send>;

/// The app's side of one room.
pub struct Session {
    me: Role,
    app_version: String,
    /// This player's name as Settings has it (cleaned; None: none), sent to a
    /// friend whose app takes names (`send_name`).
    my_name: Option<String>,
    phase: Phase,
    code: Option<GameCode>,
    codes: CodeSource,
    room: Room,
    waiting_reason: WaitingReason,
    pake: Option<DefaultPake>,
    my_pake: Option<Vec<u8>>,
    peer_pake: Option<Vec<u8>>,
    shared: Option<[u8; 32]>,
    keys: Option<RoomKeys>,
    setup: Option<GameSetup>,
    code_ticket: Option<String>,
    code_expires: u64,
    seat_ticket: Option<String>,
    started_at: Option<u64>,
    game: u32,
    logs: BTreeMap<u32, GameLog>,
    link: Link,
    conn: u64,
    /// The latest relay time seen on the current connection.
    relay_time: Option<u64>,
    /// The relay time at which the relay seated the current connection
    /// (`created`, `joined` or `resumed`): from then on it forwards the
    /// friend's frames to it, in order (the horizon, G2).
    seated_at: Option<u64>,
    /// The highest horizon given for each game: a promise about frames held,
    /// which stays true (held frames never go), so the horizon never moves
    /// back when a connection drops.
    horizon_given: BTreeMap<u32, u64>,
    attempt: u32,
    reconnect_at: Option<u64>,
    /// When the current connection was seated (this computer's time): the
    /// backoff starts again only once it stayed up [`STABLE_LINK`].
    seated_since: Option<u64>,
    /// The next try waits out a 4429: nothing shortens it.
    rate_limited: bool,
    /// When the relay last closed us with 4400 (resumed once; a second
    /// within 10 minutes ends the session).
    protocol_closed_at: Option<u64>,
    /// When the relay closed us with 4500 (its own error) in the last
    /// [`RELAY_ERROR_WINDOW`]: the [`RELAY_ERRORS_MAX`]th ends the game.
    relay_errors: VecDeque<u64>,
    friend_here: bool,
    pacer: Pacer,
    resend_pacer: Pacer,
    outbox: VecDeque<Out>,
    /// Resends waiting for the resend pacer.
    resend_queue: BTreeMap<(u32, u64), ResendWhy>,
    sync_at: Option<u64>,
    soon_at: Option<u64>,
    last_soon: u64,
    /// The friend asked for our stamps of its frames from this seq.
    reply_from: Option<(u32, u64)>,
    ask_back: BTreeSet<u32>,
    gap_flag: BTreeSet<u32>,
    /// Games whose acknowledgement must go out soon (a frame seen twice, a
    /// frame of a game already over).
    ack_owed: BTreeSet<u32>,
    leave_by: Option<u64>,
    /// After `failed` / `cancel`, the relay's close 1000 is expected.
    burning: bool,
    cancelling: bool,
    last_error: Option<(String, Option<u64>, Option<u64>)>,
    dirty: bool,
    out: Vec<Action>,
    jitter: Jitter,
    origin: u64,
    diary: Diary,
    latency: Latency,
    last_latency_emitted: Option<u64>,
    /// The relay's time, from round trips (docs/online-play.md §6).
    relay_clock: RelayClock,
    /// Frames and syncs (seq 0) sent on this connection whose receipt has not come: (game, seq).
    probes: BTreeMap<(u32, u64), Probe>,
    /// The latest receipts and what the estimate made of them (test log).
    clock_trace: VecDeque<ClockTrace>,
    reported: BTreeSet<Problem>,
    claims_noted: BTreeSet<(u32, u64)>,
    save_blocked_until: Option<u64>,
    /// When we owe the friend an acknowledgement, per game.
    ack_due: BTreeMap<u32, u64>,
    /// A ping is due if no receipt came by then.
    receipt_due: Option<u64>,
    /// When the friend's app was last heard (any frame), and whether the
    /// window was told it seems lost.
    last_heard: Option<u64>,
    friend_quiet: bool,
    attempts: u32,
    /// The join attempt in progress (1–3), from `joined` / `peer joining`.
    join_attempt: u8,
    /// The joiner's confirmation, if it came before its SPAKE2 message.
    early_confirm: Option<Vec<u8>>,
    /// Handshake frames of a join attempt not begun here yet (bounded).
    early_frames: Vec<(u8, Handshake)>,
    /// A creator that was confirmed and came back to a waiting room: the
    /// keys, kept in case the joiner returns with its seat ticket, and until when.
    confirmed: Option<([u8; 32], RoomKeys)>,
    confirmed_until: Option<u64>,
    /// Connections that never opened before the room was first reached:
    /// three, and the relay counts as unreachable.
    failed_connects: u32,
    ever_seated: bool,
    /// Hash checks of the friend's frames that arrived after a gap, made
    /// when they are delivered: (ack, hash, moves).
    pending_checks: BTreeMap<(u32, u64), (u64, [u8; 8], u16)>,
    /// When our last chat message was accepted (local ms): one a second.
    last_chat: Option<u64>,
    /// The relay said it understands `voice-*` (in its last `ticket` or `resumed`).
    relay_voice: bool,
    /// Chat's consent (chat.rs), and the view the window was last told.
    chat: Chat,
    chat_shown: Option<ChatView>,
    /// The friend's chat lines dropped since this session started (not open here).
    chat_dropped: u32,
    /// Online-test builds: the next move sent carries a wrong board fingerprint.
    #[cfg(feature = "online-test")]
    test_corrupt_board: bool,
}

impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("me", &self.me)
            .field("phase", &self.phase)
            .field("game", &self.game)
            .field("link", &self.link)
            .finish_non_exhaustive()
    }
}

fn sha256(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

impl Session {
    fn blank(
        me: Role,
        room: Room,
        app_version: &str,
        now: u64,
        seed: u64,
        codes: CodeSource,
    ) -> Session {
        Session {
            me,
            app_version: app_version.chars().take(32).collect(),
            my_name: None,
            phase: Phase::Waiting,
            code: None,
            codes,
            room,
            waiting_reason: WaitingReason::New,
            pake: None,
            my_pake: None,
            peer_pake: None,
            shared: None,
            keys: None,
            setup: None,
            code_ticket: None,
            code_expires: 0,
            seat_ticket: None,
            started_at: None,
            game: 1,
            logs: BTreeMap::new(),
            link: Link::Down,
            conn: 0,
            relay_time: None,
            seated_at: None,
            horizon_given: BTreeMap::new(),
            attempt: 0,
            reconnect_at: None,
            seated_since: None,
            rate_limited: false,
            protocol_closed_at: None,
            relay_errors: VecDeque::new(),
            friend_here: false,
            pacer: Pacer::new(now),
            resend_pacer: Pacer::with(now, RESEND_BURST, RESEND_RATE),
            outbox: VecDeque::new(),
            resend_queue: BTreeMap::new(),
            sync_at: None,
            soon_at: None,
            last_soon: 0,
            reply_from: None,
            ask_back: BTreeSet::new(),
            gap_flag: BTreeSet::new(),
            ack_owed: BTreeSet::new(),
            leave_by: None,
            burning: false,
            cancelling: false,
            last_error: None,
            dirty: false,
            out: Vec::new(),
            jitter: Jitter::new(seed),
            origin: now,
            diary: Diary::default(),
            latency: Latency::default(),
            last_latency_emitted: None,
            relay_clock: RelayClock::default(),
            probes: BTreeMap::new(),
            clock_trace: VecDeque::new(),
            reported: BTreeSet::new(),
            claims_noted: BTreeSet::new(),
            save_blocked_until: None,
            ack_due: BTreeMap::new(),
            receipt_due: None,
            last_heard: None,
            friend_quiet: false,
            attempts: 0,
            join_attempt: 1,
            early_confirm: None,
            early_frames: Vec::new(),
            confirmed: None,
            confirmed_until: None,
            failed_connects: 0,
            ever_seated: false,
            pending_checks: BTreeMap::new(),
            last_chat: None,
            relay_voice: false,
            chat: {
                // Chat ids need only be new (no key comes from them): from the
                // seed and the start time, so an app restarted from its file
                // never makes an id it made before.
                let mut ids = Jitter::new(seed ^ now.rotate_left(29) ^ 0xC4A7_1D5E);
                Chat::new(move || std::array::from_fn(|_| ids.between(0, 256) as u8))
            },
            chat_shown: None,
            chat_dropped: 0,
            #[cfg(feature = "online-test")]
            test_corrupt_board: false,
        }
    }

    /// A creator's session: makes a code and connects to `/create`.
    pub fn create(
        now: u64,
        setup: GameSetup,
        app_version: &str,
        seed: u64,
        mut codes: CodeSource,
    ) -> (Session, Vec<Action>) {
        let code = codes();
        let mut s = Session::blank(Role::Creator, code.room(), app_version, now, seed, codes);
        s.code = Some(code);
        s.setup = Some(setup);
        s.connect(now, Endpoint::Create);
        let actions = s.finish(now);
        (s, actions)
    }

    /// A joiner's session: connects to `/join` with the typed code.
    pub fn join(now: u64, code: GameCode, app_version: &str, seed: u64) -> (Session, Vec<Action>) {
        let codes: CodeSource = Box::new(move || code);
        let mut s = Session::blank(Role::Joiner, code.room(), app_version, now, seed, codes);
        s.code = Some(code);
        s.phase = Phase::Exchanging;
        let (pake, msg) = DefaultPake::start(Role::Joiner, &code.password());
        s.pake = Some(pake);
        s.my_pake = Some(msg);
        s.connect(now, Endpoint::Join);
        let actions = s.finish(now);
        (s, actions)
    }

    /// Back to a saved session after a restart: connects with its ticket.
    pub fn restore(
        now: u64,
        saved: &SavedSession,
        app_version: &str,
        seed: u64,
    ) -> Result<(Session, Vec<Action>), String> {
        if saved.format != FORMAT {
            return Err("format".into());
        }
        let room = Room::parse(&saved.room).ok_or("room")?;
        let shared: [u8; 32] = saved.shared_key.as_slice().try_into().map_err(|_| "key")?;
        let codes: CodeSource = Box::new(|| GameCode::new(0, 0).expect("0 is a valid code"));
        let mut s = Session::blank(saved.role, room, app_version, now, seed, codes);
        s.origin = saved.origin;
        s.diary = saved.diary.clone();
        s.shared = Some(shared);
        s.keys = Some(RoomKeys::derive(&shared, &room));
        s.setup = saved.setup;
        s.code_ticket = saved.code_ticket.clone();
        s.seat_ticket = saved.seat_ticket.clone();
        s.started_at = saved.started_at;
        s.game = saved.game.max(1);
        for l in &saved.logs {
            let log = GameLog::restore(l, saved.role).map_err(|e| e.0.to_owned())?;
            s.logs.insert(l.game, log);
        }
        if let Some(chat) = saved.chat {
            s.chat.restored(chat);
        }
        s.logs
            .entry(s.game)
            .or_insert_with(|| GameLog::new(s.game, saved.role));
        s.phase = match saved.phase {
            SavedPhase::Starting => Phase::Starting,
            SavedPhase::AwaitHello => Phase::AwaitHello,
            SavedPhase::Invited => Phase::Invited,
            SavedPhase::AwaitReady => Phase::AwaitReady,
            SavedPhase::Playing => Phase::Playing,
        };
        match s.phase {
            Phase::Playing => s.emit_started(),
            Phase::Invited => {
                if let Some(setup) = s.setup {
                    s.emit(OnlineEvent::Invitation {
                        setup,
                        you: s.color_in(1, &setup),
                    });
                }
            }
            _ => {}
        }
        // Before the logs: the window saves the game with each log, under the friend's name.
        if let Some(name) = s.friend_name() {
            s.emit(OnlineEvent::FriendName { name: Some(name) });
        }
        for game in s.logs.keys().copied().collect::<Vec<_>>() {
            if game <= s.game {
                s.emit_log(game);
            }
        }
        // Our Leave was saved (and maybe sent) before the app stopped: the
        // game goes on leaving, as `leave` does while the line is away; it
        // never comes back as a game whose friend was told it is over.
        if s.phase == Phase::Playing && s.has_left() {
            s.phase = Phase::Leaving;
            s.leave_by = Some(now + LEAVE_WAIT_RECONNECTING);
        }
        s.connect(now, Endpoint::Resume);
        let actions = s.finish(now);
        Ok((s, actions))
    }

    /// What `online_saved` shows for a saved session (none for a file whose
    /// room or key could not be restored either).
    pub fn summary(saved: &SavedSession) -> Option<SavedOnline> {
        let setup = saved.setup?;
        let game = saved.game.max(1);
        let room = Room::parse(&saved.room)?;
        let shared: [u8; 32] = saved.shared_key.as_slice().try_into().ok()?;
        let creator = setup.creator_color_in(game);
        Some(SavedOnline {
            role: saved.role,
            game,
            setup,
            you: match saved.role {
                Role::Creator => creator,
                Role::Joiner => creator.other(),
            },
            started_at: saved.started_at.unwrap_or(0),
            online_game_id: RoomKeys::derive(&shared, &room).online_game_id(game),
        })
    }

    pub fn role(&self) -> Role {
        self.me
    }

    pub fn diary(&self) -> &Diary {
        &self.diary
    }

    pub fn latency(&self) -> &Latency {
        &self.latency
    }

    /// The latest round trips to the relay, newest last (test log).
    pub fn clock_trace(&self) -> &VecDeque<ClockTrace> {
        &self.clock_trace
    }

    /// The relay-time estimate.
    pub fn relay_clock(&self) -> &RelayClock {
        &self.relay_clock
    }

    pub fn ended(&self) -> bool {
        self.phase == Phase::Ended
    }

    /// Leave was pressed: its connection goes first (the connection spacer).
    pub fn is_leaving(&self) -> bool {
        self.phase == Phase::Leaving
    }

    /// Leave was pressed in this game, also before a restart: only the friend
    /// is still being told, and the window has moved on.
    pub fn has_left(&self) -> bool {
        self.logs.get(&self.game).is_some_and(|log| {
            log.own
                .iter()
                .any(|e| e.message == Message::Game(OnlineMessage::Leave))
        })
    }

    /// The network is back (another game's connection just opened after
    /// openings that failed): a reconnect waiting out its backoff goes now.
    /// A wait after a 4429 is not shortened.
    pub fn network_back(&mut self, now: u64) -> Vec<Action> {
        if self.link == Link::Down
            && !self.rate_limited
            && self.reconnect_at.is_some_and(|t| t > now)
        {
            self.reconnect_at = Some(now);
        }
        self.handle(now, Input::Tick)
    }

    /// Whether this app holds a seat in a room with its friend (a game being
    /// played, or about to start), rather than a code still waiting: such a
    /// game reconnects first (the connection spacer).
    pub fn holds_seat(&self) -> bool {
        self.seat_ticket.is_some()
            || matches!(
                self.phase,
                Phase::Starting
                    | Phase::AwaitHello
                    | Phase::Invited
                    | Phase::AwaitReady
                    | Phase::Playing
                    | Phase::Leaving
            )
    }

    /// The room this session is in now (a creator's changes with a new code).
    pub fn room(&self) -> Room {
        self.room
    }

    /// The connection, as the summary says it.
    pub fn connection_label(&self) -> &'static str {
        match self.link {
            Link::Down if self.reconnect_at.is_some() => "reconnecting",
            Link::Down => "closed",
            Link::Connecting(_) => "connecting",
            Link::Open { seated: false, .. } => "opening",
            Link::Open { seated: true, .. } => "connected",
        }
    }

    /// The game (for tests and the runner).
    /// Tests: a game's log to change by hand (a modified app's).
    #[cfg(test)]
    pub fn logs_mut_for_tests(&mut self, game: u32) -> &mut GameLog {
        self.logs.get_mut(&game).expect("a game")
    }

    pub fn log(&self, game: u32) -> Option<&GameLog> {
        self.logs.get(&game)
    }

    pub fn current_game(&self) -> u32 {
        self.game
    }

    /// The window's view of game `game` (what the `log` event carries).
    pub fn view(&self, game: u32) -> Option<OnlineEvent> {
        let log = self.logs.get(&game)?;
        let entries = log
            .ordered()
            .into_iter()
            .map(|(mine, seq, stamp, delivered, message)| OnlineLogEntry {
                mine,
                seq,
                stamp,
                delivered,
                message,
            })
            .collect();
        Some(OnlineEvent::Log {
            game,
            entries,
            settled: log.settled(),
            horizon: self.horizon(game),
            friend_board: log.peer_board.map(|(plies, board)| BoardAt {
                plies: u32::from(plies),
                board: super::message::board_hex(&board),
            }),
        })
    }

    // ---------------------------------------------------------------------
    // Input
    // ---------------------------------------------------------------------

    pub fn handle(&mut self, now: u64, input: Input) -> Vec<Action> {
        if self.phase == Phase::Ended {
            return Vec::new();
        }
        match input {
            Input::Connected => self.on_connected(now),
            Input::Closed { code, no_pong } => self.on_closed(now, code, no_pong),
            Input::Binary(bytes) => self.on_binary(now, &bytes),
            Input::Text(text) => self.on_text(now, &text),
            Input::Tick => self.on_tick(now),
            Input::SaveFailed => {
                // Nothing after the failed save went out: try again in a
                // while, sending what waits then.
                self.dirty = true;
                self.save_blocked_until = Some(now + SAVE_RETRY);
                self.resend_all(ResendWhy::NoAck);
            }
        }
        self.finish(now)
    }

    /// The joiner pressed Join.
    pub fn accept(&mut self, now: u64) -> Result<Vec<Action>, String> {
        if self.phase != Phase::Invited {
            return Err("There is no invitation to accept.".into());
        }
        self.push_logged(now, Message::Ready)?;
        self.phase = Phase::Playing;
        self.note(now, DiaryEvent::GameStarted { game: 1 });
        self.emit_started();
        Ok(self.finish(now))
    }

    /// Sends a message of the current game.
    pub fn send(
        &mut self,
        now: u64,
        message: OnlineMessage,
    ) -> Result<(SentMessage, Vec<Action>), String> {
        if self.phase != Phase::Playing {
            return Err("No online game is running.".into());
        }
        message.check().map_err(|e| e.to_string())?;
        if message == OnlineMessage::Leave {
            return Err("Leave the game with online_leave.".into());
        }
        if message.is_chat() {
            self.chat_refresh(now);
            if !self.chat.lines_open() {
                return Err("Chat is not open. Invite your friend to chat first.".into());
            }
        }
        let log = self.logs.get(&self.game).ok_or("no game")?;
        if message == OnlineMessage::RematchAccept && !log.peer_offered_rematch() {
            return Err("Your friend has not offered a rematch.".into());
        }
        if log.unacked_count() >= MAX_PENDING {
            return Err(format!(
                "{MAX_PENDING} of your messages are still waiting for your friend's app. Try again when it is back."
            ));
        }
        if message.is_chat() {
            // One a second; a clock that went back never blocks.
            if self
                .last_chat
                .is_some_and(|t| now >= t && now < t + CHAT_GAP)
            {
                return Err("Wait a second between chat messages.".into());
            }
            if log.unacked_count() >= MAX_PENDING_CHAT {
                return Err(
                    "Your last messages have not reached your friend's app yet. Try again when it is back."
                        .into(),
                );
            }
        }
        let game = self.game;
        if message == OnlineMessage::FlagClaim {
            // Not logged (online-testing.md, 3): a sync that asks for fresh
            // stamps, so the horizon moves past the deadline.
            self.ask_back.insert(game);
            self.queue(Out::Sync { game });
            self.note(
                now,
                DiaryEvent::Claim {
                    game,
                    seq: 0,
                    confirmed: false,
                },
            );
            return Ok((SentMessage { game, seq: 0 }, self.finish(now)));
        }
        #[cfg(feature = "online-test")]
        let message = self.test_corrupted(message);
        let seq = self.push_logged(now, Message::Game(message.clone()))?;
        if message.is_chat() {
            self.last_chat = Some(now);
        }
        if matches!(message, OnlineMessage::BoardMismatch { .. }) {
            // Our window found the boards differ: we want to hear of it.
            self.report(now, Problem::BoardMismatch);
        }
        if message == OnlineMessage::RematchAccept {
            self.check_rematch(now);
        }
        self.emit_log(game);
        Ok((SentMessage { game, seq }, self.finish(now)))
    }

    // ---------------------------------------------------------------------
    // Calls (call.rs; docs/voice-channel-plan.md)
    // ---------------------------------------------------------------------

    /// What the call machine needs to know about the room now.
    pub fn call_link(&self, now: u64) -> CallLink {
        let friend_calls = self.logs.get(&1).and_then(|l| {
            l.peer.iter().find_map(|e| match &e.message {
                Message::Hello(h) => Some(super::message::supports_calls(&h.app_version)),
                _ => None,
            })
        });
        CallLink {
            playing: self.phase == Phase::Playing,
            seated: self.is_seated() && self.seat_ticket.is_some(),
            relay_voice: self.relay_voice,
            friend_calls,
            friend_here: self.friend_here,
            relay_now: self
                .relay_clock
                .offset()
                .map(|offset| (now as i64 + offset).max(0) as u64),
        }
    }

    /// Sends a call message to the friend (sequenced and resent like chat;
    /// not part of the game).
    pub fn send_call(&mut self, now: u64, message: CallMessage) -> Result<Vec<Action>, String> {
        if self.phase != Phase::Playing {
            return Err("No online game is running.".into());
        }
        let log = self.logs.get(&self.game).ok_or("no game")?;
        if log.unacked_count() >= MAX_PENDING_CALL {
            return Err(
                "Your last messages have not reached your friend's app yet. Try again when it is back."
                    .into(),
            );
        }
        self.push_logged(now, Message::Call(message))?;
        Ok(self.finish(now))
    }

    // ---------------------------------------------------------------------
    // Chat's consent (chat.rs)
    // ---------------------------------------------------------------------

    /// What chat needs to know about the room now. Chat asks first only when
    /// both hellos say so: a friend's app without the mark (0.6.0) cannot
    /// take an invitation, and one whose own version is too long to carry the
    /// mark looks like such an app to its friend, so it must behave as one.
    pub fn chat_link(&self, now: u64) -> ChatLink {
        use super::message::{asks_before_chat, hello_version};
        let we_ask = asks_before_chat(&hello_version(&self.app_version));
        let friend_asks = self.logs.get(&1).and_then(|l| {
            l.peer.iter().find_map(|e| match &e.message {
                Message::Hello(h) => Some(we_ask && asks_before_chat(&h.app_version)),
                _ => None,
            })
        });
        ChatLink {
            playing: self.phase == Phase::Playing,
            friend_asks,
            relay_now: self
                .relay_clock
                .offset()
                .map(|offset| (now as i64 + offset).max(0) as u64),
        }
    }

    // ---------------------------------------------------------------------
    // Names (message.rs, "Names")
    // ---------------------------------------------------------------------

    /// This player's name changed, or is first known (`None`: none): the
    /// friend gets it if its app takes names.
    pub fn set_my_name(&mut self, now: u64, name: Option<&str>) -> Vec<Action> {
        self.my_name = name.and_then(super::message::clean_name);
        if self.phase == Phase::Ended {
            return Vec::new();
        }
        self.send_name(now);
        self.finish(now)
    }

    /// The friend's name: the latest it sent, cleaned as both apps show it
    /// (an empty one takes a name back).
    pub fn friend_name(&self) -> Option<String> {
        self.logs
            .values()
            .rev()
            .find_map(|log| {
                log.peer.iter().rev().find_map(|e| match &e.message {
                    Message::Name(name) => Some(name.as_str()),
                    _ => None,
                })
            })
            .and_then(super::message::clean_name)
    }

    /// Sends this player's name when both hellos say their apps take names
    /// (after our own hello, always the first message) and it is not the one
    /// sent last; an empty name takes one sent before back. Never to an older
    /// app: it would end the game on a type it does not know.
    fn send_name(&mut self, now: u64) {
        use super::message::{hello_version, takes_names};
        if matches!(self.phase, Phase::Ended | Phase::Leaving)
            || !takes_names(&hello_version(&self.app_version))
        {
            return;
        }
        let Some(first) = self.logs.get(&1) else {
            return;
        };
        let said_hello = first
            .own
            .iter()
            .any(|e| matches!(e.message, Message::Hello(_)));
        let friend_takes = first
            .peer
            .iter()
            .any(|e| matches!(&e.message, Message::Hello(h) if takes_names(&h.app_version)));
        if !said_hello || !friend_takes {
            return;
        }
        let name = self.my_name.clone().unwrap_or_default();
        let sent = self
            .logs
            .values()
            .rev()
            .find_map(|log| {
                log.own.iter().rev().find_map(|e| match &e.message {
                    Message::Name(n) => Some(n.as_str()),
                    _ => None,
                })
            })
            .unwrap_or("");
        if sent != name {
            let _ = self.push_logged(now, Message::Name(name));
        }
    }

    /// Online-test builds only (never in a release: scripts/check-no-test-hooks.mjs):
    /// the next move this app sends carries a wrong board fingerprint, as a
    /// modified or broken app's would, so the real-app tests see the game stop.
    #[cfg(feature = "online-test")]
    pub fn test_corrupt_next_board(&mut self) {
        self.test_corrupt_board = true;
    }

    #[cfg(feature = "online-test")]
    fn test_corrupted(&mut self, message: OnlineMessage) -> OnlineMessage {
        match message {
            OnlineMessage::Move {
                ply,
                uci,
                think_ms,
                board,
            } if self.test_corrupt_board => {
                self.test_corrupt_board = false;
                let mut bytes = super::message::board_from_hex(&board).unwrap_or_default();
                bytes[0] ^= 0x01;
                OnlineMessage::Move {
                    ply,
                    uci,
                    think_ms,
                    board: super::message::board_hex(&bytes),
                }
            }
            other => other,
        }
    }

    /// Chat's consent machine, for tests.
    pub fn chat(&self) -> &Chat {
        &self.chat
    }

    /// How many of the friend's chat lines were dropped (chat not open here) since this session started.
    pub fn chat_dropped(&self) -> u32 {
        self.chat_dropped
    }

    /// A press on the chat's header (Invite to chat, Accept, Decline, Cancel,
    /// End chat, close the notice). A press that does not fit, or that would
    /// send while too many of our messages wait, changes nothing.
    pub fn chat_press(&mut self, now: u64, action: ChatAction) -> Result<Vec<Action>, String> {
        if self.phase != Phase::Playing {
            return Err("No online game is running.".into());
        }
        if self.chat.press_sends(action) && !self.chat_room() {
            return Err(
                "Your last messages have not reached your friend's app yet. Try again when it is back."
                    .into(),
            );
        }
        self.chat_feed(now, ChatInput::Press(action))?;
        Ok(self.finish(now))
    }

    /// Whether one more chat signal fits among our waiting frames.
    fn chat_room(&self) -> bool {
        self.logs
            .get(&self.game)
            .is_some_and(|l| l.unacked_count() < MAX_PENDING_CALL)
    }

    /// Gives chat the room's state, then `input`; sends what it says and
    /// tells the window when its view changed.
    fn chat_feed(&mut self, now: u64, input: ChatInput) -> Result<(), String> {
        let before = self.chat.state();
        let link = self.chat_link(now);
        self.chat.handle(now, ChatInput::Link(link))?;
        let result = self.chat.handle(now, input);
        for signal in result.as_ref().cloned().unwrap_or_default() {
            let sent = self.phase == Phase::Playing
                && self.chat_room()
                && self.push_logged(now, Message::ChatSignal(signal)).is_ok();
            if !sent {
                self.chat.handle(now, ChatInput::SendFailed)?;
            }
        }
        if self.chat.state() != before {
            self.dirty = true;
        }
        self.chat_emit();
        result.map(|_| ())
    }

    /// Chat with the room as it is now (the game started or ended, the
    /// friend's hello came).
    fn chat_refresh(&mut self, now: u64) {
        let _ = self.chat_feed(now, ChatInput::Tick);
    }

    fn chat_emit(&mut self) {
        let view = self.chat.view();
        if self.chat_shown != Some(view) {
            self.chat_shown = Some(view);
            self.emit(OnlineEvent::Chat { chat: view });
        }
    }

    /// Sends a `voice-*` message to the relay, if seated (one dropped while
    /// the connection is down is not resent: the call machine times out).
    pub fn send_voice(&mut self, now: u64, control: ControlOut) -> Vec<Action> {
        if self.is_seated() && self.seat_ticket.is_some() && self.relay_voice {
            self.queue(Out::Text(control.to_json()));
        }
        self.finish(now)
    }

    /// The SFrame base keys of call `call`: (ours, the friend's).
    pub fn voice_keys(&self, call: &[u8; 16]) -> Option<([u8; 32], [u8; 32])> {
        let keys = self.keys.as_ref()?;
        Some((
            keys.voice_key(call, self.me),
            keys.voice_key(call, self.me.other()),
        ))
    }

    /// Leaves the room, whatever its state.
    pub fn leave(&mut self, now: u64) -> Vec<Action> {
        match self.phase {
            Phase::Ended | Phase::Leaving => {}
            Phase::Waiting | Phase::Exchanging if self.me == Role::Creator => {
                if matches!(self.link, Link::Open { seated: true, .. }) {
                    self.cancelling = true;
                    self.queue(Out::Text(ControlOut::Cancel.to_json()));
                    self.phase = Phase::Leaving;
                    self.leave_by = Some(now + LEAVE_WAIT);
                } else {
                    self.end(now, OnlineEnd::Left);
                }
            }
            Phase::Waiting | Phase::Exchanging => self.end(now, OnlineEnd::Left),
            _ => {
                // Sent now, or when the connection is back within the wait.
                let sealed = self.keys.is_some() && self.seat_ticket.is_some();
                if sealed
                    && self
                        .push_logged(now, Message::Game(OnlineMessage::Leave))
                        .is_ok()
                {
                    self.phase = Phase::Leaving;
                    if self.is_seated() {
                        self.leave_by = Some(now + LEAVE_WAIT);
                    } else {
                        // The line is away: back at once (no backoff), and
                        // long enough to reach the relay through the spacer;
                        // after a 4429, once its wait is over (going now would
                        // only be refused again).
                        let refused = self.reconnect_at.filter(|_| self.rate_limited);
                        self.leave_by = Some(refused.unwrap_or(now) + LEAVE_WAIT_RECONNECTING);
                        // Saved now, not when the line is back: a Leave the
                        // app closed (or failed) on goes on from the file.
                        if let Some(snapshot) = self.snapshot() {
                            self.out.push(Action::Save(Box::new(snapshot)));
                        }
                        if self.link == Link::Down && refused.is_none() {
                            self.reconnect(now);
                        }
                    }
                } else {
                    self.end(now, OnlineEnd::Left);
                }
            }
        }
        self.finish(now)
    }

    // ---------------------------------------------------------------------
    // Connections
    // ---------------------------------------------------------------------

    fn connect(&mut self, now: u64, endpoint: Endpoint) {
        self.link = Link::Connecting(endpoint);
        self.reconnect_at = None;
        self.note(now, DiaryEvent::Connecting { endpoint });
        self.out.push(Action::Connect {
            endpoint,
            room: self.room,
        });
        self.emit(OnlineEvent::Connection {
            state: ConnectionState::Connecting,
            retry_at: None,
            latency_ms: self.latency.recent(),
        });
    }

    fn on_connected(&mut self, now: u64) {
        let Link::Connecting(endpoint) = self.link else {
            return;
        };
        self.conn += 1;
        self.relay_time = None;
        self.seated_at = None;
        // Receipts come on the connection a frame went out on.
        self.probes.clear();
        self.link = Link::Open {
            endpoint,
            seated: false,
        };
        // The relay's bucket is per connection; resends stay at 4 a second
        // across reconnects.
        self.pacer = Pacer::new(now);
        self.outbox.clear();
        self.resend_queue.clear();
        self.receipt_due = None;
        self.note(now, DiaryEvent::Connected);
        if endpoint == Endpoint::Resume {
            let Some(ticket) = self
                .seat_ticket
                .clone()
                .or_else(|| self.code_ticket.clone())
            else {
                self.end(now, OnlineEnd::CannotResume);
                return;
            };
            let floor = self
                .logs
                .values()
                .filter_map(GameLog::best_floor)
                .max_by_key(|(t, _, _)| *t)
                .map(|(_, receipt, hash)| relay::floor_text(&receipt, &hash));
            // The first message: straight out, before anything queued.
            if self.pacer.take(now) {
                self.out.push(Action::SendText(
                    ControlOut::Resume { ticket, floor }.to_json(),
                ));
            }
        }
    }

    fn seated(&mut self, now: u64, resumed: bool, relay_now: u64) {
        if let Link::Open { endpoint, .. } = self.link {
            self.link = Link::Open {
                endpoint,
                seated: true,
            };
            self.seated_at = Some(relay_now);
        }
        self.seated_since = Some(now);
        self.ever_seated = true;
        // Leaving: the line is back, so the usual wait for the acknowledgement.
        if self.phase == Phase::Leaving {
            self.leave_by = self.leave_by.map(|t| t.min(now + LEAVE_WAIT));
        }
        self.note(now, DiaryEvent::Seated { resumed });
        self.emit(OnlineEvent::Connection {
            state: ConnectionState::Connected,
            retry_at: None,
            latency_ms: self.latency.recent(),
        });
    }

    fn on_closed(&mut self, now: u64, code: Option<u16>, no_pong: bool) {
        if matches!(self.link, Link::Down) {
            return;
        }
        let never_opened = matches!(self.link, Link::Connecting(_)) && code.is_none();
        self.link = Link::Down;
        // A connection that stayed up: the backoff starts again from its first step.
        if self
            .seated_since
            .take()
            .is_some_and(|t| now >= t + STABLE_LINK)
        {
            self.attempt = 0;
        }
        self.outbox.clear();
        self.resend_queue.clear();
        self.receipt_due = None;
        self.note(now, DiaryEvent::Dropped { code, no_pong });
        let closed = Closed::from_code(code);
        let opens = self.last_error.take();
        if self.phase == Phase::Leaving {
            // A line that failed before the friend was told tries again (at
            // the backoff; after a 4429, once its minute is over, which the
            // leave waits out too) until the leave's deadline. The creator's
            // cancel, a closed room and a passed deadline end it here.
            let again = !self.cancelling
                && self.leave_by.is_some_and(|t| now < t)
                && matches!(
                    closed,
                    Closed::Lost | Closed::Timeout | Closed::RelayError | Closed::RateLimited
                );
            if !again {
                return self.end(now, OnlineEnd::Left);
            }
            if closed == Closed::RateLimited {
                self.schedule_after_rate_limit(now);
                let after = self.reconnect_at.map(|t| t + LEAVE_WAIT_RECONNECTING);
                self.leave_by = self.leave_by.max(after);
            } else {
                self.schedule_reconnect(now);
            }
            return;
        }
        // Create or Join that never reached the relay: try three times.
        if never_opened && !self.ever_seated && self.seat_ticket.is_none() {
            self.failed_connects += 1;
            if self.failed_connects >= 3 {
                return self.end(now, OnlineEnd::Unreachable);
            }
            return self.schedule_reconnect(now);
        }
        // Answers that end things the same way in every phase.
        match closed {
            Closed::Replaced => return self.end(now, OnlineEnd::Replaced),
            Closed::Version => return self.end(now, OnlineEnd::UpdateNeeded),
            Closed::Full => {
                let (opens_at, at) = opens
                    .map(|(_, opens_at, at)| (opens_at.unwrap_or(0), at.unwrap_or(0)))
                    .unwrap_or((0, 0));
                return self.end(now, OnlineEnd::Full { opens_at, now: at });
            }
            _ => {}
        }
        let in_room = self.seat_ticket.is_some()
            || matches!(
                self.phase,
                Phase::AwaitHello | Phase::Invited | Phase::AwaitReady | Phase::Playing
            );
        if in_room {
            match closed {
                Closed::Lost | Closed::Timeout | Closed::Done => self.schedule_reconnect(now),
                Closed::RateLimited => self.schedule_after_rate_limit(now),
                Closed::RelayError => {
                    self.report(now, Problem::RelayError);
                    if self.relay_error_again(now) {
                        // The relay keeps failing: stop, the game kept to return to.
                        self.end(now, OnlineEnd::RelayError);
                    } else {
                        self.schedule_reconnect(now);
                    }
                }
                Closed::Protocol if self.first_protocol_close(now) => {
                    // Once: resume; a second time ends the game (and is reported).
                    self.schedule_reconnect(now);
                }
                Closed::Expired if self.seat_ticket.is_some() => {
                    self.end(now, OnlineEnd::RoomExpired)
                }
                Closed::Expired | Closed::BadTicket | Closed::InUse => {
                    // A saved seat may have expired while the app was closed.
                    // Once seated in this run, a rejected ticket is unexpected.
                    if closed == Closed::BadTicket
                        && (self.ever_seated || self.seat_ticket.is_none())
                    {
                        self.report(now, Problem::UnexpectedClose);
                    }
                    if self.seat_ticket.is_none() && self.me == Role::Joiner {
                        self.end(now, OnlineEnd::ConnectionLost)
                    } else if self.seat_ticket.is_none() {
                        self.end(now, OnlineEnd::CodeExpired)
                    } else {
                        self.end(now, OnlineEnd::CannotResume)
                    }
                }
                _ => {
                    self.report(now, Problem::UnexpectedClose);
                    self.end(
                        now,
                        OnlineEnd::ProtocolError {
                            detail: format!(
                                "the relay closed the connection ({})",
                                code.unwrap_or(0)
                            ),
                        },
                    );
                }
            }
            return;
        }
        match self.me {
            Role::Joiner => {
                // Our confirmation went out: the creator may have started the
                // game, and the code ticket takes the seat if it did. Its own
                // confirmation may have been lost with the connection; then the
                // first frame of its that opens with our keys confirms it (only
                // the right code gives those keys).
                if self.phase == Phase::Exchanging && self.keys.is_some() {
                    self.phase = Phase::Starting;
                }
                let starting = self.phase == Phase::Starting && self.code_ticket.is_some();
                if starting && matches!(closed, Closed::Lost | Closed::Timeout) {
                    return self.schedule_reconnect(now);
                }
                // Confirmed and holding the code's ticket: the creator may
                // have started the game, so a 4429 waits rather than ends it.
                if starting && closed == Closed::RateLimited {
                    return self.schedule_after_rate_limit(now);
                }
                let reason = match closed {
                    Closed::WrongCode => OnlineEnd::WrongCode,
                    Closed::CreatorAway => OnlineEnd::CreatorAway,
                    Closed::Expired | Closed::BadTicket | Closed::InUse if starting => {
                        OnlineEnd::ConnectionLost
                    }
                    Closed::NotFound | Closed::Expired => OnlineEnd::NotFound,
                    Closed::Busy => OnlineEnd::Busy,
                    Closed::Started => OnlineEnd::AlreadyStarted,
                    Closed::RateLimited => OnlineEnd::RateLimited,
                    Closed::RelayError => {
                        self.report(now, Problem::RelayError);
                        OnlineEnd::RelayError
                    }
                    Closed::Protocol | Closed::BadTicket | Closed::InUse => {
                        self.report(now, Problem::UnexpectedClose);
                        OnlineEnd::ProtocolError {
                            detail: format!(
                                "the relay closed the connection ({})",
                                code.unwrap_or(0)
                            ),
                        }
                    }
                    _ => OnlineEnd::ConnectionLost,
                };
                self.end(now, reason);
            }
            Role::Creator => {
                if self.cancelling {
                    return self.end(now, OnlineEnd::Left);
                }
                match closed {
                    // After `failed`: the code is burned; a new one.
                    Closed::Done if self.burning => {
                        self.burning = false;
                        self.new_code(now, WaitingReason::WrongCode);
                    }
                    // The room is taken (create), or another session holds it.
                    Closed::InUse => self.new_code(now, self.waiting_reason),
                    // A handshake frame that crossed the joiner's leaving:
                    // back to the waiting room with the code ticket, once.
                    Closed::Protocol
                        if self.code_ticket.is_some() && self.first_protocol_close(now) =>
                    {
                        self.reset_exchange();
                        self.phase = Phase::Waiting;
                        self.waiting_reason = WaitingReason::FriendLeft;
                        self.schedule_reconnect(now);
                    }
                    Closed::Expired => self.end(now, OnlineEnd::CodeExpired),
                    // The code keeps waiting (its 30 minutes are the relay's to end).
                    Closed::RateLimited => {
                        if self.phase == Phase::Exchanging {
                            self.reset_exchange();
                            self.phase = Phase::Waiting;
                            self.waiting_reason = WaitingReason::FriendLeft;
                        }
                        self.schedule_after_rate_limit(now);
                    }
                    Closed::RelayError => {
                        self.report(now, Problem::RelayError);
                        self.end(now, OnlineEnd::RelayError)
                    }
                    Closed::Protocol
                    | Closed::BadTicket
                    | Closed::WrongCode
                    | Closed::CreatorAway
                    | Closed::NotFound
                    | Closed::Busy
                    | Closed::Started => {
                        self.report(now, Problem::UnexpectedClose);
                        self.end(
                            now,
                            OnlineEnd::ProtocolError {
                                detail: format!(
                                    "the relay closed the connection ({})",
                                    code.unwrap_or(0)
                                ),
                            },
                        )
                    }
                    // Lost while waiting (or during a join): back to the room
                    // with the code ticket; a join in progress is lost.
                    _ => {
                        if self.phase == Phase::Exchanging {
                            self.reset_exchange();
                            self.phase = Phase::Waiting;
                            self.waiting_reason = WaitingReason::FriendLeft;
                        }
                        // Without a code ticket (never got in) the same code is
                        // tried again on /create; with one, /resume.
                        self.schedule_reconnect(now);
                    }
                }
            }
        }
    }

    /// Whether this 4400 is the first within 10 minutes (then: resume).
    fn first_protocol_close(&mut self, now: u64) -> bool {
        let first = self
            .protocol_closed_at
            .is_none_or(|t| now.saturating_sub(t) >= 600_000);
        self.protocol_closed_at = Some(now);
        first
    }

    /// Notes a 4500 close; whether it is the [`RELAY_ERRORS_MAX`]th within
    /// [`RELAY_ERROR_WINDOW`] (then the game ends).
    fn relay_error_again(&mut self, now: u64) -> bool {
        while self
            .relay_errors
            .front()
            .is_some_and(|t| now.saturating_sub(*t) >= RELAY_ERROR_WINDOW)
        {
            self.relay_errors.pop_front();
        }
        self.relay_errors.push_back(now);
        self.relay_errors.len() >= RELAY_ERRORS_MAX
    }

    fn schedule_reconnect(&mut self, now: u64) {
        let base = BACKOFF
            .get(self.attempt as usize)
            .copied()
            .unwrap_or(BACKOFF_LAST);
        let wait = base * self.jitter.between(80, 121) / 100;
        self.rate_limited = false;
        self.retry_in(now, wait);
    }

    /// After a 4429: the next try in 60–70 s (R4), whatever the backoff says.
    fn schedule_after_rate_limit(&mut self, now: u64) {
        let wait = RATE_LIMITED_WAIT + self.jitter.between(0, RATE_LIMITED_JITTER + 1);
        self.rate_limited = true;
        self.retry_in(now, wait);
    }

    /// The next try, `wait` ms from now: noted and shown.
    fn retry_in(&mut self, now: u64, wait: u64) {
        self.attempt += 1;
        self.reconnect_at = Some(now + wait);
        self.note(
            now,
            DiaryEvent::Reconnect {
                attempt: self.attempt,
                backoff_ms: wait,
            },
        );
        self.emit(OnlineEvent::Connection {
            state: ConnectionState::Reconnecting,
            retry_at: Some(now + wait),
            latency_ms: self.latency.recent(),
        });
    }

    fn reconnect(&mut self, now: u64) {
        let endpoint = if self.seat_ticket.is_some() || self.code_ticket.is_some() {
            Endpoint::Resume
        } else if self.me == Role::Creator {
            Endpoint::Create
        } else {
            Endpoint::Join
        };
        self.connect(now, endpoint);
    }

    fn new_code(&mut self, now: u64, reason: WaitingReason) {
        self.attempts = 0;
        let code = (self.codes)();
        self.code = Some(code);
        self.room = code.room();
        self.code_ticket = None;
        self.reset_exchange();
        self.phase = Phase::Waiting;
        self.waiting_reason = reason;
        self.connect(now, Endpoint::Create);
    }

    fn reset_exchange(&mut self) {
        self.early_confirm = None;
        self.pake = None;
        self.my_pake = None;
        self.peer_pake = None;
        self.shared = None;
        self.keys = None;
    }

    // ---------------------------------------------------------------------
    // Relay messages
    // ---------------------------------------------------------------------

    fn on_text(&mut self, now: u64, text: &str) {
        let Some(control) = relay::read_control(text) else {
            return;
        };
        match control {
            ControlIn::Created {
                ticket,
                expires,
                now: t,
            } => {
                self.saw_relay_time(t);
                if self.me != Role::Creator {
                    return;
                }
                self.code_ticket = Some(ticket);
                self.code_expires = expires;
                self.seated(now, false, t);
                self.emit_waiting();
            }
            ControlIn::Joined {
                ticket,
                now: t,
                attempt,
                ..
            } => {
                self.saw_relay_time(t);
                if self.me != Role::Joiner || self.phase != Phase::Exchanging {
                    return;
                }
                self.code_ticket = Some(ticket);
                self.join_attempt = attempt.unwrap_or(1);
                self.seated(now, false, t);
                if let Some(msg) = self.my_pake.clone() {
                    let f = frame::handshake(self.me, self.join_attempt, &Handshake::Pake(msg));
                    self.queue(Out::Bytes(f));
                }
                self.replay_early_frames(now);
            }
            ControlIn::Peer {
                state,
                now: t,
                attempt,
                ..
            } => {
                self.saw_relay_time(t);
                if state == PeerState::Joining && self.me == Role::Creator {
                    if self.phase != Phase::Waiting {
                        // A new attempt while an old one seemed to go on.
                        self.reset_exchange();
                        self.phase = Phase::Waiting;
                    }
                    self.join_attempt = attempt.unwrap_or(1);
                    self.confirmed = None;
                    self.confirmed_until = None;
                }
                self.on_peer(now, state);
                self.replay_early_frames(now);
            }
            ControlIn::Ticket {
                ticket,
                started,
                now: t,
                voice,
                ..
            } => {
                self.saw_relay_time(t);
                self.relay_voice = voice;
                self.seat_ticket = Some(ticket);
                self.started_at = Some(started);
                // The game started: the code is spent (and never saved).
                self.code = None;
                self.dirty = true;
                // A creator back in a waiting room after a restart: its
                // joiner came back, and the game is on after all.
                if let Some((shared, keys)) = self.confirmed.take() {
                    self.shared = Some(shared);
                    self.keys = Some(keys);
                    self.phase = Phase::Starting;
                    self.confirmed_until = None;
                }
                self.after_ticket(now);
            }
            ControlIn::Receipt {
                game,
                seq,
                stamp,
                peer,
                receipt,
            } => {
                self.saw_relay_time(stamp);
                self.on_receipt(now, game, seq, stamp, peer == PeerState::Here, &receipt);
                self.set_friend(now, peer == PeerState::Here);
            }
            ControlIn::Resumed {
                state,
                peer,
                now: t,
                voice,
                ..
            } => {
                self.saw_relay_time(t);
                self.relay_voice = voice;
                self.seated(now, true, t);
                if state == RoomState::Waiting {
                    if self.me == Role::Creator && self.seat_ticket.is_none() {
                        // Confirmed already: the game may have started before
                        // a relay restart, and the joiner's seat ticket brings
                        // our `ticket` (contract §5.4.3). Keep the keys for that.
                        if self.phase == Phase::Starting && self.shared.is_some() {
                            self.confirmed = self.shared.zip(self.keys.clone());
                            self.confirmed_until = Some(now + CONFIRMED_WAIT);
                        }
                        if self.code.is_none() {
                            // Restored after a restart: the code was never
                            // saved, so only the joiner's return can help.
                            if self.confirmed.is_none() {
                                return self.end(now, OnlineEnd::CodeExpired);
                            }
                            self.phase = Phase::Starting;
                            return;
                        }
                        // The join did not start a game (as far as we know): wait again.
                        if self.phase != Phase::Waiting {
                            self.waiting_reason = WaitingReason::FriendLeft;
                        }
                        self.reset_exchange();
                        self.phase = Phase::Waiting;
                        self.emit_waiting();
                    }
                    return;
                }
                self.set_friend(now, peer == PeerState::Here);
                self.after_ticket(now);
                self.resend_all(ResendWhy::Reconnect);
                let games: Vec<u32> = self.logs.keys().copied().collect();
                for game in games {
                    self.ask_back.insert(game);
                    self.queue(Out::Sync { game });
                }
            }
            ControlIn::Error {
                code,
                now: t,
                opens_at,
                game,
                seq,
                ..
            } => {
                if let Some(t) = t {
                    self.saw_relay_time(t);
                }
                if code == "rate" {
                    self.note(now, DiaryEvent::RateError { game, seq });
                    if let (Some(game), Some(seq)) = (game, seq)
                        && seq > 0
                    {
                        // The relay dropped that copy: it reached nobody.
                        if let Some(e) = self.logs.get_mut(&game).and_then(|l| l.own_mut(seq)) {
                            e.undelivered = true;
                        }
                        self.resend_queue.insert((game, seq), ResendWhy::Rate);
                    }
                    return;
                }
                // Act on the error itself (contract §7): the close follows
                // at once, but the socket's end may come seconds later.
                let close = Closed::from_error(&code).and_then(Closed::code);
                self.last_error = Some((code, opens_at, t));
                if let Some(close) = close {
                    self.out.push(Action::Disconnect { for_good: false });
                    self.on_closed(now, Some(close), false);
                }
            }
            ControlIn::VoiceReady { .. }
            | ControlIn::VoiceAnswer { .. }
            | ControlIn::VoiceOffer { .. }
            | ControlIn::VoicePeer { .. }
            | ControlIn::VoiceUnavailable { .. }
            | ControlIn::VoiceClosed { .. } => {
                // Only for a seat in a game; the call machine checks the call.
                if self.seat_ticket.is_some()
                    && let Some(v) = super::call::voice_in(&control)
                {
                    self.out.push(Action::Voice(v));
                }
            }
        }
    }

    /// Confirmed and seated: say hello (once).
    fn after_ticket(&mut self, now: u64) {
        if self.phase != Phase::Starting || self.seat_ticket.is_none() || self.keys.is_none() {
            return;
        }
        let me = self.me;
        let said = self
            .logs
            .entry(1)
            .or_insert_with(|| GameLog::new(1, me))
            .own
            .iter()
            .any(|e| matches!(e.message, Message::Hello(_)));
        let hello = Message::Hello(Hello {
            protocol: PROTOCOL_VERSION,
            rules: super::message::RULES_VERSION,
            app_version: super::message::hello_version(&self.app_version),
            setup: if self.me == Role::Creator {
                self.setup
            } else {
                None
            },
        });
        if said || self.push_logged(now, hello).is_ok() {
            self.phase = match self.me {
                Role::Creator => Phase::AwaitReady,
                Role::Joiner => Phase::AwaitHello,
            };
            // The friend's hello may have come first: our name follows ours.
            self.send_name(now);
            // The creator's hello may have come first.
            if self.me == Role::Joiner {
                let setup = self.logs[&1].peer.iter().find_map(|e| match &e.message {
                    Message::Hello(h) => h.setup,
                    _ => None,
                });
                if let Some(setup) = setup {
                    self.setup = Some(setup);
                    self.phase = Phase::Invited;
                    self.emit(OnlineEvent::Invitation {
                        setup,
                        you: self.color_in(1, &setup),
                    });
                }
            }
        }
    }

    fn replay_early_frames(&mut self, now: u64) {
        let attempt = self.join_attempt;
        let frames = std::mem::take(&mut self.early_frames);
        for (a, step) in frames {
            if a == attempt {
                self.on_handshake(now, step);
            } else if a > attempt {
                self.early_frames.push((a, step));
            }
        }
    }

    fn on_peer(&mut self, now: u64, state: PeerState) {
        match state {
            PeerState::Joining if self.me == Role::Creator && self.phase == Phase::Waiting => {
                // Counted here too, so a relay restart cannot give a fourth guess.
                self.attempts += 1;
                if self.attempts > MAX_ATTEMPTS {
                    return self.burn();
                }
                self.phase = Phase::Exchanging;
                self.start_creator_pake();
                self.emit(OnlineEvent::Joining);
            }
            PeerState::Left if self.me == Role::Creator => {
                if matches!(self.phase, Phase::Exchanging | Phase::Starting)
                    && self.seat_ticket.is_none()
                {
                    self.reset_exchange();
                    self.phase = Phase::Waiting;
                    self.waiting_reason = WaitingReason::FriendLeft;
                    self.emit_waiting();
                }
            }
            PeerState::Here => self.set_friend(now, true),
            PeerState::Away => self.set_friend(now, false),
            _ => {}
        }
    }

    fn set_friend(&mut self, now: u64, here: bool) {
        if self.seat_ticket.is_none() || here == self.friend_here {
            return;
        }
        self.friend_here = here;
        self.note(now, DiaryEvent::Friend { here });
        self.last_heard = Some(now);
        self.friend_quiet = false;
        self.emit(OnlineEvent::Friend {
            here,
            lost: false,
            since: now,
        });
        if here {
            self.resend_all(ResendWhy::FriendBack);
        }
    }

    fn saw_relay_time(&mut self, t: u64) {
        if matches!(self.link, Link::Open { .. }) {
            self.relay_time = Some(self.relay_time.map_or(t, |r| r.max(t)));
        }
    }

    fn start_creator_pake(&mut self) {
        let Some(code) = self.code else { return };
        if self.pake.is_some() || self.shared.is_some() {
            return;
        }
        let (pake, msg) = DefaultPake::start(Role::Creator, &code.password());
        self.pake = Some(pake);
        self.my_pake = Some(msg.clone());
        self.queue(Out::Bytes(frame::handshake(
            self.me,
            self.join_attempt,
            &Handshake::Pake(msg),
        )));
    }

    fn on_binary(&mut self, now: u64, bytes: &[u8]) {
        match frame::read_incoming(bytes) {
            // Only frames of the join attempt in progress (contract item 16);
            // one of an attempt not begun here yet waits for it.
            Ok(Incoming::Handshake(sender, attempt, step)) if sender == self.me.other() => {
                let current = match self.me {
                    Role::Creator => self.phase == Phase::Exchanging,
                    Role::Joiner => self.code_ticket.is_some(),
                };
                if current && attempt == self.join_attempt {
                    self.on_handshake(now, step);
                } else if (!current && attempt >= self.join_attempt || attempt > self.join_attempt)
                    && self.early_frames.len() < 4
                {
                    self.early_frames.push((attempt, step));
                }
            }
            Ok(Incoming::Sealed {
                stamp,
                receipt,
                frame,
            }) => {
                self.saw_relay_time(stamp);
                self.on_sealed(now, stamp, receipt, &frame);
            }
            _ => {}
        }
    }

    fn on_handshake(&mut self, now: u64, step: Handshake) {
        if self.phase != Phase::Exchanging
            && !(self.phase == Phase::Waiting && self.me == Role::Creator)
        {
            return;
        }
        match (self.me, step) {
            (Role::Creator, Handshake::Pake(msg)) => {
                if self.peer_pake.is_some() {
                    return;
                }
                self.phase = Phase::Exchanging;
                self.start_creator_pake();
                self.peer_pake = Some(msg.clone());
                match self.pake.take().map(|p| p.finish(&msg)) {
                    Some(Ok(shared)) => {
                        self.shared = Some(shared);
                        self.keys = Some(RoomKeys::derive(&shared, &self.room));
                        // A confirmation that came first is checked now.
                        if let Some(mac) = self.early_confirm.take() {
                            self.on_handshake(now, Handshake::Confirm(mac));
                        }
                    }
                    _ => self.burn(),
                }
            }
            (Role::Creator, Handshake::Confirm(mac)) if self.peer_pake.is_none() => {
                // Before the joiner's SPAKE2 message: kept until it comes.
                self.early_confirm = Some(mac);
            }
            (Role::Creator, Handshake::Confirm(mac)) => {
                let (Some(keys), Some(mine), Some(theirs)) = (
                    self.keys.clone(),
                    self.my_pake.clone(),
                    self.peer_pake.clone(),
                ) else {
                    return self.burn();
                };
                let transcript = keys::transcript(&self.room, &mine, &theirs);
                if !keys::confirmation_ok(&keys.confirm_key(Role::Joiner), &transcript, &mac) {
                    return self.burn();
                }
                let own = keys::confirmation(&keys.confirm_key(Role::Creator), &transcript);
                self.queue(Out::Bytes(frame::handshake(
                    self.me,
                    self.join_attempt,
                    &Handshake::Confirm(own.to_vec()),
                )));
                self.queue(Out::Text(
                    ControlOut::Start {
                        attempt: self.join_attempt,
                    }
                    .to_json(),
                ));
                self.phase = Phase::Starting;
                self.dirty = true;
            }
            (Role::Joiner, Handshake::Pake(msg)) => {
                if self.peer_pake.is_some() {
                    return;
                }
                self.peer_pake = Some(msg.clone());
                let Some(Ok(shared)) = self.pake.take().map(|p| p.finish(&msg)) else {
                    return self.end(now, OnlineEnd::WrongCode);
                };
                let keys = RoomKeys::derive(&shared, &self.room);
                let Some(mine) = self.my_pake.clone() else {
                    return;
                };
                let transcript = keys::transcript(&self.room, &msg, &mine);
                let own = keys::confirmation(&keys.confirm_key(Role::Joiner), &transcript);
                self.shared = Some(shared);
                self.keys = Some(keys);
                // Saved before the confirmation leaves: if this app stops now
                // and the creator starts the game, the code ticket takes the seat.
                self.dirty = true;
                self.queue(Out::Bytes(frame::handshake(
                    self.me,
                    self.join_attempt,
                    &Handshake::Confirm(own.to_vec()),
                )));
            }
            (Role::Joiner, Handshake::Confirm(mac)) => {
                let (Some(keys), Some(mine), Some(theirs)) = (
                    self.keys.clone(),
                    self.my_pake.clone(),
                    self.peer_pake.clone(),
                ) else {
                    return;
                };
                let transcript = keys::transcript(&self.room, &theirs, &mine);
                if !keys::confirmation_ok(&keys.confirm_key(Role::Creator), &transcript, &mac) {
                    return self.end(now, OnlineEnd::WrongCode);
                }
                self.phase = Phase::Starting;
                self.dirty = true;
                self.after_ticket(now);
            }
        }
    }

    /// A wrong code (or a broken exchange): tell the relay, which closes us;
    /// then a new code.
    fn burn(&mut self) {
        self.reset_exchange();
        self.burning = true;
        self.queue(Out::Text(
            ControlOut::Failed {
                attempt: self.join_attempt,
            }
            .to_json(),
        ));
    }

    fn on_receipt(&mut self, now: u64, game: u32, seq: u64, stamp: u64, here: bool, receipt: &str) {
        let conn = self.conn;
        let probe = self.probes.remove(&(game, seq));
        if seq == 0 {
            self.receipt_due = None;
            self.measured(now, seq, stamp, probe);
            // The relay's time moved the horizon, which decides the friend's flag. A friend who
            // is there answers with a sync of its own, which brings the window the log; for one
            // who is gone (or whose line died without a word) nothing else would (H3).
            if !here || self.friend_quiet {
                self.emit_log(game);
            }
            return;
        }
        self.receipt_due = None;
        let Some(bytes) = relay::receipt_bytes(receipt) else {
            return;
        };
        let Some(log) = self.logs.get_mut(&game) else {
            return;
        };
        let Some(e) = log.own_mut(seq) else { return };
        let latency = probe
            .filter(|p| !p.twice)
            .map(|p| now.saturating_sub(p.sent));
        match e.receipt_stamp {
            None => {}
            Some(t) if t != stamp => e.uncertain = true,
            Some(_) => {}
        }
        if e.sends_without_receipt > 1 {
            e.uncertain = true;
        }
        e.receipt = Some(bytes);
        e.receipt_stamp = Some(stamp);
        e.receipt_conn = Some(conn);
        e.undelivered = !here;
        let is_claim = e.message == Message::Game(OnlineMessage::FlagClaim);
        self.dirty = true;
        self.note(
            now,
            DiaryEvent::Receipt {
                game,
                seq,
                latency_ms: latency,
                here,
            },
        );
        self.measured(now, seq, stamp, probe);
        if is_claim && !self.claims_noted.contains(&(game, seq)) {
            let confirmed = self.horizon(game).is_some_and(|h| h >= stamp);
            if confirmed {
                self.claims_noted.insert((game, seq));
            }
            self.note(
                now,
                DiaryEvent::Claim {
                    game,
                    seq,
                    confirmed,
                },
            );
        }
        self.emit_log(game);
    }

    /// A receipt for a frame or sync of ours: its round trip, if it answers
    /// exactly one send of it on this connection, goes to the connection line;
    /// if the relay also stamped it then, to the relay-time estimate.
    fn measured(&mut self, now: u64, seq: u64, stamp: u64, probe: Option<Probe>) {
        let Some(probe) = probe else {
            return;
        };
        // Sent twice: which send this receipt answers is unknown, so it measures nothing.
        if !probe.twice {
            self.latency.add(now.saturating_sub(probe.sent));
            // The connection line follows the latest frames, so a slow turn shows within a few moves.
            let recent = self.latency.recent();
            if recent != self.last_latency_emitted
                && self
                    .last_latency_emitted
                    .is_none_or(|l| l.abs_diff(recent.unwrap_or(0)) >= 10)
            {
                self.last_latency_emitted = recent;
                self.emit(OnlineEvent::Connection {
                    state: ConnectionState::Connected,
                    retry_at: None,
                    latency_ms: recent,
                });
            }
        }
        let clean = probe.fresh && !probe.twice;
        if clean {
            self.relay_clock.add(RoundTrip {
                sent: probe.sent,
                stamp,
                received: now,
            });
            self.emit_clock();
        }
        if self.clock_trace.len() == CLOCK_TRACE_LEN {
            self.clock_trace.pop_front();
        }
        self.clock_trace.push_back(ClockTrace {
            seq,
            sent: probe.sent,
            stamp,
            received: now,
            clean,
            offset: self.relay_clock.offset(),
            up: self.relay_clock.up(),
        });
    }

    fn on_sealed(&mut self, now: u64, stamp: u64, receipt: [u8; RECEIPT_LEN], bytes: &[u8]) {
        let Ok(header) = Header::read(bytes) else {
            return;
        };
        if header.sender != self.me.other() {
            return;
        }
        self.last_heard = Some(now);
        if self.friend_quiet {
            self.friend_quiet = false;
            self.emit(OnlineEvent::Friend {
                here: true,
                lost: false,
                since: now,
            });
        }
        let game = header.game;
        let Some(keys) = self.keys.clone() else {
            return;
        };
        if self.seat_ticket.is_none() || game == 0 || game > self.game + 1 {
            return;
        }
        let key = keys.game_key(game, self.me.other());
        let opened = frame::open(&key, &self.room, bytes);
        let Ok((_, plain)) = opened else {
            // The relay forwarded it, so it was a frame of this room: it
            // should have opened.
            self.note(
                now,
                DiaryEvent::ProtocolError {
                    what: Problem::DecryptFailed,
                },
            );
            self.report(now, Problem::DecryptFailed);
            return;
        };
        let message = match plain.message() {
            Ok(m) => m,
            Err(_) => {
                return self.protocol_error(now, Problem::UnknownMessage, "an unknown message");
            }
        };
        let me = self.me;
        let log = self
            .logs
            .entry(game)
            .or_insert_with(|| GameLog::new(game, me));
        if log.acknowledged(plain.ack) {
            self.dirty = true;
        }
        if header.seq == 0 {
            let Message::Sync(sync) = message else {
                return self.protocol_error(
                    now,
                    Problem::Unexpected,
                    "a message without a sequence number",
                );
            };
            self.on_sync(now, game, stamp, &plain, &sync);
            self.emit_log(game);
            return;
        }
        if !message.logged() {
            return self.protocol_error(now, Problem::Unexpected, "a sync with a sequence number");
        }
        let entry = PeerEntry {
            seq: header.seq,
            message,
            ack: plain.ack,
            stamp,
            receipt,
            frame_hash: sha256(bytes),
        };
        let checks = (plain.log_hash, plain.plies);
        let log = self.logs.get_mut(&game).expect("just made");
        let before = log.recv_upto();
        match log.arrive(entry) {
            Arrival::Delivered(seqs) => {
                self.dirty = true;
                self.ack_due.entry(game).or_insert(now + ACK_DUE);
                if self.gap_flag.contains(&game) && self.logs[&game].buffered.is_empty() {
                    self.gap_flag.remove(&game);
                    self.note(
                        now,
                        DiaryEvent::GapRepaired {
                            game,
                            upto: self.logs[&game].recv_upto(),
                        },
                    );
                }
                // Each delivered frame's hash: the cut it states is now held.
                let mut ok = true;
                for (i, &seq) in seqs.iter().enumerate() {
                    let check = if i == 0 {
                        Some((
                            plain.ack.min(self.logs[&game].sent_hi()),
                            checks.0,
                            checks.1,
                        ))
                    } else {
                        self.pending_checks.remove(&(game, seq))
                    };
                    if let Some((ack, hash, plies)) = check {
                        ok &= self.cut_ok(game, ack, seq - 1, (hash, plies));
                    }
                }
                if !ok {
                    return self.protocol_error(now, Problem::LogMismatch, "the logs disagree");
                }
                for seq in seqs {
                    self.on_delivered(now, game, seq);
                    if self.phase == Phase::Ended {
                        return;
                    }
                }
            }
            Arrival::Buffered => {
                self.dirty = true;
                let ack = plain.ack.min(self.logs[&game].sent_hi());
                self.pending_checks
                    .insert((game, header.seq), (ack, checks.0, checks.1));
                if !self.gap_flag.contains(&game) {
                    self.gap_flag.insert(game);
                    self.note(
                        now,
                        DiaryEvent::Gap {
                            game,
                            from: before + 1,
                            to: header.seq - 1,
                        },
                    );
                }
                self.prompt(now);
            }
            Arrival::Duplicate => {
                // Our acknowledgement went missing: say it again soon.
                self.ack_owed.insert(game);
                self.prompt(now);
            }
            Arrival::Conflict => {
                self.note(
                    now,
                    DiaryEvent::ProtocolError {
                        what: Problem::Conflict,
                    },
                );
            }
            Arrival::TooFar => {}
        }
        if game < self.game {
            // The friend is finishing the last game: acknowledge it soon.
            self.ack_owed.insert(game);
            self.prompt(now);
        }
        self.emit_log(game);
        self.check_claims(now, game);
    }

    fn cut_ok(&self, game: u32, mine: u64, theirs: u64, (hash, plies): ([u8; 8], u16)) -> bool {
        let log = &self.logs[&game];
        log.cut_hash(log.cut(mine, theirs)) == Some((hash, plies))
    }

    fn on_sync(&mut self, now: u64, game: u32, stamp: u64, plain: &Plaintext, sync: &Sync) {
        let log = self.logs.get_mut(&game).expect("made by the caller");
        log.peer_synced(stamp, sync.sent_hi);
        log.peer_board = Some((sync.plies, sync.board));
        let before: Vec<Option<u64>> = log.own.iter().map(OwnEntry::stamp).collect();
        let (changed, refused) = log.take_report(sync.stamps_from, &sync.stamps);
        let changes: Vec<(u64, i64)> = log
            .own
            .iter()
            .zip(before)
            .filter_map(|(e, b)| {
                let (Some(new), Some(old)) = (e.stamp(), b) else {
                    return None;
                };
                (new != old).then_some((e.seq, new as i64 - old as i64))
            })
            .collect();
        for seq in refused {
            self.note(now, DiaryEvent::StampRefused { game, seq });
        }
        if changed {
            self.dirty = true;
            for (seq, delta) in changes {
                self.note(now, DiaryEvent::StampCorrected { game, seq, delta });
            }
        }
        let log = &self.logs[&game];
        // Their cut: their frames 1..=own_upto, ours 1..=their ack.
        if sync.own_upto <= log.recv_upto()
            && plain.ack <= log.sent_hi()
            && !self.cut_ok(
                game,
                plain.ack,
                sync.own_upto,
                (plain.log_hash, plain.plies),
            )
        {
            return self.protocol_error(now, Problem::LogMismatch, "the logs disagree");
        }
        if sync.want_from > 0 {
            self.reply_from = Some((game, sync.want_from));
            self.prompt(now);
        }
        if plain.flags & FLAG_ASK != 0 {
            self.prompt(now);
        }
        if plain.flags & FLAG_GAP != 0 {
            let log = &self.logs[&game];
            // A copy too fresh to send again waits in the resend queue's
            // drain for its turn (it may still be on its way).
            let wanted: Vec<u64> = log.unacked().map(|e| e.seq).collect();
            for seq in wanted {
                self.resend_queue
                    .entry((game, seq))
                    .or_insert(ResendWhy::Gap);
            }
        }
        if self.logs[&game].missing_from_peer() {
            if !self.gap_flag.contains(&game) {
                self.gap_flag.insert(game);
                let log = &self.logs[&game];
                self.note(
                    now,
                    DiaryEvent::Gap {
                        game,
                        from: log.recv_upto() + 1,
                        to: log.peer_sent_hi,
                    },
                );
            }
            self.prompt(now);
        }
        self.check_claims(now, game);
    }

    fn on_delivered(&mut self, now: u64, game: u32, seq: u64) {
        let message = self.logs[&game].peer[seq as usize - 1].message.clone();
        match message {
            Message::Hello(hello) => {
                if hello.protocol != PROTOCOL_VERSION
                    || hello.rules != super::message::RULES_VERSION
                {
                    self.note(
                        now,
                        DiaryEvent::ProtocolError {
                            what: Problem::Version,
                        },
                    );
                    let _ = self.push_logged(now, Message::Game(OnlineMessage::Leave));
                    return self.end(now, OnlineEnd::UpdateNeeded);
                }
                if self.me == Role::Joiner {
                    let Some(setup) = hello.setup else {
                        return self.protocol_error(
                            now,
                            Problem::Unexpected,
                            "a hello without the game's setup",
                        );
                    };
                    self.setup = Some(setup);
                    if self.phase == Phase::AwaitHello {
                        self.phase = Phase::Invited;
                        self.dirty = true;
                        self.emit(OnlineEvent::Invitation {
                            setup,
                            you: self.color_in(1, &setup),
                        });
                    }
                }
                self.send_name(now);
            }
            Message::Name(_) => self.emit(OnlineEvent::FriendName {
                name: self.friend_name(),
            }),
            Message::Ready => {
                if self.me == Role::Creator && self.phase == Phase::AwaitReady {
                    self.phase = Phase::Playing;
                    self.dirty = true;
                    self.note(now, DiaryEvent::GameStarted { game: 1 });
                    self.emit_started();
                }
            }
            Message::Game(OnlineMessage::Leave) => {
                self.emit_log(game);
                self.end(now, OnlineEnd::FriendLeft);
            }
            Message::Game(OnlineMessage::RematchAccept) => self.check_rematch(now),
            // The friend's window found the boards differ: this side's diary helps too.
            Message::Game(OnlineMessage::BoardMismatch { .. }) => {
                self.report(now, Problem::BoardMismatch);
            }
            Message::Call(message) => {
                let stamp = self.logs[&game].peer[seq as usize - 1].stamp;
                self.out.push(Action::Call { stamp, message });
            }
            Message::ChatSignal(signal) => {
                let stamp = self.logs[&game].peer[seq as usize - 1].stamp;
                let _ = self.chat_feed(now, ChatInput::Peer { stamp, signal });
            }
            // A chat line counts only while chat is open: one that comes
            // otherwise keeps its place in the log (as the friend's does) and
            // loses its words here, so the window never shows it.
            Message::Game(OnlineMessage::Chat { text }) if !text.is_empty() => {
                self.chat_refresh(now);
                if !self.chat.lines_open() {
                    self.logs.get_mut(&game).expect("delivered").peer[seq as usize - 1].message =
                        Message::Game(OnlineMessage::Chat {
                            text: String::new(),
                        });
                    self.note(now, DiaryEvent::ChatDropped { game, seq });
                    self.chat_dropped += 1;
                }
            }
            _ => {}
        }
    }

    fn check_rematch(&mut self, now: u64) {
        let agreed = self
            .logs
            .get(&self.game)
            .is_some_and(GameLog::rematch_agreed);
        if agreed && self.phase == Phase::Playing {
            self.game += 1;
            let (game, me) = (self.game, self.me);
            self.logs
                .entry(game)
                .or_insert_with(|| GameLog::new(game, me));
            self.dirty = true;
            self.note(now, DiaryEvent::GameStarted { game });
            self.emit_started();
            self.emit_log(game);
        }
    }

    fn protocol_error(&mut self, now: u64, what: Problem, detail: &str) {
        self.note(now, DiaryEvent::ProtocolError { what });
        self.report(now, what);
        self.end(
            now,
            OnlineEnd::ProtocolError {
                detail: format!("Your friend's app sent {detail}."),
            },
        );
    }

    fn report(&mut self, _now: u64, problem: Problem) {
        if self.reported.insert(problem) {
            self.out.push(Action::Report(problem));
        }
    }

    // ---------------------------------------------------------------------
    // Time
    // ---------------------------------------------------------------------

    fn on_tick(&mut self, now: u64) {
        if self.chat.next_wake().is_some_and(|t| t <= now) {
            self.chat_refresh(now);
        }
        if self.confirmed_until.is_some_and(|t| t <= now) {
            self.confirmed = None;
            self.confirmed_until = None;
            if self.code.is_none() && self.seat_ticket.is_none() && self.me == Role::Creator {
                return self.end(now, OnlineEnd::CodeExpired);
            }
        }
        if self.save_blocked_until.is_some_and(|t| t <= now) {
            self.save_blocked_until = None;
        }
        if self.reconnect_at.is_some_and(|t| t <= now) && self.link == Link::Down {
            self.reconnect(now);
        }
        if self.leave_by.is_some_and(|t| t <= now) && self.phase == Phase::Leaving {
            return self.end(now, OnlineEnd::Left);
        }
        if !self.in_game() || !self.is_seated() {
            return;
        }
        if self.sync_at.is_some_and(|t| t <= now) {
            self.sync_at = None;
            let games: Vec<u32> = self
                .logs
                .iter()
                .filter(|(g, l)| **g == self.game || l.needs_sync())
                .map(|(g, _)| *g)
                .collect();
            for game in games {
                self.queue(Out::Sync { game });
            }
        }
        if self.soon_at.is_some_and(|t| t <= now) {
            self.soon_at = None;
            self.last_soon = now;
            let mut games: BTreeSet<u32> = self.gap_flag.clone();
            games.append(&mut self.ack_owed);
            games.insert(self.game);
            if let Some((g, _)) = self.reply_from {
                games.insert(g);
            }
            for (g, l) in &self.logs {
                if *g < self.game && l.needs_sync() || l.wanted_report().is_some() {
                    games.insert(*g);
                }
            }
            for game in games {
                self.queue(Out::Sync { game });
            }
        }
        // Not acknowledged in time: again (10 s, 20 s, then every 30 s).
        let late: Vec<(u32, u64)> = self
            .logs
            .iter()
            .flat_map(|(g, l)| {
                l.unacked()
                    .filter(|e| e.resend_at.is_some_and(|t| t <= now))
                    .map(|e| (*g, e.seq))
                    .collect::<Vec<_>>()
            })
            .collect();
        for (game, seq) in late {
            // Its next time is set when it goes out (the resend pacer decides when).
            if let Some(e) = self.logs.get_mut(&game).and_then(|l| l.own_mut(seq)) {
                e.resend_at = None;
            }
            self.resend_queue
                .entry((game, seq))
                .or_insert(ResendWhy::NoAck);
        }
        // An acknowledgement owed for 5 s.
        let owed: Vec<u32> = self
            .ack_due
            .iter()
            .filter(|(_, t)| **t <= now)
            .map(|(g, _)| *g)
            .collect();
        for game in owed {
            self.ack_due.remove(&game);
            if self
                .logs
                .get(&game)
                .is_some_and(|l| l.recv_upto() > l.ack_sent)
            {
                self.queue(Out::Sync { game });
            }
        }
        // No receipt 5 s after a send: is the connection still there?
        if self.receipt_due.is_some_and(|t| t <= now) {
            self.receipt_due = None;
            self.out.push(Action::Ping);
        }
        // Nothing from the friend's app for 45 s while the relay says it is there.
        if self.friend_here
            && !self.friend_quiet
            && self
                .last_heard
                .is_some_and(|t| now.saturating_sub(t) >= FRIEND_QUIET)
        {
            self.friend_quiet = true;
            let since = self.last_heard.unwrap_or(now);
            self.emit(OnlineEvent::Friend {
                here: true,
                lost: true,
                since,
            });
            // Its silence now counts as absence: a flag that waited for it is decided at once.
            self.emit_log(self.game);
        }
    }

    fn in_game(&self) -> bool {
        self.seat_ticket.is_some()
            && matches!(
                self.phase,
                Phase::AwaitHello
                    | Phase::Invited
                    | Phase::AwaitReady
                    | Phase::Playing
                    | Phase::Leaving
                    | Phase::Starting
            )
    }

    fn is_seated(&self) -> bool {
        matches!(self.link, Link::Open { seated: true, .. })
    }

    /// A prompt sync (an answer, a gap, an acknowledgement), at most once a second.
    fn prompt(&mut self, now: u64) {
        let at = now.max(self.last_soon + SOON_GAP);
        self.soon_at = Some(self.soon_at.map_or(at, |t| t.min(at)));
    }

    fn resend_all(&mut self, why: ResendWhy) {
        let keys: Vec<(u32, u64)> = self
            .logs
            .iter()
            .flat_map(|(g, l)| l.unacked().map(|e| (*g, e.seq)).collect::<Vec<_>>())
            .collect();
        for key in keys {
            self.resend_queue.entry(key).or_insert(why);
        }
    }

    // ---------------------------------------------------------------------
    // Output
    // ---------------------------------------------------------------------

    /// Seals and adds our next logged message, and queues its first send.
    fn push_logged(&mut self, now: u64, message: Message) -> Result<u64, String> {
        let keys = self.keys.clone().ok_or("not connected to a friend")?;
        let game = self.game;
        let me = self.me;
        let room = self.room;
        let log = self
            .logs
            .entry(game)
            .or_insert_with(|| GameLog::new(game, me));
        let seq = log.next_seq();
        let ack = log.recv_upto();
        log.ack_sent = log.ack_sent.max(ack);
        let (hash, plies) = log
            .cut_hash(log.cut(seq - 1, ack))
            .ok_or("the log is not consistent")?;
        let plain = Plaintext::new(&message, 0, ack, plies, hash).map_err(|e| e.to_string())?;
        let sealed = frame::seal(&keys.game_key(game, me), &room, me, game, seq, &plain);
        log.push_own(OwnEntry {
            seq,
            message,
            ack,
            frame: Some(sealed.to_vec()),
            frame_hash: sha256(&sealed),
            receipt: None,
            receipt_stamp: None,
            peer_stamp: None,
            uncertain: false,
            sends_without_receipt: 0,
            last_sent: None,
            receipt_conn: None,
            resend_at: None,
            resends: 0,
            undelivered: false,
            sent_conn: None,
        });
        self.dirty = true;
        let _ = now;
        self.queue(Out::Fresh { game, seq });
        Ok(seq)
    }

    /// A frame or sync goes out: its receipt will measure the round trip,
    /// unless it goes out again before the receipt comes.
    fn sent_probe(&mut self, now: u64, game: u32, seq: u64, fresh: bool) {
        self.probes
            .entry((game, seq))
            .and_modify(|p| p.twice = true)
            .or_insert(Probe {
                sent: now,
                fresh,
                twice: false,
            });
    }

    fn queue(&mut self, out: Out) {
        // One sync per game waiting is enough.
        if let Out::Sync { game } = &out
            && self
                .outbox
                .iter()
                .any(|o| matches!(o, Out::Sync { game: g } if g == game))
        {
            return;
        }
        self.outbox.push_back(out);
    }

    fn build_sync(&mut self, game: u32) -> Option<Vec<u8>> {
        let keys = self.keys.clone()?;
        let reply = self
            .reply_from
            .filter(|(g, _)| *g == game)
            .map(|(_, from)| from);
        if reply.is_some() {
            self.reply_from = None;
        }
        let gap = self.gap_flag.contains(&game);
        let ask = self.ask_back.remove(&game);
        let log = self.logs.get_mut(&game)?;
        let ack = log.recv_upto();
        log.ack_sent = log.ack_sent.max(ack);
        let log = &self.logs[&game];
        let stamps_from =
            reply.unwrap_or_else(|| ack.saturating_sub(MAX_SYNC_STAMPS as u64 - 1).max(1));
        let stamps = if ack == 0 && reply.is_none() {
            Vec::new()
        } else {
            log.report(stamps_from, MAX_SYNC_STAMPS)
        };
        let (plies, board) = log.current_board();
        let sync = Sync {
            sent_hi: log.sent_hi(),
            own_upto: log.peer_ack,
            want_from: log.wanted_report().unwrap_or(0),
            stamps_from,
            stamps,
            plies,
            board,
        };
        let (hash, plies) = log.cut_hash(log.cut(log.peer_ack, ack))?;
        let flags = if gap { FLAG_GAP } else { 0 } | if ask { FLAG_ASK } else { 0 };
        let plain = Plaintext::new(&Message::Sync(sync), flags, ack, plies, hash).ok()?;
        let sealed = frame::seal(
            &keys.game_key(game, self.me),
            &self.room,
            self.me,
            game,
            0,
            &plain,
        );
        Some(sealed.to_vec())
    }

    fn saveable(&self) -> bool {
        // The joiner from the moment its confirmation goes out (the creator
        // may start the game then), the creator once confirmed.
        let joiner_confirmed = self.me == Role::Joiner
            && self.phase == Phase::Exchanging
            && self.code_ticket.is_some();
        self.shared.is_some()
            && (joiner_confirmed
                || matches!(
                    self.phase,
                    Phase::Starting
                        | Phase::AwaitHello
                        | Phase::Invited
                        | Phase::AwaitReady
                        | Phase::Playing
                        | Phase::Leaving
                ))
    }

    /// The session file's content now.
    pub fn snapshot(&self) -> Option<SavedSession> {
        let shared = self.shared?;
        Some(SavedSession {
            format: FORMAT,
            role: self.me,
            room: self.room.as_str().to_owned(),
            shared_key: shared.to_vec(),
            setup: self.setup,
            code_ticket: self.code_ticket.clone(),
            seat_ticket: self.seat_ticket.clone(),
            started_at: self.started_at,
            game: self.game,
            phase: match self.phase {
                Phase::Waiting | Phase::Exchanging | Phase::Starting => SavedPhase::Starting,
                Phase::AwaitHello => SavedPhase::AwaitHello,
                Phase::Invited => SavedPhase::Invited,
                Phase::AwaitReady => SavedPhase::AwaitReady,
                Phase::Playing | Phase::Leaving | Phase::Ended => SavedPhase::Playing,
            },
            origin: self.origin,
            // A game the window has not been shown yet keeps its chat's words
            // until it starts here; every other log keeps only their places.
            logs: self
                .logs
                .values()
                .map(|l| {
                    let mut log = if l.game > self.game {
                        l.save_unshown()
                    } else {
                        l.save()
                    };
                    let given = self.horizon_given.get(&l.game).copied();
                    log.sync_horizon = log.sync_horizon.max(given);
                    log
                })
                .collect(),
            diary: self.diary.clone(),
            chat: match self.chat.state() {
                super::chat::ChatState::Idle => None,
                state => Some(state),
            },
        })
    }

    /// Moves queued items onto the wire as the pacers allow (saving first
    /// whenever anything changed), and says when to wake up.
    fn finish(&mut self, now: u64) -> Vec<Action> {
        // The game may have started or ended: chat follows (and says so).
        self.chat_refresh(now);
        if self.phase != Phase::Ended && self.is_seated() {
            self.flush(now);
        } else if self.phase != Phase::Ended && self.save_blocked_until.is_none_or(|t| t <= now) {
            // Nothing is sent while the line is away, but what changed is saved now, not when
            // it is back: an action the app closes (or fails) on goes on from the file (#22).
            self.save_blocked_until = None;
            self.save_changes();
        }
        if self.phase != Phase::Ended {
            let wake = self.next_wake(now);
            self.out.push(Action::Wake(wake));
        }
        std::mem::take(&mut self.out)
    }

    /// Saves the session if anything changed since the last save.
    fn save_changes(&mut self) {
        if self.dirty && self.saveable() {
            if let Some(snapshot) = self.snapshot() {
                self.out.push(Action::Save(Box::new(snapshot)));
            }
            self.dirty = false;
        }
    }

    /// When a frame's latest copy went out, if that was moments ago on this connection: it may
    /// still be on its way.
    fn on_its_way(&self, e: &OwnEntry, now: u64) -> Option<u64> {
        let in_flight = !e.undelivered && e.sent_conn == Some(self.conn);
        e.last_sent
            .filter(|t| in_flight && now < t + RESEND_MIN_GAP)
    }

    /// What has to go before `next`, a chat message: an earlier game's chat signal the friend's
    /// app may still miss, and what that game's log holds before it. Each game's messages are
    /// taken in order, but two games have no order between them: a line could come before the
    /// Accept that opens its chat, and lose its words (#131).
    fn before_chat(&self, now: u64, next: &Out) -> Option<Out> {
        // While the friend is away it would reach nobody, and go again with every token of the
        // pacer, before anything that waits behind. All of it goes again, in order, on their return.
        if !self.friend_here {
            return None;
        }
        let (Out::Fresh { game, seq } | Out::Again { game, seq, .. }) = next else {
            return None;
        };
        let signal = |m: &Message| matches!(m, Message::ChatSignal(_));
        let next = &self.logs.get(game)?.own(*seq)?.message;
        if !signal(next) && !matches!(next, Message::Game(m) if m.is_chat()) {
            return None;
        }
        self.logs.range(..game).find_map(|(game, log)| {
            let upto = log.unacked().filter(|e| signal(&e.message)).last()?.seq;
            log.unacked()
                .take_while(|e| e.seq <= upto)
                .find(|e| e.frame.is_some() && self.on_its_way(e, now).is_none())
                .map(|e| Out::Again {
                    game: *game,
                    seq: e.seq,
                    why: ResendWhy::NoAck,
                })
        })
    }

    fn flush(&mut self, now: u64) {
        if self.save_blocked_until.is_some_and(|t| t > now) {
            return;
        }
        self.save_blocked_until = None;
        // Resends join the queue as the resend pacer allows.
        while let Some((&(game, seq), &why)) = self.resend_queue.iter().next() {
            let still = self
                .logs
                .get(&game)
                .and_then(|l| l.own(seq).filter(|_| seq > l.peer_ack))
                .filter(|e| e.frame.is_some());
            let Some(e) = still else {
                self.resend_queue.remove(&(game, seq));
                continue;
            };
            // A copy sent moments ago on this connection may still be on its
            // way: it goes again once it is RESEND_MIN_GAP old, if still not
            // acknowledged (dropped instead, the friend waited for its next
            // quiet sync, a clock running). A copy that reached nobody goes
            // now: the relay found the friend away or refused it, or its
            // connection closed before the relay had it.
            if let Some(t) = self.on_its_way(e, now) {
                let again = t + RESEND_MIN_GAP;
                if let Some(e) = self.logs.get_mut(&game).and_then(|l| l.own_mut(seq)) {
                    e.resend_at = Some(e.resend_at.map_or(again, |r| r.min(again)));
                }
                self.resend_queue.remove(&(game, seq));
                continue;
            }
            if !self.resend_pacer.take(now) {
                break;
            }
            self.resend_queue.remove(&(game, seq));
            self.outbox.push_back(Out::Again { game, seq, why });
        }
        // First everything that goes out now is decided (and noted)...
        let mut wire: Vec<Action> = Vec::new();
        while let Some(next) = self.outbox.front().cloned() {
            if let Some(first) = self.before_chat(now, &next) {
                self.outbox.push_front(first);
                continue;
            }
            if !self.pacer.take(now) {
                break;
            }
            self.outbox.pop_front();
            match next {
                Out::Fresh { game, seq } | Out::Again { game, seq, .. } => {
                    let why = match &next {
                        Out::Again { why, .. } => Some(*why),
                        _ => None,
                    };
                    let Some(e) = self.logs.get_mut(&game).and_then(|l| l.own_mut(seq)) else {
                        continue;
                    };
                    let Some(mut bytes) = e.frame.clone() else {
                        continue;
                    };
                    let fresh = e.receipt.is_none();
                    match e.receipt {
                        Some(r) => bytes.extend_from_slice(&r),
                        None => {
                            e.sends_without_receipt += 1;
                            if e.sends_without_receipt > 1 {
                                e.uncertain = true;
                            }
                        }
                    }
                    e.last_sent = Some(now);
                    e.undelivered = false;
                    e.sent_conn = Some(self.conn);
                    let step = RESEND_SCHEDULE[(e.resends as usize).min(RESEND_SCHEDULE.len() - 1)];
                    e.resends += 1;
                    let jittered = step * self.jitter.between(80, 121) / 100;
                    let e = self
                        .logs
                        .get_mut(&game)
                        .and_then(|l| l.own_mut(seq))
                        .expect("the entry just sent");
                    e.resend_at = Some(now + jittered);
                    let kind = Kind::of(&e.message);
                    self.dirty = true;
                    self.ack_due.remove(&game);
                    self.receipt_due.get_or_insert(now + RECEIPT_DUE);
                    wire.push(Action::SendBinary(bytes));
                    self.sent_probe(now, game, seq, fresh);
                    match why {
                        Some(why) => self.note(now, DiaryEvent::Resent { game, seq, why }),
                        None => self.note(now, DiaryEvent::Sent { game, seq, kind }),
                    }
                    self.sync_at = Some(now + self.jitter.between(SYNC_MIN, SYNC_MAX + 1));
                }
                Out::Sync { game } => {
                    let notable = self.gap_flag.contains(&game)
                        || self.ask_back.contains(&game)
                        || self.reply_from.is_some_and(|(g, _)| g == game);
                    if let Some(bytes) = self.build_sync(game) {
                        self.ack_due.remove(&game);
                        self.receipt_due.get_or_insert(now + RECEIPT_DUE);
                        wire.push(Action::SendBinary(bytes));
                        self.sent_probe(now, game, 0, true);
                        // Routine syncs would fill the diary during a long
                        // wait; those that ask or answer are kept.
                        if notable {
                            self.note(
                                now,
                                DiaryEvent::Sent {
                                    game,
                                    seq: 0,
                                    kind: Kind::Sync,
                                },
                            );
                        }
                        self.sync_at = Some(now + self.jitter.between(SYNC_MIN, SYNC_MAX + 1));
                    }
                }
                Out::Bytes(bytes) => wire.push(Action::SendBinary(bytes)),
                Out::Text(text) => wire.push(Action::SendText(text)),
            }
        }
        // ...then saved, and only then sent: nothing leaves whose content or
        // acknowledgement is not on disk.
        self.save_changes();
        self.out.extend(wire);
        if self.phase == Phase::Leaving
            && self
                .logs
                .get(&self.game)
                .is_some_and(|l| l.unacked_count() == 0)
        {
            self.end(now, OnlineEnd::Left);
        }
    }

    fn next_wake(&mut self, now: u64) -> Option<u64> {
        let mut at: Vec<u64> = Vec::new();
        at.extend(self.reconnect_at);
        if self.phase == Phase::Playing {
            at.extend(self.chat.next_wake());
        }
        at.extend(self.leave_by);
        at.extend(self.confirmed_until);
        at.extend(self.save_blocked_until);
        if self.in_game() && self.is_seated() {
            at.extend(self.sync_at);
            at.extend(self.soon_at);
            for l in self.logs.values() {
                at.extend(l.unacked().filter_map(|e| e.resend_at));
            }
            at.extend(self.ack_due.values().copied());
            at.extend(self.receipt_due);
            if self.friend_here && !self.friend_quiet {
                at.extend(self.last_heard.map(|t| t + FRIEND_QUIET));
            }
        }
        if self.is_seated() && (!self.outbox.is_empty() || !self.resend_queue.is_empty()) {
            let main = if self.outbox.is_empty() {
                u64::MAX
            } else {
                self.pacer.next_at(now)
            };
            let resend = if self.resend_queue.is_empty() {
                u64::MAX
            } else {
                self.resend_pacer.next_at(now)
            };
            at.push(main.min(resend).max(now + 1));
        }
        at.into_iter().min()
    }

    // ---------------------------------------------------------------------
    // Events
    // ---------------------------------------------------------------------

    fn emit(&mut self, event: OnlineEvent) {
        self.out.push(Action::Emit(event));
    }

    fn emit_waiting(&mut self) {
        if let Some(code) = self.code {
            self.emit(OnlineEvent::Waiting {
                code: code.display(),
                expires_at: self.code_expires,
                reason: self.waiting_reason,
            });
        }
    }

    fn color_in(&self, game: u32, setup: &GameSetup) -> Color {
        let creator = setup.creator_color_in(game);
        match self.me {
            Role::Creator => creator,
            Role::Joiner => creator.other(),
        }
    }

    fn emit_started(&mut self) {
        // The keys are always there once a game is on: they seal its frames.
        let id = self.keys.as_ref().map(|k| k.online_game_id(self.game));
        if let (Some(setup), Some(online_game_id)) = (self.setup, id) {
            self.emit(OnlineEvent::Started {
                game: self.game,
                role: self.me,
                you: self.color_in(self.game, &setup),
                setup,
                started_at: self.started_at.unwrap_or(0),
                online_game_id,
            });
            // The window keeps the estimate with its game: give it again (one
            // may have come before the window had a game to keep it in).
            self.emit_clock();
        }
    }

    /// The relay-time estimate, to the window, once a round trip is known.
    fn emit_clock(&mut self) {
        let clock = &self.relay_clock;
        if let (Some(offset), Some(rtt), Some(up)) = (clock.offset(), clock.rtt(), clock.up()) {
            self.emit(OnlineEvent::Clock {
                offset_ms: offset,
                rtt_ms: rtt,
                up_ms: up,
            });
        }
    }

    fn emit_log(&mut self, game: u32) {
        if game > self.game {
            return;
        }
        if let Some(h) = self.horizon(game)
            && self.horizon_given.insert(game, h) != Some(h)
        {
            // Saved each time it moves: any of them can decide a flag in the window, with a claim
            // or without, and a flag that has fallen has fallen for good, also for an app opened
            // again while its friend is away.
            self.dirty = true;
        }
        if let Some(view) = self.view(game) {
            // Only the latest view of a game matters.
            self.out.retain(
                |a| !matches!(a, Action::Emit(OnlineEvent::Log { game: g, .. }) if *g == game),
            );
            self.out.push(Action::Emit(view));
        }
    }

    /// Every friend's frame placed before this relay time is held, once the log is settled
    /// (docs/online-bindings.md, "Flags and the horizon"; the simulation checks it, `check_horizon`).
    pub fn horizon(&self, game: u32) -> Option<u64> {
        let log = self.logs.get(&game)?;
        let from_friend = log.peer_horizon();
        // The relay forwards the friend's frames to this connection, in order,
        // from the moment it seated it. Our latest move's receipt came on this
        // very connection, which has stayed open since: everything the friend
        // sent up to the latest relay time seen here is held, except frames
        // stamped before the seating, while we were away (the relay kept no
        // copy; the friend sends them again when it hears we are back). So
        // this counts only once those are held too, and while nothing is
        // known to be missing (G2: else a flag could fall here before the
        // friend's late acceptance of a draw arrives).
        let caught_up = !log.missing_from_peer()
            && self.seated_at.is_some_and(|seated| {
                from_friend.is_some_and(|h| h >= seated) || self.begun_after(game, seated)
            });
        let on_this_line = log
            .last_own_move()
            .filter(|m| {
                caught_up
                    && m.receipt_conn == Some(self.conn)
                    && self.is_seated()
                    && m.certain()
                    && m.stamp() == m.receipt_stamp
            })
            .and(self.relay_time);
        // What was promised before stays true: the frames held stay held.
        [
            from_friend,
            on_this_line,
            self.horizon_given.get(&game).copied(),
        ]
        .into_iter()
        .flatten()
        .max()
    }

    /// Whether the friend can have stamped no frame of `game` at or before
    /// relay time `t` (then none was sent while we were away from a
    /// connection seated at `t`). A rematch's frames come only after the
    /// friend's app had one of our rematch frames of the game before (the
    /// offer it accepted, or our accept): so when all of those are certainly
    /// stamped after `t`. (Game 1 needs no such rule: the friend's hello opens
    /// it, so its frames held always reach past the first seating.)
    fn begun_after(&self, game: u32, t: u64) -> bool {
        if game <= 1 {
            return false;
        }
        let Some(before) = self.logs.get(&(game - 1)) else {
            return false;
        };
        let mut ours = before
            .own
            .iter()
            .filter(|e| {
                matches!(
                    e.message,
                    Message::Game(OnlineMessage::RematchOffer | OnlineMessage::RematchAccept)
                )
            })
            .peekable();
        ours.peek().is_some()
            && ours.all(|e| e.certain() && e.stamp().is_some_and(|stamp| stamp > t))
    }

    fn check_claims(&mut self, now: u64, game: u32) {
        let Some(horizon) = self.horizon(game) else {
            return;
        };
        let claims: Vec<(u64, u64)> = self.logs[&game]
            .own
            .iter()
            .filter(|e| e.message == Message::Game(OnlineMessage::FlagClaim))
            .filter_map(|e| Some((e.seq, e.stamp()?)))
            .filter(|(seq, t)| *t <= horizon && !self.claims_noted.contains(&(game, *seq)))
            .collect();
        for (seq, _) in claims {
            self.claims_noted.insert((game, seq));
            self.note(
                now,
                DiaryEvent::Claim {
                    game,
                    seq,
                    confirmed: true,
                },
            );
        }
    }

    fn note(&mut self, now: u64, event: DiaryEvent) {
        self.diary.note(now as i64 - self.origin as i64, event);
    }

    fn end(&mut self, now: u64, reason: OnlineEnd) {
        if self.phase == Phase::Ended {
            return;
        }
        let label = end_label(&reason);
        self.note(now, DiaryEvent::Ended { reason: label });
        self.phase = Phase::Ended;
        self.reconnect_at = None;
        if !matches!(self.link, Link::Down) {
            self.out.push(Action::Disconnect { for_good: true });
            self.link = Link::Down;
        }
        // A session that can still be returned to stays saved.
        if matches!(reason, OnlineEnd::Replaced | OnlineEnd::RelayError)
            && self.seat_ticket.is_some()
        {
            if let Some(snapshot) = self.snapshot() {
                self.out.push(Action::Save(Box::new(snapshot)));
            }
        } else {
            self.out.push(Action::DeleteSaved);
        }
        // Chat closes with the room (a session kept to return to keeps its
        // chat in the file saved above).
        self.chat_refresh(now);
        self.out.push(Action::Emit(OnlineEvent::Ended { reason }));
        self.out.push(Action::Finished);
    }
}

pub fn end_label(reason: &OnlineEnd) -> EndLabel {
    match reason {
        OnlineEnd::Left => EndLabel::Left,
        OnlineEnd::FriendLeft => EndLabel::FriendLeft,
        OnlineEnd::CodeExpired => EndLabel::CodeExpired,
        OnlineEnd::WrongCode => EndLabel::WrongCode,
        OnlineEnd::NotFound => EndLabel::NotFound,
        OnlineEnd::Busy => EndLabel::Busy,
        OnlineEnd::AlreadyStarted => EndLabel::AlreadyStarted,
        OnlineEnd::CreatorAway => EndLabel::CreatorAway,
        OnlineEnd::ConnectionLost => EndLabel::ConnectionLost,
        OnlineEnd::Unreachable => EndLabel::Unreachable,
        OnlineEnd::Full { .. } => EndLabel::Full,
        OnlineEnd::UpdateNeeded => EndLabel::UpdateNeeded,
        OnlineEnd::RateLimited => EndLabel::RateLimited,
        OnlineEnd::RelayError => EndLabel::RelayError,
        OnlineEnd::Replaced => EndLabel::Replaced,
        OnlineEnd::CannotResume => EndLabel::CannotResume,
        OnlineEnd::RoomExpired => EndLabel::RoomExpired,
        OnlineEnd::ProtocolError { .. } => EndLabel::ProtocolError,
        OnlineEnd::Stopped => EndLabel::Stopped,
    }
}

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;

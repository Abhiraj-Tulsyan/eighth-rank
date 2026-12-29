//! One game's log on one side (docs/online-play.md §8, docs/online-testing.md).
//!
//! - **Own entries** keep their sealed bytes until the friend's app
//!   acknowledges them (they are resent byte for byte, never sealed twice).
//! - **The friend's entries** are delivered in sequence order; a frame after a
//!   gap waits in `buffered` until the gap is filled. A frame seen again is
//!   dropped (and must be byte for byte the same).
//! - **Stamps.** The relay stamps each frame. The friend's frames come with
//!   their stamp; the first copy delivered keeps it. Our own frames get theirs
//!   from the receipt. When a frame went out more than once without a receipt,
//!   it may have two stamps: then the copy the friend's app received first wins
//!   (it reports it in a `sync`), checked against the causal bounds.
//! - **Order.** Entries are ordered by `(stamp, creator first, seq)`, with each
//!   stamp first raised to one more than the stamp of the same side's previous
//!   entry and of the other side's entry it acknowledged (`effective`). Both
//!   sides hold the same raw stamps and acknowledgements, so both get the same
//!   order, and the order always respects what was sent after what.
//! - **The log hash** covers a stated cut: one side's entries 1..=a and the
//!   other's 1..=b, through a running hash per side, so checking is cheap. A
//!   chat message counts by its type and place, not its words.
//! - **The horizon:** a relay time up to which every frame of the friend is
//!   known to be held (decisions from absence need it).
//! - **Chat words are not saved** (docs/online-play.md §12): the session file
//!   keeps a chat entry's place in the log with an empty text. Our own chat
//!   frames not yet acknowledged keep their sealed bytes (as every pending
//!   frame does), so they are still delivered after a restart; the friend's
//!   chat frames waiting after a gap are left out (they are not acknowledged,
//!   so the friend's app sends them again). The one exception is a game the
//!   window has not been shown yet (the friend's rematch, started there
//!   first): its log is saved whole ([`GameLog::save_unshown`]) until the
//!   game starts here, so its chat still reaches the window.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::Role;
use super::frame::RECEIPT_LEN;
use super::message::{BODY_LEN, Message, OnlineMessage};

/// The friend's frames further ahead than this are not kept (a broken or
/// hostile app could otherwise fill the memory).
pub const MAX_BUFFERED_AHEAD: u64 = 256;

/// Whether a message can change the game: its moves, its end or its clocks
/// (`log.ts` reads the others, sent during a game or after it, only for the
/// rematch and the chat; the time they came can show a flag that had fallen,
/// never move one).
fn changes_game(message: &Message) -> bool {
    match message {
        Message::Game(m) => match m {
            OnlineMessage::Move { .. }
            | OnlineMessage::DrawOffer { .. }
            | OnlineMessage::DrawDecline { .. }
            | OnlineMessage::DrawAccept { .. }
            | OnlineMessage::Resign
            | OnlineMessage::Abort
            | OnlineMessage::BoardMismatch { .. } => true,
            OnlineMessage::FlagClaim
            | OnlineMessage::RematchOffer
            | OnlineMessage::RematchAccept
            | OnlineMessage::RematchDecline
            | OnlineMessage::Leave
            | OnlineMessage::Chat { .. } => false,
        },
        _ => false,
    }
}

/// One of our own entries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OwnEntry {
    pub seq: u64,
    pub message: Message,
    /// Our acknowledgement of the friend inside this frame.
    pub ack: u64,
    /// The sealed frame, kept until the friend's app acknowledges them.
    pub frame: Option<Vec<u8>>,
    pub frame_hash: [u8; 32],
    /// The receipt with the earliest stamp, and that stamp.
    pub receipt: Option<[u8; RECEIPT_LEN]>,
    pub receipt_stamp: Option<u64>,
    /// The stamp of the copy the friend's app received first, as it reported.
    pub peer_stamp: Option<u64>,
    /// Sent without a receipt in hand more than once, or a receipt changed:
    /// the stamp needs the friend's report.
    pub uncertain: bool,
    /// Times it went out without a receipt in hand.
    pub sends_without_receipt: u32,
    /// Not saved: when it last went out (local ms), and on which connection
    /// its receipt came.
    pub last_sent: Option<u64>,
    pub receipt_conn: Option<u64>,
    /// Not saved: when it goes out again if still not acknowledged, and how
    /// many times it went out on its own schedule.
    pub resend_at: Option<u64>,
    pub resends: u32,
    /// Not saved: the latest copy reached nobody: the relay's receipt said the
    /// friend was away (the relay keeps nothing), or the relay refused it.
    pub undelivered: bool,
    /// Not saved: the connection the latest copy went out on.
    pub sent_conn: Option<u64>,
}

impl OwnEntry {
    /// The stamp to use, if known.
    pub fn stamp(&self) -> Option<u64> {
        self.peer_stamp.or(self.receipt_stamp)
    }

    /// Whether the stamp is final.
    pub fn certain(&self) -> bool {
        self.peer_stamp.is_some() || (self.receipt_stamp.is_some() && !self.uncertain)
    }
}

/// One of the friend's entries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerEntry {
    pub seq: u64,
    pub message: Message,
    /// The friend's acknowledgement of us inside this frame (never more than
    /// we had sent when it arrived).
    pub ack: u64,
    /// The stamp of the first copy delivered.
    pub stamp: u64,
    /// That copy's receipt (stamp and MAC): a checkable stamp for `resume`.
    pub receipt: [u8; RECEIPT_LEN],
    pub frame_hash: [u8; 32],
}

/// What happened to a friend's frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Arrival {
    /// Delivered: these entries (this one and any it unblocked) are now in the log.
    Delivered(Vec<u64>),
    /// After a gap: kept until the gap is filled.
    Buffered,
    /// Seen before (same bytes): dropped.
    Duplicate,
    /// Seen before with other bytes: a protocol error, ignored.
    Conflict,
    /// Too far ahead to keep.
    TooFar,
}

/// A cut of the log: one side's entries 1..=creator and the other's 1..=joiner.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cut {
    pub creator: u64,
    pub joiner: u64,
}

/// One game's log.
#[derive(Debug, Clone)]
pub struct GameLog {
    pub game: u32,
    pub me: Role,
    pub own: Vec<OwnEntry>,
    pub peer: Vec<PeerEntry>,
    pub buffered: BTreeMap<u64, PeerEntry>,
    /// Highest of our seqs the friend acknowledged.
    pub peer_ack: u64,
    /// Highest seq the friend said it had sent (its syncs).
    pub peer_sent_hi: u64,
    /// The friend's latest sync: its stamp, and the seq it said it had sent.
    pub peer_sync: Option<(u64, u64)>,
    /// The highest stamp of a friend's sync whose frames were all held.
    pub sync_horizon: Option<u64>,
    /// Not saved: the highest acknowledgement we have sent in this game.
    pub ack_sent: u64,
    /// Not saved: the friend's position in its latest sync (protocol 2):
    /// the moves played and the board's fingerprint (the next sync brings it again).
    pub peer_board: Option<(u16, [u8; super::message::BOARD_LEN])>,
    own_chain: Vec<[u8; 32]>,
    peer_chain: Vec<[u8; 32]>,
    own_moves: Vec<u16>,
    peer_moves: Vec<u16>,
}

fn chain_start(game: u32, role: Role) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"8th Rank online 1 log");
    h.update(game.to_be_bytes());
    h.update([role.rank()]);
    h.finalize().into()
}

fn chain_next(prev: &[u8; 32], message: &Message) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(prev);
    h.update([message.kind()]);
    h.update(message.log_body());
    h.finalize().into()
}

fn is_chat(message: &Message) -> bool {
    matches!(message, Message::Game(m) if m.is_chat())
}

/// A message's body as the session file keeps it: a chat's words only when
/// `chat_words` (a game the window has not been shown yet).
fn saved_body(message: &Message, chat_words: bool) -> Vec<u8> {
    if is_chat(message) && !chat_words {
        return Vec::new();
    }
    message
        .encode_body()
        .map(|b| b.to_vec())
        .unwrap_or_default()
}

/// A message read back from the session file (see [`saved_body`]): a chat
/// kept by its place only comes back with an empty text.
fn saved_message(kind: u8, body: &[u8]) -> Result<Message, Damaged> {
    if kind == super::message::kind::CHAT && body.is_empty() {
        return Ok(Message::Game(OnlineMessage::Chat {
            text: String::new(),
        }));
    }
    Message::decode(kind, &body_array(body)?).map_err(|_| Damaged("a message"))
}

fn is_move(message: &Message) -> bool {
    matches!(message, Message::Game(OnlineMessage::Move { .. }))
}

impl GameLog {
    pub fn new(game: u32, me: Role) -> GameLog {
        GameLog {
            game,
            me,
            own: Vec::new(),
            peer: Vec::new(),
            buffered: BTreeMap::new(),
            peer_ack: 0,
            peer_sent_hi: 0,
            peer_sync: None,
            sync_horizon: None,
            ack_sent: 0,
            peer_board: None,
            own_chain: vec![chain_start(game, me)],
            peer_chain: vec![chain_start(game, me.other())],
            own_moves: vec![0],
            peer_moves: vec![0],
        }
    }

    /// Highest seq received in order from the friend (our acknowledgement).
    pub fn recv_upto(&self) -> u64 {
        self.peer.len() as u64
    }

    /// Highest seq we have sent.
    pub fn sent_hi(&self) -> u64 {
        self.own.len() as u64
    }

    pub fn next_seq(&self) -> u64 {
        self.sent_hi() + 1
    }

    /// Our entries the friend has not acknowledged.
    pub fn unacked(&self) -> impl Iterator<Item = &OwnEntry> {
        self.own.iter().skip(self.peer_ack as usize)
    }

    pub fn unacked_count(&self) -> usize {
        self.own.len() - self.peer_ack as usize
    }

    /// Whether this game still needs a word from us: our frames waiting,
    /// the friend's frames we have not acknowledged yet, or a stamp to ask for.
    pub fn needs_sync(&self) -> bool {
        self.unacked_count() > 0
            || self.recv_upto() > self.ack_sent
            || self.wanted_report().is_some()
    }

    pub fn own_mut(&mut self, seq: u64) -> Option<&mut OwnEntry> {
        if seq == 0 {
            return None;
        }
        self.own.get_mut(seq as usize - 1)
    }

    pub fn own(&self, seq: u64) -> Option<&OwnEntry> {
        if seq == 0 {
            return None;
        }
        self.own.get(seq as usize - 1)
    }

    /// Adds our next entry (sealed by the caller with `next_seq`).
    pub fn push_own(&mut self, entry: OwnEntry) {
        debug_assert_eq!(entry.seq, self.next_seq());
        let next = chain_next(self.own_chain.last().expect("chain start"), &entry.message);
        self.own_chain.push(next);
        let moves =
            self.own_moves.last().copied().unwrap_or(0) + u16::from(is_move(&entry.message));
        self.own_moves.push(moves);
        self.own.push(entry);
    }

    /// The friend acknowledged our entries up to `ack` (never past what we sent).
    pub fn acknowledged(&mut self, ack: u64) -> bool {
        let ack = ack.min(self.sent_hi());
        if ack <= self.peer_ack {
            return false;
        }
        for e in &mut self.own[self.peer_ack as usize..ack as usize] {
            // Acknowledged frames are never sent again.
            e.frame = None;
        }
        self.peer_ack = ack;
        true
    }

    /// A friend's frame arrived.
    pub fn arrive(&mut self, entry: PeerEntry) -> Arrival {
        let seq = entry.seq;
        let known = if seq <= self.recv_upto() {
            Some(&self.peer[seq as usize - 1])
        } else {
            self.buffered.get(&seq)
        };
        if let Some(known) = known {
            return if known.frame_hash == entry.frame_hash {
                Arrival::Duplicate
            } else {
                Arrival::Conflict
            };
        }
        if seq > self.recv_upto() + MAX_BUFFERED_AHEAD {
            return Arrival::TooFar;
        }
        let mut entry = entry;
        entry.ack = entry.ack.min(self.sent_hi());
        if seq != self.recv_upto() + 1 {
            self.buffered.insert(seq, entry);
            return Arrival::Buffered;
        }
        let mut delivered = vec![seq];
        self.deliver(entry);
        while let Some(next) = self.buffered.remove(&(self.recv_upto() + 1)) {
            delivered.push(next.seq);
            self.deliver(next);
        }
        self.update_sync_horizon();
        Arrival::Delivered(delivered)
    }

    fn deliver(&mut self, entry: PeerEntry) {
        let next = chain_next(self.peer_chain.last().expect("chain start"), &entry.message);
        self.peer_chain.push(next);
        let moves =
            self.peer_moves.last().copied().unwrap_or(0) + u16::from(is_move(&entry.message));
        self.peer_moves.push(moves);
        self.peer_sent_hi = self.peer_sent_hi.max(entry.seq);
        self.peer.push(entry);
    }

    /// The friend's sync: its stamp and how many frames it had sent.
    /// The current position as this log holds it (for our `sync`): the
    /// moves played, and the fingerprint the latest of them carried (ours as
    /// our window computed it, the friend's as its window did and ours
    /// checked); the starting position's before any move.
    pub fn current_board(&self) -> (u16, [u8; super::message::BOARD_LEN]) {
        use super::message::{START_FEN4, board_from_hex, board_of};
        self.own
            .iter()
            .map(|e| &e.message)
            .chain(self.peer.iter().map(|e| &e.message))
            .filter_map(|m| match m {
                Message::Game(OnlineMessage::Move { ply, board, .. }) => {
                    Some((*ply, board_from_hex(board)?))
                }
                _ => None,
            })
            .max_by_key(|(ply, _)| *ply)
            .map_or((0, board_of(START_FEN4)), |(ply, board)| {
                ((ply + 1).min(u32::from(u16::MAX)) as u16, board)
            })
    }

    pub fn peer_synced(&mut self, stamp: u64, sent_hi: u64) {
        self.peer_sent_hi = self.peer_sent_hi.max(sent_hi);
        if self.peer_sync.is_none_or(|(t, _)| stamp >= t) {
            self.peer_sync = Some((stamp, sent_hi));
        }
        self.update_sync_horizon();
    }

    fn update_sync_horizon(&mut self) {
        if let Some((stamp, sent_hi)) = self.peer_sync
            && sent_hi <= self.recv_upto()
        {
            self.sync_horizon = Some(self.sync_horizon.map_or(stamp, |h| h.max(stamp)));
        }
    }

    /// Whether the friend has sent frames we do not hold (its syncs say so).
    pub fn missing_from_peer(&self) -> bool {
        self.peer_sent_hi > self.recv_upto()
    }

    /// The hash and move count of a cut, as the frame header carries them.
    pub fn cut_hash(&self, cut: Cut) -> Option<([u8; 8], u16)> {
        let (mine, theirs) = match self.me {
            Role::Creator => (cut.creator, cut.joiner),
            Role::Joiner => (cut.joiner, cut.creator),
        };
        let own = self.own_chain.get(mine as usize)?;
        let peer = self.peer_chain.get(theirs as usize)?;
        let (creator, joiner) = match self.me {
            Role::Creator => (own, peer),
            Role::Joiner => (peer, own),
        };
        let mut h = Sha256::new();
        h.update(creator);
        h.update(joiner);
        let full: [u8; 32] = h.finalize().into();
        let mut short = [0u8; 8];
        short.copy_from_slice(&full[..8]);
        let plies = self.own_moves[mine as usize].saturating_add(self.peer_moves[theirs as usize]);
        Some((short, plies))
    }

    /// A cut from our side's point of view: our entries 1..=mine, theirs 1..=theirs.
    pub fn cut(&self, mine: u64, theirs: u64) -> Cut {
        match self.me {
            Role::Creator => Cut {
                creator: mine,
                joiner: theirs,
            },
            Role::Joiner => Cut {
                creator: theirs,
                joiner: mine,
            },
        }
    }

    /// The stamps we hold for the friend's frames from `from` on (0: none).
    pub fn report(&self, from: u64, count: usize) -> Vec<u64> {
        (from.max(1)..)
            .take(count)
            .map(|seq| {
                self.peer
                    .get(seq as usize - 1)
                    .or_else(|| self.buffered.get(&seq))
                    .map_or(0, |e| e.stamp)
            })
            .collect()
    }

    /// The friend's report of the stamps of our frames from `from` on (its
    /// copy wins). A reported stamp must lie before the friend's first frame
    /// that acknowledged ours: a later one would move our move later and cost
    /// us time, so it is refused. An earlier one could only cost the friend;
    /// and the order stays causal anyway (`effective`). Returns whether
    /// anything changed, and the seqs refused.
    pub fn take_report(&mut self, from: u64, stamps: &[u64]) -> (bool, Vec<u64>) {
        let mut changed = false;
        let mut refused = Vec::new();
        for (i, &stamp) in stamps.iter().enumerate() {
            let seq = from + i as u64;
            if stamp == 0 || seq == 0 || seq > self.sent_hi() {
                continue;
            }
            let upper = self
                .peer
                .iter()
                .find(|p| p.ack >= seq)
                .map_or(u64::MAX, |p| p.stamp);
            if stamp >= upper {
                refused.push(seq);
                continue;
            }
            let e = &mut self.own[seq as usize - 1];
            if e.peer_stamp != Some(stamp) {
                e.peer_stamp = Some(stamp);
                changed = true;
            }
        }
        (changed, refused)
    }

    /// Our first frame whose stamp needs the friend's report: sent without a
    /// receipt more than once, or acknowledged without any receipt.
    pub fn wanted_report(&self) -> Option<u64> {
        self.own
            .iter()
            .find(|e| {
                !e.certain()
                    && e.peer_stamp.is_none()
                    && (e.uncertain || (e.receipt_stamp.is_none() && e.seq <= self.peer_ack))
            })
            .map(|e| e.seq)
    }

    /// Effective stamps: `(own, peer)` by seq index; `None` while unknown.
    pub fn effective(&self) -> (Vec<Option<u64>>, Vec<Option<u64>>) {
        let mut own: Vec<Option<u64>> = Vec::with_capacity(self.own.len());
        let mut peer: Vec<Option<u64>> = Vec::with_capacity(self.peer.len());
        // An entry depends on its side's previous entry and on the other side's
        // entry it acknowledged, which always came before it: walk both lists,
        // taking whichever entry's dependency is already done.
        while own.len() < self.own.len() || peer.len() < self.peer.len() {
            let own_ready =
                own.len() < self.own.len() && self.own[own.len()].ack as usize <= peer.len();
            let peer_ready =
                peer.len() < self.peer.len() && self.peer[peer.len()].ack as usize <= own.len();
            let (raw, ack, prev, other, list) = if own_ready {
                let e = &self.own[own.len()];
                (e.stamp(), e.ack, own.last().copied(), &peer, &mut own)
            } else if peer_ready {
                let e = &self.peer[peer.len()];
                (Some(e.stamp), e.ack, peer.last().copied(), &own, &mut peer)
            } else {
                // Not reachable with acknowledgements as kept here; stop safely.
                break;
            };
            let dep = if ack == 0 {
                Some(Some(0))
            } else {
                other.get(ack as usize - 1).map(|s| s.map(|t| t))
            };
            let value = match (raw, prev, dep) {
                (Some(raw), prev, Some(Some(dep))) => {
                    let after_prev = match prev {
                        None => Some(0),
                        Some(Some(p)) => Some(p + 1),
                        Some(None) => None,
                    };
                    after_prev.map(|p| raw.max(p).max(if ack == 0 { 0 } else { dep + 1 }))
                }
                _ => None,
            };
            list.push(value);
        }
        while own.len() < self.own.len() {
            own.push(None);
        }
        while peer.len() < self.peer.len() {
            peer.push(None);
        }
        (own, peer)
    }

    /// The game's messages in order, for the window: `(mine, seq, stamp,
    /// delivered, message)`, ordered by effective stamp, creator first, seq;
    /// our entries without a stamp last. Rust's own messages are left out.
    pub fn ordered(&self) -> Vec<(bool, u64, Option<u64>, bool, OnlineMessage)> {
        let (own_eff, peer_eff) = self.effective();
        let mut all: Vec<(bool, u64, Option<u64>, bool, OnlineMessage, Role)> = Vec::new();
        for (e, eff) in self.own.iter().zip(&own_eff) {
            if let Message::Game(m) = &e.message {
                let stamp = eff.or_else(|| e.stamp().filter(|_| false));
                all.push((
                    true,
                    e.seq,
                    stamp,
                    e.seq <= self.peer_ack,
                    m.clone(),
                    self.me,
                ));
            }
        }
        let mut last_chat = 0;
        for (e, eff) in self.peer.iter().zip(&peer_eff) {
            if let Message::Game(m) = &e.message {
                // While one of our stamps it depends on is unknown, show its
                // own stamp (the log is not settled then); chat lines still in
                // the order they were sent in (#131).
                let mut stamp = eff.unwrap_or(e.stamp);
                if m.is_chat() {
                    stamp = stamp.max(last_chat + 1);
                    last_chat = stamp;
                }
                all.push((false, e.seq, Some(stamp), true, m.clone(), self.me.other()));
            }
        }
        all.sort_by_key(|(_, seq, stamp, _, _, role)| {
            (stamp.is_none(), stamp.unwrap_or(0), role.rank(), *seq)
        });
        all.into_iter()
            .map(|(mine, seq, stamp, delivered, m, _)| (mine, seq, stamp, delivered, m))
            .collect()
    }

    /// Every stamp that can change the game final, nothing waiting after a
    /// gap, and nothing the friend's sync says it sent that we do not hold yet
    /// (a frame still on its way could fall before a deadline or an end:
    /// docs/online-play.md §9). What we sent after the last message that can
    /// change the game does not count: a rematch offer the relay has not
    /// answered yet leaves the result before it as it is (#147).
    pub fn settled(&self) -> bool {
        // Ours up to our last such message, or up to the last one that a
        // message of the friend's which can change the game had seen: the
        // order of those depends on them (`effective`).
        let ours = self.own.iter().rev().find(|e| changes_game(&e.message));
        let theirs = self.peer.iter().rev().find(|e| changes_game(&e.message));
        let upto = ours.map_or(0, |e| e.seq).max(theirs.map_or(0, |e| e.ack)) as usize;
        self.buffered.is_empty()
            && !self.missing_from_peer()
            && self.own[..upto].iter().all(OwnEntry::certain)
            && self.effective().0[..upto].iter().all(Option::is_some)
    }

    /// From the friend's frames alone: the relay time up to which every frame
    /// of theirs is held (the last one held in full order, or a sync whose
    /// "sent so far" we hold in full). Its own stamp, not the one it is shown with
    /// (`effective`): that one can rest on a later stamp of ours, which the friend's report
    /// takes back, and the friend's next frames can be stamped in between.
    pub fn peer_horizon(&self) -> Option<u64> {
        self.peer.last().map(|e| e.stamp).max(self.sync_horizon)
    }

    /// The highest checkable stamp held: a receipt and its frame's hash.
    pub fn best_floor(&self) -> Option<(u64, [u8; RECEIPT_LEN], [u8; 32])> {
        let own = self
            .own
            .iter()
            .filter_map(|e| Some((e.receipt_stamp?, e.receipt?, e.frame_hash)));
        let peer = self.peer.iter().map(|e| (e.stamp, e.receipt, e.frame_hash));
        own.chain(peer).max_by_key(|(t, _, _)| *t)
    }

    /// The latest of our moves (its seq), if any.
    pub fn last_own_move(&self) -> Option<&OwnEntry> {
        self.own.iter().rev().find(|e| is_move(&e.message))
    }

    /// Whether the log holds an accepted rematch: a `rematchAccept` from
    /// `by` answering an offer from the other side.
    pub fn rematch_agreed(&self) -> bool {
        let offered_by_me = self
            .own
            .iter()
            .any(|e| e.message == Message::Game(OnlineMessage::RematchOffer));
        let offered_by_peer = self
            .peer
            .iter()
            .any(|e| e.message == Message::Game(OnlineMessage::RematchOffer));
        let accepted_by_me = self
            .own
            .iter()
            .any(|e| e.message == Message::Game(OnlineMessage::RematchAccept));
        let accepted_by_peer = self
            .peer
            .iter()
            .any(|e| e.message == Message::Game(OnlineMessage::RematchAccept));
        // Two offers that crossed count as accepted (online-testing.md, 13).
        (offered_by_peer && accepted_by_me)
            || (offered_by_me && accepted_by_peer)
            || (offered_by_me && offered_by_peer)
    }

    /// Whether the friend has an offer of a rematch standing.
    pub fn peer_offered_rematch(&self) -> bool {
        self.peer
            .iter()
            .any(|e| e.message == Message::Game(OnlineMessage::RematchOffer))
    }

    /// The friend's frame's acknowledgement, and the sent-in-order view of
    /// its hash cut, are checked by the caller with [`GameLog::cut_hash`].
    pub fn peer_entry(&self, seq: u64) -> Option<&PeerEntry> {
        if seq == 0 {
            return None;
        }
        self.peer.get(seq as usize - 1)
    }
}

/// How a log is saved (`saved.rs`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedLog {
    pub game: u32,
    pub own: Vec<SavedOwn>,
    pub peer: Vec<SavedPeer>,
    pub buffered: Vec<SavedPeer>,
    pub peer_ack: u64,
    pub peer_sent_hi: u64,
    pub peer_sync: Option<(u64, u64)>,
    pub sync_horizon: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedOwn {
    pub seq: u64,
    pub kind: u8,
    #[serde(with = "hex_bytes")]
    pub body: Vec<u8>,
    pub ack: u64,
    #[serde(with = "hex_opt")]
    pub frame: Option<Vec<u8>>,
    #[serde(with = "hex_bytes")]
    pub frame_hash: Vec<u8>,
    #[serde(with = "hex_opt")]
    pub receipt: Option<Vec<u8>>,
    pub receipt_stamp: Option<u64>,
    pub peer_stamp: Option<u64>,
    pub uncertain: bool,
    pub sends_without_receipt: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedPeer {
    pub seq: u64,
    pub kind: u8,
    #[serde(with = "hex_bytes")]
    pub body: Vec<u8>,
    pub ack: u64,
    pub stamp: u64,
    #[serde(with = "hex_bytes")]
    pub receipt: Vec<u8>,
    #[serde(with = "hex_bytes")]
    pub frame_hash: Vec<u8>,
}

/// Why a saved log could not be read back.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("the saved online game is damaged: {0}")]
pub struct Damaged(pub &'static str);

fn body_array(body: &[u8]) -> Result<[u8; BODY_LEN], Damaged> {
    body.try_into().map_err(|_| Damaged("a message body"))
}

fn array<const N: usize>(bytes: &[u8], what: &'static str) -> Result<[u8; N], Damaged> {
    bytes.try_into().map_err(|_| Damaged(what))
}

impl SavedPeer {
    fn from_entry(e: &PeerEntry, chat_words: bool) -> SavedPeer {
        SavedPeer {
            seq: e.seq,
            kind: e.message.kind(),
            body: saved_body(&e.message, chat_words),
            ack: e.ack,
            stamp: e.stamp,
            receipt: e.receipt.to_vec(),
            frame_hash: e.frame_hash.to_vec(),
        }
    }

    fn to_entry(&self) -> Result<PeerEntry, Damaged> {
        Ok(PeerEntry {
            seq: self.seq,
            message: saved_message(self.kind, &self.body)?,
            ack: self.ack,
            stamp: self.stamp,
            receipt: array(&self.receipt, "a receipt")?,
            frame_hash: array(&self.frame_hash, "a frame hash")?,
        })
    }
}

impl GameLog {
    /// The log for the session file: chat by its place, never its words.
    pub fn save(&self) -> SavedLog {
        self.save_inner(false)
    }

    /// The log of a game the window has not been shown yet (a rematch the
    /// friend's app started first): whole, chat words included, so they
    /// still reach the window once the game starts here.
    pub fn save_unshown(&self) -> SavedLog {
        self.save_inner(true)
    }

    fn save_inner(&self, chat_words: bool) -> SavedLog {
        SavedLog {
            game: self.game,
            own: self
                .own
                .iter()
                .map(|e| SavedOwn {
                    seq: e.seq,
                    kind: e.message.kind(),
                    body: saved_body(&e.message, chat_words),
                    ack: e.ack,
                    frame: e.frame.clone(),
                    frame_hash: e.frame_hash.to_vec(),
                    receipt: e.receipt.map(|r| r.to_vec()),
                    receipt_stamp: e.receipt_stamp,
                    peer_stamp: e.peer_stamp,
                    uncertain: e.uncertain,
                    sends_without_receipt: e.sends_without_receipt,
                })
                .collect(),
            peer: self
                .peer
                .iter()
                .map(|e| SavedPeer::from_entry(e, chat_words))
                .collect(),
            // The friend's chat waiting after a gap is not kept: unacknowledged, it comes again.
            buffered: self
                .buffered
                .values()
                .filter(|e| chat_words || !is_chat(&e.message))
                .map(|e| SavedPeer::from_entry(e, chat_words))
                .collect(),
            peer_ack: self.peer_ack,
            peer_sent_hi: self.peer_sent_hi,
            peer_sync: self.peer_sync,
            sync_horizon: self.sync_horizon,
        }
    }

    pub fn restore(saved: &SavedLog, me: Role) -> Result<GameLog, Damaged> {
        let mut log = GameLog::new(saved.game, me);
        for (i, s) in saved.own.iter().enumerate() {
            if s.seq != i as u64 + 1 {
                return Err(Damaged("our entries are not in order"));
            }
            let frame = match &s.frame {
                Some(f) if f.len() != super::frame::FRAME_LEN => {
                    return Err(Damaged("a pending frame"));
                }
                other => other.clone(),
            };
            log.push_own(OwnEntry {
                seq: s.seq,
                message: saved_message(s.kind, &s.body)?,
                ack: s.ack,
                frame,
                frame_hash: array(&s.frame_hash, "a frame hash")?,
                receipt: s
                    .receipt
                    .as_deref()
                    .map(|r| array(r, "a receipt"))
                    .transpose()?,
                receipt_stamp: s.receipt_stamp,
                peer_stamp: s.peer_stamp,
                uncertain: s.uncertain,
                sends_without_receipt: s.sends_without_receipt,
                last_sent: None,
                receipt_conn: None,
                resend_at: None,
                resends: 0,
                undelivered: false,
                sent_conn: None,
            });
        }
        for (i, s) in saved.peer.iter().enumerate() {
            if s.seq != i as u64 + 1 {
                return Err(Damaged("the friend's entries are not in order"));
            }
            let mut entry = s.to_entry()?;
            entry.ack = entry.ack.min(log.sent_hi()); // as `arrive` does
            log.deliver(entry);
        }
        for s in &saved.buffered {
            if s.seq <= log.recv_upto() + 1 {
                return Err(Damaged("a waiting entry"));
            }
            let mut entry = s.to_entry()?;
            entry.ack = entry.ack.min(log.sent_hi());
            log.buffered.insert(s.seq, entry);
        }
        if saved.peer_ack > log.sent_hi() {
            return Err(Damaged("an acknowledgement"));
        }
        log.peer_ack = saved.peer_ack;
        log.peer_sent_hi = saved.peer_sent_hi;
        log.peer_sync = saved.peer_sync;
        log.sync_horizon = saved.sync_horizon;
        Ok(log)
    }
}

/// Bytes as lower-case hex in the session file.
pub mod hex_bytes {
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn encode(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    pub fn decode(text: &str) -> Option<Vec<u8>> {
        if !text.len().is_multiple_of(2) {
            return None;
        }
        (0..text.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(text.get(i..i + 2)?, 16).ok())
            .collect()
    }

    pub fn serialize<S: Serializer>(bytes: &[u8], s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&encode(bytes))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
        let text = String::deserialize(d)?;
        decode(&text).ok_or_else(|| serde::de::Error::custom("not hex"))
    }
}

pub mod hex_opt {
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(bytes: &Option<Vec<u8>>, s: S) -> Result<S::Ok, S::Error> {
        match bytes {
            Some(b) => s.serialize_some(&super::hex_bytes::encode(b)),
            None => s.serialize_none(),
        }
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Vec<u8>>, D::Error> {
        let text = Option::<String>::deserialize(d)?;
        text.map(|t| {
            super::hex_bytes::decode(&t).ok_or_else(|| serde::de::Error::custom("not hex"))
        })
        .transpose()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::online::message::MismatchOn;

    fn mv(ply: u32) -> Message {
        Message::Game(OnlineMessage::Move {
            ply,
            uci: "e2e4".into(),
            think_ms: 10,
            board: crate::online::message::TEST_BOARD.into(),
        })
    }

    fn own(seq: u64, message: Message, ack: u64, stamp: Option<u64>) -> OwnEntry {
        OwnEntry {
            seq,
            message,
            ack,
            frame: Some(vec![seq as u8; super::super::frame::FRAME_LEN]),
            frame_hash: [seq as u8; 32],
            receipt: stamp.map(|_| [1; 24]),
            receipt_stamp: stamp,
            peer_stamp: None,
            uncertain: false,
            sends_without_receipt: 1,
            last_sent: None,
            receipt_conn: None,
            resend_at: None,
            resends: 0,
            undelivered: false,
            sent_conn: None,
        }
    }

    fn peer(seq: u64, message: Message, ack: u64, stamp: u64) -> PeerEntry {
        PeerEntry {
            seq,
            message,
            ack,
            stamp,
            receipt: [2; 24],
            frame_hash: [seq as u8 + 100; 32],
        }
    }

    #[test]
    fn frames_after_a_gap_wait_and_duplicates_are_dropped() {
        let mut log = GameLog::new(1, Role::Creator);
        assert_eq!(log.arrive(peer(2, mv(1), 0, 20)), Arrival::Buffered);
        assert_eq!(log.arrive(peer(3, mv(3), 0, 30)), Arrival::Buffered);
        assert_eq!(log.recv_upto(), 0);
        assert_eq!(log.arrive(peer(2, mv(1), 0, 21)), Arrival::Duplicate);
        assert_eq!(
            log.arrive(peer(1, mv(0), 0, 10)),
            Arrival::Delivered(vec![1, 2, 3])
        );
        assert_eq!(log.recv_upto(), 3);
        assert!(log.buffered.is_empty());
        assert_eq!(log.arrive(peer(1, mv(0), 0, 99)), Arrival::Duplicate);
        // The first copy's stamp stays.
        assert_eq!(log.peer[0].stamp, 10);
        assert_eq!(log.peer[1].stamp, 20);
        let mut other = peer(2, mv(1), 0, 20);
        other.frame_hash = [0; 32];
        assert_eq!(log.arrive(other), Arrival::Conflict);
        assert_eq!(
            log.arrive(peer(3 + MAX_BUFFERED_AHEAD + 1, mv(9), 0, 1)),
            Arrival::TooFar
        );
    }

    #[test]
    fn acknowledgements_only_grow_and_drop_the_sealed_bytes() {
        let mut log = GameLog::new(1, Role::Joiner);
        for s in 1..=3 {
            log.push_own(own(s, mv(s as u32), 0, None));
        }
        assert_eq!(log.unacked_count(), 3);
        assert!(log.acknowledged(2));
        assert!(!log.acknowledged(1));
        assert_eq!(log.unacked_count(), 1);
        assert!(log.own[0].frame.is_none() && log.own[1].frame.is_none());
        assert!(log.own[2].frame.is_some());
        // An acknowledgement of frames never sent counts only what was sent.
        assert!(log.acknowledged(99));
        assert_eq!(log.peer_ack, 3);
        // A friend's frame cannot acknowledge more than we had sent.
        let mut log = GameLog::new(1, Role::Joiner);
        log.push_own(own(1, mv(0), 0, Some(5)));
        log.arrive(peer(1, mv(1), 7, 9));
        assert_eq!(log.peer[0].ack, 1);
    }

    #[test]
    fn the_log_is_ordered_by_stamp_creator_first_then_seq() {
        let mut log = GameLog::new(1, Role::Joiner);
        log.arrive(peer(1, mv(0), 0, 100));
        log.push_own(own(1, mv(1), 1, Some(200)));
        log.arrive(peer(
            2,
            Message::Game(OnlineMessage::DrawOffer { ply: 2 }),
            1,
            200,
        ));
        let order: Vec<(bool, u64, Option<u64>)> = log
            .ordered()
            .into_iter()
            .map(|(m, s, t, _, _)| (m, s, t))
            .collect();
        // Equal raw stamps: the friend's (creator's) second frame acknowledged
        // our frame, so its stamp is raised to one more.
        assert_eq!(
            order,
            vec![
                (false, 1, Some(100)),
                (true, 1, Some(200)),
                (false, 2, Some(201))
            ]
        );
    }

    #[test]
    fn equal_stamps_from_both_sides_order_creator_first_on_both_apps() {
        // After a relay restart two senders may share a stamp (contract §3.3).
        let a = mv(0);
        let b = Message::Game(OnlineMessage::DrawOffer { ply: 0 });
        let mut creator = GameLog::new(1, Role::Creator);
        let mut joiner = GameLog::new(1, Role::Joiner);
        creator.push_own(own(1, a.clone(), 0, Some(700)));
        joiner.push_own(own(1, b.clone(), 0, Some(700)));
        creator.arrive(peer(1, b, 0, 700));
        joiner.arrive(peer(1, a, 0, 700));
        let c: Vec<(Role, u64, Option<u64>)> = creator
            .ordered()
            .into_iter()
            .map(|(m, s, t, _, _)| (if m { Role::Creator } else { Role::Joiner }, s, t))
            .collect();
        let j: Vec<(Role, u64, Option<u64>)> = joiner
            .ordered()
            .into_iter()
            .map(|(m, s, t, _, _)| (if m { Role::Joiner } else { Role::Creator }, s, t))
            .collect();
        assert_eq!(c, j);
        assert_eq!(
            c,
            vec![(Role::Creator, 1, Some(700)), (Role::Joiner, 1, Some(700))]
        );
    }

    #[test]
    fn stamps_are_raised_to_respect_what_came_after_what() {
        // The relay restarted and its clock was behind: our second frame got
        // a lower raw stamp than our first. It is shown one after.
        let mut log = GameLog::new(1, Role::Creator);
        log.push_own(own(1, mv(0), 0, Some(500)));
        log.push_own(own(
            2,
            Message::Game(OnlineMessage::FlagClaim),
            0,
            Some(450),
        ));
        log.arrive(peer(1, mv(1), 2, 440));
        let (own_eff, peer_eff) = log.effective();
        assert_eq!(own_eff, vec![Some(500), Some(501)]);
        assert_eq!(peer_eff, vec![Some(502)]);
    }

    #[test]
    fn an_unknown_stamp_leaves_its_dependants_unknown_and_the_log_unsettled() {
        let mut log = GameLog::new(1, Role::Creator);
        log.push_own(own(1, mv(0), 0, None));
        log.arrive(peer(1, mv(1), 1, 300));
        let (own_eff, peer_eff) = log.effective();
        assert_eq!(own_eff, vec![None]);
        assert_eq!(peer_eff, vec![None]);
        assert!(!log.settled());
        let ordered = log.ordered();
        // The friend's entry shows its own stamp meanwhile; ours comes last.
        assert_eq!(ordered[0].2, Some(300));
        assert_eq!(ordered[1].2, None);
        log.own[0].receipt_stamp = Some(250);
        log.own[0].receipt = Some([1; 24]);
        assert!(log.settled());
    }

    /// What was sent after the last message that can change the game does not unsettle it (#147):
    /// every kind of message after a resignation, and each that can change a game does.
    #[test]
    fn only_messages_that_can_change_the_game_unsettle_the_log() {
        let game = |m: OnlineMessage| Message::Game(m);
        let after_the_end = [
            game(OnlineMessage::FlagClaim),
            game(OnlineMessage::RematchOffer),
            game(OnlineMessage::RematchAccept),
            game(OnlineMessage::RematchDecline),
            game(OnlineMessage::Leave),
            game(OnlineMessage::Chat { text: "gg".into() }),
            Message::Ready,
        ];
        let in_the_game = [
            mv(1),
            game(OnlineMessage::DrawOffer { ply: 1 }),
            game(OnlineMessage::DrawAccept { offer_seq: 1 }),
            game(OnlineMessage::DrawDecline { offer_seq: 1 }),
            game(OnlineMessage::Resign),
            game(OnlineMessage::Abort),
            game(OnlineMessage::BoardMismatch {
                ply: 1,
                on: MismatchOn::Move,
            }),
        ];
        let ended_with = |message: &Message, stamp: Option<u64>| {
            let mut log = GameLog::new(1, Role::Creator);
            log.push_own(own(1, mv(0), 0, Some(50)));
            log.arrive(peer(1, game(OnlineMessage::Resign), 1, 100));
            let mut last = own(2, message.clone(), 1, stamp);
            last.uncertain = true;
            log.push_own(last);
            log
        };
        for stamp in [None, Some(200)] {
            for m in &after_the_end {
                assert!(ended_with(m, stamp).settled(), "{m:?} {stamp:?}");
            }
            for m in &in_the_game {
                assert!(!ended_with(m, stamp).settled(), "{m:?} {stamp:?}");
            }
        }
    }

    /// A chat line without a certain time counts while something that can change the game came
    /// after it: their order depends on it.
    #[test]
    fn a_message_before_the_games_last_one_still_unsettles_the_log() {
        let chat = Message::Game(OnlineMessage::Chat { text: "hi".into() });
        // Ours after it.
        let mut log = GameLog::new(1, Role::Creator);
        log.push_own(own(1, chat.clone(), 0, None));
        assert!(log.settled());
        log.push_own(own(2, mv(0), 0, Some(50)));
        assert!(!log.settled());
        // The friend's, sent once it had seen it.
        let mut log = GameLog::new(1, Role::Creator);
        log.push_own(own(1, mv(0), 0, Some(50)));
        log.push_own(own(2, chat, 0, None));
        log.arrive(peer(1, mv(1), 1, 100));
        assert!(log.settled(), "the friend had not seen it");
        log.arrive(peer(2, Message::Game(OnlineMessage::Resign), 2, 200));
        assert!(!log.settled(), "the resignation comes after it");
    }

    #[test]
    fn the_receivers_copy_of_a_stamp_wins_within_causal_bounds() {
        let mut log = GameLog::new(1, Role::Creator);
        log.arrive(peer(1, mv(0), 0, 100));
        let mut e = own(1, mv(1), 1, Some(400));
        e.uncertain = true;
        log.push_own(e);
        log.arrive(peer(2, mv(2), 1, 500));
        assert_eq!(log.wanted_report(), Some(1));
        // At or after the friend's frame that acknowledged it (500): refused.
        assert_eq!(log.take_report(1, &[500]), (false, vec![1]));
        assert_eq!(log.take_report(1, &[700]), (false, vec![1]));
        assert_eq!(log.own[0].stamp(), Some(400));
        assert_eq!(log.take_report(1, &[300]), (true, vec![]));
        assert_eq!(log.own[0].stamp(), Some(300));
        assert!(log.own[0].certain());
        assert_eq!(log.wanted_report(), None);
        // Zeros (not held) and seqs we never sent are ignored.
        assert_eq!(log.take_report(1, &[0, 7, 8]), (false, vec![]));
        // Earlier than the frame it answered: taken (it costs only the
        // friend), and the order stays causal through `effective`.
        assert_eq!(log.take_report(1, &[90]), (true, vec![]));
        let (own_eff, _) = log.effective();
        assert_eq!(own_eff[0], Some(101));
    }

    #[test]
    fn an_acknowledged_frame_without_a_receipt_asks_for_a_report() {
        let mut log = GameLog::new(1, Role::Joiner);
        log.push_own(own(1, mv(0), 0, None));
        assert_eq!(log.wanted_report(), None, "its receipt may still come");
        log.acknowledged(1);
        assert_eq!(log.wanted_report(), Some(1));
    }

    #[test]
    fn reports_give_the_stamps_held_and_zero_for_the_rest() {
        let mut log = GameLog::new(1, Role::Joiner);
        log.arrive(peer(1, mv(0), 0, 10));
        log.arrive(peer(3, mv(2), 0, 30));
        assert_eq!(log.report(1, 4), vec![10, 0, 30, 0]);
        assert_eq!(log.report(0, 1), vec![10]);
    }

    #[test]
    fn cut_hashes_agree_between_the_two_sides_and_count_moves() {
        let mut creator = GameLog::new(1, Role::Creator);
        let mut joiner = GameLog::new(1, Role::Joiner);
        let a = mv(0);
        let b = mv(1);
        let c = Message::Game(OnlineMessage::DrawOffer { ply: 2 });
        creator.push_own(own(1, a.clone(), 0, Some(1)));
        joiner.arrive(peer(1, a, 0, 1));
        joiner.push_own(own(1, b.clone(), 1, Some(2)));
        creator.arrive(peer(1, b, 1, 2));
        creator.push_own(own(2, c.clone(), 1, Some(3)));
        joiner.arrive(peer(2, c, 1, 3));
        for (cr, jo) in [(0, 0), (1, 0), (1, 1), (2, 1)] {
            let from_creator = creator.cut_hash(creator.cut(cr, jo)).unwrap();
            let from_joiner = joiner.cut_hash(joiner.cut(jo, cr)).unwrap();
            assert_eq!(from_creator, from_joiner, "cut {cr},{jo}");
        }
        assert_eq!(creator.cut_hash(creator.cut(2, 1)).unwrap().1, 2);
        assert_eq!(creator.cut_hash(creator.cut(1, 0)).unwrap().1, 1);
        assert_ne!(
            creator.cut_hash(creator.cut(1, 1)).unwrap().0,
            creator.cut_hash(creator.cut(2, 1)).unwrap().0
        );
        assert_eq!(creator.cut_hash(creator.cut(3, 1)), None);
        // Another game's hashes differ.
        let other = GameLog::new(2, Role::Creator);
        assert_ne!(
            other.cut_hash(other.cut(0, 0)),
            creator.cut_hash(creator.cut(0, 0))
        );
    }

    #[test]
    fn the_peer_horizon_comes_from_frames_held_in_full_or_a_complete_sync() {
        let mut log = GameLog::new(1, Role::Creator);
        assert_eq!(log.peer_horizon(), None);
        log.arrive(peer(1, mv(0), 0, 100));
        assert_eq!(log.peer_horizon(), Some(100));
        // A sync at 300 saying 2 frames were sent, while we hold 1: no help.
        log.peer_synced(300, 2);
        assert_eq!(log.peer_horizon(), Some(100));
        assert!(log.missing_from_peer());
        log.arrive(peer(2, mv(2), 0, 200));
        assert_eq!(log.peer_horizon(), Some(300));
        assert!(!log.missing_from_peer());
        // A buffered frame does not count.
        log.arrive(peer(4, mv(4), 0, 400));
        assert_eq!(log.peer_horizon(), Some(300));
    }

    #[test]
    fn a_log_is_not_settled_while_the_friends_sync_says_a_frame_is_missing() {
        let mut log = GameLog::new(1, Role::Creator);
        log.push_own(own(1, mv(0), 0, Some(50)));
        log.arrive(peer(1, mv(1), 1, 100));
        assert!(log.settled());
        // The friend's sync (stamped 300) says it has sent 2 frames: the
        // second is on its way (or lost), and could be stamped before any
        // deadline we would judge. Every stamp we hold is final, yet the log
        // is not settled.
        log.peer_synced(300, 2);
        assert!(log.buffered.is_empty());
        assert!(log.own.iter().all(OwnEntry::certain));
        assert!(log.missing_from_peer());
        assert!(!log.settled());
        log.arrive(peer(2, Message::Game(OnlineMessage::Resign), 1, 200));
        assert!(log.settled());
    }

    #[test]
    fn crossing_rematch_offers_count_as_accepted() {
        let offer = Message::Game(OnlineMessage::RematchOffer);
        let mut log = GameLog::new(1, Role::Joiner);
        log.push_own(own(1, offer.clone(), 0, Some(1)));
        assert!(!log.rematch_agreed());
        log.arrive(peer(1, offer, 0, 2));
        assert!(log.rematch_agreed());
    }

    #[test]
    fn rematches_are_agreed_only_by_an_accept_answering_an_offer() {
        let offer = Message::Game(OnlineMessage::RematchOffer);
        let accept = Message::Game(OnlineMessage::RematchAccept);
        let mut log = GameLog::new(1, Role::Creator);
        log.arrive(peer(1, accept.clone(), 0, 5));
        assert!(!log.rematch_agreed());
        let mut log = GameLog::new(1, Role::Creator);
        log.push_own(own(1, offer.clone(), 0, Some(1)));
        log.arrive(peer(1, accept.clone(), 1, 5));
        assert!(log.rematch_agreed());
        let mut log = GameLog::new(1, Role::Creator);
        log.arrive(peer(1, offer, 0, 5));
        assert!(log.peer_offered_rematch());
        log.push_own(own(1, accept, 1, Some(6)));
        assert!(log.rematch_agreed());
    }

    /// Our offer was stamped twice (the app closed before the first receipt came), and the
    /// friend's answer has its own stamp between the two: it is shown after our second stamp,
    /// but the friend can have sent more since the answer, stamped before that. So the friend's
    /// frames are held only up to the answer's own stamp.
    #[test]
    fn the_peer_horizon_never_rests_on_a_stamp_of_ours() {
        let mut log = GameLog::new(1, Role::Creator);
        let offer = Message::Game(OnlineMessage::DrawOffer { ply: 0 });
        let answer = Message::Game(OnlineMessage::DrawAccept { offer_seq: 1 });
        log.push_own(own(1, offer, 0, Some(900)));
        log.arrive(peer(1, answer, 1, 300));
        assert_eq!(log.effective().1, vec![Some(901)]);
        assert_eq!(log.peer_horizon(), Some(300));
        log.peer_synced(400, 1);
        assert_eq!(log.peer_horizon(), Some(400));
    }

    #[test]
    fn the_best_floor_is_the_highest_checkable_stamp() {
        let mut log = GameLog::new(1, Role::Creator);
        assert_eq!(log.best_floor(), None);
        log.push_own(own(1, mv(0), 0, Some(50)));
        log.arrive(peer(1, mv(1), 1, 80));
        log.push_own(own(2, mv(2), 1, None));
        let (t, receipt, hash) = log.best_floor().unwrap();
        assert_eq!((t, receipt, hash), (80, [2; 24], [101; 32]));
    }

    #[test]
    fn a_log_saves_and_restores_exactly() {
        let mut log = GameLog::new(3, Role::Joiner);
        log.arrive(peer(1, mv(0), 0, 100));
        let mut e = own(1, mv(1), 1, Some(150));
        e.peer_stamp = Some(149);
        e.uncertain = true;
        e.sends_without_receipt = 2;
        log.push_own(e);
        log.push_own(own(2, Message::Game(OnlineMessage::FlagClaim), 1, None));
        log.arrive(peer(3, mv(4), 1, 300));
        log.acknowledged(1);
        log.peer_synced(250, 2);
        let saved = log.save();
        let json = serde_json::to_string(&saved).unwrap();
        let back: SavedLog = serde_json::from_str(&json).unwrap();
        let restored = GameLog::restore(&back, Role::Joiner).unwrap();
        assert_eq!(restored.save(), saved);
        assert_eq!(restored.ordered(), log.ordered());
        assert_eq!(
            restored.cut_hash(restored.cut(2, 1)),
            log.cut_hash(log.cut(2, 1))
        );
        assert!(
            restored.own[0].frame.is_none(),
            "acknowledged: no bytes kept"
        );
        assert!(restored.own[1].frame.is_some());
    }

    #[test]
    fn a_damaged_saved_log_is_refused() {
        let mut log = GameLog::new(1, Role::Creator);
        log.push_own(own(1, mv(0), 0, Some(1)));
        log.arrive(peer(1, mv(1), 1, 2));
        let good = log.save();
        let mut bad = good.clone();
        bad.own[0].seq = 2;
        assert!(GameLog::restore(&bad, Role::Creator).is_err());
        let mut bad = good.clone();
        bad.own[0].body = vec![1, 2];
        assert!(GameLog::restore(&bad, Role::Creator).is_err());
        let mut bad = good.clone();
        bad.own[0].kind = 0x7F;
        assert!(GameLog::restore(&bad, Role::Creator).is_err());
        let mut bad = good.clone();
        bad.own[0].frame = Some(vec![0; 10]);
        assert!(GameLog::restore(&bad, Role::Creator).is_err());
        let mut bad = good.clone();
        bad.peer[0].receipt = vec![0; 3];
        assert!(GameLog::restore(&bad, Role::Creator).is_err());
        let mut bad = good.clone();
        bad.peer[0].seq = 5;
        assert!(GameLog::restore(&bad, Role::Creator).is_err());
        let mut bad = good.clone();
        bad.peer_ack = 9;
        assert!(GameLog::restore(&bad, Role::Creator).is_err());
        let mut bad = good.clone();
        bad.buffered = vec![bad.peer[0].clone()];
        assert!(GameLog::restore(&bad, Role::Creator).is_err());
        assert!(
            serde_json::from_str::<SavedLog>(
                &serde_json::to_string(&good)
                    .unwrap()
                    .replace("\"frameHash\":\"", "\"frameHash\":\"zz")
            )
            .is_err()
        );
    }

    fn chat(text: &str) -> Message {
        Message::Game(OnlineMessage::Chat { text: text.into() })
    }

    #[test]
    fn a_saved_log_keeps_chat_by_its_place_never_its_words() {
        // Joiner: the friend's chat 1, our move, our chat (acknowledged), our
        // chat (still waiting), the friend's chat 3 after a gap (2 missing).
        let mut log = GameLog::new(1, Role::Joiner);
        log.arrive(peer(1, chat("hello from the creator"), 0, 100));
        log.push_own(own(1, mv(0), 1, Some(150)));
        log.push_own(own(2, chat("our acknowledged words"), 1, Some(160)));
        log.push_own(own(3, chat("our waiting words"), 1, None));
        log.acknowledged(2);
        assert_eq!(
            log.arrive(peer(3, chat("after the gap"), 2, 300)),
            Arrival::Buffered
        );
        let saved = log.save();
        let json = serde_json::to_string(&saved).unwrap();
        for words in [
            "hello from the creator",
            "our acknowledged words",
            "our waiting words",
            "after the gap",
        ] {
            assert!(!json.contains(words), "{words}");
            assert!(
                !json.contains(&hex_bytes::encode(words.as_bytes())),
                "{words} as hex"
            );
        }
        // Their places stay, with no words; our waiting chat keeps its sealed frame.
        assert_eq!(saved.peer[0].kind, super::super::message::kind::CHAT);
        assert!(saved.peer[0].body.is_empty());
        assert!(saved.own[1].body.is_empty() && saved.own[1].frame.is_none());
        assert!(saved.own[2].body.is_empty() && saved.own[2].frame.is_some());
        assert!(!saved.own[0].body.is_empty(), "a move keeps its body");
        // The friend's chat after the gap is not kept: it is not acknowledged, so it comes again.
        assert!(saved.buffered.is_empty());
        let back: SavedLog = serde_json::from_str(&json).unwrap();
        let restored = GameLog::restore(&back, Role::Joiner).unwrap();
        assert_eq!(restored.recv_upto(), 1);
        assert!(restored.buffered.is_empty());
        assert_eq!(restored.peer[0].message, chat(""));
        assert_eq!(restored.own[2].message, chat(""));
        assert_eq!(
            restored.own[2].frame, log.own[2].frame,
            "still sent again as sealed"
        );
        // The log hash does not change: it never counted the words.
        for (mine, theirs) in [(0, 0), (1, 1), (2, 1), (3, 1)] {
            assert_eq!(
                restored.cut_hash(restored.cut(mine, theirs)),
                log.cut_hash(log.cut(mine, theirs)),
                "cut {mine},{theirs}"
            );
        }
        assert_eq!(restored.save(), saved);
        // The same entries in the same order, the chat words gone.
        let blank = |v: Vec<(bool, u64, Option<u64>, bool, OnlineMessage)>| {
            v.into_iter()
                .map(|(m, s, t, d, msg)| {
                    let msg = match msg {
                        OnlineMessage::Chat { .. } => OnlineMessage::Chat {
                            text: String::new(),
                        },
                        other => other,
                    };
                    (m, s, t, d, msg)
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(restored.ordered(), blank(log.ordered()));
        // The friend's chat after the gap comes again, and fills in as before.
        let mut restored = restored;
        assert_eq!(
            restored.arrive(peer(3, chat("after the gap"), 2, 300)),
            Arrival::Buffered
        );
        assert_eq!(
            restored.arrive(peer(2, mv(1), 1, 200)),
            Arrival::Delivered(vec![2, 3])
        );
        assert_eq!(restored.peer[2].message, chat("after the gap"));
    }

    /// #131: the friend's chat lines are shown in the order they were sent in, also while one of our
    /// stamps is unknown. Our first line went out twice and has the stamp of its second copy; the
    /// friend's first line had seen it, and its second one a move of ours with no receipt yet.
    #[test]
    fn the_friends_chat_lines_keep_their_order_while_a_stamp_is_unknown() {
        let mut log = GameLog::new(1, Role::Joiner);
        log.push_own(own(1, chat("hi"), 0, Some(900)));
        log.push_own(own(2, mv(1), 0, None));
        log.arrive(peer(1, chat("hello"), 1, 400));
        log.arrive(peer(2, chat("good luck"), 2, 500));
        let friends: Vec<u64> = log.ordered().iter().filter(|e| !e.0).map(|e| e.1).collect();
        assert_eq!(friends, vec![1, 2]);
    }

    #[test]
    fn two_logs_with_other_words_in_one_chat_hash_the_same() {
        let mut a = GameLog::new(1, Role::Creator);
        let mut b = GameLog::new(1, Role::Creator);
        a.push_own(own(1, chat("one thing"), 0, Some(1)));
        b.push_own(own(1, chat("another"), 0, Some(1)));
        assert_eq!(a.cut_hash(a.cut(1, 0)), b.cut_hash(b.cut(1, 0)));
        // A chat is still an entry: the hash of a log with one differs from one without.
        let empty = GameLog::new(1, Role::Creator);
        assert_ne!(a.cut_hash(a.cut(1, 0)), empty.cut_hash(empty.cut(0, 0)));
        // And a chat is not a move: the ply count stays.
        assert_eq!(a.cut_hash(a.cut(1, 0)).unwrap().1, 0);
    }

    #[test]
    fn a_saved_waiting_entry_never_acknowledges_more_than_we_sent() {
        let mut log = GameLog::new(1, Role::Creator);
        log.push_own(own(1, chat("hello"), 0, Some(1)));
        log.arrive(peer(2, chat("after a gap"), 1, 300));
        let mut saved = log.save_unshown();
        saved.buffered[0].ack = 99;
        let back = GameLog::restore(&saved, Role::Creator).unwrap();
        assert_eq!(back.buffered[&2].ack, 1);
    }

    #[test]
    fn a_game_not_shown_yet_is_saved_whole_until_it_starts_here() {
        // The friend's rematch began on their app first: its chat arrived
        // before the game started here, so the window has not seen it.
        let mut log = GameLog::new(2, Role::Creator);
        log.arrive(peer(1, chat("rematch, and good luck"), 0, 100));
        log.arrive(peer(3, chat("after a gap"), 0, 300));
        let saved = log.save_unshown();
        assert_eq!(saved.peer[0].body.len(), BODY_LEN);
        assert_eq!(saved.buffered.len(), 1);
        let back = GameLog::restore(&saved, Role::Creator).unwrap();
        assert_eq!(back.peer[0].message, chat("rematch, and good luck"));
        assert_eq!(back.buffered[&3].message, chat("after a gap"));
        // Once shown, the usual save keeps no words.
        let shown = back.save();
        assert!(shown.peer[0].body.is_empty() && shown.buffered.is_empty());
        // Words that do not read as a chat message: damaged.
        let mut bad = saved.clone();
        bad.peer[0].body = vec![0; BODY_LEN];
        assert_eq!(
            GameLog::restore(&bad, Role::Creator).unwrap_err(),
            Damaged("a message")
        );
    }

    #[test]
    fn hex_round_trips_and_refuses_bad_text() {
        assert_eq!(hex_bytes::encode(&[0, 15, 255]), "000fff");
        assert_eq!(hex_bytes::decode("000fff"), Some(vec![0, 15, 255]));
        assert_eq!(hex_bytes::decode("0"), None);
        assert_eq!(hex_bytes::decode("zz"), None);
        assert_eq!(hex_bytes::decode("é1"), None);
    }
}

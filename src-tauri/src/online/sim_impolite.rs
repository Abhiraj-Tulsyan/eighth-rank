//! Tests only: impolite players, and the traces of what their windows saw
//! (docs/online-testing.md §6.2, item 4; research-online-robustness.md §3.4).
//!
//! The polite players of `sim.rs` never act near a deadline: only the loser
//! offers a rematch, nobody moves in their last second, and offers never
//! cross moves. The races behind G1 and G2 live exactly there. These players
//! play a short time control (1+2) through a real game's moves and:
//!
//! - move in the last 0.1–1 s of their clock as their window shows it, now
//!   and then a little after it (a frozen window, a modified app);
//! - resign as their flag falls, within 0.4 s either side of it;
//! - go away and come back in a time scramble (the line dies; back in 0.3–6 s);
//! - offer draws just before or just after their move, or on the friend's
//!   move, and accept or decline the friend's offers late, so answers and
//!   offers cross moves;
//! - press Rematch within 0.3 s of seeing the game over, both of them, so the
//!   offers often cross; then their window sends one accept (G3).
//!
//! The players decide from a small copy of the window's rules ([`judge`]):
//! whose move, the clocks, the end and whether it is final. The real rules
//! are the window's own: every Log event each window got is recorded
//! ([`Net::record_event`], a compact delta per event) and replayed through
//! `log.ts` for both seats by `src/features/online/simTraces.test.ts`, which
//! checks that both apps end with the same games, that a final result never
//! changes, and that the clocks agree. A sample of seeds is committed
//! (`src/test/fixtures/online-sim-traces.json.gz`, checked to be current by
//! `the_impolite_sample_is_current`); one seed's story by hand with
//! `replay_one_impolite_seed`.

use std::collections::BTreeMap;

use serde_json::{Value, json};

use super::*;

/// The moves every impolite game plays, in turn: the first 160 plies of
/// Carlsen – Nepomniachtchi, World Championship 2021, game 6 (the app's
/// `src/features/learn/data/world-championships.pgn`), castling written as
/// the window writes it. No position in them ends the game (no mate,
/// stalemate, dead position, threefold repetition or 50 moves), and both
/// sides keep mating material, so a flag is always a loss (FIDE 6.9).
pub const LONG_LINE: [&str; 160] = [
    "d2d4", "g8f6", "g1f3", "d7d5", "g2g3", "e7e6", "f1g2", "f8e7", "e1g1", "e8g8", "b2b3", "c7c5",
    "d4c5", "e7c5", "c2c4", "d5c4", "d1c2", "d8e7", "b1d2", "b8c6", "d2c4", "b7b5", "c4e5", "c6b4",
    "c2b2", "c8b7", "a2a3", "b4c6", "e5d3", "c5b6", "c1g5", "f8d8", "g5f6", "g7f6", "a1c1", "c6d4",
    "f3d4", "b6d4", "b2a2", "b7g2", "g1g2", "e7b7", "g2g1", "b7e4", "a2c2", "a7a5", "f1d1", "g8g7",
    "d1d2", "a8c8", "c2c8", "d8c8", "c1c8", "e4d5", "b3b4", "a5a4", "e2e3", "d4e5", "h2h4", "h7h5",
    "g1h2", "e5b2", "c8c5", "d5d6", "d2d1", "b2a3", "c5b5", "d6d7", "b5c5", "e6e5", "c5c2", "d7d5",
    "d1d2", "d5b3", "c2a2", "e5e4", "d3c5", "b3b4", "c5e4", "b4b3", "a2c2", "a3f8", "e4c5", "b3b5",
    "c5d3", "a4a3", "d3f4", "b5a5", "c2a2", "f8b4", "d2d3", "g7h6", "d3d1", "a5a4", "d1a1", "b4d6",
    "h2g1", "a4b3", "f4e2", "b3d3", "e2d4", "h6h7", "g1h2", "d3e4", "a2a3", "e4h4", "h2g1", "h4e4",
    "a3a4", "d6e5", "d4e2", "e4c2", "a1a2", "c2b3", "g1g2", "b3d5", "f2f3", "d5d1", "f3f4", "e5c7",
    "g2f2", "c7b6", "a2a1", "d1b3", "a4e4", "h7g7", "e4e8", "f6f5", "a1a8", "b3b4", "a8c8", "b6a5",
    "c8c1", "a5b6", "e8e5", "b4b3", "e5e8", "b3d5", "c1c8", "d5h1", "c8c1", "h1d5", "c1b1", "b6a7",
    "e8e7", "a7c5", "e7e5", "d5d3", "b1b7", "d3c2", "b7b5", "c5a7", "b5a5", "a7b6", "a5b5", "b6a7",
    "e5f5", "c2d3", "f5f7", "g7f7",
];

/// The impolite rooms' time control: 1 minute and 2 s a move, so time
/// scrambles come within a game, and last several moves.
pub const IMPOLITE_CONTROL: TimeControl = TimeControl {
    minutes: 1,
    increment: 2,
};

/// What ended a game, as the players need it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ending {
    /// This colour's flag fell.
    Flag(Color),
    Resigned(Role),
    Draw,
    /// Anything else (an abort, a move that is not legal, boards that differ):
    /// honest impolite players never cause one.
    Other,
}

/// A game as the window's `log.ts` works it out, the parts the players act
/// on. Mirrors `replay`, `withHorizon` and `endIsFinal`; the real ones are
/// run on the recorded traces.
#[derive(Debug, Clone, Default)]
pub struct Judged {
    pub plies: u32,
    /// Time left (ms) after the last move: White's, then Black's.
    pub left: [i64; 2],
    /// The relay's stamp of the last move: the side to move's clock runs from it.
    pub since: Option<u64>,
    pub end: Option<Ending>,
    /// The end waits for this seat's frames up to this time (a flag: the
    /// flagged side's; an end a frame decided: the other side's, up to it).
    pub proof: Option<(Role, u64)>,
    /// The end can no longer change.
    pub final_: bool,
    /// The draw offer standing: who made it, and its seq.
    pub draw_offer: Option<(Role, u64)>,
    /// Whose last offer was declined (they offer again after their next move), by role rank.
    pub draw_blocked: [bool; 2],
    pub rematch_offer: Option<Role>,
    pub rematch_agreed: bool,
    pub left_room: bool,
}

const fn idx(c: Color) -> usize {
    match c {
        Color::White => 0,
        Color::Black => 1,
    }
}

impl Judged {
    /// The side to move while the game goes on.
    pub fn to_move(&self) -> Color {
        if self.plies.is_multiple_of(2) {
            Color::White
        } else {
            Color::Black
        }
    }

    /// When the side to move's flag falls (relay ms), while a clock runs.
    pub fn deadline(&self) -> Option<u64> {
        let since = self.since?;
        let left = self.left[idx(self.to_move())];
        Some((since as i64 + left + LAG_MS).max(0) as u64)
    }
}

/// The game a window's log describes (see [`Judged`]). `me` is this window's
/// seat, `mine` its colour in this game.
pub fn judge(
    view: &[OnlineLogEntry],
    settled: bool,
    horizon: Option<u64>,
    me: Role,
    mine: Color,
    control: TimeControl,
) -> Judged {
    let start = i64::from(control.minutes) * 60_000;
    let increment = i64::from(control.increment) * 1_000;
    let mut j = Judged {
        left: [start, start],
        ..Judged::default()
    };
    let color_of = |role: Role| if role == me { mine } else { mine.other() };
    let role_of = |color: Color| if color == mine { me } else { me.other() };
    for e in view {
        let Some(t) = e.stamp else { continue };
        if e.message.is_chat() {
            continue;
        }
        let sender = if e.mine { me } else { me.other() };
        // Any frame at or after the deadline settles the flag first.
        if j.end.is_none()
            && let Some(due) = j.deadline()
            && t >= due
        {
            let flagged = j.to_move();
            j.end = Some(Ending::Flag(flagged));
            j.proof = Some((role_of(flagged), due));
        }
        if j.end.is_some() {
            if j.left_room || j.rematch_agreed || j.end == Some(Ending::Other) {
                continue;
            }
            match e.message {
                OnlineMessage::RematchOffer => match j.rematch_offer {
                    Some(by) if by != sender => {
                        j.rematch_offer = None;
                        j.rematch_agreed = true;
                    }
                    Some(_) => {}
                    None => j.rematch_offer = Some(sender),
                },
                OnlineMessage::RematchAccept if j.rematch_offer.is_some_and(|b| b != sender) => {
                    j.rematch_offer = None;
                    j.rematch_agreed = true;
                }
                OnlineMessage::RematchDecline if j.rematch_offer.is_some_and(|b| b != sender) => {
                    j.rematch_offer = None;
                }
                OnlineMessage::Leave => {
                    j.rematch_offer = None;
                    j.left_room = true;
                }
                _ => {}
            }
            continue;
        }
        match &e.message {
            OnlineMessage::Move { ply, think_ms, .. } => {
                let mover = color_of(sender);
                if *ply != j.plies || mover != j.to_move() {
                    j.end = Some(Ending::Other);
                    continue;
                }
                let m = idx(mover);
                if let Some(since) = j.since {
                    let elapsed = (t as i64 - since as i64).max(0);
                    let charged = elapsed.min(i64::from(*think_ms).max(elapsed - LAG_MS));
                    if t as i64 >= since as i64 + j.left[m] + LAG_MS || charged > j.left[m] {
                        j.end = Some(Ending::Flag(mover));
                        j.proof = Some((sender, t));
                        continue;
                    }
                    j.left[m] = j.left[m] - charged + increment;
                } else {
                    // The clocks start after White's first move.
                    j.left[m] += increment;
                }
                j.since = Some(t);
                j.plies += 1;
                // A move declines the friend's offer standing against the mover.
                if let Some((by, _)) = j.draw_offer
                    && by != sender
                {
                    j.draw_offer = None;
                    j.draw_blocked[usize::from(by.rank())] = true;
                }
                j.draw_blocked[usize::from(sender.rank())] = false;
            }
            OnlineMessage::Resign => j.end = Some(Ending::Resigned(sender)),
            OnlineMessage::DrawOffer { .. } => match j.draw_offer {
                Some((by, _)) if by != sender => j.end = Some(Ending::Draw),
                Some(_) => {}
                None if j.draw_blocked[usize::from(sender.rank())] => {}
                None => j.draw_offer = Some((sender, e.seq)),
            },
            OnlineMessage::DrawAccept { offer_seq } => {
                if j.draw_offer
                    .is_some_and(|(by, seq)| by != sender && seq == *offer_seq)
                {
                    j.end = Some(Ending::Draw);
                }
            }
            OnlineMessage::DrawDecline { offer_seq } => {
                if let Some((by, seq)) = j.draw_offer
                    && by != sender
                    && seq == *offer_seq
                {
                    j.draw_offer = None;
                    j.draw_blocked[usize::from(by.rank())] = true;
                }
            }
            OnlineMessage::Abort | OnlineMessage::BoardMismatch { .. } => {
                j.end = Some(Ending::Other);
            }
            _ => {}
        }
        if j.end.is_some() {
            j.draw_offer = None;
            // Decided by this frame: the other side's frames up to it could come first.
            j.proof = Some((sender.other(), t.saturating_sub(1)));
        }
    }
    // The flag the horizon decides: relay time is known to be past the deadline.
    if j.end.is_none()
        && let (Some(due), Some(h)) = (j.deadline(), horizon)
        && due < h
    {
        let flagged = j.to_move();
        j.end = Some(Ending::Flag(flagged));
        j.proof = Some((role_of(flagged), due));
    }
    j.final_ = j.end.is_some()
        && settled
        && j.proof
            .is_none_or(|(seat, at)| seat == me || horizon.is_some_and(|h| at < h));
    j
}

/// How a turn is played.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Timing {
    /// A move after a usual think, or a long one.
    Usual,
    /// A move in the last 0.1–1 s of the clock as the window shows it.
    LastSecond,
    /// A move a little after the clock showed zero.
    AfterZero,
    /// Resigning within 0.4 s of the flag, either side.
    ResignAtFlag,
}

/// What a player does on its turn, decided once a turn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    pub game: u32,
    pub plies: u32,
    /// When (sim ms), and how.
    pub at: u64,
    pub timing: Timing,
    pub offer_before: bool,
    pub offer_after: bool,
}

/// What the impolite players did in a room (each must happen in a run).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Rudeness {
    /// Moves sent in the last 0.1–1 s of the clock as shown, and after zero.
    pub last_second: u32,
    pub after_zero: u32,
    /// Resignations sent as the flag falls.
    pub resign_at_flag: u32,
    /// Resignations sent on the friend's turn as its flag nears (#74).
    pub resign_on_friends_turn: u32,
    /// Times a player went away in a time scramble (and came back).
    pub away_in_scramble: u32,
    /// Draw offers sent with a move (just before or after it) or on the friend's turn.
    pub offers: u32,
    /// Late answers to the friend's draw offers: accepted, declined.
    pub accepts: u32,
    pub declines: u32,
    /// Flag claims.
    pub claims: u32,
    /// Rematch offers, and accepts the window sent for two offers that crossed (G3).
    pub rematch_offers: u32,
    pub crossed_rematch_accepts: u32,
}

impl Rudeness {
    pub fn add(&mut self, o: &Rudeness) {
        self.last_second += o.last_second;
        self.after_zero += o.after_zero;
        self.resign_at_flag += o.resign_at_flag;
        self.resign_on_friends_turn += o.resign_on_friends_turn;
        self.away_in_scramble += o.away_in_scramble;
        self.offers += o.offers;
        self.accepts += o.accepts;
        self.declines += o.declines;
        self.claims += o.claims;
        self.rematch_offers += o.rematch_offers;
        self.crossed_rematch_accepts += o.crossed_rematch_accepts;
    }
}

/// How a draw offer of the friend's is answered: when, and with what (None: left to lapse).
pub type Answer = Option<(bool, u64)>;

impl Net {
    /// The window's view of `game` on `app`, judged (see [`judge`]).
    pub fn judged(&self, app: usize, game: u32) -> Option<Judged> {
        let p = &self.apps[app].player;
        let mine = *p.color.get(&game)?;
        let view = p.view.get(&game)?;
        let (settled, horizon) = p.evidence.get(&game).copied().unwrap_or((false, None));
        Some(judge(
            view,
            settled,
            horizon,
            self.apps[app].role,
            mine,
            self.time_control,
        ))
    }

    /// The relay's time now as `app`'s window estimates it, and the one-way
    /// time up (from its latest `clock` event).
    fn estimate(&self, app: usize) -> Option<(i64, i64)> {
        match self.apps[app].player.clock {
            Some(OnlineEvent::Clock {
                offset_ms, up_ms, ..
            }) => Some((offset_ms, up_ms as i64)),
            _ => None,
        }
    }

    /// An impolite player's step (see the module comment).
    pub(super) fn play_impolite(&mut self, app: usize) {
        let now = self.now;
        let p = self.apps[app].player.clone();
        let game = p.game;
        let me = self.apps[app].role;
        let Some(j) = self.judged(app, game) else {
            return;
        };
        let Some(&mine) = p.color.get(&game) else {
            return;
        };
        let view = p.view.get(&game).cloned().unwrap_or_default();
        if j.end.is_some() {
            return self.after_game(app, game, &j, &view);
        }
        // The friend's draw offer: answered late, now and then after a move of ours (crossing).
        if let Some((by, seq)) = j.draw_offer
            && by != me
            && !self.apps[app]
                .player
                .draw_answers
                .contains_key(&(game, seq))
        {
            let answer = match self.rude.between(0, 10) {
                0..=2 => Some((true, now + self.rude.between(0, 2_000))),
                3..=6 => Some((false, now + self.rude.between(0, 2_000))),
                _ => None,
            };
            self.apps[app]
                .player
                .draw_answers
                .insert((game, seq), answer);
        }
        let due_answers: Vec<((u32, u64), bool)> = self.apps[app]
            .player
            .draw_answers
            .iter()
            .filter_map(|(k, a)| a.filter(|(_, at)| *at <= now).map(|(yes, _)| (*k, yes)))
            .filter(|((g, _), _)| *g == game)
            .collect();
        for ((g, seq), yes) in due_answers {
            self.apps[app].player.draw_answers.insert((g, seq), None);
            let answer = if yes {
                OnlineMessage::DrawAccept { offer_seq: seq }
            } else {
                OnlineMessage::DrawDecline { offer_seq: seq }
            };
            if self.send(app, answer) {
                if yes {
                    self.rudeness.accepts += 1;
                } else {
                    self.rudeness.declines += 1;
                }
            }
            if self.apps[app].session.is_none() {
                return;
            }
        }
        // Answers meant for an earlier game are never sent.
        self.apps[app]
            .player
            .draw_answers
            .retain(|(g, _), _| *g >= game);
        let next_answer = self.apps[app]
            .player
            .draw_answers
            .values()
            .filter_map(|a| a.map(|(_, at)| at))
            .min();
        if let Some(at) = next_answer {
            self.at(at.max(now + 1), Event::Player(app));
        }
        if j.to_move() == mine {
            self.my_turn(app, game, &j, mine);
        } else {
            self.friends_turn(app, &j, mine);
        }
    }

    /// The friend is to move: claim its flag when relay time passes its
    /// deadline (again a second later), and now and then offer a draw.
    fn friends_turn(&mut self, app: usize, j: &Judged, mine: Color) {
        let now = self.now;
        let me = self.apps[app].role;
        if j.draw_offer.is_none() && !j.draw_blocked[usize::from(me.rank())] && self.rude.chance(15)
        {
            if self.send(app, OnlineMessage::DrawOffer { ply: j.plies }) {
                self.rudeness.offers += 1;
            }
            if self.apps[app].session.is_none() {
                return;
            }
        }
        let (Some(due), Some((offset, _))) = (j.deadline(), self.estimate(app)) else {
            return;
        };
        debug_assert_ne!(j.to_move(), mine);
        let at = (due as i64 - offset).max(0) as u64;
        // Now and then resigns as the friend's flag nears, before it falls. The friend may be
        // away in its scramble: its own late move can come back to it before this resignation,
        // which is stamped before its deadline (#74). Rolled once per turn of the friend.
        let key = (self.apps[app].player.game, j.plies);
        if self.apps[app].player.friend_turn_resign.map(|(k, _)| k) != Some(key) {
            let mut resign_at = None;
            if at > now + 200 && self.rude.chance(150) {
                let before = self.rude.between(200, (at - now).min(3_000));
                resign_at = Some(at - before);
            }
            self.apps[app].player.friend_turn_resign = Some((key, resign_at));
            if let Some(t) = resign_at {
                self.at(t, Event::Player(app));
            }
        }
        if let Some((k, Some(t))) = self.apps[app].player.friend_turn_resign
            && k == key
            && now >= t
        {
            self.apps[app].player.friend_turn_resign = Some((key, None));
            if self.send(app, OnlineMessage::Resign) {
                self.rudeness.resign_on_friends_turn += 1;
            }
            return;
        }
        let next = at.max(self.apps[app].player.last_claim + 1_000);
        if now >= next {
            self.apps[app].player.last_claim = now;
            if self.send(app, OnlineMessage::FlagClaim) {
                self.rudeness.claims += 1;
            }
            self.at(now + 1_000, Event::Player(app));
        } else {
            self.at(next, Event::Player(app));
        }
    }

    /// This player is to move: plan the turn once, then carry it out.
    fn my_turn(&mut self, app: usize, game: u32, j: &Judged, mine: Color) {
        let now = self.now;
        let p = &self.apps[app].player;
        if p.ply_sent == Some((game, j.plies)) {
            return;
        }
        let Some(turn) = p
            .turn
            .filter(|(g, n, _)| (*g, *n as u32) == (game, j.plies))
        else {
            return;
        };
        let turn_since = turn.2;
        // Our move for this ply is in the log already, not stamped yet (the
        // window shows it at once): nothing to play.
        let pending = p.view.get(&game).is_some_and(|v| {
            v.iter().any(|e| {
                e.mine && matches!(e.message, OnlineMessage::Move { ply, .. } if ply == j.plies)
            })
        });
        if pending {
            return;
        }
        let plan = match p.plan.clone() {
            Some(plan) if (plan.game, plan.plies) == (game, j.plies) => plan,
            _ => {
                let plan = self.plan_turn(app, game, j, mine, turn_since);
                if plan.is_none() {
                    return;
                }
                let plan = plan.unwrap();
                self.apps[app].player.plan = Some(plan.clone());
                plan
            }
        };
        if now < plan.at {
            self.at(plan.at, Event::Player(app));
            return;
        }
        self.apps[app].player.plan = None;
        self.apps[app].player.ply_sent = Some((game, j.plies));
        if plan.offer_before && j.draw_offer.is_none() {
            if self.send(app, OnlineMessage::DrawOffer { ply: j.plies }) {
                self.rudeness.offers += 1;
            }
            if self.apps[app].session.is_none() {
                return;
            }
        }
        let wanted = self.apps[app]
            .player
            .plies_wanted
            .get(&game)
            .copied()
            .unwrap_or(LONG_LINE.len() as u32)
            .min(LONG_LINE.len() as u32);
        let at_flag = plan.timing == Timing::ResignAtFlag;
        if at_flag || j.plies >= wanted {
            if self.send(app, OnlineMessage::Resign) && at_flag {
                self.rudeness.resign_at_flag += 1;
            }
            return;
        }
        let view = self.apps[app]
            .player
            .view
            .get(&game)
            .cloned()
            .unwrap_or_default();
        let mut line = moves_by_ply(&view);
        let uci = LONG_LINE[j.plies as usize].to_owned();
        line.push(uci.clone());
        let mv = OnlineMessage::Move {
            ply: j.plies,
            uci,
            think_ms: now.saturating_sub(turn_since).min(u64::from(u32::MAX)) as u32,
            board: sim_board(&line),
        };
        if !self.send(app, mv) {
            // Refused (too many waiting): the turn is tried again.
            self.apps[app].player.ply_sent = None;
            self.at(now + 1_000, Event::Player(app));
            return;
        }
        match plan.timing {
            Timing::LastSecond => self.rudeness.last_second += 1,
            Timing::AfterZero => self.rudeness.after_zero += 1,
            _ => {}
        }
        if plan.offer_after && self.send(app, OnlineMessage::DrawOffer { ply: j.plies + 1 }) {
            self.rudeness.offers += 1;
        }
    }

    /// The turn's plan: when to move, how rudely (see the module comment).
    /// None when the player went away instead (it comes back and plans again).
    fn plan_turn(
        &mut self,
        app: usize,
        game: u32,
        j: &Judged,
        mine: Color,
        turn_since: u64,
    ) -> Option<Plan> {
        let now = self.now;
        let left = j.left[idx(mine)];
        // Where the window's clock counts from: the earlier of the turn's
        // start here and the last move's stamp less the way up, plus LAG.
        let start = match (j.since, self.estimate(app)) {
            (Some(since), Some((offset, up))) => {
                (turn_since as i64).min(since as i64 - offset + LAG_MS - up)
            }
            _ => turn_since as i64,
        };
        let zero = start + left;
        let shown = zero - now as i64;
        let scramble = j.since.is_some() && shown < 12_000;
        let roll = self.rude.between(0, 100);
        let jitter = |d: &mut Dice, lo: u64, hi: u64| d.between(lo, hi) as i64;
        let mut timing = Timing::Usual;
        let at = if scramble && roll < 8 {
            // Gone for a moment in the scramble: the line dies, back in 0.3–6 s.
            if let Some(conn) = self.apps[app].conn {
                let away = self.rude.between(300, 6_000);
                self.trace(format!("app {app} goes away for {away} ms in a scramble"));
                self.cut_quick(app, conn);
                self.rudeness.away_in_scramble += 1;
                self.apps[app].asleep_until = now + away;
                self.at(now + away + 1, Event::Player(app));
                return None;
            }
            now as i64 + jitter(&mut self.rude, 50, 400)
        } else if scramble && roll < 16 {
            // Resigns as the flag falls.
            timing = Timing::ResignAtFlag;
            zero + jitter(&mut self.rude, 0, 801) - 400
        } else if (scramble && roll < 60) || roll < 6 {
            // In the last 0.1–1 s of the clock as shown.
            timing = Timing::LastSecond;
            zero - jitter(&mut self.rude, 100, 1_001)
        } else if roll < 9 {
            // A little after it (a frozen window, a modified app).
            timing = Timing::AfterZero;
            zero + jitter(&mut self.rude, 0, 400)
        } else if j.since.is_some() && roll < 24 {
            // A long think: 30–70% of what is left.
            now as i64 + shown.max(0) * jitter(&mut self.rude, 30, 71) / 100
        } else {
            now as i64 + jitter(&mut self.rude, 150, 2_500)
        };
        let offer = self.rude.between(0, 100);
        Some(Plan {
            game,
            plies: j.plies,
            at: at.max(now as i64) as u64,
            timing,
            offer_before: offer < 4 && !j.draw_blocked[usize::from(self.apps[app].role.rank())],
            offer_after: (4..8).contains(&offer),
        })
    }

    /// The game is over as this window sees it: once final, Rematch within
    /// 0.3 s (both players do, so the offers often cross); the friend's
    /// offer is accepted; and two offers that crossed get one accept from
    /// this window (onlineStore.ts `acceptCrossedRematch`, G3).
    fn after_game(&mut self, app: usize, game: u32, j: &Judged, view: &[OnlineLogEntry]) {
        let now = self.now;
        let me = self.apps[app].role;
        if !j.final_ || game >= self.games || j.end == Some(Ending::Other) || j.left_room {
            return;
        }
        let seen = *self.apps[app].player.final_seen.entry(game).or_insert(now);
        // What this window sent after the game shows at once, stamped or not.
        let said = |m: OnlineMessage| view.iter().any(|e| e.mine && e.message == m);
        if said(OnlineMessage::RematchAccept) {
            return;
        }
        if j.rematch_agreed {
            let answered = view.iter().any(|e| {
                matches!(
                    e.message,
                    OnlineMessage::RematchAccept | OnlineMessage::Leave
                )
            });
            if !answered && !self.apps[app].player.accepted.contains(&game) {
                self.apps[app].player.accepted.push(game);
                if self.send(app, OnlineMessage::RematchAccept) {
                    self.rudeness.crossed_rematch_accepts += 1;
                }
            }
            return;
        }
        match j.rematch_offer {
            Some(by) if by != me => {
                if !self.apps[app].player.accepted.contains(&game) {
                    self.apps[app].player.accepted.push(game);
                    self.send(app, OnlineMessage::RematchAccept);
                }
            }
            Some(_) => {}
            None => {
                if self.apps[app].player.rematch_sent.contains(&game)
                    || said(OnlineMessage::RematchOffer)
                {
                    return;
                }
                let delay = self.rude.between(0, 300);
                let at = *self.apps[app]
                    .player
                    .rematch_at
                    .entry(game)
                    .or_insert(seen + delay);
                if now >= at {
                    if self.send(app, OnlineMessage::RematchOffer) {
                        self.apps[app].player.rematch_sent.push(game);
                        self.rudeness.rematch_offers += 1;
                    }
                } else {
                    self.at(at, Event::Player(app));
                }
            }
        }
    }

    /// The app's line dies and it notices soon (gone for a moment, not half-open).
    fn cut_quick(&mut self, app: usize, conn: ConnId) {
        self.dead.insert(conn);
        self.fifo.insert((conn, true), u64::MAX / 2);
        self.fifo.insert((conn, false), u64::MAX / 2);
        let relay_at = self.now + self.rude.between(0, 1_000);
        self.at(relay_at, Event::RelayNoticesClose(conn));
        let app_at = self.now + self.rude.between(100, 1_500);
        self.at(app_at, Event::ToAppClosed(app, conn, None, false));
    }

    /// Records what the window got (Started, Log, Ended), compactly: a Log
    /// event as the entries added, changed or gone since the last one of its
    /// game in this window's life; a restarted app's window starts a new life.
    pub(super) fn record_event(&mut self, app: usize, event: &OnlineEvent) {
        let generation = self.apps[app].generation;
        let a = &mut self.apps[app];
        if a.trace_generation != generation {
            if a.trace_generation != 0 {
                a.trace.push(json!(["g", u8::from(a.killed_unsaved)]));
                a.killed_unsaved = false;
            }
            a.trace_generation = generation;
            a.trace_prev.clear();
        }
        match event {
            OnlineEvent::Started { game, .. } => a.trace.push(json!(["s", game])),
            OnlineEvent::Ended { reason } => {
                a.trace.push(json!(["e", end_label(reason)]));
            }
            OnlineEvent::Log {
                game,
                entries,
                settled,
                horizon,
                ..
            } => {
                let before = a.trace_prev.entry(*game).or_default();
                let mut now: BTreeMap<(bool, u64), (Option<u64>, Value)> = BTreeMap::new();
                for e in entries {
                    if let Some(m) = compact(&e.message) {
                        now.insert((e.mine, e.seq), (e.stamp, m));
                    }
                }
                let mut ops = Vec::new();
                for (k, v) in &now {
                    if before.get(k) != Some(v) {
                        ops.push(json!([u8::from(k.0), k.1, v.0, v.1]));
                    }
                }
                for k in before.keys() {
                    if !now.contains_key(k) {
                        ops.push(json!([u8::from(k.0), k.1]));
                    }
                }
                *before = now;
                a.trace
                    .push(json!(["l", game, u8::from(*settled), horizon, ops]));
            }
            _ => {}
        }
    }

    /// The room's trace for `simTraces.test.ts`.
    pub fn trace_json(&self) -> Value {
        json!({
            "seed": self.seed,
            "games": self.games,
            "timeControl": {
                "minutes": self.time_control.minutes,
                "increment": self.time_control.increment,
            },
            "creatorColor": "white",
            "apps": self.apps.iter().map(|a| Value::Array(a.trace.clone())).collect::<Vec<_>>(),
        })
    }
}

/// How the window's game ended, for the trace (`OnlineEnd`'s kind).
fn end_label(reason: &OnlineEnd) -> String {
    serde_json::to_value(reason)
        .ok()
        .and_then(|v| v.get("kind").and_then(Value::as_str).map(str::to_owned))
        .unwrap_or_default()
}

/// A message as the trace keeps it (chat is not part of the game: left out).
fn compact(m: &OnlineMessage) -> Option<Value> {
    Some(match m {
        OnlineMessage::Move {
            ply, uci, think_ms, ..
        } => json!(["m", ply, uci, think_ms]),
        OnlineMessage::DrawOffer { ply } => json!(["o", ply]),
        OnlineMessage::DrawAccept { offer_seq } => json!(["a", offer_seq]),
        OnlineMessage::DrawDecline { offer_seq } => json!(["d", offer_seq]),
        OnlineMessage::Resign => json!(["r"]),
        OnlineMessage::Abort => json!(["x"]),
        OnlineMessage::FlagClaim => json!(["f"]),
        OnlineMessage::RematchOffer => json!(["R"]),
        OnlineMessage::RematchAccept => json!(["A"]),
        OnlineMessage::RematchDecline => json!(["D"]),
        OnlineMessage::Leave => json!(["l"]),
        OnlineMessage::BoardMismatch { ply, on } => json!(["b", ply, on]),
        OnlineMessage::Chat { .. } => return None,
    })
}

/// Plays one impolite room (`games` games, 1+2) with `faults`, checks the
/// simulation's own invariants, and returns its outcome and its trace.
pub fn play_impolite_room(seed: u64, faults: Faults, games: u32) -> (Outcome, Value) {
    let mut net = Net::new(seed, faults);
    net.games = games;
    net.impolite = true;
    net.record = true;
    net.time_control = IMPOLITE_CONTROL;
    net.plies = (40, LONG_LINE.len() as u32);
    // Most rooms chat too: chat is no part of the game, but its stamps and what the
    // friend's app acknowledged are (#147).
    let (mut outcome, net) = run_room(net, !matches!(seed % 8, 0 | 6));
    outcome.rudeness = net.rudeness;
    let trace = net.trace_json();
    (outcome, trace)
}

/// The traces of the impolite rooms of `seeds`, as the TS replay reads them.
pub fn impolite_traces(seeds: impl IntoIterator<Item = u64>, faults: fn(u64) -> Faults) -> Value {
    let rooms: Vec<Value> = seeds
        .into_iter()
        .map(|seed| play_impolite_room(seed, faults(seed), 3).1)
        .collect();
    json!({ "format": 1, "rooms": rooms })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(mine: bool, seq: u64, stamp: u64, message: OnlineMessage) -> OnlineLogEntry {
        OnlineLogEntry {
            mine,
            seq,
            stamp: Some(stamp),
            delivered: true,
            message,
        }
    }

    fn mv(ply: u32, think: u32) -> OnlineMessage {
        OnlineMessage::Move {
            ply,
            uci: LONG_LINE[ply as usize].into(),
            think_ms: think,
            board: String::new(),
        }
    }

    /// The copy of the window's rules the players use, on the cases of
    /// `log.test.ts` (the clock formula of docs/online-play.md §6, FIDE 6.9
    /// and 9.1.2): the players act on what the window would show.
    #[test]
    fn the_players_judge_the_game_as_the_window_does() {
        let tc = TimeControl {
            minutes: 5,
            increment: 3,
        };
        // White (creator) moves at 1 s; Black thinks 299 s: 4 s left.
        let view = vec![
            entry(true, 1, 1_000, mv(0, 0)),
            entry(false, 1, 300_000, mv(1, 299_000)),
        ];
        let j = judge(&view, true, None, Role::Creator, Color::White, tc);
        assert_eq!(j.plies, 2);
        assert_eq!(j.left, [303_000, 4_000]);
        assert_eq!(j.deadline(), Some(300_000 + 303_000 + 500));
        assert!(j.end.is_none());
        // Black's resignation after its own flag fell, by the stamps: a flag first.
        let mut late = view.clone();
        late.push(entry(true, 2, 310_000, mv(2, 9_000)));
        late.push(entry(false, 2, 314_600, OnlineMessage::Resign));
        let j = judge(&late, true, None, Role::Creator, Color::White, tc);
        assert_eq!(j.end, Some(Ending::Flag(Color::Black)));
        assert_eq!(j.proof, Some((Role::Joiner, 314_500)));
        assert!(!j.final_, "White needs the horizon past Black's deadline");
        let j = judge(&late, true, Some(314_600), Role::Creator, Color::White, tc);
        assert!(j.final_);
        // As Black holds it: its own flag, final once settled.
        let j = judge(&late, true, None, Role::Joiner, Color::Black, tc);
        assert!(j.final_);
        let j = judge(&late, false, None, Role::Joiner, Color::Black, tc);
        assert!(!j.final_);
        // Offers: crossing offers agree; a move declines the friend's; an
        // answer to another offer does nothing.
        let mut offers = view.clone();
        offers.push(entry(true, 2, 300_100, OnlineMessage::DrawOffer { ply: 2 }));
        offers.push(entry(
            false,
            2,
            300_200,
            OnlineMessage::DrawOffer { ply: 2 },
        ));
        let j = judge(&offers, true, None, Role::Creator, Color::White, tc);
        assert_eq!(j.end, Some(Ending::Draw));
        assert!(j.final_);
        let mut lapsed = view.clone();
        lapsed.push(entry(
            false,
            2,
            300_100,
            OnlineMessage::DrawOffer { ply: 2 },
        ));
        lapsed.push(entry(true, 2, 300_200, mv(2, 100)));
        lapsed.push(entry(
            true,
            3,
            300_300,
            OnlineMessage::DrawAccept { offer_seq: 2 },
        ));
        let j = judge(&lapsed, true, None, Role::Creator, Color::White, tc);
        assert_eq!(j.end, None);
        assert_eq!(j.draw_blocked, [false, true]);
        // After the game: two offers crossing agree to the rematch.
        let mut rematch = late.clone();
        rematch.push(entry(true, 3, 320_000, OnlineMessage::RematchOffer));
        rematch.push(entry(false, 3, 320_001, OnlineMessage::RematchOffer));
        let j = judge(
            &rematch,
            true,
            Some(330_000),
            Role::Creator,
            Color::White,
            tc,
        );
        assert!(j.rematch_agreed);
        // A flag decided by the horizon alone: White is to move after Black's
        // move at 300 s, with 303 s left, so White's flag falls at 603.5 s.
        let j = judge(&view, true, Some(603_501), Role::Creator, Color::White, tc);
        assert_eq!(j.end, Some(Ending::Flag(Color::White)));
        assert!(j.final_);
    }

    #[test]
    fn the_impolite_line_is_the_games_and_never_repeats_a_move_pair() {
        assert_eq!(LONG_LINE[0], "d2d4");
        assert_eq!(LONG_LINE[8], "e1g1");
        assert_eq!(LONG_LINE[9], "e8g8");
        assert!(LONG_LINE.iter().all(|m| m.len() == 4));
    }
}

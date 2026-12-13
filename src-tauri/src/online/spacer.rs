//! The connection spacer (docs/online-multi-game-plan.md §5.6): the one
//! place where the games of this app wait on each other, and only to decide
//! **when** a game may start opening a connection to the relay.
//!
//! - **One opening handshake at a time.** RFC 6455 §4.1: a client must have
//!   "no more than one connection in a CONNECTING state" to one address, and
//!   serialize the others (Chromium does the same per host). The next game
//!   starts when the last one's connection opened or failed, or after
//!   [`HOLD_MAX`] (the connect timeout) in any case, so a resolver or a TLS
//!   handshake that hangs in one game never holds the others for longer.
//! - **Leaving first, then games being played, then codes waiting for a
//!   friend**; within each, first come first served.
//! - **Budgets of openings that reached the relay**, each per minute, below
//!   the relay's own limits per address and leaving room for a friend on the
//!   same network: [`NEW_BUDGET`] for create and join (the relay allows 30),
//!   [`RESUME_BUDGET`] for resumes (the relay allows 120). An opening that
//!   failed before it reached the relay (no network) counts for nothing, so
//!   a minute without network never leaves the games waiting a minute more.
//! - **One game's share**: at most [`GAME_SHARE`] of its openings a minute,
//!   so a room that keeps dropping right after its seat cannot use up what
//!   the other games need.
//! - **A 4429 on create or join pauses new codes**: the relay refused this
//!   address for too many of them; new codes wait a minute
//!   ([`REFUSED_PAUSE`]), resumes go on. A 4429 on a resume makes that game
//!   wait (session.rs) and holds back no other game.
//! - **The network is back**: the first opening that works after openings
//!   that failed bumps [`Spacer::network_back`]; games waiting out a backoff
//!   try again at once (Chromium's "network changed" resets its backoff).
//!
//! The spacer never sees a game's messages, keys or state, and never touches
//! an open socket. A game waiting for its turn is still a running game: its
//! commands, timers and saves go on while it waits.

use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::{Notify, watch};
use tokio::time::Instant;

/// Create and join reaching the relay, a minute, from this app (the relay allows 30 per address).
pub const NEW_BUDGET: usize = 20;
/// Resumes reaching the relay, a minute (the relay allows 120 per address).
pub const RESUME_BUDGET: usize = 60;
/// One game's openings reaching the relay, a minute.
pub const GAME_SHARE: usize = 6;
pub const BUDGET_WINDOW: Duration = Duration::from_secs(60);
/// The longest one game's opening keeps the others waiting: the transport's
/// connect time (10 s).
pub const HOLD_MAX: Duration = Duration::from_secs(10);
/// After a 4429, the other openings of that kind wait this long.
pub const REFUSED_PAUSE: Duration = Duration::from_secs(60);

/// What an opening is for (the relay counts them apart).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kind {
    /// `/create` or `/join`.
    New,
    /// `/resume`.
    Resume,
}

/// Who goes first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Priority {
    /// A game being left (its friend is told within a few seconds).
    Leaving = 0,
    /// A game being played (it holds a seat).
    Playing = 1,
    /// A code waiting for its friend.
    Waiting = 2,
}

/// What the spacer has seen, for tests and the diagnostics.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct SpacerStats {
    /// Turns given, and the most openings ever in progress at once (1).
    pub granted: u64,
    pub most_at_once: usize,
    /// Openings that reached the relay, and those that did not.
    pub opened: u64,
    pub failed: u64,
    /// Turns given to a game being played while a waiting code waited.
    pub played_first: u64,
    /// Times a game waited for a budget, its share, or a pause after a 4429.
    pub budget_waits: u64,
    pub share_waits: u64,
    pub paused_waits: u64,
}

#[derive(Debug)]
struct State {
    /// Openings in progress (0 or 1).
    open: usize,
    /// Waiting games: (priority, arrival) → (kind, game).
    queue: BTreeMap<(Priority, u64), (Kind, u64)>,
    /// When openings of each kind, and of each game, reached the relay.
    recent: BTreeMap<Kind, VecDeque<Instant>>,
    per_game: BTreeMap<u64, VecDeque<Instant>>,
    /// Each kind waits until then (a 4429).
    paused: BTreeMap<Kind, Instant>,
    /// Openings failed since the last one that worked.
    failing: bool,
    next: u64,
    budgets: BTreeMap<Kind, usize>,
    share: usize,
    window: Duration,
    hold_max: Duration,
    stats: SpacerStats,
}

/// Shared by every game of the app.
#[derive(Debug)]
pub struct Spacer {
    state: Mutex<State>,
    notify: Notify,
    /// Bumped when the network is back (an opening worked after failures).
    back: watch::Sender<u64>,
}

impl Default for Spacer {
    fn default() -> Self {
        Spacer::new(
            NEW_BUDGET,
            RESUME_BUDGET,
            GAME_SHARE,
            BUDGET_WINDOW,
            HOLD_MAX,
        )
    }
}

/// A turn to open one connection. Say how it went: [`Permit::opened`] (it
/// reached the relay: it counts), [`Permit::refused`] (the relay refused the
/// address: 4429), or drop it (it failed before the relay: it counts for
/// nothing). The next game's turn comes then, or when [`Spacer::hold_max`]
/// passed ([`Permit::release_turn`]).
#[derive(Debug)]
pub struct Permit {
    spacer: Arc<Spacer>,
    kind: Kind,
    game: u64,
    /// The opening still holds the turn.
    holding: bool,
    /// How it went was said.
    settled: bool,
}

impl Permit {
    /// The opening has taken long enough: the next game may start, and this
    /// one is settled later.
    pub fn release_turn(&mut self) {
        if self.holding {
            self.holding = false;
            self.spacer.give_back();
        }
    }

    /// It reached the relay.
    pub fn opened(mut self) {
        self.spacer.counted(self.kind, self.game, true);
        self.settled = true;
        self.release_turn();
    }

    /// It reached the relay, and the relay refused this address (4429): on
    /// create or join, the other new codes wait a minute.
    pub fn refused(mut self) {
        self.spacer.counted(self.kind, self.game, true);
        self.spacer.pause(self.kind);
        self.settled = true;
        self.release_turn();
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        if !self.settled {
            self.spacer.counted(self.kind, self.game, false);
        }
        self.release_turn();
    }
}

/// A place in the queue; leaves it when dropped (a game that stopped
/// waiting, for example because it left, never blocks the next one).
struct Ticket<'a> {
    spacer: &'a Spacer,
    key: (Priority, u64),
    taken: bool,
}

impl Drop for Ticket<'_> {
    fn drop(&mut self) {
        if !self.taken {
            let mut s = self.spacer.lock();
            s.queue.remove(&self.key);
            drop(s);
            // The next in line may go now.
            self.spacer.notify.notify_waiters();
        }
    }
}

enum Try {
    Ready,
    Wait,
    WaitUntil(Instant),
}

fn prune(times: &mut VecDeque<Instant>, now: Instant, window: Duration) {
    while times
        .front()
        .is_some_and(|t| now.duration_since(*t) >= window)
    {
        times.pop_front();
    }
}

impl Spacer {
    pub fn new(
        new_budget: usize,
        resume_budget: usize,
        share: usize,
        window: Duration,
        hold_max: Duration,
    ) -> Spacer {
        Spacer {
            state: Mutex::new(State {
                open: 0,
                queue: BTreeMap::new(),
                recent: BTreeMap::new(),
                per_game: BTreeMap::new(),
                paused: BTreeMap::new(),
                failing: false,
                next: 0,
                budgets: BTreeMap::from([
                    (Kind::New, new_budget.max(1)),
                    (Kind::Resume, resume_budget.max(1)),
                ]),
                share: share.max(1),
                window,
                hold_max,
                stats: SpacerStats::default(),
            }),
            notify: Notify::new(),
            back: watch::channel(0).0,
        }
    }

    /// The lock is only ever held for a few lines, never across an `.await`.
    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn hold_max(&self) -> Duration {
        self.lock().hold_max
    }

    pub fn stats(&self) -> SpacerStats {
        self.lock().stats.clone()
    }

    /// Bumped when the network is back: games waiting out a backoff try now.
    pub fn network_back(&self) -> watch::Receiver<u64> {
        self.back.subscribe()
    }

    /// Waits for game `game`'s turn to open a connection of `kind`.
    pub async fn turn(self: &Arc<Self>, game: u64, priority: Priority, kind: Kind) -> Permit {
        let mut ticket = {
            let mut s = self.lock();
            s.next += 1;
            let key = (priority, s.next);
            s.queue.insert(key, (kind, game));
            Ticket {
                spacer: self,
                key,
                taken: false,
            }
        };
        loop {
            // Registered before looking, so a turn given back in between is not missed.
            let notified = self.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            match self.try_take(ticket.key) {
                Try::Ready => {
                    ticket.taken = true;
                    return Permit {
                        spacer: self.clone(),
                        kind,
                        game,
                        holding: true,
                        settled: false,
                    };
                }
                Try::Wait => notified.await,
                Try::WaitUntil(at) => {
                    tokio::select! {
                        () = &mut notified => {}
                        () = tokio::time::sleep_until(at) => {}
                    }
                }
            }
        }
    }

    fn try_take(&self, key: (Priority, u64)) -> Try {
        let now = Instant::now();
        let mut s = self.lock();
        let window = s.window;
        if s.open > 0 {
            return Try::Wait;
        }
        // The first waiter that may go now (a waiter held by its kind's budget
        // or its own share lets the next one go first).
        let mut soonest: Option<Instant> = None;
        let mut chosen = None;
        let waiting: Vec<((Priority, u64), (Kind, u64))> =
            s.queue.iter().map(|(k, v)| (*k, *v)).collect();
        for (k, (kind, game)) in waiting {
            let paused = s.paused.get(&kind).copied().filter(|t| *t > now);
            let budget = s.budgets[&kind];
            let recent = s.recent.entry(kind).or_default();
            prune(recent, now, window);
            let over_budget =
                (recent.len() >= budget).then(|| recent[recent.len() - budget] + window);
            let share = s.share;
            let mine = s.per_game.entry(game).or_default();
            prune(mine, now, window);
            let over_share = (mine.len() >= share).then(|| mine[mine.len() - share] + window);
            let until = [paused, over_budget, over_share]
                .into_iter()
                .flatten()
                .max();
            match until {
                None => {
                    chosen = Some(k);
                    break;
                }
                Some(t) => {
                    if k == key {
                        if paused.is_some() {
                            s.stats.paused_waits += 1;
                        } else if over_budget.is_some() {
                            s.stats.budget_waits += 1;
                        } else {
                            s.stats.share_waits += 1;
                        }
                    }
                    soonest = Some(soonest.map_or(t, |x: Instant| x.min(t)));
                }
            }
        }
        if chosen != Some(key) {
            return match (chosen, soonest) {
                (None, Some(t)) => Try::WaitUntil(t),
                _ => Try::Wait,
            };
        }
        s.queue.remove(&key);
        if key.0 == Priority::Playing && s.queue.keys().any(|k| k.0 == Priority::Waiting) {
            s.stats.played_first += 1;
        }
        s.open += 1;
        s.stats.granted += 1;
        s.stats.most_at_once = s.stats.most_at_once.max(s.open);
        Try::Ready
    }

    /// An opening's end: it reached the relay (counted in its kind's budget
    /// and its game's share) or it did not (counts for nothing).
    fn counted(&self, kind: Kind, game: u64, reached: bool) {
        let now = Instant::now();
        let back = {
            let mut s = self.lock();
            if reached {
                s.stats.opened += 1;
                s.recent.entry(kind).or_default().push_back(now);
                s.per_game.entry(game).or_default().push_back(now);
                std::mem::replace(&mut s.failing, false)
            } else {
                s.stats.failed += 1;
                s.failing = true;
                false
            }
        };
        if back {
            self.back.send_modify(|n| *n += 1);
        }
        self.notify.notify_waiters();
    }

    fn pause(&self, kind: Kind) {
        if kind != Kind::New {
            return;
        }
        let until = Instant::now() + REFUSED_PAUSE;
        let mut s = self.lock();
        let at = s.paused.entry(kind).or_insert(until);
        *at = (*at).max(until);
    }

    fn give_back(&self) {
        {
            let mut s = self.lock();
            s.open = s.open.saturating_sub(1);
        }
        self.notify.notify_waiters();
    }

    /// The relay refused this address after the turn was over (4429): on
    /// create or join, the other new codes wait a minute.
    pub fn paused_by_refusal(&self, kind: Kind) {
        self.pause(kind);
        self.notify.notify_waiters();
    }

    /// Forgets a game's share (it ended).
    pub fn forget(&self, game: u64) {
        self.lock().per_game.remove(&game);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every async test has a hard limit: a deadlock fails instead of hanging.
    async fn within<T>(what: &str, f: impl std::future::Future<Output = T>) -> T {
        tokio::time::timeout(Duration::from_secs(600), f)
            .await
            .unwrap_or_else(|_| panic!("{what}: did not finish (deadlock?)"))
    }

    #[tokio::test(start_paused = true)]
    async fn one_opening_at_a_time_and_the_next_goes_when_it_is_settled() {
        let spacer = Arc::new(Spacer::default());
        let first = within("first", spacer.turn(1, Priority::Playing, Kind::Resume)).await;
        let s2 = spacer.clone();
        let second = tokio::spawn(async move { s2.turn(2, Priority::Playing, Kind::Resume).await });
        tokio::time::sleep(Duration::from_secs(5)).await;
        assert!(
            !second.is_finished(),
            "a second opening while one is in progress"
        );
        first.opened();
        let second = within("second", second).await.unwrap();
        assert_eq!(spacer.stats().most_at_once, 1);
        drop(second);
        assert_eq!(spacer.stats().granted, 2);
        assert_eq!((spacer.stats().opened, spacer.stats().failed), (1, 1));
    }

    #[tokio::test(start_paused = true)]
    async fn leaving_first_then_games_being_played_then_waiting_codes_each_in_order() {
        let spacer = Arc::new(Spacer::default());
        let held = spacer.turn(0, Priority::Playing, Kind::Resume).await;
        let order = Arc::new(Mutex::new(Vec::new()));
        let mut tasks = Vec::new();
        // Arrivals: code 1, game 2, code 3, game 4, a leaving game 5.
        for (i, priority) in [
            (1, Priority::Waiting),
            (2, Priority::Playing),
            (3, Priority::Waiting),
            (4, Priority::Playing),
            (5, Priority::Leaving),
        ] {
            let (s, o) = (spacer.clone(), order.clone());
            tasks.push(tokio::spawn(async move {
                let p = s.turn(i, priority, Kind::Resume).await;
                o.lock().unwrap().push(i);
                tokio::time::sleep(Duration::from_millis(10)).await;
                p.opened();
            }));
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        held.opened();
        for t in tasks {
            within("the queue", t).await.unwrap();
        }
        assert_eq!(*order.lock().unwrap(), vec![5, 2, 4, 1, 3]);
        assert_eq!(spacer.stats().most_at_once, 1);
        assert!(spacer.stats().played_first >= 1);
    }

    #[tokio::test(start_paused = true)]
    async fn never_more_openings_reaching_the_relay_than_each_budget_a_minute() {
        // Share large: the budgets alone.
        let spacer = Arc::new(Spacer::new(20, 60, 1_000, BUDGET_WINDOW, HOLD_MAX));
        let start = Instant::now();
        let mut at = Vec::new();
        for i in 0..45 {
            let p = within("a turn", spacer.turn(i, Priority::Playing, Kind::New)).await;
            at.push(start.elapsed());
            p.opened();
        }
        for (i, t) in at.iter().enumerate() {
            let in_window = at[i..]
                .iter()
                .take_while(|u| **u < *t + BUDGET_WINDOW)
                .count();
            assert!(
                in_window <= 20,
                "{in_window} openings within a minute from {t:?}"
            );
        }
        assert!(at[19] < Duration::from_secs(1));
        assert!(at[20] >= BUDGET_WINDOW && at[39] < BUDGET_WINDOW + Duration::from_secs(1));
        assert!(at[40] >= 2 * BUDGET_WINDOW);
        assert!(spacer.stats().budget_waits >= 2);
        // Resumes have their own budget: 60 at once while new codes wait.
        let resumes_start = Instant::now();
        for i in 100..160 {
            within("a resume", spacer.turn(i, Priority::Playing, Kind::Resume))
                .await
                .opened();
        }
        assert!(resumes_start.elapsed() < Duration::from_secs(1));
    }

    #[tokio::test(start_paused = true)]
    async fn openings_that_never_reached_the_relay_count_for_nothing_and_the_network_coming_back_is_told()
     {
        let spacer = Arc::new(Spacer::new(20, 60, 6, BUDGET_WINDOW, HOLD_MAX));
        let mut back = spacer.network_back();
        let start = Instant::now();
        // A hundred failed openings (no network) of ten games, at once.
        for i in 0..100u64 {
            drop(
                within(
                    "a failing opening",
                    spacer.turn(i % 10, Priority::Playing, Kind::Resume),
                )
                .await,
            );
        }
        assert!(
            start.elapsed() < Duration::from_secs(1),
            "failures never wait for a budget"
        );
        assert_eq!(spacer.stats().failed, 100);
        assert!(!back.has_changed().unwrap());
        // The first that works: the network is back, once.
        within("it works", spacer.turn(3, Priority::Playing, Kind::Resume))
            .await
            .opened();
        assert!(back.has_changed().unwrap());
        back.borrow_and_update();
        within("again", spacer.turn(4, Priority::Playing, Kind::Resume))
            .await
            .opened();
        assert!(!back.has_changed().unwrap());
    }

    #[tokio::test(start_paused = true)]
    async fn one_game_takes_at_most_its_share_and_the_others_go_past_it() {
        let spacer = Arc::new(Spacer::new(20, 60, 6, BUDGET_WINDOW, HOLD_MAX));
        for _ in 0..6 {
            within("game 1", spacer.turn(1, Priority::Playing, Kind::Resume))
                .await
                .opened();
        }
        // Game 1's seventh waits a minute; game 2, behind it, goes at once.
        let s = spacer.clone();
        let seventh = tokio::spawn(async move {
            let p = s.turn(1, Priority::Playing, Kind::Resume).await;
            let t = Instant::now();
            p.opened();
            t
        });
        tokio::time::sleep(Duration::from_millis(1)).await;
        let start = Instant::now();
        within("game 2", spacer.turn(2, Priority::Playing, Kind::Resume))
            .await
            .opened();
        assert!(start.elapsed() < Duration::from_secs(1));
        let at = within("the seventh", seventh).await.unwrap();
        assert!(at.duration_since(start) >= Duration::from_secs(59));
        assert!(spacer.stats().share_waits >= 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_4429_on_create_or_join_pauses_new_codes_not_resumes() {
        let spacer = Arc::new(Spacer::default());
        within("a join", spacer.turn(1, Priority::Waiting, Kind::New))
            .await
            .refused();
        let start = Instant::now();
        within("a resume", spacer.turn(2, Priority::Playing, Kind::Resume))
            .await
            .opened();
        assert!(start.elapsed() < Duration::from_secs(1), "resumes go on");
        within("a create", spacer.turn(3, Priority::Waiting, Kind::New))
            .await
            .opened();
        assert!(
            start.elapsed() >= REFUSED_PAUSE - Duration::from_secs(1),
            "new codes waited"
        );
        assert!(spacer.stats().paused_waits >= 1);
        // A 4429 on a resume holds back no other game (that game waits by itself).
        let again = Instant::now();
        within("a resume", spacer.turn(4, Priority::Playing, Kind::Resume))
            .await
            .refused();
        within(
            "another resume",
            spacer.turn(5, Priority::Playing, Kind::Resume),
        )
        .await
        .opened();
        within("a join", spacer.turn(6, Priority::Waiting, Kind::New))
            .await
            .opened();
        assert!(again.elapsed() < Duration::from_secs(1));
    }

    #[tokio::test(start_paused = true)]
    async fn a_game_that_stops_waiting_leaves_the_queue() {
        let spacer = Arc::new(Spacer::default());
        let held = spacer.turn(0, Priority::Playing, Kind::Resume).await;
        let s2 = spacer.clone();
        let gave_up =
            tokio::spawn(async move { s2.turn(1, Priority::Playing, Kind::Resume).await });
        tokio::time::sleep(Duration::from_millis(5)).await;
        let s3 = spacer.clone();
        let next = tokio::spawn(async move { s3.turn(2, Priority::Waiting, Kind::New).await });
        tokio::time::sleep(Duration::from_millis(5)).await;
        gave_up.abort();
        let _ = gave_up.await;
        held.opened();
        // The waiting code is not stuck behind the game that left the queue.
        within("the code's turn", next).await.unwrap();
        assert!(spacer.lock().queue.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_turn_released_early_lets_the_next_go_and_is_settled_later() {
        let spacer = Arc::new(Spacer::default());
        let mut slow = spacer.turn(1, Priority::Playing, Kind::Resume).await;
        slow.release_turn();
        within("the next", spacer.turn(2, Priority::Playing, Kind::Resume))
            .await
            .opened();
        slow.opened();
        assert_eq!(spacer.stats().opened, 2);
        {
            let _p = spacer.turn(3, Priority::Waiting, Kind::New).await;
        }
        within(
            "after a dropped permit",
            spacer.turn(4, Priority::Waiting, Kind::New),
        )
        .await;
    }
}

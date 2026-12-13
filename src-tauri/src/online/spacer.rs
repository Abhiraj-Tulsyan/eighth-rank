//! The connection spacer (docs/online-multi-game-plan.md §5.6): the one
//! place where the games of this app wait on each other, and only to decide
//! **when** a game may start opening a connection to the relay.
//!
//! - **One opening handshake at a time.** RFC 6455 §4.1: a client must have
//!   "no more than one connection in a CONNECTING state" to one address, and
//!   serialize the others. The next game starts when the last one's
//!   connection opened or failed, or after [`HOLD_MAX`] in any case, so a
//!   resolver or a TLS handshake that hangs in one game never holds the others
//!   for longer than that.
//! - **Games being played first.** A game holding a seat goes before a code
//!   still waiting for its friend; within each, first come first served.
//! - **A local budget:** at most [`BUDGET`] new connections a minute from this
//!   app, below the relay's 30 a minute per address, leaving room for a
//!   friend on the same network. Over it, a game waits for its turn.
//!
//! The spacer never sees a game's messages, keys or state, and never touches
//! an open socket. A game waiting for its turn is still a running game: its
//! commands, timers and saves go on while it waits.

use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::Notify;
use tokio::time::Instant;

/// New connections a minute from this app (the relay allows 30 per address).
pub const BUDGET: usize = 20;
pub const BUDGET_WINDOW: Duration = Duration::from_secs(60);
/// The longest one game's opening keeps the others waiting: the transport's
/// connect and handshake times (10 s each) and a little more.
pub const HOLD_MAX: Duration = Duration::from_secs(25);

/// What the spacer has seen, for tests and the diagnostics.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct SpacerStats {
    /// Turns given, and the most openings ever in progress at once (1).
    pub granted: u64,
    pub most_at_once: usize,
    /// Turns given to a game that holds a seat while a waiting code waited.
    pub played_first: u64,
    /// Times a game waited because the minute's budget was used up.
    pub budget_waits: u64,
}

#[derive(Debug)]
struct State {
    /// Openings in progress (0 or 1).
    open: usize,
    /// Waiting games: (played first, then by arrival) → ticket.
    queue: BTreeMap<(bool, u64), u64>,
    /// When each recent turn was given (the budget).
    recent: VecDeque<Instant>,
    next: u64,
    budget: usize,
    window: Duration,
    hold_max: Duration,
    stats: SpacerStats,
}

/// Shared by every game of the app.
#[derive(Debug)]
pub struct Spacer {
    state: Mutex<State>,
    notify: Notify,
}

impl Default for Spacer {
    fn default() -> Self {
        Spacer::new(BUDGET, BUDGET_WINDOW, HOLD_MAX)
    }
}

/// A turn to open one connection; the next game's turn comes when it is
/// dropped (the connection opened or failed) or [`Spacer::hold_max`] passed.
#[derive(Debug)]
pub struct Permit {
    spacer: Arc<Spacer>,
    released: bool,
}

impl Permit {
    pub fn release(mut self) {
        self.give_back();
    }

    fn give_back(&mut self) {
        if !self.released {
            self.released = true;
            self.spacer.give_back();
        }
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        self.give_back();
    }
}

/// A place in the queue; leaves it when dropped (a game that stopped
/// waiting, for example because it left, never blocks the next one).
struct Ticket<'a> {
    spacer: &'a Spacer,
    key: (bool, u64),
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

impl Spacer {
    pub fn new(budget: usize, window: Duration, hold_max: Duration) -> Spacer {
        Spacer {
            state: Mutex::new(State {
                open: 0,
                queue: BTreeMap::new(),
                recent: VecDeque::new(),
                next: 0,
                budget: budget.max(1),
                window,
                hold_max,
                stats: SpacerStats::default(),
            }),
            notify: Notify::new(),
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

    /// Waits for this game's turn to open a connection. `playing`: the game
    /// holds a seat (it goes before codes still waiting for a friend).
    pub async fn turn(self: &Arc<Self>, playing: bool) -> Permit {
        let mut ticket = {
            let mut s = self.lock();
            s.next += 1;
            // Played games sort first: `false` < `true`, so the key is "not playing".
            let key = (!playing, s.next);
            let ticket = s.next;
            s.queue.insert(key, ticket);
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
                        released: false,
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

    fn try_take(&self, key: (bool, u64)) -> Try {
        let now = Instant::now();
        let mut s = self.lock();
        let window = s.window;
        while s
            .recent
            .front()
            .is_some_and(|t| now.duration_since(*t) >= window)
        {
            s.recent.pop_front();
        }
        if s.open > 0 || s.queue.keys().next() != Some(&key) {
            return Try::Wait;
        }
        if s.recent.len() >= s.budget {
            s.stats.budget_waits += 1;
            let oldest = *s.recent.front().expect("over the budget");
            return Try::WaitUntil(oldest + window);
        }
        s.queue.remove(&key);
        if !key.0 && s.queue.keys().any(|k| k.0) {
            s.stats.played_first += 1;
        }
        s.open += 1;
        s.stats.granted += 1;
        s.stats.most_at_once = s.stats.most_at_once.max(s.open);
        s.recent.push_back(now);
        Try::Ready
    }

    fn give_back(&self) {
        {
            let mut s = self.lock();
            s.open = s.open.saturating_sub(1);
        }
        self.notify.notify_waiters();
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
    async fn one_opening_at_a_time_and_the_next_goes_when_it_is_given_back() {
        let spacer = Arc::new(Spacer::default());
        let first = within("first", spacer.turn(true)).await;
        let s2 = spacer.clone();
        let second = tokio::spawn(async move { s2.turn(true).await });
        tokio::time::sleep(Duration::from_secs(5)).await;
        assert!(
            !second.is_finished(),
            "a second opening while one is in progress"
        );
        first.release();
        let second = within("second", second).await.unwrap();
        assert_eq!(spacer.stats().most_at_once, 1);
        drop(second);
        assert_eq!(spacer.stats().granted, 2);
    }

    #[tokio::test(start_paused = true)]
    async fn games_being_played_go_before_waiting_codes_and_each_kind_in_order() {
        let spacer = Arc::new(Spacer::default());
        let held = spacer.turn(true).await;
        let order = Arc::new(Mutex::new(Vec::new()));
        let mut tasks = Vec::new();
        // Arrivals: code 1, game 2, code 3, game 4 (each a little later).
        for (i, playing) in [(1, false), (2, true), (3, false), (4, true)] {
            let (s, o) = (spacer.clone(), order.clone());
            tasks.push(tokio::spawn(async move {
                let p = s.turn(playing).await;
                o.lock().unwrap().push(i);
                tokio::time::sleep(Duration::from_millis(10)).await;
                drop(p);
            }));
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        held.release();
        for t in tasks {
            within("the queue", t).await.unwrap();
        }
        assert_eq!(*order.lock().unwrap(), vec![2, 4, 1, 3]);
        assert_eq!(spacer.stats().most_at_once, 1);
        assert!(spacer.stats().played_first >= 1);
    }

    #[tokio::test(start_paused = true)]
    async fn never_more_than_the_budget_a_minute() {
        let spacer = Arc::new(Spacer::new(20, BUDGET_WINDOW, HOLD_MAX));
        let start = Instant::now();
        let mut at = Vec::new();
        for _ in 0..45 {
            let p = within("a turn", spacer.turn(true)).await;
            at.push(start.elapsed());
            p.release();
        }
        // In any window of 60 s at most 20 turns began.
        for (i, t) in at.iter().enumerate() {
            let in_window = at[i..]
                .iter()
                .take_while(|u| **u < *t + BUDGET_WINDOW)
                .count();
            assert!(
                in_window <= 20,
                "{in_window} turns within a minute from {t:?}"
            );
        }
        // The first 20 at once, the next 20 a minute later, the last 5 after two.
        assert!(at[19] < Duration::from_secs(1));
        assert!(at[20] >= BUDGET_WINDOW && at[39] < BUDGET_WINDOW + Duration::from_secs(1));
        assert!(at[40] >= 2 * BUDGET_WINDOW);
        assert!(spacer.stats().budget_waits >= 2);
    }

    #[tokio::test(start_paused = true)]
    async fn a_game_that_stops_waiting_leaves_the_queue() {
        let spacer = Arc::new(Spacer::default());
        let held = spacer.turn(true).await;
        let s2 = spacer.clone();
        let gave_up = tokio::spawn(async move { s2.turn(true).await });
        tokio::time::sleep(Duration::from_millis(5)).await;
        let s3 = spacer.clone();
        let next = tokio::spawn(async move { s3.turn(false).await });
        tokio::time::sleep(Duration::from_millis(5)).await;
        gave_up.abort();
        let _ = gave_up.await;
        held.release();
        // The waiting code is not stuck behind the game that left the queue.
        within("the code's turn", next).await.unwrap();
        assert!(spacer.lock().queue.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_permit_dropped_without_release_gives_the_turn_back() {
        let spacer = Arc::new(Spacer::default());
        {
            let _p = spacer.turn(false).await;
        }
        within("after a dropped permit", spacer.turn(false)).await;
    }
}

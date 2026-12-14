//! The connection spacer (docs/online-multi-game-plan.md §5.6): the one
//! place where the games of this app wait on each other, and only to decide
//! **when** a game may start opening a connection to the relay.
//!
//! - **One opening handshake at a time.** RFC 6455 §4.1: a client must have
//!   "no more than one connection in a CONNECTING state" to one address, and
//!   serialize the others (Chromium does the same per host). The next game
//!   starts when the last one's connection opened or failed, or after the
//!   transport's connect time ([`Timings::connect`]) in any case, so a resolver or a TLS
//!   handshake that hangs in one game never holds the others for longer.
//! - **Leaving first, then games being played, then codes waiting for a
//!   friend**; within each, first come first served.
//! - **The network is back**: the first opening that reaches the relay after
//!   openings that failed bumps [`Spacer::network_back`]; games waiting out a
//!   backoff try again at once (Chromium's "network changed" resets its backoff).
//!
//! There is no budget of its own: each game backs off on its own (session.rs),
//! a failed opening never reaches the relay, and a game the relay refuses
//! (4429) waits a minute. The spacer never sees a game's messages, keys or
//! state, and never touches an open socket.

use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::{Notify, watch};

use super::transport::Timings;

/// Who goes first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Priority {
    /// A game being left (its friend is told within a few seconds).
    Leaving,
    /// A game being played (it holds a seat).
    Playing,
    /// A code waiting for its friend.
    Waiting,
}

#[derive(Debug, Default)]
struct State {
    /// An opening is in progress.
    open: bool,
    /// Waiting games, in turn order: (priority, arrival).
    queue: BTreeSet<(Priority, u64)>,
    next: u64,
    /// Openings failed since the last one that reached the relay.
    failing: bool,
}

/// Shared by every game of the app.
#[derive(Debug)]
pub struct Spacer {
    state: Mutex<State>,
    notify: Notify,
    hold_max: Duration,
    /// Bumped when the network is back.
    back: watch::Sender<u64>,
}

impl Default for Spacer {
    /// The longest one game's opening keeps the others waiting: the
    /// transport's connect time.
    fn default() -> Self {
        Spacer::new(Timings::default().connect)
    }
}

/// A turn to open one connection: give it back when the connection opened
/// ([`Permit::opened`]), failed (drop it) or was given up by its game
/// ([`Permit::given_up`]), or when it took the hold ([`Permit::release_turn`]).
#[derive(Debug)]
pub struct Permit {
    spacer: Arc<Spacer>,
    /// It still holds the turn (until it opened or failed, or the hold passed).
    holding: bool,
    /// How it went is told: it reached the relay ([`Permit::opened`]), or its
    /// game gave it up ([`Permit::given_up`]). Dropped otherwise, it failed.
    told: bool,
}

impl Permit {
    /// It still keeps the next game waiting.
    pub fn holds_turn(&self) -> bool {
        self.holding
    }

    /// The next game may start (this opening is still going).
    pub fn release_turn(&mut self) {
        if std::mem::take(&mut self.holding) {
            self.spacer.lock().open = false;
            self.spacer.notify.notify_waiters();
        }
    }

    /// It reached the relay: after failures, the network is back.
    pub fn opened(mut self) {
        self.told = true;
        if std::mem::take(&mut self.spacer.lock().failing) {
            self.spacer.back.send_modify(|n| *n += 1);
        }
        self.release_turn();
    }

    /// Its game gave it up (it left, or reconnects anew): no failure of the network.
    pub fn given_up(mut self) {
        self.told = true;
        self.release_turn();
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        // Dropped without `opened`: it failed before the relay (also when it
        // kept trying past its hold).
        if !self.told {
            self.spacer.lock().failing = true;
        }
        self.release_turn();
    }
}

/// A place in the queue; leaves it when dropped (a game that stopped
/// waiting, for example because it left, never blocks the next one).
struct Ticket<'a> {
    spacer: &'a Spacer,
    key: (Priority, u64),
}

impl Drop for Ticket<'_> {
    fn drop(&mut self) {
        if self.spacer.lock().queue.remove(&self.key) {
            self.spacer.notify.notify_waiters();
        }
    }
}

impl Spacer {
    pub fn new(hold_max: Duration) -> Spacer {
        Spacer {
            state: Mutex::default(),
            notify: Notify::new(),
            hold_max,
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
        self.hold_max
    }

    /// Bumped when the network is back: games waiting out a backoff try now.
    pub fn network_back(&self) -> watch::Receiver<u64> {
        self.back.subscribe()
    }

    /// Waits for this game's turn to open a connection.
    pub async fn turn(self: &Arc<Self>, priority: Priority) -> Permit {
        let ticket = {
            let mut s = self.lock();
            s.next += 1;
            let key = (priority, s.next);
            s.queue.insert(key);
            Ticket { spacer: self, key }
        };
        loop {
            // Registered before looking, so a turn given back in between is not missed.
            let notified = self.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            {
                let mut s = self.lock();
                if !s.open && s.queue.first() == Some(&ticket.key) {
                    s.queue.remove(&ticket.key);
                    s.open = true;
                    return Permit {
                        spacer: self.clone(),
                        holding: true,
                        told: false,
                    };
                }
            }
            notified.await;
        }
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

    /// One at a time, in priority order (then arrival), and a game that stops
    /// waiting (it left) never blocks the next one.
    #[tokio::test(start_paused = true)]
    async fn one_opening_at_a_time_leaving_first_then_played_games_then_codes() {
        let spacer = Arc::new(Spacer::default());
        let held = spacer.turn(Priority::Playing).await;
        let order = Arc::new(Mutex::new(Vec::new()));
        let mut tasks = Vec::new();
        // Arrivals: code 1, game 2, code 3, game 4, a leaving game 5, game 6 that gives up.
        for (i, priority) in [
            (1, Priority::Waiting),
            (2, Priority::Playing),
            (3, Priority::Waiting),
            (4, Priority::Playing),
            (5, Priority::Leaving),
            (6, Priority::Leaving),
        ] {
            let (s, o) = (spacer.clone(), order.clone());
            tasks.push(tokio::spawn(async move {
                let p = s.turn(priority).await;
                o.lock().unwrap().push(i);
                tokio::time::sleep(Duration::from_millis(10)).await;
                p.opened();
            }));
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        tasks.pop().unwrap().abort();
        tokio::time::sleep(Duration::from_secs(5)).await;
        assert!(
            order.lock().unwrap().is_empty(),
            "nothing while one opening is in progress"
        );
        held.opened();
        for t in tasks {
            within("the queue", t).await.unwrap();
        }
        assert_eq!(*order.lock().unwrap(), vec![5, 2, 4, 1, 3]);
        assert!(spacer.lock().queue.is_empty());
    }

    /// Review 2, item 5: an opening that kept trying past its hold (the turn
    /// went to the next) and then failed still counts as failing, so the
    /// next opening that reaches the relay tells the others the network is back.
    #[tokio::test(start_paused = true)]
    async fn an_opening_that_outlived_its_hold_and_failed_counts_as_failing() {
        let spacer = Arc::new(Spacer::default());
        let mut back = spacer.network_back();
        let mut slow = within("a turn", spacer.turn(Priority::Playing)).await;
        slow.release_turn();
        drop(slow);
        within("the next", spacer.turn(Priority::Playing))
            .await
            .opened();
        assert!(back.has_changed().unwrap(), "the network is back");
        back.borrow_and_update();
    }

    #[tokio::test(start_paused = true)]
    async fn the_network_coming_back_is_told_once_after_failures() {
        let spacer = Arc::new(Spacer::default());
        let mut back = spacer.network_back();
        for _ in 0..5 {
            drop(within("a failing opening", spacer.turn(Priority::Playing)).await);
        }
        assert!(!back.has_changed().unwrap());
        within("it works", spacer.turn(Priority::Playing))
            .await
            .opened();
        assert!(back.has_changed().unwrap());
        back.borrow_and_update();
        within("again", spacer.turn(Priority::Playing))
            .await
            .opened();
        assert!(
            !back.has_changed().unwrap(),
            "no failure since: nothing to tell"
        );
        // A turn released early (a hanging handshake) lets the next go.
        let mut slow = spacer.turn(Priority::Playing).await;
        slow.release_turn();
        within("the next", spacer.turn(Priority::Playing))
            .await
            .opened();
        slow.opened();
    }
}

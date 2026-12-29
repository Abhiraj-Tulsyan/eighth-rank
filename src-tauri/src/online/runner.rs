//! Runs one online game in the app: one task per game owns its [`Session`]
//! and its connection, carries out what it asks (connect, send, save, tell
//! the window, wake up), and takes that game's commands through its own
//! bounded queue. No state is shared behind an async lock: the task owns it.
//! The manager ([`super::manager`]) starts, routes to and watches the tasks;
//! it never runs a game.
//!
//! The order of actions is kept exactly: a `Save` is on disk (written,
//! flushed, renamed) before any frame after it leaves; when a save fails,
//! nothing after it in that batch is sent and the session is told. The save
//! itself runs on a blocking thread (`spawn_blocking`) that this task waits
//! for, so a slow disk slows this game only: the runtime's threads go on
//! running every other game (Tokio: a blocking call "would block the entire
//! thread").
//!
//! Every event carries the game's id and its life (1, then 2 after the
//! supervisor restarted it from its file), and the task keeps the latest of
//! each kind, so a window that attaches again (after a restart of the app, or
//! of its web view) gets the game as it is now.

use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::Instant;

use super::call::{Call, CallAction, CallInput, CallLink, CallOutput};
use super::chat::ChatAction;
use super::code::{GameCode, Room};
use super::diary::Problem;
use super::events::{GameEvent, GameId, OnlineEvent, OnlineSetup, SavedOnline, SentMessage};
use super::media::{CallMedia, DeviceKind, MediaCall, MediaConfig, MediaOut};
use super::message::OnlineMessage;
use super::relay;
use super::saved::{self, GameFile, SavedError, SavedSession};
use super::session::{Action, Input, Session};
use super::spacer::{Permit, Priority, Spacer};
use super::transport::{Connector, Incoming, Link, LinkEnds, Outgoing};

use crate::error_reports::with_panic_context;

/// Everything a running game needs from the app (the same for every game).
#[derive(Clone)]
pub struct Env {
    pub data_dir: PathBuf,
    pub version: String,
    pub relay_base: String,
    pub connector: Arc<dyn Connector>,
    /// A failure worth an error report, with the diary's newest lines.
    pub report: Arc<dyn Fn(Problem, Vec<String>) + Send + Sync>,
    /// Opens a call's voice channel (the `talk` crate; a fake in tests).
    pub media: Arc<dyn CallMedia>,
    /// The microphone and speaker chosen in the settings (ids; None: the
    /// system's default), read when a call starts.
    pub devices: Arc<dyn Fn() -> (Option<String>, Option<String>) + Send + Sync>,
    /// This player's name from the settings (None: none), read when a game's
    /// task starts; a change comes through `GameCtx::my_name`.
    pub name: Arc<dyn Fn() -> Option<String> + Send + Sync>,
}

/// Where a game's events go (the window's Channel for it).
pub type EventSink = Arc<dyn Fn(GameEvent) + Send + Sync>;

/// A game's event sink, swapped when the window attaches again. Its lock is
/// held only to read or swap the sink, never while an event is delivered.
#[derive(Clone)]
pub struct Sink(Arc<Mutex<(EventSink, bool)>>);

impl Sink {
    pub fn new(sink: EventSink) -> Sink {
        Sink(Arc::new(Mutex::new((sink, true))))
    }

    /// Events go nowhere until a window attaches (a game resumed at start).
    pub fn nowhere() -> Sink {
        Sink(Arc::new(Mutex::new((Arc::new(|_| {}), false))))
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, (EventSink, bool)> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn get(&self) -> EventSink {
        self.lock().0.clone()
    }

    /// A window's Channel takes this game's events from now on.
    pub fn set(&self, sink: EventSink) {
        *self.lock() = (sink, true);
    }

    /// A window has (or had) this game's events.
    pub fn attached(&self) -> bool {
        self.lock().1
    }

    /// The window's page reloaded: its Channel may be gone, so an end that
    /// comes before a window attaches again is kept for it (`Run::Over`)
    /// instead of being dropped (#23). The sink stays until one attaches.
    pub fn unseen(&self) {
        self.lock().1 = false;
    }
}

/// Writes and removes the games' files. The app's is [`Files`]; tests plug
/// in a slow, failing or panicking one. Always called on a blocking thread.
pub trait Disk: Send + Sync + 'static {
    fn save(&self, data_dir: &Path, file: &GameFile) -> Result<(), SavedError>;
    fn delete(&self, data_dir: &Path, id: &GameId) -> Result<(), SavedError>;
    fn load(&self, data_dir: &Path, id: &GameId) -> Result<Option<GameFile>, SavedError> {
        saved::load_game(data_dir, id)
    }
    /// The app-wide lock (see [`saved::lock`]).
    fn lock(&self, data_dir: &Path) -> Result<Option<saved::AppLock>, SavedError> {
        saved::lock(data_dir)
    }
}

/// The real files ([`saved`]).
pub struct Files;

impl Disk for Files {
    fn save(&self, data_dir: &Path, file: &GameFile) -> Result<(), SavedError> {
        saved::save_game(data_dir, file)
    }
    fn delete(&self, data_dir: &Path, id: &GameId) -> Result<(), SavedError> {
        saved::delete_game(data_dir, id)
    }
}

/// The wall clock in Unix ms (`crate::now_ms`; tests give a virtual one).
pub type WallClock = Arc<dyn Fn() -> i64 + Send + Sync>;

/// How a game begins.
pub enum Start {
    Create(OnlineSetup),
    Join(GameCode),
}

pub(crate) enum Command {
    Send(OnlineMessage, oneshot::Sender<Result<SentMessage, String>>),
    Accept(oneshot::Sender<Result<(), String>>),
    Leave(oneshot::Sender<()>),
    Diagnostics(oneshot::Sender<String>),
    TestLog(oneshot::Sender<serde_json::Value>),
    Call(CallAction, oneshot::Sender<Result<(), String>>),
    Chat(ChatAction, oneshot::Sender<Result<(), String>>),
    Device(DeviceKind, Option<String>, oneshot::Sender<()>),
    /// The game's name changed: written into its file (if it has one).
    Rename(Option<String>, oneshot::Sender<()>),
    /// A window attaches: the game as it is now goes to `sink`, then every
    /// event after it.
    Attach(EventSink, oneshot::Sender<()>),
    /// Tests: a bug in this game's task.
    #[cfg(test)]
    Panic,
    /// Online-test builds: the next move sent carries a wrong board fingerprint.
    #[cfg(feature = "online-test")]
    TestCorruptBoard(oneshot::Sender<()>),
}

/// This computer's time in ms, monotonic but anchored to the wall clock at
/// the start (so relay offsets compare with the window's `Date.now()`).
/// Tokio's clock, so tests can run games in paused time.
#[derive(Clone)]
pub struct Clock {
    wall: u64,
    start: Instant,
    wall_now: WallClock,
}

impl Clock {
    pub fn new(wall_now: WallClock) -> Clock {
        Clock {
            wall: wall_now().max(0) as u64,
            start: Instant::now(),
            wall_now,
        }
    }

    pub fn now(&self) -> u64 {
        self.wall + self.start.elapsed().as_millis() as u64
    }

    fn until(&self, at: u64) -> Duration {
        Duration::from_millis(at.saturating_sub(self.now()))
    }

    /// An event as the window takes it (see [`for_window`]).
    fn for_window(&self, event: OnlineEvent) -> OnlineEvent {
        for_window(event, self.now(), (self.wall_now)())
    }
}

/// An event with its relay-time offset against the window's clock
/// (`Date.now()`, the wall clock) instead of this monotonic one: they part
/// when the computer sleeps (the monotonic clock stands still) or the wall
/// clock is set. Relay − wall = (relay − ours) + (ours − wall), both now.
fn for_window(event: OnlineEvent, ours: u64, wall: i64) -> OnlineEvent {
    match event {
        OnlineEvent::Clock {
            offset_ms,
            rtt_ms,
            up_ms,
        } => OnlineEvent::Clock {
            offset_ms: offset_ms + ours as i64 - wall,
            rtt_ms,
            up_ms,
        },
        other => other,
    }
}

/// What the manager may read of a running game: kept up to date by its task.
#[derive(Debug, Clone, Default)]
pub struct StatusView {
    /// The room it is in now (a creator's changes with a new code).
    pub room: Option<Room>,
    pub role: Option<super::Role>,
    /// What its file holds, once it has one.
    pub saved: Option<SavedOnline>,
    /// It was left ([`Session::has_left`]): nothing to return to.
    pub left: bool,
}

impl StatusView {
    pub fn of(session: &Session, saved: Option<&SavedSession>) -> StatusView {
        StatusView {
            room: Some(session.room()),
            role: Some(session.role()),
            saved: saved.and_then(Session::summary),
            left: session.has_left(),
        }
    }
}

#[derive(Debug, Default)]
pub struct Status(Mutex<StatusView>);

impl Status {
    pub fn get(&self) -> StatusView {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn set(&self, view: StatusView) {
        *self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = view;
    }
}

/// What one game's task is given by the manager.
pub(crate) struct GameCtx {
    pub id: GameId,
    pub life: u32,
    pub created: u64,
    pub name: Option<String>,
    pub sink: Sink,
    pub status: Arc<Status>,
    /// What its call holds of the app's one voice ([`super::call::VoiceHold`]
    /// as a number), for the manager's rule; set after every step of the call.
    pub voice: Arc<std::sync::atomic::AtomicU8>,
    pub disk: Arc<dyn Disk>,
    pub spacer: Arc<Spacer>,
    /// This player's name, each time it changes in the settings (None: no name).
    pub my_name: watch::Receiver<Option<String>>,
}

/// How a game's task ended (a panic is the `JoinHandle`'s error instead).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskEnd {
    /// Its file is still there: the game can be returned to.
    pub kept: bool,
    /// A window had its events. If none had (a game that reconnected at
    /// start and ended before the window looked), `last` holds the game as
    /// it ended, its end included, for the window to take later.
    pub attached: bool,
    pub last: Vec<OnlineEvent>,
}

/// The diagnostics text ("Copy diagnostics"): the summary, then the diary.
/// Never the game's name (names stay out of reports and diagnostics).
pub fn diagnostics_text(
    version: &str,
    session: Option<&Session>,
    saved: Option<&SavedSession>,
) -> String {
    let mut out = format!(
        "8th Rank online diagnostics\napp {version} · protocol {} · {} {}\n",
        super::PROTOCOL_VERSION,
        std::env::consts::OS,
        std::env::consts::ARCH
    );
    let diary = session.map(Session::diary).or(saved.map(|s| &s.diary));
    match session {
        Some(s) => {
            out.push_str(&format!(
                "state: {} · role {} · game {}\n",
                s.connection_label(),
                s.role().word(),
                s.current_game()
            ));
            let ms = |v: Option<u64>| v.map_or("-".to_owned(), |v| format!("{v} ms"));
            out.push_str(&format!(
                "latency: median {}, 90th percentile {}\n",
                ms(s.latency().median()),
                ms(s.latency().p90())
            ));
        }
        None if saved.is_some() => out.push_str("state: saved, not running\n"),
        None => out.push_str("state: no online game\n"),
    }
    if let Some(d) = diary {
        out.push_str(&format!(
            "reconnects {} · resends {} · gaps {}\ndiary (newest last):\n",
            d.reconnects, d.resends, d.gaps
        ));
        for line in d.lines() {
            out.push_str(&line);
            out.push('\n');
        }
    }
    out
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TestEntry {
    by: &'static str,
    seq: u64,
    stamp: Option<u64>,
    message: OnlineMessage,
}

/// The current game's log for the test harness (`online_test_log`).
pub fn test_log(session: &Session) -> serde_json::Value {
    let game = session.current_game();
    let me = session.role();
    let Some(OnlineEvent::Log {
        entries,
        settled,
        horizon,
        ..
    }) = session.view(game)
    else {
        return serde_json::json!({ "game": game, "entries": [] });
    };
    // A chat entry by its place, not its words (as the log hash counts it):
    // an app restarted from its file no longer holds them.
    let entries: Vec<TestEntry> = entries
        .into_iter()
        .map(|e| TestEntry {
            by: if e.mine { me.word() } else { me.other().word() },
            seq: e.seq,
            stamp: e.stamp,
            message: match e.message {
                OnlineMessage::Chat { .. } => OnlineMessage::Chat {
                    text: String::new(),
                },
                other => other,
            },
        })
        .collect();
    let hash: String = Sha256::digest(serde_json::to_vec(&entries).unwrap_or_default())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let log = session.log(game);
    let (sent, acked, received, ack_sent) = log.map_or((0, 0, 0, 0), |l| {
        (l.sent_hi(), l.peer_ack, l.recv_upto(), l.ack_sent)
    });
    serde_json::json!({
        "game": game,
        "role": me.word(),
        "entries": entries,
        "mine": { "sent": sent, "acknowledged": acked },
        "friend": { "received": received, "acknowledged": ack_sent },
        "settled": settled,
        "horizon": horizon,
        "hash": hash,
        "clock": {
            "offsetMs": session.relay_clock().offset(),
            "rttMs": session.relay_clock().rtt(),
            "upMs": session.relay_clock().up(),
            "latencyMs": session.latency().recent(),
            "trace": session.clock_trace(),
        },
    })
}

/// A connection that waits for this game's turn at the spacer before it
/// opens (one opening at a time for the whole app; games being played
/// first). The link is handed back at once: the game goes on (commands,
/// timers, saves) while it waits, and sees `Opened` when its turn came and
/// the connection opened.
///
/// Between the game and the transport sits a small forwarder. It never
/// waits on the transport's queue (a full one means the line is broken), so
/// no cycle of bounded queues can form between them.
fn spaced_link(
    spacer: Arc<Spacer>,
    connector: Arc<dyn Connector>,
    url: String,
    priority: Priority,
) -> Link {
    let (link, ends) = Link::pair();
    tokio::spawn(async move {
        let LinkEnds { mut out, incoming } = ends;
        let permit = tokio::select! {
            permit = spacer.turn(priority) => permit,
            // The game dropped this link while it waited (it left, or reconnects anew).
            () = incoming.closed() => return,
        };
        let mut inner = connector.connect(&url);
        let mut permit = Some(permit);
        let hold = tokio::time::sleep(spacer.hold_max());
        tokio::pin!(hold);
        loop {
            tokio::select! {
                biased;
                message = inner.rx.recv() => {
                    let message = message.unwrap_or(Incoming::Closed { code: None, no_pong: false });
                    let last = matches!(message, Incoming::Closed { .. });
                    match &message {
                        Incoming::Opened => {
                            if let Some(p) = permit.take() {
                                p.opened();
                            }
                        }
                        // It failed before it reached the relay.
                        Incoming::Closed { .. } => drop(permit.take()),
                        _ => {}
                    }
                    if incoming.send(message).await.is_err() || last {
                        // Its game dropped the link meanwhile: given up, no failure.
                        if let Some(p) = permit.take() {
                            p.given_up();
                        }
                        break;
                    }
                }
                outgoing = out.recv() => match outgoing {
                    Some(o) => {
                        if let Err(mpsc::error::TrySendError::Full(_)) = inner.tx.try_send(o) {
                            log::info!("online: a connection stopped taking messages; it is dropped");
                            let _ = incoming
                                .send(Incoming::Closed { code: None, no_pong: false })
                                .await;
                            break;
                        }
                    }
                    // The game dropped the link (given up, no failure):
                    // dropping ours closes the socket.
                    None => {
                        if let Some(p) = permit.take() {
                            p.given_up();
                        }
                        break;
                    }
                },
                () = &mut hold, if permit.as_ref().is_some_and(Permit::holds_turn) => {
                    // A handshake that hangs keeps the others waiting no longer;
                    // how it went is still counted when it ends.
                    if let Some(p) = permit.as_mut() {
                        p.release_turn();
                    }
                }
            }
        }
    });
    link
}

/// An error report is written to disk (a pending report): never on the
/// runtime's threads, never waited for.
pub(crate) fn report_off_the_runtime(env: &Env, problem: Problem, lines: Vec<String>) {
    let report = env.report.clone();
    match tokio::runtime::Handle::try_current() {
        Ok(handle) => {
            handle.spawn_blocking(move || report(problem, lines));
        }
        Err(_) => report(problem, lines),
    }
}

/// A call's voice channel, closed off the runtime's threads however the
/// game's task ends (a panic too): closing `talk`'s channel waits for its
/// voice thread, which must never hold up another game.
struct Media(Option<Box<dyn MediaCall>>);

impl Media {
    fn get(&self) -> &dyn MediaCall {
        self.0.as_deref().expect("an open channel")
    }

    fn leave(mut self) {
        if let Some(m) = self.0.take() {
            std::thread::spawn(move || m.leave());
        }
    }
}

impl Drop for Media {
    fn drop(&mut self) {
        if let Some(m) = self.0.take() {
            std::thread::spawn(move || drop(m));
        }
    }
}

/// A game's file, written on a blocking thread the game's task waits for.
async fn write_file(disk: Arc<dyn Disk>, dir: PathBuf, file: GameFile) -> bool {
    on_disk("a game could not be saved", move || disk.save(&dir, &file)).await
}

/// A game's file written or removed on a blocking thread; false (and
/// logged) when that failed. A panic there is this game's panic (the
/// supervisor restarts it from its file, which is the old save or the new).
async fn on_disk(
    failed: &str,
    work: impl FnOnce() -> Result<(), SavedError> + Send + 'static,
) -> bool {
    match tokio::task::spawn_blocking(work).await {
        Ok(Ok(())) => true,
        Ok(Err(err)) => {
            log::warn!("online: {failed}: {err}");
            false
        }
        Err(e) if e.is_panic() => std::panic::resume_unwind(e.into_panic()),
        Err(_) => false,
    }
}

async fn next(link: &mut Option<Link>) -> Incoming {
    match link {
        Some(l) => l.rx.recv().await.unwrap_or(Incoming::Closed {
            code: None,
            no_pong: false,
        }),
        None => std::future::pending().await,
    }
}

/// The latest event of each kind, in the order they came: what a window
/// that attaches again needs to show the game as it is now.
#[derive(Default)]
struct Replay {
    order: u64,
    kept: BTreeMap<ReplayKey, (u64, OnlineEvent)>,
    /// How the room ended, once it has.
    ended: Option<OnlineEvent>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum ReplayKey {
    /// Waiting, joining or the invitation: where a game that has not begun stands.
    Phase,
    Started,
    Log(u32),
    Connection,
    Friend,
    FriendName,
    Clock,
    Chat,
    Call,
}

impl Replay {
    fn keep(&mut self, event: &OnlineEvent) {
        let key = match event {
            OnlineEvent::Waiting { .. } | OnlineEvent::Joining | OnlineEvent::Invitation { .. } => {
                ReplayKey::Phase
            }
            OnlineEvent::Started { game, .. } => {
                // The window needs the current game's log and the last one's
                // (its late chat): older games' logs are not kept.
                let oldest = game.saturating_sub(1);
                self.kept
                    .retain(|k, _| !matches!(k, ReplayKey::Log(g) if *g < oldest));
                ReplayKey::Started
            }
            OnlineEvent::Log { game, .. } => {
                let current = match self.kept.get(&ReplayKey::Started) {
                    Some((_, OnlineEvent::Started { game, .. })) => *game,
                    _ => 1,
                };
                if *game + 1 < current {
                    return;
                }
                ReplayKey::Log(*game)
            }
            OnlineEvent::Connection { .. } => ReplayKey::Connection,
            OnlineEvent::Friend { .. } => ReplayKey::Friend,
            OnlineEvent::FriendName { .. } => ReplayKey::FriendName,
            OnlineEvent::Clock { .. } => ReplayKey::Clock,
            OnlineEvent::Chat { .. } => ReplayKey::Chat,
            OnlineEvent::Call { .. } => ReplayKey::Call,
            OnlineEvent::Ended { .. } => {
                self.ended = Some(event.clone());
                return;
            }
            // Moments, not states: a level, a device notice.
            OnlineEvent::CallLevel { .. } | OnlineEvent::CallDevice { .. } => return,
        };
        self.order += 1;
        self.kept.insert(key, (self.order, event.clone()));
    }

    fn events(&self) -> Vec<OnlineEvent> {
        let mut all: Vec<&(u64, OnlineEvent)> = self.kept.values().collect();
        all.sort_by_key(|(order, _)| *order);
        all.into_iter()
            .map(|(_, e)| e.clone())
            .chain(self.ended.clone())
            .collect()
    }
}

struct Task {
    ctx: GameCtx,
    /// The diary's newest lines, for the report of a panic in the session.
    context: Arc<Vec<String>>,
    session: Session,
    env: Env,
    link: Option<Link>,
    wake: Option<u64>,
    clock: Clock,
    /// The room's voice calls (call.rs) and the open voice channel, with
    /// the number of its join (events of an older channel are dropped).
    call: Call,
    media: Option<(u64, Media)>,
    joins: u64,
    media_tx: mpsc::UnboundedSender<(u64, MediaOut)>,
    /// What the call machine has still to take, in order.
    call_inputs: VecDeque<CallInput>,
    driving: bool,
    finished: bool,
    replay: Replay,
    /// The last snapshot on disk, while the game's file is there (a rename
    /// writes it again with the new name).
    last_saved: Option<Box<SavedSession>>,
    /// Answers to send once the current batch of actions ran.
    after_batch: Vec<oneshot::Sender<()>>,
}

impl Task {
    /// Carries out actions in order, then lets the call machine take what
    /// they brought; true when the session is over.
    async fn execute(&mut self, actions: Vec<Action>) -> bool {
        let finished = self.execute_actions(actions).await;
        self.finished |= finished;
        self.drive_call().await;
        self.update_status();
        self.finished
    }

    async fn execute_actions(&mut self, actions: Vec<Action>) -> bool {
        let mut batch = actions;
        let mut finished = false;
        // The writer's queue was full: the line counts as lost (told after the batch).
        let mut line_lost = false;
        loop {
            let mut save_failed = false;
            for action in batch {
                match action {
                    Action::Connect { endpoint, room } => {
                        self.close_link(false);
                        let url = relay::url(&self.env.relay_base, endpoint, &room);
                        let priority = if self.session.is_leaving() {
                            Priority::Leaving
                        } else if self.session.holds_seat() {
                            Priority::Playing
                        } else {
                            Priority::Waiting
                        };
                        self.link = Some(spaced_link(
                            self.ctx.spacer.clone(),
                            self.env.connector.clone(),
                            url,
                            priority,
                        ));
                        line_lost = false;
                    }
                    Action::Disconnect { for_good } => self.close_link(for_good),
                    Action::SendBinary(bytes) if !save_failed => {
                        line_lost |= !self.write(Outgoing::Binary(bytes));
                    }
                    Action::SendText(text) if !save_failed => {
                        line_lost |= !self.write(Outgoing::Text(text));
                    }
                    Action::SendBinary(_) | Action::SendText(_) => {}
                    Action::Ping => line_lost |= !self.write(Outgoing::Ping),
                    Action::Save(snapshot) => {
                        if !self.save(snapshot).await {
                            save_failed = true;
                        }
                    }
                    Action::DeleteSaved => self.delete_file().await,
                    Action::Emit(event) => self.emit(event),
                    Action::Report(problem) => {
                        report_off_the_runtime(&self.env, problem, self.session.diary().tail(35));
                    }
                    Action::Wake(at) => self.wake = at,
                    Action::Finished => finished = true,
                    Action::Call { stamp, message } => self
                        .call_inputs
                        .push_back(CallInput::Peer { stamp, message }),
                    Action::Voice(v) => self.call_inputs.push_back(CallInput::Relay(v)),
                }
            }
            if finished {
                return true;
            }
            let now = self.clock.now();
            if save_failed {
                batch = self.session.handle(now, Input::SaveFailed);
                continue;
            }
            if line_lost {
                line_lost = false;
                batch = self.session.handle(
                    now,
                    Input::Closed {
                        code: None,
                        no_pong: false,
                    },
                );
                continue;
            }
            return false;
        }
    }

    /// Queues one message for the connection; false when its queue is full
    /// (the line is not taking anything: it is dropped, and the game reconnects).
    fn write(&mut self, message: Outgoing) -> bool {
        let Some(l) = &self.link else {
            return true;
        };
        match l.tx.try_send(message) {
            Ok(()) => true,
            Err(mpsc::error::TrySendError::Full(_)) => {
                log::info!("online: a game's connection queue is full; it reconnects");
                self.link = None;
                false
            }
            // The transport ended: its `Closed` is on its way to this task.
            Err(mpsc::error::TrySendError::Closed(_)) => true,
        }
    }

    fn close_link(&mut self, for_good: bool) {
        if let Some(old) = self.link.take() {
            let _ = old.tx.try_send(Outgoing::Close { for_good });
        }
    }

    async fn save(&mut self, snapshot: Box<SavedSession>) -> bool {
        let file = GameFile {
            format: saved::GAME_FORMAT,
            id: self.ctx.id.clone(),
            name: self.ctx.name.clone(),
            created: self.ctx.created,
            session: (*snapshot).clone(),
        };
        if !write_file(self.ctx.disk.clone(), self.env.data_dir.clone(), file).await {
            return false;
        }
        self.last_saved = Some(snapshot);
        true
    }

    async fn delete_file(&mut self) {
        let disk = self.ctx.disk.clone();
        let dir = self.env.data_dir.clone();
        let id = self.ctx.id.clone();
        if on_disk("a game's file could not be removed", move || {
            disk.delete(&dir, &id)
        })
        .await
        {
            self.last_saved = None;
        }
    }

    async fn rename(&mut self, name: Option<String>) {
        self.ctx.name = name;
        if let Some(snapshot) = self.last_saved.clone() {
            self.save(snapshot).await;
        }
    }

    fn deliver(&self, event: OnlineEvent) {
        let sink = self.ctx.sink.get();
        sink(GameEvent {
            game: self.ctx.id.clone(),
            life: self.ctx.life,
            event,
        });
    }

    fn emit(&mut self, event: OnlineEvent) {
        self.replay.keep(&event);
        let event = self.clock.for_window(event);
        self.deliver(event);
    }

    /// A window attaches: this game as it is now, then everything after it.
    fn attach(&mut self, sink: EventSink) {
        for event in self.replay.events() {
            sink(GameEvent {
                game: self.ctx.id.clone(),
                life: self.ctx.life,
                event: self.clock.for_window(event),
            });
        }
        self.ctx.sink.set(sink);
    }

    fn update_status(&self) {
        let mut view = StatusView::of(&self.session, self.last_saved.as_deref());
        // What its file held last: kept once the file is gone, so a game
        // that ended unseen can still be shown and saved to Games.
        view.saved = view.saved.or_else(|| self.ctx.status.get().saved);
        self.ctx.status.set(view);
    }

    /// Feeds the call machine what waits for it (the room's state first),
    /// and carries out what it says; once, however deep the calls nest.
    async fn drive_call(&mut self) {
        if self.driving {
            return;
        }
        self.driving = true;
        let now = self.clock.now();
        let link = if self.finished {
            CallLink::default()
        } else {
            self.session.call_link(now)
        };
        self.call_inputs.push_front(CallInput::Link(link));
        if self.finished {
            self.call_inputs.push_back(CallInput::Closed);
        }
        while let Some(input) = self.call_inputs.pop_front() {
            let now = self.clock.now();
            let outputs = self.call.handle(now, input).unwrap_or_default();
            self.call_outputs(now, outputs).await;
        }
        self.driving = false;
    }

    /// The app is closing: a call (or a ring) ends as with Hang up, so the
    /// friend hears of it now rather than when the relay times it out.
    async fn hang_up_before_closing(&mut self) {
        if self.call.current().is_some() {
            let now = self.clock.now();
            if let Ok(outputs) = self.call.handle(now, CallInput::Press(CallAction::HangUp)) {
                self.call_outputs(now, outputs).await;
            }
        }
    }

    /// A press on the call bar.
    async fn press(&mut self, action: CallAction) -> Result<(), String> {
        let now = self.clock.now();
        let outputs = self.call.handle(now, CallInput::Press(action))?;
        self.call_outputs(now, outputs).await;
        self.drive_call().await;
        Ok(())
    }

    /// What a voice channel said.
    async fn on_media(&mut self, join: u64, out: MediaOut) {
        if self.media.as_ref().map(|(j, _)| *j) != Some(join) {
            return; // an older channel's last words
        }
        match out {
            MediaOut::Level {
                me,
                level,
                speaking,
            } => self.deliver(OnlineEvent::CallLevel {
                me,
                level,
                speaking,
            }),
            MediaOut::Device(notice) => self.deliver(OnlineEvent::CallDevice { notice }),
            MediaOut::Event(e) => {
                self.call_inputs.push_back(CallInput::Media(e));
                self.drive_call().await;
            }
        }
    }

    async fn call_outputs(&mut self, now: u64, outputs: Vec<CallOutput>) {
        // Before anything goes out, and so before a press is answered: the
        // manager's next press sees it.
        self.ctx.voice.store(
            self.call.voice_hold() as u8,
            std::sync::atomic::Ordering::SeqCst,
        );
        for output in outputs {
            match output {
                CallOutput::SendPeer(message) => match self.session.send_call(now, message) {
                    Ok(actions) => {
                        let finished = self.execute_actions(actions).await;
                        self.finished |= finished;
                    }
                    Err(_) => self.call_inputs.push_back(CallInput::SendFailed),
                },
                CallOutput::SendRelay(control) => {
                    let actions = self.session.send_voice(now, control);
                    let finished = self.execute_actions(actions).await;
                    self.finished |= finished;
                }
                CallOutput::Join { call } => {
                    if let Some((_, old)) = self.media.take() {
                        old.leave();
                    }
                    let Some((send, receive)) = self.session.voice_keys(&call) else {
                        self.call_inputs.push_back(CallInput::Media(
                            super::call::MediaEvent::Failed(super::call::MediaProblem::Other),
                        ));
                        continue;
                    };
                    self.joins += 1;
                    let join = self.joins;
                    let tx = self.media_tx.clone();
                    let me = self.session.role().rank();
                    let sink: super::media::MediaSink = Arc::new(move |out| {
                        let _ = tx.send((join, out));
                    });
                    // The settings and the devices are read, and the channel
                    // opened, on a blocking thread this game waits for.
                    let (devices, media) = (self.env.devices.clone(), self.env.media.clone());
                    let joined = tokio::task::spawn_blocking(move || {
                        let (input, output) = devices();
                        let config = MediaConfig {
                            me,
                            send,
                            receive,
                            input,
                            output,
                        };
                        media.join(config, sink)
                    })
                    .await;
                    match joined {
                        Ok(Ok(channel)) => self.media = Some((join, Media(Some(channel)))),
                        Ok(Err(problem)) => self
                            .call_inputs
                            .push_back(CallInput::Media(super::call::MediaEvent::Failed(problem))),
                        Err(e) if e.is_panic() => std::panic::resume_unwind(e.into_panic()),
                        Err(_) => self.call_inputs.push_back(CallInput::Media(
                            super::call::MediaEvent::Failed(super::call::MediaProblem::Other),
                        )),
                    }
                }
                CallOutput::Signal(signal) => {
                    if let Some((_, m)) = &self.media {
                        m.get().signal(signal);
                    }
                }
                CallOutput::Silent(silent) => {
                    if let Some((_, m)) = &self.media {
                        m.get().set_silent(silent);
                    }
                }
                CallOutput::Replace => {
                    if let Some((_, m)) = &self.media {
                        m.get().replace();
                    }
                }
                CallOutput::Leave => {
                    if let Some((_, m)) = self.media.take() {
                        m.leave();
                    }
                }
                CallOutput::View(call) => self.emit(OnlineEvent::Call { call }),
            }
        }
    }

    /// One of the window's commands; the actions it brings. Leave is answered
    /// only once its actions ran (the leave saved and handed to the line).
    async fn command(&mut self, command: Command) -> Vec<Action> {
        let now = self.clock.now();
        match command {
            Command::Send(message, reply) => match self.session.send(now, message) {
                Ok((sent, actions)) => {
                    let _ = reply.send(Ok(sent));
                    actions
                }
                Err(err) => {
                    let _ = reply.send(Err(err));
                    Vec::new()
                }
            },
            Command::Accept(reply) => match self.session.accept(now) {
                Ok(actions) => {
                    let _ = reply.send(Ok(()));
                    actions
                }
                Err(err) => {
                    let _ = reply.send(Err(err));
                    Vec::new()
                }
            },
            Command::Leave(reply) => {
                self.after_batch.push(reply);
                self.session.leave(now)
            }
            Command::Diagnostics(reply) => {
                let _ = reply.send(diagnostics_text(
                    &self.env.version,
                    Some(&self.session),
                    None,
                ));
                Vec::new()
            }
            Command::TestLog(reply) => {
                let _ = reply.send(test_log(&self.session));
                Vec::new()
            }
            Command::Call(action, reply) => {
                let _ = reply.send(self.press(action).await);
                Vec::new()
            }
            #[cfg(feature = "online-test")]
            Command::TestCorruptBoard(reply) => {
                self.session.test_corrupt_next_board();
                let _ = reply.send(());
                Vec::new()
            }
            Command::Chat(action, reply) => match self.session.chat_press(now, action) {
                Ok(actions) => {
                    let _ = reply.send(Ok(()));
                    actions
                }
                Err(err) => {
                    let _ = reply.send(Err(err));
                    Vec::new()
                }
            },
            Command::Device(kind, device, reply) => {
                if let Some((_, m)) = &self.media {
                    m.get().set_device(kind, device);
                }
                let _ = reply.send(());
                Vec::new()
            }
            Command::Rename(name, reply) => {
                self.rename(name).await;
                let _ = reply.send(());
                Vec::new()
            }
            Command::Attach(sink, reply) => {
                self.attach(sink);
                let _ = reply.send(());
                Vec::new()
            }
            #[cfg(test)]
            Command::Panic => panic!("test: a bug in one online game's task"),
        }
    }
}

/// How a game's task begins: its session and first actions.
pub(crate) struct Begin {
    pub session: Session,
    pub actions: Vec<Action>,
    pub clock: Clock,
    pub leave_now: bool,
    /// The snapshot its file holds (a game resumed from its file).
    pub saved: Option<Box<SavedSession>>,
}

/// Starts a game's task. Its commands come on the returned queue (bounded:
/// a full one answers "busy" for this game only).
pub(crate) fn launch(
    ctx: GameCtx,
    env: Env,
    begin: Begin,
    queue: usize,
) -> (mpsc::Sender<Command>, tokio::task::JoinHandle<TaskEnd>) {
    let (tx, rx) = mpsc::channel(queue);
    let (media_tx, media_rx) = mpsc::unbounded_channel();
    let task = Task {
        ctx,
        context: Arc::default(),
        session: begin.session,
        env,
        link: None,
        wake: None,
        clock: begin.clock,
        call: Call::default(),
        media: None,
        joins: 0,
        media_tx,
        call_inputs: VecDeque::new(),
        driving: false,
        finished: false,
        replay: Replay::default(),
        last_saved: begin.saved,
        after_batch: Vec::new(),
    };
    let handle = tokio::spawn(run(task, begin.actions, begin.leave_now, rx, media_rx));
    (tx, handle)
}

async fn run(
    mut task: Task,
    first: Vec<Action>,
    leave_now: bool,
    mut commands: mpsc::Receiver<Command>,
    mut media_rx: mpsc::UnboundedReceiver<(u64, MediaOut)>,
) -> TaskEnd {
    let mut network_back = task.ctx.spacer.network_back();
    network_back.borrow_and_update();
    task.update_status();
    // This player's name, as the settings have it: the friend gets it once both hellos allow.
    let mut first = first;
    let name = (task.env.name)();
    first.extend(task.session.set_my_name(task.clock.now(), name.as_deref()));
    let mut over = task.execute(first).await;
    if !over && leave_now {
        let actions = task.session.leave(task.clock.now());
        over = task.execute(actions).await;
    }
    while !over {
        let sleep = task.wake.map(|at| task.clock.until(at));
        let call_sleep = task.call.next_wake().map(|at| task.clock.until(at));
        // In a fixed order when several are ready at once, so a game's story
        // depends only on what happens to it (and tests can replay it).
        let actions = tokio::select! {
            biased;
            command = commands.recv() => match command {
                // The app is closing: the game stays saved; a call ends
                // (the friend is told before the link closes).
                None => {
                    task.hang_up_before_closing().await;
                    break;
                }
                Some(command) => task.command(command).await,
            },
            Some((join, out)) = media_rx.recv() => {
                task.on_media(join, out).await;
                Vec::new()
            }
            // Another game's connection opened after openings that failed:
            // the network is back; a reconnect waiting out its backoff goes now.
            Ok(()) = network_back.changed() => {
                let now = task.clock.now();
                task.session.network_back(now)
            }
            Ok(()) = task.ctx.my_name.changed() => {
                let name = task.ctx.my_name.borrow_and_update().clone();
                task.session.set_my_name(task.clock.now(), name.as_deref())
            }
            _ = tokio::time::sleep(call_sleep.unwrap_or(Duration::ZERO)), if call_sleep.is_some() => {
                task.call_inputs.push_back(CallInput::Tick);
                Vec::new()
            }
            incoming = next(&mut task.link) => {
                let now = task.clock.now();
                let input = match incoming {
                    Incoming::Opened => Input::Connected,
                    Incoming::Binary(b) => Input::Binary(b),
                    Incoming::Text(t) => Input::Text(t),
                    Incoming::Closed { code, no_pong } => {
                        task.link = None;
                        Input::Closed { code, no_pong }
                    }
                };
                let context = task.context.clone();
                with_panic_context(context, || task.session.handle(now, input))
            }
            _ = tokio::time::sleep(sleep.unwrap_or(Duration::ZERO)), if sleep.is_some() => {
                let context = task.context.clone();
                let now = task.clock.now();
                with_panic_context(context, || task.session.handle(now, Input::Tick))
            }
        };
        over = task.execute(actions).await;
        for reply in task.after_batch.drain(..) {
            let _ = reply.send(());
        }
        task.context = Arc::new(task.session.diary().tail(30));
    }
    for reply in task.after_batch.drain(..) {
        let _ = reply.send(());
    }
    // The app is closing or the game ended: no call outlives its room.
    if let Some((_, m)) = task.media.take() {
        m.leave();
    }
    task.close_link(false);
    TaskEnd {
        kept: task.last_saved.is_some(),
        attached: task.ctx.sink.attached(),
        last: task.replay.events(),
    }
}

#[cfg(test)]
#[path = "runner_tests.rs"]
mod tests;

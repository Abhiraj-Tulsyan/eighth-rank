//! The app's online games (docs/online-multi-game-plan.md §5.3): up to
//! [`MAX_GAMES`] at once, each in its own task ([`super::runner`]) with its
//! own connection, room, keys, timers, chat, call and file. The manager runs
//! no game. It only:
//!
//! 1. **starts games** (Create, Join, and at start every saved game, which
//!    reconnects by itself) and refuses the 11th;
//! 2. **routes commands** by the game's id, through each game's own bounded
//!    queue: a full queue answers "busy" for that game only;
//! 3. **watches the tasks** (a supervisor, as Erlang/OTP's one_for_one): a
//!    game whose task panics is started again from its own file after 1, 5
//!    and 15 s, at most [`RESTARTS_MAX`] times in [`RESTART_WINDOW`]; after
//!    that it is stopped, kept on disk and reported. No other game is touched;
//! 4. **holds the app-wide lock** once online play was used, until the app
//!    closes (one copy of the app per data folder runs online games);
//! 5. shares the **connection spacer** between the games.
//!
//! Its map's lock (a plain `std::sync::Mutex`) is held only to read or change
//! the map: never across an `.await`, never while a file or an OS lock is
//! taken, never while a game is restored or an event delivered. A game whose
//! file is read or written outside its task (a start, a rename, a leave of a
//! kept game) is claimed first ([`Run::Busy`]), under the map's lock, so no
//! two writers ever touch one file. Games never wait on the manager: they are
//! reached by commands with one-shot answers, so no cycle of bounded queues
//! can form.

use std::collections::{BTreeMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tokio::sync::{mpsc, oneshot};
use tokio::time::Instant;

use super::call::{CallAction, VoiceHold};
use super::chat::ChatAction;
use super::code::GameCode;
use super::diary::Problem;
use super::events::{
    ColorChoice, GameEvent, GameId, OnlineEnd, OnlineEvent, OnlineGameInfo, OnlineSetup,
    SentMessage,
};
use super::media::DeviceKind;
use super::message::{Color, GameSetup, OnlineMessage};
use super::runner::{
    self, Begin, Clock, Command, Disk, Env, EventSink, Files, GameCtx, Sink, Start, Status,
    StatusView, TaskEnd, WallClock, report_off_the_runtime,
};
use super::saved::{self, AppLock, GameFile, SavedSession};
use super::session::Session;
use super::spacer::Spacer;

/// The most online games at once: running, waiting for a friend, finished
/// with their room still open, and kept to return to (owner, 2026-12-13).
pub const MAX_GAMES: usize = 10;
/// A game whose task panics is started again from its file this many times
/// within [`RESTART_WINDOW`]; the next panic stops it.
pub const RESTARTS_MAX: usize = 3;
pub const RESTART_WINDOW: Duration = Duration::from_secs(600);
/// How long the supervisor waits before each restart (the 1st, 2nd, 3rd).
pub const RESTART_DELAYS: [Duration; RESTARTS_MAX] = [
    Duration::from_secs(1),
    Duration::from_secs(5),
    Duration::from_secs(15),
];
/// Commands waiting for one game.
pub const COMMAND_QUEUE: usize = 32;
/// A name is 1–40 characters.
pub const NAME_MAX: usize = 40;
/// How long a device switch waits for the games' answers (all of them together).
const DEVICE_WAIT: Duration = Duration::from_secs(5);

pub const NOT_RUNNING: &str = "No online game is running.";
pub const BUSY: &str = "That online game is busy. Try again in a moment.";
pub const TOO_MANY: &str = "You have 10 online games. Finish or leave one first.";
pub const OTHER_COPY: &str = "Online play is open in another 8th Rank window.";
pub const NO_GAME: &str = "There is no online game to return to.";

/// The parts tests replace (the app uses [`Config::default`]).
#[derive(Clone)]
pub struct Config {
    pub disk: Arc<dyn Disk>,
    pub spacer: Arc<Spacer>,
    /// Seeds for the sessions' timing (jitter); the OS in the app.
    pub seeds: Arc<dyn Fn() -> u64 + Send + Sync>,
    /// New codes (the OS in the app).
    pub codes: Arc<dyn Fn() -> GameCode + Send + Sync>,
    /// New game ids (the OS in the app).
    pub ids: Arc<dyn Fn() -> GameId + Send + Sync>,
    pub wall: WallClock,
    pub restarts_max: usize,
    /// Tests: these games' restore panics (a bug in 8th Rank).
    #[cfg(test)]
    pub panic_on_restore: Arc<Mutex<std::collections::HashSet<GameId>>>,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            disk: Arc::new(Files),
            spacer: Arc::new(Spacer::default()),
            seeds: Arc::new(|| {
                let mut b = [0u8; 8];
                let _ = getrandom::fill(&mut b);
                u64::from_le_bytes(b)
            }),
            codes: Arc::new(|| GameCode::random().expect("the operating system's random numbers")),
            ids: Arc::new(GameId::random),
            wall: Arc::new(crate::now_ms),
            restarts_max: RESTARTS_MAX,
            #[cfg(test)]
            panic_on_restore: Arc::default(),
        }
    }
}

/// Where one game is.
enum Run {
    Running {
        tx: mpsc::Sender<Command>,
    },
    /// Its task panicked; it starts again from its file after a pause.
    Restarting,
    /// Its file is being read or written outside a task (a start, a rename,
    /// a leave of a kept game): nothing else may touch it meanwhile.
    Busy,
    /// Not running: kept on disk to return to.
    Kept,
    /// It ended while no window had its events (it reconnected at start and
    /// the friend left, or its room expired): the game as it ended, for the
    /// window to take (its result goes to Games then).
    Over {
        events: Vec<OnlineEvent>,
    },
}

struct Entry {
    /// Creation order (the list never reorders).
    order: u64,
    created: u64,
    /// The name only this computer knows (None: the code's first group).
    name: Option<String>,
    /// The life of its latest task (1, 2 after a restart, …).
    life: u32,
    run: Run,
    sink: Sink,
    status: Arc<Status>,
    /// What its call holds of the app's one voice (its task sets it; nothing
    /// once its task has ended).
    voice: Arc<std::sync::atomic::AtomicU8>,
    /// What the app gave when the game started (for restarts).
    env: Env,
    /// When its task panicked, within [`RESTART_WINDOW`].
    panics: VecDeque<Instant>,
}

impl Entry {
    fn name(&self) -> String {
        self.name.clone().unwrap_or_else(|| {
            self.status
                .get()
                .room
                .map_or_else(|| "Online game".to_owned(), |r| default_name(r.as_str()))
        })
    }

    /// It runs, or is about to (its clock is going).
    fn running(&self) -> bool {
        matches!(self.run, Run::Running { .. } | Run::Restarting | Run::Busy)
    }
}

/// The code's first group (the first four symbols of its room), as both
/// players saw it: "7KQ2".
pub fn default_name(room: &str) -> String {
    room.chars().take(4).collect()
}

/// A name as the person typed it: trimmed; empty means the default.
pub fn check_name(name: Option<&str>) -> Result<Option<String>, String> {
    let Some(name) = name.map(str::trim).filter(|n| !n.is_empty()) else {
        return Ok(None);
    };
    if name.chars().count() > NAME_MAX {
        return Err(format!("A name is at most {NAME_MAX} characters."));
    }
    // Control characters, and the ones that turn text around (a name could
    // otherwise show as something else in the list).
    let hidden = |c: char| {
        c.is_control()
            || matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
    };
    if name.chars().any(hidden) {
        return Err(
            "A name can hold letters, numbers, spaces and signs, but no control characters.".into(),
        );
    }
    Ok(Some(name.to_owned()))
}

/// Why a game kept on disk could not be started.
#[derive(Debug, Clone, PartialEq, Eq)]
enum StartError {
    /// Something else is starting, renaming or leaving it now.
    Busy,
    /// Another copy of the app runs online play on this data folder.
    OtherCopy,
    /// Its file is gone.
    Missing,
    /// Its file cannot be read as a game.
    Damaged(String),
    /// Anything else (reading the disk failed, the app is closing).
    Other(String),
}

impl StartError {
    fn message(&self) -> String {
        match self {
            StartError::Busy => BUSY.into(),
            StartError::OtherCopy => OTHER_COPY.into(),
            StartError::Missing => NO_GAME.into(),
            StartError::Damaged(what) => format!("The saved online game is damaged ({what})."),
            StartError::Other(what) => what.clone(),
        }
    }
}

#[derive(Default)]
struct Games {
    map: BTreeMap<GameId, Entry>,
    next_order: u64,
    /// The app is closing: nothing is started or restarted any more.
    closing: bool,
    /// Another copy of the app held online play at the last look.
    blocked: bool,
}

struct Inner {
    games: Mutex<Games>,
    config: Config,
    /// The saved games were looked for: once, one look at a time (the
    /// start-up's and the window's first call can come together); a look
    /// that failed is tried again at the next use.
    loaded: tokio::sync::OnceCell<()>,
    /// Talk, Accept and Voice on go one at a time, each until its game has
    /// taken it: two at once can never both find the voice free.
    voice: tokio::sync::Mutex<()>,
    /// The app-wide lock, held from the first use of online play until the
    /// app closes: taken once, one attempt at a time (an OS lock taken twice
    /// in one process refuses the second); refused, it is tried again.
    app_lock: tokio::sync::OnceCell<AppLock>,
    /// Tests: each game's tasks running now, and the most ever at once.
    #[cfg(test)]
    tasks: Mutex<std::collections::HashMap<GameId, (usize, usize)>>,
}

/// The app's online play: every game, by id.
pub struct Online {
    inner: Arc<Inner>,
    #[cfg(not(target_os = "android"))]
    pub gate: super::gate::GateMemory,
    /// The person confirmed closing the window during a game.
    close_allowed: AtomicBool,
}

impl Default for Online {
    fn default() -> Self {
        Online::with_config(Config::default())
    }
}

/// Closing the app (dropping its state): every game's queue closes, so each
/// task hangs up a call and stops; the games stay saved.
impl Drop for Online {
    fn drop(&mut self) {
        let senders: Vec<mpsc::Sender<Command>> = {
            let mut g = self.inner.lock();
            g.closing = true;
            g.map
                .values_mut()
                .filter_map(|e| match std::mem::replace(&mut e.run, Run::Kept) {
                    Run::Running { tx } => Some(tx),
                    _ => None,
                })
                .collect()
        };
        drop(senders);
    }
}

/// Sent to the window when it is asked to close during online games, with
/// how many games run: the window asks "Leave the game? Your clock keeps
/// running." and then calls `online_close_window` (or does nothing to stay).
pub const CLOSE_REQUESTED_EVENT: &str = "online-close-requested";

fn colour_choice(setup: &OnlineSetup) -> Color {
    match setup.color {
        ColorChoice::White => Color::White,
        ColorChoice::Black => Color::Black,
        ColorChoice::Random => {
            let mut b = [0u8; 1];
            let _ = getrandom::fill(&mut b);
            if b[0] & 1 == 0 {
                Color::White
            } else {
                Color::Black
            }
        }
    }
}

impl Inner {
    /// The map's lock: never held across an `.await` (tests check it).
    fn lock(&self) -> MutexGuard<'_, Games> {
        self.games.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn ctx(&self, id: &GameId, e: &Entry) -> GameCtx {
        GameCtx {
            id: id.clone(),
            life: e.life,
            created: e.created,
            name: e.name.clone(),
            sink: e.sink.clone(),
            status: e.status.clone(),
            voice: e.voice.clone(),
            disk: self.config.disk.clone(),
            spacer: self.config.spacer.clone(),
        }
    }

    /// Takes the app-wide lock (on a blocking thread, the map's lock not
    /// held) if this app does not hold it yet; held until the app closes.
    async fn ensure_lock(&self, env: &Env) -> Result<(), StartError> {
        self.app_lock
            .get_or_try_init(|| async {
                let (dir, disk) = (env.data_dir.clone(), self.config.disk.clone());
                let got = tokio::task::spawn_blocking(move || disk.lock(&dir))
                    .await
                    .map_err(|e| StartError::Other(e.to_string()))?
                    .map_err(|e| StartError::Other(e.to_string()))?;
                let mut g = self.lock();
                g.blocked = got.is_none();
                got.ok_or(StartError::OtherCopy)
            })
            .await
            .map(|_| ())
    }

    /// Starts a game's task (the map's lock is held; nothing here waits).
    fn spawn(self: &Arc<Self>, g: &mut Games, id: &GameId, begin: Begin) {
        let Some(e) = g.map.get_mut(id) else {
            return;
        };
        let ctx = self.ctx(id, e);
        let (tx, handle) = runner::launch(ctx, e.env.clone(), begin, COMMAND_QUEUE);
        e.run = Run::Running { tx };
        let life = e.life;
        let inner = self.clone();
        let id = id.clone();
        #[cfg(test)]
        self.count_task(&id, true);
        tokio::spawn(async move {
            let result = handle.await;
            #[cfg(test)]
            inner.count_task(&id, false);
            inner.ended(&id, life, result).await;
        });
    }

    #[cfg(test)]
    fn count_task(&self, id: &GameId, started: bool) {
        let mut tasks = self.tasks.lock().unwrap_or_else(PoisonError::into_inner);
        let (now, most) = tasks.entry(id.clone()).or_default();
        if started {
            *now += 1;
            *most = (*most).max(*now);
        } else {
            *now -= 1;
        }
    }

    /// A game's task ended: forgotten (its file is gone and a window has
    /// it), kept for the window (it ended unseen), kept (to return to),
    /// restarted from its file (it panicked), or stopped (it panicked too often).
    async fn ended(
        self: &Arc<Self>,
        id: &GameId,
        life: u32,
        result: Result<TaskEnd, tokio::task::JoinError>,
    ) {
        let panicked = matches!(&result, Err(e) if e.is_panic());
        let restart_after = {
            let mut g = self.lock();
            let closing = g.closing;
            let Some(e) = g.map.get_mut(id) else {
                return;
            };
            if e.life != life {
                return; // an older task's end
            }
            // Its call is gone with it (a panic too, which runs no clean-up).
            e.voice.store(0, std::sync::atomic::Ordering::SeqCst);
            match result {
                Ok(end) if !end.kept => {
                    // Left here: the window that pressed Leave has moved on,
                    // so there is no end to keep for it.
                    let left = end.last.iter().any(|e| {
                        matches!(
                            e,
                            OnlineEvent::Ended {
                                reason: OnlineEnd::Left
                            }
                        )
                    });
                    if end.attached || closing || left {
                        g.map.remove(id);
                    } else {
                        e.run = Run::Over { events: end.last };
                    }
                    None
                }
                Ok(_) => {
                    e.run = Run::Kept;
                    None
                }
                Err(_) if !panicked || closing => {
                    e.run = Run::Kept;
                    None
                }
                Err(_) => {
                    let now = Instant::now();
                    while e
                        .panics
                        .front()
                        .is_some_and(|t| now.duration_since(*t) >= RESTART_WINDOW)
                    {
                        e.panics.pop_front();
                    }
                    e.panics.push_back(now);
                    let n = e.panics.len();
                    if n <= self.config.restarts_max {
                        e.run = Run::Restarting;
                        Some(RESTART_DELAYS[(n - 1).min(RESTART_DELAYS.len() - 1)])
                    } else {
                        e.run = Run::Kept;
                        None
                    }
                }
            }
        };
        if let Some(delay) = restart_after {
            tokio::time::sleep(delay).await;
            self.restart(id, life).await;
        } else if panicked {
            self.stop(id, life).await;
        }
    }

    /// Back from the game's own file, life + 1. No file (it panicked before
    /// its first save, a code still waiting), or one that cannot be restored:
    /// stopped.
    async fn restart(self: &Arc<Self>, id: &GameId, life: u32) {
        let Some(env) = self.lock().map.get(id).map(|e| e.env.clone()) else {
            return;
        };
        let file = self.read(&env, id).await.ok().flatten();
        let begin = file.and_then(|f| self.begin_from(&env, &f, false).ok());
        let stopped = {
            let mut g = self.lock();
            let closing = g.closing;
            let Some(e) = g.map.get_mut(id) else {
                return;
            };
            if e.life != life || !matches!(e.run, Run::Restarting) {
                return;
            }
            if closing {
                e.run = Run::Kept;
                return;
            }
            match begin {
                Some(begin) => {
                    e.life += 1;
                    log::warn!(
                        "online: a game's task failed; it starts again from its file (life {})",
                        e.life
                    );
                    self.spawn(&mut g, id, begin);
                    false
                }
                None => true,
            }
        };
        if stopped {
            self.stop(id, life).await;
        }
    }

    /// Stopped after a problem in 8th Rank: the window is told, it is
    /// reported, and it stays on disk (if it has a file) to return to.
    async fn stop(&self, id: &GameId, life: u32) {
        let Some(env) = self.lock().map.get(id).map(|e| e.env.clone()) else {
            return;
        };
        // Kept when its file is there (a code still waiting has none).
        let kept = self.read(&env, id).await.is_ok_and(|f| f.is_some());
        let sink = {
            let mut g = self.lock();
            let Some(e) = g.map.get_mut(id) else {
                return;
            };
            if e.life != life {
                return; // a newer task (a return) is the game now
            }
            // A start or a rename that claimed it meanwhile keeps its claim
            // (it sets the game back when done): a claim is never taken back,
            // and the game it holds is never removed under it (#12).
            let claimed = matches!(e.run, Run::Busy);
            if !claimed {
                e.run = Run::Kept;
            }
            let sink = e.sink.clone();
            if !kept && !claimed {
                g.map.remove(id);
            }
            sink
        };
        log::warn!("online: a game's task failed too often; it is stopped");
        report_off_the_runtime(&env, Problem::GameStopped, Vec::new());
        (sink.get())(GameEvent {
            game: id.clone(),
            life,
            event: OnlineEvent::Ended {
                reason: OnlineEnd::Stopped,
            },
        });
    }

    /// A game's file, read on a blocking thread.
    async fn read(&self, env: &Env, id: &GameId) -> Result<Option<GameFile>, StartError> {
        let (disk, dir, read) = (self.config.disk.clone(), env.data_dir.clone(), id.clone());
        match tokio::task::spawn_blocking(move || disk.load(&dir, &read)).await {
            Ok(Ok(file)) => Ok(file),
            Ok(Err(saved::SavedError::Io(e))) => Err(StartError::Other(e.to_string())),
            Ok(Err(e)) => Err(StartError::Damaged(e.to_string())),
            Err(e) => Err(StartError::Other(e.to_string())),
        }
    }

    /// A session and its first actions from a game's file. A bug while
    /// restoring (a panic) is caught here: that game is not started, and no
    /// other game is held up by it.
    fn begin_from(&self, env: &Env, file: &GameFile, leave_now: bool) -> Result<Begin, StartError> {
        let clock = Clock::new(self.config.wall.clone());
        let seed = (self.config.seeds)();
        #[cfg(test)]
        let boom = self
            .config
            .panic_on_restore
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .contains(&file.id);
        let restored = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            #[cfg(test)]
            if boom {
                panic!("test: a bug while restoring a game");
            }
            Session::restore(clock.now(), &file.session, &env.version, seed)
        }));
        match restored {
            Ok(Ok((session, actions))) => Ok(Begin {
                session,
                actions,
                clock,
                leave_now,
                saved: Some(Box::new(file.session.clone())),
            }),
            Ok(Err(what)) => Err(StartError::Damaged(what)),
            Err(_) => Err(StartError::Damaged("a problem in 8th Rank".into())),
        }
    }

    /// The sender of a running game's queue.
    fn sender(&self, id: &GameId) -> Result<mpsc::Sender<Command>, String> {
        match self.lock().map.get(id).map(|e| &e.run) {
            Some(Run::Running { tx }) if !tx.is_closed() => Ok(tx.clone()),
            Some(Run::Running { .. } | Run::Restarting | Run::Busy) => Err(BUSY.into()),
            _ => Err(NOT_RUNNING.into()),
        }
    }

    /// Another game whose call holds the app's voice: its name, and how.
    fn voice_elsewhere(&self, id: &GameId) -> Option<(String, VoiceHold)> {
        let g = self.lock();
        g.map.iter().find_map(|(other, e)| {
            let hold = match e.voice.load(std::sync::atomic::Ordering::SeqCst) {
                1 => VoiceHold::Calling,
                2 => VoiceHold::On,
                _ => return None,
            };
            (other != id).then(|| (e.name(), hold))
        })
    }

    async fn ask<T>(
        &self,
        id: &GameId,
        make: impl FnOnce(oneshot::Sender<T>) -> Command,
    ) -> Result<T, String> {
        let tx = self.sender(id)?;
        let (reply, answer) = oneshot::channel();
        match tx.try_send(make(reply)) {
            Ok(()) => {}
            Err(mpsc::error::TrySendError::Full(_)) => return Err(BUSY.into()),
            Err(mpsc::error::TrySendError::Closed(_)) => return Err(NOT_RUNNING.into()),
        }
        answer
            .await
            .map_err(|_| "The online game has ended.".into())
    }

    /// Starts a game kept on disk (to play on, or only to leave it). It is
    /// claimed first under the map's lock: nothing else touches its file
    /// until it runs (or is kept again, unchanged).
    async fn start_kept(
        self: &Arc<Self>,
        env: Env,
        on_event: Option<EventSink>,
        id: &GameId,
        leave_now: bool,
    ) -> Result<(), StartError> {
        {
            let mut g = self.lock();
            if g.closing {
                return Err(StartError::Other(NOT_RUNNING.into()));
            }
            let Some(e) = g.map.get_mut(id) else {
                return Err(StartError::Missing);
            };
            match e.run {
                Run::Kept => e.run = Run::Busy,
                Run::Over { .. } => return Err(StartError::Missing),
                _ => return Err(StartError::Busy),
            }
        }
        let began = async {
            self.ensure_lock(&env).await?;
            let file = self.read(&env, id).await?.ok_or(StartError::Missing)?;
            self.begin_from(&env, &file, leave_now)
        }
        .await;
        let mut g = self.lock();
        let closing = g.closing;
        let Some(e) = g.map.get_mut(id) else {
            return Err(StartError::Missing);
        };
        let begin = match began {
            Ok(begin) if !closing => begin,
            Ok(_) => {
                e.run = Run::Kept;
                return Err(StartError::Other(NOT_RUNNING.into()));
            }
            Err(err) => {
                e.run = Run::Kept;
                return Err(err);
            }
        };
        e.life += 1;
        e.env = env;
        e.panics.clear();
        if let Some(sink) = on_event {
            e.sink.set(sink);
        }
        self.spawn(&mut g, id, begin);
        Ok(())
    }
}

impl Online {
    pub fn with_config(config: Config) -> Online {
        Online {
            inner: Arc::new(Inner {
                games: Mutex::new(Games::default()),
                config,
                loaded: tokio::sync::OnceCell::new(),
                voice: tokio::sync::Mutex::new(()),
                app_lock: tokio::sync::OnceCell::new(),
                #[cfg(test)]
                tasks: Mutex::default(),
            }),
            #[cfg(not(target_os = "android"))]
            gate: super::gate::GateMemory::default(),
            close_allowed: AtomicBool::new(false),
        }
    }

    /// Looks for the saved games, once, and starts every one, which
    /// reconnects by itself (its events wait for a window to attach,
    /// [`Online::resume`]).
    pub async fn load(&self, env: &Env) {
        let _ = self.inner.loaded.get_or_try_init(|| self.look(env)).await;
    }

    /// The look itself; an error leaves it to be tried again.
    async fn look(&self, env: &Env) -> Result<(), ()> {
        // The app-wide lock first (taken once, never twice in this process):
        // a second copy of the app moves and starts nothing, and looks again
        // at the next use.
        if self.inner.ensure_lock(env).await.is_err() {
            return Err(());
        }
        let dir = env.data_dir.clone();
        let disk = self.inner.config.disk.clone();
        let found = tokio::task::spawn_blocking(move || {
            let mut damaged = 0;
            let mut files = Vec::new();
            for id in saved::saved_game_ids(&dir).unwrap_or_default() {
                match disk.load(&dir, &id) {
                    Ok(Some(file)) => files.push(file),
                    Ok(None) => {}
                    Err(err) => {
                        log::warn!("online: a saved game could not be read: {err}");
                        damaged += 1;
                    }
                }
            }
            (files, damaged)
        })
        .await;
        let Ok((mut files, mut damaged)) = found else {
            return Err(());
        };
        files.sort_by(|a, b| (a.created, &a.id).cmp(&(b.created, &b.id)));
        let extra = files.len().saturating_sub(MAX_GAMES);
        if extra > 0 {
            log::warn!("online: {extra} saved games beyond the {MAX_GAMES} are not started");
            report_off_the_runtime(env, Problem::TooManySaved, Vec::new());
        }
        files.truncate(MAX_GAMES);
        // Restored outside the map's lock, each on its own (a bug in one
        // file's restore stops that game only).
        let mut begins = Vec::new();
        for file in files {
            match self.inner.begin_from(env, &file, false) {
                Ok(begin) => begins.push((file, begin)),
                Err(err) => {
                    log::warn!("online: a saved game could not be restored: {err:?}");
                    damaged += 1;
                }
            }
        }
        for _ in 0..damaged {
            report_off_the_runtime(env, Problem::SavedDamaged, Vec::new());
        }
        let mut g = self.inner.lock();
        if g.closing {
            return Err(());
        }
        for (file, begin) in begins {
            if g.map.contains_key(&file.id) {
                continue;
            }
            let id = file.id.clone();
            self.insert(
                &mut g,
                &id,
                file.created,
                file.name.clone(),
                Sink::nowhere(),
                env,
            );
            if let Some(e) = g.map.get_mut(&id) {
                e.status
                    .set(StatusView::of(&begin.session, Some(&file.session)));
            }
            self.inner.spawn(&mut g, &id, begin);
        }
        Ok(())
    }

    fn insert(
        &self,
        g: &mut Games,
        id: &GameId,
        created: u64,
        name: Option<String>,
        sink: Sink,
        env: &Env,
    ) {
        g.next_order += 1;
        let order = g.next_order;
        g.map.insert(
            id.clone(),
            Entry {
                order,
                created,
                name,
                life: 1,
                run: Run::Kept,
                sink,
                status: Arc::default(),
                voice: Arc::default(),
                env: env.clone(),
                panics: VecDeque::new(),
            },
        );
    }

    /// Makes a code and waits for the friend; the game's id.
    pub async fn create(
        &self,
        env: Env,
        on_event: EventSink,
        setup: OnlineSetup,
        name: Option<&str>,
    ) -> Result<GameId, String> {
        self.start_new(env, on_event, Start::Create(setup), name)
            .await
    }

    /// Joins with a typed code; the game's id.
    pub async fn join(
        &self,
        env: Env,
        on_event: EventSink,
        code: GameCode,
        name: Option<&str>,
    ) -> Result<GameId, String> {
        self.start_new(env, on_event, Start::Join(code), name).await
    }

    async fn start_new(
        &self,
        env: Env,
        on_event: EventSink,
        start: Start,
        name: Option<&str>,
    ) -> Result<GameId, String> {
        let name = check_name(name)?;
        self.load(&env).await;
        self.inner
            .ensure_lock(&env)
            .await
            .map_err(|e| e.message())?;
        let clock = Clock::new(self.inner.config.wall.clone());
        let now = clock.now();
        let seed = (self.inner.config.seeds)();
        let (session, actions) = match start {
            Start::Create(setup) => {
                if !setup.time_control.valid() {
                    return Err("That time control is not allowed.".into());
                }
                let game_setup = GameSetup {
                    time_control: setup.time_control,
                    creator_color: colour_choice(&setup),
                };
                let codes = self.inner.config.codes.clone();
                Session::create(
                    now,
                    game_setup,
                    &env.version,
                    seed,
                    Box::new(move || codes()),
                )
            }
            Start::Join(code) => Session::join(now, code, &env.version, seed),
        };
        let mut g = self.inner.lock();
        if g.closing {
            return Err(NOT_RUNNING.into());
        }
        // Your own code, or a game already joined (under the lock: two joins
        // of one code at once), before the limit, which would hide why.
        if session.role() == super::Role::Joiner {
            Self::code_in_use(&g, session.room())?;
        }
        // A game that ended unseen waits only for the window to take its
        // end: its room is over, so it holds no place.
        let places = g
            .map
            .values()
            .filter(|e| !matches!(e.run, Run::Over { .. }))
            .count();
        if places >= MAX_GAMES {
            return Err(TOO_MANY.into());
        }
        let id = (self.inner.config.ids)();
        let created = (self.inner.config.wall)().max(0) as u64;
        self.insert(&mut g, &id, created, name, Sink::new(on_event), &env);
        if let Some(e) = g.map.get_mut(&id) {
            e.status.set(StatusView::of(&session, None));
        }
        self.inner.spawn(
            &mut g,
            &id,
            Begin {
                session,
                actions,
                clock,
                leave_now: false,
                saved: None,
            },
        );
        Ok(id)
    }

    /// Joining a code of one of this computer's own games is refused at once.
    /// Whether a running game of this computer is in `room`: its own code
    /// (it made it) or a game it already joined.
    fn code_in_use(g: &Games, room: super::code::Room) -> Result<(), String> {
        for e in g.map.values().filter(|e| e.running()) {
            let status = e.status.get();
            if status.room == Some(room) {
                return Err(if status.role == Some(super::Role::Creator) {
                    format!(
                        "This is the code of your own game '{}'. Send it to your friend.",
                        e.name()
                    )
                } else {
                    format!("You already joined this game: '{}'.", e.name())
                });
            }
        }
        Ok(())
    }

    /// Back to a game: a running one sends the window its state now and
    /// every event after it on `on_event`; one that ended unseen sends how it
    /// ended (then it is forgotten); one kept on disk starts again from its file.
    pub async fn resume(&self, env: Env, on_event: EventSink, id: &GameId) -> Result<(), String> {
        self.load(&env).await;
        if self.inner.lock().blocked {
            return Err(OTHER_COPY.into());
        }
        enum Next {
            Attach,
            Deliver(Vec<OnlineEvent>, u32),
            Start,
        }
        let known = self.inner.lock().map.contains_key(id);
        if !known {
            // A file that was not started at start: say why when it is damaged.
            return match self.inner.read(&env, id).await {
                Err(err @ StartError::Damaged(_)) => Err(err.message()),
                _ => Err(NO_GAME.into()),
            };
        }
        let next = {
            let mut g = self.inner.lock();
            match g.map.get(id).map(|e| (&e.run, e.life)) {
                None => return Err(NO_GAME.into()),
                Some((Run::Running { .. }, _)) => Next::Attach,
                Some((Run::Kept, _)) => Next::Start,
                Some((Run::Over { .. }, life)) => {
                    let Some(Entry {
                        run: Run::Over { events },
                        ..
                    }) = g.map.remove(id)
                    else {
                        return Err(NO_GAME.into());
                    };
                    Next::Deliver(events, life)
                }
                Some((Run::Restarting | Run::Busy, _)) => return Err(BUSY.into()),
            }
        };
        match next {
            Next::Attach => self.inner.ask(id, |r| Command::Attach(on_event, r)).await,
            Next::Deliver(events, life) => {
                for event in events {
                    on_event(GameEvent {
                        game: id.clone(),
                        life,
                        event,
                    });
                }
                Ok(())
            }
            Next::Start => self
                .inner
                .start_kept(env, Some(on_event), id, false)
                .await
                .map_err(|e| e.message()),
        }
    }

    /// Every game on this computer, in the order they were made.
    pub async fn games(&self, env: &Env) -> Vec<OnlineGameInfo> {
        self.load(env).await;
        let g = self.inner.lock();
        let mut all: Vec<(&GameId, &Entry)> = g.map.iter().collect();
        all.sort_by_key(|(_, e)| e.order);
        all.into_iter()
            .map(|(id, e)| {
                let StatusView { saved, left, .. } = e.status.get();
                OnlineGameInfo {
                    id: id.clone(),
                    name: e.name(),
                    running: e.running(),
                    over: matches!(e.run, Run::Over { .. }),
                    // A game that was left is nothing to return to, also when
                    // its friend is told only after a restart: the window would
                    // save it to Games, where it may be deleted by now (#150).
                    saved: saved.filter(|_| !left),
                    life: e.life,
                }
            })
            .collect()
    }

    pub fn running_count(&self) -> usize {
        self.inner
            .lock()
            .map
            .values()
            .filter(|e| e.running())
            .count()
    }

    pub fn is_running(&self) -> bool {
        self.running_count() > 0
    }

    /// Whether a close of the window must first be confirmed.
    pub fn close_needs_confirming(&self) -> bool {
        self.is_running() && !self.close_allowed.load(Ordering::SeqCst)
    }

    /// The person confirmed: the next close goes through.
    pub fn allow_close(&self) {
        self.close_allowed.store(true, Ordering::SeqCst);
    }

    pub async fn send(&self, id: &GameId, message: OnlineMessage) -> Result<SentMessage, String> {
        self.inner.ask(id, |r| Command::Send(message, r)).await?
    }

    /// The window's page reloaded (F5, Ctrl+R): the old page and its Channels
    /// are gone, and the new page follows only the games that have a file.
    /// Every game is marked unseen, so an end that comes before the new page
    /// attaches waits for it (#23). A game with no file yet (a waiting code,
    /// a join not yet confirmed) is given up, as closing the dialog and an app
    /// restart give it up: no page would ever show it (#75).
    pub fn page_reloaded(&self) {
        let unseen: Vec<mpsc::Sender<Command>> = {
            let g = self.inner.lock();
            g.map
                .values()
                .filter_map(|e| {
                    e.sink.unseen();
                    match &e.run {
                        Run::Running { tx } if e.status.get().saved.is_none() => Some(tx.clone()),
                        _ => None,
                    }
                })
                .collect()
        };
        for tx in unseen {
            let (reply, _) = oneshot::channel();
            // A full queue or a task already ending: it is going anyway.
            let _ = tx.try_send(Command::Leave(reply));
        }
    }

    pub async fn accept(&self, id: &GameId) -> Result<(), String> {
        self.inner.ask(id, Command::Accept).await?
    }

    /// Leaves a game: a running one tells its friend (answered once the
    /// leave is saved); one kept on disk is started only to tell its friend;
    /// one that ended unseen is forgotten. A file is deleted here only when
    /// it is damaged; a game busy with something else, or run by another
    /// copy of the app, is left alone ("busy" / "another window").
    pub async fn leave(&self, env: Env, id: &GameId) -> Result<(), String> {
        match self.inner.ask(id, Command::Leave).await {
            Ok(()) => return Ok(()),
            Err(e) if e == NOT_RUNNING => {}
            // Busy, or its task ended between the command and the answer.
            Err(_) => return Err(BUSY.into()),
        }
        let kept = {
            let mut g = self.inner.lock();
            match g.map.get(id).map(|e| &e.run) {
                None => return Ok(()),
                Some(Run::Over { .. }) => {
                    g.map.remove(id);
                    return Ok(());
                }
                Some(Run::Kept) => true,
                Some(_) => false,
            }
        };
        if !kept {
            return Err(BUSY.into());
        }
        match self.inner.start_kept(env.clone(), None, id, true).await {
            Ok(()) => Ok(()),
            Err(StartError::Missing) => {
                self.forget_kept(id);
                Ok(())
            }
            // It can never be returned to: forget it here, file and all.
            Err(StartError::Damaged(_)) => {
                let claimed = {
                    let mut g = self.inner.lock();
                    match g.map.get_mut(id) {
                        Some(e) if matches!(e.run, Run::Kept) => {
                            e.run = Run::Busy;
                            true
                        }
                        _ => false,
                    }
                };
                if !claimed {
                    return Err(BUSY.into());
                }
                let (disk, dir, gone) = (
                    self.inner.config.disk.clone(),
                    env.data_dir.clone(),
                    id.clone(),
                );
                let deleted = tokio::task::spawn_blocking(move || disk.delete(&dir, &gone))
                    .await
                    .map_err(|e| e.to_string())
                    .and_then(|r| r.map_err(|e| e.to_string()));
                match deleted {
                    Ok(()) => {
                        self.forget_kept(id);
                        Ok(())
                    }
                    Err(err) => {
                        if let Some(e) = self.inner.lock().map.get_mut(id) {
                            e.run = Run::Kept;
                        }
                        Err(err)
                    }
                }
            }
            Err(err) => Err(err.message()),
        }
    }

    fn forget_kept(&self, id: &GameId) {
        let mut g = self.inner.lock();
        if g.map
            .get(id)
            .is_some_and(|e| matches!(e.run, Run::Kept | Run::Busy))
        {
            g.map.remove(id);
        }
    }

    pub async fn diagnostics(&self, env: &Env, id: &GameId) -> String {
        if let Ok(text) = self.inner.ask(id, Command::Diagnostics).await {
            return text;
        }
        let saved: Option<SavedSession> = self
            .inner
            .read(env, id)
            .await
            .ok()
            .flatten()
            .map(|f| f.session);
        runner::diagnostics_text(&env.version, None, saved.as_ref())
    }

    pub async fn test_log(&self, id: &GameId) -> Result<serde_json::Value, String> {
        self.inner.ask(id, Command::TestLog).await
    }

    /// The only running game (the online-test commands without an id).
    pub fn only_running(&self) -> Result<GameId, String> {
        let g = self.inner.lock();
        let mut running = g.map.iter().filter(|(_, e)| e.running());
        match (running.next(), running.next()) {
            (Some((id, _)), None) => Ok(id.clone()),
            (None, _) => Err(NOT_RUNNING.into()),
            _ => Err("Several online games are running: name one.".into()),
        }
    }

    /// A press on a game's call bar (Talk, Accept, Decline, Hang up, Voice
    /// off, Voice on…). One call at a time holds the app's voice: Talk, Accept
    /// and Voice on are refused while another game's call holds it.
    pub async fn call(&self, id: &GameId, action: CallAction) -> Result<(), String> {
        if !matches!(
            action,
            CallAction::Talk | CallAction::Accept | CallAction::VoiceOn
        ) {
            return self.inner.ask(id, |r| Command::Call(action, r)).await?;
        }
        let _one_at_a_time = self.inner.voice.lock().await;
        if let Some((name, hold)) = self.inner.voice_elsewhere(id) {
            return Err(match hold {
                VoiceHold::Calling => format!("Cancel your call in '{name}' first."),
                _ => format!("Turn off voice in '{name}' first."),
            });
        }
        self.inner.ask(id, |r| Command::Call(action, r)).await?
    }

    /// Online-test builds only: the next move this game sends carries a
    /// wrong board fingerprint (the real-app tests of the board check).
    #[cfg(feature = "online-test")]
    pub async fn test_corrupt_board(&self, id: &GameId) -> Result<(), String> {
        self.inner.ask(id, Command::TestCorruptBoard).await
    }

    /// A press on a game's chat header (Invite to chat, Accept, End chat…).
    pub async fn chat(&self, id: &GameId, action: ChatAction) -> Result<(), String> {
        self.inner.ask(id, |r| Command::Chat(action, r)).await?
    }

    /// Renames a game (only this computer knows names): in its file at once,
    /// written by its task when it runs; when it does not, the game is
    /// claimed first (nothing else touches its file meanwhile) and this copy
    /// of the app must hold online play on this data folder.
    pub async fn rename(&self, env: Env, id: &GameId, name: Option<&str>) -> Result<(), String> {
        let name = check_name(name)?;
        let (running, before) = {
            let mut g = self.inner.lock();
            let Some(e) = g.map.get_mut(id) else {
                return Err("There is no such online game.".into());
            };
            let before = e.name.clone();
            let running = match e.run {
                Run::Running { .. } | Run::Restarting => {
                    // The task writes it (a restarted one takes it at its start).
                    e.name = name.clone();
                    true
                }
                Run::Over { .. } => {
                    e.name = name;
                    return Ok(());
                }
                Run::Kept => {
                    e.run = Run::Busy;
                    false
                }
                Run::Busy => return Err(BUSY.into()),
            };
            (running, before)
        };
        if running {
            return match self
                .inner
                .ask(id, |r| Command::Rename(name.clone(), r))
                .await
            {
                Ok(()) => Ok(()),
                Err(err) if err == BUSY => {
                    let mut g = self.inner.lock();
                    match g.map.get_mut(id) {
                        // A restart takes the new name when it starts.
                        Some(e) if matches!(e.run, Run::Restarting) => Ok(()),
                        // Its queue is full: the task never got it, so the
                        // list keeps the name the file has.
                        Some(e) => {
                            if e.name == name {
                                e.name = before;
                            }
                            Err(err)
                        }
                        None => Err(err),
                    }
                }
                Err(err) => Err(err),
            };
        }
        let written = async {
            self.inner
                .ensure_lock(&env)
                .await
                .map_err(|e| e.message())?;
            let (disk, dir, read, new) = (
                self.inner.config.disk.clone(),
                env.data_dir.clone(),
                id.clone(),
                name.clone(),
            );
            tokio::task::spawn_blocking(move || -> Result<(), String> {
                let Some(mut file) = disk.load(&dir, &read).map_err(|e| e.to_string())? else {
                    return Ok(());
                };
                file.name = new;
                disk.save(&dir, &file).map_err(|e| e.to_string())
            })
            .await
            .map_err(|e| e.to_string())?
        }
        .await;
        if let Some(e) = self.inner.lock().map.get_mut(id) {
            if written.is_ok() {
                e.name = name;
            }
            e.run = Run::Kept;
        }
        written
    }

    /// Another microphone or speaker was chosen: each running game's call
    /// (if any) switches to it at once.
    pub async fn call_device(&self, kind: DeviceKind, device: Option<String>) {
        let senders: Vec<mpsc::Sender<Command>> = self
            .inner
            .lock()
            .map
            .values()
            .filter_map(|e| match &e.run {
                Run::Running { tx } => Some(tx.clone()),
                _ => None,
            })
            .collect();
        let mut answers = Vec::new();
        for tx in senders {
            let (reply, answer) = oneshot::channel();
            if tx
                .try_send(Command::Device(kind, device.clone(), reply))
                .is_ok()
            {
                answers.push(answer);
            }
        }
        // One wait for all of them: a few busy games never add their waits up.
        let deadline = tokio::time::Instant::now() + DEVICE_WAIT;
        for answer in answers {
            let _ = tokio::time::timeout_at(deadline, answer).await;
        }
    }

    /// This player's name changed in the settings: each running game's friend
    /// gets the new one, if its app takes names (None: no name).
    pub async fn my_name(&self, name: Option<String>) {
        let senders: Vec<mpsc::Sender<Command>> = self
            .inner
            .lock()
            .map
            .values()
            .filter_map(|e| match &e.run {
                Run::Running { tx } => Some(tx.clone()),
                _ => None,
            })
            .collect();
        let mut answers = Vec::new();
        for tx in senders {
            let (reply, answer) = oneshot::channel();
            if tx.try_send(Command::MyName(name.clone(), reply)).is_ok() {
                answers.push(answer);
            }
        }
        // One wait for all of them, as for a device.
        let deadline = tokio::time::Instant::now() + DEVICE_WAIT;
        for answer in answers {
            let _ = tokio::time::timeout_at(deadline, answer).await;
        }
    }

    /// Tests: whether the map's lock is free right now (it is never held
    /// across an `.await`, so it is free whenever no call is inside it).
    #[cfg(test)]
    pub(crate) fn map_lock_is_free(&self) -> bool {
        self.inner.games.try_lock().is_ok()
    }

    /// Tests: the most tasks game `id` ever had running at once.
    #[cfg(test)]
    pub(crate) fn most_tasks_at_once(&self, id: &GameId) -> usize {
        let tasks = self
            .inner
            .tasks
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        tasks.get(id).map_or(0, |(_, most)| *most)
    }

    /// Tests: a bug in one game's task.
    #[cfg(test)]
    pub(crate) fn panic_game(&self, id: &GameId) -> bool {
        self.inner
            .sender(id)
            .is_ok_and(|tx| tx.try_send(Command::Panic).is_ok())
    }

    /// Tests: this app takes the app-wide lock without looking for its games.
    #[cfg(test)]
    pub(crate) async fn take_lock_for_tests(&self, env: &Env) -> bool {
        self.inner.ensure_lock(env).await.is_ok()
    }
}

#[cfg(test)]
#[path = "manager_tests.rs"]
mod tests;

//! The app's online games (docs/online-multi-game-plan.md §5.3): up to
//! [`MAX_GAMES`] at once, each in its own task ([`super::runner`]) with its
//! own connection, room, keys, timers, chat, call and file. The manager runs
//! no game. It only:
//!
//! 1. **starts games** (Create, Join, the move of a 0.7.0 file, and at start
//!    every saved game, which reconnects by itself) and refuses the 11th;
//! 2. **routes commands** by the game's id, through each game's own bounded
//!    queue: a full queue answers "busy" for that game only;
//! 3. **watches the tasks** (a supervisor, as Erlang/OTP's one_for_one): a
//!    game whose task panics is started again from its own file, at most
//!    [`RESTARTS_MAX`] times in [`RESTART_WINDOW`]; after that it is stopped,
//!    kept on disk and reported. No other game is touched;
//! 4. **holds the app-wide lock** while any game runs (one copy of the app
//!    per data folder);
//! 5. shares the **connection spacer** between the games (one opening at a
//!    time; games being played first).
//!
//! Its map's lock (a plain `std::sync::Mutex`) is held only to read or change
//! the map, never across an `.await`, never while a file is read or written
//! and never while a game's event is delivered. Games never wait on the
//! manager: they are reached by commands with one-shot answers, so no cycle
//! of bounded queues can form.

use std::collections::{BTreeMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tokio::sync::{mpsc, oneshot};
use tokio::time::Instant;

use super::call::CallAction;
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
    StatusView, TaskEnd, WallClock,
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
/// Commands waiting for one game.
pub const COMMAND_QUEUE: usize = 32;
/// A name is 1–40 characters.
pub const NAME_MAX: usize = 40;
/// How long a device switch waits for each game's answer.
const DEVICE_WAIT: Duration = Duration::from_secs(5);

pub const NOT_RUNNING: &str = "No online game is running.";
pub const BUSY: &str = "That online game is busy. Try again in a moment.";
pub const TOO_MANY: &str = "You have 10 online games. Finish or leave one first.";
pub const OTHER_COPY: &str = "Online play is open in another 8th Rank window.";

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
    /// The supervisor's limit (tests shorten nothing: kept for clarity).
    pub restarts_max: usize,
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
        }
    }
}

/// Where one game's task is.
enum Run {
    Running {
        tx: mpsc::Sender<Command>,
    },
    /// Its task panicked; it is being started again from its file.
    Restarting,
    /// Not running: kept on disk to return to (or being left).
    Kept,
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

    fn running(&self) -> bool {
        matches!(self.run, Run::Running { .. } | Run::Restarting)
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

#[derive(Default)]
struct Games {
    map: BTreeMap<GameId, Entry>,
    /// The app-wide lock, held while any game runs.
    lock: Option<AppLock>,
    /// The saved games were looked for (once, at the first use).
    loaded: bool,
    next_order: u64,
    /// The app is closing: nothing is started or restarted any more.
    closing: bool,
    /// Another copy of the app held online play at the last look.
    blocked: bool,
}

struct Inner {
    games: Mutex<Games>,
    config: Config,
    /// One look for the saved games at a time (the start-up's and the
    /// window's first call can come together). An async lock, held only by
    /// [`Online::load`]; the map's lock is never taken while waiting for it.
    loading: tokio::sync::Mutex<()>,
}

/// The app's online play: every game, by id.
pub struct Online {
    inner: Arc<Inner>,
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

/// Sent to the window when it is asked to close during an online game, with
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
            disk: self.config.disk.clone(),
            spacer: self.config.spacer.clone(),
        }
    }

    /// Takes the app-wide lock if this app does not hold it yet.
    fn hold_lock(&self, g: &mut Games, env: &Env) -> Result<(), String> {
        if g.lock.is_none() {
            g.lock = Some(
                saved::lock(&env.data_dir)
                    .map_err(|e| e.to_string())?
                    .ok_or(OTHER_COPY)?,
            );
            g.blocked = false;
        }
        Ok(())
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
        tokio::spawn(async move {
            let result = handle.await;
            inner.ended(&id, life, result).await;
        });
    }

    /// A game's task ended: forgotten (its file is gone), kept (to return
    /// to), restarted from its file (it panicked), or stopped (it panicked
    /// too often).
    async fn ended(
        self: &Arc<Self>,
        id: &GameId,
        life: u32,
        result: Result<TaskEnd, tokio::task::JoinError>,
    ) {
        let panicked = matches!(&result, Err(e) if e.is_panic());
        let restart = {
            let mut g = self.lock();
            let closing = g.closing;
            let Some(e) = g.map.get_mut(id) else {
                return;
            };
            if e.life != life {
                return; // an older task's end
            }
            match result {
                Ok(TaskEnd { kept: false }) => {
                    g.map.remove(id);
                    false
                }
                Ok(TaskEnd { kept: true }) => {
                    e.run = Run::Kept;
                    false
                }
                Err(_) if !panicked || closing => {
                    e.run = Run::Kept;
                    false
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
                    if e.panics.len() <= self.config.restarts_max {
                        e.run = Run::Restarting;
                        true
                    } else {
                        e.run = Run::Kept;
                        false
                    }
                }
            }
        };
        if panicked && restart {
            self.restart(id).await;
        } else if panicked {
            self.stop(id, life);
        }
        self.release_lock_if_idle();
    }

    /// Back from the game's own file, life + 1. No file (it panicked before
    /// its first save, a code still waiting): stopped.
    async fn restart(self: &Arc<Self>, id: &GameId) {
        let (env, life) = {
            let g = self.lock();
            let Some(e) = g.map.get(id) else {
                return;
            };
            (e.env.clone(), e.life)
        };
        let dir = env.data_dir.clone();
        let read = id.clone();
        let disk = self.config.disk.clone();
        let file = tokio::task::spawn_blocking(move || disk.load(&dir, &read))
            .await
            .ok()
            .and_then(Result::ok)
            .flatten();
        let mut g = self.lock();
        if g.closing {
            if let Some(e) = g.map.get_mut(id) {
                e.run = Run::Kept;
            }
            return;
        }
        let begin = file.and_then(|f| self.begin_from(&env, &f, false).ok());
        let Some(begin) = begin else {
            drop(g);
            self.stop(id, life);
            return;
        };
        let Some(e) = g.map.get_mut(id) else {
            return;
        };
        e.life += 1;
        log::warn!(
            "online: a game's task failed; it starts again from its file (life {})",
            e.life
        );
        self.spawn(&mut g, id, begin);
    }

    /// Stopped after a problem in 8th Rank: the window is told, it is
    /// reported, and it stays on disk (if it has a file) to return to.
    fn stop(&self, id: &GameId, life: u32) {
        let Some(env) = self.lock().map.get(id).map(|e| e.env.clone()) else {
            return;
        };
        // Kept when its file is there (a code still waiting has none).
        let kept = saved::game_path(&env.data_dir, id).exists();
        let sink = {
            let mut g = self.lock();
            let Some(e) = g.map.get_mut(id) else {
                return;
            };
            e.run = Run::Kept;
            let sink = e.sink.clone();
            if !kept {
                g.map.remove(id);
            }
            sink
        };
        log::warn!("online: a game's task failed too often; it is stopped");
        (env.report)(Problem::GameStopped, Vec::new());
        (sink.get())(GameEvent {
            game: id.clone(),
            life,
            event: OnlineEvent::Ended {
                reason: OnlineEnd::Stopped,
            },
        });
    }

    fn release_lock_if_idle(&self) {
        let mut g = self.lock();
        if !g.map.values().any(Entry::running) {
            g.lock = None;
        }
    }

    /// A session and its first actions from a game's file.
    fn begin_from(&self, env: &Env, file: &GameFile, leave_now: bool) -> Result<Begin, String> {
        let clock = Clock::new(self.config.wall.clone());
        let (session, actions) = Session::restore(
            clock.now(),
            &file.session,
            &env.version,
            (self.config.seeds)(),
        )
        .map_err(|what| format!("The saved online game is damaged ({what})."))?;
        Ok(Begin {
            session,
            actions,
            clock,
            leave_now,
            saved: Some(Box::new(file.session.clone())),
        })
    }

    /// The sender of a running game's queue.
    fn sender(&self, id: &GameId) -> Result<mpsc::Sender<Command>, String> {
        match self.lock().map.get(id).map(|e| &e.run) {
            Some(Run::Running { tx }) if !tx.is_closed() => Ok(tx.clone()),
            Some(Run::Restarting) => Err(BUSY.into()),
            _ => Err(NOT_RUNNING.into()),
        }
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
}

impl Online {
    pub fn with_config(config: Config) -> Online {
        Online {
            inner: Arc::new(Inner {
                games: Mutex::new(Games::default()),
                config,
                loading: tokio::sync::Mutex::new(()),
            }),
            gate: super::gate::GateMemory::default(),
            close_allowed: AtomicBool::new(false),
        }
    }

    /// Looks for the saved games, once: moves a 0.7.0 game into the games'
    /// folder, and starts every saved game, which reconnects by itself (its
    /// events wait for a window to attach, [`Online::resume`]).
    pub async fn load(&self, env: &Env) {
        let _one_at_a_time = self.inner.loading.lock().await;
        if self.inner.lock().loaded {
            return;
        }
        let dir = env.data_dir.clone();
        let found = tokio::task::spawn_blocking(move || {
            // The lock first: a second copy of the app moves and starts nothing.
            let lock = saved::lock(&dir).ok().flatten();
            let mut damaged = 0;
            let mut files = Vec::new();
            if lock.is_some() {
                if let Err(err) = saved::migrate_legacy(&dir) {
                    log::warn!("online: the 0.7.0 game could not be moved: {err}");
                    damaged += 1;
                }
                for id in saved::saved_game_ids(&dir).unwrap_or_default() {
                    match saved::load_game(&dir, &id) {
                        Ok(Some(file)) => files.push(file),
                        Ok(None) => {}
                        Err(err) => {
                            log::warn!("online: a saved game could not be read: {err}");
                            damaged += 1;
                        }
                    }
                }
            }
            (lock, files, damaged)
        })
        .await;
        let Ok((lock, mut files, damaged)) = found else {
            return;
        };
        for _ in 0..damaged {
            (env.report)(Problem::SavedDamaged, Vec::new());
        }
        files.sort_by(|a, b| (a.created, &a.id).cmp(&(b.created, &b.id)));
        let mut g = self.inner.lock();
        if g.loaded || g.closing {
            return;
        }
        // Another copy of the app runs online play here: nothing is moved or
        // started, and the next use looks again.
        if lock.is_none() && g.lock.is_none() {
            g.blocked = true;
            return;
        }
        g.blocked = false;
        g.loaded = true;
        if g.lock.is_none() {
            g.lock = lock;
        }
        for file in files.into_iter().take(MAX_GAMES) {
            if g.map.contains_key(&file.id) {
                continue;
            }
            let Ok(begin) = self.inner.begin_from(env, &file, false) else {
                (env.report)(Problem::SavedDamaged, Vec::new());
                continue;
            };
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
                e.status.set(StatusView {
                    room: super::code::Room::parse(&file.session.room),
                    role: Some(file.session.role),
                    holds_seat: true,
                    saved: runner::summary_of(&file.session),
                });
            }
            self.inner.spawn(&mut g, &id, begin);
        }
        drop(g);
        self.inner.release_lock_if_idle();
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
            Start::Join(code) => {
                self.check_code(&code)?;
                Session::join(now, code, &env.version, seed)
            }
            Start::Resume | Start::Leave => return Err("not a new game".into()),
        };
        let mut g = self.inner.lock();
        if g.closing {
            return Err(NOT_RUNNING.into());
        }
        if g.map.len() >= MAX_GAMES {
            return Err(TOO_MANY.into());
        }
        // Checked again under the lock: two joins of one code at once.
        if session.role() == super::Role::Joiner {
            Self::code_in_use(&g, session.room())?;
        }
        self.inner.hold_lock(&mut g, &env)?;
        let id = (self.inner.config.ids)();
        let created = (self.inner.config.wall)().max(0) as u64;
        self.insert(&mut g, &id, created, name, Sink::new(on_event), &env);
        if let Some(e) = g.map.get_mut(&id) {
            e.status.set(StatusView {
                room: Some(session.room()),
                role: Some(session.role()),
                holds_seat: session.holds_seat(),
                saved: None,
            });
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
    fn check_code(&self, code: &GameCode) -> Result<(), String> {
        Self::code_in_use(&self.inner.lock(), code.room())
    }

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
    /// every event after it on `on_event`; one kept on disk starts again
    /// from its file.
    pub async fn resume(&self, env: Env, on_event: EventSink, id: &GameId) -> Result<(), String> {
        self.load(&env).await;
        if self.inner.lock().blocked {
            return Err(OTHER_COPY.into());
        }
        if let Ok(()) = self
            .inner
            .ask(id, |r| Command::Attach(on_event.clone(), r))
            .await
        {
            return Ok(());
        }
        self.start_kept(env, Some(on_event), id, false).await
    }

    /// Starts a game kept on disk (to play on, or only to leave it).
    async fn start_kept(
        &self,
        env: Env,
        on_event: Option<EventSink>,
        id: &GameId,
        leave_now: bool,
    ) -> Result<(), String> {
        {
            let g = self.inner.lock();
            match g.map.get(id).map(|e| &e.run) {
                Some(Run::Running { .. } | Run::Restarting) => return Err(BUSY.into()),
                Some(Run::Kept) => {}
                None => return Err("There is no online game to return to.".into()),
            }
        }
        let dir = env.data_dir.clone();
        let read = id.clone();
        let disk = self.inner.config.disk.clone();
        let file = tokio::task::spawn_blocking(move || disk.load(&dir, &read))
            .await
            .map_err(|e| e.to_string())?;
        let file = match file {
            Ok(Some(file)) => file,
            Ok(None) => {
                self.inner.lock().map.remove(id);
                return Err("There is no online game to return to.".into());
            }
            Err(err) => {
                (env.report)(Problem::SavedDamaged, Vec::new());
                return Err(format!("The saved online game is damaged ({err})."));
            }
        };
        let begin = self
            .inner
            .begin_from(&env, &file, leave_now)
            .inspect_err(|_| {
                (env.report)(Problem::SavedDamaged, Vec::new());
            })?;
        let mut g = self.inner.lock();
        if g.closing {
            return Err(NOT_RUNNING.into());
        }
        self.inner.hold_lock(&mut g, &env)?;
        let Some(e) = g.map.get_mut(id) else {
            return Err("There is no online game to return to.".into());
        };
        if !matches!(e.run, Run::Kept) {
            return Err(BUSY.into());
        }
        e.life += 1;
        e.env = env;
        e.panics.clear();
        if let Some(sink) = on_event {
            e.sink.set(sink);
        }
        self.inner.spawn(&mut g, id, begin);
        Ok(())
    }

    /// Every game on this computer, in the order they were made.
    pub async fn games(&self, env: &Env) -> Vec<OnlineGameInfo> {
        self.load(env).await;
        let g = self.inner.lock();
        let mut all: Vec<(&GameId, &Entry)> = g.map.iter().collect();
        all.sort_by_key(|(_, e)| e.order);
        all.into_iter()
            .map(|(id, e)| OnlineGameInfo {
                id: id.clone(),
                name: e.name(),
                running: e.running(),
                saved: e.status.get().saved,
                life: e.life,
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

    pub async fn accept(&self, id: &GameId) -> Result<(), String> {
        self.inner.ask(id, Command::Accept).await?
    }

    /// Leaves a game: a running one tells its friend; one kept on disk is
    /// started only to tell its friend, then forgotten. Unknown: nothing to do.
    pub async fn leave(&self, env: Env, id: &GameId) -> Result<(), String> {
        match self.inner.ask(id, Command::Leave).await {
            Ok(()) => return Ok(()),
            Err(e) if e == BUSY => return Err(e),
            Err(_) => {}
        }
        let kept = matches!(
            self.inner.lock().map.get(id).map(|e| &e.run),
            Some(Run::Kept)
        );
        if !kept {
            return Ok(());
        }
        if self.start_kept(env.clone(), None, id, true).await.is_err() {
            // It cannot be reached again: forget it here.
            let dir = env.data_dir.clone();
            let gone = id.clone();
            let disk = self.inner.config.disk.clone();
            tokio::task::spawn_blocking(move || disk.delete(&dir, &gone))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
            self.inner.lock().map.remove(id);
        }
        Ok(())
    }

    pub async fn diagnostics(&self, env: &Env, id: &GameId) -> String {
        if let Ok(text) = self.inner.ask(id, Command::Diagnostics).await {
            return text;
        }
        let dir = env.data_dir.clone();
        let read = id.clone();
        let disk = self.inner.config.disk.clone();
        let saved: Option<SavedSession> =
            tokio::task::spawn_blocking(move || disk.load(&dir, &read))
                .await
                .ok()
                .and_then(Result::ok)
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

    /// A press on a game's call bar (Talk, Accept, Decline, Hang up, Mute…).
    pub async fn call(&self, id: &GameId, action: CallAction) -> Result<(), String> {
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

    /// Renames a game (only this computer knows names): in its file at once.
    pub async fn rename(&self, env: Env, id: &GameId, name: Option<&str>) -> Result<(), String> {
        let name = check_name(name)?;
        let kept = {
            let mut g = self.inner.lock();
            let Some(e) = g.map.get_mut(id) else {
                return Err("There is no such online game.".into());
            };
            e.name = name.clone();
            matches!(e.run, Run::Kept)
        };
        if !kept {
            return self.inner.ask(id, |r| Command::Rename(name, r)).await;
        }
        let dir = env.data_dir.clone();
        let read = id.clone();
        let disk = self.inner.config.disk.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let Some(mut file) = disk.load(&dir, &read).map_err(|e| e.to_string())? else {
                return Ok(());
            };
            file.name = name;
            disk.save(&dir, &file).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?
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
        for answer in answers {
            let _ = tokio::time::timeout(DEVICE_WAIT, answer).await;
        }
    }

    /// Tests: whether the map's lock is free right now (it is never held
    /// across an `.await`, so it is free whenever no call is inside it).
    #[cfg(test)]
    pub(crate) fn map_lock_is_free(&self) -> bool {
        self.inner.games.try_lock().is_ok()
    }

    /// Tests: a bug in one game's task.
    #[cfg(test)]
    pub(crate) fn panic_game(&self, id: &GameId) -> bool {
        self.inner
            .sender(id)
            .is_ok_and(|tx| tx.try_send(Command::Panic).is_ok())
    }
}

#[cfg(test)]
#[path = "manager_tests.rs"]
mod tests;

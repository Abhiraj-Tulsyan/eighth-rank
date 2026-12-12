//! Runs one session in the app: one task per room owns the [`Session`] and
//! its connection, carries out what it asks (connect, send, save, tell the
//! window, wake up), and takes the window's commands through a channel. No
//! state is shared behind an async lock: the task owns it.
//!
//! The order of actions is kept exactly: a `Save` is on disk (written,
//! flushed, renamed) before any frame after it leaves; when a save fails,
//! nothing after it in that batch is sent and the session is told.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::sync::{mpsc, oneshot};

use super::call::{Call, CallAction, CallInput, CallLink, CallOutput};
use super::chat::ChatAction;
use super::code::GameCode;
use super::diary::Problem;
use super::events::{OnlineEvent, OnlineSetup, SavedOnline, SentMessage};
use super::media::{CallMedia, DeviceKind, MediaCall, MediaConfig, MediaOut};
use super::message::{Color, GameSetup, OnlineMessage};
use super::relay;
use super::saved::{self, SavedSession, SessionLock};
use super::session::{Action, Input, Session};
use super::transport::{Connector, Incoming, Link, Outgoing};

/// Everything a running session needs from the app.
#[derive(Clone)]
pub struct Env {
    pub data_dir: PathBuf,
    pub version: String,
    pub relay_base: String,
    pub connector: Arc<dyn Connector>,
    /// Events for the window (its Channel).
    pub events: Arc<dyn Fn(OnlineEvent) + Send + Sync>,
    /// A failure worth an error report, with the diary's newest lines.
    pub report: Arc<dyn Fn(Problem, Vec<String>) + Send + Sync>,
    /// Opens a call's voice channel (the `talk` crate; a fake in tests).
    pub media: Arc<dyn CallMedia>,
    /// The microphone and speaker chosen in the settings (ids; None: the
    /// system's default), read when a call starts.
    pub devices: Arc<dyn Fn() -> (Option<String>, Option<String>) + Send + Sync>,
}

/// How a session begins.
pub enum Start {
    Create(OnlineSetup),
    Join(GameCode),
    Resume,
    /// Back to the saved session only to leave it (tell the friend).
    Leave,
}

enum Command {
    Send(OnlineMessage, oneshot::Sender<Result<SentMessage, String>>),
    Accept(oneshot::Sender<Result<(), String>>),
    Leave(oneshot::Sender<()>),
    Diagnostics(oneshot::Sender<String>),
    TestLog(oneshot::Sender<serde_json::Value>),
    Call(CallAction, oneshot::Sender<Result<(), String>>),
    Chat(ChatAction, oneshot::Sender<Result<(), String>>),
    Device(DeviceKind, Option<String>, oneshot::Sender<()>),
    /// Online-test builds: the next move sent carries a wrong board fingerprint.
    #[cfg(feature = "online-test")]
    TestCorruptBoard(oneshot::Sender<()>),
}

/// This computer's time in ms, monotonic but anchored to the wall clock at
/// the start (so relay offsets compare with the window's `Date.now()`).
#[derive(Clone, Copy)]
struct Clock {
    wall: u64,
    start: Instant,
}

impl Clock {
    fn new() -> Clock {
        Clock {
            wall: crate::now_ms().max(0) as u64,
            start: Instant::now(),
        }
    }
    fn now(&self) -> u64 {
        self.wall + self.start.elapsed().as_millis() as u64
    }
    fn until(&self, at: u64) -> Duration {
        Duration::from_millis(at.saturating_sub(self.now()))
    }

    /// An event as the window takes it (see [`for_window`]).
    fn for_window(&self, event: OnlineEvent) -> OnlineEvent {
        for_window(event, self.now(), crate::now_ms())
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

/// The app's online play: at most one running session.
#[derive(Default)]
pub struct Online {
    running: Mutex<Option<mpsc::UnboundedSender<Command>>>,
    pub gate: super::gate::GateMemory,
    /// The person confirmed closing the window during a game.
    close_allowed: std::sync::atomic::AtomicBool,
}

/// Sent to the window when it is asked to close during an online game: the
/// window asks "Leave the game? Your clock keeps running." and then calls
/// `online_close_window` (or does nothing to stay).
pub const CLOSE_REQUESTED_EVENT: &str = "online-close-requested";

fn colour_choice(setup: &OnlineSetup) -> Color {
    match setup.color {
        super::events::ColorChoice::White => Color::White,
        super::events::ColorChoice::Black => Color::Black,
        super::events::ColorChoice::Random => {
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

impl Online {
    fn handle(&self) -> Option<mpsc::UnboundedSender<Command>> {
        let mut guard = self.running.lock().unwrap_or_else(|e| e.into_inner());
        if guard.as_ref().is_some_and(mpsc::UnboundedSender::is_closed) {
            *guard = None;
        }
        guard.clone()
    }

    pub fn is_running(&self) -> bool {
        self.handle().is_some()
    }

    /// Whether a close of the window must first be confirmed.
    pub fn close_needs_confirming(&self) -> bool {
        self.is_running() && !self.close_allowed.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// The person confirmed: the next close goes through.
    pub fn allow_close(&self) {
        self.close_allowed
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }

    /// Starts a session (one at a time; only one copy of the app may run a
    /// saved session: the lock file).
    pub fn start(&self, env: Env, start: Start) -> Result<(), String> {
        if self.is_running() {
            return Err("An online game is already running. Leave it first.".into());
        }
        let saved = saved::load(&env.data_dir).map_err(|e| e.to_string())?;
        if matches!(start, Start::Create(_) | Start::Join(_)) && saved.is_some() {
            return Err(
                "You have an online game to return to. Return to it or leave it first.".into(),
            );
        }
        let lock = saved::lock(&env.data_dir)
            .map_err(|e| e.to_string())?
            .ok_or("Your online game is open in another 8th Rank window.")?;
        let clock = Clock::new();
        let now = clock.now();
        let seed = {
            let mut b = [0u8; 8];
            let _ = getrandom::fill(&mut b);
            u64::from_le_bytes(b)
        };
        let mut leave_now = false;
        let (session, actions) = match start {
            Start::Create(setup) => {
                if !setup.time_control.valid() {
                    return Err("That time control is not allowed.".into());
                }
                let game_setup = GameSetup {
                    time_control: setup.time_control,
                    creator_color: colour_choice(&setup),
                };
                Session::create(
                    now,
                    game_setup,
                    &env.version,
                    seed,
                    Box::new(|| GameCode::random().expect("the operating system's random numbers")),
                )
            }
            Start::Join(code) => Session::join(now, code, &env.version, seed),
            Start::Resume | Start::Leave => {
                leave_now = matches!(start, Start::Leave);
                let saved = saved.ok_or("There is no online game to return to.")?;
                Session::restore(now, &saved, &env.version, seed).map_err(|what| {
                    (env.report)(Problem::SavedDamaged, Vec::new());
                    format!("The saved online game is damaged ({what}).")
                })?
            }
        };
        let (tx, rx) = mpsc::unbounded_channel();
        *self.running.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
        tokio::spawn(run(session, actions, env, rx, clock, lock, leave_now));
        Ok(())
    }

    async fn ask<T>(&self, make: impl FnOnce(oneshot::Sender<T>) -> Command) -> Result<T, String> {
        let tx = self.handle().ok_or("No online game is running.")?;
        let (reply, answer) = oneshot::channel();
        tx.send(make(reply))
            .map_err(|_| "No online game is running.")?;
        answer
            .await
            .map_err(|_| "The online game has ended.".into())
    }

    pub async fn send(&self, message: OnlineMessage) -> Result<SentMessage, String> {
        self.ask(|r| Command::Send(message, r)).await?
    }

    pub async fn accept(&self) -> Result<(), String> {
        self.ask(Command::Accept).await?
    }

    /// Leaves the running session; returns false when none runs.
    pub async fn leave(&self) -> bool {
        self.ask(Command::Leave).await.is_ok()
    }

    pub async fn diagnostics(&self) -> Option<String> {
        self.ask(Command::Diagnostics).await.ok()
    }

    pub async fn test_log(&self) -> Result<serde_json::Value, String> {
        self.ask(Command::TestLog).await
    }

    /// A press on the call bar (Talk, Accept, Decline, Hang up, Mute…).
    pub async fn call(&self, action: CallAction) -> Result<(), String> {
        self.ask(|r| Command::Call(action, r)).await?
    }

    /// Online-test builds only: the next move this app sends carries a wrong
    /// board fingerprint (the real-app tests of the board check).
    #[cfg(feature = "online-test")]
    pub async fn test_corrupt_board(&self) -> Result<(), String> {
        self.ask(Command::TestCorruptBoard).await
    }

    /// A press on the chat's header (Invite to chat, Accept, Decline, Cancel, End chat…).
    pub async fn chat(&self, action: ChatAction) -> Result<(), String> {
        self.ask(|r| Command::Chat(action, r)).await?
    }

    /// Another microphone or speaker chosen: the call on (if any) switches
    /// to it at once. With no game running there is nothing to switch.
    pub async fn call_device(&self, kind: DeviceKind, device: Option<String>) {
        let _ = self.ask(|r| Command::Device(kind, device, r)).await;
    }
}

/// What `online_saved` shows: the saved session, if one can be returned to.
pub fn saved_summary(env_data_dir: &std::path::Path) -> Result<Option<SavedOnline>, String> {
    Ok(saved::load(env_data_dir)
        .map_err(|e| e.to_string())?
        .as_ref()
        .and_then(Session::summary))
}

/// The diagnostics text ("Copy diagnostics"): the summary, then the diary.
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

async fn next(link: &mut Option<Link>) -> Incoming {
    match link {
        Some(l) => l.rx.recv().await.unwrap_or(Incoming::Closed {
            code: None,
            no_pong: false,
        }),
        None => std::future::pending().await,
    }
}

struct Task {
    /// The diary's newest lines, for the report of a panic in the session.
    context: std::sync::Arc<Vec<String>>,
    session: Session,
    env: Env,
    link: Option<Link>,
    wake: Option<u64>,
    clock: Clock,
    /// The room's voice calls (call.rs) and the open voice channel, with
    /// the number of its join (events of an older channel are dropped).
    call: Call,
    media: Option<(u64, Box<dyn MediaCall>)>,
    joins: u64,
    media_tx: mpsc::UnboundedSender<(u64, MediaOut)>,
    /// What the call machine has still to take, in order.
    call_inputs: std::collections::VecDeque<CallInput>,
    driving: bool,
    finished: bool,
}

impl Task {
    /// Carries out actions in order, then lets the call machine take what
    /// they brought; true when the session is over.
    fn execute(&mut self, actions: Vec<Action>) -> bool {
        let finished = self.execute_actions(actions);
        self.finished |= finished;
        self.drive_call();
        self.finished
    }

    fn execute_actions(&mut self, actions: Vec<Action>) -> bool {
        let mut finished = false;
        let mut save_failed = false;
        for action in actions {
            match action {
                Action::Connect { endpoint, room } => {
                    if let Some(old) = self.link.take() {
                        let _ = old.tx.send(Outgoing::Close { for_good: false });
                    }
                    let url = relay::url(&self.env.relay_base, endpoint, &room);
                    self.link = Some(self.env.connector.connect(&url));
                }
                Action::Disconnect { for_good } => {
                    if let Some(old) = self.link.take() {
                        let _ = old.tx.send(Outgoing::Close { for_good });
                    }
                }
                Action::SendBinary(bytes) if !save_failed => {
                    if let Some(l) = &self.link {
                        let _ = l.tx.send(Outgoing::Binary(bytes));
                    }
                }
                Action::SendText(text) if !save_failed => {
                    if let Some(l) = &self.link {
                        let _ = l.tx.send(Outgoing::Text(text));
                    }
                }
                Action::SendBinary(_) | Action::SendText(_) => {}
                Action::Ping => {
                    if let Some(l) = &self.link {
                        let _ = l.tx.send(Outgoing::Ping);
                    }
                }
                Action::Save(snapshot) => {
                    if let Err(err) = saved::save(&self.env.data_dir, &snapshot) {
                        log::warn!("online: the session could not be saved: {err}");
                        save_failed = true;
                    }
                }
                Action::DeleteSaved => {
                    if let Err(err) = saved::delete(&self.env.data_dir) {
                        log::warn!("online: the session file could not be removed: {err}");
                    }
                }
                Action::Emit(event) => (self.env.events)(self.clock.for_window(event)),
                Action::Report(problem) => {
                    (self.env.report)(problem, self.session.diary().tail(35));
                }
                Action::Wake(at) => self.wake = at,
                Action::Finished => finished = true,
                Action::Call { stamp, message } => self
                    .call_inputs
                    .push_back(CallInput::Peer { stamp, message }),
                Action::Voice(v) => self.call_inputs.push_back(CallInput::Relay(v)),
            }
        }
        if save_failed && !finished {
            let now = self.clock.now();
            let more = self.session.handle(now, Input::SaveFailed);
            return self.execute_actions(more);
        }
        finished
    }

    /// Feeds the call machine what waits for it (the room's state first),
    /// and carries out what it says; once, however deep the calls nest.
    fn drive_call(&mut self) {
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
            self.call_outputs(now, outputs);
        }
        self.driving = false;
    }

    /// The app is closing: a call (or a ring) ends as with Hang up, so the
    /// friend hears of it now rather than when the relay times it out.
    fn hang_up_before_closing(&mut self) {
        if self.call.current().is_some() {
            let now = self.clock.now();
            if let Ok(outputs) = self.call.handle(now, CallInput::Press(CallAction::HangUp)) {
                self.call_outputs(now, outputs);
            }
        }
    }

    /// A press on the call bar.
    fn press(&mut self, action: CallAction) -> Result<(), String> {
        let now = self.clock.now();
        let outputs = self.call.handle(now, CallInput::Press(action))?;
        self.call_outputs(now, outputs);
        self.drive_call();
        Ok(())
    }

    /// What a voice channel said.
    fn on_media(&mut self, join: u64, out: MediaOut) {
        if self.media.as_ref().map(|(j, _)| *j) != Some(join) {
            return; // an older channel's last words
        }
        match out {
            MediaOut::Level {
                me,
                level,
                speaking,
            } => (self.env.events)(OnlineEvent::CallLevel {
                me,
                level,
                speaking,
            }),
            MediaOut::Device(notice) => (self.env.events)(OnlineEvent::CallDevice { notice }),
            MediaOut::Event(e) => {
                self.call_inputs.push_back(CallInput::Media(e));
                self.drive_call();
            }
        }
    }

    fn call_outputs(&mut self, now: u64, outputs: Vec<CallOutput>) {
        for output in outputs {
            match output {
                CallOutput::SendPeer(message) => match self.session.send_call(now, message) {
                    Ok(actions) => {
                        let finished = self.execute_actions(actions);
                        self.finished |= finished;
                    }
                    Err(_) => self.call_inputs.push_back(CallInput::SendFailed),
                },
                CallOutput::SendRelay(control) => {
                    let actions = self.session.send_voice(now, control);
                    let finished = self.execute_actions(actions);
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
                    let (input, output) = (self.env.devices)();
                    let config = MediaConfig {
                        me: self.session.role().rank(),
                        send,
                        receive,
                        input,
                        output,
                    };
                    let sink = Arc::new(move |out| {
                        let _ = tx.send((join, out));
                    });
                    match self.env.media.join(config, sink) {
                        Ok(channel) => self.media = Some((join, channel)),
                        Err(problem) => self
                            .call_inputs
                            .push_back(CallInput::Media(super::call::MediaEvent::Failed(problem))),
                    }
                }
                CallOutput::Signal(signal) => {
                    if let Some((_, m)) = &self.media {
                        m.signal(signal);
                    }
                }
                CallOutput::Mute(muted) => {
                    if let Some((_, m)) = &self.media {
                        m.set_muted(muted);
                    }
                }
                CallOutput::Replace => {
                    if let Some((_, m)) = &self.media {
                        m.replace();
                    }
                }
                CallOutput::Leave => {
                    if let Some((_, m)) = self.media.take() {
                        m.leave();
                    }
                }
                CallOutput::View(call) => (self.env.events)(OnlineEvent::Call { call }),
            }
        }
    }
}

async fn run(
    session: Session,
    first: Vec<Action>,
    env: Env,
    mut commands: mpsc::UnboundedReceiver<Command>,
    clock: Clock,
    _lock: SessionLock,
    leave_now: bool,
) {
    let (media_tx, mut media_rx) = mpsc::unbounded_channel();
    let mut task = Task {
        context: std::sync::Arc::default(),
        session,
        env,
        link: None,
        wake: None,
        clock,
        call: Call::default(),
        media: None,
        joins: 0,
        media_tx,
        call_inputs: std::collections::VecDeque::new(),
        driving: false,
        finished: false,
    };
    if task.execute(first) {
        return;
    }
    if leave_now {
        let actions = task.session.leave(task.clock.now());
        if task.execute(actions) {
            return;
        }
    }
    loop {
        let sleep = task.wake.map(|at| task.clock.until(at));
        let call_sleep = task.call.next_wake().map(|at| task.clock.until(at));
        let actions = tokio::select! {
            command = commands.recv() => {
                let now = task.clock.now();
                match command {
                    // The app is closing: the session stays saved; a call
                    // ends (the friend is told before the link closes).
                    None => {
                        task.hang_up_before_closing();
                        break;
                    }
                    Some(Command::Send(message, reply)) => match task.session.send(now, message) {
                        Ok((sent, actions)) => {
                            let _ = reply.send(Ok(sent));
                            actions
                        }
                        Err(err) => {
                            let _ = reply.send(Err(err));
                            Vec::new()
                        }
                    },
                    Some(Command::Accept(reply)) => match task.session.accept(now) {
                        Ok(actions) => {
                            let _ = reply.send(Ok(()));
                            actions
                        }
                        Err(err) => {
                            let _ = reply.send(Err(err));
                            Vec::new()
                        }
                    },
                    Some(Command::Leave(reply)) => {
                        let _ = reply.send(());
                        task.session.leave(now)
                    }
                    Some(Command::Diagnostics(reply)) => {
                        let _ = reply.send(diagnostics_text(&task.env.version, Some(&task.session), None));
                        Vec::new()
                    }
                    Some(Command::TestLog(reply)) => {
                        let _ = reply.send(test_log(&task.session));
                        Vec::new()
                    }
                    Some(Command::Call(action, reply)) => {
                        let _ = reply.send(task.press(action));
                        Vec::new()
                    }
                    #[cfg(feature = "online-test")]
                    Some(Command::TestCorruptBoard(reply)) => {
                        task.session.test_corrupt_next_board();
                        let _ = reply.send(());
                        Vec::new()
                    }
                    Some(Command::Chat(action, reply)) => match task.session.chat_press(now, action) {
                        Ok(actions) => {
                            let _ = reply.send(Ok(()));
                            actions
                        }
                        Err(err) => {
                            let _ = reply.send(Err(err));
                            Vec::new()
                        }
                    },
                    Some(Command::Device(kind, device, reply)) => {
                        if let Some((_, m)) = &task.media {
                            m.set_device(kind, device);
                        }
                        let _ = reply.send(());
                        Vec::new()
                    }
                }
            }
            Some((join, out)) = media_rx.recv() => {
                task.on_media(join, out);
                Vec::new()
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
                crate::error_reports::with_panic_context(context, || task.session.handle(now, input))
            }
            _ = tokio::time::sleep(sleep.unwrap_or(Duration::ZERO)), if sleep.is_some() => {
                let context = task.context.clone();
                let now = task.clock.now();
                crate::error_reports::with_panic_context(context, || task.session.handle(now, Input::Tick))
            }
        };
        if task.execute(actions) {
            break;
        }
        task.context = std::sync::Arc::new(task.session.diary().tail(30));
    }
    // The app is closing or the session ended: no call outlives its room.
    if let Some((_, m)) = task.media.take() {
        m.leave();
    }
    if let Some(l) = task.link.take() {
        let _ = l.tx.send(Outgoing::Close { for_good: false });
    }
}

#[cfg(test)]
#[path = "runner_tests.rs"]
mod tests;

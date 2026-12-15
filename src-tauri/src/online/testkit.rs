//! Tests: apps with their real manager and runner, connected through the
//! relay model ([`super::sim::RelayModel`]) in this process, with faults
//! that can be put on one game's connections only: a cut, a half-open line,
//! a slow line, a refusal (4429, 4500), a restart of one room's object,
//! frames doubled. Times are Tokio's, so tests can run in paused time.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::mpsc;
use tokio::time::Instant;

use super::call::{MediaEvent, MediaProblem, MediaSignalIn, MediaSignalOut};
use super::code::GameCode;
use super::diary::Problem;
use super::events::{ColorChoice, GameEvent, GameId, OnlineEvent, OnlineSetup};
use super::manager::{Config, Online};
use super::media::{CallMedia, DeviceKind, MediaCall, MediaConfig, MediaOut, MediaSink};
use super::message::TimeControl;
use super::relay::Endpoint;
use super::runner::Env;
use super::sim::{RelayModel, RelayOut, VoiceModel};
use super::transport::{Connector, Incoming, Link, LinkEnds, Outgoing};

/// How long a test waits for something from the other app. A game saves,
/// flushed to disk, before it sends anything, and where a test's data cannot
/// be kept in memory (Windows, macOS) one flush can take seconds while other
/// tests write: a wait that fails says how slow the saves were.
pub const WAIT_MS: u64 = 10_000;

/// Every async test's hard limit: a deadlock fails the test instead of
/// hanging it (in paused time this is virtual time).
pub async fn within<T>(what: &str, ms: u64, f: impl std::future::Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_millis(ms), f)
        .await
        .unwrap_or_else(|_| panic!("{what}: not done within {ms} ms (a deadlock?)"))
}

// ---------------------------------------------------------------------------
// A voice channel that is not there (no audio)
// ---------------------------------------------------------------------------

/// What a fake voice channel was told and did (no audio: the `talk`
/// crate's own tests carry real audio through a stand-in SFU).
#[derive(Debug, Default)]
pub struct MediaLog {
    pub joins: Vec<MediaConfig>,
    pub signals: Vec<MediaSignalIn>,
    /// Each `set_silent` (the call paused by either side, or back).
    pub silences: Vec<bool>,
    pub leaves: usize,
    pub replaces: usize,
    pub devices: Vec<(DeviceKind, Option<String>)>,
}

/// A voice channel that behaves as `talk` does on a good network: it
/// publishes at once, is up once the server answered, answers offers, and
/// then hears the friend.
#[derive(Default)]
pub struct FakeMedia {
    pub log: Arc<Mutex<MediaLog>>,
    /// Join fails with this (no microphone, …).
    pub refuse: Mutex<Option<MediaProblem>>,
    /// Each joined channel's sink (a test speaks as the channel through it).
    pub sinks: Mutex<Vec<MediaSink>>,
}

struct FakeCall {
    me: u8,
    log: Arc<Mutex<MediaLog>>,
    sink: MediaSink,
}

impl MediaCall for FakeCall {
    fn signal(&self, signal: MediaSignalIn) {
        self.log.lock().unwrap().signals.push(signal.clone());
        match signal {
            MediaSignalIn::Answer { .. } => (self.sink)(MediaOut::Event(MediaEvent::Connected)),
            MediaSignalIn::Offer { .. } => {
                (self.sink)(MediaOut::Event(MediaEvent::Signal(
                    MediaSignalOut::Answer {
                        sdp: format!("v=0 answer from {}", self.me),
                    },
                )));
                (self.sink)(MediaOut::Event(MediaEvent::Hearing(true)));
                (self.sink)(MediaOut::Level {
                    me: false,
                    level: 40,
                    speaking: true,
                });
            }
        }
    }
    fn set_silent(&self, silent: bool) {
        self.log.lock().unwrap().silences.push(silent);
    }
    /// As `talk` does: a new peer connection's offer.
    fn replace(&self) {
        self.log.lock().unwrap().replaces += 1;
        (self.sink)(MediaOut::Event(MediaEvent::Signal(
            MediaSignalOut::Replace {
                offer: format!("v=0 offer again from {}", self.me),
            },
        )));
    }
    fn set_device(&self, kind: DeviceKind, device: Option<String>) {
        self.log.lock().unwrap().devices.push((kind, device));
    }
    fn leave(self: Box<Self>) {
        self.log.lock().unwrap().leaves += 1;
    }
}

impl CallMedia for FakeMedia {
    fn join(
        &self,
        config: MediaConfig,
        sink: MediaSink,
    ) -> Result<Box<dyn MediaCall>, MediaProblem> {
        if let Some(problem) = *self.refuse.lock().unwrap() {
            return Err(problem);
        }
        let me = config.me;
        self.log.lock().unwrap().joins.push(config);
        self.sinks.lock().unwrap().push(sink.clone());
        sink(MediaOut::Event(MediaEvent::Signal(
            MediaSignalOut::Publish {
                offer: format!("v=0 offer from {me}"),
            },
        )));
        Ok(Box::new(FakeCall {
            me,
            log: self.log.clone(),
            sink,
        }))
    }
}

// ---------------------------------------------------------------------------
// The relay in memory, with faults per room
// ---------------------------------------------------------------------------

/// One connection as the relay holds it.
struct Conn {
    app: usize,
    room: String,
    /// To the app (unbounded here: a socket's buffers; the link itself is bounded).
    to_app: mpsc::UnboundedSender<Incoming>,
    endpoint: Endpoint,
    opened_at: u64,
    /// It sent its first message.
    spoke: bool,
}

/// What the relay does to one room's connections (tests).
#[derive(Default, Clone)]
pub struct RoomFaults {
    /// The next connections are refused with these close codes, in order.
    pub refuse: VecDeque<u16>,
    /// Every connection is refused with this code (until cleared).
    pub refuse_all: Option<u16>,
    /// Nothing gets through either way, and no close comes: a half-open
    /// line. The app notices when its ping goes unanswered.
    pub dead: HashSet<usize>,
    /// Everything to this app takes this long (a slow line).
    pub slow: HashMap<usize, u64>,
    /// Every frame forwarded to the apps comes twice.
    pub double: bool,
    /// The relay closes a connection with this code right after its first
    /// message was answered (seated, then dropped: a flapping room).
    pub close_after_seat: Option<u16>,
}

/// Connects to a relay model in this process.
pub struct MemoryRelay {
    pub relay: Mutex<RelayModel>,
    conns: Mutex<HashMap<u64, Conn>>,
    /// Every text an app sent the relay, in order: (app, text).
    pub texts: Mutex<Vec<(usize, String)>>,
    /// Every binary frame an app sent, by room: (app, room, bytes).
    pub frames: Mutex<Vec<(usize, String, Vec<u8>)>>,
    /// Every binary frame the relay forwarded to an app, as it forwarded
    /// it (stamped): (app, room, bytes).
    pub forwarded: Mutex<Vec<(usize, String, Vec<u8>)>>,
    /// Every connection opened: (app, room, endpoint, ms), in order.
    pub opened: Mutex<Vec<(usize, String, Endpoint, u64)>>,
    pub faults: Mutex<HashMap<String, RoomFaults>>,
    next: Mutex<u64>,
    start: Instant,
    /// How long a ping waits for its pong (the transport's 10 s).
    pub pong_within: Duration,
}

impl MemoryRelay {
    pub fn new() -> Arc<MemoryRelay> {
        MemoryRelay::with_voice(None)
    }

    /// A relay model that answers calls (`None`: one from before calls).
    pub fn with_voice(voice: Option<VoiceModel>) -> Arc<MemoryRelay> {
        Arc::new(MemoryRelay {
            relay: Mutex::new({
                let mut model = RelayModel::default();
                model.voice = voice;
                model
            }),
            conns: Mutex::new(HashMap::new()),
            texts: Mutex::new(Vec::new()),
            frames: Mutex::new(Vec::new()),
            forwarded: Mutex::new(Vec::new()),
            opened: Mutex::new(Vec::new()),
            faults: Mutex::new(HashMap::new()),
            next: Mutex::new(1),
            start: Instant::now(),
            pong_within: Duration::from_secs(10),
        })
    }

    pub fn now(&self) -> u64 {
        self.start.elapsed().as_millis() as u64
    }

    pub fn fault(&self, room: &str, change: impl FnOnce(&mut RoomFaults)) {
        change(
            self.faults
                .lock()
                .unwrap()
                .entry(room.to_owned())
                .or_default(),
        );
    }

    fn faults_of(&self, room: &str) -> RoomFaults {
        self.faults
            .lock()
            .unwrap()
            .get(room)
            .cloned()
            .unwrap_or_default()
    }

    fn conns_where(&self, f: impl Fn(&Conn) -> bool) -> Vec<u64> {
        self.conns
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, c)| f(c))
            .map(|(id, _)| *id)
            .collect()
    }

    /// The line breaks (no close frame): the relay notices at once, the app
    /// when its transport says so.
    fn break_conn(&self, conn: u64, to_app: Incoming) {
        let gone = self.conns.lock().unwrap().remove(&conn);
        let out = self.relay.lock().unwrap().closed(self.now(), conn);
        self.route(out);
        if let Some(c) = gone {
            let _ = c.to_app.send(to_app);
        }
    }

    /// Every connection of app `app` is lost (a network change: Wi-Fi to a
    /// hotspot, a VPN, sleep): every game of that app reconnects.
    pub fn cut(&self, app: usize) {
        for conn in self.conns_where(|c| c.app == app) {
            self.break_conn(
                conn,
                Incoming::Closed {
                    code: None,
                    no_pong: false,
                },
            );
        }
    }

    /// App `app`'s connections in one room are lost; its other games' are not.
    pub fn cut_room(&self, app: usize, room: &str) {
        for conn in self.conns_where(|c| c.app == app && c.room == room) {
            self.break_conn(
                conn,
                Incoming::Closed {
                    code: None,
                    no_pong: false,
                },
            );
        }
    }

    /// The relay closes a room's connections with `code` (4500: its own error).
    pub fn close_room(&self, room: &str, code: u16) {
        for conn in self.conns_where(|c| c.room == room) {
            self.break_conn(
                conn,
                Incoming::Closed {
                    code: Some(code),
                    no_pong: false,
                },
            );
        }
    }

    /// The relay closes app `app`'s connection in `room` with `code`.
    pub fn close_app(&self, app: usize, room: &str, code: u16) {
        for conn in self.conns_where(|c| c.app == app && c.room == room) {
            self.break_conn(
                conn,
                Incoming::Closed {
                    code: Some(code),
                    no_pong: false,
                },
            );
        }
    }

    /// One room's object restarts: its sockets close (1001), it forgets its
    /// state; every other room goes on.
    pub fn restart_room(&self, room: &str) {
        let conns = self.relay.lock().unwrap().restart_room(room);
        for conn in conns {
            if let Some(c) = self.conns.lock().unwrap().remove(&conn) {
                let _ = c.to_app.send(Incoming::Closed {
                    code: Some(1001),
                    no_pong: false,
                });
            }
        }
    }

    /// The `voice-*` messages app `app` sent.
    pub fn voice_texts(&self, app: usize) -> Vec<String> {
        self.texts
            .lock()
            .unwrap()
            .iter()
            .filter(|(a, t)| *a == app && t.contains("\"voice-"))
            .map(|(_, t)| t.clone())
            .collect()
    }

    /// The rooms of app `app`'s connections, in the order they opened.
    pub fn opened_by(&self, app: usize) -> Vec<(String, Endpoint)> {
        self.opened
            .lock()
            .unwrap()
            .iter()
            .filter(|(a, _, _, _)| *a == app)
            .map(|(_, r, e, _)| (r.clone(), *e))
            .collect()
    }

    /// When app `app` opened connections to `room` (relay ms).
    pub fn opened_at(&self, app: usize, room: &str) -> Vec<u64> {
        self.opened
            .lock()
            .unwrap()
            .iter()
            .filter(|(a, r, _, _)| *a == app && r == room)
            .map(|(_, _, _, t)| *t)
            .collect()
    }

    /// The connections the relay holds for app `app` in `room`.
    pub fn live(&self, app: usize, room: &str) -> usize {
        self.conns_where(|c| c.app == app && c.room == room).len()
    }

    /// Something arrives on app `app`'s connection in `room`, as if the relay
    /// forwarded it (a frame of another room, for example).
    pub fn inject(&self, app: usize, room: &str, message: Incoming) {
        for conn in self.conns_where(|c| c.app == app && c.room == room) {
            self.deliver(conn, message.clone());
        }
    }

    fn deliver(&self, conn: u64, message: Incoming) {
        let conns = self.conns.lock().unwrap();
        let Some(c) = conns.get(&conn) else {
            return;
        };
        let faults = self.faults_of(&c.room);
        if faults.dead.contains(&c.app) {
            return;
        }
        if let Incoming::Binary(b) = &message {
            self.forwarded
                .lock()
                .unwrap()
                .push((c.app, c.room.clone(), b.clone()));
        }
        if faults.double
            && let Incoming::Binary(b) = &message
        {
            let _ = c.to_app.send(Incoming::Binary(b.clone()));
        }
        let _ = c.to_app.send(message);
    }

    /// Contract §5.4: a `/resume` connection that has not sent `resume`
    /// within 10 s is closed 4408 when the next event reaches its room.
    fn close_silent(&self, room: &str) {
        let now = self.now();
        let silent = self.conns_where(|c| {
            c.room == room
                && c.endpoint == Endpoint::Resume
                && !c.spoke
                && now.saturating_sub(c.opened_at) >= 10_000
        });
        for conn in silent {
            self.break_conn(
                conn,
                Incoming::Closed {
                    code: Some(4408),
                    no_pong: false,
                },
            );
        }
    }

    pub fn route(&self, out: Vec<RelayOut>) {
        for o in out {
            match o {
                RelayOut::Binary(c, b) => self.deliver(c, Incoming::Binary(b)),
                RelayOut::Text(c, t) => self.deliver(c, Incoming::Text(t)),
                RelayOut::Close(c, code) => {
                    let gone = self.conns.lock().unwrap().remove(&c);
                    if let Some(gone) = gone {
                        let _ = gone.to_app.send(Incoming::Closed {
                            code: Some(code),
                            no_pong: false,
                        });
                    }
                }
            }
        }
    }
}

pub struct MemoryConnector(pub Arc<MemoryRelay>, pub usize);

impl Connector for MemoryConnector {
    fn connect(&self, url: &str) -> Link {
        let (link, ends) = Link::pair();
        let LinkEnds {
            out: mut out_rx,
            incoming,
        } = ends;
        let parts: Vec<&str> = url.rsplit('/').take(2).collect();
        let (room, endpoint) = (parts[0].to_owned(), parts[1]);
        let endpoint = match endpoint {
            "create" => Endpoint::Create,
            "join" => Endpoint::Join,
            _ => Endpoint::Resume,
        };
        let relay = self.0.clone();
        let app = self.1;
        let conn = {
            let mut n = relay.next.lock().unwrap();
            *n += 1;
            *n
        };
        let at = relay.now();
        relay
            .opened
            .lock()
            .unwrap()
            .push((app, room.clone(), endpoint, at));
        // The socket's buffer towards the app: in order, never dropped; a
        // slow line delays each message.
        let (to_app, mut from_relay) = mpsc::unbounded_channel::<Incoming>();
        let slow_relay = relay.clone();
        let slow_room = room.clone();
        tokio::spawn(async move {
            while let Some(m) = from_relay.recv().await {
                let delay = slow_relay
                    .faults_of(&slow_room)
                    .slow
                    .get(&app)
                    .copied()
                    .unwrap_or(0);
                if delay > 0 {
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                }
                let last = matches!(m, Incoming::Closed { .. });
                if incoming.send(m).await.is_err() || last {
                    break;
                }
            }
        });
        let _ = to_app.send(Incoming::Opened);
        // Refused at the door (the Worker, before the room: 4429), or by a
        // room that keeps failing (4500).
        let refusal = {
            let mut faults = relay.faults.lock().unwrap();
            let f = faults.entry(room.clone()).or_default();
            f.refuse.pop_front().or(f.refuse_all)
        };
        if let Some(code) = refusal {
            let _ = to_app.send(Incoming::Closed {
                code: Some(code),
                no_pong: false,
            });
            return link;
        }
        relay.close_silent(&room);
        relay.conns.lock().unwrap().insert(
            conn,
            Conn {
                app,
                room: room.clone(),
                to_app: to_app.clone(),
                endpoint,
                opened_at: relay.now(),
                spoke: false,
            },
        );
        let out = relay
            .relay
            .lock()
            .unwrap()
            .open(relay.now(), conn, app, endpoint, &room);
        relay.route(out);
        tokio::spawn(async move {
            while let Some(o) = out_rx.recv().await {
                let now = relay.now();
                let dead = relay.faults_of(&room).dead.contains(&app);
                let out = match o {
                    _ if !relay.conns.lock().unwrap().contains_key(&conn) => {
                        // Gone (cut): nothing more reaches the relay.
                        if matches!(o, Outgoing::Close { .. }) {
                            break;
                        }
                        continue;
                    }
                    Outgoing::Ping if dead => {
                        // No pong comes: the transport gives the line up.
                        let to_app = to_app.clone();
                        let wait = relay.pong_within;
                        tokio::spawn(async move {
                            tokio::time::sleep(wait).await;
                            let _ = to_app.send(Incoming::Closed {
                                code: None,
                                no_pong: true,
                            });
                        });
                        continue;
                    }
                    _ if dead => continue,
                    Outgoing::Binary(b) => {
                        relay.close_silent(&room);
                        relay
                            .frames
                            .lock()
                            .unwrap()
                            .push((app, room.clone(), b.clone()));
                        relay.relay.lock().unwrap().binary(now, conn, &b)
                    }
                    Outgoing::Text(t) => {
                        let first = relay
                            .conns
                            .lock()
                            .unwrap()
                            .get_mut(&conn)
                            .map(|c| !std::mem::replace(&mut c.spoke, true))
                            .unwrap_or(false);
                        relay.close_silent(&room);
                        relay.texts.lock().unwrap().push((app, t.clone()));
                        let out = relay.relay.lock().unwrap().text(now, conn, &t);
                        if first && let Some(code) = relay.faults_of(&room).close_after_seat {
                            relay.route(out);
                            relay.break_conn(
                                conn,
                                Incoming::Closed {
                                    code: Some(code),
                                    no_pong: false,
                                },
                            );
                            continue;
                        }
                        out
                    }
                    Outgoing::Ping => Vec::new(),
                    Outgoing::Close { .. } => break,
                };
                relay.route(out);
            }
            if relay.conns.lock().unwrap().remove(&conn).is_some() {
                let out = relay.relay.lock().unwrap().closed(relay.now(), conn);
                relay.route(out);
            }
        });
        link
    }
}

/// A connector whose openings to some rooms hang (a resolver or a TLS
/// handshake that never answers): no `Opened`, no `Closed`, for `hang`.
pub struct HangingConnector {
    pub inner: Arc<dyn Connector>,
    pub rooms: Mutex<HashSet<String>>,
    pub hang: Duration,
    /// Openings in progress now, and the most at once (one at a time: the spacer).
    pub opening: Arc<Mutex<(usize, usize)>>,
    /// How long each opening took to answer.
    pub delay: Duration,
}

impl Connector for HangingConnector {
    fn connect(&self, url: &str) -> Link {
        let room = url.rsplit('/').next().unwrap_or_default().to_owned();
        let hang = self.rooms.lock().unwrap().contains(&room);
        let (link, ends) = Link::pair();
        let LinkEnds { mut out, incoming } = ends;
        let inner = self.inner.clone();
        let url = url.to_owned();
        let opening = self.opening.clone();
        let (wait, delay) = (self.hang, self.delay);
        {
            let mut o = opening.lock().unwrap();
            o.0 += 1;
            o.1 = o.1.max(o.0);
        }
        tokio::spawn(async move {
            if hang {
                tokio::time::sleep(wait).await;
                opening.lock().unwrap().0 -= 1;
                let _ = incoming
                    .send(Incoming::Closed {
                        code: None,
                        no_pong: false,
                    })
                    .await;
                return;
            }
            tokio::time::sleep(delay).await;
            opening.lock().unwrap().0 -= 1;
            let mut real = inner.connect(&url);
            loop {
                tokio::select! {
                    m = real.rx.recv() => {
                        let Some(m) = m else { break };
                        if incoming.send(m).await.is_err() {
                            break;
                        }
                    }
                    o = out.recv() => match o {
                        Some(o) => { let _ = real.tx.try_send(o); }
                        None => break,
                    },
                }
            }
        });
        link
    }
}

// ---------------------------------------------------------------------------
// A disk that is slow, fails or panics for one game
// ---------------------------------------------------------------------------

/// The real files, with faults for chosen games (tests).
#[derive(Default)]
pub struct TestDisk {
    /// Each save of these games takes this long (a slow disk).
    pub slow: Mutex<HashMap<GameId, Duration>>,
    /// The next save of these games takes this long (once each: a stall).
    pub stall_next: Mutex<HashMap<GameId, Duration>>,
    /// Saves of these games fail (a full disk, an fsync error).
    pub failing: Mutex<HashSet<GameId>>,
    /// The next save of these games panics (once each).
    pub panic_next: Mutex<HashSet<GameId>>,
    /// Saves made, per game.
    pub saves: Mutex<HashMap<GameId, usize>>,
    /// Each load of these games takes this long (a slow disk).
    pub slow_load: Mutex<HashMap<GameId, Duration>>,
    /// The next load of these games reads the file, then takes this long to
    /// answer (what it answers is the file as it was when read).
    pub stall_after_load_next: Mutex<HashMap<GameId, Duration>>,
    /// Loads of these games answer "no file" (whatever is on disk).
    pub hidden: Mutex<HashSet<GameId>>,
    /// Taking the app-wide lock takes this long.
    pub slow_lock: Mutex<Option<Duration>>,
}

impl super::runner::Disk for TestDisk {
    fn save(
        &self,
        data_dir: &std::path::Path,
        file: &super::saved::GameFile,
    ) -> Result<(), super::saved::SavedError> {
        let id = &file.id;
        // Read first: the lock must not be held while this game's disk is slow.
        let slow = self.slow.lock().unwrap().get(id).copied();
        let stall = self.stall_next.lock().unwrap().remove(id);
        if let Some(d) = slow.or(stall) {
            std::thread::sleep(d);
        }
        if self.panic_next.lock().unwrap().remove(id) {
            panic!("test: a panic while saving a game");
        }
        if self.failing.lock().unwrap().contains(id) {
            return Err(super::saved::SavedError::Io(std::io::Error::other(
                "test: the disk is full",
            )));
        }
        *self.saves.lock().unwrap().entry(id.clone()).or_default() += 1;
        super::saved::save_game(data_dir, file)
    }
    fn delete(
        &self,
        data_dir: &std::path::Path,
        id: &GameId,
    ) -> Result<(), super::saved::SavedError> {
        super::saved::delete_game(data_dir, id)
    }
    fn load(
        &self,
        data_dir: &std::path::Path,
        id: &GameId,
    ) -> Result<Option<super::saved::GameFile>, super::saved::SavedError> {
        let slow = self.slow_load.lock().unwrap().get(id).copied();
        if let Some(d) = slow {
            std::thread::sleep(d);
        }
        if self.hidden.lock().unwrap().contains(id) {
            return Ok(None);
        }
        let read = super::saved::load_game(data_dir, id);
        let stall = self.stall_after_load_next.lock().unwrap().remove(id);
        if let Some(d) = stall {
            std::thread::sleep(d);
        }
        read
    }
    fn lock(
        &self,
        data_dir: &std::path::Path,
    ) -> Result<Option<super::saved::AppLock>, super::saved::SavedError> {
        let slow = *self.slow_lock.lock().unwrap();
        if let Some(d) = slow {
            std::thread::sleep(d);
        }
        super::saved::lock(data_dir)
    }
}

/// An app's disk, timed: how long its slowest save took (the real time, also
/// under paused time).
pub struct TimedDisk {
    inner: Arc<dyn super::runner::Disk>,
    slowest: Mutex<Duration>,
    /// When each save still being written began.
    running: Mutex<Vec<std::time::Instant>>,
}

impl TimedDisk {
    pub fn new(inner: Arc<dyn super::runner::Disk>) -> TimedDisk {
        TimedDisk {
            inner,
            slowest: Mutex::default(),
            running: Mutex::default(),
        }
    }

    /// The slowest save so far, a save still being written included.
    pub fn slowest_save(&self) -> Duration {
        let now = std::time::Instant::now();
        let running = self.running.lock().unwrap().iter().map(|s| now - *s).max();
        (*self.slowest.lock().unwrap()).max(running.unwrap_or_default())
    }
}

/// A save being written: off the running list when it ends, a panic too.
struct Running<'a>(&'a Mutex<Vec<std::time::Instant>>, std::time::Instant);

impl Drop for Running<'_> {
    fn drop(&mut self) {
        let mut running = self.0.lock().unwrap();
        if let Some(i) = running.iter().position(|s| *s == self.1) {
            running.swap_remove(i);
        }
    }
}

impl super::runner::Disk for TimedDisk {
    fn save(
        &self,
        data_dir: &std::path::Path,
        file: &super::saved::GameFile,
    ) -> Result<(), super::saved::SavedError> {
        let start = std::time::Instant::now();
        self.running.lock().unwrap().push(start);
        let _running = Running(&self.running, start);
        let saved = self.inner.save(data_dir, file);
        let mut slowest = self.slowest.lock().unwrap();
        *slowest = (*slowest).max(start.elapsed());
        saved
    }
    fn delete(
        &self,
        data_dir: &std::path::Path,
        id: &GameId,
    ) -> Result<(), super::saved::SavedError> {
        self.inner.delete(data_dir, id)
    }
    fn load(
        &self,
        data_dir: &std::path::Path,
        id: &GameId,
    ) -> Result<Option<super::saved::GameFile>, super::saved::SavedError> {
        self.inner.load(data_dir, id)
    }
    fn lock(
        &self,
        data_dir: &std::path::Path,
    ) -> Result<Option<super::saved::AppLock>, super::saved::SavedError> {
        self.inner.lock(data_dir)
    }
}

/// A data folder for a test app: in memory where the system has one
/// (saves flush to disk; there that costs nothing), else the temp folder.
pub fn data_folder() -> tempfile::TempDir {
    // path-ok: Linux's in-memory folder, only used when it is there
    let shm = std::path::Path::new("/dev/shm");
    if shm.is_dir()
        && let Ok(dir) = tempfile::tempdir_in(shm)
    {
        return dir;
    }
    tempfile::tempdir().unwrap()
}

// ---------------------------------------------------------------------------
// An app
// ---------------------------------------------------------------------------

/// A real relay's address, a connector to it, and real voice channels (the live test).
pub type Live = (String, Arc<dyn Connector>, Arc<dyn CallMedia>);

pub struct App {
    pub online: Online,
    pub dir: tempfile::TempDir,
    /// The events of every game of this app, as the window gets them.
    pub all: Arc<Mutex<Vec<GameEvent>>>,
    /// The events of every game, without their ids (one-game tests).
    pub events: Arc<Mutex<Vec<OnlineEvent>>>,
    pub reports: Arc<Mutex<Vec<Problem>>>,
    pub relay: Arc<MemoryRelay>,
    pub index: usize,
    pub media: Arc<FakeMedia>,
    /// The live test: a real relay (its address and connector) and real voice channels.
    pub live: Option<Live>,
    /// The microphone and speaker "saved in the settings".
    pub devices: Arc<Mutex<(Option<String>, Option<String>)>>,
    /// This player's name in the settings, as a game's task reads it when it starts.
    pub name: Arc<Mutex<Option<String>>>,
    /// The game the one-game helpers act on (the last one started).
    pub game: Mutex<Option<GameId>>,
    pub connector: Option<Arc<dyn Connector>>,
    pub version: String,
    /// The disk the manager was given, timed.
    pub disk: Arc<TimedDisk>,
}

/// A manager whose games' timing and codes come from fixed seeds (so two
/// runs of a test play the same story) and whose clock is Tokio's.
pub fn seeded_config(app: usize) -> Config {
    let seeds = Arc::new(Mutex::new(1000 * (app as u64 + 1)));
    let codes = Arc::new(Mutex::new(0u32));
    let ids = Arc::new(Mutex::new(0u8));
    let start = Instant::now();
    Config {
        seeds: Arc::new(move || {
            let mut s = seeds.lock().unwrap();
            *s += 1;
            *s
        }),
        codes: Arc::new(move || {
            let mut n = codes.lock().unwrap();
            *n += 1;
            // Rooms 100·app + n: never the same room for two apps' games.
            GameCode::new(1_000 * (app as u32 + 1) + *n, 4_242 + *n).unwrap()
        }),
        ids: Arc::new(move || {
            let mut n = ids.lock().unwrap();
            *n += 1;
            let mut b = [0u8; 16];
            b[0] = app as u8 + 1;
            b[15] = *n;
            GameId::from_bytes(b)
        }),
        wall: Arc::new(move || 1_765_400_000_000 + start.elapsed().as_millis() as i64),
        ..Config::default()
    }
}

impl App {
    pub fn new(relay: &Arc<MemoryRelay>, index: usize) -> App {
        App::with_config(relay, index, Config::default())
    }

    pub fn with_config(relay: &Arc<MemoryRelay>, index: usize, mut config: Config) -> App {
        let disk = Arc::new(TimedDisk::new(config.disk.clone()));
        config.disk = disk.clone();
        App {
            online: Online::with_config(config),
            disk,
            dir: data_folder(),
            all: Arc::default(),
            events: Arc::default(),
            reports: Arc::default(),
            relay: relay.clone(),
            index,
            media: Arc::default(),
            live: None,
            devices: Arc::default(),
            name: Arc::default(),
            game: Mutex::new(None),
            connector: None,
            version: "0.8.0".into(),
        }
    }

    /// The same data folder, as the app started again: the old copy's games
    /// stop (they stay saved), and the new copy starts once the old one let
    /// go of online play (as when a process ends).
    pub async fn restarted(self, config: Config) -> App {
        let App {
            online,
            dir,
            relay,
            index,
            version,
            ..
        } = self;
        drop(online);
        within("the old copy lets go", 10_000, async {
            loop {
                if super::saved::lock(dir.path()).unwrap().is_some() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await;
        App {
            dir,
            version,
            ..App::with_config(&relay, index, config)
        }
    }

    /// Back to game `id` (it reconnected by itself at start): its events
    /// come to this app's window from now on.
    pub async fn resume(&self, id: &GameId) -> Result<(), String> {
        self.online.resume(self.env(), self.sink(), id).await?;
        *self.game.lock().unwrap() = Some(id.clone());
        Ok(())
    }

    pub fn env(&self) -> Env {
        let reports = self.reports.clone();
        let (relay_base, connector, media): (String, Arc<dyn Connector>, Arc<dyn CallMedia>) =
            match &self.live {
                Some((base, connector, media)) => (base.clone(), connector.clone(), media.clone()),
                None => (
                    "ws://127.0.0.1:1".into(),
                    self.connector.clone().unwrap_or_else(|| {
                        Arc::new(MemoryConnector(self.relay.clone(), self.index))
                    }),
                    self.media.clone(),
                ),
            };
        Env {
            data_dir: self.dir.path().to_path_buf(),
            version: self.version.clone(),
            relay_base,
            connector,
            report: Arc::new(move |p, _| reports.lock().unwrap().push(p)),
            media,
            devices: {
                let devices = self.devices.clone();
                Arc::new(move || devices.lock().unwrap().clone())
            },
            name: {
                let name = self.name.clone();
                Arc::new(move || name.lock().unwrap().clone())
            },
        }
    }

    /// The window's Channel for a game: every event recorded.
    pub fn sink(&self) -> super::runner::EventSink {
        let (all, events) = (self.all.clone(), self.events.clone());
        Arc::new(move |e: GameEvent| {
            events.lock().unwrap().push(e.event.clone());
            all.lock().unwrap().push(e);
        })
    }

    pub async fn create(&self, setup: OnlineSetup) -> Result<GameId, String> {
        let id = self
            .online
            .create(self.env(), self.sink(), setup, None)
            .await?;
        *self.game.lock().unwrap() = Some(id.clone());
        Ok(id)
    }

    pub async fn join(&self, code: GameCode) -> Result<GameId, String> {
        let id = self
            .online
            .join(self.env(), self.sink(), code, None)
            .await?;
        *self.game.lock().unwrap() = Some(id.clone());
        Ok(id)
    }

    pub fn id(&self) -> GameId {
        self.game
            .lock()
            .unwrap()
            .clone()
            .expect("a game was started")
    }

    pub async fn send(
        &self,
        m: super::message::OnlineMessage,
    ) -> Result<super::events::SentMessage, String> {
        self.online.send(&self.id(), m).await
    }

    pub async fn accept(&self) -> Result<(), String> {
        self.online.accept(&self.id()).await
    }

    pub async fn leave(&self) -> Result<(), String> {
        self.online.leave(self.env(), &self.id()).await
    }

    pub async fn diagnostics(&self) -> String {
        self.online.diagnostics(&self.env(), &self.id()).await
    }

    pub async fn test_log(&self) -> Result<serde_json::Value, String> {
        self.online.test_log(&self.id()).await
    }

    pub async fn call(&self, action: super::call::CallAction) -> Result<(), String> {
        self.online.call(&self.id(), action).await
    }

    pub async fn chat(&self, action: super::chat::ChatAction) -> Result<(), String> {
        self.online.chat(&self.id(), action).await
    }

    /// The events of game `id`, without the id.
    pub fn events_of(&self, id: &GameId) -> Vec<OnlineEvent> {
        self.all
            .lock()
            .unwrap()
            .iter()
            .filter(|e| &e.game == id)
            .map(|e| e.event.clone())
            .collect()
    }

    pub async fn wait_for(&self, what: &str, f: impl Fn(&[OnlineEvent]) -> bool) {
        self.wait_long(what, WAIT_MS, f).await;
    }

    pub async fn wait_long(&self, what: &str, ms: u64, f: impl Fn(&[OnlineEvent]) -> bool) {
        for _ in 0..ms / 10 {
            if f(&self.events.lock().unwrap()) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!(
            "app {} never saw {what} (its slowest save took {:?}): {:?}",
            self.index,
            self.disk.slowest_save(),
            self.events.lock().unwrap()
        );
    }

    /// Waits until game `id`'s events say `f`.
    pub async fn wait_game(
        &self,
        id: &GameId,
        what: &str,
        ms: u64,
        f: impl Fn(&[OnlineEvent]) -> bool,
    ) {
        if !self.saw_game(id, ms, f).await {
            panic!(
                "app {} game {id:?} never saw {what} (its slowest save took {:?}): {:?}",
                self.index,
                self.disk.slowest_save(),
                self.events_of(id)
            );
        }
    }

    /// Whether game `id`'s events say `f` within `ms`.
    pub async fn saw_game(&self, id: &GameId, ms: u64, f: impl Fn(&[OnlineEvent]) -> bool) -> bool {
        for _ in 0..ms / 10 {
            if f(&self.events_of(id)) {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        false
    }

    pub fn last_log(&self, game: u32) -> Vec<super::events::OnlineLogEntry> {
        last_log_in(&self.events.lock().unwrap(), game)
    }
}

pub fn last_log_in(events: &[OnlineEvent], game: u32) -> Vec<super::events::OnlineLogEntry> {
    events
        .iter()
        .rev()
        .find_map(|e| match e {
            OnlineEvent::Log {
                game: g, entries, ..
            } if *g == game => Some(entries.clone()),
            _ => None,
        })
        .unwrap_or_default()
}

pub fn setup() -> OnlineSetup {
    OnlineSetup {
        time_control: TimeControl {
            minutes: 3,
            increment: 2,
        },
        color: ColorChoice::White,
    }
}

pub fn code_of(events: &[OnlineEvent]) -> Option<GameCode> {
    events.iter().rev().find_map(|e| match e {
        OnlineEvent::Waiting { code, .. } => GameCode::parse(code).ok(),
        _ => None,
    })
}

/// A game between `a` (creates) and `b` (joins), started; its ids on both.
pub async fn start_game(a: &App, b: &App) -> (GameId, GameId) {
    let ia = a.create(setup()).await.unwrap();
    let mut code = None;
    for _ in 0..WAIT_MS / 10 {
        code = code_of(&a.events_of(&ia));
        if code.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let code = code.expect("a code");
    let ib = b.join(code).await.unwrap();
    // Each side saves before it says anything: either side's disk can hold the start up.
    let saves = || {
        format!(
            "slowest saves: A {:?}, B {:?}",
            a.disk.slowest_save(),
            b.disk.slowest_save()
        )
    };
    let invited = |e: &[OnlineEvent]| {
        e.iter()
            .any(|e| matches!(e, OnlineEvent::Invitation { .. }))
    };
    if !b.saw_game(&ib, WAIT_MS, invited).await {
        panic!(
            "B never saw the invitation ({}): {:?}",
            saves(),
            b.events_of(&ib)
        );
    }
    b.online.accept(&ib).await.unwrap();
    for (app, id) in [(a, &ia), (b, &ib)] {
        let started =
            |e: &[OnlineEvent]| e.iter().any(|e| matches!(e, OnlineEvent::Started { .. }));
        if !app.saw_game(id, WAIT_MS, started).await {
            panic!(
                "app {} never saw the start ({}): {:?}",
                app.index,
                saves(),
                app.events_of(id)
            );
        }
    }
    (ia, ib)
}

/// A connector whose openings fail at once (no `Opened`: the network is
/// gone, Wi-Fi to hotspot, a laptop waking) until `down_until` (relay ms),
/// then connect through `inner`.
pub struct FailingConnector {
    pub inner: Arc<dyn Connector>,
    pub relay: Arc<MemoryRelay>,
    pub down_until: Mutex<u64>,
    /// Every opening asked for: (relay ms, failed).
    pub tries: Mutex<Vec<(u64, bool)>>,
}

impl Connector for FailingConnector {
    fn connect(&self, url: &str) -> Link {
        let now = self.relay.now();
        let down = now < *self.down_until.lock().unwrap();
        self.tries.lock().unwrap().push((now, down));
        if !down {
            return self.inner.connect(url);
        }
        let (link, ends) = Link::pair();
        let _ = ends.incoming.try_send(Incoming::Closed {
            code: None,
            no_pong: false,
        });
        drop(ends.out);
        link
    }
}

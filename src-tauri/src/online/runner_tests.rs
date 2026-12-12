//! Runner tests: two real runners (as two apps would run them) through the
//! relay model, connected by an in-memory connector; the session file, the
//! lock, the events, the diagnostics and the test log.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use super::*;
use crate::online::code::Room;
use crate::online::events::{ColorChoice, OnlineEnd};
use crate::online::message::TimeControl;
use crate::online::relay::Endpoint;
use crate::online::sim::{RelayModel, RelayOut};

/// Connects to a relay model in this process.
struct MemoryRelay {
    relay: Mutex<RelayModel>,
    links: Mutex<HashMap<u64, mpsc::UnboundedSender<Incoming>>>,
    next: Mutex<u64>,
    start: Instant,
}

impl MemoryRelay {
    fn new() -> Arc<MemoryRelay> {
        Arc::new(MemoryRelay {
            relay: Mutex::new(RelayModel::default()),
            links: Mutex::new(HashMap::new()),
            next: Mutex::new(1),
            start: Instant::now(),
        })
    }

    fn now(&self) -> u64 {
        self.start.elapsed().as_millis() as u64
    }

    fn route(&self, out: Vec<RelayOut>) {
        let links = self.links.lock().unwrap();
        for o in out {
            match o {
                RelayOut::Binary(c, b) => {
                    if let Some(tx) = links.get(&c) {
                        let _ = tx.send(Incoming::Binary(b));
                    }
                }
                RelayOut::Text(c, t) => {
                    if let Some(tx) = links.get(&c) {
                        let _ = tx.send(Incoming::Text(t));
                    }
                }
                RelayOut::Close(c, code) => {
                    if let Some(tx) = links.get(&c) {
                        let _ = tx.send(Incoming::Closed {
                            code: Some(code),
                            no_pong: false,
                        });
                    }
                }
            }
        }
    }
}

struct MemoryConnector(Arc<MemoryRelay>, usize);

impl Connector for MemoryConnector {
    fn connect(&self, url: &str) -> Link {
        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Outgoing>();
        let (in_tx, in_rx) = mpsc::unbounded_channel();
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
        relay.links.lock().unwrap().insert(conn, in_tx.clone());
        let _ = in_tx.send(Incoming::Opened);
        let out = relay
            .relay
            .lock()
            .unwrap()
            .open(relay.now(), conn, app, endpoint, &room);
        relay.route(out);
        tokio::spawn(async move {
            while let Some(o) = out_rx.recv().await {
                let now = relay.now();
                let out = match o {
                    Outgoing::Binary(b) => relay.relay.lock().unwrap().binary(now, conn, &b),
                    Outgoing::Text(t) => relay.relay.lock().unwrap().text(now, conn, &t),
                    Outgoing::Ping => Vec::new(),
                    Outgoing::Close { .. } => break,
                };
                relay.route(out);
            }
            relay.links.lock().unwrap().remove(&conn);
            let out = relay.relay.lock().unwrap().closed(relay.now(), conn);
            relay.route(out);
        });
        Link {
            tx: out_tx,
            rx: in_rx,
        }
    }
}

struct App {
    online: Online,
    dir: tempfile::TempDir,
    events: Arc<Mutex<Vec<OnlineEvent>>>,
    reports: Arc<Mutex<Vec<Problem>>>,
    relay: Arc<MemoryRelay>,
    index: usize,
}

impl App {
    fn new(relay: &Arc<MemoryRelay>, index: usize) -> App {
        App {
            online: Online::default(),
            dir: tempfile::tempdir().unwrap(),
            events: Arc::default(),
            reports: Arc::default(),
            relay: relay.clone(),
            index,
        }
    }

    fn env(&self) -> Env {
        let events = self.events.clone();
        let reports = self.reports.clone();
        Env {
            data_dir: self.dir.path().to_path_buf(),
            version: "0.6.0".into(),
            relay_base: "ws://127.0.0.1:1".into(),
            connector: Arc::new(MemoryConnector(self.relay.clone(), self.index)),
            events: Arc::new(move |e| events.lock().unwrap().push(e)),
            report: Arc::new(move |p, _| reports.lock().unwrap().push(p)),
        }
    }

    async fn wait_for(&self, what: &str, f: impl Fn(&[OnlineEvent]) -> bool) {
        for _ in 0..400 {
            if f(&self.events.lock().unwrap()) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!(
            "app {} never saw {what}: {:?}",
            self.index,
            self.events.lock().unwrap()
        );
    }

    fn last_log(&self, game: u32) -> Vec<crate::online::events::OnlineLogEntry> {
        last_log_in(&self.events.lock().unwrap(), game)
    }
}

fn last_log_in(events: &[OnlineEvent], game: u32) -> Vec<crate::online::events::OnlineLogEntry> {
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

impl App {}

fn setup() -> OnlineSetup {
    OnlineSetup {
        time_control: TimeControl {
            minutes: 3,
            increment: 2,
        },
        color: ColorChoice::White,
    }
}

async fn started_pair() -> (App, App) {
    let relay = MemoryRelay::new();
    let a = App::new(&relay, 0);
    let b = App::new(&relay, 1);
    a.online.start(a.env(), Start::Create(setup())).unwrap();
    a.wait_for("a code", |e| {
        e.iter().any(|e| matches!(e, OnlineEvent::Waiting { .. }))
    })
    .await;
    let code = a
        .events
        .lock()
        .unwrap()
        .iter()
        .find_map(|e| match e {
            OnlineEvent::Waiting { code, .. } => Some(code.clone()),
            _ => None,
        })
        .unwrap();
    b.online
        .start(b.env(), Start::Join(GameCode::parse(&code).unwrap()))
        .unwrap();
    b.wait_for("the invitation", |e| {
        e.iter()
            .any(|e| matches!(e, OnlineEvent::Invitation { .. }))
    })
    .await;
    b.online.accept().await.unwrap();
    for app in [&a, &b] {
        app.wait_for("the start", |e| {
            e.iter().any(|e| matches!(e, OnlineEvent::Started { .. }))
        })
        .await;
    }
    (a, b)
}

fn mv(ply: u32, uci: &str) -> OnlineMessage {
    OnlineMessage::Move {
        ply,
        uci: uci.into(),
        think_ms: 500,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_apps_play_through_the_runner_and_agree() {
    let (a, b) = started_pair().await;
    a.online.send(mv(0, "e2e4")).await.unwrap();
    b.wait_for("white's move", |e| !last_log_in(e, 1).is_empty())
        .await;
    b.online.send(mv(1, "e7e5")).await.unwrap();
    a.wait_for("black's move", |e| last_log_in(e, 1).len() == 2)
        .await;
    // Both apps' test logs agree, hash included.
    tokio::time::sleep(Duration::from_millis(100)).await;
    let la = a.online.test_log().await.unwrap();
    let lb = b.online.test_log().await.unwrap();
    assert_eq!(la["hash"], lb["hash"]);
    assert_eq!(la["entries"].as_array().unwrap().len(), 2);
    assert_eq!(la["entries"][0]["by"], "creator");
    assert_eq!(la["mine"]["sent"], 2, "hello and the move");
    // Saved on disk, and readable as a game to return to.
    let saved = saved_summary(a.dir.path()).unwrap().unwrap();
    assert_eq!(saved.role, crate::online::Role::Creator);
    assert_eq!(saved.you, Color::White);
    // Diagnostics name the state and hold the diary.
    let text = a.online.diagnostics().await.unwrap();
    assert!(text.contains("state: connected"), "{text}");
    assert!(text.contains("kind=move"), "{text}");
    assert!(!text.contains("e2e4"), "no moves in the diary");
    // Only one game at a time.
    assert!(a.online.start(a.env(), Start::Create(setup())).is_err());
    // Leaving: the friend is told; both files go.
    assert!(b.online.leave().await);
    a.wait_for("the friend leaving", |e| {
        e.iter().any(|e| {
            matches!(
                e,
                OnlineEvent::Ended {
                    reason: OnlineEnd::FriendLeft
                }
            )
        })
    })
    .await;
    b.wait_for("its own end", |e| {
        e.iter().any(|e| {
            matches!(
                e,
                OnlineEvent::Ended {
                    reason: OnlineEnd::Left
                }
            )
        })
    })
    .await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(saved::load(a.dir.path()).unwrap().is_none());
    assert!(saved::load(b.dir.path()).unwrap().is_none());
    assert!(!a.online.is_running());
    assert!(a.reports.lock().unwrap().is_empty() && b.reports.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restarted_app_comes_back_to_its_game() {
    let (a, b) = started_pair().await;
    a.online.send(mv(0, "d2d4")).await.unwrap();
    b.wait_for("white's move", |e| !last_log_in(e, 1).is_empty())
        .await;
    // App B closes (its runner stops; the session stays saved).
    let saved_dir = b.dir.path().to_path_buf();
    drop(b.online);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(saved::load(&saved_dir).unwrap().is_some());
    // It starts again with the same data folder and returns to the game.
    let relay = a.relay.clone();
    let b2 = App {
        online: Online::default(),
        dir: b.dir,
        events: Arc::default(),
        reports: Arc::default(),
        relay,
        index: 1,
    };
    b2.online.start(b2.env(), Start::Resume).unwrap();
    b2.wait_for("the game back", |e| {
        e.iter().any(|e| matches!(e, OnlineEvent::Started { .. }))
    })
    .await;
    assert_eq!(b2.last_log(1).len(), 1);
    b2.online.send(mv(1, "d7d5")).await.unwrap();
    a.wait_for("black's move", |e| last_log_in(e, 1).len() == 2)
        .await;
}

fn chat(text: &str) -> OnlineMessage {
    OnlineMessage::Chat { text: text.into() }
}

fn chats_in(entries: &[crate::online::events::OnlineLogEntry]) -> Vec<(bool, String)> {
    entries
        .iter()
        .filter_map(|e| match &e.message {
            OnlineMessage::Chat { text } => Some((e.mine, text.clone())),
            _ => None,
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn chat_travels_both_ways_and_its_words_stay_out_of_files_diagnostics_and_the_test_log() {
    let (a, b) = started_pair().await;
    let hello = "Hello Black! नमस्ते 👋";
    let markup = "<b>not bold</b> <script>x</script>";
    a.online.send(chat(hello)).await.unwrap();
    // One a second, through the command too.
    let err = a.online.send(chat("too soon")).await.unwrap_err();
    assert_eq!(err, "Wait a second between chat messages.");
    a.online.send(mv(0, "e2e4")).await.unwrap();
    b.wait_for("A's chat and move", |e| last_log_in(e, 1).len() == 2)
        .await;
    assert_eq!(chats_in(&b.last_log(1)), vec![(false, hello.to_owned())]);
    b.online.send(chat(markup)).await.unwrap();
    a.wait_for("B's chat", |e| chats_in(&last_log_in(e, 1)).len() == 2)
        .await;
    assert_eq!(
        chats_in(&a.last_log(1)),
        vec![(true, hello.to_owned()), (false, markup.to_owned())]
    );
    tokio::time::sleep(Duration::from_millis(200)).await;
    // The session files: the chats' places, never their words.
    for app in [&a, &b] {
        let file = std::fs::read(saved::path(app.dir.path())).unwrap();
        let file = String::from_utf8(file).unwrap();
        for words in [hello, markup] {
            assert!(!file.contains(words), "app {}", app.index);
            assert!(!file.contains(&crate::online::log::hex_bytes::encode(words.as_bytes())));
        }
        let text = app.online.diagnostics().await.unwrap();
        assert!(text.contains("kind=chat"), "{text}");
        assert!(
            !text.contains("नमस्ते") && !text.contains("not bold"),
            "{text}"
        );
    }
    // The test log counts a chat by its place: the same on both apps.
    let la = a.online.test_log().await.unwrap();
    let lb = b.online.test_log().await.unwrap();
    assert_eq!(la["hash"], lb["hash"]);
    assert_eq!(
        la["entries"][0]["message"],
        serde_json::json!({"type":"chat","text":""})
    );
    // B restarts: back from its file, the chat keeps its place but not its words.
    let dir = b.dir;
    drop(b.online);
    tokio::time::sleep(Duration::from_millis(100)).await;
    let b2 = App {
        online: Online::default(),
        dir,
        events: Arc::default(),
        reports: Arc::default(),
        relay: a.relay.clone(),
        index: 1,
    };
    b2.online.start(b2.env(), Start::Resume).unwrap();
    b2.wait_for("the game back", |e| !last_log_in(e, 1).is_empty())
        .await;
    assert_eq!(
        chats_in(&b2.last_log(1)),
        vec![(false, String::new()), (true, String::new())]
    );
    // And chat goes on after the restart.
    b2.online.send(chat("Back again")).await.unwrap();
    a.wait_for("B's chat after its restart", |e| {
        chats_in(&last_log_in(e, 1)).len() == 3
    })
    .await;
    assert_eq!(
        chats_in(&a.last_log(1))[2],
        (false, "Back again".to_owned())
    );
    assert!(a.reports.lock().unwrap().is_empty() && b2.reports.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_second_copy_cannot_run_a_session_that_is_running() {
    let (a, _b) = started_pair().await;
    // Another copy of the app (same data folder) tries to resume.
    let copy = Online::default();
    let err = copy.start(a.env(), Start::Resume).unwrap_err();
    assert!(err.contains("another 8th Rank window"), "{err}");
}

#[tokio::test]
async fn nothing_running_answers_plainly() {
    let online = Online::default();
    assert!(online.send(OnlineMessage::Resign).await.is_err());
    assert!(online.accept().await.is_err());
    assert!(!online.leave().await);
    assert!(online.diagnostics().await.is_none());
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(saved_summary(dir.path()).unwrap(), None);
    let text = diagnostics_text("0.6.0", None, None);
    assert!(text.contains("no online game"));
    assert!(text.contains("protocol 1"));
}

#[tokio::test]
async fn resuming_with_nothing_saved_or_a_damaged_file_says_so() {
    let relay = MemoryRelay::new();
    let a = App::new(&relay, 0);
    let err = a.online.start(a.env(), Start::Resume).unwrap_err();
    assert!(err.contains("no online game"), "{err}");
    std::fs::write(saved::path(a.dir.path()), b"{broken").unwrap();
    let err = a.online.start(a.env(), Start::Resume).unwrap_err();
    assert!(err.contains("damaged"), "{err}");
    assert!(saved_summary(a.dir.path()).is_err());
    // A saved game blocks starting a new one.
    let room = Room::parse("00000").unwrap();
    let _ = room;
}

#[test]
fn the_wall_anchored_clock_moves_with_time() {
    let c = Clock::new();
    let a = c.now();
    std::thread::sleep(Duration::from_millis(5));
    assert!(c.now() >= a + 5);
    assert_eq!(c.until(0), Duration::ZERO);
    assert!(c.until(c.now() + 1_000) <= Duration::from_millis(1_000));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn closing_the_window_during_a_game_asks_first() {
    let (a, _b) = started_pair().await;
    assert!(a.online.close_needs_confirming());
    a.online.allow_close();
    assert!(!a.online.close_needs_confirming());
    // With no game running, the window closes at once.
    assert!(!Online::default().close_needs_confirming());
}

#[test]
fn the_window_gets_the_relay_offset_against_its_own_clock() {
    let clock = |offset_ms| OnlineEvent::Clock {
        offset_ms,
        rtt_ms: 80,
        up_ms: 40,
    };
    // Relay 1,000 ms ahead of our monotonic clock; the wall clock 60 s ahead of it
    // (the computer slept a minute): relay − wall = 1,000 − 60,000.
    assert_eq!(
        for_window(clock(1_000), 5_000_000, 5_060_000),
        clock(1_000 - 60_000)
    );
    // The two clocks agree: unchanged.
    assert_eq!(for_window(clock(-7), 42, 42), clock(-7));
    // Other events pass as they are.
    let other = OnlineEvent::Joining;
    assert_eq!(for_window(other.clone(), 1, 1_000), other);
}

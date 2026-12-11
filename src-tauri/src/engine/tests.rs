//! Engine session tests: a scripted fake engine (Node.js) for every edge case,
//! plus the real bundled Stockfish.

use super::*;
use std::path::PathBuf;
use tokio::sync::mpsc;
use tokio::time::timeout;

const WAIT: Duration = Duration::from_secs(10);

struct Harness {
    sessions: EngineSessions,
    rx: mpsc::UnboundedReceiver<EngineEvent>,
    id: u32,
}

impl Harness {
    async fn next(&mut self) -> EngineEvent {
        timeout(WAIT, self.rx.recv())
            .await
            .expect("timed out waiting for an engine event")
            .expect("event channel closed")
    }

    /// Collects stdout lines until one equals `last` (inclusive).
    async fn lines_until(&mut self, last: &str) -> Vec<String> {
        let mut lines = vec![];
        loop {
            match self.next().await {
                EngineEvent::Line { line } => {
                    let done = line == last;
                    lines.push(line);
                    if done {
                        return lines;
                    }
                }
                EngineEvent::Stderr { .. } => {}
                EngineEvent::Exited { code } => {
                    panic!("engine exited ({code:?}) before {last:?}; got {lines:?}")
                }
            }
        }
    }

    /// The first stdout line that starts with `prefix`.
    async fn lines_until_prefix(&mut self, prefix: &str) -> String {
        loop {
            match self.next().await {
                EngineEvent::Line { line } if line.starts_with(prefix) => return line,
                EngineEvent::Exited { code } => {
                    panic!("engine exited ({code:?}) before a line starting {prefix:?}")
                }
                _ => {}
            }
        }
    }

    /// Skips output until the process exits; returns its exit code.
    async fn exit_code(&mut self) -> Option<i32> {
        loop {
            if let EngineEvent::Exited { code } = self.next().await {
                return code;
            }
        }
    }
}

fn find_in_path(program: &str) -> Option<PathBuf> {
    let exe = format!("{program}{}", std::env::consts::EXE_SUFFIX);
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|dir| dir.join(&exe))
        .find(|p| p.is_file())
}

fn fake_engine_script() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-engine.mjs")
}

fn start_program(program: &Path, args: &[&str]) -> Harness {
    let sessions = EngineSessions::new();
    let (tx, rx) = mpsc::unbounded_channel();
    let sink: EventSink = Arc::new(move |e| {
        let _ = tx.send(e);
    });
    let id = sessions
        .start(program, args, sink)
        .expect("engine should start");
    Harness { sessions, rx, id }
}

fn start_fake(mode: &str) -> Harness {
    let node = find_in_path("node").expect("Node.js is required for engine tests");
    let script = fake_engine_script();
    start_program(&node, &[script.to_str().unwrap(), mode])
}

#[tokio::test(flavor = "multi_thread")]
async fn handshake_lines_arrive_in_order() {
    let mut h = start_fake("normal");
    h.sessions.send(h.id, "uci").await.unwrap();
    assert_eq!(
        h.lines_until("uciok").await,
        [
            "id name Fake Engine",
            "id author Tests",
            "option name Hash type spin default 16 min 1 max 1024",
            "uciok"
        ]
    );
    h.sessions.send(h.id, "isready").await.unwrap();
    assert_eq!(h.lines_until("readyok").await, ["readyok"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn windows_line_endings_are_stripped() {
    let mut h = start_fake("crlf");
    h.sessions.send(h.id, "uci").await.unwrap();
    let lines = h.lines_until("uciok").await;
    assert!(lines.iter().all(|l| !l.contains('\r')), "{lines:?}");
    assert_eq!(lines.first().unwrap(), "id name Fake Engine");
}

#[tokio::test(flavor = "multi_thread")]
async fn output_split_across_writes_is_reassembled_into_whole_lines() {
    let mut h = start_fake("chunked");
    h.sessions.send(h.id, "uci").await.unwrap();
    assert_eq!(
        h.lines_until("uciok").await,
        ["id name Fake Engine", "id author Tests", "uciok"]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn stderr_is_delivered_separately() {
    let mut h = start_fake("stderr");
    match h.next().await {
        EngineEvent::Stderr { line } => assert_eq!(line, "warning: fake engine started"),
        other => panic!("expected stderr, got {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn every_line_is_delivered_before_the_exit_event() {
    let mut h = start_fake("normal");
    h.sessions.send(h.id, "burst").await.unwrap();
    let mut count = 0;
    loop {
        match h.next().await {
            EngineEvent::Line { .. } => count += 1,
            EngineEvent::Stderr { .. } => {}
            EngineEvent::Exited { code } => {
                assert_eq!(code, Some(0));
                break;
            }
        }
    }
    assert_eq!(count, 100);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_crash_is_reported_and_the_session_is_closed() {
    let mut h = start_fake("crash");
    h.sessions.send(h.id, "go").await.unwrap();
    assert_eq!(h.exit_code().await, Some(3));
    assert_eq!(h.sessions.running(), 0);
    assert!(matches!(
        h.sessions.send(h.id, "isready").await,
        Err(AppError::NotFound(_))
    ));
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_lets_a_well_behaved_engine_quit() {
    let mut h = start_fake("normal");
    h.sessions.stop(h.id, QUIT_GRACE).await.unwrap();
    assert_eq!(h.exit_code().await, Some(0));
    assert_eq!(h.sessions.running(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_kills_an_engine_that_ignores_quit() {
    let mut h = start_fake("ignore-quit");
    let started = std::time::Instant::now();
    h.sessions
        .stop(h.id, Duration::from_millis(200))
        .await
        .unwrap();
    let code = h.exit_code().await;
    assert_ne!(
        code,
        Some(0),
        "it never exits on its own, so it must have been killed"
    );
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(h.sessions.running(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_all_kills_every_engine_immediately() {
    let mut h = start_fake("ignore-quit");
    h.sessions.stop_all();
    h.exit_code().await;
    assert_eq!(h.sessions.running(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_all_and_wait_returns_once_every_engine_has_exited() {
    let mut h = start_fake("ignore-quit");
    let started = std::time::Instant::now();
    let alive =
        tokio::task::block_in_place(|| h.sessions.stop_all_and_wait(Duration::from_secs(10)));
    assert_eq!(alive, 0);
    assert!(started.elapsed() < Duration::from_secs(5));
    // The exit is still reported, and nothing is left to wait for.
    h.exit_code().await;
    assert_eq!(h.sessions.stop_all_and_wait(Duration::from_secs(1)), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_process_id_is_the_engines_own_while_it_runs() {
    let mut h = start_fake("normal");
    h.sessions.send(h.id, "pid").await.unwrap();
    let said = h.lines_until_prefix("pid ").await;
    let pid = h
        .sessions
        .pid(h.id)
        .expect("a running engine has a process id");
    assert_eq!(said, format!("pid {pid}"));
    assert_ne!(pid, std::process::id());
    assert_eq!(h.sessions.pid(h.id + 100), None);
    h.sessions.stop(h.id, QUIT_GRACE).await.unwrap();
    h.exit_code().await;
    assert_eq!(h.sessions.pid(h.id), None);
}

#[tokio::test(flavor = "multi_thread")]
async fn input_is_validated() {
    let h = start_fake("normal");
    for bad in ["uci\nquit", "isready\r", "a\r\nb"] {
        assert!(matches!(
            h.sessions.send(h.id, bad).await,
            Err(AppError::InvalidInput(_))
        ));
    }
    let too_long = "x".repeat(MAX_LINE_BYTES + 1);
    assert!(matches!(
        h.sessions.send(h.id, &too_long).await,
        Err(AppError::InvalidInput(_))
    ));
    assert!(matches!(
        h.sessions.send(h.id + 100, "uci").await,
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        h.sessions.stop(h.id + 100, QUIT_GRACE).await,
        Err(AppError::NotFound(_))
    ));
    h.sessions.stop_all();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_missing_program_is_an_engine_error() {
    let sessions = EngineSessions::new();
    let sink: EventSink = Arc::new(|_| {});
    let err = sessions
        .start(Path::new("/definitely/not/here/stockfish"), &[], sink)
        .unwrap_err();
    assert!(matches!(err, AppError::Engine(_)), "{err}");
    assert_eq!(sessions.running(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn session_ids_are_unique() {
    let a = start_fake("normal");
    let node = find_in_path("node").unwrap();
    let script = fake_engine_script();
    let sink: EventSink = Arc::new(|_| {});
    let b = a
        .sessions
        .start(&node, &[script.to_str().unwrap(), "normal"], sink)
        .unwrap();
    assert_ne!(a.id, b);
    assert_eq!(a.sessions.running(), 2);
    a.sessions.stop_all();
}

/// The real bundled engine. Required in CI (`pnpm fetch-engines` runs first);
/// skipped locally if it has not been downloaded yet.
fn bundled_stockfish() -> Option<PathBuf> {
    let exe = if cfg!(windows) { ".exe" } else { "" };
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(format!(
            "stockfish-{}{exe}",
            env!("EIGHTH_RANK_TARGET_TRIPLE")
        ));
    if path.is_file() {
        Some(path)
    } else if std::env::var_os("CI").is_some() {
        panic!(
            "{} is missing: CI must run `pnpm fetch-engines`",
            path.display()
        );
    } else {
        eprintln!(
            "skipping: {} not downloaded (run `pnpm fetch-engines`)",
            path.display()
        );
        None
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn real_stockfish_completes_the_handshake_and_finds_mate_in_one() {
    let Some(sf) = bundled_stockfish() else {
        return;
    };
    let mut h = start_program(&sf, &[]);

    h.sessions.send(h.id, "uci").await.unwrap();
    let handshake = h.lines_until("uciok").await;
    // Stockfish greets with a banner line before answering `uci`; the UCI
    // layer must ignore lines it does not understand.
    assert!(
        handshake[0].starts_with("Stockfish 19 by "),
        "{handshake:?}"
    );
    assert!(
        handshake.iter().any(|l| l == "id name Stockfish 19"),
        "{handshake:?}"
    );
    assert!(
        handshake
            .iter()
            .any(|l| l.starts_with("option name MultiPV type spin"))
    );

    h.sessions.send(h.id, "isready").await.unwrap();
    h.lines_until("readyok").await;

    h.sessions
        .send(h.id, "position fen 6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1")
        .await
        .unwrap();
    h.sessions.send(h.id, "go depth 8").await.unwrap();
    let mut best = None;
    while best.is_none() {
        if let EngineEvent::Line { line } = h.next().await {
            best = line.strip_prefix("bestmove ").map(str::to_owned);
        }
    }
    assert_eq!(best.unwrap().split(' ').next(), Some("d1d8"));

    h.sessions.stop(h.id, QUIT_GRACE).await.unwrap();
    assert_eq!(h.exit_code().await, Some(0));
}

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

/// An engine that no longer reads its input (hung): what is sent to it fills
/// the pipe, and writing `quit` then waits for ever. It is killed all the same.
#[tokio::test(flavor = "multi_thread")]
async fn stop_kills_an_engine_whose_input_is_full() {
    let mut h = start_fake("deaf");
    // 1 KiB lines until one cannot be written within 500 ms: the pipe is full.
    let line = "x".repeat(1023);
    let mut full = false;
    for _ in 0..100_000 {
        let send = h.sessions.send(h.id, &line);
        if timeout(Duration::from_millis(500), send).await.is_err() {
            full = true;
            break;
        }
    }
    assert!(full, "the engine's input never filled up");
    let started = std::time::Instant::now();
    let stop = h.sessions.stop(h.id, Duration::from_millis(200));
    let stopped = timeout(Duration::from_secs(5), stop).await;
    // An engine left running if stop() hung is still killed when the test ends (kill_on_drop).
    assert!(stopped.is_ok(), "stop() waited on the full pipe");
    let code = h.exit_code().await;
    assert_ne!(code, Some(0), "it never exits on its own, so it was killed");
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

/// A reload (F5 on Windows) leaves the old page's engines with nobody to stop
/// them: the new page's start stops them. The first page keeps an engine the
/// app started itself (the update test starts one before the page loads).
#[tokio::test(flavor = "multi_thread")]
async fn a_reloaded_page_stops_the_old_pages_engines() {
    use crate::online::{classroom::Classroom, manager::Online};
    let mut h = start_fake("ignore-quit");
    let (classroom, online) = (Classroom::default(), Online::default());
    let loads = crate::PageLoads::default();

    loads.started(Some((&h.sessions, &classroom, &online)));
    h.sessions.send(h.id, "isready").await.unwrap();
    assert_eq!(h.lines_until("readyok").await, ["readyok"]);
    assert_eq!((h.sessions.running(), classroom.page()), (1, 1));

    loads.started(Some((&h.sessions, &classroom, &online)));
    h.exit_code().await;
    assert_eq!((h.sessions.running(), classroom.page()), (0, 2));
}

/// The window is built before the app's state exists: a page that starts then
/// is still the first, so the next one is a reload.
#[tokio::test(flavor = "multi_thread")]
async fn a_page_loaded_before_the_apps_state_still_counts() {
    use crate::online::{classroom::Classroom, manager::Online};
    let mut h = start_fake("ignore-quit");
    let (classroom, online) = (Classroom::default(), Online::default());
    let loads = crate::PageLoads::default();

    loads.started(None);
    loads.started(Some((&h.sessions, &classroom, &online)));
    h.exit_code().await;
    assert_eq!((h.sessions.running(), classroom.page()), (0, 1));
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

// Engines are set below the app's priority once they have loaded (owner,
// 2026-12-21; loading at the app's own since issue #103): nice 10 on
// Linux and macOS, nice 5 on Android, and on Windows the "below normal"
// priority class with HighQoS. Never above the app: an app already lower
// keeps its engines at its own nice value, and an app at idle on Windows
// starts them at idle with EcoQoS. Each priority is read back from the
// system, never through the app's own code: on Linux and Android every
// thread's nice value, which each thread runs by; on Windows the priority
// class, which every thread follows, and the QoS; on macOS only the
// process's nice value, which its threads with a QoS class (Stockfish's
// search threads) do not run by (see ENGINE_NICE).

/// The owner's nice value for engines (2026-12-21).
#[cfg(unix)]
const OWNER_NICE: i32 = if cfg!(target_os = "android") { 5 } else { 10 };

#[test]
fn engines_run_at_nice_10_and_at_nice_5_on_android() {
    assert_eq!(DESKTOP_NICE, 10);
    assert_eq!(ANDROID_NICE, 5);
    // The app built for each system takes its own.
    #[cfg(unix)]
    assert_eq!(ENGINE_NICE, OWNER_NICE);
}

/// An engine starts at its starter's nice value and is only ever lowered,
/// on every system the rule is built for, whether or not the system would
/// let it be raised (the nice-15 test below sees only what this system
/// allows).
#[test]
fn a_new_engine_is_only_ever_lowered_to_the_owners_nice_value() {
    for (target, system) in [(10, "a computer"), (5, "Android")] {
        // An app at the usual 0, or raised (a negative nice value): lowered.
        for app in [-20, -5, 0, 1, target - 1] {
            assert_eq!(
                engine_nice(app, target),
                Some(target),
                "{system}: an app at nice {app}"
            );
        }
        // An app already there or lower: left where it is, never raised.
        for app in [target, target + 1, 15, 19] {
            assert_eq!(
                engine_nice(app, target),
                None,
                "{system}: an app at nice {app}"
            );
        }
    }
    // On Android an app at 7 keeps 7, where a computer's would get 10.
    assert_eq!(engine_nice(7, ANDROID_NICE), None);
    assert_eq!(engine_nice(7, DESKTOP_NICE), Some(10));
    // The app built for this system: an app at 0 gets the owner's value.
    #[cfg(unix)]
    assert_eq!(engine_nice(0, ENGINE_NICE), Some(OWNER_NICE));
}

/// How a new engine is lowered ([`lower_to`]): the system is asked for the
/// owner's nice value once where that lowers it, and never otherwise, not
/// even for the value it already has. Recorded here, because a system that
/// refuses raises (RLIMIT_NICE 0, as on most computers) hides a call that
/// asks for one.
#[test]
fn a_new_engine_asks_for_a_nice_value_only_where_that_lowers_it() {
    const NEVER: [i32; 0] = [];
    let asked = |current: Option<i32>, target: i32| {
        let mut calls = vec![];
        lower_to(target, || current, |nice| calls.push(nice));
        calls
    };
    for (target, system) in [(DESKTOP_NICE, "a computer"), (ANDROID_NICE, "Android")] {
        for app in [-5, 0] {
            assert_eq!(
                asked(Some(app), target),
                [target],
                "{system}: an app at nice {app}"
            );
        }
        for app in [target, 10, 15, 19] {
            assert_eq!(
                asked(Some(app), target),
                NEVER,
                "{system}: an app at nice {app}"
            );
        }
        // Its nice value could not be read: left as it is.
        assert_eq!(asked(None, target), NEVER, "{system}: no nice value read");
    }
    // The owner's values (2026-12-21): 10 on a computer, 5 on Android.
    assert_eq!(asked(Some(0), DESKTOP_NICE), [10]);
    assert_eq!(asked(Some(0), ANDROID_NICE), [5]);
}

/// The rule for Windows, for every priority class the app can run at
/// (winbase.h): below normal with HighQoS, or idle with EcoQoS like the app.
#[test]
fn on_windows_an_engine_never_runs_above_the_app() {
    const IDLE: u32 = 0x0000_0040;
    const BELOW_NORMAL: u32 = 0x0000_4000;
    let below_normal = WindowsPriority {
        class: BELOW_NORMAL,
        qos: Qos::High,
    };
    for (app, name) in [
        (0x0000_0020, "normal"),
        (0x0000_8000, "above normal"),
        (0x0000_0080, "high"),
        (0x0000_0100, "realtime"),
        // Equal to the app, never above it.
        (BELOW_NORMAL, "below normal"),
        // GetPriorityClass failed (it does not on the app's own process):
        // taken as the usual case.
        (0, "unknown"),
    ] {
        assert_eq!(
            windows_engine_priority(app),
            below_normal,
            "an app at {name}"
        );
    }
    // Efficiency mode: idle with EcoQoS, as the app runs, never left for
    // Windows to guess.
    assert_eq!(
        windows_engine_priority(IDLE),
        WindowsPriority {
            class: IDLE,
            qos: Qos::Eco,
        },
        "an app at idle"
    );
}

/// Linux and Android: the nice value in a thread's stat line. proc(5): field
/// 19; field 2, the thread's name, may hold spaces and brackets, so the
/// fields are counted from the last `)`.
#[cfg(any(target_os = "linux", target_os = "android"))]
fn stat_nice(stat: &str) -> i32 {
    let fields = &stat[stat.rfind(')').expect("a stat line") + 1..];
    fields.split_whitespace().nth(16).unwrap().parse().unwrap()
}

/// Linux and Android: the nice value of every thread of process `pid`.
#[cfg(any(target_os = "linux", target_os = "android"))]
fn thread_nice_values(pid: u32) -> Vec<i32> {
    let tasks = Path::new("/proc").join(pid.to_string()).join("task");
    std::fs::read_dir(&tasks)
        .unwrap_or_else(|e| panic!("{}: {e}", tasks.display()))
        // A thread that ends while the list is read is left out.
        .filter_map(|task| std::fs::read_to_string(task.ok()?.path().join("stat")).ok())
        .map(|stat| stat_nice(&stat))
        .collect()
}

/// Linux and Android: the nice value of this test program's main thread,
/// whose id is the process id: in the real app, the thread that draws the
/// window, the last one to lower.
#[cfg(any(target_os = "linux", target_os = "android"))]
fn main_thread_nice() -> i32 {
    let pid = std::process::id().to_string();
    let stat = Path::new("/proc")
        .join(&pid)
        .join("task")
        .join(&pid)
        .join("stat");
    stat_nice(&std::fs::read_to_string(&stat).unwrap_or_else(|e| panic!("{}: {e}", stat.display())))
}

/// macOS: the process's nice value, as `ps` shows it.
#[cfg(target_os = "macos")]
fn process_nice(pid: u32) -> i32 {
    let out = std::process::Command::new("ps")
        .args(["-o", "nice=", "-p", &pid.to_string()])
        .output()
        .expect("ps");
    let text = String::from_utf8_lossy(&out.stdout);
    text.trim()
        .parse()
        .unwrap_or_else(|_| panic!("ps said {text:?}"))
}

#[cfg(windows)]
mod win32 {
    //! kernel32's calls to read a process's priority and QoS, declared here
    //! from the Windows headers (processthreadsapi.h, winbase.h, winnt.h),
    //! apart from the app's own.
    use std::ffi::c_void;

    pub const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    /// ProcessPowerThrottling, of PROCESS_INFORMATION_CLASS.
    pub const PROCESS_POWER_THROTTLING: i32 = 4;
    /// PROCESS_POWER_THROTTLING_EXECUTION_SPEED.
    pub const EXECUTION_SPEED: u32 = 0x1;
    pub const NORMAL_PRIORITY_CLASS: u32 = 0x0000_0020;
    pub const IDLE_PRIORITY_CLASS: u32 = 0x0000_0040;
    /// GetLastError's ERROR_INVALID_PARAMETER.
    pub const ERROR_INVALID_PARAMETER: i32 = 87;

    /// PROCESS_POWER_THROTTLING_STATE.
    #[repr(C)]
    pub struct PowerThrottlingState {
        pub version: u32,
        pub control_mask: u32,
        pub state_mask: u32,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        pub fn GetCurrentProcess() -> *mut c_void;
        pub fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        pub fn CloseHandle(handle: *mut c_void) -> i32;
        pub fn GetPriorityClass(process: *mut c_void) -> u32;
        pub fn SetPriorityClass(process: *mut c_void, class: u32) -> i32;
        pub fn GetProcessInformation(
            process: *mut c_void,
            class: i32,
            information: *mut c_void,
            size: u32,
        ) -> i32;
    }

    /// Process `pid`, open for reading; closed when dropped.
    pub struct Process(pub *mut c_void);

    impl Process {
        pub fn open(pid: u32) -> Process {
            // SAFETY: a plain call; a null answer is checked.
            let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
            assert!(
                !handle.is_null(),
                "OpenProcess({pid}): {}",
                std::io::Error::last_os_error()
            );
            Process(handle)
        }
    }

    impl Drop for Process {
        fn drop(&mut self) {
            // SAFETY: the handle OpenProcess gave, closed once.
            unsafe { CloseHandle(self.0) };
        }
    }
}

/// Windows: process `pid`'s priority class (GetPriorityClass), named as
/// PowerShell's ProcessPriorityClass names it.
#[cfg(windows)]
fn priority_class(pid: u32) -> String {
    let process = win32::Process::open(pid);
    // SAFETY: an open handle with PROCESS_QUERY_LIMITED_INFORMATION, which
    // GetPriorityClass accepts.
    let class = unsafe { win32::GetPriorityClass(process.0) };
    match class {
        0x0000_0020 => "Normal".into(),
        0x0000_0040 => "Idle".into(),
        0x0000_0080 => "High".into(),
        0x0000_0100 => "RealTime".into(),
        0x0000_4000 => "BelowNormal".into(),
        0x0000_8000 => "AboveNormal".into(),
        0 => panic!(
            "GetPriorityClass({pid}): {}",
            std::io::Error::last_os_error()
        ),
        other => format!("{other:#x}"),
    }
}

/// Windows: process `pid`'s power throttling as the system reports it
/// (GetProcessInformation, ProcessPowerThrottling): its ControlMask and
/// StateMask. `None` on a Windows that cannot report it (it answers
/// ERROR_INVALID_PARAMETER: reported on Windows 10, working since Windows 11
/// 22H2), except in CI, whose Windows must.
#[cfg(windows)]
fn power_throttling(pid: u32) -> Option<(u32, u32)> {
    let process = win32::Process::open(pid);
    let mut state = win32::PowerThrottlingState {
        version: 1,
        control_mask: 0,
        state_mask: 0,
    };
    // SAFETY: an open handle with PROCESS_QUERY_LIMITED_INFORMATION, as the
    // call requires; `state` is a PROCESS_POWER_THROTTLING_STATE and the size
    // given is its size.
    let ok = unsafe {
        win32::GetProcessInformation(
            process.0,
            win32::PROCESS_POWER_THROTTLING,
            (&raw mut state).cast(),
            size_of::<win32::PowerThrottlingState>() as u32,
        )
    } != 0;
    let error = std::io::Error::last_os_error();
    if ok {
        return Some((state.control_mask, state.state_mask));
    }
    if error.raw_os_error() == Some(win32::ERROR_INVALID_PARAMETER)
        && std::env::var_os("CI").is_none()
    {
        eprintln!("skipping the QoS check: this Windows cannot report it ({error})");
        return None;
    }
    panic!("GetProcessInformation(ProcessPowerThrottling) for {pid}: {error}");
}

/// The app's own priority where it starts engines: the calling thread's nice
/// value on Linux and Android (it is per thread there), the process's nice
/// value on macOS and its priority class on Windows.
fn own_priority() -> String {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        let stat = Path::new("/proc").join("thread-self").join("stat");
        stat_nice(&std::fs::read_to_string(stat).unwrap()).to_string()
    }
    #[cfg(target_os = "macos")]
    {
        process_nice(std::process::id()).to_string()
    }
    #[cfg(windows)]
    {
        priority_class(std::process::id())
    }
}

/// What an engine started from this thread must be set to: the owner's level,
/// or the app's own where the app already runs lower. Never above the app:
/// on Unix an engine is only ever lowered (see the nice-15 test below), and
/// on Windows an app at idle starts its engines at idle.
fn expected_engine_priority() -> String {
    #[cfg(unix)]
    {
        OWNER_NICE.max(own_priority().parse().unwrap()).to_string()
    }
    #[cfg(windows)]
    {
        if own_priority() == "Idle" {
            "Idle"
        } else {
            "BelowNormal"
        }
        .to_owned()
    }
}

/// Asserts that engine `pid` is set to `expected` (see
/// `expected_engine_priority`): on Linux and Android every one of its
/// threads; on Windows with HighQoS when below normal, and with EcoQoS at
/// idle; on macOS the process's nice value, which its threads with a QoS
/// class do not run by. Returns how many threads were checked (Linux and
/// Android), or 1.
fn assert_engine_priority(pid: u32, expected: &str) -> usize {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        let expected: i32 = expected.parse().unwrap();
        let nice = thread_nice_values(pid);
        assert!(!nice.is_empty(), "no threads read for {pid}");
        assert!(
            nice.iter().all(|&n| n == expected),
            "nice values {nice:?}, expected {expected}"
        );
        nice.len()
    }
    #[cfg(target_os = "macos")]
    {
        // The value setpriority recorded, not the threads' scheduling
        // priority: a search thread with QoS "legacy" runs at 31 whatever
        // its process's nice value (see ENGINE_NICE).
        assert_eq!(process_nice(pid).to_string(), expected);
        1
    }
    #[cfg(windows)]
    {
        assert_eq!(priority_class(pid), expected);
        if let Some((control, state)) = power_throttling(pid) {
            // Execution-speed throttling taken in hand, then off (HighQoS)
            // or on (EcoQoS); not taken in hand, Windows guesses.
            let speed = win32::EXECUTION_SPEED;
            let qos = match (control & speed != 0, state & speed != 0) {
                (false, _) => "left to Windows",
                (true, false) => "HighQoS",
                (true, true) => "EcoQoS",
            };
            let want = if expected == "Idle" {
                "EcoQoS"
            } else {
                "HighQoS"
            };
            assert_eq!(
                qos, want,
                "power throttling: control {control:#x}, state {state:#x}"
            );
        }
        1
    }
}

/// An engine loads at the app's own priority and is set below it when it
/// answers `uciok`: set lower from its first moment, it could need more than
/// 10 s to load on a busy computer, and the app gave it up (issue #103).
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn an_engine_loads_at_the_apps_priority_and_is_lowered_once_it_has_loaded() {
    loads_at_the_apps_priority_then_is_lowered().await;
}

/// The same on Windows, with the app at normal priority: GitHub's Windows
/// runner starts everything below normal, where a lowered engine looks the
/// same as one that was not.
#[cfg(windows)]
#[test]
fn an_engine_loads_at_the_apps_priority_and_is_lowered_once_it_has_loaded() {
    run_in_its_own_process("engine::tests::a_normal_app_in_its_own_process");
}

#[cfg(windows)]
#[ignore = "run in its own process by an_engine_loads_at_the_apps_priority_and_is_lowered_once_it_has_loaded"]
#[tokio::test(flavor = "multi_thread")]
async fn a_normal_app_in_its_own_process() {
    if std::env::var_os(OWN_PROCESS_ENV).is_none() {
        return;
    }
    set_own_priority_class(win32::NORMAL_PRIORITY_CLASS);
    assert_eq!(own_priority(), "Normal");
    loads_at_the_apps_priority_then_is_lowered().await;
}

async fn loads_at_the_apps_priority_then_is_lowered() {
    let own = own_priority();
    let lowered = expected_engine_priority();
    assert_ne!(own, lowered, "run the tests at the usual priority");
    let mut h = start_fake("normal");
    // Its script runs, so every thread it starts with is there; `uci` is not answered yet.
    h.sessions.send(h.id, "pid").await.unwrap();
    h.lines_until_prefix("pid ").await;
    let pid = h.sessions.pid(h.id).unwrap();
    let loading = assert_engine_priority(pid, &own);
    h.sessions.send(h.id, "uci").await.unwrap();
    h.lines_until("uciok").await;
    // Each of those threads is lowered, not only the first.
    assert!(assert_engine_priority(pid, &lowered) >= loading);
    h.sessions.stop(h.id, QUIT_GRACE).await.unwrap();
    assert_eq!(h.exit_code().await, Some(0));
}

/// The engine is set below the app's priority: on Linux and Android every
/// thread it starts, on Windows its priority class and QoS, on macOS its
/// process's nice value (see `assert_engine_priority`).
#[tokio::test(flavor = "multi_thread")]
async fn an_engine_is_set_below_the_apps_priority() {
    let before = own_priority();
    let expected = expected_engine_priority();
    let mut h = start_fake("normal");
    // It still answers, set lower.
    h.sessions.send(h.id, "uci").await.unwrap();
    assert_eq!(h.lines_until("uciok").await.last().unwrap(), "uciok");
    let pid = h.sessions.pid(h.id).unwrap();
    let threads = assert_engine_priority(pid, &expected);
    // Node.js starts helper threads as it starts up, before any line of the
    // engine's script runs: they are lowered too.
    if cfg!(any(target_os = "linux", target_os = "android")) {
        assert!(threads >= 2, "only {threads} thread(s) checked");
    }
    // Only the engine: the app keeps its own priority, on the thread that
    // started the engine and (Linux, Android) on the main thread, which
    // started that thread and so had the same nice value.
    assert_eq!(own_priority(), before);
    #[cfg(any(target_os = "linux", target_os = "android"))]
    assert_eq!(main_thread_nice().to_string(), before);
    h.sessions.send(h.id, "isready").await.unwrap();
    h.lines_until("readyok").await;
    h.sessions.stop(h.id, QUIT_GRACE).await.unwrap();
    assert_eq!(h.exit_code().await, Some(0));
}

/// Stockfish searches after it is set below the app's priority, with every
/// search thread checked on Linux and Android (see `assert_engine_priority`).
#[tokio::test(flavor = "multi_thread")]
async fn real_stockfish_searches_set_below_the_apps_priority() {
    let Some(sf) = bundled_stockfish() else {
        return;
    };
    let expected = expected_engine_priority();
    let mut h = start_program(&sf, &[]);
    h.sessions.send(h.id, "uci").await.unwrap();
    h.lines_until("uciok").await;
    // Its search threads are made now, by its main thread: they must follow it.
    h.sessions
        .send(h.id, "setoption name Threads value 4")
        .await
        .unwrap();
    h.sessions.send(h.id, "isready").await.unwrap();
    h.lines_until("readyok").await;
    let threads = assert_engine_priority(h.sessions.pid(h.id).unwrap(), &expected);
    if cfg!(any(target_os = "linux", target_os = "android")) {
        assert!(
            threads >= 5,
            "the main thread and 4 search threads: {threads}"
        );
    }

    // And it still plays chess: mate in one, on all four threads.
    h.sessions
        .send(h.id, "position fen 6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1")
        .await
        .unwrap();
    h.sessions.send(h.id, "go depth 10").await.unwrap();
    let best = h.lines_until_prefix("bestmove ").await;
    assert_eq!(best.split(' ').nth(1), Some("d1d8"));
    h.sessions.stop(h.id, QUIT_GRACE).await.unwrap();
    assert_eq!(h.exit_code().await, Some(0));
}

/// An app already started below normal (`nice -n 15 eighth-rank`, or a
/// launcher that lowers programs): its engine starts, and stays where the
/// app is. Where the system lets a priority be raised (root, or a raised
/// RLIMIT_NICE) this checks the app never asks it to; elsewhere the system
/// refuses anyway and `a_new_engine_is_only_ever_lowered_to_the_owners_nice_value`
/// checks the rule. Linux and Android: the nice value is per thread there,
/// so one helper thread can play the lowered app without touching the other
/// tests.
#[cfg(any(target_os = "linux", target_os = "android"))]
#[tokio::test(flavor = "multi_thread")]
async fn an_app_already_below_normal_still_starts_its_engines_and_never_raises_them() {
    use rustix::process::setpriority_process;
    let runtime = tokio::runtime::Handle::current();
    let mut h = std::thread::spawn(move || {
        let _in_runtime = runtime.enter();
        setpriority_process(None, 15).unwrap();
        assert_eq!(own_priority(), "15");
        start_fake("normal")
    })
    .join()
    .unwrap();
    h.sessions.send(h.id, "uci").await.unwrap();
    h.lines_until("uciok").await;
    assert_engine_priority(h.sessions.pid(h.id).unwrap(), "15");
    h.sessions.stop(h.id, QUIT_GRACE).await.unwrap();
    assert_eq!(h.exit_code().await, Some(0));
}

/// Windows: an app at idle priority (Task Manager's Efficiency mode puts a
/// running app there) starts its engines at idle too, not below normal,
/// which would be above the app, and with EcoQoS, not HighQoS. The priority
/// class belongs to the whole process, so the app's part is played in a
/// copy of this test program, where it lowers no other test.
#[cfg(windows)]
#[test]
fn an_app_at_idle_priority_starts_its_engines_at_idle_too() {
    run_in_its_own_process("engine::tests::an_idle_app_in_its_own_process");
}

/// Set in the copy [`run_in_its_own_process`] starts: `cargo test -- --ignored`
/// must not run those tests among the others.
#[cfg(windows)]
const OWN_PROCESS_ENV: &str = "EIGHTH_RANK_TEST_OWN_PROCESS";

/// Runs the ignored test `name` alone in a copy of this test program.
#[cfg(windows)]
fn run_in_its_own_process(name: &str) {
    let out = std::process::Command::new(std::env::current_exe().unwrap())
        .args([name, "--exact", "--ignored", "--nocapture"])
        .env(OWN_PROCESS_ENV, "1")
        .output()
        .expect("the test program starts again");
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    // "1 passed": the copy found its test and ran it.
    assert!(out.status.success() && text.contains("1 passed"), "{text}");
}

/// Gives this process priority class `class`.
#[cfg(windows)]
fn set_own_priority_class(class: u32) {
    // SAFETY: the pseudo handle of this process, with every access right.
    let ok = unsafe { win32::SetPriorityClass(win32::GetCurrentProcess(), class) } != 0;
    assert!(ok, "SetPriorityClass: {}", std::io::Error::last_os_error());
}

/// The app's part of `an_app_at_idle_priority_starts_its_engines_at_idle_too`,
/// in its own process: idle only while it starts the engine, so the rest
/// runs at the usual speed on a busy computer.
#[cfg(windows)]
#[ignore = "run in its own process by an_app_at_idle_priority_starts_its_engines_at_idle_too"]
#[tokio::test(flavor = "multi_thread")]
async fn an_idle_app_in_its_own_process() {
    if std::env::var_os(OWN_PROCESS_ENV).is_none() {
        return;
    }
    let before = own_priority();
    // SAFETY: the pseudo handle of this process, with every access right.
    let before_class = unsafe { win32::GetPriorityClass(win32::GetCurrentProcess()) };
    set_own_priority_class(win32::IDLE_PRIORITY_CLASS);
    assert_eq!(own_priority(), "Idle");
    assert_eq!(expected_engine_priority(), "Idle");
    let mut h = start_fake("normal");
    set_own_priority_class(before_class);
    assert_eq!(own_priority(), before);
    // It starts at idle, and stays there once it has loaded, though the app is
    // back at its usual class by then: an engine is only ever lowered.
    let pid = h.sessions.pid(h.id).unwrap();
    assert_engine_priority(pid, "Idle");
    h.sessions.send(h.id, "uci").await.unwrap();
    h.lines_until("uciok").await;
    assert_engine_priority(pid, "Idle");
    h.sessions.stop_all();
    h.exit_code().await;
}

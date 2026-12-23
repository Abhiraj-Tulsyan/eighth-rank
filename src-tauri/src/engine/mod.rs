//! Engine processes.
//!
//! Rust does not parse UCI: it starts a registered engine and moves raw text
//! lines between the engine and the frontend, where one TypeScript UCI layer
//! serves both native and (later) WASM engines (docs/architecture.md).

pub mod paths;

use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[cfg(unix)]
use rustix::process::{Pid, getpriority_process, setpriority_process};
use serde::Serialize;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};

use crate::error::{AppError, AppResult};

/// Longest command line accepted from the frontend.
pub const MAX_LINE_BYTES: usize = 64 * 1024;
/// How long an engine gets to exit after `quit` before it is killed.
pub const QUIT_GRACE: Duration = Duration::from_millis(1000);
const EXIT_POLL: Duration = Duration::from_millis(25);

/// The line that ends an engine's answer to `uci`: it has loaded.
const LOADED: &str = "uciok";

/// Every engine is set to a lower priority than the app's, never a higher one,
/// so the board, clocks and sounds stay smooth while the engine keeps all its
/// threads busy (owner, 2026-12-21). It is lowered once it has loaded
/// ([`LOADED`]), not before: loading takes a moment at the app's own priority,
/// and 10 s and more at nice 10 on a computer whose processors are all busy
/// (issue #103). On Linux, macOS and Android this is the
/// nice value (0 normal, 19 lowest): [`DESKTOP_NICE`], or [`ANDROID_NICE`] on a
/// phone, given only to an engine that would otherwise run higher
/// ([`engine_nice`]). Linux and Android run every thread by it. macOS records
/// it for the process, but a thread with a QoS class runs at its class's
/// priority and nice does not change it (XNU, thread_recompute_priority):
/// Stockfish's search threads, pthreads made with the default attributes, have
/// the "legacy" class, priority 31 at any nice value, the same as the app's own
/// threads made that way. The app's main thread is above them all, at
/// user-interactive QoS (46).
#[cfg(unix)]
pub const ENGINE_NICE: i32 = if cfg!(target_os = "android") {
    ANDROID_NICE
} else {
    DESKTOP_NICE
};
/// Linux and macOS: nice 10 (on macOS, only threads without a QoS class
/// follow it: see [`ENGINE_NICE`]). On a core both want, Linux gives a thread
/// at nice 0 about 9 times the time of one at nice 10 (its weights, 1024
/// against 110).
#[cfg(any(unix, test))]
const DESKTOP_NICE: i32 = 10;
/// Android: nice 5 (owner, 2026-12-21), between the app's 0 and the level
/// Android gives background work (THREAD_PRIORITY_BACKGROUND, 10): on a
/// phone's few cores the engine is what the learner waits for. The app's
/// threads still get about 3 times its time on a shared core (weights 1024
/// against 335).
#[cfg(any(unix, test))]
const ANDROID_NICE: i32 = 5;

/// The nice value to give a new engine that starts at `current`, its
/// starter's: `target`, or `None` where it already runs at `target` or lower.
/// An engine is only ever lowered: an app started at nice 15 (`nice -n 15
/// eighth-rank`, or a launcher that lowers programs) keeps its engines at 15,
/// even where the system would let it raise them (root, or a raised
/// RLIMIT_NICE).
#[cfg(any(unix, test))]
fn engine_nice(current: i32, target: i32) -> Option<i32> {
    (current < target).then_some(target)
}

/// Lowers an engine: `get` reads its nice value, and `set` is asked for
/// `target` only where [`engine_nice`] lowers it. Nothing is set when the
/// value cannot be read.
#[cfg(any(unix, test))]
fn lower_to(target: i32, get: impl FnOnce() -> Option<i32>, set: impl FnOnce(i32)) {
    if let Some(nice) = get().and_then(|current| engine_nice(current, target)) {
        set(nice);
    }
}

/// [`lower_to`] for engine `pid`, on all of [`nice_holders`]. A thread it
/// makes later takes the nice value of the thread that makes it.
#[cfg(unix)]
fn lower(pid: Pid) {
    for id in nice_holders(pid) {
        lower_to(
            ENGINE_NICE,
            || getpriority_process(Some(id)).ok(),
            |nice| {
                let _ = setpriority_process(Some(id), nice);
            },
        );
    }
}

/// What has a nice value of its own in process `pid`. Linux and Android: each
/// of its threads, by its thread id (setpriority(2), BUGS).
#[cfg(any(target_os = "linux", target_os = "android"))]
fn nice_holders(pid: Pid) -> Vec<Pid> {
    let tasks = Path::new("/proc").join(pid.to_string()).join("task");
    std::fs::read_dir(tasks)
        .into_iter()
        .flatten()
        .filter_map(|task| Pid::from_raw(task.ok()?.file_name().to_str()?.parse().ok()?))
        .collect()
}

/// What has a nice value of its own in process `pid`. macOS: the process.
#[cfg(all(unix, not(any(target_os = "linux", target_os = "android"))))]
fn nice_holders(pid: Pid) -> Vec<Pid> {
    vec![pid]
}

/// Windows' priority classes (winbase.h), as CreateProcess takes them and
/// GetPriorityClass answers.
#[cfg(any(windows, test))]
const IDLE_PRIORITY_CLASS: u32 = 0x0000_0040;
#[cfg(any(windows, test))]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
/// CreateProcess: no console window for the engine.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// How an engine runs on Windows.
#[cfg(any(windows, test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct WindowsPriority {
    /// The priority class it gets once it has loaded; every thread follows it.
    class: u32,
    /// The QoS asked of Windows for it. Windows guesses a process's QoS when
    /// it is not told, so every engine is told.
    qos: Qos,
}

/// A process's quality of service on Windows: its execution-speed power
/// throttling (SetProcessInformation, ProcessPowerThrottling).
#[cfg(any(windows, test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Qos {
    /// Full speed, on any core. A lowered priority counts towards a low QoS
    /// in Windows' guess: an engine could then be kept on a hybrid
    /// processor's efficient cores at a low clock while the learner waits
    /// for its move.
    High,
    /// Efficient cores, a low clock: what Task Manager's Efficiency mode
    /// gives the app along with the idle priority class.
    Eco,
}

/// The engine's priority on Windows, from the app's own priority class (0
/// when it could not be read): below normal, with HighQoS. An app that
/// already runs at idle (Task Manager's Efficiency mode puts it there) gets
/// engines at idle with EcoQoS, as the app runs: below normal or HighQoS
/// would put them above the app.
#[cfg(any(windows, test))]
fn windows_engine_priority(app_class: u32) -> WindowsPriority {
    if app_class == IDLE_PRIORITY_CLASS {
        WindowsPriority {
            class: IDLE_PRIORITY_CLASS,
            qos: Qos::Eco,
        }
    } else {
        WindowsPriority {
            class: BELOW_NORMAL_PRIORITY_CLASS,
            qos: Qos::High,
        }
    }
}

/// Something an engine did, streamed to the frontend in order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum EngineEvent {
    /// One line of standard output, without its line ending.
    Line { line: String },
    /// One line of standard error.
    Stderr { line: String },
    /// The process ended. `code` is `None` if it was killed by a signal.
    Exited { code: Option<i32> },
}

pub type EventSink = Arc<dyn Fn(EngineEvent) + Send + Sync + 'static>;

struct Session {
    stdin: Arc<tokio::sync::Mutex<ChildStdin>>,
    child: Arc<Mutex<Child>>,
}

/// All running engine processes, by session id.
#[derive(Default)]
pub struct EngineSessions {
    next_id: AtomicU32,
    sessions: Arc<Mutex<HashMap<u32, Session>>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl EngineSessions {
    pub fn new() -> Self {
        Self::default()
    }

    /// Starts `program` and streams its output to `sink`. Returns the session id.
    /// Must be called from within a tokio runtime.
    pub fn start(&self, program: &Path, args: &[&str], sink: EventSink) -> AppResult<u32> {
        if !program.is_file() {
            return Err(AppError::Engine(format!(
                "engine program not found: {}",
                program.display()
            )));
        }
        let mut cmd = Command::new(program);
        cmd.args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        if let Some(dir) = program.parent() {
            // Some engines load their networks relative to the working directory.
            cmd.current_dir(dir);
        }
        #[cfg(windows)]
        let priority = windows_engine_priority(win32::app_priority_class());
        // No priority class asked for: Windows starts it at normal, or at the
        // app's own class where that is lower (CreateProcess).
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd
            .spawn()
            .map_err(|e| AppError::Engine(format!("could not start {}: {e}", program.display())))?;
        // Right after the start: the QoS belongs to the process, so every
        // thread it has or makes follows it.
        #[cfg(windows)]
        win32::set_qos(program, &child, priority.qos);
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| AppError::Engine("no stdin".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| AppError::Engine("no stdout".into()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| AppError::Engine("no stderr".into()))?;

        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let child = Arc::new(Mutex::new(child));
        lock(&self.sessions).insert(
            id,
            Session {
                stdin: Arc::new(tokio::sync::Mutex::new(stdin)),
                child: child.clone(),
            },
        );

        let out_sink = sink.clone();
        let engine = child.clone();
        let program = program.to_path_buf();
        let stdout_task = tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                // Before the app hears of it, so before it asks for anything
                // that makes the engine start more threads or search.
                if line.trim_end() == LOADED {
                    // Locked: the process id stays the engine's own meanwhile.
                    let engine = lock(&engine);
                    #[cfg(unix)]
                    lower_loaded(&program, &engine);
                    #[cfg(windows)]
                    win32::set_priority_class(&program, &engine, priority.class);
                }
                out_sink(EngineEvent::Line {
                    line: line.trim_end_matches('\r').to_string(),
                });
            }
        });
        let err_sink = sink.clone();
        let stderr_task = tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                err_sink(EngineEvent::Stderr {
                    line: line.trim_end_matches('\r').to_string(),
                });
            }
        });

        let sessions = self.sessions.clone();
        tokio::spawn(async move {
            // Poll instead of `wait().await` so the child stays in a std mutex
            // that `stop_all` can reach synchronously when the app exits.
            let code = loop {
                let status = lock(&child).try_wait();
                match status {
                    Ok(Some(status)) => break status.code(),
                    Ok(None) => tokio::time::sleep(EXIT_POLL).await,
                    Err(_) => break None,
                }
            };
            // Deliver every remaining output line before reporting the exit.
            let _ = stdout_task.await;
            let _ = stderr_task.await;
            lock(&sessions).remove(&id);
            sink(EngineEvent::Exited { code });
        });

        Ok(id)
    }

    /// Sends one command line to the engine (a newline is added).
    pub async fn send(&self, id: u32, line: &str) -> AppResult<()> {
        if line.contains(['\n', '\r']) {
            return Err(AppError::InvalidInput(
                "send one command per call (no line breaks)".into(),
            ));
        }
        if line.len() > MAX_LINE_BYTES {
            return Err(AppError::InvalidInput(format!(
                "command longer than {MAX_LINE_BYTES} bytes"
            )));
        }
        let stdin = lock(&self.sessions)
            .get(&id)
            .map(|s| s.stdin.clone())
            .ok_or_else(|| AppError::NotFound(format!("engine session {id}")))?;
        let mut stdin = stdin.lock().await;
        let write = async {
            stdin.write_all(line.as_bytes()).await?;
            stdin.write_all(b"\n").await?;
            stdin.flush().await
        };
        write.await.map_err(|e| {
            AppError::Engine(format!("engine session {id} is not accepting input: {e}"))
        })
    }

    /// Asks the engine to quit, and kills it if it has not exited after `grace`.
    /// The `Exited` event is still delivered. The kill is set up before `quit`
    /// is written: an engine that no longer reads its input (a full pipe, where
    /// the write waits until the engine is gone) is killed all the same.
    pub async fn stop(&self, id: u32, grace: Duration) -> AppResult<()> {
        let child = lock(&self.sessions)
            .get(&id)
            .map(|s| s.child.clone())
            .ok_or_else(|| AppError::NotFound(format!("engine session {id}")))?;
        tokio::spawn(async move {
            tokio::time::sleep(grace).await;
            let mut c = lock(&child);
            if matches!(c.try_wait(), Ok(None)) {
                let _ = c.start_kill();
            }
        });
        let _ = self.send(id, "quit").await;
        Ok(())
    }

    /// Kills every engine immediately. Safe to call from the app's exit handler.
    pub fn stop_all(&self) {
        for session in lock(&self.sessions).values() {
            let _ = lock(&session.child).start_kill();
        }
    }

    /// Kills every engine and waits, up to `timeout`, until each one has
    /// exited, so their program files are free (an installer cannot replace a
    /// running program on Windows). Blocks the calling thread. Returns how many
    /// were still running at the deadline.
    pub fn stop_all_and_wait(&self, timeout: Duration) -> usize {
        let children = self.kill_all();
        wait_for_exit(&children, timeout)
    }

    /// [`Self::stop_all_and_wait`] for async code: the waiting happens on a
    /// blocking thread, not on the async runtime's.
    pub async fn stop_all_and_wait_async(&self, timeout: Duration) -> usize {
        let children = self.kill_all();
        tauri::async_runtime::spawn_blocking(move || wait_for_exit(&children, timeout))
            .await
            .unwrap_or(0)
    }

    /// Asks every engine to stop; returns their processes, to wait for.
    fn kill_all(&self) -> Vec<Arc<Mutex<Child>>> {
        let children: Vec<_> = lock(&self.sessions)
            .values()
            .map(|s| s.child.clone())
            .collect();
        for child in &children {
            let _ = lock(child).start_kill();
        }
        children
    }

    pub fn running(&self) -> usize {
        lock(&self.sessions).len()
    }

    /// The system's process id of a running engine (`None` once it has
    /// exited, or for an unknown session). The end-to-end update test uses it
    /// to check that an engine is gone before the new version is installed.
    pub fn pid(&self, id: u32) -> Option<u32> {
        let child = lock(&self.sessions).get(&id).map(|s| s.child.clone())?;
        lock(&child).id()
    }
}

/// Lowers an engine that has loaded, and logs one that still runs at a higher
/// priority than [`ENGINE_NICE`] (the system refused). It runs anyway: a slower
/// app is better than no engine.
#[cfg(unix)]
fn lower_loaded(program: &Path, engine: &Child) {
    // No id: it has ended.
    let Some(pid) = engine
        .id()
        .and_then(|p| Pid::from_raw(i32::try_from(p).ok()?))
    else {
        return;
    };
    lower(pid);
    if let Ok(nice) = getpriority_process(Some(pid))
        && nice < ENGINE_NICE
    {
        log::warn!(
            "{} runs at nice {nice}, not {ENGINE_NICE}: the app may be less smooth",
            program.display()
        );
    }
}

/// kernel32's calls for a process's priority and QoS (processthreadsapi.h),
/// declared by hand as system.rs does.
#[cfg(windows)]
mod win32 {
    use std::ffi::c_void;
    use std::path::Path;

    use super::Qos;

    /// ProcessPowerThrottling, of PROCESS_INFORMATION_CLASS.
    const PROCESS_POWER_THROTTLING: i32 = 4;
    /// PROCESS_POWER_THROTTLING_CURRENT_VERSION.
    const POWER_THROTTLING_VERSION: u32 = 1;
    /// PROCESS_POWER_THROTTLING_EXECUTION_SPEED.
    const POWER_THROTTLING_EXECUTION_SPEED: u32 = 0x1;

    /// PROCESS_POWER_THROTTLING_STATE.
    #[repr(C)]
    struct PowerThrottlingState {
        version: u32,
        control_mask: u32,
        state_mask: u32,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn GetPriorityClass(process: *mut c_void) -> u32;
        fn SetPriorityClass(process: *mut c_void, class: u32) -> i32;
        fn SetProcessInformation(
            process: *mut c_void,
            class: i32,
            information: *const c_void,
            size: u32,
        ) -> i32;
    }

    /// The app's own priority class now (the user or Task Manager may have
    /// changed it since the start); 0 when it cannot be read.
    pub fn app_priority_class() -> u32 {
        // SAFETY: GetCurrentProcess returns a pseudo handle that is always
        // valid in the calling process, with every access right.
        unsafe { GetPriorityClass(GetCurrentProcess()) }
    }

    /// Gives an engine that has loaded its priority class. A refusal only
    /// logs: the engine runs anyway.
    pub fn set_priority_class(program: &Path, child: &tokio::process::Child, class: u32) {
        // No handle: it has ended.
        let Some(process) = child.raw_handle() else {
            return;
        };
        // SAFETY: `process` is the handle CreateProcess returned for the
        // child, still open (the Child owns it), with every access right,
        // PROCESS_SET_INFORMATION among them.
        if unsafe { SetPriorityClass(process, class) } == 0 {
            log::warn!(
                "{}: Windows refused priority class {class:#x} ({})",
                program.display(),
                std::io::Error::last_os_error()
            );
        }
    }

    /// Asks Windows for `qos` for the engine: the execution-speed throttling
    /// taken in hand (ControlMask) and switched off (StateMask 0) for
    /// HighQoS, on (StateMask the same bit) for EcoQoS, as
    /// SetProcessInformation's documentation shows. A refusal (a Windows
    /// before 10 version 1709) only logs: the engine runs anyway.
    pub fn set_qos(program: &Path, child: &tokio::process::Child, qos: Qos) {
        let Some(process) = child.raw_handle() else {
            return;
        };
        let state = PowerThrottlingState {
            version: POWER_THROTTLING_VERSION,
            control_mask: POWER_THROTTLING_EXECUTION_SPEED,
            state_mask: match qos {
                Qos::High => 0,
                Qos::Eco => POWER_THROTTLING_EXECUTION_SPEED,
            },
        };
        // SAFETY: `process` is the handle CreateProcess returned for the
        // child, still open (the Child owns it), with every access right,
        // PROCESS_SET_INFORMATION among them; `state` is a
        // PROCESS_POWER_THROTTLING_STATE and the size given is its size. The
        // call only reads it.
        let ok = unsafe {
            SetProcessInformation(
                process,
                PROCESS_POWER_THROTTLING,
                (&raw const state).cast(),
                size_of::<PowerThrottlingState>() as u32,
            )
        } != 0;
        if !ok {
            log::warn!(
                "{}: Windows refused {qos:?}QoS ({})",
                program.display(),
                std::io::Error::last_os_error()
            );
        }
    }
}

/// Waits, up to `timeout`, until every one of `children` has exited; returns
/// how many were still running at the deadline. Blocks the calling thread.
fn wait_for_exit(children: &[Arc<Mutex<Child>>], timeout: Duration) -> usize {
    let deadline = std::time::Instant::now() + timeout;
    loop {
        let alive = children
            .iter()
            .filter(|c| matches!(lock(c).try_wait(), Ok(None)))
            .count();
        if alive == 0 || std::time::Instant::now() >= deadline {
            return alive;
        }
        std::thread::sleep(EXIT_POLL);
    }
}

#[cfg(test)]
mod tests;

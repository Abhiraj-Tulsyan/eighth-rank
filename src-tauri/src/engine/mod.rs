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

use serde::Serialize;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};

use crate::error::{AppError, AppResult};

/// Longest command line accepted from the frontend.
pub const MAX_LINE_BYTES: usize = 64 * 1024;
/// How long an engine gets to exit after `quit` before it is killed.
pub const QUIT_GRACE: Duration = Duration::from_millis(1000);
const EXIT_POLL: Duration = Duration::from_millis(25);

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
        {
            // CREATE_NO_WINDOW: no console window pops up for the engine.
            cmd.creation_flags(0x0800_0000);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| AppError::Engine(format!("could not start {}: {e}", program.display())))?;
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
        let stdout_task = tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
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
    /// The `Exited` event is still delivered.
    pub async fn stop(&self, id: u32, grace: Duration) -> AppResult<()> {
        let child = lock(&self.sessions)
            .get(&id)
            .map(|s| s.child.clone())
            .ok_or_else(|| AppError::NotFound(format!("engine session {id}")))?;
        let _ = self.send(id, "quit").await;
        tokio::spawn(async move {
            tokio::time::sleep(grace).await;
            let mut c = lock(&child);
            if matches!(c.try_wait(), Ok(None)) {
                let _ = c.start_kill();
            }
        });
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

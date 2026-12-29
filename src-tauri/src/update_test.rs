//! TEST ONLY: compiled in with the cargo feature `update-test`, which no
//! release build enables (.github/workflows/release.yml builds without it).
//!
//! The end-to-end update test (scripts/update-test.mjs) builds an "old" and a
//! "new" app with this feature and serves the new one from a local web server.
//! Each start, the app reads one instruction from `<test dir>/command` and
//! reports what happened as JSON lines in `<test dir>/events.jsonl`:
//!
//! - `seed <token>`: store a marker setting and a game, and switch off the
//!   window's own start-up check (so the window never checks, downloads or
//!   prepares anything while a test instruction runs), then quit;
//! - `check`: check for an update and report the result, then quit;
//! - `install`: check; when an update is found, start the bundled Stockfish
//!   (as a game does, and left running: the install must stop it before the
//!   Windows installer replaces it), then install exactly as the Settings page
//!   does (download, verify the signature, back up, install), then restart
//!   into the new version (Windows: the installer reopens it);
//! - `required`: check; the update must be marked required. Confirm it as the
//!   window does before it blocks (`updates::prepare`: download and verify,
//!   or for a .deb/.rpm copy the signed version and a HEAD request) and report
//!   the result; when confirmed and this copy updates itself, install it as
//!   `install` does (from the download already verified) and restart;
//! - `report`: report the version, the database, the backups and whether the
//!   bundled Stockfish starts, then quit;
//! - `stay`: switch the window's start-up check back on and keep the app open
//!   (at most 10 minutes), to look at what the window does (screenshots).
//!
//! Every start reports how this copy was installed (`install.kind`, from the
//! bundle type the bundler wrote into this copy of the program).
//!
//! The test folder is fixed when the app is built (`EIGHTH_RANK_UPDATE_TEST_DIR`),
//! because the restarted app does not get this process's environment: the
//! Windows installer and macOS's `open` start it afresh.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};
use tauri::{AppHandle, Manager, Runtime};

use crate::commands::AppState;
use crate::engine::{EngineEvent, EventSink};
use crate::updates::{self, InstallProgress, UpdateCheck};

/// How long the bundled Stockfish gets to answer `uci`.
const ENGINE_WAIT: Duration = Duration::from_secs(30);
/// How long `stay` keeps the app open.
const STAY: Duration = Duration::from_secs(600);
/// The window's start-up check (`updates.checkOnStart`).
const CHECK_ON_START: &str = "updates.checkOnStart";

const DIR: &str = env!(
    "EIGHTH_RANK_UPDATE_TEST_DIR",
    "the update-test feature needs EIGHTH_RANK_UPDATE_TEST_DIR (scripts/update-test.mjs sets it)"
);

/// Where the app keeps its data in an update-test build.
pub fn data_dir() -> PathBuf {
    Path::new(DIR).join("data")
}

fn command_file() -> PathBuf {
    Path::new(DIR).join("command")
}

fn read_command() -> String {
    std::fs::read_to_string(command_file())
        .unwrap_or_default()
        .trim()
        .to_owned()
}

fn set_command(command: &str) {
    if let Err(err) = std::fs::write(command_file(), command) {
        log::error!("update test: could not write the command file: {err}");
    }
}

/// Appends one event (a JSON object) to `events.jsonl`, with this process's id.
fn event(mut value: Value) {
    if let Some(map) = value.as_object_mut() {
        map.insert("pid".into(), json!(std::process::id()));
        map.insert("at".into(), json!(crate::now_ms()));
    }
    log::info!("update test: {value}");
    let written = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(Path::new(DIR).join("events.jsonl"))
        .and_then(|mut file| writeln!(file, "{value}"));
    if let Err(err) = written {
        log::error!("update test: could not write an event: {err}");
    }
}

/// Runs the instruction found at start-up, then quits (or restarts).
pub fn start<R: Runtime>(app: AppHandle<R>) {
    let command = read_command();
    let version = app.package_info().version.to_string();
    if command == "stay" {
        // Before the window loads its settings: it checks at start-up.
        let state = app.state::<AppState>();
        if let Err(err) = set_setting(&state, CHECK_ON_START, "true") {
            event(json!({ "event": "stay-failed", "error": err.to_string() }));
        }
    }
    event(json!({
        "event": "started",
        "version": version,
        "command": command,
        "exe": std::env::current_exe().ok(),
        "install": updates::install_support_here(&app),
    }));
    tauri::async_runtime::spawn(async move {
        let code = run(&app, &command, &version).await;
        event(json!({ "event": "exiting", "code": code }));
        app.exit(code);
    });
}

async fn run<R: Runtime>(app: &AppHandle<R>, command: &str, version: &str) -> i32 {
    let state = app.state::<AppState>();
    let mut words = command.split_whitespace();
    match words.next() {
        Some("seed") => {
            let token = words.next().unwrap_or("none");
            let code = match seed(&state, token) {
                Ok(()) => {
                    event(json!({ "event": "seeded", "token": token }));
                    0
                }
                Err(err) => {
                    event(json!({ "event": "seed-failed", "error": err.to_string() }));
                    4
                }
            };
            set_command("idle");
            code
        }
        Some("check") => {
            let code = match updates::check(app, &state.updates).await {
                Ok(result) => {
                    event(json!({ "event": "checked", "result": result }));
                    0
                }
                Err(err) => {
                    event(json!({ "event": "check-failed", "error": err.to_string() }));
                    2
                }
            };
            set_command("idle");
            code
        }
        Some("install") => install(app, &state).await,
        Some("required") => required(app, &state).await,
        Some("stay") => {
            event(json!({ "event": "staying" }));
            tokio::time::sleep(STAY).await;
            set_command("idle");
            0
        }
        Some("report") => {
            report(&state, version).await;
            set_command("idle");
            0
        }
        _ => {
            event(json!({ "event": "idle" }));
            0
        }
    }
}

/// `required`: what the window does with a required update before it blocks
/// (it blocks only when `updates::prepare` confirms the update), then the
/// install from the download already verified.
async fn required<R: Runtime>(app: &AppHandle<R>, state: &AppState) -> i32 {
    let found = match updates::check(app, &state.updates).await {
        Ok(UpdateCheck::Available(found)) => found,
        Ok(other) => {
            event(json!({ "event": "no-update", "result": other }));
            set_command("idle");
            return 0;
        }
        Err(err) => {
            event(json!({ "event": "check-failed", "error": err.to_string() }));
            set_command("idle");
            return 2;
        }
    };
    event(json!({ "event": "update-found", "update": found }));
    match updates::prepare(app, &state.updates).await {
        Ok(prepared) => {
            event(json!({ "event": "required-confirmed", "prepared": prepared }));
        }
        Err(err) => {
            // The window would stay usable and offer the critical dialog (with Later).
            event(json!({ "event": "required-not-confirmed", "error": err.to_string() }));
            set_command("idle");
            return 5;
        }
    }
    if !found.install.can_install {
        // The window would offer the download page and Quit.
        set_command("idle");
        return 0;
    }
    event(json!({ "event": "engine-started", "engine": start_engine(state).await }));
    finish_install(app, state).await
}

async fn install<R: Runtime>(app: &AppHandle<R>, state: &AppState) -> i32 {
    match updates::check(app, &state.updates).await {
        Ok(UpdateCheck::Available(found)) => {
            event(json!({ "event": "update-found", "update": found }));
            event(json!({ "event": "engine-started", "engine": start_engine(state).await }));
        }
        Ok(other) => {
            event(json!({ "event": "no-update", "result": other }));
            set_command("idle");
            return 0;
        }
        Err(err) => {
            event(json!({ "event": "check-failed", "error": err.to_string() }));
            set_command("idle");
            return 2;
        }
    }
    finish_install(app, state).await
}

/// Installs what the last check found, exactly as the Settings page does, and
/// restarts into it.
async fn finish_install<R: Runtime>(app: &AppHandle<R>, state: &AppState) -> i32 {
    let progress = |step: InstallProgress| {
        // Every step but the download percentages.
        if !matches!(step, InstallProgress::Downloading { percent } if percent != Some(100)) {
            event(json!({ "event": "progress", "step": step }));
        }
    };
    let result = async {
        // The install reports the download too, as one already made: said once.
        updates::download(app, &state.updates, |_| {}).await?;
        updates::install(app, state, false, progress, || {
            // On Windows the installer closes this process: the next start (the
            // new version, opened by the installer) reports.
            set_command("report");
            event(json!({ "event": "installing", "enginesRunning": state.sessions.running() }));
        })
        .await
    }
    .await;
    match result {
        Ok(installed) => {
            event(json!({ "event": "installed", "installed": installed }));
            app.restart();
        }
        Err(err) => {
            set_command("idle");
            event(json!({ "event": "install-failed", "error": err.to_string() }));
            3
        }
    }
}

fn set_setting(state: &AppState, key: &str, value_json: &str) -> crate::error::AppResult<()> {
    let db = state
        .db
        .as_ref()
        .map_err(|e| crate::error::AppError::InvalidInput(e.message.clone()))?;
    crate::db::settings::set(&db.lock(), key, value_json, crate::now_ms())
}

fn seed(state: &AppState, token: &str) -> crate::error::AppResult<()> {
    // The window's own start-up check would race the instructions (and
    // download a required update a second time).
    set_setting(state, CHECK_ON_START, "false")?;
    let db = state
        .db
        .as_ref()
        .map_err(|e| crate::error::AppError::InvalidInput(e.message.clone()))?;
    let conn = db.lock();
    crate::db::settings::set(
        &conn,
        "updateTest.marker",
        &json!(token).to_string(),
        crate::now_ms(),
    )?;
    crate::db::games::save(
        &conn,
        &crate::db::games::GameInput {
            id: None,
            status: "finished".into(),
            mode: "two_player".into(),
            white: "White".into(),
            black: "Black".into(),
            engine_setup_json: None,
            start_fen: None,
            pgn: "1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0".into(),
            result: "1-0".into(),
            termination: None,
            ply_count: 7,
        },
        crate::now_ms(),
    )?;
    Ok(())
}

/// Starts the bundled Stockfish as a game does (the registered bundled engine,
/// next to the program) and waits for its `uciok`. It is left running.
async fn start_engine(state: &AppState) -> Value {
    match try_start_engine(state).await {
        Ok(value) => value,
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

async fn try_start_engine(state: &AppState) -> Result<Value, String> {
    let record = {
        let db = state.db.as_ref().map_err(|e| e.message.clone())?;
        crate::db::engines::list(&db.lock())
            .map_err(|e| e.to_string())?
            .into_iter()
            .find(|e| e.is_bundled)
            .ok_or("no bundled engine is registered")?
    };
    let program =
        crate::engine::paths::program_for(&record, &state.exe_dir).map_err(|e| e.to_string())?;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let sink: EventSink = Arc::new(move |e| {
        let _ = tx.send(e);
    });
    let id = state
        .sessions
        .start(&program, &[], sink)
        .map_err(|e| e.to_string())?;
    state
        .sessions
        .send(id, "uci")
        .await
        .map_err(|e| e.to_string())?;
    let answer = async {
        while let Some(event) = rx.recv().await {
            match event {
                EngineEvent::Line { line } if line == "uciok" => return Ok(()),
                EngineEvent::Exited { code } => return Err(format!("it exited ({code:?})")),
                _ => {}
            }
        }
        Err("its output ended".to_owned())
    };
    tokio::time::timeout(ENGINE_WAIT, answer)
        .await
        .map_err(|_| format!("no uciok within {} s", ENGINE_WAIT.as_secs()))??;
    Ok(json!({
        "ok": true,
        "program": program,
        "pid": state.sessions.pid(id),
    }))
}

async fn report(state: &AppState, version: &str) {
    let database = match state.db.as_ref() {
        Ok(db) => {
            let conn = db.lock();
            let marker: Option<String> = conn
                .query_row(
                    "SELECT value FROM settings WHERE key = 'updateTest.marker'",
                    [],
                    |r| r.get(0),
                )
                .ok();
            let games: i64 = conn
                .query_row("SELECT count(*) FROM games", [], |r| r.get(0))
                .unwrap_or(-1);
            json!({
                "ok": true,
                "schema": crate::db::user_version(&conn).ok(),
                "integrity": crate::db::integrity_check(&conn).is_ok(),
                "marker": marker,
                "games": games,
            })
        }
        Err(err) => json!({ "ok": false, "error": err.message }),
    };
    let backups: Vec<Value> = std::fs::read_dir(state.data_dir.join(crate::db::BACKUPS_DIR_NAME))
        .map(|entries| {
            entries
                .flatten()
                .map(|e| {
                    json!({
                        "name": e.file_name().to_string_lossy(),
                        "bytes": e.metadata().map(|m| m.len()).unwrap_or(0),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    event(json!({
        "event": "report",
        "version": version,
        "appInfoVersion": state.version,
        "database": database,
        "backups": backups,
        "engine": start_engine(state).await,
    }));
}

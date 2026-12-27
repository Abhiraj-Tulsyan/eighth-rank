//! Commands exposed on both desktop and Android. Keep the IPC names, inputs
//! and return types identical so both use the same generated TS bindings.
use super::{AppState, resolve_engine_program};
use crate::db::custom_puzzles;
use crate::db::my_puzzles::{self, Day};
use crate::db::{engines, vision};
use crate::db::{games, puzzles as db_puzzles, settings};
use crate::engine::{self, EngineEvent, EventSink};
use crate::error::CommandError;
use crate::now_ms;
use crate::puzzles::{Puzzle, PuzzleFilter, PuzzleRound, RoundFilter, ThemeCount};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;
use tauri::ipc::Channel;

/// All stored settings. Keys without a stored value use the frontend defaults.
#[tauri::command]
pub async fn settings_get_all(
    state: State<'_, AppState>,
) -> Result<Vec<settings::SettingEntry>, CommandError> {
    Ok(settings::get_all(&state.db()?.lock())?)
}

/// Stores one setting. `value_json` must be valid JSON.
#[tauri::command]
pub async fn settings_set(
    state: State<'_, AppState>,
    key: String,
    value_json: String,
) -> Result<(), CommandError> {
    Ok(settings::set(
        &state.db()?.lock(),
        &key,
        &value_json,
        now_ms(),
    )?)
}

/// What players of `rating` would play (maia.rs): `fens` are the positions of
/// the game so far, oldest first; `moves` the legal moves in the last one.
#[tauri::command]
pub async fn maia_answer(
    state: State<'_, AppState>,
    fens: Vec<String>,
    moves: Vec<String>,
    rating: u32,
) -> Result<crate::maia::MaiaAnswer, CommandError> {
    let (maia, file) = (state.maia.clone(), state.maia_file());
    // Reading the network and running it take too long for the async threads.
    tauri::async_runtime::spawn_blocking(move || maia.answer(file, &fens, &moves, rating))
        .await
        .map_err(|e| crate::error::AppError::Engine(format!("Maia: {e}")))?
        .map_err(Into::into)
}

/// Saves a game (new when `id` is empty) and returns its id.
#[tauri::command]
pub async fn games_save(
    state: State<'_, AppState>,
    input: games::GameInput,
) -> Result<String, CommandError> {
    Ok(games::save(&state.db()?.lock(), &input, now_ms())?)
}

/// Saved games, most recently played first; with `search`, only those whose
/// board name, game id, online game id or a player's name holds it.
#[tauri::command]
pub async fn games_list(
    state: State<'_, AppState>,
    limit: u32,
    offset: u32,
    search: Option<String>,
    opponent: Option<games::GameOpponent>,
) -> Result<Vec<games::GameSummary>, CommandError> {
    Ok(games::list(
        &state.db()?.lock(),
        limit,
        offset,
        opponent,
        search.as_deref(),
    )?)
}

/// One saved game with its moves (PGN).
#[tauri::command]
pub async fn games_get(
    state: State<'_, AppState>,
    id: String,
) -> Result<games::GameRecord, CommandError> {
    Ok(games::get(&state.db()?.lock(), &id)?)
}

/// The next puzzle to play: unsolved ones first. `None` if nothing matches the filter.
#[tauri::command]
pub async fn puzzles_next(
    state: State<'_, AppState>,
    filter: PuzzleFilter,
) -> Result<Option<Puzzle>, CommandError> {
    let store = state.puzzles().await?;
    let db = state.db()?.lock();
    Ok(store
        .as_ref()
        .expect("opened above")
        .next(&filter, |ids| db_puzzles::solved_among(&db, ids))?)
}

/// Records one go at a puzzle (solved = without a wrong move or the solution).
#[tauri::command]
pub async fn puzzles_record(
    state: State<'_, AppState>,
    puzzle_id: String,
    solved: bool,
) -> Result<db_puzzles::PuzzleProgress, CommandError> {
    Ok(db_puzzles::record(
        &state.db()?.lock(),
        &puzzle_id,
        solved,
        now_ms(),
    )?)
}

/// The most recent unfinished game, to continue it.
#[tauri::command]
pub async fn games_latest_unfinished(
    state: State<'_, AppState>,
    opponent: Option<games::GameOpponent>,
) -> Result<Option<games::GameRecord>, CommandError> {
    Ok(games::latest_unfinished(&state.db()?.lock(), opponent)?)
}

/// Every theme of the puzzle set and how many puzzles have it.
#[tauri::command]
pub async fn puzzles_themes(state: State<'_, AppState>) -> Result<Vec<ThemeCount>, CommandError> {
    Ok(state
        .puzzles()
        .await?
        .as_ref()
        .expect("opened above")
        .themes()?)
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct RatingRange {
    pub min: i64,
    pub max: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct LevelStats {
    pub total: i64,
    pub solved: i64,
}

/// For each rating range: how many puzzles there are and how many you solved.
#[tauri::command]
pub async fn puzzles_stats(
    state: State<'_, AppState>,
    levels: Vec<RatingRange>,
) -> Result<Vec<LevelStats>, CommandError> {
    let ids = db_puzzles::solved_ids(&state.db()?.lock())?;
    let store = state.puzzles().await?;
    let store = store.as_ref().expect("opened above");
    let solved_ratings = store.ratings_of(&ids)?;
    levels
        .iter()
        .map(|l| {
            Ok(LevelStats {
                total: store.count_rated(l.min, l.max)?,
                solved: solved_ratings
                    .iter()
                    .filter(|r| (l.min..=l.max).contains(*r))
                    .count() as i64,
            })
        })
        .collect()
}

/// Forgets one puzzle (it counts as new again and can come back later). True if it was known.
#[tauri::command]
pub async fn puzzles_forget(
    state: State<'_, AppState>,
    puzzle_id: String,
) -> Result<bool, CommandError> {
    Ok(db_puzzles::forget(&state.db()?.lock(), &puzzle_id)?)
}

/// Registered engines, bundled ones first.
#[tauri::command]
pub async fn engines_list(
    state: State<'_, AppState>,
) -> Result<Vec<engines::EngineRecord>, CommandError> {
    Ok(engines::list(&state.db()?.lock())?)
}

/// Starts a registered engine. Its output is streamed on `on_event`.
/// Returns the session id used by `engine_send` / `engine_stop`.
#[tauri::command]
pub async fn engine_start(
    state: State<'_, AppState>,
    engine_id: i64,
    on_event: Channel<EngineEvent>,
) -> Result<u32, CommandError> {
    #[cfg(not(target_os = "android"))]
    if state.updates.is_replacing() {
        return Err(crate::error::AppError::Engine(
            "8th Rank is installing an update; engines start again after the restart".into(),
        )
        .into());
    }
    let program = resolve_engine_program(&state, engine_id)?;
    let sink: EventSink = Arc::new(move |event| {
        let _ = on_event.send(event);
    });
    log::info!("starting engine {engine_id}: {}", program.display());
    Ok(state.sessions.start(&program, &[], sink)?)
}

/// Sends one UCI command line to a running engine.
#[tauri::command]
pub async fn engine_send(
    state: State<'_, AppState>,
    session_id: u32,
    line: String,
) -> Result<(), CommandError> {
    Ok(state.sessions.send(session_id, &line).await?)
}

/// Asks an engine to quit (killed if it does not exit within a second).
#[tauri::command]
pub async fn engine_stop(state: State<'_, AppState>, session_id: u32) -> Result<(), CommandError> {
    Ok(state.sessions.stop(session_id, engine::QUIT_GRACE).await?)
}

/// Prepares the report of an error the window met (docs/error-reports.md):
/// scrubbed, cut to the format's limits and fingerprinted, with this app's
/// version and system. `None` when this error was already sent from this
/// version (it is not offered again).
#[tauri::command]
pub fn error_report_prepare(
    state: State<'_, AppState>,
    kind: crate::error_reports::ReportKind,
    module: String,
    message: String,
    stack: String,
) -> Option<crate::error_reports::Report> {
    use crate::error_reports as reports;
    let report = reports::prepare(
        reports::app_info(&state.version, crate::install::InstallKind::current()),
        kind,
        &module,
        &message,
        &stack,
        &reports::Personal::here(),
        reports::test_mode(),
    );
    (!reports::was_sent(&state.data_dir, &report)).then_some(report)
}

/// What "Report an issue" and "Request a feature" add to the person's words
/// (docs/error-reports.md): the app's version, the system and the processor type.
#[tauri::command]
pub fn user_report_about(
    state: State<'_, AppState>,
) -> crate::error_reports::user_reports::UserReportApp {
    crate::error_reports::user_reports::about(&state.version)
}

/// Reports waiting for the person's choice (Rust panics), oldest first.
#[tauri::command]
pub fn error_reports_pending(state: State<'_, AppState>) -> Vec<crate::error_reports::Report> {
    crate::error_reports::pending(&state.data_dir)
}

/// The person chose not to send a waiting report.
#[tauri::command]
pub fn error_report_forget(
    state: State<'_, AppState>,
    fingerprint: String,
) -> Result<(), CommandError> {
    Ok(crate::error_reports::forget(&state.data_dir, &fingerprint)?)
}

/// Learn → Tactics and mates: one round of puzzles of a step, easiest first
/// (no puzzle twice in a round, and none shared by two rounds).
#[tauri::command]
pub async fn puzzles_round(
    state: State<'_, AppState>,
    filter: RoundFilter,
) -> Result<PuzzleRound, CommandError> {
    Ok(state
        .puzzles()
        .await?
        .as_ref()
        .expect("opened above")
        .round(&filter)?)
}

/// Saves a finished (or stopped) Board vision session with its answers.
#[tauri::command]
pub async fn vision_save_session(
    state: State<'_, AppState>,
    session: vision::VisionSessionInput,
) -> Result<vision::VisionSessionSummary, CommandError> {
    Ok(vision::save(&state.db()?.lock(), &session)?)
}

/// A Board vision drill's recent answers (oldest first) and last sessions (newest first).
#[tauri::command]
pub async fn vision_progress(
    state: State<'_, AppState>,
    drill: String,
) -> Result<vision::VisionProgress, CommandError> {
    Ok(vision::progress(&state.db()?.lock(), &drill)?)
}

/// The latest session of every Board vision drill tried.
#[tauri::command]
pub async fn vision_overview(
    state: State<'_, AppState>,
) -> Result<Vec<vision::VisionSessionSummary>, CommandError> {
    Ok(vision::latest_per_drill(&state.db()?.lock())?)
}

/// Saves the puzzles a game review made from your mistakes, due `today` (your
/// calendar day, 'YYYY-MM-DD'). A mistake already kept is not saved twice: it
/// is due again today, from the start.
#[tauri::command]
pub async fn my_puzzles_save(
    state: State<'_, AppState>,
    puzzles: Vec<my_puzzles::NewPersonalPuzzle>,
    today: String,
) -> Result<my_puzzles::SaveReport, CommandError> {
    let today = Day::parse(&today)?;
    Ok(my_puzzles::save(
        &state.db()?.lock(),
        &puzzles,
        today,
        now_ms(),
    )?)
}

/// Every puzzle made from your games: the ones to learn, soonest due first, then the learned ones.
#[tauri::command]
pub async fn my_puzzles_list(
    state: State<'_, AppState>,
) -> Result<Vec<my_puzzles::PersonalPuzzle>, CommandError> {
    Ok(my_puzzles::list(&state.db()?.lock())?)
}

/// How many of your puzzles are due `today` (your calendar day, 'YYYY-MM-DD').
#[tauri::command]
pub async fn my_puzzles_due_count(
    state: State<'_, AppState>,
    today: String,
) -> Result<u32, CommandError> {
    let today = Day::parse(&today)?;
    Ok(my_puzzles::due_count(&state.db()?.lock(), today)?)
}

/// Records a try at a due puzzle and returns it with its next day (none once learned).
#[tauri::command]
pub async fn my_puzzles_record(
    state: State<'_, AppState>,
    id: String,
    result: my_puzzles::ReviewResult,
    time_ms: u32,
    today: String,
) -> Result<my_puzzles::PersonalPuzzle, CommandError> {
    let today = Day::parse(&today)?;
    Ok(my_puzzles::record(
        &state.db()?.lock(),
        &id,
        result,
        time_ms,
        today,
        now_ms(),
    )?)
}

/// Deletes one of your puzzles and its tries. False if there was none.
#[tauri::command]
pub async fn my_puzzles_delete(
    state: State<'_, AppState>,
    id: String,
) -> Result<bool, CommandError> {
    Ok(my_puzzles::delete(&state.db()?.lock(), &id)?)
}

/// Every puzzle you made, the newest first.
#[tauri::command]
pub async fn custom_puzzles_list(
    state: State<'_, AppState>,
) -> Result<Vec<custom_puzzles::CustomPuzzle>, CommandError> {
    Ok(custom_puzzles::list(&state.db()?.lock())?)
}

/// Saves a puzzle you made and returns it with its id.
#[tauri::command]
pub async fn custom_puzzles_create(
    state: State<'_, AppState>,
    puzzle: custom_puzzles::CustomPuzzleInput,
) -> Result<custom_puzzles::CustomPuzzle, CommandError> {
    Ok(custom_puzzles::create(
        &state.db()?.lock(),
        &puzzle,
        now_ms(),
    )?)
}

/// Replaces the name, position, solution and note of a puzzle you made.
#[tauri::command]
pub async fn custom_puzzles_update(
    state: State<'_, AppState>,
    id: String,
    puzzle: custom_puzzles::CustomPuzzleInput,
) -> Result<custom_puzzles::CustomPuzzle, CommandError> {
    Ok(custom_puzzles::update(
        &state.db()?.lock(),
        &id,
        &puzzle,
        now_ms(),
    )?)
}

/// Deletes a puzzle you made. False if there was none.
#[tauri::command]
pub async fn custom_puzzles_delete(
    state: State<'_, AppState>,
    id: String,
) -> Result<bool, CommandError> {
    Ok(custom_puzzles::delete(&state.db()?.lock(), &id)?)
}

/// Deletes a saved game. Returns false if it did not exist.
#[tauri::command]
pub async fn games_delete(state: State<'_, AppState>, id: String) -> Result<bool, CommandError> {
    Ok(games::delete(&state.db()?.lock(), &id)?)
}

/// How many finished games are older than `years` (0 = none).
#[tauri::command]
pub async fn games_count_older_than(
    state: State<'_, AppState>,
    years: u32,
) -> Result<u32, CommandError> {
    Ok(games::count_finished_older_than(
        &state.db()?.lock(),
        years,
        now_ms(),
    )?)
}

/// Deletes finished games older than `years` (0 = keep all). Returns how many.
#[tauri::command]
pub async fn games_purge_older_than(
    state: State<'_, AppState>,
    years: u32,
) -> Result<u32, CommandError> {
    Ok(games::purge_finished_older_than(
        &state.db()?.lock(),
        years,
        now_ms(),
    )?)
}

/// Sends a report, exactly as it was shown, to the relay; then it is not
/// offered again in this version, and a waiting copy (a panic's) is removed.
#[tauri::command]
pub async fn error_report_send(
    state: State<'_, AppState>,
    report: crate::error_reports::Report,
) -> Result<crate::error_reports::ReportSent, CommandError> {
    use crate::error_reports as reports;
    if cfg!(all(target_os = "android", debug_assertions)) {
        return Err(crate::error::AppError::ErrorReport(
            "Reports are disabled in previews.".into(),
        )
        .into());
    }
    let to_send = report.clone();
    let relay = state.report_relay.clone();
    let sent = tauri::async_runtime::spawn_blocking(move || reports::send_to(&relay, &to_send))
        .await
        .map_err(|e| crate::error::AppError::ErrorReport(e.to_string()))??;
    reports::mark_sent(&state.data_dir, &report)?;
    reports::forget(&state.data_dir, &report.error.fingerprint)?;
    log::info!("error report sent: issue {}", sent.issue);
    Ok(sent)
}

/// "Report an issue" (`kind` issue) and "Request a feature" (`kind`
/// feature): sends the title and description, with only what
/// `user_report_about` gives, to the relay, which files a public issue.
/// Refused (invalidInput) when a text is empty or too long.
#[tauri::command]
pub async fn user_report_send(
    state: State<'_, AppState>,
    title: String,
    description: String,
    kind: crate::error_reports::user_reports::UserReportKind,
) -> Result<crate::error_reports::user_reports::UserReportOutcome, CommandError> {
    use crate::error_reports::user_reports as reports;
    if cfg!(all(target_os = "android", debug_assertions)) {
        return Err(crate::error::AppError::ErrorReport(
            "Reports are disabled in previews.".into(),
        )
        .into());
    }
    let report = reports::prepare(
        reports::about(&state.version),
        kind,
        &title,
        &description,
        crate::error_reports::test_mode(),
    )?;
    let relay = reports::issue_url(&state.report_relay);
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        reports::send_to(&relay, &report, crate::error_reports::SEND_TIMEOUT)
    })
    .await
    .map_err(|e| crate::error::AppError::ErrorReport(e.to_string()))?;
    if let reports::UserReportOutcome::Sent { issue, .. } = &outcome {
        log::info!("user report ({kind:?}) sent: issue {issue}");
    }
    Ok(outcome)
}

/// The speech sounds (IPA, no stress marks) of each phrase, for matching what
/// was heard to the legal moves by sound. Empty strings where this build has
/// no phonemizer (Intel macOS): the frontend then matches by words only.
#[tauri::command]
pub async fn voice_sounds(
    state: State<'_, AppState>,
    texts: Vec<String>,
) -> Result<Vec<String>, CommandError> {
    #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
    {
        let sounds = {
            let mut loaded = state.voice.sounds.lock().unwrap_or_else(|e| e.into_inner());
            match loaded.as_ref() {
                Some(s) => Arc::clone(s),
                None => {
                    let s = Arc::new(crate::voice::sounds::Sounds::load(&state.data_dir)?);
                    *loaded = Some(Arc::clone(&s));
                    s
                }
            }
        };
        let out = tauri::async_runtime::spawn_blocking(move || {
            texts
                .iter()
                .map(|t| sounds.of(t))
                .collect::<crate::error::AppResult<Vec<String>>>()
        })
        .await
        .map_err(|e| CommandError::from(crate::error::AppError::Speech(e.to_string())))??;
        Ok(out)
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        let _ = &state;
        Ok(vec![String::new(); texts.len()])
    }
}

//! Functions the frontend can call (the app's "API routes").
//! TypeScript bindings are generated from these signatures into
//! `src/lib/bindings.ts` — never edit that file by hand.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::State;
use tauri::ipc::Channel;

use crate::db::custom_puzzles;
use crate::db::my_puzzles::{self, Day};
use crate::db::puzzles as db_puzzles;
use crate::db::vision;
use crate::db::{self, Db, StartupReport, engines, games, settings};
use crate::engine::{self, EngineEvent, EngineSessions, EventSink};
use crate::error::{CommandError, ErrorKind};
use crate::now_ms;
use crate::online::classroom::{Classroom, ClassroomEvent, ClassroomStart, ClassroomUpdate};
use crate::online::events::GameId;
use crate::puzzles::{Puzzle, PuzzleFilter, PuzzleRound, PuzzleStore, RoundFilter, ThemeCount};

/// Everything the commands share. Created once at startup.
pub struct AppState {
    /// `Err` if the database could not be opened safely (too new, corrupt, …).
    /// The app still starts so it can show the user what happened.
    pub db: Result<Db, CommandError>,
    pub startup: Option<StartupReport>,
    pub sessions: EngineSessions,
    pub data_dir: PathBuf,
    pub exe_dir: PathBuf,
    /// The bundled puzzle set (resources/puzzles.tsv.gz).
    pub puzzles_source: PathBuf,
    /// Opened the first time puzzles are asked for (building it takes a moment).
    puzzle_store: std::sync::Mutex<Option<PuzzleStore>>,
    pub voice: crate::voice::VoiceState,
    /// The app's version, as the updater compares it (tauri.conf.json).
    pub version: String,
    /// The update found by the last check, and whether one is being installed.
    pub updates: crate::updates::UpdateState,
    /// Online play with a friend: the running session, if any.
    pub online: crate::online::manager::Online,
    pub classroom: Classroom,
    /// Where error reports go (the relay's `/report`; "Report an issue" uses
    /// its `/issue`): the relay built into the app, or EIGHTH_RANK_ERROR_REPORTS_URL.
    pub report_relay: String,
}

impl AppState {
    /// Sets the version shown and compared by the updater (the app's package
    /// version from tauri.conf.json; the crate version until then).
    pub fn with_version(mut self, version: String) -> AppState {
        self.version = version;
        self
    }

    /// Sends error reports and user reports to the relay at `url` (tests: a local server).
    pub fn with_report_relay(mut self, url: String) -> AppState {
        self.report_relay = url;
        self
    }

    /// Sets where the bundled puzzle set is (the app's resource folder).
    pub fn with_puzzles_source(mut self, path: PathBuf) -> AppState {
        self.puzzles_source = path;
        self
    }

    /// The puzzle store, built from the bundled set on first use.
    fn puzzles(&self) -> Result<std::sync::MutexGuard<'_, Option<PuzzleStore>>, CommandError> {
        let mut guard = self.puzzle_store.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            let path = self.data_dir.join(crate::puzzles::STORE_FILE_NAME);
            log::info!("opening puzzles from {}", self.puzzles_source.display());
            *guard = Some(PuzzleStore::open(&path, &self.puzzles_source)?);
        }
        Ok(guard)
    }

    pub fn open(data_dir: PathBuf, exe_dir: PathBuf, now_ms: i64) -> AppState {
        let db_path = data_dir.join(db::DB_FILE_NAME);
        let backups = data_dir.join(db::BACKUPS_DIR_NAME);
        let opened = db::open(&db_path, &backups, now_ms).and_then(|(conn, report)| {
            engines::ensure_bundled(&conn, now_ms)?;
            let removed = games::apply_retention(&conn, now_ms)?;
            if removed > 0 {
                log::info!("removed {removed} finished games older than the retention setting");
            }
            Ok((conn, report))
        });
        let (db, startup) = match opened {
            Ok((conn, report)) => {
                log::info!(
                    "database ready: schema {} (migrated from {:?}, backup {:?})",
                    report.schema_version,
                    report.migrated_from,
                    report.backup
                );
                (Ok(Db::new(conn)), Some(report))
            }
            Err(err) => {
                log::error!("database unavailable: {err}");
                (Err(CommandError::from(err)), None)
            }
        };
        AppState {
            db,
            startup,
            sessions: EngineSessions::new(),
            puzzles_source: exe_dir.join("resources").join("puzzles.tsv.gz"),
            puzzle_store: std::sync::Mutex::new(None),
            data_dir,
            exe_dir,
            voice: crate::voice::VoiceState::default(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            updates: crate::updates::UpdateState::default(),
            online: crate::online::manager::Online::default(),
            classroom: Classroom::default(),
            report_relay: crate::error_reports::relay_url(),
        }
    }

    fn db(&self) -> Result<&Db, CommandError> {
        self.db.as_ref().map_err(Clone::clone)
    }
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseStatus {
    pub ok: bool,
    pub schema_version: Option<u32>,
    /// Set if migrations ran at this startup (0 = a new database was created).
    pub migrated_from: Option<u32>,
    /// The verified backup taken before migrating, if any.
    pub backup_path: Option<String>,
    pub error: Option<CommandError>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub data_dir: String,
    pub database: DatabaseStatus,
}

fn to_u32(v: usize) -> u32 {
    u32::try_from(v).unwrap_or(u32::MAX)
}

pub fn app_info_for(state: &AppState) -> AppInfo {
    let database = match (&state.db, &state.startup) {
        (Ok(_), Some(report)) => DatabaseStatus {
            ok: true,
            schema_version: Some(to_u32(report.schema_version)),
            migrated_from: report.migrated_from.map(to_u32),
            backup_path: report.backup.as_ref().map(|p| p.display().to_string()),
            error: None,
        },
        (Err(err), _) => DatabaseStatus {
            ok: false,
            schema_version: None,
            migrated_from: None,
            backup_path: None,
            error: Some(err.clone()),
        },
        (Ok(_), None) => DatabaseStatus {
            ok: false,
            schema_version: None,
            migrated_from: None,
            backup_path: None,
            error: Some(CommandError {
                kind: ErrorKind::Database,
                message: "database opened without a startup report".into(),
            }),
        },
    };
    AppInfo {
        version: state.version.clone(),
        data_dir: state.data_dir.display().to_string(),
        database,
    }
}

/// App version, data folder and database health.
#[tauri::command]
pub async fn app_info(state: State<'_, AppState>) -> Result<AppInfo, CommandError> {
    Ok(app_info_for(&state))
}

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

/// Saves a game (new when `id` is empty) and returns its id.
#[tauri::command]
pub async fn games_save(
    state: State<'_, AppState>,
    input: games::GameInput,
) -> Result<String, CommandError> {
    Ok(games::save(&state.db()?.lock(), &input, now_ms())?)
}

/// Saves an online game under its online game id (the same on both apps)
/// and returns its row's id: the game's one row, made by the first save.
/// `board` and `name`: the board it is played on, and the board's name, which
/// only this computer knows (shown and searched in Games).
#[tauri::command]
pub async fn games_save_online(
    state: State<'_, AppState>,
    input: games::GameInput,
    online_game_id: String,
    board: GameId,
    name: String,
) -> Result<String, CommandError> {
    Ok(games::save_online(
        &state.db()?.lock(),
        &input,
        &online_game_id,
        board.as_str(),
        &name,
        now_ms(),
    )?)
}

/// Saved games, most recently played first; with `search`, only those whose
/// board name, game id, online game id or a player's name holds it.
#[tauri::command]
pub async fn games_list(
    state: State<'_, AppState>,
    limit: u32,
    offset: u32,
    search: Option<String>,
) -> Result<Vec<games::GameSummary>, CommandError> {
    Ok(games::list(
        &state.db()?.lock(),
        limit,
        offset,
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
    let store = state.puzzles()?;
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

/// Learn → Tactics and mates: one round of puzzles of a step, easiest first
/// (no puzzle twice in a round, and none shared by two rounds).
#[tauri::command]
pub async fn puzzles_round(
    state: State<'_, AppState>,
    filter: RoundFilter,
) -> Result<PuzzleRound, CommandError> {
    Ok(state
        .puzzles()?
        .as_ref()
        .expect("opened above")
        .round(&filter)?)
}

/// Every theme of the puzzle set and how many puzzles have it.
#[tauri::command]
pub async fn puzzles_themes(state: State<'_, AppState>) -> Result<Vec<ThemeCount>, CommandError> {
    Ok(state.puzzles()?.as_ref().expect("opened above").themes()?)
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
    let solved_ratings = {
        let ids = db_puzzles::solved_ids(&state.db()?.lock())?;
        state
            .puzzles()?
            .as_ref()
            .expect("opened above")
            .ratings_of(&ids)?
    };
    let store = state.puzzles()?;
    let store = store.as_ref().expect("opened above");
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

/// The most recent unfinished game, to continue it.
#[tauri::command]
pub async fn games_latest_unfinished(
    state: State<'_, AppState>,
) -> Result<Option<games::GameRecord>, CommandError> {
    Ok(games::latest_unfinished(&state.db()?.lock())?)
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

/// Registered engines, bundled ones first.
#[tauri::command]
pub async fn engines_list(
    state: State<'_, AppState>,
) -> Result<Vec<engines::EngineRecord>, CommandError> {
    Ok(engines::list(&state.db()?.lock())?)
}

pub fn resolve_engine_program(state: &AppState, engine_id: i64) -> Result<PathBuf, CommandError> {
    let record = engines::get(&state.db()?.lock(), engine_id)?;
    Ok(engine::paths::program_for(&record, &state.exe_dir)?)
}

/// Starts a registered engine. Its output is streamed on `on_event`.
/// Returns the session id used by `engine_send` / `engine_stop`.
#[tauri::command]
pub async fn engine_start(
    state: State<'_, AppState>,
    engine_id: i64,
    on_event: Channel<EngineEvent>,
) -> Result<u32, CommandError> {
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

/// Says `text` out loud: in the app's own voice once the voice pack is
/// downloaded, otherwise with the system speech service (Linux; Windows and
/// macOS speak from the webview until then).
#[tauri::command]
pub async fn speech_say(state: State<'_, AppState>, text: String) -> Result<(), CommandError> {
    let data_dir = state.data_dir.clone();
    #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
    let speaker = Arc::clone(&state.voice.speaker);
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
        if speaker.say(&data_dir, &text)? {
            return Ok(());
        }
        let _ = &data_dir;
        crate::speech::say_with(crate::speech::SPD_SAY, &text)
    })
    .await
    .map_err(|e| CommandError::from(crate::error::AppError::Speech(e.to_string())))??;
    Ok(())
}

/// Stops anything being said (before listening, so the microphone does not
/// hear the app).
#[tauri::command]
pub async fn speech_stop(state: State<'_, AppState>) -> Result<(), CommandError> {
    #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
    state.voice.speaker.player.stop();
    let _ = &state;
    if cfg!(target_os = "linux") {
        // The system voice, if it is the one speaking; nothing to stop is fine.
        let _ = tauri::async_runtime::spawn_blocking(|| {
            crate::speech::stop_with(crate::speech::SPD_SAY)
        })
        .await;
    }
    Ok(())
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

/// What blindfold voice has on this computer: listening and speaking.
#[tauri::command]
pub async fn voice_status(
    state: State<'_, AppState>,
) -> Result<crate::voice::pack::VoiceStatus, CommandError> {
    Ok(crate::voice::pack::status(&state.data_dir))
}

/// Downloads what blindfold voice still needs, once; every file is checked
/// against its published size and SHA-256. `on_progress` gets the overall percentage.
#[tauri::command]
pub async fn voice_download(
    state: State<'_, AppState>,
    on_progress: Channel<u32>,
) -> Result<(), CommandError> {
    let data_dir = state.data_dir.clone();
    let cancel = Arc::clone(&state.voice.cancel);
    cancel.store(false, std::sync::atomic::Ordering::Relaxed);
    tauri::async_runtime::spawn_blocking(move || {
        crate::voice::pack::download_missing(
            &data_dir,
            &crate::voice::pack::all_files(),
            &cancel,
            |percent| {
                let _ = on_progress.send(percent);
            },
            crate::voice::pack::fetch_https,
        )
    })
    .await
    .map_err(|e| CommandError::from(crate::error::AppError::Speech(e.to_string())))??;
    Ok(())
}

/// Listens to the room for two seconds while the player stays quiet: the
/// noise removal learns the room, and the room's level (RMS, 0–1) is returned.
#[tauri::command]
pub async fn voice_calibrate(
    state: State<'_, AppState>,
    on_event: Channel<ListenEvent>,
) -> Result<f32, CommandError> {
    let cancel = Arc::clone(&state.voice.cancel);
    cancel.store(false, std::sync::atomic::Ordering::Relaxed);
    let denoiser = Arc::clone(&state.voice.denoiser);
    tauri::async_runtime::spawn_blocking(move || {
        let mut denoiser = denoiser.lock().unwrap_or_else(|e| e.into_inner());
        crate::voice::mic::measure_room(2_000, &cancel, &mut denoiser, |level| {
            let _ = on_event.send(ListenEvent::Level { level });
        })
    })
    .await
    .map_err(|e| CommandError::from(crate::error::AppError::Speech(e.to_string())))?
    .map_err(CommandError::from)
}

/// What the microphone has heard while listening.
#[derive(Debug, Clone, Copy, Serialize, specta::Type)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum ListenEvent {
    /// The player started speaking.
    Speaking,
    /// They stopped: the words are being worked out.
    Thinking,
    /// How loud the microphone is now (RMS, 0–1), about ten times a second.
    Level { level: f32 },
}

/// The microphone and speaker in use, for the microphone check.
#[tauri::command]
pub async fn voice_devices() -> Result<crate::voice::devices::AudioDevices, CommandError> {
    tauri::async_runtime::spawn_blocking(crate::voice::devices::current)
        .await
        .map_err(|e| CommandError::from(crate::error::AppError::Speech(e.to_string())))
}

/// Listens for one phrase and returns its words ("" if nothing was said or
/// listening was cancelled). Stops by itself after the player stops talking.
#[tauri::command]
pub async fn voice_listen(
    state: State<'_, AppState>,
    on_event: Channel<ListenEvent>,
) -> Result<String, CommandError> {
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        let _ = (&state, &on_event);
        Err(CommandError::from(crate::error::AppError::Speech(
            "listening is not available on Intel Macs yet".into(),
        )))
    }
    #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
    {
        listen_with_model(state, on_event).await
    }
}

/// `voice_listen` where the speech model runs (everywhere but Intel macOS,
/// which has no prebuilt ONNX Runtime): none of this is compiled there.
#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
async fn listen_with_model(
    state: State<'_, AppState>,
    on_event: Channel<ListenEvent>,
) -> Result<String, CommandError> {
    use std::sync::atomic::Ordering;
    let listener = state.voice.listener(&state.data_dir)?;
    state.voice.speaker.player.stop(); // the microphone must not hear the app's own voice
    if state.voice.busy.swap(true, Ordering::SeqCst) {
        return Err(CommandError::from(crate::error::AppError::InvalidInput(
            "already listening".into(),
        )));
    }
    let cancel = Arc::clone(&state.voice.cancel);
    cancel.store(false, Ordering::Relaxed);
    let denoiser = Arc::clone(&state.voice.denoiser);
    let heard = tauri::async_runtime::spawn_blocking(move || -> crate::error::AppResult<String> {
        let mut denoiser = denoiser.lock().unwrap_or_else(|e| e.into_inner());
        let audio = crate::voice::mic::record_phrase(
            &crate::voice::mic::LIMITS,
            &cancel,
            &mut denoiser,
            |e| match e {
                crate::voice::mic::MicEvent::Heard(crate::voice::audio::Heard::Speaking) => {
                    let _ = on_event.send(ListenEvent::Speaking);
                }
                crate::voice::mic::MicEvent::Level(level) => {
                    let _ = on_event.send(ListenEvent::Level { level });
                }
                crate::voice::mic::MicEvent::Heard(_) => {}
            },
        )?;
        // Too little speech is not a move: the model invents words from a blip of noise.
        if audio.len() < crate::voice::cohere::MIN_SPEECH_SAMPLES || cancel.load(Ordering::Relaxed)
        {
            return Ok(String::new());
        }
        let _ = on_event.send(ListenEvent::Thinking);
        listener
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .transcribe(&audio)
    })
    .await;
    state.voice.busy.store(false, Ordering::SeqCst);
    Ok(heard.map_err(|e| CommandError::from(crate::error::AppError::Speech(e.to_string())))??)
}

/// Stops listening (or a model download) early.
#[tauri::command]
pub async fn voice_cancel(state: State<'_, AppState>) -> Result<(), CommandError> {
    state
        .voice
        .cancel
        .store(true, std::sync::atomic::Ordering::Relaxed);
    Ok(())
}

/// Asks GitHub whether a newer version of 8th Rank is published. Only the
/// release's small `latest.json` file is fetched; nothing is sent.
#[tauri::command]
pub async fn update_check<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
) -> Result<crate::updates::UpdateCheck, CommandError> {
    Ok(crate::updates::check(&app, &state.updates).await?)
}

/// A required update found by the last `update_check` (docs/signing.md,
/// "Required updates"): confirms it is genuine before the window blocks.
/// Copies that update themselves download it and check its signature (the
/// download is kept for `update_install`); .deb and .rpm copies check the
/// release key's signature of that version in latest.json and that the file
/// is on the server. Fails (and the window stays usable) when offline, when
/// the download or the signature fails, and for a build from source.
#[tauri::command]
pub async fn update_prepare<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
) -> Result<crate::updates::PreparedUpdate, CommandError> {
    Ok(crate::updates::prepare(&app, &state.updates).await?)
}

/// "Quit" in the required-update window: 8th Rank closes (engines stop, as
/// on any exit).
#[tauri::command]
pub async fn update_quit<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), CommandError> {
    log::info!("closing: the person chose Quit instead of a required update");
    app.exit(0);
    Ok(())
}

/// Installs the version found by the last `update_check`: download, verify its
/// signature, back up the database (verified), then install. Nothing is
/// installed if the backup fails, unless `install_if_backup_fails` (the
/// person's choice after being told the backup failed). On Windows the app
/// closes and the installer reopens it; elsewhere the app restarts when the
/// person chooses.
#[tauri::command]
pub async fn update_install<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
    install_if_backup_fails: bool,
    on_progress: Channel<crate::updates::InstallProgress>,
) -> Result<crate::updates::InstalledUpdate, CommandError> {
    Ok(crate::updates::install(
        &app,
        &state,
        install_if_backup_fails,
        move |step| {
            let _ = on_progress.send(step);
        },
        || {},
    )
    .await?)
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
        reports::app_info(&state.version, crate::updates::InstallKind::current()),
        kind,
        &module,
        &message,
        &stack,
        &reports::Personal::here(),
        reports::test_mode(),
    );
    (!reports::was_sent(&state.data_dir, &report)).then_some(report)
}

/// Sends a report, exactly as it was shown, to the relay; then it is not
/// offered again in this version, and a waiting copy (a panic's) is removed.
#[tauri::command]
pub async fn error_report_send(
    state: State<'_, AppState>,
    report: crate::error_reports::Report,
) -> Result<crate::error_reports::ReportSent, CommandError> {
    use crate::error_reports as reports;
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

/// What "Report an issue" and "Request a feature" add to the person's words
/// (docs/error-reports.md): the app's version, the system and the processor type.
#[tauri::command]
pub fn user_report_about(
    state: State<'_, AppState>,
) -> crate::error_reports::user_reports::UserReportApp {
    crate::error_reports::user_reports::about(&state.version)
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

/// Opens one of 8th Rank's pages in the browser (src/links.rs: from an
/// AppImage, without the AppImage's own library paths); anything else is refused.
#[tauri::command]
pub async fn open_link(url: String) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || crate::links::open(&url))
        .await
        .map_err(|e| crate::error::AppError::InvalidInput(e.to_string()))??;
    Ok(())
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

/// Whether the tests may cause errors on purpose (EIGHTH_RANK_TEST_ERRORS).
#[tauri::command]
pub fn error_reports_test_mode() -> bool {
    crate::error_reports::test_mode()
}

/// Tests only (EIGHTH_RANK_TEST_ERRORS): a panic on a worker thread, which
/// the panic hook keeps as a waiting report.
#[tauri::command]
pub fn error_report_test_panic() -> Result<(), CommandError> {
    if !crate::error_reports::test_mode() {
        return Err(crate::error::AppError::InvalidInput("not in test mode".into()).into());
    }
    std::thread::spawn(|| panic!("a test panic (EIGHTH_RANK_TEST_ERRORS)"));
    Ok(())
}

// ---------------------------------------------------------------------------
// Online play with a friend (docs/online-bindings.md)
// ---------------------------------------------------------------------------

/// The online-test build's switch to pass the gate without asking GitHub.
#[cfg(feature = "online-test")]
fn gate_skipped() -> bool {
    std::env::var_os("EIGHTH_RANK_ONLINE_SKIP_GATE").is_some_and(|v| v == "1")
}

#[cfg(not(feature = "online-test"))]
fn gate_skipped() -> bool {
    false
}

/// The relay's address: fixed, or in the online-test build the one in
/// EIGHTH_RANK_ONLINE_RELAY.
#[cfg(feature = "online-test")]
fn relay_base() -> String {
    std::env::var("EIGHTH_RANK_ONLINE_RELAY")
        .ok()
        .filter(|u| !u.is_empty())
        .map_or_else(
            || crate::online::relay::RELAY_BASE.to_owned(),
            |u| u.trim_end_matches('/').to_owned(),
        )
}

#[cfg(not(feature = "online-test"))]
fn relay_base() -> String {
    crate::online::relay::RELAY_BASE.to_owned()
}

/// Runs the version gate (or reuses a pass from the last 10 minutes).
async fn online_gate_for<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    state: &AppState,
    reuse: bool,
) -> crate::online::gate::OnlineGate {
    use crate::online::gate::{self, OnlineGate};
    let now = std::time::Instant::now();
    if gate_skipped() || (reuse && state.online.gate.fresh(now)) {
        return OnlineGate::Ok {
            version: state.version.clone(),
        };
    }
    let found = gate::decide(crate::updates::check(app, &state.updates).await);
    state.online.gate.remember(&found, now);
    found
}

/// The pieces a running game needs from the app (the same for every game).
pub fn online_env<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    state: &AppState,
) -> crate::online::runner::Env {
    use crate::error_reports as reports;
    let data_dir = state.data_dir.clone();
    let version = state.version.clone();
    let handle = app.clone();
    crate::online::runner::Env {
        data_dir: state.data_dir.clone(),
        version: state.version.clone(),
        relay_base: relay_base(),
        connector: Arc::new(crate::online::transport::WsConnector::new(&state.version)),
        report: Arc::new(move |problem, diary| {
            let report = crate::online::report(
                reports::app_info(&version, crate::updates::InstallKind::current()),
                problem,
                &diary,
                reports::test_mode(),
            );
            if reports::was_sent(&data_dir, &report) {
                return;
            }
            if reports::keep_pending(&data_dir, &report).is_ok() {
                use tauri::Emitter;
                let _ = handle.emit(reports::PENDING_EVENT, report.error.fingerprint.clone());
            }
        }),
        media: Arc::new(crate::online::media::TalkMedia),
        devices: {
            let handle = app.clone();
            Arc::new(move || {
                use tauri::Manager;
                saved_call_devices(&handle.state::<AppState>())
            })
        },
        name: {
            let handle = app.clone();
            Arc::new(move || {
                use tauri::Manager;
                saved_player_name(&handle.state::<AppState>())
            })
        },
    }
}

/// A game's events, sent on the window's Channel for it.
fn online_sink(
    on_event: Channel<crate::online::events::GameEvent>,
) -> crate::online::runner::EventSink {
    Arc::new(move |event| {
        let _ = on_event.send(event);
    })
}

/// The call's microphone and speaker saved in the settings (None: the default).
fn saved_call_devices(state: &AppState) -> (Option<String>, Option<String>) {
    let Ok(db) = state.db() else {
        return (None, None);
    };
    let conn = db.lock();
    (
        settings::get_string(&conn, CALL_MICROPHONE_SETTING),
        settings::get_string(&conn, CALL_SPEAKER_SETTING),
    )
}

/// This player's name saved in the settings (None: none).
fn saved_player_name(state: &AppState) -> Option<String> {
    let db = state.db().ok()?;
    let conn = db.lock();
    settings::get_string(&conn, PLAYER_NAME_SETTING)
}

/// The setting holding this player's name (src/features/settings/settingsStore.ts):
/// sent to each friend whose app takes names (online/message.rs, "Names").
pub const PLAYER_NAME_SETTING: &str = "player.name";

/// This player's name changed in Settings (the window saved it already):
/// each running game's friend gets the new one (None: no name).
#[tauri::command]
pub async fn online_my_name(
    state: State<'_, AppState>,
    name: Option<String>,
) -> Result<(), CommandError> {
    state.online.my_name(name).await;
    Ok(())
}

/// The settings holding the call's microphone and speaker: a device id
/// (`call_devices`), or null for the system's default. The window writes
/// them (src/features/settings/settingsStore.ts); a call reads them when it starts.
pub const CALL_MICROPHONE_SETTING: &str = "call.microphone";
pub const CALL_SPEAKER_SETTING: &str = "call.speaker";

/// The computer's microphones and speakers for the call's device choice:
/// the system's default of each and every one (on Linux by the names the
/// desktop shows, through PulseAudio or PipeWire; docs/voice-channel-plan.md).
#[tauri::command]
pub async fn call_devices() -> Result<crate::online::media::CallDevices, CommandError> {
    tokio::task::spawn_blocking(|| crate::online::media::CallDevices::from(talk::devices()))
        .await
        .map_err(|e| {
            crate::error::AppError::Online(format!("the devices could not be listed: {e}")).into()
        })
}

/// A microphone or speaker was chosen (the window saved it already): a call
/// on switches to it at once, without dropping (None: the system's default).
#[tauri::command]
pub async fn online_call_device(
    state: State<'_, AppState>,
    kind: crate::online::media::DeviceKind,
    device: Option<String>,
) -> Result<(), CommandError> {
    state.online.call_device(kind, device).await;
    Ok(())
}

fn online_error(message: String) -> CommandError {
    crate::error::AppError::Online(message).into()
}

#[tauri::command]
pub async fn classroom_open<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
    start: ClassroomStart,
    on_event: Channel<ClassroomEvent>,
) -> Result<(), CommandError> {
    let page = state.classroom.page();
    crate::online::gate::require(&online_gate_for(&app, &state, true).await)?;
    state
        .classroom
        .start(
            page,
            start,
            saved_player_name(&state),
            &relay_base(),
            &crate::online::transport::WsConnector::new(&state.version),
            Box::new(move |event| {
                let _ = on_event.send(event);
            }),
        )
        .map_err(|e| online_error(e.into()))
}

#[tauri::command]
pub async fn classroom_update(
    state: State<'_, AppState>,
    id: u32,
    update: ClassroomUpdate,
) -> Result<(), CommandError> {
    state
        .classroom
        .update(id, update)
        .await
        .map_err(|e| online_error(e.into()))
}

#[tauri::command]
pub async fn classroom_leave(state: State<'_, AppState>, id: u32) -> Result<(), CommandError> {
    state.classroom.leave(id);
    Ok(())
}

/// The version gate: online play only with the newest version (GitHub's
/// latest.json); refused when GitHub cannot be reached.
#[tauri::command]
pub async fn online_gate<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
) -> Result<crate::online::gate::OnlineGate, CommandError> {
    Ok(online_gate_for(&app, &state, false).await)
}

/// Makes a code and waits for the friend; the new game's id. Its events
/// follow on `on_event`. `name`: only this computer knows it (none: the
/// code's first group).
#[tauri::command]
pub async fn online_create<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
    setup: crate::online::events::OnlineSetup,
    name: Option<String>,
    on_event: Channel<crate::online::events::GameEvent>,
) -> Result<GameId, CommandError> {
    let gate = online_gate_for(&app, &state, true).await;
    crate::online::gate::require(&gate)?;
    let env = online_env(&app, &state);
    state
        .online
        .create(env, online_sink(on_event), setup, name.as_deref())
        .await
        .map_err(online_error)
}

/// Joins with a typed code (a typing mistake fails at once); the new game's id.
#[tauri::command]
pub async fn online_join<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
    code: String,
    name: Option<String>,
    on_event: Channel<crate::online::events::GameEvent>,
) -> Result<GameId, CommandError> {
    let code = crate::online::code::GameCode::parse(&code)
        .map_err(|e| crate::error::AppError::InvalidInput(e.to_string()))?;
    let gate = online_gate_for(&app, &state, true).await;
    crate::online::gate::require(&gate)?;
    let env = online_env(&app, &state);
    state
        .online
        .join(env, online_sink(on_event), code, name.as_deref())
        .await
        .map_err(online_error)
}

/// The joiner pressed Join.
#[tauri::command]
pub async fn online_accept(state: State<'_, AppState>, id: GameId) -> Result<(), CommandError> {
    state.online.accept(&id).await.map_err(online_error)
}

/// A press on a game's call bar: Talk, Accept, Decline, Hang up, Mute,
/// Unmute, or closing the last notice (docs/voice-channel-plan.md).
#[tauri::command]
pub async fn online_call(
    state: State<'_, AppState>,
    id: GameId,
    action: crate::online::call::CallAction,
) -> Result<(), CommandError> {
    state.online.call(&id, action).await.map_err(online_error)
}

/// A press on a game's chat header: Invite to chat, Accept, Decline, Cancel,
/// End chat, or closing the last notice (chat asks first; online/chat.rs).
#[tauri::command]
pub async fn online_chat(
    state: State<'_, AppState>,
    id: GameId,
    action: crate::online::chat::ChatAction,
) -> Result<(), CommandError> {
    state.online.chat(&id, action).await.map_err(online_error)
}

/// Sends one message of a game.
#[tauri::command]
pub async fn online_send(
    state: State<'_, AppState>,
    id: GameId,
    message: crate::online::message::OnlineMessage,
) -> Result<crate::online::events::SentMessage, CommandError> {
    state.online.send(&id, message).await.map_err(online_error)
}

/// Leaves a game's room (cancel, decline or leave); a game kept on disk is
/// started only to tell the friend, then forgotten.
#[tauri::command]
pub async fn online_leave<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
    id: GameId,
) -> Result<(), CommandError> {
    let env = online_env(&app, &state);
    state.online.leave(env, &id).await.map_err(online_error)
}

/// Every online game on this computer (running, or kept to return to), in
/// the order they were made. Saved games reconnect by themselves at start.
#[tauri::command]
pub async fn online_games<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
) -> Result<Vec<crate::online::events::OnlineGameInfo>, CommandError> {
    let env = online_env(&app, &state);
    Ok(state.online.games(&env).await)
}

/// Back to a game; its events follow on `on_event`, starting with the game
/// as it is now (a running game), or as its file holds it (a kept one).
#[tauri::command]
pub async fn online_resume<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
    id: GameId,
    on_event: Channel<crate::online::events::GameEvent>,
) -> Result<(), CommandError> {
    let env = online_env(&app, &state);
    state
        .online
        .resume(env, online_sink(on_event), &id)
        .await
        .map_err(online_error)
}

/// Renames a game (1–40 characters; empty: back to the code's first group).
/// Only this computer knows names: never sent to the relay or the friend.
/// Every game saved from that board in Games takes the new name too.
#[tauri::command]
pub async fn online_rename<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
    id: GameId,
    name: Option<String>,
) -> Result<(), CommandError> {
    let env = online_env(&app, &state);
    state
        .online
        .rename(env.clone(), &id, name.as_deref())
        .await
        .map_err(online_error)?;
    // The name it has now (the code's first group when cleared): its games in Games take it too.
    // The board is renamed either way; each later save of its game carries the name.
    let named = state
        .online
        .games(&env)
        .await
        .into_iter()
        .find(|g| g.id == id);
    if let Some(board) = named {
        let rows = state.db().and_then(|db| {
            games::rename_board(&db.lock(), id.as_str(), &board.name).map_err(CommandError::from)
        });
        if let Err(err) = rows {
            log::warn!("a renamed board's games keep their old name in Games: {err}");
        }
    }
    Ok(())
}

/// The person confirmed closing the window during online games ("Leave the
/// game? Your clock keeps running."): the window closes; the games stay
/// saved, and reconnect by themselves at the next start.
#[tauri::command]
pub async fn online_close_window<R: tauri::Runtime>(
    window: tauri::Window<R>,
    state: State<'_, AppState>,
) -> Result<(), CommandError> {
    state.online.allow_close();
    window
        .close()
        .map_err(|e| crate::error::AppError::Online(e.to_string()).into())
}

/// "Copy diagnostics": a game's connection summary and diary, as text.
#[tauri::command]
pub async fn online_diagnostics<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
    id: GameId,
) -> Result<String, CommandError> {
    let env = online_env(&app, &state);
    Ok(state.online.diagnostics(&env, &id).await)
}

/// Online-test builds only: a game's ordered log, for comparing two apps
/// (docs/online-bindings.md, "Test builds"). Without an id: the only running game.
#[cfg(feature = "online-test")]
#[tauri::command]
pub async fn online_test_log(
    state: State<'_, AppState>,
    id: Option<GameId>,
) -> Result<serde_json::Value, CommandError> {
    let id = match id {
        Some(id) => id,
        None => state.online.only_running().map_err(online_error)?,
    };
    state.online.test_log(&id).await.map_err(online_error)
}

/// Online-test builds only: the next move this app sends carries a wrong
/// board fingerprint, as a modified app's would (the real-app test of the
/// board check). Never in a release: scripts/check-no-test-hooks.mjs.
#[cfg(feature = "online-test")]
#[tauri::command]
pub async fn online_test_corrupt_board(
    state: State<'_, AppState>,
    id: Option<GameId>,
) -> Result<(), CommandError> {
    let id = match id {
        Some(id) => id,
        None => state.online.only_running().map_err(online_error)?,
    };
    state
        .online
        .test_corrupt_board(&id)
        .await
        .map_err(online_error)
}

/// Directory of the running executable (where bundled engines live).
pub fn exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_765_372_500_042;

    #[test]
    fn opening_a_fresh_data_folder_registers_stockfish_and_reports_health() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::open(dir.path().join("data"), dir.path().join("bin"), NOW);

        let info = app_info_for(&state);
        assert!(info.database.ok);
        assert_eq!(
            info.database.schema_version,
            Some(to_u32(db::migrations::LATEST_VERSION))
        );
        assert_eq!(info.database.migrated_from, Some(0));
        assert_eq!(info.database.backup_path, None);
        assert_eq!(info.version, env!("CARGO_PKG_VERSION"));

        let engines = engines::list(&state.db().unwrap().lock()).unwrap();
        assert_eq!(engines.len(), 1);
        assert!(engines[0].is_bundled);
    }

    #[test]
    fn a_database_from_a_newer_app_keeps_the_app_running_with_a_clear_error() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        {
            let state = AppState::open(data.clone(), PathBuf::new(), NOW);
            state
                .db()
                .unwrap()
                .lock()
                .pragma_update(None, "user_version", 99)
                .unwrap();
        }
        let state = AppState::open(data, PathBuf::new(), NOW);
        let info = app_info_for(&state);
        assert!(!info.database.ok);
        assert_eq!(
            info.database.error.as_ref().unwrap().kind,
            ErrorKind::DatabaseTooNew
        );
        assert!(matches!(state.db(), Err(e) if e.kind == ErrorKind::DatabaseTooNew));
    }

    #[test]
    fn engine_ids_resolve_to_programs_and_unknown_ids_are_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let exe_dir = dir.path().join("bin");
        let state = AppState::open(dir.path().join("data"), exe_dir.clone(), NOW);
        let id = engines::list(&state.db().unwrap().lock()).unwrap()[0].id;

        assert_eq!(
            resolve_engine_program(&state, id).unwrap(),
            engine::paths::bundled_program(&exe_dir, "stockfish")
        );
        assert_eq!(
            resolve_engine_program(&state, 12345).unwrap_err().kind,
            ErrorKind::NotFound
        );
    }

    #[test]
    fn exe_dir_is_a_directory() {
        assert!(exe_dir().is_dir());
    }
}

/// Commands called through real IPC on Tauri's mock runtime: argument names,
/// JSON shapes and error kinds exactly as the frontend sees them.
#[cfg(test)]
mod ipc_tests {
    use super::*;
    use serde_json::{Value, json};
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{
        INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets,
    };
    use tauri::webview::InvokeRequest;

    const NOW: i64 = 1_765_372_500_042;

    struct TestApp {
        _dir: tempfile::TempDir,
        _app: tauri::App<MockRuntime>,
        window: tauri::WebviewWindow<MockRuntime>,
    }

    fn start(prepare: impl FnOnce(&Path)) -> TestApp {
        start_with(prepare, |state| state)
    }

    /// `start`, with the app's state changed by `adjust` before the app is built.
    fn start_with(
        prepare: impl FnOnce(&Path),
        adjust: impl FnOnce(AppState) -> AppState,
    ) -> TestApp {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        prepare(&data);
        let state = adjust(
            AppState::open(data, dir.path().join("bin"), NOW).with_puzzles_source(
                Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/puzzles.tsv.gz"),
            ),
        );
        let app = mock_builder()
            .invoke_handler(crate::specta_builder::<MockRuntime>().invoke_handler())
            .manage(state)
            .build(mock_context(noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        TestApp {
            _dir: dir,
            _app: app,
            window,
        }
    }

    fn app() -> TestApp {
        start(|_| {})
    }

    fn invoke(app: &TestApp, cmd: &str, args: Value) -> Result<Value, Value> {
        invoke_on(&app.window, cmd, args)
    }

    /// `invoke` from another thread (for a command that waits, like listening).
    fn invoke_on(
        window: &tauri::WebviewWindow<MockRuntime>,
        cmd: &str,
        args: Value,
    ) -> Result<Value, Value> {
        let url = if cfg!(windows) {
            "http://tauri.localhost"
        } else {
            "tauri://localhost"
        };
        get_ipc_response(
            window,
            InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: url.parse().unwrap(),
                body: InvokeBody::Json(args),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
        .map(|body| body.deserialize::<Value>().unwrap())
    }

    #[test]
    fn app_info_reports_a_healthy_database_in_camel_case() {
        let app = app();
        let info = invoke(&app, "app_info", json!({})).unwrap();
        assert_eq!(info["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(info["database"]["ok"], true);
        assert_eq!(info["database"]["schemaVersion"], 6);
        assert_eq!(info["database"]["migratedFrom"], 0);
        assert_eq!(info["database"]["backupPath"], Value::Null);
        assert!(info["dataDir"].as_str().unwrap().ends_with("data"));
    }

    #[test]
    fn settings_round_trip_through_ipc() {
        let app = app();
        invoke(
            &app,
            "settings_set",
            json!({ "key": "sound.volume", "valueJson": "35" }),
        )
        .unwrap();
        let all = invoke(&app, "settings_get_all", json!({})).unwrap();
        assert_eq!(all, json!([{ "key": "sound.volume", "valueJson": "35" }]));
    }

    #[test]
    fn argument_names_are_part_of_the_contract() {
        // The frontend sends camelCase; a snake_case name must not be accepted silently.
        let app = app();
        assert!(
            invoke(
                &app,
                "settings_set",
                json!({ "key": "a.b", "value_json": "1" })
            )
            .is_err()
        );
    }

    #[test]
    fn errors_carry_a_stable_kind_and_a_message() {
        let app = app();
        let err = invoke(
            &app,
            "settings_set",
            json!({ "key": "a.b", "valueJson": "{oops" }),
        )
        .unwrap_err();
        assert_eq!(err["kind"], "invalidInput");
        assert!(err["message"].as_str().unwrap().contains("not valid JSON"));

        let err = invoke(
            &app,
            "engine_send",
            json!({ "sessionId": 42, "line": "uci" }),
        )
        .unwrap_err();
        assert_eq!(err["kind"], "notFound");

        let err = invoke(&app, "engine_stop", json!({ "sessionId": 42 })).unwrap_err();
        assert_eq!(err["kind"], "notFound");
    }

    #[test]
    fn engines_list_contains_the_bundled_stockfish() {
        let app = app();
        let engines = invoke(&app, "engines_list", json!({})).unwrap();
        assert_eq!(engines[0]["name"], "Stockfish 19");
        assert_eq!(engines[0]["isBundled"], true);
        assert_eq!(engines[0]["optionsJson"], "{}");
    }

    #[test]
    fn starting_an_unknown_engine_is_refused() {
        let app = app();
        let err = invoke(
            &app,
            "engine_start",
            json!({ "engineId": 999, "onEvent": "__CHANNEL__:1" }),
        )
        .unwrap_err();
        assert_eq!(err["kind"], "notFound");
    }

    #[test]
    fn error_reports_are_prepared_offered_once_and_kept_through_ipc() {
        let app = app();
        let state = tauri::Manager::state::<AppState>(&app.window);
        let args = json!({
            "kind": "js",
            "module": "Analysis",
            "message": "boom at /home/someone/x.pgn",
            "stack": "at A (src/a.ts:1:2)"
        });
        let report = invoke(&app, "error_report_prepare", args.clone()).unwrap();
        assert_eq!(report["schema"], 1);
        assert_eq!(report["error"]["kind"], "js");
        assert_eq!(report["error"]["module"], "analysis");
        assert_eq!(report["error"]["message"], "boom at <path>");
        assert_eq!(report["app"]["version"], state.version.as_str());
        assert_eq!(report["test"], false);

        // Once sent from this version, the same error is not offered again.
        let parsed: crate::error_reports::Report = serde_json::from_value(report).unwrap();
        crate::error_reports::mark_sent(&state.data_dir, &parsed).unwrap();
        assert_eq!(
            invoke(&app, "error_report_prepare", args).unwrap(),
            Value::Null
        );

        // A panic's report waits until the person decides.
        crate::error_reports::keep_pending(&state.data_dir, &parsed).unwrap();
        let waiting = invoke(&app, "error_reports_pending", json!({})).unwrap();
        assert_eq!(
            waiting[0]["error"]["fingerprint"],
            parsed.error.fingerprint.as_str()
        );
        invoke(
            &app,
            "error_report_forget",
            json!({ "fingerprint": parsed.error.fingerprint }),
        )
        .unwrap();
        assert_eq!(
            invoke(&app, "error_reports_pending", json!({})).unwrap(),
            json!([])
        );
        let err = invoke(
            &app,
            "error_report_forget",
            json!({ "fingerprint": "../x" }),
        )
        .unwrap_err();
        assert_eq!(err["kind"], "invalidInput");

        // Errors are caused on purpose only in the tests' mode.
        assert_eq!(
            invoke(&app, "error_reports_test_mode", json!({})).unwrap(),
            false
        );
        let err = invoke(&app, "error_report_test_panic", json!({})).unwrap_err();
        assert_eq!(err["kind"], "invalidInput");
    }

    #[test]
    fn reports_go_to_the_relay_the_app_was_started_with_through_ipc() {
        let (url, relay) = crate::error_reports::tests::relay_at(
            "/report",
            201,
            r#"{"issue":12,"url":"https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/12"}"#,
        );
        let app = start_with(|_| {}, |state| state.with_report_relay(url.clone()));
        let state = tauri::Manager::state::<AppState>(&app.window);
        assert_eq!(state.report_relay, url);

        // Report an issue: to the relay's /issue, with the person's words and the app's version,
        // and no kind (as 0.6.0 sends it).
        let outcome = invoke(
            &app,
            "user_report_send",
            json!({ "title": " The clock runs on ", "description": "After the mate.\r\n", "kind": "issue" }),
        )
        .unwrap();
        assert_eq!(
            outcome,
            json!({ "kind": "sent", "issue": 12, "url": "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/12" })
        );
        let request = relay.join().unwrap();
        assert!(request.starts_with("POST /issue HTTP/1.1"), "{request}");
        let body: Value = serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(body["title"], "The clock runs on");
        assert_eq!(body["description"], "After the mate.");
        assert_eq!(body["app"]["version"], state.version.as_str());
        assert_eq!(body["test"], crate::error_reports::test_mode());
        assert!(body.get("kind").is_none(), "{body}");

        // Request a feature: to the same /issue, marked as a feature.
        let (url, relay) = crate::error_reports::tests::relay_at(
            "/report",
            201,
            r#"{"issue":14,"url":"https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/14"}"#,
        );
        let featured = start_with(|_| {}, |state| state.with_report_relay(url));
        let outcome = invoke(
            &featured,
            "user_report_send",
            json!({ "title": "Endgames on the clock", "description": "Practise them.", "kind": "feature" }),
        )
        .unwrap();
        assert_eq!(outcome["issue"], 14);
        let request = relay.join().unwrap();
        assert!(request.starts_with("POST /issue HTTP/1.1"), "{request}");
        let body: Value = serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(body["kind"], "feature");
        assert_eq!(body["title"], "Endgames on the clock");
        assert_eq!(body["description"], "Practise them.");

        // An error report: to the relay's /report; then it is not offered again in this version.
        let (url, relay) = crate::error_reports::tests::relay_at(
            "/report",
            201,
            r#"{"issue":13,"url":"https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/13","repeat":false}"#,
        );
        let app = start_with(|_| {}, |state| state.with_report_relay(url));
        let args = json!({ "kind": "js", "module": "play", "message": "boom", "stack": "" });
        let report = invoke(&app, "error_report_prepare", args.clone()).unwrap();
        let sent = invoke(&app, "error_report_send", json!({ "report": report })).unwrap();
        assert_eq!(sent["issue"], 13);
        assert!(relay.join().unwrap().starts_with("POST /report HTTP/1.1"));
        assert_eq!(
            invoke(&app, "error_report_prepare", args).unwrap(),
            Value::Null
        );
    }

    #[test]
    fn report_an_issue_says_what_it_adds_and_refuses_empty_or_long_text_through_ipc() {
        let app = app();
        let state = tauri::Manager::state::<AppState>(&app.window);
        let about = invoke(&app, "user_report_about", json!({})).unwrap();
        assert_eq!(about["version"], state.version.as_str());
        assert_eq!(about["os"], crate::error_reports::os_name());
        assert_eq!(about["arch"], crate::error_reports::arch_name());
        assert_eq!(about.as_object().unwrap().len(), 3, "{about}");

        // Refused before anything is sent, for either kind.
        for kind in ["issue", "feature"] {
            for (title, description) in [
                (" ".to_owned(), "what happened".to_owned()),
                ("A title".to_owned(), "\n\t".to_owned()),
                ("x".repeat(101), "what happened".to_owned()),
                ("A title".to_owned(), "x".repeat(2001)),
            ] {
                let err = invoke(
                    &app,
                    "user_report_send",
                    json!({ "title": title, "description": description, "kind": kind }),
                )
                .unwrap_err();
                assert_eq!(err["kind"], "invalidInput", "{kind} {title:?}");
            }
        }
        // Only the two kinds; the window always says which (nothing reaches a relay here).
        for args in [
            json!({ "title": "A title", "description": "x", "kind": "bug" }),
            json!({ "title": "A title", "description": "x", "kind": "Feature" }),
            json!({ "title": "A title", "description": "x" }),
        ] {
            assert!(
                invoke(&app, "user_report_send", args.clone()).is_err(),
                "{args}"
            );
        }
    }

    #[test]
    fn no_engine_starts_while_an_update_is_put_in_place() {
        // On Windows a running Stockfish would stop the installer replacing it.
        let app = app();
        tauri::Manager::state::<AppState>(&app.window)
            .updates
            .set_replacing(true);
        let err = invoke(
            &app,
            "engine_start",
            json!({ "engineId": 1, "onEvent": "__CHANNEL__:1" }),
        )
        .unwrap_err();
        assert_eq!(err["kind"], "engine");
        assert!(
            err["message"]
                .as_str()
                .unwrap()
                .contains("installing an update")
        );
    }

    #[test]
    fn starting_the_bundled_engine_fails_cleanly_when_the_program_is_missing() {
        // The test's "bin" folder is empty, so the bundled Stockfish is not there.
        let app = app();
        let err = invoke(
            &app,
            "engine_start",
            json!({ "engineId": 1, "onEvent": "__CHANNEL__:1" }),
        )
        .unwrap_err();
        assert_eq!(err["kind"], "engine");
        assert!(err["message"].as_str().unwrap().contains("not found"));
    }

    #[test]
    fn games_are_saved_listed_continued_and_deleted_through_ipc() {
        let app = app();
        let game = json!({
            "id": null, "status": "in_progress", "mode": "vs_engine", "white": "You",
            "black": "Stockfish 19 · Level 3", "engineSetupJson": "{\"level\":3}", "startFen": null,
            "pgn": "1. e4 *", "result": "*", "termination": null, "plyCount": 1
        });
        let id = invoke(&app, "games_save", json!({ "input": game })).unwrap();
        let id = id.as_str().unwrap().to_string();

        let list = invoke(&app, "games_list", json!({ "limit": 10, "offset": 0 })).unwrap();
        assert_eq!(list[0]["id"], id.as_str());
        assert_eq!(list[0]["plyCount"], 1);
        assert!(
            list[0].get("pgn").is_none(),
            "the list leaves the moves out"
        );

        let latest = invoke(&app, "games_latest_unfinished", json!({})).unwrap();
        assert_eq!(latest["pgn"], "1. e4 *");
        assert_eq!(latest["engineSetupJson"], "{\"level\":3}");
        assert_eq!(
            invoke(&app, "games_get", json!({ "id": id })).unwrap()["black"],
            "Stockfish 19 · Level 3"
        );

        assert_eq!(
            invoke(&app, "games_count_older_than", json!({ "years": 1 })).unwrap(),
            0
        );
        assert_eq!(
            invoke(&app, "games_purge_older_than", json!({ "years": 1 })).unwrap(),
            0
        );
        assert_eq!(
            invoke(&app, "games_delete", json!({ "id": id })).unwrap(),
            true
        );
        assert_eq!(
            invoke(&app, "games_latest_unfinished", json!({})).unwrap(),
            Value::Null
        );
        assert_eq!(
            invoke(&app, "games_get", json!({ "id": id })).unwrap_err()["kind"],
            "notFound"
        );
    }

    #[test]
    fn an_online_game_is_saved_under_its_online_game_id_through_ipc() {
        let app = app();
        let game = |plies: u32, status: &str, result: &str| {
            json!({
                "id": null, "status": status, "mode": "two_player", "white": "You",
                "black": "Friend",
                "engineSetupJson": "{\"opponent\":\"online\",\"timeControl\":{\"minutes\":5,\"increment\":3},\"color\":\"white\",\"protocol\":2}",
                "startFen": null, "pgn": "1. e4 e5 *", "result": result, "termination": null,
                "plyCount": plies
            })
        };
        let id = "9f86d081884c7d659a2feaa0c55ad015";
        let board = "0123456789abcdef0123456789abcdef";
        let first = invoke(
            &app,
            "games_save_online",
            json!({ "input": game(2, "in_progress", "*"), "onlineGameId": id, "board": board, "name": "Rahul" }),
        )
        .unwrap();
        let again = invoke(
            &app,
            "games_save_online",
            json!({ "input": game(3, "finished", "1-0"), "onlineGameId": id, "board": board, "name": "Rahul" }),
        )
        .unwrap();
        assert_eq!(first, again, "one row for the game");
        let list = invoke(&app, "games_list", json!({ "limit": 10, "offset": 0 })).unwrap();
        assert_eq!(list.as_array().unwrap().len(), 1);
        assert_eq!(list[0]["onlineGameId"], id);
        assert_eq!(list[0]["online"], true);
        assert_eq!(list[0]["status"], "finished");
        assert_eq!(list[0]["name"], "Rahul");
        // Searched by its board's name or a piece of its online game id; nothing else matches.
        for (search, found) in [("rahul", 1), ("884c7d", 1), ("nobody", 0)] {
            let list = invoke(
                &app,
                "games_list",
                json!({ "limit": 10, "offset": 0, "search": search }),
            )
            .unwrap();
            assert_eq!(list.as_array().unwrap().len(), found, "{search}");
        }
        // A board is named by Rust's id for it, refused by its shape when it is not one.
        assert!(
            invoke(
                &app,
                "games_save_online",
                json!({ "input": game(4, "finished", "1-0"), "onlineGameId": id, "board": "../x", "name": "Rahul" }),
            )
            .is_err()
        );
        // The plain save never takes an online game, and an id must be well made.
        assert_eq!(
            invoke(
                &app,
                "games_save",
                json!({ "input": game(2, "in_progress", "*") })
            )
            .unwrap_err()["kind"],
            "invalidInput"
        );
        assert_eq!(
            invoke(
                &app,
                "games_save_online",
                json!({ "input": game(2, "in_progress", "*"), "onlineGameId": "ABC", "board": board, "name": "Rahul" }),
            )
            .unwrap_err()["kind"],
            "invalidInput"
        );
        // A game against the computer is never "online", even with an id.
        let mut computer = game(2, "in_progress", "*");
        computer["mode"] = json!("vs_engine");
        computer["engineSetupJson"] = json!("{\"level\":3}");
        assert_eq!(
            invoke(
                &app,
                "games_save_online",
                json!({ "input": computer, "onlineGameId": "3e23e8160039594a33894f6564e1b134", "board": board, "name": "Rahul" }),
            )
            .unwrap_err()["kind"],
            "invalidInput"
        );
        assert_eq!(
            invoke(&app, "games_list", json!({ "limit": 10, "offset": 0 }))
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn retention_is_applied_when_the_app_starts() {
        let app = start(|data| {
            let (conn, _) = db::open(&data.join(db::DB_FILE_NAME), data, NOW).unwrap();
            let old = games::GameInput {
                id: None,
                status: "finished".into(),
                mode: "two_player".into(),
                white: "White".into(),
                black: "Black".into(),
                engine_setup_json: None,
                start_fen: None,
                pgn: "1. e4 1-0".into(),
                result: "1-0".into(),
                termination: None,
                ply_count: 1,
            };
            games::save(&conn, &old, NOW - 3 * 365 * 24 * 60 * 60 * 1000).unwrap();
            settings::set(&conn, games::KEEP_YEARS_SETTING, "2", NOW).unwrap();
        });
        let list = invoke(&app, "games_list", json!({ "limit": 10, "offset": 0 })).unwrap();
        assert_eq!(list, json!([]));
    }

    #[test]
    fn with_an_unusable_database_every_data_command_explains_why() {
        let app = start(|data| {
            let (conn, _) = db::open(&data.join(db::DB_FILE_NAME), data, NOW).unwrap();
            conn.pragma_update(None, "user_version", 99).unwrap();
        });
        let info = invoke(&app, "app_info", json!({})).unwrap();
        assert_eq!(info["database"]["ok"], false);
        assert_eq!(info["database"]["error"]["kind"], "databaseTooNew");
        for (cmd, args) in [
            ("settings_get_all", json!({})),
            ("settings_set", json!({ "key": "a", "valueJson": "1" })),
            ("engines_list", json!({})),
            ("vision_progress", json!({ "drill": "find-square" })),
            ("vision_overview", json!({})),
            ("my_puzzles_list", json!({})),
            ("my_puzzles_due_count", json!({ "today": "2026-12-11" })),
            ("my_puzzles_delete", json!({ "id": "x" })),
            ("custom_puzzles_list", json!({})),
            ("custom_puzzles_delete", json!({ "id": "x" })),
        ] {
            let err = invoke(&app, cmd, args).unwrap_err();
            assert_eq!(err["kind"], "databaseTooNew", "{cmd}");
        }
    }

    #[test]
    fn puzzles_come_from_the_bundled_set_and_progress_is_kept_and_forgotten() {
        let app = app();
        let filter = json!({ "filter": { "minRating": 1000, "maxRating": 1399, "themes": ["fork"], "seed": 42 } });
        let first = invoke(&app, "puzzles_next", filter.clone()).unwrap();
        let rating = first["rating"].as_i64().unwrap();
        assert!((1000..=1399).contains(&rating));
        assert!(first["themes"].as_array().unwrap().contains(&json!("fork")));
        assert!(first["moves"].as_array().unwrap().len() >= 2);
        // The same filter gives the same puzzle until it is solved; then another.
        assert_eq!(
            invoke(&app, "puzzles_next", filter.clone()).unwrap()["id"],
            first["id"]
        );
        let progress = invoke(
            &app,
            "puzzles_record",
            json!({ "puzzleId": first["id"], "solved": true }),
        )
        .unwrap();
        assert_eq!(progress["solved"], true);
        assert_eq!(progress["attempts"], 1);
        assert_ne!(
            invoke(&app, "puzzles_next", filter.clone()).unwrap()["id"],
            first["id"]
        );

        let stats = invoke(
            &app,
            "puzzles_stats",
            json!({ "levels": [{ "min": 1000, "max": 1399 }, { "min": 1400, "max": 1799 }] }),
        )
        .unwrap();
        assert_eq!(stats[0]["solved"], 1);
        assert_eq!(stats[1]["solved"], 0);
        assert!(stats[0]["total"].as_i64().unwrap() > 40_000);

        // Forgetting that one puzzle brings it back.
        assert_eq!(
            invoke(&app, "puzzles_forget", json!({ "puzzleId": first["id"] })).unwrap(),
            true
        );
        assert_eq!(
            invoke(&app, "puzzles_next", filter).unwrap()["id"],
            first["id"]
        );
        let themes = invoke(&app, "puzzles_themes", json!({})).unwrap();
        assert_eq!(themes.as_array().unwrap().len(), 73);
    }

    #[test]
    fn a_tactics_round_comes_from_the_bundled_set_easiest_first_without_repeats() {
        let app = app();
        let round = |n: u32| {
            invoke(
                &app,
                "puzzles_round",
                json!({ "filter": {
                    "themes": ["fork"], "without": ["mate"], "maxRating": 999, "round": n, "size": 10
                } }),
            )
            .unwrap()
        };
        let (first, second) = (round(0), round(1));
        let mut seen = std::collections::HashSet::new();
        let mut last = (0, String::new());
        for puzzle in first["puzzles"]
            .as_array()
            .unwrap()
            .iter()
            .chain(second["puzzles"].as_array().unwrap())
        {
            let themes = puzzle["themes"].as_array().unwrap();
            assert!(themes.contains(&json!("fork")) && !themes.contains(&json!("mate")));
            let key = (
                puzzle["rating"].as_i64().unwrap(),
                puzzle["id"].as_str().unwrap().to_string(),
            );
            assert!(
                key.0 <= 999 && key > last,
                "easiest first: {key:?} after {last:?}"
            );
            assert!(seen.insert(key.1.clone()), "{} twice", key.1);
            last = key;
        }
        assert_eq!(seen.len(), 20);
        // Thousands of beginner forks: hundreds of rounds before one comes back.
        assert!(first["rounds"].as_u64().unwrap() > 500);
        assert_eq!(first["rounds"], second["rounds"]);
        let err = invoke(
            &app,
            "puzzles_round",
            json!({ "filter": {
                "themes": ["fork"], "without": [], "maxRating": 999, "round": 0, "size": 0
            } }),
        )
        .unwrap_err();
        assert_eq!(err["kind"], "invalidInput");
    }

    #[test]
    fn no_puzzle_matches_an_impossible_filter() {
        let app = app();
        let none = invoke(
            &app,
            "puzzles_next",
            json!({ "filter": { "minRating": 5000, "maxRating": 6000, "themes": [], "seed": 1 } }),
        )
        .unwrap();
        assert_eq!(none, Value::Null);
    }

    #[test]
    fn board_vision_sessions_are_saved_and_read_back_through_ipc() {
        let app = app();
        let session = json!({ "session": {
            "drill": "find-square", "variant": "", "side": "black", "coordinates": "hidden",
            "plannedQuestions": 10, "sprintSeconds": null,
            "startedAt": NOW - 30_000, "endedAt": NOW, "completed": true,
            "answers": [
                { "side": "black", "target": "e4", "prompt": "e4", "given": "e4", "correct": true, "review": false, "ms": 1500 },
                { "side": "black", "target": "d5", "prompt": "d5", "given": "e4", "correct": false, "review": true, "ms": 2500 }
            ]
        }});
        let saved = invoke(&app, "vision_save_session", session).unwrap();
        assert_eq!(saved["answers"], 2);
        assert_eq!(saved["correct"], 1);
        assert_eq!(saved["medianMs"], 2000);
        assert_eq!(saved["plannedQuestions"], 10);
        assert_eq!(saved["sprintSeconds"], Value::Null);
        assert_eq!(saved["coordinates"], "hidden");

        let progress = invoke(&app, "vision_progress", json!({ "drill": "find-square" })).unwrap();
        assert_eq!(progress["sessions"][0]["id"], saved["id"]);
        assert_eq!(progress["answers"][1]["target"], "d5");
        assert_eq!(progress["answers"][1]["given"], "e4");
        assert_eq!(progress["answers"][1]["review"], true);
        assert_eq!(progress["answers"][1]["side"], "black");
        assert_eq!(progress["answers"][1]["sessionId"], saved["id"]);
        assert_eq!(progress["answers"][1]["endedAt"], NOW);

        let overview = invoke(&app, "vision_overview", json!({})).unwrap();
        assert_eq!(overview.as_array().unwrap().len(), 1);
        assert_eq!(overview[0]["drill"], "find-square");

        // A random session: each answer has its own side, and progress reads it back.
        let random = json!({ "session": {
            "drill": "light-dark", "variant": "", "side": "random", "coordinates": "edges",
            "plannedQuestions": null, "sprintSeconds": 30,
            "startedAt": NOW - 30_000, "endedAt": NOW, "completed": true,
            "answers": [
                { "side": "white", "target": "a1", "prompt": "a1", "given": "dark", "correct": true, "review": false, "ms": 700 },
                { "side": "black", "target": "h1", "prompt": "h1", "given": "light", "correct": true, "review": false, "ms": 800 }
            ]
        }});
        assert_eq!(
            invoke(&app, "vision_save_session", random).unwrap()["side"],
            "random"
        );
        let progress = invoke(&app, "vision_progress", json!({ "drill": "light-dark" })).unwrap();
        assert_eq!(progress["answers"][0]["side"], "white");
        assert_eq!(progress["answers"][1]["side"], "black");

        let err = invoke(
            &app,
            "vision_save_session",
            json!({ "session": {
                "drill": "find-square", "variant": "", "side": "sideways", "coordinates": "edges",
                "plannedQuestions": 10, "sprintSeconds": null, "startedAt": 1, "endedAt": 2,
                "completed": true, "answers": []
            }}),
        )
        .unwrap_err();
        assert_eq!(err["kind"], "invalidInput");
    }

    /// A puzzle as the game review sends it: White hung the queen with 4.Qh5?? in
    /// 1.e4 e5 2.Nf3 Nc6 3.Bc4 Nf6 (the knight on f6 takes it).
    fn review_puzzle(game_id: &str) -> Value {
        json!({
            "gameId": game_id, "gameStartedAt": NOW - 600_000, "opponent": "Stockfish 19 · Level 3",
            "ply": 6, "fen": "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4",
            "lastMove": "g8f6", "lastMoveSan": "Nf6", "played": "d1e2", "kind": "safe",
            "solution": ["e1g1"], "accepted": ["e1g1", "d2d3", "b1c3"],
            "evalsJson": "{\"best\":{\"cp\":40}}", "wcLost": 0.31, "materialLost": 0,
            "theme": "position", "explanationKey": "betterMove",
            "explanationParamsJson": "{\"best\":\"O-O\",\"before\":57,\"after\":26}",
            "explanationText": "O-O was better: your winning chances went from 57% to 26%.",
            "engine": "Stockfish 19", "depth": 18
        })
    }

    #[test]
    fn puzzles_from_your_games_are_saved_scheduled_and_outlive_their_game_through_ipc() {
        let app = app();
        let game = json!({
            "id": null, "status": "finished", "mode": "vs_engine", "white": "You",
            "black": "Stockfish 19 · Level 3", "engineSetupJson": null, "startFen": null,
            "pgn": "1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Qe2 0-1", "result": "0-1", "termination": null, "plyCount": 7
        });
        let game_id = invoke(&app, "games_save", json!({ "input": game })).unwrap();
        let game_id = game_id.as_str().unwrap();

        // Saved from a review: due the same day.
        let saved = invoke(
            &app,
            "my_puzzles_save",
            json!({ "puzzles": [review_puzzle(game_id)], "today": "2026-12-11" }),
        )
        .unwrap();
        assert_eq!(saved, json!({ "added": 1, "again": 0 }));
        assert_eq!(
            invoke(
                &app,
                "my_puzzles_due_count",
                json!({ "today": "2026-12-11" })
            )
            .unwrap(),
            1
        );
        assert_eq!(
            invoke(
                &app,
                "my_puzzles_due_count",
                json!({ "today": "2026-12-10" })
            )
            .unwrap(),
            0
        );
        let list = invoke(&app, "my_puzzles_list", json!({})).unwrap();
        let puzzle = &list[0];
        assert_eq!(puzzle["gameId"], game_id);
        assert_eq!(puzzle["gameExists"], true);
        assert_eq!(puzzle["kind"], "safe");
        assert_eq!(puzzle["solution"], json!(["e1g1"]));
        assert_eq!(puzzle["dueOn"], "2026-12-11");
        assert_eq!(puzzle["stage"], 0);
        assert_eq!(puzzle["learned"], false);
        assert_eq!(puzzle["wcLost"], 0.31);
        assert_eq!(puzzle["lastMoveSan"], "Nf6");
        let id = puzzle["id"].as_str().unwrap();

        // The same mistake again: not a second puzzle.
        let again = invoke(
            &app,
            "my_puzzles_save",
            json!({ "puzzles": [review_puzzle(game_id)], "today": "2026-12-11" }),
        )
        .unwrap();
        assert_eq!(again, json!({ "added": 0, "again": 1 }));
        assert_eq!(
            invoke(&app, "my_puzzles_list", json!({}))
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );

        // Solved at the first try: back tomorrow; a second try today is refused.
        let tried = invoke(
            &app,
            "my_puzzles_record",
            json!({ "id": id, "result": "first_try", "timeMs": 4200, "today": "2026-12-11" }),
        )
        .unwrap();
        assert_eq!(tried["stage"], 1);
        assert_eq!(tried["dueOn"], "2026-12-12");
        assert_eq!(tried["tries"], 1);
        let err = invoke(
            &app,
            "my_puzzles_record",
            json!({ "id": id, "result": "first_try", "timeMs": 4200, "today": "2026-12-11" }),
        )
        .unwrap_err();
        assert_eq!(err["kind"], "invalidInput");
        // Tomorrow, with a hint: the day after, at the same stage; then missed: from the start.
        let hinted = invoke(
            &app,
            "my_puzzles_record",
            json!({ "id": id, "result": "with_hint", "timeMs": 9000, "today": "2026-12-12" }),
        )
        .unwrap();
        assert_eq!(
            (hinted["stage"].clone(), hinted["dueOn"].clone()),
            (json!(1), json!("2026-12-13"))
        );
        let missed = invoke(
            &app,
            "my_puzzles_record",
            json!({ "id": id, "result": "missed", "timeMs": 30000, "today": "2026-12-13" }),
        )
        .unwrap();
        assert_eq!(
            (missed["stage"].clone(), missed["dueOn"].clone()),
            (json!(0), json!("2026-12-14"))
        );
        assert_eq!(missed["lapses"], 1);

        // Deleting the game keeps the puzzle, with where it came from.
        assert_eq!(
            invoke(&app, "games_delete", json!({ "id": game_id })).unwrap(),
            true
        );
        let kept = invoke(&app, "my_puzzles_list", json!({})).unwrap();
        assert_eq!(kept[0]["id"], id);
        assert_eq!(kept[0]["gameExists"], false);
        assert_eq!(kept[0]["gameId"], game_id);
        assert_eq!(kept[0]["opponent"], "Stockfish 19 · Level 3");

        // Bad input says why.
        for (cmd, args) in [
            ("my_puzzles_due_count", json!({ "today": "11/12/2026" })),
            (
                "my_puzzles_save",
                json!({ "puzzles": [review_puzzle(game_id)], "today": "2026-02-30" }),
            ),
            (
                "my_puzzles_save",
                json!({ "puzzles": [], "today": "2026-12-11" }),
            ),
            (
                "my_puzzles_record",
                json!({ "id": id, "result": "first_try", "timeMs": 1, "today": "tomorrow" }),
            ),
        ] {
            assert_eq!(
                invoke(&app, cmd, args).unwrap_err()["kind"],
                "invalidInput",
                "{cmd}"
            );
        }
        let err = invoke(
            &app,
            "my_puzzles_record",
            json!({ "id": id, "result": "solved", "timeMs": 1, "today": "2026-12-14" }),
        )
        .unwrap_err();
        assert!(
            err.to_string().contains("solved"),
            "an unknown result is refused: {err}"
        );
        assert_eq!(
            invoke(
                &app,
                "my_puzzles_record",
                json!({ "id": "nope", "result": "missed", "timeMs": 1, "today": "2026-12-14" }),
            )
            .unwrap_err()["kind"],
            "notFound"
        );

        // Deleted by hand, with its tries.
        assert_eq!(
            invoke(&app, "my_puzzles_delete", json!({ "id": id })).unwrap(),
            true
        );
        assert_eq!(
            invoke(&app, "my_puzzles_list", json!({})).unwrap(),
            json!([])
        );
        assert_eq!(
            invoke(&app, "my_puzzles_delete", json!({ "id": id })).unwrap(),
            false
        );
    }

    #[test]
    fn puzzles_you_make_are_created_listed_edited_and_deleted_through_ipc() {
        let app = app();
        assert_eq!(
            invoke(&app, "custom_puzzles_list", json!({})).unwrap(),
            json!([])
        );
        // 1.e4 e5 2.Bc4 Nc6 3.Qh5 Nf6: 4.Qxf7 is mate.
        let fen = "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4";
        let made = invoke(
            &app,
            "custom_puzzles_create",
            json!({ "puzzle": { "name": "Mate on f7", "fen": fen, "solution": { "v": 1, "line": ["h5f7"] }, "note": "Scholar's mate" } }),
        )
        .unwrap();
        let id = made["id"].as_str().unwrap().to_owned();
        assert_eq!(made["name"], "Mate on f7");
        assert_eq!(made["fen"], fen);
        assert_eq!(made["solution"], json!({ "v": 1, "line": ["h5f7"] }));
        assert_eq!(made["side"], "white");
        assert_eq!(made["format"], 1);
        assert_eq!(made["problem"], Value::Null);
        assert_eq!(made["note"], "Scholar's mate");
        assert_eq!(made["createdAt"], made["updatedAt"]);
        assert_eq!(
            invoke(&app, "custom_puzzles_list", json!({})).unwrap(),
            json!([made])
        );

        // Edited: another name, no note.
        let edited = invoke(
            &app,
            "custom_puzzles_update",
            json!({ "id": id, "puzzle": { "name": "Mate in one", "fen": fen, "solution": { "v": 1, "line": ["h5f7"] }, "note": null } }),
        )
        .unwrap();
        assert_eq!(edited["id"], id.as_str());
        assert_eq!(edited["name"], "Mate in one");
        assert_eq!(edited["note"], Value::Null);
        assert_eq!(edited["createdAt"], made["createdAt"]);

        // Bad input says why; an unknown puzzle is not found.
        for args in [
            json!({ "puzzle": { "name": "", "fen": fen, "solution": { "v": 1, "line": ["h5f7"] }, "note": null } }),
            json!({ "puzzle": { "name": "Mate", "fen": fen, "solution": { "v": 1, "line": [] }, "note": null } }),
            json!({ "puzzle": { "name": "Mate", "fen": fen, "solution": { "v": 1, "line": ["h5h9"] }, "note": null } }),
            json!({ "puzzle": { "name": "Mate", "fen": "nonsense", "solution": { "v": 1, "line": ["h5f7"] }, "note": null } }),
        ] {
            assert_eq!(
                invoke(&app, "custom_puzzles_create", args).unwrap_err()["kind"],
                "invalidInput"
            );
        }
        assert_eq!(
            invoke(
                &app,
                "custom_puzzles_update",
                json!({ "id": "nope", "puzzle": { "name": "Mate", "fen": fen, "solution": { "v": 1, "line": ["h5f7"] }, "note": null } }),
            )
            .unwrap_err()["kind"],
            "notFound"
        );

        assert_eq!(
            invoke(&app, "custom_puzzles_delete", json!({ "id": id })).unwrap(),
            true
        );
        assert_eq!(
            invoke(&app, "custom_puzzles_delete", json!({ "id": id })).unwrap(),
            false
        );
        assert_eq!(
            invoke(&app, "custom_puzzles_list", json!({})).unwrap(),
            json!([])
        );
    }

    // Blindfold voice, as far as it goes without a microphone, a speaker or
    // the downloaded models (CI has none of them).

    #[test]
    #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
    fn on_a_new_data_folder_the_voice_pack_is_all_still_to_download() {
        let app = app();
        let status = invoke(&app, "voice_status", json!({})).unwrap();
        // Listening: the pinned files' 879,470,658 bytes; speaking: Kokoro and its voice.
        assert_eq!(
            status,
            json!({
                "listening": { "installed": false, "downloadMb": 1106 },
                "speaking": { "installed": false, "downloadMb": 93 }
            })
        );
    }

    #[test]
    #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
    fn the_speech_sounds_of_each_phrase_come_back_in_order() {
        let app = app();
        let sounds = invoke(
            &app,
            "voice_sounds",
            json!({ "texts": ["knight f 3", "rook h 8", "knight f 3"] }),
        )
        .unwrap();
        let sounds: Vec<&str> = sounds
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s.as_str().unwrap())
            .collect();
        assert_eq!(sounds.len(), 3);
        // "knight" is /naɪt/ and "rook" /ɹʊk/ in the dictionaries.
        assert!(sounds[0].starts_with("naɪt"), "{sounds:?}");
        assert!(sounds[1].starts_with("ɹʊk"), "{sounds:?}");
        assert_eq!(sounds[0], sounds[2]); // the same phrase, the same sounds
    }

    #[test]
    #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
    fn listening_without_the_model_says_so_before_the_microphone_is_opened() {
        let app = app();
        let err = invoke(&app, "voice_listen", json!({ "onEvent": "__CHANNEL__:1" })).unwrap_err();
        assert_eq!(err["kind"], "notFound");
        assert!(err["message"].as_str().unwrap().contains("not downloaded"));
    }

    #[test]
    fn cancelling_stopping_and_naming_the_devices_always_answer() {
        let app = app();
        assert_eq!(
            invoke(&app, "voice_cancel", json!({})).unwrap(),
            Value::Null
        );
        // Nothing is being said: stopping is a quiet no-op.
        assert_eq!(invoke(&app, "speech_stop", json!({})).unwrap(), Value::Null);
        // The names of this computer's devices, or null where there are none (CI).
        let devices = invoke(&app, "voice_devices", json!({})).unwrap();
        for key in ["microphone", "speaker"] {
            assert!(
                devices[key].is_null() || devices[key].is_string(),
                "{devices}"
            );
        }
    }

    // Blindfold voice with the voice pack downloaded (EIGHTH_RANK_COHERE_DATA,
    // EIGHTH_RANK_TTS_DATA) and the virtual microphone and speaker of
    // scripts/virtual-audio.mjs, as CI runs them. Without them these return
    // at once.

    #[test]
    #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
    fn with_the_voice_pack_downloaded_there_is_nothing_left_to_download() {
        let (Some(listening), Some(speaking)) = (
            crate::voice::testing::listening_models(),
            crate::voice::testing::speaking_models(),
        ) else {
            return; // needs the downloaded voice pack
        };
        let pack = listening.and(speaking);
        let app = start(|data| pack.link_into(data));
        assert_eq!(
            invoke(&app, "voice_status", json!({})).unwrap(),
            json!({
                "listening": { "installed": true, "downloadMb": 0 },
                "speaking": { "installed": true, "downloadMb": 0 }
            })
        );
        // Nothing is missing: done at once (the test files are not downloads).
        assert_eq!(
            invoke(
                &app,
                "voice_download",
                json!({ "onProgress": "__CHANNEL__:1" })
            )
            .unwrap(),
            Value::Null
        );
    }

    #[cfg(target_os = "linux")]
    mod with_virtual_audio {
        use super::*;
        use crate::voice::testing::{self, RECORDING_RATE, virtual_audio};
        use std::time::Duration;

        /// A 30 ms frame louder than this (RMS) is voice: the virtual speaker
        /// is silent otherwise.
        const VOICE: f32 = 0.01;

        /// Seconds of voice in a recording of the speaker.
        fn voice_heard(recorded: &[f32]) -> f32 {
            testing::loud_span(recorded, RECORDING_RATE, VOICE).map_or(0.0, |(start, end)| {
                (end - start) as f32 / RECORDING_RATE as f32
            })
        }

        #[test]
        fn the_devices_are_the_ones_the_sound_server_chose() {
            let Some(_audio) = virtual_audio() else {
                return; // needs the virtual devices
            };
            let app = app();
            assert_eq!(
                invoke(&app, "voice_devices", json!({})).unwrap(),
                json!({
                    "microphone": "8th Rank test microphone",
                    "speaker": "8th Rank test speaker"
                })
            );
        }

        /// With the voice downloaded the app speaks in its own voice, and
        /// speech_stop cuts it off: "Which one: knight b d 2 or knight f d 2?"
        /// is about two and a half seconds of voice; stopped once 0.3 s of it
        /// has been heard, far less of it is heard.
        ///
        /// The test waits for the voice itself to come out of the speaker,
        /// never for a fixed time after speech_say: the voice starts with a
        /// third of a second of silence and the speaker opens late on a busy
        /// computer, so half a second after speech_say once left 0.09 s of
        /// voice before the stop (CI's coverage run).
        #[test]
        fn the_app_speaks_in_its_own_voice_and_stops_when_asked() {
            let Some(audio) = virtual_audio() else {
                return;
            };
            let Some(speaking) = testing::speaking_models() else {
                return;
            };
            let app = start(|data| speaking.link_into(data));
            let recording = audio.record_speaker();
            assert_eq!(
                invoke(&app, "speech_say", json!({ "text": "short castle" })).unwrap(),
                Value::Null
            );
            // Its 0.7 s of voice is over well within 2 s of the first sound.
            recording.wait_until_heard(VOICE, 0.1, Duration::from_secs(10));
            let castle = voice_heard(&recording.stop(Duration::from_millis(2_000)));
            assert!(
                (0.4..2.0).contains(&castle),
                "{castle} s of \"short castle\""
            );

            let recording = audio.record_speaker();
            let question = "Which one: knight b d 2 or knight f d 2?";
            invoke(&app, "speech_say", json!({ "text": question })).unwrap();
            recording.wait_until_heard(VOICE, 0.3, Duration::from_secs(10));
            assert_eq!(invoke(&app, "speech_stop", json!({})).unwrap(), Value::Null);
            let cut = voice_heard(&recording.stop(Duration::from_millis(2_500)));
            println!("heard {castle} s of \"short castle\", {cut} s of the question");
            assert!((0.3..1.2).contains(&cut), "{cut} s of the question heard");
        }

        /// A steady tone of amplitude 0.1 in the room measures 0.1/√2.
        #[test]
        fn the_room_check_measures_the_room() {
            let Some(audio) = virtual_audio() else {
                return;
            };
            let dir = tempfile::tempdir().unwrap();
            let hum = dir.path().join("hum.wav");
            testing::write_wav(&hum, &testing::tone(440.0, 0.1, 4.0, 48_000), 48_000);
            let app = app();
            let _playing = audio.play_into_microphone(&hum);
            let level = invoke(
                &app,
                "voice_calibrate",
                json!({ "onEvent": "__CHANNEL__:1" }),
            )
            .unwrap()
            .as_f64()
            .unwrap();
            let expected = 0.1 / 2f64.sqrt();
            assert!((level - expected).abs() < expected * 0.05, "{level}");
        }

        /// "Knight f three" said into the microphone comes back as the move;
        /// while listening, a second listen is refused.
        #[test]
        fn a_spoken_move_is_heard() {
            let Some(audio) = virtual_audio() else {
                return;
            };
            let Some(listening) = testing::listening_models() else {
                return;
            };
            let app = start(|data| listening.link_into(data));
            let window = app.window.clone();
            let listen = std::thread::spawn(move || {
                invoke_on(
                    &window,
                    "voice_listen",
                    json!({ "onEvent": "__CHANNEL__:1" }),
                )
            });
            // The model loads first, then the microphone opens.
            audio.wait_until_the_microphone_is_open(Duration::from_secs(60));
            let err =
                invoke(&app, "voice_listen", json!({ "onEvent": "__CHANNEL__:2" })).unwrap_err();
            assert_eq!(err["kind"], "invalidInput", "{err}");
            let _playing = audio.play_into_microphone(&testing::knight_f_three());
            let heard = listen.join().unwrap().unwrap();
            assert!(
                testing::names_knight_f3(heard.as_str().unwrap()),
                "heard {heard}"
            );
        }

        #[test]
        fn cancelled_listening_hears_nothing() {
            let Some(audio) = virtual_audio() else {
                return;
            };
            let Some(listening) = testing::listening_models() else {
                return;
            };
            let app = start(|data| listening.link_into(data));
            let window = app.window.clone();
            let listen = std::thread::spawn(move || {
                invoke_on(
                    &window,
                    "voice_listen",
                    json!({ "onEvent": "__CHANNEL__:1" }),
                )
            });
            audio.wait_until_the_microphone_is_open(Duration::from_secs(60));
            assert_eq!(
                invoke(&app, "voice_cancel", json!({})).unwrap(),
                Value::Null
            );
            assert_eq!(listen.join().unwrap().unwrap(), json!(""));
        }
    }

    /// Online play's commands with nothing running: plain answers, the
    /// error kinds the window branches on, and no network at all.
    #[test]
    fn online_commands_without_a_game() {
        let app = app();
        let id = "0123456789abcdef0123456789abcdef";
        let err = invoke(
            &app,
            "online_send",
            json!({ "id": id, "message": { "type": "resign" } }),
        )
        .unwrap_err();
        assert_eq!(err["kind"], "online");
        assert_eq!(
            invoke(&app, "online_accept", json!({ "id": id })).unwrap_err()["kind"],
            "online"
        );
        // No call without a game; an action that does not exist is refused by its shape.
        let call = invoke(&app, "online_call", json!({ "id": id, "action": "talk" })).unwrap_err();
        assert_eq!(call["kind"], "online");
        assert_eq!(call["message"], "No online game is running.");
        assert!(invoke(&app, "online_call", json!({ "id": id, "action": "shout" })).is_err());
        // A device chosen with no game: nothing to switch (it is saved by the window).
        assert_eq!(
            invoke(
                &app,
                "online_call_device",
                json!({ "kind": "microphone", "device": "pulseaudio:x" })
            )
            .unwrap(),
            Value::Null
        );
        assert!(
            invoke(
                &app,
                "online_call_device",
                json!({ "kind": "camera", "device": null })
            )
            .is_err()
        );
        // What a call opens: the devices the window saved.
        {
            use tauri::Manager;
            let state = app.window.state::<AppState>();
            assert_eq!(saved_call_devices(&state), (None, None));
            invoke(
                &app,
                "settings_set",
                json!({ "key": "call.microphone", "valueJson": "\"pulseaudio:usb\"" }),
            )
            .unwrap();
            invoke(
                &app,
                "settings_set",
                json!({ "key": "call.speaker", "valueJson": "null" }),
            )
            .unwrap();
            assert_eq!(
                saved_call_devices(&state),
                (Some("pulseaudio:usb".into()), None)
            );
        }
        // The device list has its shape (whatever this computer has: it is only listed).
        let devices = invoke(&app, "call_devices", json!({})).unwrap();
        assert!(devices["microphones"].is_array() && devices["speakers"].is_array());
        assert!(devices.get("defaultMicrophone").is_some());
        assert_eq!(invoke(&app, "online_games", json!({})).unwrap(), json!([]));
        assert_eq!(
            invoke(&app, "online_leave", json!({ "id": id })).unwrap(),
            json!(null)
        );
        let text = invoke(&app, "online_diagnostics", json!({ "id": id })).unwrap();
        assert!(text.as_str().unwrap().contains("no online game"));
        // A typing mistake is caught before anything else.
        let typo = invoke(
            &app,
            "online_join",
            json!({ "code": "7KQ2-M9XA-3FDR", "onEvent": "__CHANNEL__:1" }),
        )
        .unwrap_err();
        assert_eq!(typo["kind"], "invalidInput");
        assert!(typo["message"].as_str().unwrap().contains("typing mistake"));
        // A message that is not well formed is refused by its shape.
        let bad = invoke(
            &app,
            "online_send",
            json!({ "id": id, "message": { "type": "move", "ply": 0, "uci": "e2e9", "thinkMs": 1, "board": "0123456789abcdef" } }),
        )
        .unwrap_err();
        assert_eq!(bad["kind"], "online");
        // Protocol 2: a move without the board after it is not a move at all.
        assert!(
            invoke(
                &app,
                "online_send",
                json!({ "id": id, "message": { "type": "move", "ply": 0, "uci": "e2e4", "thinkMs": 1 } }),
            )
            .is_err()
        );
    }

    /// 0.8.0: every online command names its game by an id, which is refused
    /// by its shape when it is not one (it never reaches a file name); with
    /// no game, renaming and returning say so.
    #[test]
    fn online_commands_name_their_game_by_an_id() {
        let app = app();
        let id = "0123456789abcdef0123456789abcdef";
        let err = invoke(
            &app,
            "online_send",
            json!({ "id": id, "message": { "type": "resign" } }),
        )
        .unwrap_err();
        assert_eq!(err["message"], "No online game is running.");
        for bad in [
            "../../etc/passwd",
            "0123",
            "0123456789ABCDEF0123456789ABCDEF",
            "",
        ] {
            assert!(
                invoke(&app, "online_accept", json!({ "id": bad })).is_err(),
                "{bad}"
            );
            assert!(
                invoke(&app, "online_leave", json!({ "id": bad })).is_err(),
                "{bad}"
            );
        }
        assert!(
            invoke(
                &app,
                "online_send",
                json!({ "message": { "type": "resign" } })
            )
            .is_err()
        );
        let rename = invoke(&app, "online_rename", json!({ "id": id, "name": "x" })).unwrap_err();
        assert_eq!(rename["kind"], "online");
        let resume = invoke(
            &app,
            "online_resume",
            json!({ "id": id, "onEvent": "__CHANNEL__:1" }),
        )
        .unwrap_err();
        assert!(
            resume["message"]
                .as_str()
                .unwrap()
                .contains("no online game")
        );
    }
}

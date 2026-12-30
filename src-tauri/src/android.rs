//! Android app, with an optional loopback relay for debug builds.
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;

use tauri::Manager;
use tokio::sync::{Mutex, OwnedMutexGuard};

use crate::db::{self, Db};
use crate::error::{AppError, CommandError};
use crate::puzzles::{PuzzleStore, STORE_FILE_NAME};

#[path = "offline.rs"]
mod offline;
pub use offline::*;
#[path = "import_commands.rs"]
mod import_commands;
use import_commands::*;

#[cfg(all(feature = "online-test", not(debug_assertions)))]
compile_error!("The Android local relay is for debug builds only");
#[path = "play_online.rs"]
mod play_online;
use play_online::*;
#[path = "android_online.rs"]
mod local;
use local::{checked_online_env, online_env};

#[tauri::command]
fn open_link(app: tauri::AppHandle, url: String) -> Result<(), CommandError> {
    use tauri_plugin_opener::OpenerExt;
    if !crate::links::is_allowed_link(&url) {
        return Err(crate::error::AppError::InvalidInput("Unknown link".into()).into());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| crate::error::AppError::InvalidInput(e.to_string()).into())
}

/// Back on Play with nothing open (src/android/back.ts): the app goes to the background, as with
/// Home, so that a game, a call or a session goes on.
#[tauri::command]
fn leave_app(webview: tauri::WebviewWindow) -> Result<(), String> {
    webview
        .with_webview(|view| {
            view.jni_handle().exec(|env, activity, _| {
                let _ = env.call_method(activity, "moveTaskToBack", "(Z)Z", &[true.into()]);
            });
        })
        .map_err(|e| e.to_string())
}

fn resolve_engine_program(state: &AppState, engine_id: i64) -> Result<PathBuf, CommandError> {
    let engine = db::engines::get(&state.db()?.lock(), engine_id)?;
    if !engine.is_bundled || engine.path != db::engines::BUNDLED_STOCKFISH_PATH {
        return Err(crate::error::AppError::InvalidInput("Unknown Android engine".into()).into());
    }
    let dir = std::env::var_os("EIGHTH_RANK_NATIVE_LIBRARY_DIR").ok_or_else(|| {
        crate::error::AppError::Engine("Missing Android library directory".into())
    })?;
    Ok(PathBuf::from(dir).join("libstockfish.so"))
}

struct AndroidUpdates {
    plugin: tauri::plugin::PluginHandle<tauri::Wry>,
    /// The updates cancelled so far, by the window's number for them: Cancel can come before
    /// Android has anything to stop.
    cancelled: std::sync::Mutex<HashSet<u64>>,
}

#[tauri::command]
async fn android_update(
    app: tauri::AppHandle,
    updates: tauri::State<'_, AndroidUpdates>,
    install: bool,
    id: u64,
    on_progress: tauri::ipc::Channel<u8>,
) -> Result<String, String> {
    use crate::online::android_release::{self, Update};
    use tauri::plugin::mobile::PluginInvokeError;
    use tauri_plugin_opener::OpenerExt;
    if cfg!(all(debug_assertions, not(feature = "online-test"))) {
        return Ok("preview".into());
    }
    let latest = local::latest_version(&app).await?;
    if !android_release::update_available(&app.package_info().version, &latest) {
        return Ok("current".into());
    }
    if !install {
        return Ok("available".into());
    }
    let installer: String = updates
        .plugin
        .run_mobile_plugin_async("installer", ())
        .await
        .map_err(|_| "Could not identify the installer.")?;
    if updates.cancelled.lock().unwrap().contains(&id) {
        return Err("cancelled".into());
    }
    match android_release::update_from(&installer, &latest) {
        Update::Page(url) => app
            .opener()
            .open_url(url, None::<&str>)
            .map_err(|_| "Could not open the update page.")?,
        // Its errors are codes: network, space, blocked, cancelled or failed (UpdatesPlugin.kt).
        Update::Apk(url) => updates
            .plugin
            .run_mobile_plugin_async(
                "install",
                serde_json::json!({"id": id, "url": url, "onProgress": on_progress}),
            )
            .await
            .map_err(|error| {
                match error {
                    PluginInvokeError::InvokeRejected(answer) => answer.code,
                    _ => None,
                }
                .unwrap_or_else(|| "failed".into())
            })?,
    }
    Ok("available".into())
}

#[tauri::command]
async fn android_update_cancel(
    updates: tauri::State<'_, AndroidUpdates>,
    id: u64,
) -> Result<(), String> {
    updates.cancelled.lock().unwrap().insert(id);
    updates
        .plugin
        .run_mobile_plugin_async("cancel", serde_json::json!({"id": id}))
        .await
        .map_err(|e| e.to_string())
}

/// Shows Android's own question about the update again.
#[tauri::command]
async fn android_update_ask(updates: tauri::State<'_, AndroidUpdates>) -> Result<(), String> {
    updates
        .plugin
        .run_mobile_plugin_async("ask", ())
        .await
        .map_err(|e| e.to_string())
}

struct Documents(tauri::plugin::PluginHandle<tauri::Wry>);

#[tauri::command]
async fn export_pgn(files: tauri::State<'_, Documents>, text: String) -> Result<bool, String> {
    files
        .0
        .run_mobile_plugin_async("save", serde_json::json!({"text":text}))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn import_pgn(files: tauri::State<'_, Documents>) -> Result<String, String> {
    files
        .0
        .run_mobile_plugin_async("load", ())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn call_permission(voice: tauri::State<'_, PhoneVoice>) -> Result<(), String> {
    voice
        .0
        .run_mobile_plugin_async("callPermission", ())
        .await
        .map_err(|_| "Microphone permission is required to talk.".into())
}

struct PhoneVoice(tauri::plugin::PluginHandle<tauri::Wry>);

#[tauri::command]
async fn speak_move(voice: tauri::State<'_, PhoneVoice>, text: String) -> Result<(), String> {
    voice
        .0
        .run_mobile_plugin_async("speakMove", serde_json::json!({"text":text}))
        .await
        .map_err(|error| match error {
            tauri::plugin::mobile::PluginInvokeError::InvokeRejected(response)
                if response.code.as_deref() == Some("timeout") =>
            {
                "timeout".into()
            }
            _ => "unavailable".into(),
        })
}

#[tauri::command]
async fn stop_speaking(voice: tauri::State<'_, PhoneVoice>) -> Result<(), String> {
    voice
        .0
        .run_mobile_plugin_async("stopSpeaking", ())
        .await
        .map_err(|_| "unavailable".into())
}

pub struct AppState {
    version: String,
    report_relay: String,
    /// Chess.com's API, or EIGHTH_RANK_CHESSCOM_URL.
    chesscom_url: String,
    data_dir: PathBuf,
    sessions: crate::engine::EngineSessions,
    voice: crate::voice::VoiceState,
    online: crate::online::manager::Online,
    classroom: crate::online::classroom::Classroom,
    maia: crate::maia::Maia,
    db: Result<Db, CommandError>,
    puzzle_path: PathBuf,
    puzzle_store: Arc<Mutex<Option<PuzzleStore>>>,
}

impl AppState {
    fn db(&self) -> Result<&Db, CommandError> {
        self.db.as_ref().map_err(Clone::clone)
    }

    /// Reads Maia's network from the APK, as the puzzle set is.
    fn maia_file(&self) -> impl FnOnce() -> crate::error::AppResult<Vec<u8>> + Send + use<> {
        || {
            let apk = std::env::var_os("EIGHTH_RANK_BASE_APK")
                .ok_or_else(|| AppError::NotFound("Android package".into()))?;
            crate::maia::from_apk(&PathBuf::from(apk))
        }
    }

    async fn puzzles(&self) -> Result<OwnedMutexGuard<Option<PuzzleStore>>, CommandError> {
        let mut store = self.puzzle_store.clone().lock_owned().await;
        if store.is_some() && self.puzzle_path.is_file() {
            return Ok(store);
        }
        // The APK is read and SQLite built on a blocking thread. Keep the lock
        // there even if the requesting page closes so concurrent requests cannot
        // race the same .building file. An evicted index may still have an open FD.
        let path = self.puzzle_path.clone();
        tokio::task::spawn_blocking(move || {
            *store = None;
            let apk = std::env::var_os("EIGHTH_RANK_BASE_APK")
                .ok_or_else(|| AppError::NotFound("Android package".into()))?;
            *store = Some(PuzzleStore::open_apk(&path, &PathBuf::from(apk))?);
            Ok(store)
        })
        .await
        .map_err(|e| AppError::Io(std::io::Error::other(e)))?
    }
}

#[tauri::mobile_entry_point]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("androidupdates")
                .setup(|app, api| {
                    app.manage(AndroidUpdates {
                        plugin: api
                            .register_android_plugin("org.eighthrank.chess", "UpdatesPlugin")?,
                        cancelled: Default::default(),
                    });
                    Ok(())
                })
                .build(),
        )
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("documents")
                .setup(|app, api| {
                    app.manage(Documents(api.register_android_plugin(
                        "org.eighthrank.chess",
                        "DocumentsPlugin",
                    )?));
                    Ok(())
                })
                .build(),
        )
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("phonevoice")
                .setup(|app, api| {
                    app.manage(PhoneVoice(
                        api.register_android_plugin("org.eighthrank.chess", "VoicePlugin")?,
                    ));
                    Ok(())
                })
                .build(),
        )
        .on_page_load({
            let loads = crate::PageLoads::default();
            move |webview, payload| {
                if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                    let state = webview.try_state::<AppState>();
                    loads.started(
                        state
                            .as_ref()
                            .map(|s| (&s.sessions, &s.classroom, &s.online)),
                    );
                }
            }
        })
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            let db = db::open(
                &dir.join(db::DB_FILE_NAME),
                &dir.join(db::BACKUPS_DIR_NAME),
                crate::now_ms(),
            )
            .and_then(|(conn, _)| {
                db::engines::ensure_bundled(&conn, crate::now_ms())?;
                db::games::apply_retention(&conn, crate::now_ms())?;
                Ok(Db::new(conn))
            })
            .map_err(CommandError::from);
            // The index is rebuilt from the APK if Android clears the cache.
            let version = app.package_info().version.to_string();
            let handle = app.handle().clone();
            crate::error_reports::install_panic_hook(
                dir.clone(),
                crate::error_reports::app_info(&version, crate::install::InstallKind::current()),
                move |fingerprint| {
                    use tauri::Emitter;
                    let _ =
                        handle.emit(crate::error_reports::PENDING_EVENT, fingerprint.to_owned());
                },
            );
            app.manage(AppState {
                version,
                report_relay: crate::error_reports::relay_url(),
                chesscom_url: crate::chesscom::api_url(),
                data_dir: dir,
                sessions: Default::default(),
                voice: Default::default(),
                online: Default::default(),
                classroom: Default::default(),
                maia: Default::default(),
                db,
                puzzle_path: app.path().app_cache_dir()?.join(STORE_FILE_NAME),
                puzzle_store: Default::default(),
            });
            Ok(())
        })
        .invoke_handler({
            let offline: Box<dyn Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync> =
                Box::new(tauri::generate_handler![
                    error_report_send,
                    user_report_send,
                    error_report_prepare,
                    error_reports_pending,
                    error_report_forget,
                    user_report_about,
                    open_link,
                    leave_app,
                    android_update,
                    android_update_cancel,
                    android_update_ask,
                    import_pgn,
                    export_pgn,
                    speak_move,
                    voice_sounds,
                    stop_speaking,
                    call_permission,
                    engines_list,
                    engine_start,
                    engine_send,
                    engine_stop,
                    crate::system::system_resources,
                    maia_answer,
                    settings_get_all,
                    settings_set,
                    games_save,
                    games_list,
                    games_latest_unfinished,
                    games_get,
                    my_puzzles_save,
                    my_puzzles_list,
                    my_puzzles_due_count,
                    my_puzzles_record,
                    my_puzzles_delete,
                    custom_puzzles_list,
                    custom_puzzles_create,
                    custom_puzzles_update,
                    custom_puzzles_delete,
                    games_delete,
                    games_count_older_than,
                    games_purge_older_than,
                    chesscom_lookup,
                    chesscom_connect,
                    chesscom_sync_plan,
                    chesscom_month_games,
                    chesscom_save,
                    imports_account,
                    imports_disconnect,
                    vision_save_session,
                    vision_progress,
                    vision_overview,
                    puzzles_round,
                    puzzles_next,
                    puzzles_record,
                    puzzles_themes,
                    puzzles_stats,
                    puzzles_forget
                ]);
            {
                let games: Box<dyn Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync> =
                    Box::new(tauri::generate_handler![
                        local::online_gate,
                        classroom_open,
                        classroom_update,
                        classroom_leave,
                        online_chat,
                        online_rename,
                        online_call,
                        online_diagnostics,
                        online_my_name,
                        online_create,
                        online_join,
                        online_accept,
                        online_send,
                        online_games,
                        online_resume,
                        online_leave,
                        games_save_online
                    ]);
                move |invoke: tauri::ipc::Invoke<tauri::Wry>| {
                    if invoke.message.command().starts_with("classroom_")
                        || invoke.message.command().starts_with("online_")
                        || invoke.message.command() == "games_save_online"
                    {
                        games(invoke)
                    } else {
                        offline(invoke)
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("could not start 8th Rank");
}

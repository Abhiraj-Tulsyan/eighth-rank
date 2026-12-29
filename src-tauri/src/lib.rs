pub mod chesscom;
#[cfg_attr(target_os = "android", path = "android.rs")]
pub mod commands;
pub mod db;
pub mod engine;
pub mod error;
pub mod error_reports;
pub mod install;
pub mod links;
pub mod maia;
#[cfg(not(target_os = "android"))]
pub mod one_copy;
pub mod online;
pub mod puzzles;
#[cfg(not(target_os = "android"))]
pub mod speech;
#[cfg(not(target_os = "android"))]
pub mod startup_env;
pub mod system;
#[cfg(all(feature = "update-test", not(target_os = "android")))]
pub mod update_test;
#[cfg(not(target_os = "android"))]
pub mod updates;
#[cfg(not(target_os = "android"))]
pub mod voice;
#[cfg(target_os = "android")]
pub mod voice {
    pub mod sounds;
    #[derive(Default)]
    pub struct VoiceState {
        pub sounds: std::sync::Mutex<Option<std::sync::Arc<sounds::Sounds>>>,
    }
}
#[cfg(not(target_os = "android"))]
pub mod window_fit;

#[cfg(all(test, unix))]
pub(crate) mod test_scripts;

#[cfg(not(target_os = "android"))]
use std::path::Path;

#[cfg(not(target_os = "android"))]
use tauri::Manager;
#[cfg(not(target_os = "android"))]
use tauri_plugin_log::{Target, TargetKind};

#[cfg(not(target_os = "android"))]
use crate::commands::AppState;
#[cfg(not(target_os = "android"))]
use crate::one_copy::OneCopy;

/// Current time as Unix milliseconds (UTC).
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

/// The pages loaded in the main window, so the first page is told from a reload
/// (on Windows F5, Ctrl+R or the right-click menu) that discards the old page's
/// channels and unsaved board. Hash navigation inside the app is not a new page.
#[derive(Default)]
pub struct PageLoads(std::sync::atomic::AtomicBool);

impl PageLoads {
    /// A page started loading (Tauri's `PageLoadEvent::Started`, before any of
    /// its code runs). `app` is `None` while the app's state does not exist yet
    /// (the window is made before it): that page still counts, so a later
    /// one is never taken for the first.
    pub fn started(
        &self,
        app: Option<(
            &engine::EngineSessions,
            &online::classroom::Classroom,
            &online::manager::Online,
        )>,
    ) {
        let first = !self.0.swap(true, std::sync::atomic::Ordering::Relaxed);
        let Some((sessions, classroom, online)) = app else {
            return;
        };
        classroom.reload();
        online.page_reloaded();
        // Nothing would stop the old page's engines (its time limit went with
        // it): they would search until the app closes. The new page starts its
        // own. The first page has none yet; an engine the app started itself
        // (the update test's, at start-up) is kept. An engine still starting at
        // this instant is missed: nobody can send it a search, so it sits idle
        // (measured: no CPU, about 52 MB) until the app closes.
        if !first {
            sessions.stop_all();
        }
    }
}

/// Where the generated TypeScript bindings live (relative to `src-tauri/`).
#[cfg(not(target_os = "android"))]
pub const BINDINGS_PATH: &str = "../src/lib/bindings.ts";

/// Every command the frontend can call. Bindings are generated from this list.
/// Generic over the runtime so tests can use Tauri's mock runtime.
#[cfg(not(target_os = "android"))]
pub fn specta_builder<R: tauri::Runtime>() -> tauri_specta::Builder<R> {
    tauri_specta::Builder::<R>::new()
        .commands(tauri_specta::collect_commands![
            commands::app_info,
            commands::settings_get_all,
            commands::settings_set,
            commands::engines_list,
            commands::games_save,
            commands::games_save_online,
            commands::games_list,
            commands::games_get,
            commands::games_latest_unfinished,
            commands::games_delete,
            commands::games_count_older_than,
            commands::games_purge_older_than,
            commands::chesscom_lookup,
            commands::chesscom_connect,
            commands::chesscom_sync_plan,
            commands::chesscom_month_games,
            commands::chesscom_save,
            commands::imports_account,
            commands::imports_disconnect,
            commands::engine_start,
            commands::engine_send,
            commands::engine_stop,
            system::system_resources,
            commands::maia_answer,
            commands::speech_say,
            commands::puzzles_next,
            commands::puzzles_round,
            commands::puzzles_record,
            commands::puzzles_themes,
            commands::puzzles_stats,
            commands::puzzles_forget,
            commands::speech_stop,
            commands::voice_status,
            commands::voice_download,
            commands::voice_calibrate,
            commands::voice_sounds,
            commands::voice_listen,
            commands::voice_cancel,
            commands::voice_devices,
            commands::vision_save_session,
            commands::vision_progress,
            commands::vision_overview,
            commands::my_puzzles_save,
            commands::my_puzzles_list,
            commands::my_puzzles_due_count,
            commands::my_puzzles_record,
            commands::my_puzzles_delete,
            commands::custom_puzzles_list,
            commands::custom_puzzles_create,
            commands::custom_puzzles_update,
            commands::custom_puzzles_delete,
            commands::update_check::<R>,
            commands::update_prepare::<R>,
            commands::update_download::<R>,
            commands::update_back_up,
            commands::update_install::<R>,
            commands::update_quit::<R>,
            commands::error_report_prepare,
            commands::error_report_send,
            commands::open_link,
            commands::error_reports_pending,
            commands::error_report_forget,
            commands::error_reports_test_mode,
            commands::error_report_test_panic,
            commands::user_report_about,
            commands::user_report_send,
            commands::online_gate::<R>,
            commands::classroom_open::<R>,
            commands::classroom_update,
            commands::classroom_leave,
            commands::online_create::<R>,
            commands::online_join::<R>,
            commands::online_accept,
            commands::online_send,
            commands::online_call,
            commands::online_chat,
            commands::online_call_device,
            commands::online_my_name,
            commands::call_devices,
            commands::online_leave::<R>,
            commands::online_games::<R>,
            commands::online_resume::<R>,
            commands::online_rename::<R>,
            commands::online_diagnostics::<R>,
            commands::online_close_window::<R>,
        ])
        // IDs and timestamps stay far below 2^53, so plain numbers are safe.
        .dangerously_cast_bigints_to_number()
        // Typed `mockCommands` helper for frontend tests.
        .mocks()
}

/// The commands' handler: tauri-specta's, plus in online-test builds the
/// test-only `online_test_log` and `online_test_corrupt_board` (kept out of
/// the generated bindings, and out of every release: scripts/check-no-test-hooks.mjs).
#[cfg(not(target_os = "android"))]
pub fn with_test_commands<R, F>(
    specta: F,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static
where
    R: tauri::Runtime,
    F: Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
{
    #[cfg(feature = "online-test")]
    {
        let extra: Box<dyn Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync> =
            Box::new(tauri::generate_handler![
                commands::online_test_log,
                commands::online_test_corrupt_board
            ]);
        move |invoke: tauri::ipc::Invoke<R>| {
            if matches!(
                invoke.message.command(),
                "online_test_log" | "online_test_corrupt_board"
            ) {
                extra(invoke)
            } else {
                specta(invoke)
            }
        }
    }
    #[cfg(not(feature = "online-test"))]
    specta
}

/// A window's place as "x,y,width,height" (physical pixels; the online-test
/// build's window placement). `None` unless all four parse and the size is
/// not zero.
#[cfg(not(target_os = "android"))]
pub fn window_geometry(text: &str) -> Option<(i32, i32, u32, u32)> {
    let parts: Vec<&str> = text.split(',').map(str::trim).collect();
    let [x, y, w, h] = parts.as_slice() else {
        return None;
    };
    let (w, h): (u32, u32) = (w.parse().ok()?, h.parse().ok()?);
    (w > 0 && h > 0).then_some((x.parse().ok()?, y.parse().ok()?, w, h))
}

#[cfg(not(target_os = "android"))]
pub fn typescript_exporter() -> specta_typescript::Typescript {
    specta_typescript::Typescript::default()
        .header("// Generated by tauri-specta from src-tauri/src/commands.rs. Do not edit by hand.\n// biome-ignore-all lint: generated file\n")
}

#[cfg(not(target_os = "android"))]
pub fn export_bindings(path: &Path) -> Result<(), String> {
    specta_builder::<tauri::Wry>()
        .export(typescript_exporter(), path)
        .map_err(|e| e.to_string())
}

/// Points the app at another data folder (and log folder). The real-app tests
/// use it on every OS: Windows finds the normal folder through a system call
/// that ignores APPDATA, so only this keeps tests away from a person's games.
#[cfg(not(target_os = "android"))]
pub const DATA_DIR_ENV: &str = "EIGHTH_RANK_DATA_DIR";

/// The override folder, if the variable is set to something non-empty.
#[cfg(not(target_os = "android"))]
#[cfg_attr(feature = "update-test", allow(dead_code))]
fn data_dir_from(value: Option<std::ffi::OsString>) -> Option<std::path::PathBuf> {
    value
        .filter(|v| !v.is_empty())
        .map(std::path::PathBuf::from)
}

#[cfg(target_os = "android")]
pub use commands::run;

#[cfg(not(target_os = "android"))]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before anything starts a thread: settings WebKitGTK and GStreamer read when they load.
    startup_env::apply();
    let builder = specta_builder::<tauri::Wry>();

    // Development builds refresh the TypeScript bindings in the source tree.
    // The path is fixed at compile time, so it works from any working
    // directory, and a failure (e.g. no source tree) is only a warning.
    #[cfg(debug_assertions)]
    {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(BINDINGS_PATH);
        if path.parent().is_some_and(Path::is_dir)
            && let Err(err) = builder.export(typescript_exporter(), &path)
        {
            eprintln!("warning: could not refresh {}: {err}", path.display());
        }
    }

    // The end-to-end update test's builds keep their data in the folder fixed
    // when they were built: an installer or macOS's `open` restarts the app
    // without this process's environment (src/update_test.rs).
    #[cfg(feature = "update-test")]
    let data_dir_override = Some(update_test::data_dir());
    #[cfg(not(feature = "update-test"))]
    let data_dir_override = data_dir_from(std::env::var_os(DATA_DIR_ENV));
    let mut log = tauri_plugin_log::Builder::new().level(log::LevelFilter::Info);
    if let Some(dir) = &data_dir_override {
        // Keep the logs with the data, away from the normal log folder.
        log = log.targets([
            Target::new(TargetKind::Stdout),
            Target::new(TargetKind::Folder {
                path: dir.join("logs"),
                file_name: None,
            }),
        ]);
    }

    tauri::Builder::default()
        .plugin(log.build())
        // In-app updates. The window has no updater permissions: it goes
        // through `update_check` / `update_install`, which back up first.
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Only `restart` is granted (capabilities/default.json).
        .plugin(tauri_plugin_process::init())
        // Only the Releases and Support pages (capabilities/default.json).
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(with_test_commands(builder.invoke_handler()))
        .on_page_load({
            let loads = PageLoads::default();
            move |webview, payload| {
                if webview.label() == "main"
                    && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
                {
                    let state = webview.try_state::<AppState>();
                    loads.started(
                        state
                            .as_ref()
                            .map(|s| (&s.sessions, &s.classroom, &s.online)),
                    );
                }
            }
        })
        // Closing the window during online games asks first (the window
        // confirms, then calls online_close_window); the event says how many run.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event
                && let Some(state) = window.try_state::<AppState>()
                && state.online.close_needs_confirming()
            {
                use tauri::Emitter;
                api.prevent_close();
                let _ = window.emit(
                    online::manager::CLOSE_REQUESTED_EVENT,
                    state.online.running_count(),
                );
            }
        })
        .setup(move |app| {
            let data_dir = match data_dir_override {
                Some(dir) => dir,
                None => app.path().app_data_dir()?,
            };
            // Before anything reads or writes the data, or the main window
            // (which asks for it) is made.
            let Some(one_copy) = OneCopy::take(&data_dir, one_copy::WAIT) else {
                return Ok(one_copy::say_already_open(app)?);
            };
            app.manage(one_copy);
            window_fit::open_main(app)?;
            let puzzles = app.path().resolve(
                "resources/puzzles.tsv.gz",
                tauri::path::BaseDirectory::Resource,
            )?;
            let version = app.package_info().version.to_string();
            log::info!("8th Rank {version} started");
            // A panic is kept as an error report and offered to the person
            // (now, or at the next start if it ended the app).
            {
                let handle = app.handle().clone();
                error_reports::install_panic_hook(
                    data_dir.clone(),
                    error_reports::app_info(&version, updates::InstallKind::current()),
                    move |fingerprint| {
                        use tauri::Emitter;
                        let _ = handle.emit(error_reports::PENDING_EVENT, fingerprint.to_owned());
                    },
                );
            }
            app.manage(
                AppState::open(data_dir, commands::exe_dir(), now_ms())
                    .with_puzzles_source(puzzles)
                    .with_version(version),
            );
            #[cfg(feature = "update-test")]
            update_test::start(app.handle().clone());
            // Every saved online game reconnects by itself (the window
            // attaches to it when it shows it).
            {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let state = handle.state::<AppState>();
                    let env = commands::online_env(&handle, &state);
                    state.online.load(&env).await;
                });
            }
            // Online-test builds: "8th Rank — A" and "8th Rank — B" side by side.
            #[cfg(feature = "online-test")]
            if let Ok(label) = std::env::var("EIGHTH_RANK_WINDOW_LABEL")
                && !label.is_empty()
            {
                for window in app.webview_windows().values() {
                    let _ = window.set_title(&format!("8th Rank — {label}"));
                }
            }
            // Online-test builds: placed where the launcher says, after any
            // start-up sizing, so this wins ("x,y,width,height", physical px).
            #[cfg(feature = "online-test")]
            if let Some((x, y, w, h)) = std::env::var("EIGHTH_RANK_WINDOW_GEOMETRY")
                .ok()
                .as_deref()
                .and_then(window_geometry)
            {
                for window in app.webview_windows().values() {
                    let _ = window.set_size(tauri::PhysicalSize::new(w, h));
                    let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the app")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                exiting(app);
            }
        });
}

/// The app is closing, or about to start itself again: its engines stop, and
/// the next copy may open. A copy that did not open holds neither.
#[cfg(not(target_os = "android"))]
fn exiting<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(state) = app.try_state::<AppState>() {
        state.sessions.stop_all();
    }
    if let Some(one_copy) = app.try_state::<OneCopy>() {
        one_copy.release();
    }
}

#[cfg(all(test, not(target_os = "android")))]
mod tests {
    use super::*;

    #[test]
    fn data_dir_override_needs_a_non_empty_value() {
        assert_eq!(data_dir_from(None), None);
        assert_eq!(data_dir_from(Some("".into())), None);
        // path-ok: the same text in and out, compared as paths (no join)
        assert_eq!(
            data_dir_from(Some("/tmp/e2e-data".into())),
            Some(std::path::PathBuf::from("/tmp/e2e-data"))
        );
    }

    #[test]
    fn window_geometry_reads_x_y_width_height() {
        assert_eq!(window_geometry("0,0,800,600"), Some((0, 0, 800, 600)));
        assert_eq!(
            window_geometry(" 960 , -20 ,960,1040"),
            Some((960, -20, 960, 1040))
        );
        for bad in [
            "",
            "1,2,3",
            "1,2,3,4,5",
            "a,0,800,600",
            "0,0,0,600",
            "0,0,-1,600",
            "0,0,800,x",
        ] {
            assert_eq!(window_geometry(bad), None, "{bad}");
        }
    }

    /// The new copy starts while this one is still running (Tauri's restart).
    #[test]
    fn an_app_that_exits_lets_the_next_copy_open_before_it_is_gone() {
        let dir = tempfile::tempdir().unwrap();
        let take = || OneCopy::take(dir.path(), std::time::Duration::ZERO);
        let app = tauri::test::mock_app();
        app.manage(take().unwrap());
        assert!(take().is_none());
        exiting(app.handle());
        assert!(take().is_some());
    }

    #[test]
    fn now_is_after_2025() {
        assert!(now_ms() > 1_735_689_600_000);
    }

    /// Fails when Rust command signatures change but `src/lib/bindings.ts` was
    /// not regenerated. Fix: run the app once in dev (`pnpm tauri dev`) or
    /// `cargo test` with `UPDATE_BINDINGS=1`.
    #[test]
    fn typescript_bindings_are_up_to_date() {
        let committed_path = Path::new(env!("CARGO_MANIFEST_DIR")).join(BINDINGS_PATH);
        let dir = tempfile::tempdir().unwrap();
        let fresh_path = dir.path().join("bindings.ts");
        export_bindings(&fresh_path).unwrap();
        let fresh = std::fs::read_to_string(&fresh_path).unwrap();

        if std::env::var_os("UPDATE_BINDINGS").is_some() {
            std::fs::write(&committed_path, &fresh).unwrap();
            return;
        }
        let committed = std::fs::read_to_string(&committed_path).unwrap_or_default();
        assert!(
            committed == fresh,
            "src/lib/bindings.ts is out of date: run `UPDATE_BINDINGS=1 pnpm test:rust`"
        );
    }
}

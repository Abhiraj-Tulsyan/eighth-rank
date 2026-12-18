//! The local test build connects to the forwarded Worker. The release uses the desktop relay.
use super::AppState;
use crate::online::{runner::Env, transport::WsConnector};
use std::sync::Arc;
use tauri::Manager;

use crate::online::android_release;

pub(super) async fn latest_version<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<semver::Version, String> {
    let version = app.package_info().version.to_string();
    let endpoint = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|config| config["endpoints"][0].as_str())
        .filter(|url| url.starts_with("https://"))
        .ok_or(android_release::UNAVAILABLE)?
        .to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        android_release::latest_version(&version, &endpoint)
    })
    .await
    .map_err(|_| android_release::UNAVAILABLE)?
}

// Only a debug build with the loopback relay can skip the release check.
async fn require_current<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    if cfg!(feature = "online-test") {
        return Ok(());
    }
    android_release::require_current(&app.package_info().version, &latest_version(app).await?)
}

#[tauri::command]
pub async fn online_gate(app: tauri::AppHandle) -> serde_json::Value {
    match require_current(&app).await {
        Ok(()) => serde_json::json!({"kind":"ok","version":env!("CARGO_PKG_VERSION")}),
        Err(reason) => serde_json::json!({"kind":"checkFailed","reason":reason}),
    }
}

pub(super) async fn checked_online_env<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    state: &AppState,
) -> Result<Env, crate::error::CommandError> {
    require_current(app)
        .await
        .map_err(super::play_online::online_error)?;
    Ok(online_env(app, state))
}

pub(super) fn online_env<R: tauri::Runtime>(app: &tauri::AppHandle<R>, state: &AppState) -> Env {
    let version = app.package_info().version.to_string();
    Env {
        #[cfg(feature = "online-test")]
        data_dir: app
            .path()
            .app_data_dir()
            .expect("Android app data")
            .join("local-games"),
        #[cfg(not(feature = "online-test"))]
        data_dir: app.path().app_data_dir().expect("Android app data"),
        #[cfg(feature = "online-test")]
        relay_base: "ws://127.0.0.1:18427".into(),
        #[cfg(not(feature = "online-test"))]
        relay_base: crate::online::relay::RELAY_BASE.to_owned(),
        connector: Arc::new(WsConnector::new(&version)),
        version,
        report: super::play_online::report_handler(app, state),
        devices: Arc::new(|| (None, None)),
        name: {
            let handle = app.clone();
            Arc::new(move || super::play_online::saved_player_name(&handle.state::<AppState>()))
        },
        media: Arc::new(crate::online::media::TalkMedia),
    }
}

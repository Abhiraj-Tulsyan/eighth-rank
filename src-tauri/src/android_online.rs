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
    tauri::async_runtime::spawn_blocking(move || {
        android_release::latest_version(&version, &android_release::manifest_url())
    })
    .await
    .map_err(|_| android_release::UNAVAILABLE)?
}

// Only a debug build with the loopback relay can skip the release check.
async fn required_version<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<semver::Version, String> {
    if cfg!(feature = "online-test") {
        return Ok(app.package_info().version.clone());
    }
    latest_version(app).await
}

#[tauri::command]
pub async fn online_gate(app: tauri::AppHandle) -> serde_json::Value {
    android_release::gate(&app.package_info().version, required_version(&app).await)
}

pub(super) async fn checked_online_env<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    state: &AppState,
) -> Result<Env, crate::error::CommandError> {
    android_release::require_current(&app.package_info().version, required_version(app).await)?;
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

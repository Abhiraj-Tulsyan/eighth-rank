//! Shared IPC for the two-player board. The platform supplies the relay
//! environment and checks access before a new game can start.
use super::{AppState, checked_online_env, online_env};
use crate::error::CommandError;
use crate::online::classroom::{ClassroomEvent, ClassroomStart, ClassroomUpdate};
use crate::online::events::GameId;
use crate::{db::games, now_ms};
use std::sync::Arc;
use tauri::{State, ipc::Channel};

pub(super) fn report_handler<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    state: &AppState,
) -> Arc<dyn Fn(crate::online::diary::Problem, Vec<String>) + Send + Sync> {
    use crate::error_reports as reports;
    use tauri::Emitter;
    let data_dir = state.data_dir.clone();
    let version = state.version.clone();
    let handle = app.clone();
    Arc::new(move |problem, diary| {
        if let Some(id) = crate::online::keep_failure(
            &data_dir,
            reports::app_info(&version, crate::install::InstallKind::current()),
            problem,
            &diary,
            reports::test_mode(),
        ) {
            let _ = handle.emit(reports::PENDING_EVENT, id);
        }
    })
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

/// A game's events, sent on the window's Channel for it.
fn online_sink(
    on_event: Channel<crate::online::events::GameEvent>,
) -> crate::online::runner::EventSink {
    Arc::new(move |event| {
        let _ = on_event.send(event);
    })
}

pub(super) fn online_error(message: String) -> CommandError {
    crate::error::AppError::Online(message).into()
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
    let env = checked_online_env(&app, &state).await?;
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
    let env = checked_online_env(&app, &state).await?;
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

/// This player's name saved in the settings (None: none).
pub(super) fn saved_player_name(state: &AppState) -> Option<String> {
    let db = state.db().ok()?;
    let conn = db.lock();
    crate::db::settings::get_string(&conn, PLAYER_NAME_SETTING)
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

#[tauri::command]
pub async fn classroom_open<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
    start: ClassroomStart,
    on_event: Channel<ClassroomEvent>,
) -> Result<(), CommandError> {
    let page = state.classroom.page();
    #[cfg(target_os = "android")]
    if start.code.is_none() {
        return Err(online_error(
            "Join a session using your teacher’s code.".into(),
        ));
    }
    let env = checked_online_env(&app, &state).await?;
    state
        .classroom
        .start(
            page,
            start,
            saved_player_name(&state),
            &env.relay_base,
            env.connector.as_ref(),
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

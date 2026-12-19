//! Games brought in from Chess.com: commands exposed on both desktop and
//! Android (docs/database.md, schema 7). The window looks an account up,
//! the person says "Yes, that's me", the window turns the site's games into
//! 8th Rank's (chessops reads every move) and Rust saves them. Network
//! requests run on a blocking thread and never hold the database lock.
use super::AppState;
use crate::chesscom;
use crate::db::imports::{self, Account, CHESSCOM, ImportCounts, ImportedGame, Marker};
use crate::error::{AppError, CommandError};
use crate::now_ms;
use tauri::State;

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> crate::error::AppResult<T> + Send + 'static,
) -> Result<T, CommandError> {
    Ok(tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::Import(e.to_string()))??)
}

/// Looks a Chess.com player up: profile, ratings and latest finished game.
/// Nothing is saved.
#[tauri::command]
pub async fn chesscom_lookup(
    state: State<'_, AppState>,
    username: String,
) -> Result<chesscom::Lookup, CommandError> {
    let (base, version) = (state.chesscom_url.clone(), state.version.clone());
    blocking(move || chesscom::lookup(&base, &version, &username)).await
}

/// The account connected for a site ("chesscom"), if any.
#[tauri::command]
pub async fn imports_account(
    state: State<'_, AppState>,
    source: String,
) -> Result<Option<Account>, CommandError> {
    Ok(imports::account(&state.db()?.lock(), &source)?)
}

/// Connects a Chess.com account (in place of any connected before, whose
/// games stay) with its latest game, the one the person was shown.
#[tauri::command]
pub async fn chesscom_connect(
    state: State<'_, AppState>,
    account_id: String,
    username: String,
    games: Vec<ImportedGame>,
    marker: Option<Marker>,
) -> Result<ImportCounts, CommandError> {
    Ok(imports::connect(
        &mut state.db()?.lock(),
        CHESSCOM,
        &account_id,
        &username,
        &games,
        marker.as_ref(),
        now_ms(),
    )?)
}

/// What a sync of the connected account will read: the account checked
/// (refused when its username now belongs to someone else; a renamed account
/// keeps its games and takes its new name), and the months, oldest first, from
/// the newest kept game's month or two months back, whichever is later. The
/// window then reads and saves one month at a time ([`chesscom_month_games`]).
#[tauri::command]
pub async fn chesscom_sync_plan(
    state: State<'_, AppState>,
) -> Result<chesscom::SyncPlan, CommandError> {
    let account = imports::account(&state.db()?.lock(), CHESSCOM)?.ok_or_else(|| {
        AppError::Import("Connect your Chess.com account in Settings first.".into())
    })?;
    let (base, version, now) = (state.chesscom_url.clone(), state.version.clone(), now_ms());
    let (username, account_id) = (account.username.clone(), account.account_id.clone());
    let after = account.last_end_time;
    let plan =
        blocking(move || chesscom::sync_plan(&base, &version, &username, &account_id, after, now))
            .await?;
    if let Some(renamed) = &plan.renamed_to {
        imports::rename(&state.db()?.lock(), CHESSCOM, &plan.account_id, renamed)?;
    }
    Ok(plan)
}

/// One month of a sync (`chesscom_sync_plan`): its games that ended at or
/// after `from_time` and come after the newest one kept now (each saved month
/// moves that point), for the account `account_id` called `username`. Refused
/// if another account was connected (or none) since the plan was made.
#[tauri::command]
pub async fn chesscom_month_games(
    state: State<'_, AppState>,
    account_id: String,
    username: String,
    month: chesscom::Month,
    from_time: i64,
) -> Result<chesscom::MonthGames, CommandError> {
    let account = {
        let db = state.db()?.lock();
        imports::check_still_connected(&db, CHESSCOM, &account_id)?;
        imports::account(&db, CHESSCOM)?
    };
    // The newest game kept: when it ended, and its id (set together).
    let after = account.and_then(|a| a.last_end_time.zip(a.last_game_id));
    let (base, version) = (state.chesscom_url.clone(), state.version.clone());
    blocking(move || {
        let after = after
            .as_ref()
            .map(|(end_time, id)| (*end_time, id.as_str()));
        chesscom::month_games(&base, &version, &username, month, from_time, after)
    })
    .await
}

/// Saves games fetched for the Chess.com account `account_id`, and moves its
/// newest game to `marker`, in one transaction. Refused if another account
/// was connected (or none) since the games were fetched.
#[tauri::command]
pub async fn chesscom_save(
    state: State<'_, AppState>,
    account_id: String,
    games: Vec<ImportedGame>,
    marker: Option<Marker>,
) -> Result<ImportCounts, CommandError> {
    Ok(imports::save(
        &mut state.db()?.lock(),
        CHESSCOM,
        &account_id,
        &games,
        marker.as_ref(),
        now_ms(),
    )?)
}

/// Disconnects a site's account; with `remove_games`, its games go too.
/// Returns how many games were removed.
#[tauri::command]
pub async fn imports_disconnect(
    state: State<'_, AppState>,
    source: String,
    remove_games: bool,
) -> Result<u32, CommandError> {
    Ok(imports::disconnect(
        &mut state.db()?.lock(),
        &source,
        remove_games,
    )?)
}

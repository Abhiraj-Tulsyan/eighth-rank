//! Games brought in from another site (schema 7): Chess.com for now.
//!
//! One account is connected per site, by its id there (Chess.com's player id,
//! which never changes, even when the player renames). Its games are saved
//! with the site's own game id, so the same game is never saved twice, and
//! with the account they came for, so disconnecting can take out exactly
//! those games. The account remembers the newest game brought in, so a sync
//! asks only for games that ended after it.

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::db::games::{self, GameInput};
use crate::error::{AppError, AppResult};

pub const CHESSCOM: &str = "chesscom";
/// The most games one save takes (a busy month is a few hundred).
const MAX_GAMES_PER_SAVE: usize = 5000;

/// The account connected for a site.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename = "GameAccount", rename_all = "camelCase")]
pub struct Account {
    pub source: String,
    /// The site's id for the account (Chess.com's player id).
    pub account_id: String,
    pub username: String,
    /// When the newest game brought in ended (ms), and its id there.
    pub last_end_time: Option<i64>,
    pub last_game_id: Option<String>,
    pub connected_at: i64,
    pub synced_at: Option<i64>,
}

/// A game to bring in, as the window made it from the site's game.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportedGame {
    pub input: GameInput,
    /// The site's own id of the game (Chess.com: "live/<number>" or "daily/<number>").
    pub source_id: String,
    /// When it started and ended (ms since 1970, UTC).
    pub start_time: i64,
    pub end_time: i64,
}

/// The newest game a fetch saw (saved or skipped), so the next sync starts after it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Marker {
    pub end_time: i64,
    pub game_id: String,
}

/// What a save did: games added, and games that were already there.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportCounts {
    pub added: u32,
    pub already: u32,
}

fn invalid(msg: impl Into<String>) -> AppError {
    AppError::InvalidInput(msg.into())
}

fn check_source(source: &str) -> AppResult<()> {
    if source == CHESSCOM {
        Ok(())
    } else {
        Err(invalid(format!("unknown site {source:?}")))
    }
}

/// A site's id of a game or an account: 1-100 characters of letters, digits,
/// '/', '-' and '_' (Chess.com: "live/1500000001", a player id "41474230").
fn check_id(what: &str, id: &str) -> AppResult<()> {
    if id.is_empty()
        || id.len() > 100
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_'))
    {
        return Err(invalid(format!("not a {what}: {id:?}")));
    }
    Ok(())
}

fn check_username(username: &str) -> AppResult<()> {
    if username.trim().is_empty() || username.chars().count() > 100 {
        return Err(invalid("a username must be 1-100 characters"));
    }
    Ok(())
}

/// The account connected for `source`, if any.
pub fn account(conn: &Connection, source: &str) -> AppResult<Option<Account>> {
    check_source(source)?;
    Ok(conn
        .query_row(
            "SELECT source, account_id, username, last_end_time, last_game_id, connected_at, synced_at
             FROM game_accounts WHERE source = ?1",
            [source],
            |r| {
                Ok(Account {
                    source: r.get(0)?,
                    account_id: r.get(1)?,
                    username: r.get(2)?,
                    last_end_time: r.get(3)?,
                    last_game_id: r.get(4)?,
                    connected_at: r.get(5)?,
                    synced_at: r.get(6)?,
                })
            },
        )
        .optional()?)
}

/// Saves `games` for the account `account_id` of `source`, one transaction
/// with the account's newest game. Returns how many were added and how many
/// were there already.
fn save_games(
    conn: &Connection,
    source: &str,
    account_id: &str,
    games_in: &[ImportedGame],
) -> AppResult<ImportCounts> {
    let mut counts = ImportCounts::default();
    for g in games_in {
        if g.input.id.is_some() {
            return Err(invalid("a game brought in is new: it has no id"));
        }
        if g.input.mode != "analysis" || g.input.status != "finished" {
            return Err(invalid(
                "a game brought in is a finished game, for analysis",
            ));
        }
        games::validate(&g.input)?;
        check_id("game id", &g.source_id)?;
        if g.end_time <= 0 || g.start_time <= 0 || g.start_time > g.end_time {
            return Err(invalid("a game's start and end times are out of order"));
        }
        let added = conn.execute(
            "INSERT INTO games (id, status, mode, white, black, engine_setup, start_fen, pgn, result, termination, ply_count,
                                source, source_id, source_account, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
             ON CONFLICT (source, source_id) DO NOTHING",
            params![
                uuid::Uuid::now_v7().to_string(),
                g.input.status,
                g.input.mode,
                g.input.white,
                g.input.black,
                g.input.engine_setup_json,
                g.input.start_fen,
                g.input.pgn,
                g.input.result,
                g.input.termination,
                g.input.ply_count,
                source,
                g.source_id,
                account_id,
                g.start_time,
                g.end_time,
            ],
        )?;
        if added == 1 {
            counts.added += 1;
        } else {
            counts.already += 1;
        }
    }
    Ok(counts)
}

/// Moves the account's newest game forward to `marker` (never back), in the
/// order games have everywhere: by when they ended, then by id (two games can
/// end in the same second; SQLite and Rust compare the ids byte by byte alike).
fn advance(conn: &Connection, source: &str, marker: &Marker) -> AppResult<()> {
    check_id("game id", &marker.game_id)?;
    conn.execute(
        "UPDATE game_accounts SET last_end_time = ?2, last_game_id = ?3
         WHERE source = ?1 AND (last_end_time IS NULL OR last_end_time < ?2
           OR (last_end_time = ?2 AND (last_game_id IS NULL OR last_game_id < ?3)))",
        params![source, marker.end_time, marker.game_id],
    )?;
    Ok(())
}

fn check_batch(games_in: &[ImportedGame]) -> AppResult<()> {
    if games_in.len() > MAX_GAMES_PER_SAVE {
        return Err(invalid(format!(
            "at most {MAX_GAMES_PER_SAVE} games are saved at once"
        )));
    }
    Ok(())
}

/// Connects the account `account_id` (`username`) for `source` with its most
/// recent games (at most [`crate::chesscom::CONNECT_GAMES`]) and `marker`, all
/// in one transaction. Another account connected before is replaced (its
/// games stay); the same account again (it was renamed on the site) takes the
/// new name and nothing else: its next sync goes on from where it was.
pub fn connect(
    conn: &mut Connection,
    source: &str,
    account_id: &str,
    username: &str,
    games_in: &[ImportedGame],
    marker: Option<&Marker>,
    now_ms: i64,
) -> AppResult<ImportCounts> {
    check_source(source)?;
    check_id("account id", account_id)?;
    check_username(username)?;
    if games_in.len() > crate::chesscom::CONNECT_GAMES {
        return Err(invalid(format!(
            "connecting brings in at most the latest {} games",
            crate::chesscom::CONNECT_GAMES
        )));
    }
    let tx = conn.transaction()?;
    // The same account again: the next sync goes on from where it was (the
    // games between that point and its latest game must still come).
    let same_account = tx
        .query_row(
            "SELECT 1 FROM game_accounts WHERE source = ?1 AND account_id = ?2",
            params![source, account_id],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    tx.execute(
        "INSERT INTO game_accounts (source, account_id, username, last_end_time, last_game_id, connected_at, synced_at)
         VALUES (?1, ?2, ?3, NULL, NULL, ?4, ?4)
         ON CONFLICT (source) DO UPDATE SET
           username = excluded.username,
           last_end_time = CASE WHEN account_id = excluded.account_id THEN last_end_time END,
           last_game_id = CASE WHEN account_id = excluded.account_id THEN last_game_id END,
           connected_at = CASE WHEN account_id = excluded.account_id THEN connected_at ELSE excluded.connected_at END,
           synced_at = CASE WHEN account_id = excluded.account_id THEN synced_at ELSE excluded.synced_at END,
           account_id = excluded.account_id",
        params![source, account_id, username, now_ms],
    )?;
    // The same account under a new name only takes the name: its games come
    // with the next sync, from where it was (a game saved here and deleted
    // before that sync would otherwise come back).
    let counts = if same_account {
        ImportCounts::default()
    } else {
        save_games(&tx, source, account_id, games_in)?
    };
    if let Some(marker) = marker.filter(|_| !same_account) {
        advance(&tx, source, marker)?;
    }
    tx.commit()?;
    Ok(counts)
}

/// The account connected for `source` is `account_id`: a sync fetched for
/// one account never saves into another connected meanwhile.
pub(crate) fn check_still_connected(
    conn: &Connection,
    source: &str,
    account_id: &str,
) -> AppResult<()> {
    let connected: Option<String> = conn
        .query_row(
            "SELECT account_id FROM game_accounts WHERE source = ?1",
            [source],
            |r| r.get(0),
        )
        .optional()?;
    match connected {
        Some(id) if id == account_id => Ok(()),
        Some(_) => Err(AppError::Import(
            "Another Chess.com account was connected during the sync, so nothing was saved. Sync again."
                .into(),
        )),
        None => Err(AppError::Import(
            "Your Chess.com account was disconnected during the sync, so nothing was saved.".into(),
        )),
    }
}

/// Saves games fetched for the account `account_id` of `source`, and moves
/// its newest game to `marker`, in one transaction. A game already there is
/// counted, never saved twice. Refused if `account_id` is no longer the
/// account connected.
pub fn save(
    conn: &mut Connection,
    source: &str,
    account_id: &str,
    games_in: &[ImportedGame],
    marker: Option<&Marker>,
    now_ms: i64,
) -> AppResult<ImportCounts> {
    check_source(source)?;
    check_batch(games_in)?;
    let tx = conn.transaction()?;
    check_still_connected(&tx, source, account_id)?;
    let counts = save_games(&tx, source, account_id, games_in)?;
    if let Some(marker) = marker {
        advance(&tx, source, marker)?;
    }
    tx.execute(
        "UPDATE game_accounts SET synced_at = ?2 WHERE source = ?1",
        params![source, now_ms],
    )?;
    tx.commit()?;
    Ok(counts)
}

/// The account `account_id` was renamed on the site: it keeps its id and its
/// games. Nothing changes if another account is connected now.
pub fn rename(conn: &Connection, source: &str, account_id: &str, username: &str) -> AppResult<()> {
    check_source(source)?;
    check_username(username)?;
    conn.execute(
        "UPDATE game_accounts SET username = ?3 WHERE source = ?1 AND account_id = ?2",
        params![source, account_id, username],
    )?;
    Ok(())
}

/// Disconnects the account of `source`. With `remove_games`, its games go
/// too (only games brought in for that account; games played in 8th Rank are
/// never touched). Returns how many games were removed.
pub fn disconnect(conn: &mut Connection, source: &str, remove_games: bool) -> AppResult<u32> {
    check_source(source)?;
    let tx = conn.transaction()?;
    let account_id: Option<String> = tx
        .query_row(
            "SELECT account_id FROM game_accounts WHERE source = ?1",
            [source],
            |r| r.get(0),
        )
        .optional()?;
    let mut removed = 0;
    if let Some(account_id) = account_id {
        if remove_games {
            removed = tx.execute(
                "DELETE FROM games WHERE source = ?1 AND source_account = ?2",
                params![source, account_id],
            )?;
        }
        tx.execute("DELETE FROM game_accounts WHERE source = ?1", [source])?;
    }
    tx.commit()?;
    Ok(u32::try_from(removed).unwrap_or(u32::MAX))
}

#[cfg(test)]
#[path = "imports_tests.rs"]
mod tests;

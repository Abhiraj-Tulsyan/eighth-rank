//! Saved games. Each game is one row; moves are stored as PGN.
//!
//! Retention: the setting `games.keepYears` (a JSON number, 0 = forever, the
//! default) removes FINISHED games last changed more than that many years
//! ago. Unfinished games are never removed automatically.
//!
//! An online game (its setup says `"opponent":"online"`) is saved only with
//! [`save_online`] and its online game id, the id both players' apps derive
//! for that game (schema 6, docs/database.md): its row is found by that id,
//! so a game never gets two rows. The database refuses an online game
//! without the id, any other game with one, and a change to the id. Its row
//! also keeps its board on this computer: the board's name (shown and searched
//! in Games) and the board's id, so renaming a board renames each of its games
//! ([`rename_board`]); only this computer knows either.

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

pub const KEEP_YEARS_SETTING: &str = "games.keepYears";
const MS_PER_YEAR: f64 = 365.25 * 24.0 * 60.0 * 60.0 * 1000.0;
const MAX_PGN_BYTES: usize = 2 * 1024 * 1024;
const MAX_NAME_CHARS: usize = 200;

/// A game as the frontend sends it to be saved.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GameInput {
    /// `None` for a new game; the id returned by the first save afterwards.
    pub id: Option<String>,
    /// "in_progress" or "finished".
    pub status: String,
    /// "vs_engine", "two_player" or "analysis".
    pub mode: String,
    pub white: String,
    pub black: String,
    pub engine_setup_json: Option<String>,
    /// `None` for the standard starting position.
    pub start_fen: Option<String>,
    pub pgn: String,
    /// "1-0", "0-1", "1/2-1/2" or "*".
    pub result: String,
    pub termination: Option<String>,
    pub ply_count: u32,
}

/// A stored game, for opening or continuing it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GameRecord {
    pub id: String,
    pub status: String,
    pub mode: String,
    pub white: String,
    pub black: String,
    pub engine_setup_json: Option<String>,
    pub start_fen: Option<String>,
    pub pgn: String,
    pub result: String,
    pub termination: Option<String>,
    pub ply_count: u32,
    pub created_at: i64,
    pub updated_at: i64,
}

/// A row of the games list (no moves).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GameSummary {
    pub id: String,
    pub status: String,
    pub mode: String,
    pub white: String,
    pub black: String,
    pub result: String,
    pub termination: Option<String>,
    pub ply_count: u32,
    pub created_at: i64,
    pub updated_at: i64,
    /// A game with a friend online: it has an online game id.
    pub online: bool,
    /// The id both players' apps have for this online game (32 hex digits;
    /// `legacy-…` for one saved before 0.8.0); `None` for every other game.
    pub online_game_id: Option<String>,
    /// An online game's board name on this computer; `None` for every other
    /// game, and for an online game saved before 0.8.0.
    pub name: Option<String>,
    /// A game brought in from another site (schema 7): the site ("chesscom"),
    /// its id there ("live/1500000001") and what the site says about it (the
    /// row's setup JSON: ratings, time control…). Absent for every other game.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub source_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub source_details_json: Option<String>,
}

fn invalid(msg: impl Into<String>) -> AppError {
    AppError::InvalidInput(msg.into())
}

/// Whether a setup is an online game's (`"opponent":"online"`), as the
/// database's own check reads it (migration 6).
fn is_online_setup(setup: Option<&str>) -> bool {
    setup
        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
        .is_some_and(|v| v.get("opponent").and_then(|o| o.as_str()) == Some("online"))
}

/// An online game id as 0.8.0 and later make them: 32 lowercase hex digits.
pub fn is_online_game_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// A board as Rust names them (32 lowercase hex digits), and a name for it
/// that can be shown: not blank, at most [`MAX_NAME_CHARS`], no control
/// characters (the online boards' own rule, 40 characters, is checked where
/// names are made).
fn check_board(board: &str, name: &str) -> AppResult<()> {
    if !is_online_game_id(board) {
        return Err(invalid(format!(
            "not a board id (32 lowercase hex digits): {board:?}"
        )));
    }
    if name.trim().is_empty()
        || name.chars().count() > MAX_NAME_CHARS
        || name.chars().any(char::is_control)
    {
        return Err(invalid(format!(
            "a board name must be 1-{MAX_NAME_CHARS} characters, without control characters"
        )));
    }
    Ok(())
}

pub(crate) fn validate(input: &GameInput) -> AppResult<()> {
    if let Some(id) = &input.id {
        uuid::Uuid::parse_str(id).map_err(|_| invalid(format!("game id is not a UUID: {id:?}")))?;
    }
    if !matches!(input.status.as_str(), "in_progress" | "finished") {
        return Err(invalid(format!("unknown game status {:?}", input.status)));
    }
    if !matches!(input.mode.as_str(), "vs_engine" | "two_player" | "analysis") {
        return Err(invalid(format!("unknown game mode {:?}", input.mode)));
    }
    if !matches!(input.result.as_str(), "1-0" | "0-1" | "1/2-1/2" | "*") {
        return Err(invalid(format!("unknown result {:?}", input.result)));
    }
    if (input.status == "finished") == (input.result == "*") {
        return Err(invalid(
            "a finished game needs a result, and only a finished game has one",
        ));
    }
    for (what, text) in [("white", &input.white), ("black", &input.black)] {
        if text.trim().is_empty() || text.chars().count() > MAX_NAME_CHARS {
            return Err(invalid(format!(
                "{what} player name must be 1-{MAX_NAME_CHARS} characters"
            )));
        }
    }
    if input.pgn.len() > MAX_PGN_BYTES {
        return Err(invalid("PGN is larger than 2 MB"));
    }
    if let Some(setup) = &input.engine_setup_json {
        serde_json::from_str::<serde_json::Value>(setup)
            .map_err(|e| invalid(format!("engine setup is not valid JSON: {e}")))?;
    }
    Ok(())
}

/// Saves a game and returns its id. A new game (no id) gets a time-ordered
/// UUID v7; saving again with that id updates the same row.
pub fn save(conn: &Connection, input: &GameInput, now_ms: i64) -> AppResult<String> {
    validate(input)?;
    if is_online_setup(input.engine_setup_json.as_deref()) {
        return Err(invalid(
            "an online game is saved with its online game id (save_online)",
        ));
    }
    let id = input
        .id
        .clone()
        .unwrap_or_else(|| uuid::Uuid::now_v7().to_string());
    conn.execute(
        "INSERT INTO games (id, status, mode, white, black, engine_setup, start_fen, pgn, result, termination, ply_count, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)
         ON CONFLICT (id) DO UPDATE SET
           status = excluded.status, mode = excluded.mode, white = excluded.white, black = excluded.black,
           engine_setup = excluded.engine_setup, start_fen = excluded.start_fen, pgn = excluded.pgn,
           result = excluded.result, termination = excluded.termination, ply_count = excluded.ply_count,
           updated_at = excluded.updated_at",
        params![
            id,
            input.status,
            input.mode,
            input.white,
            input.black,
            input.engine_setup_json,
            input.start_fen,
            input.pgn,
            input.result,
            input.termination,
            input.ply_count,
            now_ms
        ],
    )?;
    Ok(id)
}

/// Saves an online game by its online game id and returns its row's id: the
/// first save makes the row, every later save of that game updates the same
/// row (after a restart too: the id is worked out again, never kept apart).
///
/// An older save never overwrites a newer one (saves can overlap after a
/// restart): an update with fewer moves, or one that would turn a finished
/// game back into an unfinished one, leaves the row as it is. Only a game's
/// end may have fewer moves: a resignation or an accepted draw that the relay
/// stamped before your last move takes that move back.
pub fn save_online(
    conn: &Connection,
    input: &GameInput,
    online_game_id: &str,
    board: &str,
    name: &str,
    now_ms: i64,
) -> AppResult<String> {
    validate(input)?;
    check_board(board, name)?;
    if !is_online_game_id(online_game_id) {
        return Err(invalid(format!(
            "not an online game id (32 lowercase hex digits): {online_game_id:?}"
        )));
    }
    if input.id.is_some() {
        return Err(invalid(
            "an online game's row is found by its online game id, never by a row id",
        ));
    }
    if input.mode != "two_player" || !is_online_setup(input.engine_setup_json.as_deref()) {
        return Err(invalid(
            "only an online game (two_player, opponent online) has an online game id",
        ));
    }
    let new_id = uuid::Uuid::now_v7().to_string();
    let saved: Option<String> = conn
        .query_row(
            "INSERT INTO games (id, status, mode, white, black, engine_setup, start_fen, pgn, result, termination, ply_count, online_game_id, online_board, name, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)
             ON CONFLICT (online_game_id) DO UPDATE SET
               status = excluded.status, mode = excluded.mode, white = excluded.white, black = excluded.black,
               engine_setup = excluded.engine_setup, start_fen = excluded.start_fen, pgn = excluded.pgn,
               result = excluded.result, termination = excluded.termination, ply_count = excluded.ply_count,
               online_board = excluded.online_board, name = excluded.name,
               -- A save that changes nothing of the game (only its board's name) keeps its time.
               updated_at = CASE
                 WHEN excluded.pgn IS games.pgn AND excluded.status IS games.status
                      AND excluded.termination IS games.termination AND excluded.ply_count = games.ply_count
                 THEN games.updated_at ELSE excluded.updated_at END
             WHERE CASE WHEN excluded.status = games.status
               THEN excluded.ply_count >= games.ply_count ELSE excluded.status = 'finished' END
             RETURNING id",
            params![
                new_id,
                input.status,
                input.mode,
                input.white,
                input.black,
                input.engine_setup_json,
                input.start_fen,
                input.pgn,
                input.result,
                input.termination,
                input.ply_count,
                online_game_id,
                board,
                name,
                now_ms
            ],
            |r| r.get(0),
        )
        .optional()?;
    match saved {
        Some(id) => Ok(id),
        // An older save, left out: the row stays as the newer one made it.
        None => Ok(conn.query_row(
            "SELECT id FROM games WHERE online_game_id = ?1",
            [online_game_id],
            |r| r.get(0),
        )?),
    }
}

/// Renames every game played on a board (each keeps its board's name):
/// returns how many rows it changed. Nothing else in a row changes.
pub fn rename_board(conn: &Connection, board: &str, name: &str) -> AppResult<usize> {
    check_board(board, name)?;
    Ok(conn.execute(
        "UPDATE games SET name = ?2 WHERE online_board = ?1",
        params![board, name],
    )?)
}

const RECORD: &str = "SELECT id, status, mode, white, black, engine_setup, start_fen, pgn, result, termination, ply_count, created_at, updated_at FROM games";

fn record(r: &rusqlite::Row<'_>) -> rusqlite::Result<GameRecord> {
    Ok(GameRecord {
        id: r.get(0)?,
        status: r.get(1)?,
        mode: r.get(2)?,
        white: r.get(3)?,
        black: r.get(4)?,
        engine_setup_json: r.get(5)?,
        start_fen: r.get(6)?,
        pgn: r.get(7)?,
        result: r.get(8)?,
        termination: r.get(9)?,
        ply_count: r.get(10)?,
        created_at: r.get(11)?,
        updated_at: r.get(12)?,
    })
}

pub fn get(conn: &Connection, id: &str) -> AppResult<GameRecord> {
    conn.query_row(&format!("{RECORD} WHERE id = ?1"), [id], record)
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("game {id}")))
}

#[derive(Debug, Clone, Copy, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum GameOpponent {
    Computer,
    Friend,
    Online,
    /// Games played in 8th Rank (not brought in from another site).
    Here,
    /// Games brought in from Chess.com.
    Chesscom,
}

impl GameOpponent {
    // Only fixed predicates are interpolated. Search text is always bound separately.
    fn predicate(self) -> &'static str {
        match self {
            Self::Computer => "mode = 'vs_engine' AND online_game_id IS NULL",
            Self::Friend => {
                "mode = 'two_player' AND online_game_id IS NULL AND json_extract(engine_setup, '$.opponent') = 'friend'"
            }
            Self::Online => "online_game_id IS NOT NULL",
            Self::Here => "source IS NULL",
            Self::Chesscom => "source = 'chesscom'",
        }
    }
}

/// Desktop startup defaults to the last computer game. Android explicitly
/// asks for a local opponent. Online games reconnect through the relay.
pub fn latest_unfinished(
    conn: &Connection,
    opponent: Option<GameOpponent>,
) -> AppResult<Option<GameRecord>> {
    let filter = match opponent {
        None => "mode = 'vs_engine'",
        Some(GameOpponent::Online | GameOpponent::Chesscom) => return Ok(None),
        Some(mode) => mode.predicate(),
    };
    let moves = if opponent.is_some() {
        "AND ply_count > 0"
    } else {
        ""
    };
    Ok(conn
        .query_row(
            &format!(
                "{RECORD} WHERE status = 'in_progress' AND {filter} {moves} ORDER BY updated_at DESC, id DESC LIMIT 1"
            ),
            [],
            record,
        )
        .optional()?)
}

/// The longest search the games list takes.
pub const MAX_SEARCH_CHARS: usize = 100;

/// Games, most recently played first. With `search` (blank: every game),
/// only those whose board name, game id, online game id or a player's name
/// holds it, in any case (A to Z; other letters as typed); `%` and `_` are
/// plain characters.
pub fn list(
    conn: &Connection,
    limit: u32,
    offset: u32,
    opponent: Option<GameOpponent>,
    search: Option<&str>,
) -> AppResult<Vec<GameSummary>> {
    let limit = limit.clamp(1, 500);
    let search = search.map(str::trim).filter(|s| !s.is_empty());
    if search.is_some_and(|s| s.chars().count() > MAX_SEARCH_CHARS) {
        return Err(invalid(format!(
            "a search is at most {MAX_SEARCH_CHARS} characters"
        )));
    }
    // LIKE with `\` escaping its own wildcards: the text is looked for as typed.
    let pattern = search.map(|s| {
        let mut p = String::with_capacity(s.len() + 2);
        p.push('%');
        for c in s.chars() {
            if matches!(c, '%' | '_' | '\\') {
                p.push('\\');
            }
            p.push(c);
        }
        p.push('%');
        p
    });
    let filter = opponent.map_or("1", GameOpponent::predicate);
    let mut stmt = conn.prepare(&format!(
        "SELECT id, status, mode, white, black, result, termination, ply_count, created_at, updated_at, online_game_id, name,
                source, source_id, CASE WHEN source IS NOT NULL THEN engine_setup END
         FROM games
         WHERE {filter} AND (?3 IS NULL
            OR name LIKE ?3 ESCAPE '\\' OR id LIKE ?3 ESCAPE '\\' OR online_game_id LIKE ?3 ESCAPE '\\'
            OR white LIKE ?3 ESCAPE '\\' OR black LIKE ?3 ESCAPE '\\' OR source_id LIKE ?3 ESCAPE '\\'
         ) ORDER BY updated_at DESC, id DESC LIMIT ?1 OFFSET ?2",
    ))?;
    let rows = stmt.query_map(params![limit, offset, pattern], |r| {
        Ok(GameSummary {
            id: r.get(0)?,
            status: r.get(1)?,
            mode: r.get(2)?,
            white: r.get(3)?,
            black: r.get(4)?,
            result: r.get(5)?,
            termination: r.get(6)?,
            ply_count: r.get(7)?,
            created_at: r.get(8)?,
            updated_at: r.get(9)?,
            online: r.get::<_, Option<String>>(10)?.is_some(),
            online_game_id: r.get(10)?,
            name: r.get(11)?,
            source: r.get(12)?,
            source_id: r.get(13)?,
            source_details_json: r.get(14)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn count(conn: &Connection) -> AppResult<u32> {
    Ok(conn.query_row("SELECT COUNT(*) FROM games", [], |r| r.get(0))?)
}

/// Deletes one game. Returns false if it did not exist.
pub fn delete(conn: &Connection, id: &str) -> AppResult<bool> {
    Ok(conn.execute("DELETE FROM games WHERE id = ?1", [id])? > 0)
}

fn cutoff(now_ms: i64, years: u32) -> i64 {
    now_ms - (f64::from(years) * MS_PER_YEAR) as i64
}

/// How many finished games played in 8th Rank are older than `years` (0 =
/// none, i.e. keep forever). Games brought in from another site are kept
/// until you delete them: their time is when they were played there, and a
/// sync never brings them back.
pub fn count_finished_older_than(conn: &Connection, years: u32, now_ms: i64) -> AppResult<u32> {
    if years == 0 {
        return Ok(0);
    }
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM games WHERE status = 'finished' AND source IS NULL AND updated_at < ?1",
        [cutoff(now_ms, years)],
        |r| r.get(0),
    )?)
}

/// Deletes finished games played in 8th Rank older than `years` (0 = keep
/// forever; games from another site are kept, as [`count_finished_older_than`]
/// says). Returns how many.
pub fn purge_finished_older_than(conn: &Connection, years: u32, now_ms: i64) -> AppResult<u32> {
    if years == 0 {
        return Ok(0);
    }
    let n = conn.execute(
        "DELETE FROM games WHERE status = 'finished' AND source IS NULL AND updated_at < ?1",
        [cutoff(now_ms, years)],
    )?;
    Ok(u32::try_from(n).unwrap_or(u32::MAX))
}

/// The retention setting (0 = forever). Unreadable values mean forever: when
/// in doubt, never delete anything.
pub fn keep_years(conn: &Connection) -> AppResult<u32> {
    let value: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = ?1",
            [KEEP_YEARS_SETTING],
            |r| r.get(0),
        )
        .optional()?;
    Ok(value
        .and_then(|v| serde_json::from_str::<u32>(&v).ok())
        .filter(|y| *y <= 100)
        .unwrap_or(0))
}

/// Applies the retention setting. Called at startup.
pub fn apply_retention(conn: &Connection, now_ms: i64) -> AppResult<u32> {
    purge_finished_older_than(conn, keep_years(conn)?, now_ms)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::settings;
    use crate::db::test_support::{NOW, migrated_memory_db};

    const DAY: i64 = 24 * 60 * 60 * 1000;

    /// One way to make a game invalid, for the table-driven test.
    type Breakage = Box<dyn Fn(&mut GameInput)>;

    fn input(status: &str, result: &str) -> GameInput {
        GameInput {
            id: None,
            status: status.into(),
            mode: "vs_engine".into(),
            white: "You".into(),
            black: "Stockfish 19 · Level 4".into(),
            engine_setup_json: Some(r#"{"level":4,"playerColor":"white"}"#.into()),
            start_fen: None,
            pgn: "1. e4 e5 *".into(),
            result: result.into(),
            termination: None,
            ply_count: 2,
        }
    }

    /// An online game's id as both apps derive it, and its rematch's.
    const ONLINE_ID: &str = "9f86d081884c7d659a2feaa0c55ad015";
    const REMATCH_ID: &str = "3e23e8160039594a33894f6564e1b134";
    /// The board the online games here are played on (Rust's id for it).
    const BOARD: &str = "0123456789abcdef0123456789abcdef";
    const ONLINE_SETUP: &str = r#"{"opponent":"online","timeControl":{"minutes":5,"increment":3},"color":"white","protocol":2}"#;

    /// An online game as the window saves it, after `plies` moves.
    fn online_game(status: &str, result: &str, plies: u32) -> GameInput {
        GameInput {
            mode: "two_player".into(),
            black: "Friend".into(),
            engine_setup_json: Some(ONLINE_SETUP.into()),
            pgn: format!("{{{plies} plies}} {result}"),
            ply_count: plies,
            ..input(status, result)
        }
    }

    /// A row written straight into the table, past every check in Rust.
    fn insert_raw(
        conn: &Connection,
        id: &str,
        setup: Option<&str>,
        online_game_id: Option<&str>,
    ) -> rusqlite::Result<usize> {
        conn.execute(
            "INSERT INTO games (id, status, mode, white, black, engine_setup, pgn, result, ply_count, online_game_id, created_at, updated_at)
             VALUES (?1, 'in_progress', 'two_player', 'You', 'Friend', ?2, '*', '*', 0, ?3, 1, 1)",
            params![id, setup, online_game_id],
        )
    }

    #[test]
    fn a_new_game_gets_a_v7_id_and_saving_again_updates_it() {
        let conn = migrated_memory_db();
        let id = save(&conn, &input("in_progress", "*"), NOW).unwrap();
        let parsed = uuid::Uuid::parse_str(&id).unwrap();
        assert_eq!(parsed.get_version_num(), 7);

        let mut later = input("finished", "1-0");
        later.id = Some(id.clone());
        later.pgn = "1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0".into();
        later.termination = Some("Checkmate — White wins".into());
        later.ply_count = 7;
        assert_eq!(save(&conn, &later, NOW + 5_000).unwrap(), id);

        let got = get(&conn, &id).unwrap();
        assert_eq!(got.status, "finished");
        assert_eq!(got.ply_count, 7);
        assert_eq!(got.created_at, NOW, "created_at is kept");
        assert_eq!(got.updated_at, NOW + 5_000);
        assert_eq!(got.termination.as_deref(), Some("Checkmate — White wins"));
        assert_eq!(count(&conn).unwrap(), 1);
    }

    #[test]
    fn invalid_games_are_refused_with_a_reason() {
        let conn = migrated_memory_db();
        let cases: Vec<(&str, Breakage)> = vec![
            ("not a UUID", Box::new(|g| g.id = Some("abc".into()))),
            ("status", Box::new(|g| g.status = "paused".into())),
            ("mode", Box::new(|g| g.mode = "blitz".into())),
            ("result", Box::new(|g| g.result = "2-0".into())),
            (
                "finished game needs a result",
                Box::new(|g| g.status = "finished".into()),
            ),
            ("player name", Box::new(|g| g.white = "  ".into())),
            ("player name", Box::new(|g| g.black = "x".repeat(201))),
            ("2 MB", Box::new(|g| g.pgn = "x".repeat(MAX_PGN_BYTES + 1))),
            (
                "not valid JSON",
                Box::new(|g| g.engine_setup_json = Some("{".into())),
            ),
        ];
        for (expected, change) in cases {
            let mut g = input("in_progress", "*");
            change(&mut g);
            let err = save(&conn, &g, NOW).unwrap_err();
            assert!(
                matches!(err, AppError::InvalidInput(_)),
                "{expected}: {err}"
            );
            assert!(err.to_string().contains(expected), "{expected}: {err}");
        }
        assert_eq!(count(&conn).unwrap(), 0);
    }

    #[test]
    fn list_is_newest_first_and_paged() {
        let conn = migrated_memory_db();
        let ids: Vec<String> = (0..5)
            .map(|i| save(&conn, &input("in_progress", "*"), NOW + i * 1000).unwrap())
            .collect();
        let page1 = list(&conn, 2, 0, None, None).unwrap();
        let page2 = list(&conn, 2, 2, None, None).unwrap();
        let page3 = list(&conn, 2, 4, None, None).unwrap();
        let order: Vec<&str> = page1
            .iter()
            .chain(&page2)
            .chain(&page3)
            .map(|g| g.id.as_str())
            .collect();
        let expected: Vec<&str> = ids.iter().rev().map(String::as_str).collect();
        assert_eq!(order, expected);
        assert_eq!(page1[0].white, "You");
        assert_eq!(
            list(&conn, 0, 0, None, None).unwrap().len(),
            1,
            "limit is at least 1"
        );
    }

    #[test]
    fn online_games_are_marked_by_their_setup() {
        let conn = migrated_memory_db();
        let mut online = input("in_progress", "*");
        online.mode = "two_player".into();
        online.white = "You".into();
        online.black = "Friend".into();
        online.engine_setup_json = Some(
            r#"{"opponent":"online","timeControl":{"minutes":5,"increment":3},"color":"white","protocol":1}"#.into(),
        );
        save_online(&conn, &online, ONLINE_ID, BOARD, "Rahul", NOW).unwrap();
        let mut friend_here = online.clone();
        friend_here.engine_setup_json = Some(r#"{"opponent":"friend","timeControl":null}"#.into());
        save(&conn, &friend_here, NOW + 1).unwrap();
        let mut no_setup = online.clone();
        no_setup.engine_setup_json = None;
        save(&conn, &no_setup, NOW + 2).unwrap();
        save(&conn, &input("finished", "1-0"), NOW + 3).unwrap();
        let marks: Vec<bool> = list(&conn, 10, 0, None, None)
            .unwrap()
            .iter()
            .map(|g| g.online)
            .collect();
        assert_eq!(marks, vec![false, false, false, true]);
    }

    #[test]
    fn get_and_delete_report_missing_games() {
        let conn = migrated_memory_db();
        assert!(matches!(get(&conn, "nope"), Err(AppError::NotFound(_))));
        let id = save(&conn, &input("in_progress", "*"), NOW).unwrap();
        assert!(delete(&conn, &id).unwrap());
        assert!(!delete(&conn, &id).unwrap());
    }

    #[test]
    fn local_resume_and_filters_use_all_pages_and_last_played_time() {
        use GameOpponent::{Computer, Friend, Online};
        let conn = migrated_memory_db();
        let mut friend = input("in_progress", "*");
        friend.mode = "two_player".into();
        friend.engine_setup_json = Some(r#"{"opponent":"friend"}"#.into());
        let first = save(&conn, &friend, NOW).unwrap();
        let second = save(&conn, &friend, NOW + 1).unwrap();
        assert_eq!(
            latest_unfinished(&conn, Some(Friend)).unwrap().unwrap().id,
            second
        );
        friend.id = Some(first.clone());
        save(&conn, &friend, NOW + 2).unwrap();
        for i in 3..43 {
            save(&conn, &input("in_progress", "*"), NOW + i).unwrap();
        }
        save_online(
            &conn,
            &online_game("in_progress", "*", 2),
            ONLINE_ID,
            BOARD,
            "Practice",
            NOW + 44,
        )
        .unwrap();
        assert_eq!(
            latest_unfinished(&conn, Some(Friend)).unwrap().unwrap().id,
            first
        );
        assert_eq!(list(&conn, 1, 1, Some(Friend), None).unwrap()[0].id, second);
        assert_eq!(list(&conn, 50, 0, Some(Computer), None).unwrap().len(), 40);
        assert_eq!(
            list(&conn, 50, 0, Some(Online), Some("practice"))
                .unwrap()
                .len(),
            1
        );
        assert!(
            list(&conn, 50, 0, Some(Friend), Some("practice"))
                .unwrap()
                .is_empty()
        );
        assert!(latest_unfinished(&conn, Some(Online)).unwrap().is_none());
    }

    #[test]
    fn the_latest_unfinished_game_is_found_to_continue() {
        let conn = migrated_memory_db();
        assert_eq!(latest_unfinished(&conn, None).unwrap(), None);
        let old = save(&conn, &input("in_progress", "*"), NOW).unwrap();
        let newer = save(&conn, &input("in_progress", "*"), NOW + 10).unwrap();
        save(&conn, &input("finished", "0-1"), NOW + 20).unwrap();
        assert_eq!(latest_unfinished(&conn, None).unwrap().unwrap().id, newer);
        delete(&conn, &newer).unwrap();
        assert_eq!(latest_unfinished(&conn, None).unwrap().unwrap().id, old);
    }

    #[test]
    fn retention_removes_only_old_finished_games() {
        let conn = migrated_memory_db();
        let year = (MS_PER_YEAR) as i64;
        let old_finished = save(&conn, &input("finished", "1-0"), NOW - 3 * year).unwrap();
        let old_unfinished = save(&conn, &input("in_progress", "*"), NOW - 3 * year).unwrap();
        let recent = save(&conn, &input("finished", "1/2-1/2"), NOW - 30 * DAY).unwrap();

        assert_eq!(count_finished_older_than(&conn, 0, NOW).unwrap(), 0);
        assert_eq!(count_finished_older_than(&conn, 5, NOW).unwrap(), 0);
        assert_eq!(count_finished_older_than(&conn, 2, NOW).unwrap(), 1);
        assert_eq!(purge_finished_older_than(&conn, 0, NOW).unwrap(), 0);
        assert_eq!(purge_finished_older_than(&conn, 2, NOW).unwrap(), 1);

        assert!(get(&conn, &old_finished).is_err());
        assert!(
            get(&conn, &old_unfinished).is_ok(),
            "unfinished games are never removed"
        );
        assert!(get(&conn, &recent).is_ok());
    }

    #[test]
    fn retention_follows_the_setting_and_keeps_everything_when_unsure() {
        let conn = migrated_memory_db();
        let year = (MS_PER_YEAR) as i64;
        save(&conn, &input("finished", "1-0"), NOW - 2 * year).unwrap();

        assert_eq!(keep_years(&conn).unwrap(), 0, "default: forever");
        assert_eq!(apply_retention(&conn, NOW).unwrap(), 0);

        for unreadable in [r#""ten""#, "-1", "2.5", "1000"] {
            settings::set(&conn, KEEP_YEARS_SETTING, unreadable, NOW).unwrap();
            assert_eq!(keep_years(&conn).unwrap(), 0, "{unreadable}");
        }
        settings::set(&conn, KEEP_YEARS_SETTING, "3", NOW).unwrap();
        assert_eq!(
            apply_retention(&conn, NOW).unwrap(),
            0,
            "2 years old, keep 3"
        );
        settings::set(&conn, KEEP_YEARS_SETTING, "1", NOW).unwrap();
        assert_eq!(apply_retention(&conn, NOW).unwrap(), 1);
        assert_eq!(count(&conn).unwrap(), 0);
    }

    #[test]
    fn games_saved_by_schema_v1_are_listed() {
        // The upgrade fixture holds games written by the first schema version,
        // opened as the app opens it: upgraded first (on a copy).
        let fixture =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/db/v1.db");
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(crate::db::DB_FILE_NAME);
        std::fs::copy(fixture, &path).unwrap();
        let (conn, _) = crate::db::open(&path, &dir.path().join("backups"), NOW).unwrap();
        let games = list(&conn, 10, 0, None, None).unwrap();
        assert_eq!(games.len(), 3);
        assert!(games.iter().any(|g| g.status == "in_progress"));
        assert_eq!(
            latest_unfinished(&conn, None).unwrap().unwrap().id,
            "01938a6b-0000-7000-8000-000000000002"
        );
    }

    #[test]
    fn an_online_game_has_one_row_found_by_its_online_game_id() {
        let conn = migrated_memory_db();
        let row = save_online(
            &conn,
            &online_game("in_progress", "*", 2),
            ONLINE_ID,
            BOARD,
            "Rahul",
            NOW,
        )
        .unwrap();
        assert_eq!(uuid::Uuid::parse_str(&row).unwrap().get_version_num(), 7);
        // Every later save of the game updates that row: the id is all the
        // window gives (after a restart too), never the row's id.
        let mut end = online_game("finished", "1-0", 7);
        end.termination = Some("Checkmate — White wins".into());
        assert_eq!(
            save_online(&conn, &end, ONLINE_ID, BOARD, "Rahul", NOW + 5_000).unwrap(),
            row
        );
        assert_eq!(
            save_online(&conn, &end, ONLINE_ID, BOARD, "Rahul", NOW + 6_000).unwrap(),
            row,
            "the same save twice"
        );
        let got = get(&conn, &row).unwrap();
        assert_eq!(
            (got.status.as_str(), got.result.as_str(), got.ply_count),
            ("finished", "1-0", 7)
        );
        assert_eq!(got.termination.as_deref(), Some("Checkmate — White wins"));
        assert_eq!(got.created_at, NOW, "created_at is kept");
        // The same save again (after a restart, say) changes nothing of the game: not its time either.
        assert_eq!(got.updated_at, NOW + 5_000);
        // A rematch is another game: its own id, its own row.
        let rematch = save_online(
            &conn,
            &online_game("in_progress", "*", 2),
            REMATCH_ID,
            BOARD,
            "Rahul",
            NOW + 7_000,
        )
        .unwrap();
        assert_ne!(rematch, row);
        let listed: Vec<(String, Option<String>, bool)> = list(&conn, 10, 0, None, None)
            .unwrap()
            .into_iter()
            .map(|g| (g.id, g.online_game_id, g.online))
            .collect();
        assert_eq!(
            listed,
            vec![
                (rematch, Some(REMATCH_ID.into()), true),
                (row, Some(ONLINE_ID.into()), true)
            ]
        );
    }

    #[test]
    fn an_older_save_of_an_online_game_never_overwrites_a_newer_one() {
        let conn = migrated_memory_db();
        let row = save_online(
            &conn,
            &online_game("in_progress", "*", 10),
            ONLINE_ID,
            BOARD,
            "Rahul",
            NOW,
        )
        .unwrap();
        // Fewer moves (a save that was overtaken): left out, the row's id given back.
        assert_eq!(
            save_online(
                &conn,
                &online_game("in_progress", "*", 8),
                ONLINE_ID,
                BOARD,
                "Rahul",
                NOW + 1
            )
            .unwrap(),
            row
        );
        let got = get(&conn, &row).unwrap();
        assert_eq!(
            (got.ply_count, got.pgn.as_str(), got.updated_at),
            (10, "{10 plies} *", NOW)
        );
        // More moves: saved.
        save_online(
            &conn,
            &online_game("in_progress", "*", 11),
            ONLINE_ID,
            BOARD,
            "Rahul",
            NOW + 2,
        )
        .unwrap();
        assert_eq!(get(&conn, &row).unwrap().ply_count, 11);
        // Once finished, never unfinished again, with as many moves or more.
        save_online(
            &conn,
            &online_game("finished", "0-1", 11),
            ONLINE_ID,
            BOARD,
            "Rahul",
            NOW + 3,
        )
        .unwrap();
        for plies in [11, 12] {
            assert_eq!(
                save_online(
                    &conn,
                    &online_game("in_progress", "*", plies),
                    ONLINE_ID,
                    BOARD,
                    "Rahul",
                    NOW + 4
                )
                .unwrap(),
                row
            );
            let got = get(&conn, &row).unwrap();
            assert_eq!(
                (
                    got.status.as_str(),
                    got.result.as_str(),
                    got.ply_count,
                    got.updated_at
                ),
                ("finished", "0-1", 11, NOW + 3),
                "{plies}"
            );
        }
        assert_eq!(count(&conn).unwrap(), 1);
    }

    /// Your connection was down when your friend resigned: your last move's receipt came back first,
    /// then the resignation, which the relay had stamped before it (docs/online-play.md: stamps
    /// decide). The window saves the game with your move in it, then the finished game without it.
    #[test]
    fn a_finished_online_game_replaces_the_unfinished_one_even_with_a_move_less() {
        let conn = migrated_memory_db();
        let save = |status, result, plies, at| {
            let game = online_game(status, result, plies);
            save_online(&conn, &game, ONLINE_ID, BOARD, "Rahul", at).unwrap()
        };
        let row = save("in_progress", "*", 2, NOW);
        save("in_progress", "*", 3, NOW + 1);
        assert_eq!(save("finished", "1-0", 2, NOW + 2), row);
        // An unfinished save that comes late still changes nothing.
        save("in_progress", "*", 3, NOW + 3);
        let got = get(&conn, &row).unwrap();
        assert_eq!(
            (
                got.status.as_str(),
                got.result.as_str(),
                got.ply_count,
                got.pgn.as_str(),
                got.updated_at
            ),
            ("finished", "1-0", 2, "{2 plies} 1-0", NOW + 2)
        );
    }

    #[test]
    fn an_online_game_is_saved_only_with_its_id_and_only_an_online_game_has_one() {
        let conn = migrated_memory_db();
        // The plain save refuses an online game (it would have no id).
        let err = save(&conn, &online_game("in_progress", "*", 2), NOW).unwrap_err();
        assert!(matches!(err, AppError::InvalidInput(_)), "{err}");
        assert!(err.to_string().contains("save_online"), "{err}");
        // Only 32 lowercase hex digits are an id.
        let too_long = format!("{ONLINE_ID}0");
        for id in [
            "",
            &ONLINE_ID[..31],
            too_long.as_str(),
            "9F86D081884C7D659A2FEAA0C55AD015",
            "9f86d081884c7d659a2feaa0c55ad01g",
            " 9f86d081884c7d659a2feaa0c55ad01",
            "legacy-01938a6b-0000-7000-8000-000000000001",
        ] {
            let err = save_online(
                &conn,
                &online_game("in_progress", "*", 2),
                id,
                BOARD,
                "Rahul",
                NOW,
            )
            .unwrap_err();
            assert!(matches!(err, AppError::InvalidInput(_)), "{id:?}: {err}");
            assert!(
                err.to_string().contains("not an online game id"),
                "{id:?}: {err}"
            );
        }
        // Only an online game, found by its id alone.
        let cases: Vec<(&str, Breakage)> = vec![
            (
                "row id",
                Box::new(|g| g.id = Some(uuid::Uuid::now_v7().to_string())),
            ),
            (
                "only an online game",
                Box::new(|g| g.mode = "vs_engine".into()),
            ),
            (
                "only an online game",
                Box::new(|g| {
                    g.engine_setup_json = Some(r#"{"opponent":"friend","timeControl":null}"#.into())
                }),
            ),
            (
                "only an online game",
                Box::new(|g| g.engine_setup_json = None),
            ),
            (
                "only an online game",
                Box::new(|g| g.engine_setup_json = Some(r#"{"opponent":"ONLINE"}"#.into())),
            ),
            ("status", Box::new(|g| g.status = "paused".into())),
        ];
        for (expected, change) in cases {
            let mut g = online_game("in_progress", "*", 2);
            change(&mut g);
            let err = save_online(&conn, &g, ONLINE_ID, BOARD, "Rahul", NOW).unwrap_err();
            assert!(
                matches!(err, AppError::InvalidInput(_)),
                "{expected}: {err}"
            );
            assert!(err.to_string().contains(expected), "{expected}: {err}");
        }
        assert_eq!(count(&conn).unwrap(), 0);
    }

    #[test]
    fn the_database_itself_refuses_a_row_whose_online_game_id_and_kind_disagree() {
        let conn = migrated_memory_db();
        const ONLINE: &str = r#"{"opponent":"online"}"#;
        const HERE: &str = r#"{"opponent":"friend"}"#;
        let refused = |result: rusqlite::Result<usize>, what: &str| {
            let err = result.expect_err(what).to_string();
            assert!(err.contains("online_game_id"), "{what}: {err}");
        };
        refused(
            insert_raw(&conn, "a", Some(ONLINE), None),
            "an online game without its id",
        );
        refused(
            insert_raw(&conn, "a", Some(HERE), Some(ONLINE_ID)),
            "an id on a game here",
        );
        refused(
            insert_raw(&conn, "a", None, Some(ONLINE_ID)),
            "an id on a game with no setup",
        );
        refused(
            insert_raw(
                &conn,
                "a",
                Some(r#"{"opponent":"ONLINE"}"#),
                Some(ONLINE_ID),
            ),
            "an id on a setup that only looks online",
        );
        let accented = format!("{}ü", &ONLINE_ID[..31]);
        for bad in [
            "9F86D081884C7D659A2FEAA0C55AD015",
            "legacy-a",
            &ONLINE_ID[..31],
            accented.as_str(),
        ] {
            refused(insert_raw(&conn, "a", Some(ONLINE), Some(bad)), bad);
        }
        // Games that are not online: no id, as many as there are.
        for (i, setup) in [
            None,
            Some(HERE),
            Some(r#"{"level":4}"#),
            Some("[1,2]"),
            Some("null"),
        ]
        .into_iter()
        .enumerate()
        {
            insert_raw(&conn, &format!("plain{i}"), setup, None).unwrap();
        }
        insert_raw(&conn, "on", Some(ONLINE), Some(ONLINE_ID)).unwrap();
        let err = insert_raw(&conn, "on2", Some(ONLINE), Some(ONLINE_ID))
            .unwrap_err()
            .to_string();
        assert!(err.contains("UNIQUE"), "one row per id: {err}");
        // An online game's id never changes or goes; no other game gets one.
        let update = |sql: String| conn.execute(&sql, []);
        refused(
            update(format!(
                "UPDATE games SET online_game_id = '{REMATCH_ID}' WHERE id = 'on'"
            )),
            "a changed id",
        );
        refused(
            update("UPDATE games SET online_game_id = NULL WHERE id = 'on'".into()),
            "a cleared id",
        );
        refused(
            update(format!(
                "UPDATE games SET engine_setup = '{HERE}' WHERE id = 'on'"
            )),
            "an online game made a game here",
        );
        refused(
            update(format!(
                "UPDATE games SET engine_setup = '{ONLINE}' WHERE id = 'plain1'"
            )),
            "a game here made online",
        );
        refused(
            update(format!(
                "UPDATE games SET online_game_id = '{REMATCH_ID}' WHERE id = 'plain1'"
            )),
            "an id given to a game here",
        );
        refused(
            update(format!(
                "UPDATE games SET online_game_id = '{REMATCH_ID}', engine_setup = '{ONLINE}' WHERE id = 'plain1'"
            )),
            "a game here turned online, id and all",
        );
        // Everything else of an online game may change: its moves, its end.
        update(
            "UPDATE games SET status = 'finished', result = '1-0', ply_count = 9 WHERE id = 'on'"
                .into(),
        )
        .unwrap();
        update(format!(
            "UPDATE games SET engine_setup = '{ONLINE}' WHERE id = 'on'"
        ))
        .unwrap();
        // And the plain save cannot reach an online game's row by its row id.
        let row = save_online(
            &conn,
            &online_game("in_progress", "*", 2),
            REMATCH_ID,
            BOARD,
            "Rahul",
            NOW,
        )
        .unwrap();
        let mut by_row_id = input("finished", "1-0");
        by_row_id.id = Some(row.clone());
        let err = save(&conn, &by_row_id, NOW + 1).unwrap_err();
        assert!(err.to_string().contains("online_game_id"), "{err}");
        let kept = get(&conn, &row).unwrap();
        assert_eq!(
            (kept.mode.as_str(), kept.status.as_str()),
            ("two_player", "in_progress")
        );
    }

    #[test]
    fn the_game_continued_at_start_is_the_latest_unfinished_one_against_the_computer() {
        let conn = migrated_memory_db();
        let computer = save(&conn, &input("in_progress", "*"), NOW).unwrap();
        // Newer unfinished games of other kinds never hide it.
        save_online(
            &conn,
            &online_game("in_progress", "*", 4),
            ONLINE_ID,
            BOARD,
            "Rahul",
            NOW + 10,
        )
        .unwrap();
        let mut here = input("in_progress", "*");
        here.mode = "two_player".into();
        here.engine_setup_json = Some(r#"{"opponent":"friend","timeControl":null}"#.into());
        save(&conn, &here, NOW + 20).unwrap();
        assert_eq!(
            latest_unfinished(&conn, None).unwrap().unwrap().id,
            computer
        );
        delete(&conn, &computer).unwrap();
        assert_eq!(latest_unfinished(&conn, None).unwrap(), None);
    }

    /// What the list shows of each game: (id, name), newest first.
    fn names(conn: &Connection, search: Option<&str>) -> Vec<(String, Option<String>)> {
        list(conn, 50, 0, None, search)
            .unwrap()
            .into_iter()
            .map(|g| (g.id, g.name))
            .collect()
    }

    #[test]
    fn an_online_game_keeps_its_board_and_name_and_a_rename_renames_every_game_of_that_board() {
        let conn = migrated_memory_db();
        const OTHER_BOARD: &str = "fedcba9876543210fedcba9876543210";
        const OTHER_ID: &str = "aaaabbbbccccddddeeeeffff00001111";
        let computer = save(&conn, &input("in_progress", "*"), NOW).unwrap();
        let first = save_online(
            &conn,
            &online_game("finished", "1-0", 7),
            ONLINE_ID,
            BOARD,
            "Rahul",
            NOW + 1,
        )
        .unwrap();
        let rematch = save_online(
            &conn,
            &online_game("in_progress", "*", 2),
            REMATCH_ID,
            BOARD,
            "Rahul",
            NOW + 2,
        )
        .unwrap();
        let other = save_online(
            &conn,
            &online_game("in_progress", "*", 4),
            OTHER_ID,
            OTHER_BOARD,
            "Mira",
            NOW + 3,
        )
        .unwrap();
        let some = |n: &str| Some(n.to_owned());
        assert_eq!(
            names(&conn, None),
            [
                (other.clone(), some("Mira")),
                (rematch.clone(), some("Rahul")),
                (first.clone(), some("Rahul")),
                (computer.clone(), None)
            ]
        );
        // Renamed: both games of the board, and nothing else of any row.
        let before: Vec<GameRecord> = [&computer, &first, &rematch, &other]
            .iter()
            .map(|id| get(&conn, id).unwrap())
            .collect();
        assert_eq!(rename_board(&conn, BOARD, "Tuesday blitz ♞").unwrap(), 2);
        assert_eq!(
            names(&conn, None),
            [
                (other.clone(), some("Mira")),
                (rematch.clone(), some("Tuesday blitz ♞")),
                (first.clone(), some("Tuesday blitz ♞")),
                (computer.clone(), None)
            ]
        );
        let after: Vec<GameRecord> = [&computer, &first, &rematch, &other]
            .iter()
            .map(|id| get(&conn, id).unwrap())
            .collect();
        assert_eq!(after, before, "moves, results and times are as they were");
        // A board with no saved game: nothing to rename.
        assert_eq!(
            rename_board(&conn, "00000000000000000000000000000000", "Nobody").unwrap(),
            0
        );
        // The next save of a game carries its board's name as it is then.
        save_online(
            &conn,
            &online_game("in_progress", "*", 3),
            REMATCH_ID,
            BOARD,
            "Sunday",
            NOW + 4,
        )
        .unwrap();
        assert_eq!(names(&conn, None)[0], (rematch.clone(), some("Sunday")));
        // Saved again for its name alone (the game as it was): its time stays when it was played.
        save_online(
            &conn,
            &online_game("finished", "1-0", 7),
            ONLINE_ID,
            BOARD,
            "Monday",
            NOW + 50,
        )
        .unwrap();
        assert_eq!(get(&conn, &first).unwrap().updated_at, NOW + 1);
        assert!(names(&conn, None).contains(&(first.clone(), some("Monday"))));
        // An older save left out (fewer moves) leaves the name as the newer one made it.
        save_online(
            &conn,
            &online_game("in_progress", "*", 1),
            REMATCH_ID,
            BOARD,
            "Old",
            NOW + 5,
        )
        .unwrap();
        assert_eq!(names(&conn, None)[0], (rematch.clone(), some("Sunday")));
        // A board's id and name are refused when not well made, and nothing is written.
        let long = "x".repeat(MAX_NAME_CHARS + 1);
        for (board, name) in [
            ("ABCDEF0123456789ABCDEF0123456789", "Rahul"),
            ("0123", "Rahul"),
            ("../../etc/passwd", "Rahul"),
            (BOARD, ""),
            (BOARD, "   "),
            (BOARD, long.as_str()),
            (BOARD, "a\u{7}b"),
        ] {
            assert!(
                rename_board(&conn, board, name).is_err(),
                "rename {board:?} {name:?}"
            );
            assert!(
                save_online(
                    &conn,
                    &online_game("in_progress", "*", 9),
                    "11112222333344445555666677778888",
                    board,
                    name,
                    NOW + 6
                )
                .is_err(),
                "save {board:?} {name:?}"
            );
        }
        assert_eq!(count(&conn).unwrap(), 4);
        assert_eq!(names(&conn, None)[0], (rematch, some("Sunday")));
        // The longest name a row takes.
        assert_eq!(
            rename_board(&conn, OTHER_BOARD, &"y".repeat(MAX_NAME_CHARS)).unwrap(),
            1
        );
    }

    #[test]
    fn the_list_searches_board_names_ids_online_ids_and_players_in_any_case() {
        let conn = migrated_memory_db();
        let alice = save(
            &conn,
            &GameInput {
                mode: "two_player".into(),
                white: "Alice".into(),
                black: "Bob".into(),
                engine_setup_json: None,
                ..input("finished", "1-0")
            },
            NOW,
        )
        .unwrap();
        let ascii = save(
            &conn,
            &GameInput {
                mode: "analysis".into(),
                white: "名前".into(),
                black: "Ångström".into(),
                engine_setup_json: None,
                ..input("finished", "1-0")
            },
            NOW + 1,
        )
        .unwrap();
        let tuesday = save_online(
            &conn,
            &online_game("in_progress", "*", 2),
            ONLINE_ID,
            BOARD,
            "Tuesday blitz",
            NOW + 2,
        )
        .unwrap();
        let sale = save_online(
            &conn,
            &online_game("in_progress", "*", 2),
            REMATCH_ID,
            BOARD,
            "50%_off",
            NOW + 3,
        )
        .unwrap();
        let found = |q: &str| -> Vec<String> {
            names(&conn, Some(q))
                .into_iter()
                .map(|(id, _)| id)
                .collect()
        };
        // A board name, in any case (A to Z), anywhere in it.
        assert_eq!(found("tuesday"), [tuesday.as_str()]);
        assert_eq!(found("BLITZ"), [tuesday.as_str()]);
        // A game id: its end as the list shows it (a v7 id starts with the time,
        // the same for games saved in the same minute), or all of it.
        assert_eq!(found(&alice[alice.len() - 8..]), [alice.as_str()]);
        assert_eq!(found(&alice.to_uppercase()), [alice.as_str()]);
        // An online game id, or a piece of it.
        assert_eq!(found("884c7d659a2f"), [tuesday.as_str()]);
        assert_eq!(found(ONLINE_ID), [tuesday.as_str()]);
        // A player.
        assert_eq!(found("bob"), [alice.as_str()]);
        assert_eq!(found("Friend"), [sale.as_str(), tuesday.as_str()]);
        // Other letters as typed.
        assert_eq!(found("名前"), [ascii.as_str()]);
        assert_eq!(found("Ångström"), [ascii.as_str()]);
        // % and _ are looked for as typed, never as wildcards.
        assert_eq!(found("%"), [sale.as_str()]);
        assert_eq!(found("_"), [sale.as_str()]);
        assert_eq!(found("50%_"), [sale.as_str()]);
        assert_eq!(found("5_%"), Vec::<String>::new());
        assert_eq!(found("\\"), Vec::<String>::new());
        // Spaces around are not looked for; blank is every game.
        assert_eq!(found("  tuesday  "), [tuesday.as_str()]);
        assert_eq!(names(&conn, Some("   ")).len(), 4);
        assert_eq!(names(&conn, None).len(), 4);
        // Pages of what is found.
        assert_eq!(
            list(&conn, 1, 1, None, Some("friend")).unwrap()[0].id,
            tuesday
        );
        // Nothing found, and a search too long to be one.
        assert_eq!(found("no such game"), Vec::<String>::new());
        assert!(
            list(&conn, 50, 0, None, Some(&"x".repeat(MAX_SEARCH_CHARS)))
                .unwrap()
                .is_empty()
        );
        assert!(list(&conn, 50, 0, None, Some(&"x".repeat(MAX_SEARCH_CHARS + 1))).is_err());
    }
}

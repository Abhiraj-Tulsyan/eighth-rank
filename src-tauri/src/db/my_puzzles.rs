//! "Your mistakes become your puzzles": positions from your own games against
//! the computer, kept as puzzles that come back at growing intervals until
//! they are learned (migration 0004, docs/database.md).
//!
//! The frontend finds the moments and builds each puzzle with the engine; this
//! stores them, schedules them and reads them back. A puzzle holds its own
//! position, so it outlives its game. Days are the learner's calendar days
//! ('YYYY-MM-DD'), sent by the frontend, which knows the time zone: "due
//! today" then means today on their own clock, wherever they are.

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// Days until a puzzle solved at the first try comes back, by its stage (how
/// many times in a row it was solved before). Solved once more after the last
/// interval, it is learned (owner's intervals, 2026-12-11).
pub const INTERVAL_DAYS: [i64; 5] = [1, 3, 7, 16, 35];
/// The stage of a learned puzzle.
pub const LEARNED_STAGE: u8 = 6;
/// At most this many puzzles are saved at once (a review offers three).
const MAX_PER_SAVE: usize = 10;
/// Longer than a day on one puzzle is a clock problem, not a try.
const MAX_TRY_MS: u32 = 24 * 60 * 60 * 1000;

/// "Find the win": one move wins (or mates) and the rest do not.
/// "Find a safe move": several moves keep the position; yours did not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum PuzzleKind {
    Win,
    Safe,
}

impl PuzzleKind {
    fn as_str(self) -> &'static str {
        match self {
            PuzzleKind::Win => "win",
            PuzzleKind::Safe => "safe",
        }
    }

    fn parse(text: &str) -> rusqlite::Result<PuzzleKind> {
        match text {
            "win" => Ok(PuzzleKind::Win),
            "safe" => Ok(PuzzleKind::Safe),
            other => Err(rusqlite::Error::InvalidColumnType(
                0,
                format!("puzzle kind {other:?}"),
                rusqlite::types::Type::Text,
            )),
        }
    }
}

/// How a try went: solved at the first try, solved after a hint, or missed (a
/// wrong move, or the solution shown).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ReviewResult {
    FirstTry,
    WithHint,
    Missed,
}

impl ReviewResult {
    fn as_str(self) -> &'static str {
        match self {
            ReviewResult::FirstTry => "first_try",
            ReviewResult::WithHint => "with_hint",
            ReviewResult::Missed => "missed",
        }
    }
}

/// A calendar day, counted from 1970-01-01. No time zone: the frontend says
/// which day it is for the learner.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Day(i64);

/// Days from 1970-01-01 to a date of the proleptic Gregorian calendar
/// (H. Hinnant, "chrono-Compatible Low-Level Date Algorithms").
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (month + 9) % 12; // March = 0
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The date of a day counted from 1970-01-01 (the inverse of `days_from_civil`).
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

impl Day {
    /// Reads 'YYYY-MM-DD' (a real date from 1970 to 9999), or says why not.
    pub fn parse(text: &str) -> AppResult<Day> {
        let bad = || AppError::InvalidInput(format!("not a date (YYYY-MM-DD): {text:?}"));
        let bytes = text.as_bytes();
        if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
            return Err(bad());
        }
        let number = |range: std::ops::Range<usize>| -> AppResult<i64> {
            let part = &text[range];
            if !part.bytes().all(|b| b.is_ascii_digit()) {
                return Err(bad());
            }
            part.parse().map_err(|_| bad())
        };
        let (year, month, day) = (number(0..4)?, number(5..7)?, number(8..10)?);
        if year < 1970 || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
            return Err(bad());
        }
        let days = days_from_civil(year, month, day);
        // 2026-02-30 counts on into March: a date that does not come back is not real.
        if civil_from_days(days) != (year, month, day) {
            return Err(bad());
        }
        Ok(Day(days))
    }

    pub fn plus(self, days: i64) -> Day {
        Day(self.0 + days)
    }
}

impl std::fmt::Display for Day {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let (year, month, day) = civil_from_days(self.0);
        write!(f, "{year:04}-{month:02}-{day:02}")
    }
}

/// When a puzzle comes back after a try.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Next {
    pub stage: u8,
    /// `None`: learned, it does not come back.
    pub due: Option<Day>,
}

/// The schedule (owner's rules, 2026-12-11), from the puzzle's stage (how many
/// times in a row it was solved at the first try) and how this try went:
/// - solved at the first try: back after 1, 3, 7, 16, then 35 days, then learned;
/// - solved after a hint: back tomorrow, at the same stage (no step forward, none back);
/// - missed: back tomorrow, and the intervals start again.
pub fn schedule(stage: u8, result: ReviewResult, today: Day) -> Next {
    match result {
        ReviewResult::FirstTry => match INTERVAL_DAYS.get(usize::from(stage)) {
            Some(days) => Next {
                stage: stage + 1,
                due: Some(today.plus(*days)),
            },
            None => Next {
                stage: LEARNED_STAGE,
                due: None,
            },
        },
        ReviewResult::WithHint => Next {
            stage,
            due: Some(today.plus(1)),
        },
        ReviewResult::Missed => Next {
            stage: 0,
            due: Some(today.plus(1)),
        },
    }
}

/// A puzzle as the review makes it, to be saved.
#[derive(Debug, Clone, PartialEq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NewPersonalPuzzle {
    /// The game it comes from (None if it was never saved).
    pub game_id: Option<String>,
    pub game_started_at: Option<i64>,
    /// "Stockfish 19 · Level 3".
    pub opponent: String,
    /// Moves played in the game before yours.
    pub ply: u32,
    /// The position, you to move.
    pub fen: String,
    /// The opponent's move just before (UCI) and in notation, if there was one.
    pub last_move: Option<String>,
    pub last_move_san: Option<String>,
    /// Your move in the game (UCI).
    pub played: String,
    pub kind: PuzzleKind,
    /// UCI moves: yours, the reply, yours… (it ends with yours).
    pub solution: Vec<String>,
    /// First moves that count as right (the solution's first move among them).
    pub accepted: Vec<String>,
    /// The engine's scores behind the puzzle (JSON object).
    pub evals_json: String,
    /// Winning chances your move lost, 0–1.
    pub wc_lost: f64,
    /// Material your move lost for good, in pawns.
    pub material_lost: i32,
    pub theme: String,
    pub explanation_key: String,
    /// The sentence's words (JSON object).
    pub explanation_params_json: String,
    pub explanation_text: String,
    pub engine: String,
    pub depth: u32,
}

/// A stored puzzle with its schedule.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PersonalPuzzle {
    pub id: String,
    pub game_id: Option<String>,
    /// False once its game was deleted (the puzzle stays).
    pub game_exists: bool,
    pub game_started_at: Option<i64>,
    pub opponent: String,
    pub ply: u32,
    pub fen: String,
    pub last_move: Option<String>,
    pub last_move_san: Option<String>,
    pub played: String,
    pub kind: PuzzleKind,
    pub solution: Vec<String>,
    pub accepted: Vec<String>,
    pub evals_json: String,
    pub wc_lost: f64,
    pub material_lost: i32,
    pub theme: String,
    pub explanation_key: String,
    pub explanation_params_json: String,
    pub explanation_text: String,
    pub engine: String,
    pub depth: u32,
    /// Solved at the first try this many times in a row (6: learned).
    pub stage: u8,
    pub learned: bool,
    /// The day it comes back ('YYYY-MM-DD'); None once learned.
    pub due_on: Option<String>,
    /// Times missed.
    pub lapses: u32,
    /// Times tried.
    pub tries: u32,
    pub created_at: i64,
    pub reviewed_at: Option<i64>,
}

/// What a save did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SaveReport {
    /// New puzzles.
    pub added: u32,
    /// Mistakes already kept as puzzles (from an earlier game): due again today, from the start.
    pub again: u32,
}

fn invalid(msg: impl Into<String>) -> AppError {
    AppError::InvalidInput(msg.into())
}

/// A move in UCI notation: e2e4, e7e8q.
pub(crate) fn is_uci(text: &str) -> bool {
    let b = text.as_bytes();
    let square =
        |file: u8, rank: u8| (b'a'..=b'h').contains(&file) && (b'1'..=b'8').contains(&rank);
    (b.len() == 4 || (b.len() == 5 && matches!(b[4], b'q' | b'r' | b'b' | b'n')))
        && square(b[0], b[1])
        && square(b[2], b[3])
}

/// The first four fields of a FEN (pieces, side to move, castling, en passant),
/// or None if it does not look like a FEN. Chess legality is the frontend's job.
pub(crate) fn position_of(fen: &str) -> Option<String> {
    let fields: Vec<&str> = fen.split(' ').collect();
    let ok = fen.len() <= 100
        && fields.len() == 6
        && fields[0].split('/').count() == 8
        && matches!(fields[1], "w" | "b")
        && fields[4].parse::<u32>().is_ok()
        && fields[5].parse::<u32>().is_ok();
    ok.then(|| fields[..4].join(" "))
}

fn is_json_object(text: &str, max: usize) -> bool {
    text.len() <= max
        && serde_json::from_str::<serde_json::Value>(text).is_ok_and(|v| v.is_object())
}

fn is_word(text: &str, max: usize, extra: &[char]) -> bool {
    !text.is_empty()
        && text.len() <= max
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || extra.contains(&c))
}

fn is_text(text: &str, max_chars: usize) -> bool {
    !text.trim().is_empty() && text.chars().count() <= max_chars
}

fn validate(p: &NewPersonalPuzzle) -> AppResult<String> {
    if let Some(id) = &p.game_id {
        uuid::Uuid::parse_str(id).map_err(|_| invalid(format!("game id is not a UUID: {id:?}")))?;
    }
    let position = position_of(&p.fen).ok_or_else(|| invalid(format!("not a FEN: {:?}", p.fen)))?;
    if !is_uci(&p.played) {
        return Err(invalid(format!(
            "the move played is not UCI: {:?}",
            p.played
        )));
    }
    if let Some(last) = &p.last_move
        && !is_uci(last)
    {
        return Err(invalid(format!("the last move is not UCI: {last:?}")));
    }
    if p.last_move_san
        .as_ref()
        .is_some_and(|san| !is_text(san, 16))
    {
        return Err(invalid("the last move's notation is not valid"));
    }
    if p.solution.is_empty() || p.solution.len() > 5 || p.solution.len().is_multiple_of(2) {
        return Err(invalid(
            "a solution has 1, 3 or 5 moves and ends with the learner's move",
        ));
    }
    if !p.solution.iter().chain(&p.accepted).all(|m| is_uci(m)) {
        return Err(invalid("solution and accepted moves must be UCI moves"));
    }
    if p.accepted.is_empty() || p.accepted.len() > 40 || !p.accepted.contains(&p.solution[0]) {
        return Err(invalid(
            "the accepted moves must include the solution's first move",
        ));
    }
    if p.accepted.contains(&p.played) {
        return Err(invalid(
            "the move played in the game cannot be an answer to its puzzle",
        ));
    }
    if !(0.0..=1.0).contains(&p.wc_lost) {
        return Err(invalid(format!(
            "winning chances lost must be 0-1, not {}",
            p.wc_lost
        )));
    }
    if !(-64..=64).contains(&p.material_lost) {
        return Err(invalid("material lost is out of range"));
    }
    if !is_json_object(&p.evals_json, 20_000) {
        return Err(invalid("evals must be a JSON object (up to 20 KB)"));
    }
    if !is_json_object(&p.explanation_params_json, 4_000) {
        return Err(invalid(
            "explanation params must be a JSON object (up to 4 KB)",
        ));
    }
    if !is_word(&p.theme, 32, &['-']) {
        return Err(invalid(format!("unknown theme {:?}", p.theme)));
    }
    if !is_word(&p.explanation_key, 64, &['-', '.', '_']) {
        return Err(invalid(format!(
            "unknown explanation key {:?}",
            p.explanation_key
        )));
    }
    if !is_text(&p.explanation_text, 500) {
        return Err(invalid("the explanation must be 1-500 characters"));
    }
    if !is_text(&p.opponent, 200) || !is_text(&p.engine, 200) {
        return Err(invalid(
            "opponent and engine names must be 1-200 characters",
        ));
    }
    if !(1..=245).contains(&p.depth) || p.ply > 10_000 {
        return Err(invalid("depth or ply is out of range"));
    }
    Ok(position)
}

/// Saves the puzzles a review made, all or none, due today. A mistake already
/// kept (the same move in the same position, from any game) is not saved
/// twice: it is due again today, from the start (made again, not yet learned).
pub fn save(
    conn: &Connection,
    puzzles: &[NewPersonalPuzzle],
    today: Day,
    now_ms: i64,
) -> AppResult<SaveReport> {
    if puzzles.is_empty() || puzzles.len() > MAX_PER_SAVE {
        return Err(invalid(format!("save 1-{MAX_PER_SAVE} puzzles at a time")));
    }
    let positions = puzzles
        .iter()
        .map(validate)
        .collect::<AppResult<Vec<String>>>()?;
    let today = today.to_string();
    let tx = conn.unchecked_transaction()?;
    let mut report = SaveReport { added: 0, again: 0 };
    for (p, position) in puzzles.iter().zip(&positions) {
        let added = tx.execute(
            "INSERT INTO personal_puzzles (id, game_id, game_started_at, opponent, ply, fen, position,
               last_move, last_move_san, played, kind, solution, accepted, evals, wc_lost, material_lost,
               theme, explanation_key, explanation_params, explanation_text, engine, depth,
               stage, status, due_on, lapses, created_at, reviewed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18,
               ?19, ?20, ?21, ?22, 0, 'active', ?23, 0, ?24, NULL)
             ON CONFLICT (position, played) DO NOTHING",
            params![
                uuid::Uuid::now_v7().to_string(),
                p.game_id,
                p.game_started_at,
                p.opponent,
                p.ply,
                p.fen,
                position,
                p.last_move,
                p.last_move_san,
                p.played,
                p.kind.as_str(),
                serde_json::to_string(&p.solution).expect("strings serialize"),
                serde_json::to_string(&p.accepted).expect("strings serialize"),
                p.evals_json,
                p.wc_lost,
                p.material_lost,
                p.theme,
                p.explanation_key,
                p.explanation_params_json,
                p.explanation_text,
                p.engine,
                p.depth,
                today,
                now_ms
            ],
        )?;
        if added == 1 {
            report.added += 1;
        } else {
            // Kept already: back to the start, due today (or earlier, if it already was).
            tx.execute(
                "UPDATE personal_puzzles
                 SET stage = 0, status = 'active',
                     due_on = CASE WHEN due_on IS NOT NULL AND due_on < ?3 THEN due_on ELSE ?3 END
                 WHERE position = ?1 AND played = ?2",
                params![position, p.played, today],
            )?;
            report.again += 1;
        }
    }
    tx.commit()?;
    Ok(report)
}

const SELECT: &str =
    "SELECT p.id, p.game_id, g.id IS NOT NULL, p.game_started_at, p.opponent, p.ply,
    p.fen, p.last_move, p.last_move_san, p.played, p.kind, p.solution, p.accepted, p.evals,
    p.wc_lost, p.material_lost, p.theme, p.explanation_key, p.explanation_params,
    p.explanation_text, p.engine, p.depth, p.stage, p.status, p.due_on, p.lapses,
    (SELECT COUNT(*) FROM personal_puzzle_reviews r WHERE r.puzzle_id = p.id),
    p.created_at, p.reviewed_at
  FROM personal_puzzles p LEFT JOIN games g ON g.id = p.game_id";

fn moves(text: String, column: usize) -> rusqlite::Result<Vec<String>> {
    serde_json::from_str(&text).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(column, rusqlite::types::Type::Text, Box::new(e))
    })
}

fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<PersonalPuzzle> {
    Ok(PersonalPuzzle {
        id: r.get(0)?,
        game_id: r.get(1)?,
        game_exists: r.get(2)?,
        game_started_at: r.get(3)?,
        opponent: r.get(4)?,
        ply: r.get(5)?,
        fen: r.get(6)?,
        last_move: r.get(7)?,
        last_move_san: r.get(8)?,
        played: r.get(9)?,
        kind: PuzzleKind::parse(&r.get::<_, String>(10)?)?,
        solution: moves(r.get(11)?, 11)?,
        accepted: moves(r.get(12)?, 12)?,
        evals_json: r.get(13)?,
        wc_lost: r.get(14)?,
        material_lost: r.get(15)?,
        theme: r.get(16)?,
        explanation_key: r.get(17)?,
        explanation_params_json: r.get(18)?,
        explanation_text: r.get(19)?,
        engine: r.get(20)?,
        depth: r.get(21)?,
        stage: r.get(22)?,
        learned: r.get::<_, String>(23)? == "learned",
        due_on: r.get(24)?,
        lapses: r.get(25)?,
        tries: r.get(26)?,
        created_at: r.get(27)?,
        reviewed_at: r.get(28)?,
    })
}

/// Every puzzle: the ones still to learn first, soonest due first (oldest
/// first on the same day), then the learned ones, most recently learned first.
pub fn list(conn: &Connection) -> AppResult<Vec<PersonalPuzzle>> {
    let mut stmt = conn.prepare(&format!(
        "{SELECT} ORDER BY p.status = 'learned', p.due_on,
           CASE WHEN p.status = 'learned' THEN -p.reviewed_at ELSE p.created_at END, p.id"
    ))?;
    let rows = stmt.query_map([], row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn get(conn: &Connection, id: &str) -> AppResult<PersonalPuzzle> {
    conn.query_row(&format!("{SELECT} WHERE p.id = ?1"), [id], row)
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("puzzle {id}")))
}

/// How many puzzles are due on `today` (or were due earlier and wait still).
pub fn due_count(conn: &Connection, today: Day) -> AppResult<u32> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM personal_puzzles WHERE status = 'active' AND due_on <= ?1",
        [today.to_string()],
        |r| r.get(0),
    )?)
}

/// Records a try at a due puzzle and schedules it (see `schedule`). A puzzle
/// not due yet, or learned, cannot be recorded: practising it changes nothing.
pub fn record(
    conn: &Connection,
    id: &str,
    result: ReviewResult,
    time_ms: u32,
    today: Day,
    now_ms: i64,
) -> AppResult<PersonalPuzzle> {
    if time_ms > MAX_TRY_MS {
        return Err(invalid("a try cannot take longer than a day"));
    }
    let puzzle = get(conn, id)?;
    let Some(due_on) = &puzzle.due_on else {
        return Err(invalid(format!(
            "puzzle {id} is learned: it has no tries left to record"
        )));
    };
    if Day::parse(due_on)? > today {
        return Err(invalid(format!("puzzle {id} is not due until {due_on}")));
    }
    let next = schedule(puzzle.stage, result, today);
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "UPDATE personal_puzzles
         SET stage = ?2, status = ?3, due_on = ?4, lapses = lapses + ?5, reviewed_at = ?6
         WHERE id = ?1",
        params![
            id,
            next.stage,
            if next.due.is_some() {
                "active"
            } else {
                "learned"
            },
            next.due.map(|d| d.to_string()),
            u32::from(result == ReviewResult::Missed),
            now_ms
        ],
    )?;
    tx.execute(
        "INSERT INTO personal_puzzle_reviews (puzzle_id, reviewed_at, reviewed_on, result, time_ms, stage_before, stage_after)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            id,
            now_ms,
            today.to_string(),
            result.as_str(),
            time_ms,
            puzzle.stage,
            next.stage
        ],
    )?;
    tx.commit()?;
    get(conn, id)
}

/// Deletes a puzzle and its tries. False if there was none.
pub fn delete(conn: &Connection, id: &str) -> AppResult<bool> {
    Ok(conn.execute("DELETE FROM personal_puzzles WHERE id = ?1", [id])? > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::games;
    use crate::db::test_support::{NOW, migrated_memory_db};

    fn day(text: &str) -> Day {
        Day::parse(text).unwrap()
    }

    #[test]
    fn real_dates_are_read_and_written_back() {
        for text in [
            "1970-01-01",
            "2026-12-11",
            "2026-12-31",
            "2027-01-01",
            "2028-02-29", // 2028 is a leap year
            "2000-02-29", // divisible by 400: a leap year
            "9999-12-31",
        ] {
            assert_eq!(day(text).to_string(), text);
        }
        assert_eq!(day("1970-01-01"), Day(0));
        assert_eq!(day("1970-01-02"), Day(1));
        // 2026-12-11 is 20,433 days after 1970-01-01: 56 years of 365 days, plus
        // 14 leap days (1972…2024), plus 344 days from 1 January to 11 December.
        assert_eq!(day("2026-12-11"), Day(56 * 365 + 14 + 344));
    }

    #[test]
    fn dates_that_do_not_exist_are_refused() {
        for text in [
            "2026-02-29", // not a leap year
            "2100-02-29", // divisible by 100, not by 400
            "2026-04-31",
            "2026-13-01",
            "2026-00-10",
            "2026-12-00",
            "2026-12-32",
            "1969-12-31",
            "2026-1-01",
            "2026/12/11",
            "2026-12-1x",
            "+026-12-11",
            "",
            "2026-12-11T00:00",
        ] {
            assert!(
                matches!(Day::parse(text), Err(AppError::InvalidInput(_))),
                "{text}"
            );
        }
    }

    #[test]
    fn days_add_across_months_years_and_leap_days() {
        assert_eq!(day("2026-12-31").plus(1).to_string(), "2027-01-01");
        assert_eq!(day("2026-02-28").plus(1).to_string(), "2026-03-01");
        assert_eq!(day("2028-02-28").plus(1).to_string(), "2028-02-29");
        assert_eq!(day("2100-02-28").plus(1).to_string(), "2100-03-01");
        assert_eq!(day("2026-12-11").plus(35).to_string(), "2027-01-15");
        assert_eq!(day("2026-01-31").plus(30).to_string(), "2026-03-02");
    }

    /// Every stage and result, with the dates worked out by hand from Friday 11 December 2026.
    #[test]
    fn the_schedule_for_every_stage_and_result() {
        let today = day("2026-12-11");
        let expected: [(u8, ReviewResult, u8, Option<&str>); 18] = [
            // Solved at the first try: 1, 3, 7, 16, 35 days, then learned.
            (0, ReviewResult::FirstTry, 1, Some("2026-12-12")),
            (1, ReviewResult::FirstTry, 2, Some("2026-12-14")),
            (2, ReviewResult::FirstTry, 3, Some("2026-12-18")),
            (3, ReviewResult::FirstTry, 4, Some("2026-12-27")),
            (4, ReviewResult::FirstTry, 5, Some("2027-01-15")),
            (5, ReviewResult::FirstTry, LEARNED_STAGE, None),
            // With a hint: tomorrow, at the same stage.
            (0, ReviewResult::WithHint, 0, Some("2026-12-12")),
            (1, ReviewResult::WithHint, 1, Some("2026-12-12")),
            (2, ReviewResult::WithHint, 2, Some("2026-12-12")),
            (3, ReviewResult::WithHint, 3, Some("2026-12-12")),
            (4, ReviewResult::WithHint, 4, Some("2026-12-12")),
            (5, ReviewResult::WithHint, 5, Some("2026-12-12")),
            // Missed: tomorrow, from the start.
            (0, ReviewResult::Missed, 0, Some("2026-12-12")),
            (1, ReviewResult::Missed, 0, Some("2026-12-12")),
            (2, ReviewResult::Missed, 0, Some("2026-12-12")),
            (3, ReviewResult::Missed, 0, Some("2026-12-12")),
            (4, ReviewResult::Missed, 0, Some("2026-12-12")),
            (5, ReviewResult::Missed, 0, Some("2026-12-12")),
        ];
        for (stage, result, next_stage, due) in expected {
            let next = schedule(stage, result, today);
            assert_eq!(next.stage, next_stage, "stage {stage}, {result:?}");
            assert_eq!(
                next.due.map(|d| d.to_string()).as_deref(),
                due,
                "stage {stage}, {result:?}"
            );
        }
    }

    #[test]
    fn the_schedule_crosses_the_end_of_a_month_a_year_and_a_leap_day() {
        let at = |stage, today: &str| {
            schedule(stage, ReviewResult::FirstTry, day(today))
                .due
                .unwrap()
                .to_string()
        };
        assert_eq!(at(0, "2026-12-31"), "2027-01-01");
        assert_eq!(at(1, "2026-12-30"), "2027-01-02");
        assert_eq!(at(2, "2028-02-25"), "2028-03-03"); // February 2028 has 29 days
        assert_eq!(at(3, "2027-02-20"), "2027-03-08"); // February 2027 has 28
        assert_eq!(at(4, "2028-01-31"), "2028-03-06"); // 29 days of February, then 6 of March
        assert_eq!(
            schedule(3, ReviewResult::Missed, day("2026-12-31")).due,
            Some(day("2027-01-01"))
        );
    }

    fn puzzle(fen: &str, played: &str) -> NewPersonalPuzzle {
        NewPersonalPuzzle {
            game_id: Some("01938a6b-0000-7000-8000-0000000000c1".into()),
            game_started_at: Some(NOW - 600_000),
            opponent: "Stockfish 19 · Level 3".into(),
            ply: 20,
            fen: fen.into(),
            last_move: Some("g8f6".into()),
            last_move_san: Some("Nf6".into()),
            played: played.into(),
            kind: PuzzleKind::Safe,
            solution: vec!["d1d2".into()],
            accepted: vec!["d1d2".into(), "d1e2".into()],
            evals_json: r#"{"best":{"cp":20}}"#.into(),
            wc_lost: 0.42,
            material_lost: 9,
            theme: "material".into(),
            explanation_key: "betterMove".into(),
            explanation_params_json: r#"{"best":"Qd2"}"#.into(),
            explanation_text: "Qd2 was better.".into(),
            engine: "Stockfish 19".into(),
            depth: 18,
        }
    }

    const FEN: &str = "rnbqkb1r/pppp1ppp/5n2/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 2 3";

    #[test]
    fn a_saved_puzzle_is_due_the_same_day_and_reads_back_whole() {
        let conn = migrated_memory_db();
        let today = day("2026-12-11");
        let report = save(&conn, &[puzzle(FEN, "d1h5")], today, NOW).unwrap();
        assert_eq!(report, SaveReport { added: 1, again: 0 });
        let all = list(&conn).unwrap();
        assert_eq!(all.len(), 1);
        let p = &all[0];
        assert_eq!(uuid::Uuid::parse_str(&p.id).unwrap().get_version_num(), 7);
        assert_eq!(p.fen, FEN);
        assert_eq!(p.kind, PuzzleKind::Safe);
        assert_eq!(p.solution, ["d1d2"]);
        assert_eq!(p.accepted, ["d1d2", "d1e2"]);
        assert_eq!(p.last_move.as_deref(), Some("g8f6"));
        assert_eq!((p.stage, p.learned, p.lapses, p.tries), (0, false, 0, 0));
        assert_eq!(p.due_on.as_deref(), Some("2026-12-11"));
        assert_eq!(p.created_at, NOW);
        assert_eq!(p.reviewed_at, None);
        assert!(!p.game_exists, "no such game was saved here");
        assert_eq!(p.wc_lost, 0.42);
        assert_eq!(due_count(&conn, today).unwrap(), 1);
        assert_eq!(due_count(&conn, day("2026-12-10")).unwrap(), 0);
        let position: String = conn
            .query_row("SELECT position FROM personal_puzzles", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            position,
            "rnbqkb1r/pppp1ppp/5n2/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -"
        );
    }

    #[test]
    fn the_same_mistake_is_kept_once_and_comes_back_when_made_again() {
        let conn = migrated_memory_db();
        save(&conn, &[puzzle(FEN, "d1h5")], day("2026-12-11"), NOW).unwrap();
        let id = list(&conn).unwrap()[0].id.clone();
        record(
            &conn,
            &id,
            ReviewResult::FirstTry,
            5_000,
            day("2026-12-11"),
            NOW,
        )
        .unwrap();
        record(
            &conn,
            &id,
            ReviewResult::FirstTry,
            5_000,
            day("2026-12-12"),
            NOW,
        )
        .unwrap();
        assert_eq!(
            get(&conn, &id).unwrap().due_on.as_deref(),
            Some("2026-12-15")
        );

        // The same move in the same position, at another move number in another game.
        let mut again = puzzle(&FEN.replace(" 2 3", " 0 9"), "d1h5");
        again.game_id = Some("01938a6b-0000-7000-8000-0000000000c2".into());
        let report = save(&conn, &[again], day("2026-12-13"), NOW + 1).unwrap();
        assert_eq!(report, SaveReport { added: 0, again: 1 });
        let all = list(&conn).unwrap();
        assert_eq!(all.len(), 1, "not saved twice");
        assert_eq!(all[0].id, id);
        assert_eq!(all[0].stage, 0, "made again: from the start");
        assert_eq!(all[0].due_on.as_deref(), Some("2026-12-13"));
        assert_eq!(all[0].fen, FEN, "the first game's position is kept");
        assert_eq!(all[0].tries, 2, "its tries are kept");

        // Another move in the same position is another mistake.
        let report = save(&conn, &[puzzle(FEN, "f1c4")], day("2026-12-13"), NOW).unwrap();
        assert_eq!(report, SaveReport { added: 1, again: 0 });
        assert_eq!(list(&conn).unwrap().len(), 2);
    }

    #[test]
    fn a_learned_puzzle_made_again_is_active_again_and_an_overdue_one_keeps_its_day() {
        let conn = migrated_memory_db();
        save(&conn, &[puzzle(FEN, "d1h5")], day("2026-12-01"), NOW).unwrap();
        let id = list(&conn).unwrap()[0].id.clone();
        // Not tried for ten days: still due since the 1st, and stays so.
        save(&conn, &[puzzle(FEN, "d1h5")], day("2026-12-11"), NOW).unwrap();
        assert_eq!(
            get(&conn, &id).unwrap().due_on.as_deref(),
            Some("2026-12-01")
        );

        conn.execute(
            "UPDATE personal_puzzles SET stage = 6, status = 'learned', due_on = NULL",
            [],
        )
        .unwrap();
        save(&conn, &[puzzle(FEN, "d1h5")], day("2026-12-20"), NOW).unwrap();
        let p = get(&conn, &id).unwrap();
        assert_eq!((p.stage, p.learned), (0, false));
        assert_eq!(p.due_on.as_deref(), Some("2026-12-20"));
    }

    #[test]
    fn invalid_puzzles_are_refused_with_a_reason_and_nothing_is_saved() {
        let conn = migrated_memory_db();
        type Breakage = Box<dyn Fn(&mut NewPersonalPuzzle)>;
        let cases: Vec<(&str, Breakage)> = vec![
            (
                "not a UUID",
                Box::new(|p| p.game_id = Some("game-1".into())),
            ),
            ("not a FEN", Box::new(|p| p.fen = "8/8/8 w - - 0 1".into())),
            ("not a FEN", Box::new(|p| p.fen = format!("{FEN} extra"))),
            ("not a FEN", Box::new(|p| p.fen = FEN.replace(" w ", " x "))),
            ("not UCI", Box::new(|p| p.played = "Qh5".into())),
            ("not UCI", Box::new(|p| p.played = "d1h9".into())),
            ("not UCI", Box::new(|p| p.played = "e7e8k".into())),
            (
                "last move",
                Box::new(|p| p.last_move = Some("g8-f6".into())),
            ),
            ("notation", Box::new(|p| p.last_move_san = Some(" ".into()))),
            ("1, 3 or 5 moves", Box::new(|p| p.solution = vec![])),
            (
                "1, 3 or 5 moves",
                Box::new(|p| p.solution = vec!["d1d2".into(), "e8e7".into()]),
            ),
            ("must be UCI", Box::new(|p| p.accepted.push("x".into()))),
            (
                "include the solution",
                Box::new(|p| p.accepted = vec!["d1e2".into()]),
            ),
            (
                "cannot be an answer",
                Box::new(|p| p.accepted.push("d1h5".into())),
            ),
            ("0-1", Box::new(|p| p.wc_lost = 1.5)),
            ("0-1", Box::new(|p| p.wc_lost = f64::NAN)),
            ("material", Box::new(|p| p.material_lost = 100)),
            ("evals", Box::new(|p| p.evals_json = "[1]".into())),
            (
                "params",
                Box::new(|p| p.explanation_params_json = "{".into()),
            ),
            ("theme", Box::new(|p| p.theme = "two words".into())),
            (
                "explanation key",
                Box::new(|p| p.explanation_key = "".into()),
            ),
            ("1-500", Box::new(|p| p.explanation_text = "x".repeat(501))),
            ("1-200", Box::new(|p| p.opponent = "".into())),
            ("depth", Box::new(|p| p.depth = 0)),
        ];
        for (expected, change) in cases {
            let mut p = puzzle(FEN, "d1h5");
            change(&mut p);
            // A valid puzzle first: one bad puzzle saves none of the batch.
            let err = save(&conn, &[puzzle(FEN, "f1c4"), p], day("2026-12-11"), NOW).unwrap_err();
            assert!(
                matches!(err, AppError::InvalidInput(_)),
                "{expected}: {err}"
            );
            assert!(err.to_string().contains(expected), "{expected}: {err}");
        }
        for batch in [vec![], vec![puzzle(FEN, "d1h5"); 11]] {
            assert!(save(&conn, &batch, day("2026-12-11"), NOW).is_err());
        }
        assert_eq!(list(&conn).unwrap(), []);
    }

    #[test]
    fn tries_are_recorded_and_scheduled_until_the_puzzle_is_learned() {
        let conn = migrated_memory_db();
        save(&conn, &[puzzle(FEN, "d1h5")], day("2026-12-11"), NOW).unwrap();
        let id = list(&conn).unwrap()[0].id.clone();
        // Missed on the day it was made; with a hint the next day; then solved every time it is due.
        let steps = [
            ("2026-12-11", ReviewResult::Missed, 0, Some("2026-12-12")),
            ("2026-12-12", ReviewResult::WithHint, 0, Some("2026-12-13")),
            ("2026-12-13", ReviewResult::FirstTry, 1, Some("2026-12-14")),
            ("2026-12-14", ReviewResult::FirstTry, 2, Some("2026-12-17")),
            ("2026-12-17", ReviewResult::FirstTry, 3, Some("2026-12-24")),
            ("2026-12-24", ReviewResult::FirstTry, 4, Some("2027-01-09")),
            ("2027-01-09", ReviewResult::FirstTry, 5, Some("2027-02-13")),
            ("2027-02-13", ReviewResult::FirstTry, LEARNED_STAGE, None),
        ];
        for (i, (today, result, stage, due)) in steps.into_iter().enumerate() {
            let p = record(&conn, &id, result, 1_000, day(today), NOW + i as i64).unwrap();
            assert_eq!((p.stage, p.due_on.as_deref()), (stage, due), "{today}");
            assert_eq!(p.reviewed_at, Some(NOW + i as i64));
            assert_eq!(p.tries, i as u32 + 1);
        }
        let p = get(&conn, &id).unwrap();
        assert!(p.learned);
        assert_eq!(p.lapses, 1);
        let rows: Vec<(String, String, u8, u8)> = conn
            .prepare("SELECT reviewed_on, result, stage_before, stage_after FROM personal_puzzle_reviews ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(rows[0], ("2026-12-11".into(), "missed".into(), 0, 0));
        assert_eq!(rows[1], ("2026-12-12".into(), "with_hint".into(), 0, 0));
        assert_eq!(rows[7], ("2027-02-13".into(), "first_try".into(), 5, 6));
        // Learned: no more tries to record; it is listed after the active ones.
        assert!(
            record(
                &conn,
                &id,
                ReviewResult::FirstTry,
                1,
                day("2027-03-01"),
                NOW
            )
            .is_err()
        );
        save(&conn, &[puzzle(FEN, "f1c4")], day("2027-03-01"), NOW).unwrap();
        let order: Vec<bool> = list(&conn).unwrap().iter().map(|p| p.learned).collect();
        assert_eq!(order, [false, true]);
        assert_eq!(due_count(&conn, day("2027-03-01")).unwrap(), 1);
    }

    #[test]
    fn a_puzzle_not_due_yet_cannot_be_recorded_and_unknown_ones_are_not_found() {
        let conn = migrated_memory_db();
        save(&conn, &[puzzle(FEN, "d1h5")], day("2026-12-11"), NOW).unwrap();
        let id = list(&conn).unwrap()[0].id.clone();
        record(
            &conn,
            &id,
            ReviewResult::FirstTry,
            1,
            day("2026-12-11"),
            NOW,
        )
        .unwrap();
        // Due tomorrow: a second try today changes nothing.
        let err = record(
            &conn,
            &id,
            ReviewResult::FirstTry,
            1,
            day("2026-12-11"),
            NOW,
        )
        .unwrap_err();
        assert!(
            err.to_string().contains("not due until 2026-12-12"),
            "{err}"
        );
        assert_eq!(get(&conn, &id).unwrap().stage, 1);
        // Overdue counts as due.
        assert_eq!(due_count(&conn, day("2026-12-20")).unwrap(), 1);
        assert_eq!(
            record(
                &conn,
                &id,
                ReviewResult::FirstTry,
                1,
                day("2026-12-20"),
                NOW
            )
            .unwrap()
            .due_on
            .as_deref(),
            Some("2026-12-23")
        );
        assert!(matches!(
            record(
                &conn,
                "nope",
                ReviewResult::Missed,
                1,
                day("2026-12-20"),
                NOW
            ),
            Err(AppError::NotFound(_))
        ));
        assert!(matches!(
            record(
                &conn,
                &id,
                ReviewResult::Missed,
                MAX_TRY_MS + 1,
                day("2026-12-30"),
                NOW
            ),
            Err(AppError::InvalidInput(_))
        ));
        assert!(matches!(get(&conn, "nope"), Err(AppError::NotFound(_))));
    }

    #[test]
    fn puzzles_outlive_their_game_deleted_by_hand_or_by_retention() {
        let conn = migrated_memory_db();
        let game = games::GameInput {
            id: None,
            status: "finished".into(),
            mode: "vs_engine".into(),
            white: "You".into(),
            black: "Stockfish 19 · Level 3".into(),
            engine_setup_json: None,
            start_fen: None,
            pgn: "1. e4 e5 2. Qh5 Nf6 0-1".into(),
            result: "0-1".into(),
            termination: None,
            ply_count: 4,
        };
        let first = games::save(&conn, &game, NOW).unwrap();
        let old = games::save(&conn, &game, NOW - 3 * 366 * 24 * 60 * 60 * 1000).unwrap();
        let mut a = puzzle(FEN, "d1h5");
        a.game_id = Some(first.clone());
        let mut b = puzzle(FEN, "f1c4");
        b.game_id = Some(old.clone());
        save(&conn, &[a, b], day("2026-12-11"), NOW).unwrap();
        assert!(list(&conn).unwrap().iter().all(|p| p.game_exists));

        assert!(games::delete(&conn, &first).unwrap());
        crate::db::settings::set(&conn, games::KEEP_YEARS_SETTING, "2", NOW).unwrap();
        assert_eq!(games::apply_retention(&conn, NOW).unwrap(), 1);
        assert_eq!(games::count(&conn).unwrap(), 0);

        let all = list(&conn).unwrap();
        assert_eq!(all.len(), 2, "both puzzles are kept");
        for p in &all {
            assert!(!p.game_exists);
            assert!(p.game_id.is_some(), "where it came from is remembered");
            assert_eq!(p.opponent, "Stockfish 19 · Level 3");
            assert_eq!(p.fen, FEN);
        }
        crate::db::foreign_key_check(&conn).unwrap();
    }

    #[test]
    fn deleting_a_puzzle_deletes_its_tries() {
        let conn = migrated_memory_db();
        save(&conn, &[puzzle(FEN, "d1h5")], day("2026-12-11"), NOW).unwrap();
        let id = list(&conn).unwrap()[0].id.clone();
        record(&conn, &id, ReviewResult::Missed, 1, day("2026-12-11"), NOW).unwrap();
        assert!(delete(&conn, &id).unwrap());
        assert!(!delete(&conn, &id).unwrap());
        let tries: u32 = conn
            .query_row("SELECT COUNT(*) FROM personal_puzzle_reviews", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(tries, 0);
    }

    #[test]
    fn puzzles_saved_by_schema_v4_are_listed() {
        // The upgrade fixture holds puzzles written by the first schema that had them.
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/db/v4.db");
        let conn = Connection::open(path).unwrap();
        let all = list(&conn).unwrap();
        let ids: Vec<&str> = all.iter().map(|p| &p.id[p.id.len() - 2..]).collect();
        assert_eq!(
            ids,
            ["d2", "d1", "d3"],
            "due first (11 Dec, then 18 Dec), learned last"
        );
        assert!(!all[0].game_exists, "its game is not in the fixture");
        assert!(all[1].game_exists, "its game is");
        assert_eq!(all[0].kind, PuzzleKind::Win);
        assert_eq!(all[1].accepted, ["d4e5", "c4d5", "g1f3"]);
        assert_eq!((all[1].tries, all[1].lapses), (3, 1));
        assert!(all[2].learned);
        assert_eq!(all[2].due_on, None);
        assert_eq!(due_count(&conn, day("2026-12-11")).unwrap(), 1);
        assert_eq!(due_count(&conn, day("2026-12-18")).unwrap(), 2);
    }

    #[test]
    fn the_table_itself_refuses_inconsistent_rows() {
        // The checks in the migration, independent of this module's own validation.
        let conn = migrated_memory_db();
        save(&conn, &[puzzle(FEN, "d1h5")], day("2026-12-11"), NOW).unwrap();
        for bad in [
            "UPDATE personal_puzzles SET status = 'learned'", // learned but still due
            "UPDATE personal_puzzles SET due_on = NULL",      // not learned, never due
            "UPDATE personal_puzzles SET due_on = '2026-02-30'", // no such day
            "UPDATE personal_puzzles SET due_on = 'soon'",
            "UPDATE personal_puzzles SET kind = 'mate'",
            "UPDATE personal_puzzles SET solution = '\"e2e4\"'", // not a list
            "UPDATE personal_puzzles SET stage = 7",
            "UPDATE personal_puzzles SET wc_lost = 2",
            "INSERT INTO personal_puzzle_reviews (puzzle_id, reviewed_at, reviewed_on, result, time_ms, stage_before, stage_after) VALUES ('nope', 1, '2026-12-11', 'missed', 1, 0, 0)",
        ] {
            assert!(conn.execute(bad, []).is_err(), "{bad}");
        }
    }
}

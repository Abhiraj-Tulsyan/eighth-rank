//! Your progress with puzzles (the puzzles themselves are in `crate::puzzles`).

use std::collections::HashSet;

use rusqlite::{Connection, params};
use serde::Serialize;

use crate::error::AppResult;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PuzzleProgress {
    pub puzzle_id: String,
    pub solved: bool,
    pub attempts: i64,
    pub first_tried_at: i64,
    pub last_tried_at: i64,
}

/// Records one go at a puzzle. Once solved it stays solved, until progress is forgotten.
pub fn record(
    conn: &Connection,
    puzzle_id: &str,
    solved: bool,
    now_ms: i64,
) -> AppResult<PuzzleProgress> {
    conn.execute(
        "INSERT INTO puzzle_progress (puzzle_id, solved, attempts, first_tried_at, last_tried_at)
         VALUES (?1, ?2, 1, ?3, ?3)
         ON CONFLICT (puzzle_id) DO UPDATE SET
           solved = MAX(solved, excluded.solved),
           attempts = attempts + 1,
           last_tried_at = excluded.last_tried_at",
        params![puzzle_id, i64::from(solved), now_ms],
    )?;
    conn.query_row(
        "SELECT puzzle_id, solved, attempts, first_tried_at, last_tried_at FROM puzzle_progress WHERE puzzle_id = ?1",
        [puzzle_id],
        |r| {
            Ok(PuzzleProgress {
                puzzle_id: r.get(0)?,
                solved: r.get::<_, i64>(1)? == 1,
                attempts: r.get(2)?,
                first_tried_at: r.get(3)?,
                last_tried_at: r.get(4)?,
            })
        },
    )
    .map_err(Into::into)
}

/// The ids among `ids` that are solved.
pub fn solved_among(conn: &Connection, ids: &[String]) -> AppResult<HashSet<String>> {
    let mut stmt =
        conn.prepare_cached("SELECT 1 FROM puzzle_progress WHERE puzzle_id = ?1 AND solved = 1")?;
    let mut solved = HashSet::new();
    for id in ids {
        if stmt.exists([id])? {
            solved.insert(id.clone());
        }
    }
    Ok(solved)
}

/// Every solved puzzle's id.
pub fn solved_ids(conn: &Connection) -> AppResult<Vec<String>> {
    let mut stmt =
        conn.prepare("SELECT puzzle_id FROM puzzle_progress WHERE solved = 1 ORDER BY puzzle_id")?;
    let ids = stmt
        .query_map([], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    Ok(ids)
}

/// Forgets one puzzle: it counts as new again, so it can come back later. True if it was known.
pub fn forget(conn: &Connection, puzzle_id: &str) -> AppResult<bool> {
    Ok(conn.execute(
        "DELETE FROM puzzle_progress WHERE puzzle_id = ?1",
        [puzzle_id],
    )? > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::{NOW, migrated_memory_db};

    #[test]
    fn records_attempts_and_keeps_a_puzzle_solved() {
        let conn = migrated_memory_db();
        let first = record(&conn, "00008", false, NOW).unwrap();
        assert_eq!(
            (first.solved, first.attempts, first.first_tried_at),
            (false, 1, NOW)
        );
        let second = record(&conn, "00008", true, NOW + 5).unwrap();
        assert_eq!(
            (second.solved, second.attempts, second.last_tried_at),
            (true, 2, NOW + 5)
        );
        let third = record(&conn, "00008", false, NOW + 9).unwrap(); // a later miss
        assert_eq!(
            (third.solved, third.attempts, third.first_tried_at),
            (true, 3, NOW)
        );
    }

    #[test]
    fn tells_which_puzzles_are_solved_and_forgets_one_at_a_time() {
        let conn = migrated_memory_db();
        record(&conn, "a", true, NOW).unwrap();
        record(&conn, "b", false, NOW).unwrap();
        record(&conn, "c", true, NOW).unwrap();
        let ids = ["a", "b", "x"].map(String::from);
        assert_eq!(
            solved_among(&conn, &ids).unwrap(),
            HashSet::from(["a".to_string()])
        );
        assert_eq!(solved_ids(&conn).unwrap(), ["a", "c"]);
        assert!(forget(&conn, "a").unwrap());
        assert!(!forget(&conn, "a").unwrap()); // already forgotten
        assert_eq!(solved_ids(&conn).unwrap(), ["c"]); // only that one
    }
}

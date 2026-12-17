//! "Create your own puzzle" (migration 0005; the format is in
//! docs/database.md, "Puzzles you make"): a position you set up, the solution
//! you played on it (your moves and the replies), a name and an optional note.
//!
//! Live sessions will load and send puzzles in this format, so it holds only
//! the puzzle itself. As for every other position the app keeps (games, the
//! puzzles from your mistakes), Rust checks only the shape of a puzzle, when
//! it is written and again when it is read: a FEN's six fields, a line of 1 to
//! 59 UCI moves ending with the solver's. The rules of chess are chessops',
//! the app's one chess library: the frontend checks a puzzle by them before
//! saving it, and a stored one before playing or editing it
//! (src/features/customPuzzles/puzzleFormat.ts, `puzzleProblem` and
//! `storedProblem`). Names need not be unique.

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::my_puzzles::{is_uci, position_of};
use crate::error::{AppError, AppResult};

/// The puzzle format this version writes, and the newest it reads.
pub const FORMAT: u32 = 1;
/// The solution format (`"v"` in the solution) this version writes, and the newest it reads.
pub const SOLUTION_VERSION: u32 = 1;
/// A name is 1 to 60 characters (after trimming spaces).
pub const MAX_NAME_CHARS: usize = 60;
/// A note is at most 200 characters.
pub const MAX_NOTE_CHARS: usize = 200;
/// At most 30 moves of the solver's, with the 29 replies between them.
pub const MAX_SOLUTION_PLIES: usize = 59;

/// The side that solves the puzzle: the side to move in its position.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    White,
    Black,
}

impl Side {
    fn as_str(self) -> &'static str {
        match self {
            Side::White => "white",
            Side::Black => "black",
        }
    }
}

/// A puzzle's solution as it is stored: `{"v": 1, "line": ["h5f7"]}`. A later
/// version may add to the object (other moves that also count, say) without a
/// migration; `line` always stays the main line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct PuzzleSolution {
    /// The solution's format: 1.
    pub v: u32,
    /// UCI moves: the solver's, the reply, the solver's… (it ends with the solver's).
    pub line: Vec<String>,
}

/// A puzzle as the editor sends it, to create or to replace one.
#[derive(Debug, Clone, PartialEq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CustomPuzzleInput {
    /// "Back-rank mate in two".
    pub name: String,
    /// Shown with the puzzle (a hint, where it comes from); none when empty.
    pub note: Option<String>,
    /// The start position, the side to solve to move.
    pub fen: String,
    pub solution: PuzzleSolution,
}

/// A stored puzzle.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CustomPuzzle {
    pub id: String,
    /// The puzzle format it was written in (1).
    pub format: u32,
    pub name: String,
    pub note: Option<String>,
    pub fen: String,
    pub side: Side,
    pub solution: PuzzleSolution,
    pub created_at: i64,
    pub updated_at: i64,
    /// Why this version cannot use the puzzle (made by a newer version, or
    /// damaged), in plain words; none when it can.
    pub problem: Option<String>,
}

fn invalid(msg: impl Into<String>) -> AppError {
    AppError::InvalidInput(msg.into())
}

/// Checks a puzzle's shape, not its chess: the FEN has a FEN's shape (six
/// fields, eight ranks, `w` or `b` to move, numeric move counts, at most 100
/// bytes: `my_puzzles::position_of`) and `line` is 1 to 59 moves in UCI
/// notation, an odd number, so it ends with a move of the side to solve.
/// Returns that side (the FEN's side to move), or why not. Whether the
/// position and the moves are legal is chessops' to say, in the frontend.
fn check_shape(fen: &str, line: &[String]) -> Result<Side, String> {
    if position_of(fen).is_none() {
        return Err(format!("not a FEN: {fen:?}"));
    }
    let side = if fen.split(' ').nth(1) == Some("b") {
        Side::Black
    } else {
        Side::White
    };
    if line.is_empty() || line.len() > MAX_SOLUTION_PLIES || line.len().is_multiple_of(2) {
        return Err(format!(
            "a solution has 1 to {MAX_SOLUTION_PLIES} moves and ends with the solver's move"
        ));
    }
    if let Some((ply, text)) = line.iter().enumerate().find(|(_, m)| !is_uci(m)) {
        return Err(format!(
            "move {} of the solution ({text:?}) is not a move in UCI notation",
            ply + 1
        ));
    }
    Ok(side)
}

/// What is stored: the name and note trimmed (an empty note is none), the solution as JSON.
struct Clean {
    name: String,
    note: Option<String>,
    side: Side,
    solution: String,
}

fn validate(p: &CustomPuzzleInput) -> AppResult<Clean> {
    let name = p.name.trim();
    let chars = name.chars().count();
    if chars == 0 || chars > MAX_NAME_CHARS {
        return Err(invalid(format!(
            "a puzzle's name is 1-{MAX_NAME_CHARS} characters"
        )));
    }
    if name.chars().any(char::is_control) {
        return Err(invalid("a puzzle's name is one line of text"));
    }
    let note = p.note.as_deref().map(str::trim).filter(|n| !n.is_empty());
    if note.is_some_and(|n| n.chars().count() > MAX_NOTE_CHARS) {
        return Err(invalid(format!(
            "a note is at most {MAX_NOTE_CHARS} characters"
        )));
    }
    if p.solution.v != SOLUTION_VERSION {
        return Err(invalid(format!(
            "this version writes solutions of format {SOLUTION_VERSION}, not {}",
            p.solution.v
        )));
    }
    let side = check_shape(&p.fen, &p.solution.line).map_err(invalid)?;
    Ok(Clean {
        name: name.to_owned(),
        note: note.map(str::to_owned),
        side,
        solution: serde_json::to_string(&p.solution).expect("strings serialize"),
    })
}

const SELECT: &str = "SELECT id, format, name, note, fen, side, solution, created_at, updated_at FROM custom_puzzles";

/// A row as it is read. A puzzle this version cannot use (written by a newer
/// one, or damaged) still comes back, with its `problem`: it can be deleted.
fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<CustomPuzzle> {
    let format: u32 = r.get(1)?;
    let fen: String = r.get(4)?;
    let side_text: String = r.get(5)?;
    let side = if side_text == "black" {
        Side::Black
    } else {
        Side::White
    };
    let stored: String = r.get(6)?;
    let parsed = serde_json::from_str::<PuzzleSolution>(&stored);
    let problem = match &parsed {
        Err(_) => Some("Its solution cannot be read.".to_owned()),
        Ok(s) if format > FORMAT || s.v > SOLUTION_VERSION => {
            Some("It was made with a newer version of 8th Rank.".to_owned())
        }
        Ok(s) => check_shape(&fen, &s.line)
            .err()
            .map(|why| format!("It is damaged: {why}.")),
    };
    Ok(CustomPuzzle {
        id: r.get(0)?,
        format,
        name: r.get(2)?,
        note: r.get(3)?,
        fen,
        side,
        solution: parsed.unwrap_or(PuzzleSolution {
            v: SOLUTION_VERSION,
            line: Vec::new(),
        }),
        created_at: r.get(7)?,
        updated_at: r.get(8)?,
        problem,
    })
}

/// Saves a new puzzle and returns it with its id.
pub fn create(
    conn: &Connection,
    input: &CustomPuzzleInput,
    now_ms: i64,
) -> AppResult<CustomPuzzle> {
    let clean = validate(input)?;
    let id = uuid::Uuid::now_v7().to_string();
    conn.execute(
        "INSERT INTO custom_puzzles (id, format, name, note, fen, side, solution, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
        params![
            id,
            FORMAT,
            clean.name,
            clean.note,
            input.fen,
            clean.side.as_str(),
            clean.solution,
            now_ms
        ],
    )?;
    get(conn, &id)
}

/// Replaces a puzzle's name, note, position and solution; it keeps its id and
/// when it was made.
pub fn update(
    conn: &Connection,
    id: &str,
    input: &CustomPuzzleInput,
    now_ms: i64,
) -> AppResult<CustomPuzzle> {
    let clean = validate(input)?;
    // A clock set back never makes a puzzle changed before it was made.
    let changed = conn.execute(
        "UPDATE custom_puzzles
         SET format = ?2, name = ?3, note = ?4, fen = ?5, side = ?6, solution = ?7,
             updated_at = max(?8, created_at)
         WHERE id = ?1",
        params![
            id,
            FORMAT,
            clean.name,
            clean.note,
            input.fen,
            clean.side.as_str(),
            clean.solution,
            now_ms
        ],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("puzzle {id}")));
    }
    get(conn, id)
}

/// Every puzzle you made, the newest first.
pub fn list(conn: &Connection) -> AppResult<Vec<CustomPuzzle>> {
    let mut stmt = conn.prepare(&format!("{SELECT} ORDER BY created_at DESC, id DESC"))?;
    let rows = stmt.query_map([], row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn get(conn: &Connection, id: &str) -> AppResult<CustomPuzzle> {
    conn.query_row(&format!("{SELECT} WHERE id = ?1"), [id], row)
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("puzzle {id}")))
}

/// Deletes a puzzle. False if there was none.
pub fn delete(conn: &Connection, id: &str) -> AppResult<bool> {
    Ok(conn.execute("DELETE FROM custom_puzzles WHERE id = ?1", [id])? > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::{NOW, migrated_memory_db};

    /// 1.e4 e5 2.Bc4 Nc6 3.Qh5 Nf6: White's queen and bishop aim at f7, and 4.Qxf7 is mate.
    const FEN: &str = "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4";

    fn line(moves: &[&str]) -> PuzzleSolution {
        PuzzleSolution {
            v: 1,
            line: moves.iter().map(|m| (*m).to_owned()).collect(),
        }
    }

    fn input(name: &str, moves: &[&str]) -> CustomPuzzleInput {
        CustomPuzzleInput {
            name: name.into(),
            note: Some("Scholar's mate".into()),
            fen: FEN.into(),
            solution: line(moves),
        }
    }

    fn at(fen: &str, moves: &[&str]) -> CustomPuzzleInput {
        CustomPuzzleInput {
            fen: fen.into(),
            ..input("A puzzle", moves)
        }
    }

    #[test]
    fn a_puzzle_is_saved_and_read_back_whole() {
        let conn = migrated_memory_db();
        let made = create(&conn, &input("  Mate on f7  ", &["h5f7"]), NOW).unwrap();
        assert_eq!(
            made.name, "Mate on f7",
            "spaces around the name are trimmed"
        );
        assert_eq!(made.format, FORMAT);
        assert_eq!(made.fen, FEN);
        assert_eq!(made.side, Side::White);
        assert_eq!(made.solution, line(&["h5f7"]));
        assert_eq!(made.note.as_deref(), Some("Scholar's mate"));
        assert_eq!((made.created_at, made.updated_at), (NOW, NOW));
        assert_eq!(made.problem, None);
        assert_eq!(
            uuid::Uuid::parse_str(&made.id).unwrap().get_version_num(),
            7,
            "ids are UUID v7, as games'"
        );
        assert_eq!(get(&conn, &made.id).unwrap(), made);
        assert_eq!(list(&conn).unwrap(), std::slice::from_ref(&made));
        // Stored exactly as docs/database.md describes it.
        let (stored, side): (String, String) = conn
            .query_row(
                "SELECT solution, side FROM custom_puzzles WHERE id = ?1",
                [&made.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(stored, r#"{"v":1,"line":["h5f7"]}"#);
        assert_eq!(side, "white");
    }

    #[test]
    fn the_side_to_solve_is_the_side_to_move() {
        let conn = migrated_memory_db();
        // Black mates on the back rank: 1…Rd1#.
        let black = create(
            &conn,
            &at("3r2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 30", &["d8d1"]),
            NOW,
        )
        .unwrap();
        assert_eq!(black.side, Side::Black);
    }

    #[test]
    fn names_may_repeat_and_the_newest_comes_first() {
        let conn = migrated_memory_db();
        let first = create(&conn, &input("Mate", &["h5f7"]), NOW).unwrap();
        let second = create(&conn, &input("Mate", &["h5f7"]), NOW + 1).unwrap();
        let third = create(&conn, &input("Another", &["h5f7"]), NOW + 2).unwrap();
        let ids: Vec<String> = list(&conn).unwrap().into_iter().map(|p| p.id).collect();
        assert_eq!(ids, [third.id, second.id, first.id]);
    }

    #[test]
    fn an_empty_note_is_no_note() {
        let conn = migrated_memory_db();
        for note in [None, Some(String::new()), Some("   ".into())] {
            let made = create(
                &conn,
                &CustomPuzzleInput {
                    note,
                    ..input("Mate", &["h5f7"])
                },
                NOW,
            )
            .unwrap();
            assert_eq!(made.note, None);
        }
    }

    #[test]
    fn editing_replaces_everything_but_the_id_and_when_it_was_made() {
        let conn = migrated_memory_db();
        let made = create(&conn, &input("Mate", &["h5f7"]), NOW).unwrap();
        let edited = update(
            &conn,
            &made.id,
            &CustomPuzzleInput {
                name: "Back rank".into(),
                note: None,
                fen: "3r2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 30".into(),
                solution: line(&["d8d1"]),
            },
            NOW + 5_000,
        )
        .unwrap();
        assert_eq!(edited.id, made.id);
        assert_eq!(edited.name, "Back rank");
        assert_eq!(edited.fen, "3r2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 30");
        assert_eq!(
            edited.side,
            Side::Black,
            "the side follows the new position"
        );
        assert_eq!(edited.solution, line(&["d8d1"]));
        assert_eq!(edited.note, None);
        assert_eq!((edited.created_at, edited.updated_at), (NOW, NOW + 5_000));
        // A clock set back: never changed before it was made.
        let back = update(&conn, &made.id, &input("Mate", &["h5f7"]), NOW - 60_000).unwrap();
        assert_eq!(back.updated_at, NOW);
        assert_eq!(list(&conn).unwrap().len(), 1);
    }

    #[test]
    fn a_missing_puzzle_is_not_found_and_deleting_says_whether_there_was_one() {
        let conn = migrated_memory_db();
        assert!(matches!(
            update(&conn, "nope", &input("Mate", &["h5f7"]), NOW),
            Err(AppError::NotFound(_))
        ));
        assert!(matches!(get(&conn, "nope"), Err(AppError::NotFound(_))));
        let made = create(&conn, &input("Mate", &["h5f7"]), NOW).unwrap();
        assert!(delete(&conn, &made.id).unwrap());
        assert!(!delete(&conn, &made.id).unwrap());
        assert_eq!(list(&conn).unwrap(), []);
    }

    fn moves(list: &[&str]) -> Vec<String> {
        list.iter().map(|m| (*m).to_owned()).collect()
    }

    /// Rust checks the shape; the rules of chess are chessops' (puzzleFormat.test.ts).
    #[test]
    fn the_shape_of_a_puzzle_is_checked_here_and_its_chess_by_the_frontend() {
        // Well formed: the side to solve is the FEN's side to move; promotions are written e7e8q.
        let kept: [(&str, &[&str], Side); 3] = [
            (FEN, &["h5f7"], Side::White),
            (
                "3r2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 30",
                &["d8d1"],
                Side::Black,
            ),
            (
                "8/4P1k1/8/8/8/8/6K1/8 w - - 0 60",
                &["e7e8q", "g7f6", "e8e5"],
                Side::White,
            ),
        ];
        for (fen, line, side) in kept {
            assert_eq!(check_shape(fen, &moves(line)), Ok(side), "{fen} {line:?}");
        }
        // Not the rules of chess: a move the pawn on h7 blocks (FIDE 3.3), or a board
        // without kings (2.2), has the right shape. The frontend refuses both.
        assert_eq!(check_shape(FEN, &moves(&["h5h8"])), Ok(Side::White));
        assert_eq!(
            check_shape("8/8/8/8/8/8/8/8 w - - 0 1", &moves(&["e2e4"])),
            Ok(Side::White)
        );

        let refused: [(&str, &[&str], &str); 16] = [
            ("not a fen", &["h5f7"], "not a FEN"),
            // Five fields, seven ranks, nobody to move, move counts that are not numbers,
            // two spaces, longer than 100 bytes.
            (
                "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4",
                &["h5f7"],
                "not a FEN",
            ),
            ("8/8/8/8/8/8/4K2k w - - 0 1", &["e1e2"], "not a FEN"),
            ("8/8/8/8/8/8/8/4K2k x - - 0 1", &["e1e2"], "not a FEN"),
            ("8/8/8/8/8/8/8/4K2k w - - x 1", &["e1e2"], "not a FEN"),
            ("8/8/8/8/8/8/8/4K2k w - - 0 -1", &["e1e2"], "not a FEN"),
            ("8/8/8/8/8/8/8/4K2k w  - - 0 1", &["e1e2"], "not a FEN"),
            (
                "8/8/8/8/8/8/8/4K2k w - - 0 00000000000000000000000000000000000000000000000000000000000000000000000000001",
                &["e1e2"],
                "not a FEN",
            ),
            // A solution has a move, and ends with the solver's.
            (FEN, &[], "1 to 59 moves"),
            (FEN, &["c4f7", "e8f7"], "ends with the solver's move"),
            // UCI: from and to squares of a1-h8, a promotion to q, r, b or n.
            (FEN, &["Qxf7#"], "move 1"),
            (FEN, &["h5h9"], "move 1"),
            (FEN, &["e7e8k"], "move 1"),
            (FEN, &["h5f7 "], "move 1"),
            (FEN, &["H5F7"], "move 1"),
            (FEN, &["h5f7", "e8-e7", "c4f7"], "move 2"),
        ];
        for (fen, line, why) in refused {
            let err = check_shape(fen, &moves(line)).unwrap_err();
            assert!(err.contains(why), "{fen} {line:?}: {err}");
        }

        // 1 to 59 moves (30 of the solver's, 29 replies).
        let long: Vec<String> = ["g1f3", "g8f6", "f3g1", "f6g8"]
            .iter()
            .cycle()
            .take(MAX_SOLUTION_PLIES + 2)
            .map(|m| (*m).to_owned())
            .collect();
        let start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        assert_eq!(
            check_shape(start, &long[..MAX_SOLUTION_PLIES]),
            Ok(Side::White)
        );
        assert!(
            check_shape(start, &long[..MAX_SOLUTION_PLIES + 1])
                .unwrap_err()
                .contains("ends with the solver's move")
        );
        assert!(
            check_shape(start, &long)
                .unwrap_err()
                .contains("1 to 59 moves")
        );
    }

    #[test]
    fn invalid_puzzles_are_refused_with_a_reason_and_nothing_is_saved() {
        let conn = migrated_memory_db();
        let long_name = "x".repeat(MAX_NAME_CHARS + 1);
        let long_note = "y".repeat(MAX_NOTE_CHARS + 1);
        let cases: Vec<(CustomPuzzleInput, &str)> = vec![
            (input("", &["h5f7"]), "name"),
            (input("   ", &["h5f7"]), "name"),
            (input(&long_name, &["h5f7"]), "name"),
            (input("two\nlines", &["h5f7"]), "one line"),
            (
                CustomPuzzleInput {
                    note: Some(long_note),
                    ..input("Mate", &["h5f7"])
                },
                "note",
            ),
            (at("not a fen", &["h5f7"]), "FEN"),
            (at("8/8/8/8/8/8/8/4K2k b - - 0", &["h5f7"]), "FEN"),
            (input("Mate", &[]), "solution"),
            (
                input("Mate", &["c4f7", "e8f7"]),
                "ends with the solver's move",
            ),
            (input("Mate", &["h5h9"]), "UCI"),
            (
                CustomPuzzleInput {
                    solution: PuzzleSolution {
                        v: 2,
                        line: vec!["h5f7".into()],
                    },
                    ..input("Mate", &["h5f7"])
                },
                "format",
            ),
        ];
        for (bad, reason) in cases {
            let err = create(&conn, &bad, NOW).unwrap_err();
            assert!(
                matches!(&err, AppError::InvalidInput(msg) if msg.contains(reason)),
                "{bad:?}: {err}"
            );
        }
        assert_eq!(list(&conn).unwrap(), []);
        // The longest name and note are fine.
        let made = create(
            &conn,
            &CustomPuzzleInput {
                name: "名".repeat(MAX_NAME_CHARS),
                note: Some("ü".repeat(MAX_NOTE_CHARS)),
                ..input("Mate", &["h5f7"])
            },
            NOW,
        )
        .unwrap();
        assert_eq!(made.name.chars().count(), MAX_NAME_CHARS);
        // An edit is checked the same way and changes nothing when refused.
        assert!(update(&conn, &made.id, &input("", &["h5f7"]), NOW).is_err());
        assert!(update(&conn, &made.id, &input("Mate", &["h5h9"]), NOW).is_err());
        assert_eq!(get(&conn, &made.id).unwrap(), made);
    }

    #[test]
    fn puzzles_this_version_cannot_use_are_read_with_the_reason() {
        let conn = migrated_memory_db();
        let made = create(&conn, &input("Mate", &["h5f7"]), NOW).unwrap();
        let problem = |sql: &str| {
            conn.execute(sql, [&made.id]).unwrap();
            get(&conn, &made.id).unwrap().problem
        };
        // A newer version added alternatives: the line is still read; the puzzle is not used here.
        let newer = problem(
            r#"UPDATE custom_puzzles SET solution = '{"v":2,"line":["h5f7"],"also":[["c4f7"]]}' WHERE id = ?1"#,
        );
        assert_eq!(
            newer.as_deref(),
            Some("It was made with a newer version of 8th Rank.")
        );
        assert_eq!(get(&conn, &made.id).unwrap().solution.line, ["h5f7"]);
        let newer_format = problem(
            r#"UPDATE custom_puzzles SET solution = '{"v":1,"line":["h5f7"]}', format = 2 WHERE id = ?1"#,
        );
        assert_eq!(
            newer_format.as_deref(),
            Some("It was made with a newer version of 8th Rank.")
        );
        // Damaged by hand: a move that is not UCI, a line ending with the reply, a FEN
        // that is not one, or a line that is not text.
        let not_uci = problem(
            r#"UPDATE custom_puzzles SET format = 1, solution = '{"v":1,"line":["h5h9"]}' WHERE id = ?1"#,
        );
        assert_eq!(
            not_uci.as_deref(),
            Some(
                r#"It is damaged: move 1 of the solution ("h5h9") is not a move in UCI notation."#
            )
        );
        let even = problem(
            r#"UPDATE custom_puzzles SET solution = '{"v":1,"line":["c4f7","e8f7"]}' WHERE id = ?1"#,
        );
        assert_eq!(
            even.as_deref(),
            Some("It is damaged: a solution has 1 to 59 moves and ends with the solver's move.")
        );
        let no_fen = problem(
            r#"UPDATE custom_puzzles SET solution = '{"v":1,"line":["h5f7"]}', fen = 'nonsense w' WHERE id = ?1"#,
        );
        assert_eq!(
            no_fen.as_deref(),
            Some(r#"It is damaged: not a FEN: "nonsense w"."#)
        );
        let unreadable =
            problem(r#"UPDATE custom_puzzles SET solution = '{"v":1,"line":[1,2]}' WHERE id = ?1"#);
        assert_eq!(unreadable.as_deref(), Some("Its solution cannot be read."));
        // Well formed but against the rules (the pawn on h7 blocks the queen): read without a
        // problem here; the frontend's check by the rules (chessops) refuses to play it.
        let illegal = problem(&format!(
            r#"UPDATE custom_puzzles SET fen = '{FEN}', solution = '{{"v":1,"line":["h5h8"]}}' WHERE id = ?1"#
        ));
        assert_eq!(illegal, None);
        // Still listed, so it can be deleted.
        assert_eq!(list(&conn).unwrap().len(), 1);
        assert!(delete(&conn, &made.id).unwrap());
    }

    #[test]
    fn the_table_itself_refuses_inconsistent_rows() {
        // The checks in the migration, independent of this module's own validation.
        let conn = migrated_memory_db();
        create(&conn, &input("Mate", &["h5f7"]), NOW).unwrap();
        for bad in [
            "UPDATE custom_puzzles SET name = ''",
            "UPDATE custom_puzzles SET name = '  '",
            "UPDATE custom_puzzles SET name = printf('%.61c', 'x')", // 61 characters
            "UPDATE custom_puzzles SET note = ''",
            "UPDATE custom_puzzles SET note = printf('%.201c', 'x')",
            "UPDATE custom_puzzles SET format = 0",
            "UPDATE custom_puzzles SET side = 'black'", // the FEN says White to move
            "UPDATE custom_puzzles SET side = 'w'",
            "UPDATE custom_puzzles SET fen = 'nonsense'", // no side to move to agree with
            "UPDATE custom_puzzles SET solution = '[\"h5f7\"]'", // not the object
            "UPDATE custom_puzzles SET solution = '{\"line\":[\"h5f7\"]}'", // no version
            "UPDATE custom_puzzles SET solution = '{\"v\":\"1\",\"line\":[\"h5f7\"]}'",
            "UPDATE custom_puzzles SET solution = '{\"v\":1,\"line\":[]}'",
            "UPDATE custom_puzzles SET solution = '{\"v\":1,\"line\":\"h5f7\"}'",
            "UPDATE custom_puzzles SET solution = '{oops'",
            "UPDATE custom_puzzles SET updated_at = created_at - 1",
            "UPDATE custom_puzzles SET created_at = 'yesterday'",
        ] {
            assert!(conn.execute(bad, []).is_err(), "{bad}");
        }
        // A later version may add to the solution without a migration.
        conn.execute(
            r#"UPDATE custom_puzzles SET solution = '{"v":2,"line":["h5f7"],"also":[]}'"#,
            [],
        )
        .unwrap();
    }
}

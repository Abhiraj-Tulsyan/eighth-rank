//! Board vision drills (Learn page): each finished session with its answers.
//!
//! The frontend decides what to ask and judges the answers; this stores them
//! and reads them back: the recent answers of a drill (for its heat map and
//! for choosing the next squares) and its last sessions with their scores.

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// Answers read back per drill: enough for every square to have a history.
pub const RECENT_ANSWERS: u32 = 2000;
/// Sessions listed per drill.
pub const RECENT_SESSIONS: u32 = 20;
const MAX_ANSWERS_PER_SESSION: usize = 1000;
/// One answer taking longer than an hour is a clock problem, not an answer.
const MAX_ANSWER_MS: u32 = 60 * 60 * 1000;

/// A session as the frontend sends it to be saved, with its answers in the order asked.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VisionSessionInput {
    /// e.g. "find-square".
    pub drill: String,
    /// The drill's own choice, e.g. the piece ("knight", "all"); "" if none.
    pub variant: String,
    /// The setting: "white" or "black" for the whole session, or "random" (a side drawn for each question).
    pub side: String,
    /// "edges", "squares" or "hidden".
    pub coordinates: String,
    /// Set for a session of so many questions…
    pub planned_questions: Option<u32>,
    /// …or for a sprint (exactly one of the two).
    pub sprint_seconds: Option<u32>,
    pub started_at: i64,
    pub ended_at: i64,
    /// False if the session was stopped before the end.
    pub completed: bool,
    pub answers: Vec<VisionAnswerInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VisionAnswerInput {
    /// "white" or "black": the side the board was seen from for this question.
    pub side: String,
    /// A square ("e4") or a diagonal ("b1-h7").
    pub target: String,
    /// The question in short form ("Nb1-c3").
    pub prompt: String,
    /// The first answer given.
    pub given: String,
    /// Right at the first try.
    pub correct: bool,
    /// Asked again as a weak item.
    pub review: bool,
    pub ms: u32,
}

/// A saved session and its score.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VisionSessionSummary {
    pub id: String,
    pub drill: String,
    pub variant: String,
    pub side: String,
    pub coordinates: String,
    pub planned_questions: Option<u32>,
    pub sprint_seconds: Option<u32>,
    pub started_at: i64,
    pub ended_at: i64,
    pub completed: bool,
    pub answers: u32,
    /// Right at the first try.
    pub correct: u32,
    /// The median time to answer.
    pub median_ms: Option<u32>,
}

/// One saved answer, with the side the board was seen from for it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VisionAnswer {
    pub session_id: String,
    pub side: String,
    pub target: String,
    pub prompt: String,
    pub given: String,
    pub correct: bool,
    pub review: bool,
    pub ms: u32,
    /// When its session ended.
    pub ended_at: i64,
}

/// A drill's recent answers (oldest first) and its last sessions (newest first).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VisionProgress {
    pub answers: Vec<VisionAnswer>,
    pub sessions: Vec<VisionSessionSummary>,
}

fn invalid(msg: impl Into<String>) -> AppError {
    AppError::InvalidInput(msg.into())
}

/// A short lower-case word with dashes, as the app's drill and variant names are.
fn is_name(text: &str, max: usize, allow_empty: bool) -> bool {
    (allow_empty || !text.is_empty())
        && text.len() <= max
        && text.chars().all(|c| c.is_ascii_lowercase() || c == '-')
}

fn validate(input: &VisionSessionInput) -> AppResult<()> {
    if !is_name(&input.drill, 40, false) {
        return Err(invalid(format!("unknown drill {:?}", input.drill)));
    }
    if !is_name(&input.variant, 20, true) {
        return Err(invalid(format!(
            "unknown drill variant {:?}",
            input.variant
        )));
    }
    if !matches!(input.side.as_str(), "white" | "black" | "random") {
        return Err(invalid(format!("unknown side setting {:?}", input.side)));
    }
    if !matches!(input.coordinates.as_str(), "edges" | "squares" | "hidden") {
        return Err(invalid(format!(
            "unknown coordinates setting {:?}",
            input.coordinates
        )));
    }
    match (input.planned_questions, input.sprint_seconds) {
        (Some(n), None) if (1..=1000).contains(&n) => {}
        (None, Some(s)) if (1..=3600).contains(&s) => {}
        _ => {
            return Err(invalid(
                "a session has either a number of questions (1-1000) or a sprint time (1-3600 s)",
            ));
        }
    }
    if input.started_at <= 0 || input.ended_at < input.started_at {
        return Err(invalid("a session must end after it starts"));
    }
    if input.answers.is_empty() || input.answers.len() > MAX_ANSWERS_PER_SESSION {
        return Err(invalid(format!(
            "a session has 1-{MAX_ANSWERS_PER_SESSION} answers"
        )));
    }
    for (i, a) in input.answers.iter().enumerate() {
        if !matches!(a.side.as_str(), "white" | "black") {
            return Err(invalid(format!("answer {i}: unknown side {:?}", a.side)));
        }
        // A session seen from one side has every answer from that side.
        if input.side != "random" && a.side != input.side {
            return Err(invalid(format!(
                "answer {i} is from {} in a session seen from {}",
                a.side, input.side
            )));
        }
        let ok = !a.target.is_empty()
            && a.target.len() <= 16
            && a.prompt.len() <= 64
            && a.given.len() <= 400
            && a.ms <= MAX_ANSWER_MS;
        if !ok {
            return Err(invalid(format!("answer {i} is not valid")));
        }
    }
    Ok(())
}

/// Saves a session and all its answers in one transaction, and returns its summary.
pub fn save(conn: &Connection, input: &VisionSessionInput) -> AppResult<VisionSessionSummary> {
    validate(input)?;
    let id = uuid::Uuid::now_v7().to_string();
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO vision_sessions (id, drill, variant, side, coordinates, planned_questions, sprint_seconds, started_at, ended_at, completed)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            id,
            input.drill,
            input.variant,
            input.side,
            input.coordinates,
            input.planned_questions,
            input.sprint_seconds,
            input.started_at,
            input.ended_at,
            i64::from(input.completed)
        ],
    )?;
    {
        let mut stmt = tx.prepare(
            "INSERT INTO vision_answers (session_id, ordinal, side, target, prompt, given, correct, review, ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        )?;
        for (ordinal, a) in input.answers.iter().enumerate() {
            stmt.execute(params![
                id,
                ordinal as i64,
                a.side,
                a.target,
                a.prompt,
                a.given,
                i64::from(a.correct),
                i64::from(a.review),
                a.ms
            ])?;
        }
    }
    tx.commit()?;
    summary(conn, &id)
}

/// The middle value (the mean of the two middle ones for an even count), rounded down.
pub fn median(values: &mut [u32]) -> Option<u32> {
    if values.is_empty() {
        return None;
    }
    values.sort_unstable();
    let mid = values.len() / 2;
    Some(if values.len() % 2 == 1 {
        values[mid]
    } else {
        ((u64::from(values[mid - 1]) + u64::from(values[mid])) / 2) as u32
    })
}

const SESSION: &str = "SELECT id, drill, variant, side, coordinates, planned_questions, sprint_seconds, started_at, ended_at, completed FROM vision_sessions";

fn summary(conn: &Connection, id: &str) -> AppResult<VisionSessionSummary> {
    let mut s = conn.query_row(&format!("{SESSION} WHERE id = ?1"), [id], |r| {
        Ok(VisionSessionSummary {
            id: r.get(0)?,
            drill: r.get(1)?,
            variant: r.get(2)?,
            side: r.get(3)?,
            coordinates: r.get(4)?,
            planned_questions: r.get(5)?,
            sprint_seconds: r.get(6)?,
            started_at: r.get(7)?,
            ended_at: r.get(8)?,
            completed: r.get::<_, i64>(9)? == 1,
            answers: 0,
            correct: 0,
            median_ms: None,
        })
    })?;
    let mut stmt =
        conn.prepare_cached("SELECT correct, ms FROM vision_answers WHERE session_id = ?1")?;
    let rows: Vec<(i64, u32)> = stmt
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_, _>>()?;
    s.answers = rows.len() as u32;
    s.correct = rows.iter().filter(|(c, _)| *c == 1).count() as u32;
    s.median_ms = median(&mut rows.iter().map(|(_, ms)| *ms).collect::<Vec<_>>());
    Ok(s)
}

fn summaries(
    conn: &Connection,
    sql: &str,
    args: impl rusqlite::Params,
) -> AppResult<Vec<VisionSessionSummary>> {
    let mut stmt = conn.prepare(sql)?;
    let ids: Vec<String> = stmt
        .query_map(args, |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    ids.iter().map(|id| summary(conn, id)).collect()
}

/// A drill's last `RECENT_ANSWERS` answers, oldest first, and its last `RECENT_SESSIONS` sessions, newest first.
pub fn progress(conn: &Connection, drill: &str) -> AppResult<VisionProgress> {
    let mut stmt = conn.prepare(
        "SELECT session_id, side, target, prompt, given, correct, review, ms, ended_at FROM (
           SELECT a.session_id, a.side, a.target, a.prompt, a.given, a.correct, a.review, a.ms, s.ended_at, a.ordinal
           FROM vision_answers a JOIN vision_sessions s ON s.id = a.session_id
           WHERE s.drill = ?1
           ORDER BY s.ended_at DESC, s.id DESC, a.ordinal DESC
           LIMIT ?2
         ) ORDER BY ended_at, session_id, ordinal",
    )?;
    let answers = stmt
        .query_map(params![drill, RECENT_ANSWERS], |r| {
            Ok(VisionAnswer {
                session_id: r.get(0)?,
                side: r.get(1)?,
                target: r.get(2)?,
                prompt: r.get(3)?,
                given: r.get(4)?,
                correct: r.get::<_, i64>(5)? == 1,
                review: r.get::<_, i64>(6)? == 1,
                ms: r.get(7)?,
                ended_at: r.get(8)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    let sessions = summaries(
        conn,
        "SELECT id FROM vision_sessions WHERE drill = ?1 ORDER BY ended_at DESC, id DESC LIMIT ?2",
        params![drill, RECENT_SESSIONS],
    )?;
    Ok(VisionProgress { answers, sessions })
}

/// The latest session of every drill tried, for the list of drills.
pub fn latest_per_drill(conn: &Connection) -> AppResult<Vec<VisionSessionSummary>> {
    summaries(
        conn,
        "SELECT id FROM vision_sessions s WHERE NOT EXISTS (
           SELECT 1 FROM vision_sessions t
           WHERE t.drill = s.drill AND (t.ended_at, t.id) > (s.ended_at, s.id)
         ) ORDER BY drill",
        [],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::{NOW, migrated_memory_db};

    fn answer(target: &str, correct: bool, ms: u32) -> VisionAnswerInput {
        VisionAnswerInput {
            side: "white".into(),
            target: target.into(),
            prompt: target.into(),
            given: if correct { target.into() } else { "a1".into() },
            correct,
            review: false,
            ms,
        }
    }

    fn session(
        drill: &str,
        side: &str,
        ended_at: i64,
        answers: Vec<VisionAnswerInput>,
    ) -> VisionSessionInput {
        // A session seen from one side: every answer from that side.
        let answers = answers
            .into_iter()
            .map(|a| VisionAnswerInput {
                side: if side == "random" {
                    a.side
                } else {
                    side.into()
                },
                ..a
            })
            .collect();
        VisionSessionInput {
            drill: drill.into(),
            variant: String::new(),
            side: side.into(),
            coordinates: "edges".into(),
            planned_questions: Some(10),
            sprint_seconds: None,
            started_at: ended_at - 60_000,
            ended_at,
            completed: true,
            answers,
        }
    }

    #[test]
    fn saves_a_session_with_its_answers_and_scores_it() {
        let conn = migrated_memory_db();
        let saved = save(
            &conn,
            &session(
                "find-square",
                "white",
                NOW,
                vec![
                    answer("e4", true, 1200),
                    answer("d5", false, 3000),
                    answer("a1", true, 800),
                    answer("h8", true, 1000),
                ],
            ),
        )
        .unwrap();
        uuid::Uuid::parse_str(&saved.id).unwrap();
        assert_eq!(
            (saved.answers, saved.correct, saved.median_ms),
            (4, 3, Some(1100))
        );
        assert_eq!(
            (
                saved.side.as_str(),
                saved.planned_questions,
                saved.completed
            ),
            ("white", Some(10), true)
        );

        let progress = progress(&conn, "find-square").unwrap();
        let targets: Vec<&str> = progress.answers.iter().map(|a| a.target.as_str()).collect();
        assert_eq!(targets, ["e4", "d5", "a1", "h8"], "in the order asked");
        assert!(!progress.answers[1].correct);
        assert_eq!(progress.answers[1].given, "a1");
        assert_eq!(progress.answers[0].side, "white");
        assert_eq!(progress.sessions, vec![saved]);
    }

    #[test]
    fn progress_is_per_drill_newest_session_first_and_answers_oldest_first() {
        let conn = migrated_memory_db();
        let first = save(
            &conn,
            &session("light-dark", "black", NOW, vec![answer("a1", true, 900)]),
        )
        .unwrap();
        let second = save(
            &conn,
            &session(
                "light-dark",
                "white",
                NOW + 1000,
                vec![answer("b2", false, 700)],
            ),
        )
        .unwrap();
        save(
            &conn,
            &session(
                "find-square",
                "white",
                NOW + 2000,
                vec![answer("c3", true, 500)],
            ),
        )
        .unwrap();

        let p = progress(&conn, "light-dark").unwrap();
        assert_eq!(
            p.sessions.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            [second.id.as_str(), first.id.as_str()]
        );
        let answers: Vec<(&str, &str)> = p
            .answers
            .iter()
            .map(|a| (a.target.as_str(), a.side.as_str()))
            .collect();
        assert_eq!(answers, [("a1", "black"), ("b2", "white")]);
        assert!(progress(&conn, "no-such-drill").unwrap().answers.is_empty());
    }

    #[test]
    fn only_the_most_recent_answers_are_read_back() {
        let conn = migrated_memory_db();
        // Three sessions of 1000 answers: only the last 2000 come back, oldest first.
        for s in 0..3 {
            let answers = (0..1000)
                .map(|i| answer(if s == 0 { "a1" } else { "b2" }, true, i))
                .collect();
            save(&conn, &session("find-square", "white", NOW + s, answers)).unwrap();
        }
        let p = progress(&conn, "find-square").unwrap();
        assert_eq!(p.answers.len(), RECENT_ANSWERS as usize);
        assert!(p.answers.iter().all(|a| a.target == "b2"));
        assert_eq!(
            (p.answers[0].ms, p.answers[999].ms, p.answers[1000].ms),
            (0, 999, 0)
        );
    }

    #[test]
    fn a_random_session_keeps_each_answers_own_side() {
        let conn = migrated_memory_db();
        let mut from_black = answer("d5", false, 2000);
        from_black.side = "black".into();
        let saved = save(
            &conn,
            &session(
                "name-square",
                "random",
                NOW,
                vec![
                    answer("e4", true, 1000),
                    from_black,
                    answer("a1", true, 900),
                ],
            ),
        )
        .unwrap();
        assert_eq!(saved.side, "random");
        let p = progress(&conn, "name-square").unwrap();
        let read: Vec<(String, String)> = p
            .answers
            .iter()
            .map(|a| (a.target.clone(), a.side.clone()))
            .collect();
        assert_eq!(
            read,
            [("e4", "white"), ("d5", "black"), ("a1", "white")]
                .map(|(t, s)| (t.to_string(), s.to_string()))
        );
    }

    #[test]
    fn the_latest_session_of_each_drill() {
        let conn = migrated_memory_db();
        save(
            &conn,
            &session("find-square", "white", NOW, vec![answer("a1", true, 1)]),
        )
        .unwrap();
        let latest = save(
            &conn,
            &session(
                "find-square",
                "black",
                NOW + 5,
                vec![answer("a1", false, 1)],
            ),
        )
        .unwrap();
        let other = save(
            &conn,
            &session("distance", "white", NOW + 1, vec![answer("c3", true, 1)]),
        )
        .unwrap();
        assert_eq!(latest_per_drill(&conn).unwrap(), vec![other, latest]);
    }

    #[test]
    fn a_sprint_is_saved_with_its_time_and_a_stopped_session_as_not_completed() {
        let conn = migrated_memory_db();
        let mut sprint = session("name-square", "black", NOW, vec![answer("f6", true, 2000)]);
        sprint.planned_questions = None;
        sprint.sprint_seconds = Some(30);
        sprint.completed = false;
        sprint.variant = "all".into();
        let saved = save(&conn, &sprint).unwrap();
        assert_eq!(
            (
                saved.planned_questions,
                saved.sprint_seconds,
                saved.completed,
                saved.variant.as_str()
            ),
            (None, Some(30), false, "all")
        );
    }

    #[test]
    fn the_memory_drills_save_as_the_frontend_sends_them() {
        // Remember a position: one answer per square judged; the prompt is the position's
        // number and the piece there ("-": an empty square), the given piece "" when missing.
        let conn = migrated_memory_db();
        let square = |target: &str, prompt: &str, given: &str, correct: bool| VisionAnswerInput {
            side: "white".into(),
            target: target.into(),
            prompt: prompt.into(),
            given: given.into(),
            correct,
            review: false,
            ms: 3_600_000,
        };
        let mut memory = session(
            "remember-position",
            "random",
            NOW,
            vec![
                square("e1", "1 K", "K", true),
                square("a7", "1 p", "", false),
                square("h5", "1 -", "P", false),
            ],
        );
        memory.variant = "twelve-thirty".into();
        memory.planned_questions = Some(5);
        let saved = save(&conn, &memory).unwrap();
        assert_eq!(
            (saved.variant.as_str(), saved.answers, saved.correct),
            ("twelve-thirty", 3, 1)
        );
        let back = progress(&conn, "remember-position").unwrap();
        assert_eq!(
            back.answers
                .iter()
                .map(|a| (a.prompt.as_str(), a.given.as_str()))
                .collect::<Vec<_>>(),
            [("1 K", "K"), ("1 p", ""), ("1 -", "P")]
        );

        // Moves in your head: the level first in the prompt, choices' values as given.
        let mut moves = session(
            "moves-in-head",
            "black",
            NOW,
            vec![square("c6", "10 attacked n", "gone", true)],
        );
        moves.variant = String::new();
        assert_eq!(save(&conn, &moves).unwrap().answers, 1);
        assert_eq!(
            progress(&conn, "moves-in-head").unwrap().answers[0].prompt,
            "10 attacked n"
        );
    }

    #[test]
    fn invalid_sessions_are_refused_and_nothing_is_written() {
        let conn = migrated_memory_db();
        let good = session("find-square", "white", NOW, vec![answer("e4", true, 1000)]);
        let mut cases: Vec<(&str, VisionSessionInput)> = Vec::new();
        let mut c = good.clone();
        c.drill = "Find Square".into();
        cases.push(("drill", c));
        let mut c = good.clone();
        c.side = "both".into();
        cases.push(("side", c));
        let mut c = good.clone();
        c.answers[0].side = "random".into();
        cases.push(("an answer from a random side", c));
        let mut c = good.clone();
        c.answers[0].side = "black".into();
        cases.push(("an answer from Black in a session seen from White", c));
        let mut c = good.clone();
        c.coordinates = "inside".into();
        cases.push(("coordinates", c));
        let mut c = good.clone();
        c.sprint_seconds = Some(30);
        cases.push(("both lengths", c));
        let mut c = good.clone();
        c.planned_questions = None;
        cases.push(("no length", c));
        let mut c = good.clone();
        c.ended_at = c.started_at - 1;
        cases.push(("ends before it starts", c));
        let mut c = good.clone();
        c.answers.clear();
        cases.push(("no answers", c));
        let mut c = good.clone();
        c.answers[0].ms = MAX_ANSWER_MS + 1;
        cases.push(("an answer over an hour", c));
        let mut c = good.clone();
        c.answers[0].target = String::new();
        cases.push(("no target", c));
        for (what, input) in cases {
            assert!(
                matches!(save(&conn, &input), Err(AppError::InvalidInput(_))),
                "{what} should be refused"
            );
        }
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM vision_sessions", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0);
        save(&conn, &good).unwrap();
    }

    #[test]
    fn the_tables_refuse_bad_values_themselves() {
        let conn = migrated_memory_db();
        let insert = |side: &str, planned: Option<i64>, sprint: Option<i64>, ended: i64| {
            conn.execute(
                "INSERT INTO vision_sessions (id, drill, side, coordinates, planned_questions, sprint_seconds, started_at, ended_at, completed)
                 VALUES (?1, 'find-square', ?2, 'edges', ?3, ?4, 10, ?5, 1)",
                params![uuid::Uuid::now_v7().to_string(), side, planned, sprint, ended],
            )
        };
        assert!(insert("green", Some(10), None, 20).is_err());
        assert!(insert("white", Some(10), Some(30), 20).is_err());
        assert!(insert("white", None, None, 20).is_err());
        assert!(insert("white", Some(10), None, 5).is_err());
        assert!(insert("white", Some(0), None, 20).is_err());
        insert("white", Some(10), None, 20).unwrap();
        insert("random", None, Some(30), 20).unwrap(); // a session's side may be random…
        // An answer must belong to a session, and its own side is white or black (never random).
        let answer_with = |session: &str, side: &str| {
            conn.execute(
                "INSERT INTO vision_answers (session_id, ordinal, side, target, prompt, given, correct, review, ms)
                 VALUES (?1, 0, ?2, 'e4', 'e4', 'e4', 1, 0, 5)",
                params![session, side],
            )
        };
        assert!(answer_with("nope", "white").is_err());
        let id: String = conn
            .query_row("SELECT id FROM vision_sessions LIMIT 1", [], |r| r.get(0))
            .unwrap();
        assert!(answer_with(&id, "random").is_err());
        assert!(answer_with(&id, "").is_err());
        answer_with(&id, "black").unwrap();
    }

    #[test]
    fn deleting_a_session_deletes_its_answers() {
        let conn = migrated_memory_db();
        let saved = save(
            &conn,
            &session("find-square", "white", NOW, vec![answer("e4", true, 1)]),
        )
        .unwrap();
        conn.execute("DELETE FROM vision_sessions WHERE id = ?1", [&saved.id])
            .unwrap();
        let left: i64 = conn
            .query_row("SELECT COUNT(*) FROM vision_answers", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn median_of_odd_and_even_counts() {
        assert_eq!(median(&mut []), None);
        assert_eq!(median(&mut [5]), Some(5));
        assert_eq!(median(&mut [9, 1, 5]), Some(5));
        assert_eq!(median(&mut [4, 1, 3, 2]), Some(2)); // (2 + 3) / 2, rounded down
        assert_eq!(median(&mut [u32::MAX, u32::MAX]), Some(u32::MAX));
    }
}

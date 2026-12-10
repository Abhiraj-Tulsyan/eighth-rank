//! Registered engines. The frontend only ever refers to an engine by id;
//! Rust resolves the program to run, so the window cannot start arbitrary
//! programs.

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::error::{AppError, AppResult};

/// Stored path for the Stockfish that ships inside the app.
pub const BUNDLED_STOCKFISH_PATH: &str = "bundled:stockfish";
/// Display name for the bundled Stockfish. Update together with scripts/engines.lock.json.
pub const BUNDLED_STOCKFISH_NAME: &str = "Stockfish 19";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct EngineRecord {
    pub id: i64,
    pub name: String,
    /// `bundled:<name>` for engines that ship with the app, otherwise an absolute path.
    pub path: String,
    pub is_bundled: bool,
    /// Only the UCI options the user changed, as a JSON object.
    pub options_json: String,
}

fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<EngineRecord> {
    Ok(EngineRecord {
        id: r.get(0)?,
        name: r.get(1)?,
        path: r.get(2)?,
        is_bundled: r.get::<_, i64>(3)? == 1,
        options_json: r.get(4)?,
    })
}

const SELECT: &str = "SELECT id, name, path, is_bundled, options FROM engines";

/// Makes sure the bundled Stockfish is registered, and keeps its display name
/// current after an app update. User-changed options are never touched.
pub fn ensure_bundled(conn: &Connection, now_ms: i64) -> AppResult<EngineRecord> {
    conn.execute(
        "INSERT INTO engines (name, path, is_bundled, created_at, updated_at)
         VALUES (?1, ?2, 1, ?3, ?3)
         ON CONFLICT (path) DO UPDATE SET name = excluded.name, is_bundled = 1,
           updated_at = CASE WHEN engines.name = excluded.name THEN engines.updated_at ELSE excluded.updated_at END",
        params![BUNDLED_STOCKFISH_NAME, BUNDLED_STOCKFISH_PATH, now_ms],
    )?;
    conn.query_row(
        &format!("{SELECT} WHERE path = ?1"),
        [BUNDLED_STOCKFISH_PATH],
        from_row,
    )
    .map_err(Into::into)
}

pub fn list(conn: &Connection) -> AppResult<Vec<EngineRecord>> {
    let mut stmt = conn.prepare(&format!("{SELECT} ORDER BY is_bundled DESC, name, id"))?;
    let rows = stmt.query_map([], from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn get(conn: &Connection, id: i64) -> AppResult<EngineRecord> {
    conn.query_row(&format!("{SELECT} WHERE id = ?1"), [id], from_row)
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("engine {id}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::{NOW, migrated_memory_db};

    #[test]
    fn bundled_engine_is_registered_once() {
        let conn = migrated_memory_db();
        let first = ensure_bundled(&conn, NOW).unwrap();
        let second = ensure_bundled(&conn, NOW + 10).unwrap();
        assert_eq!(first, second);
        assert_eq!(list(&conn).unwrap().len(), 1);
        assert_eq!(first.name, BUNDLED_STOCKFISH_NAME);
        assert_eq!(first.path, BUNDLED_STOCKFISH_PATH);
        assert!(first.is_bundled);
        assert_eq!(first.options_json, "{}");
    }

    #[test]
    fn app_update_renames_the_bundled_engine_but_keeps_user_options() {
        let conn = migrated_memory_db();
        let e = ensure_bundled(&conn, NOW).unwrap();
        conn.execute(
            "UPDATE engines SET name = 'Stockfish 18', options = '{\"Threads\":4}' WHERE id = ?1",
            [e.id],
        )
        .unwrap();

        let after = ensure_bundled(&conn, NOW + 1).unwrap();
        assert_eq!(after.id, e.id);
        assert_eq!(after.name, BUNDLED_STOCKFISH_NAME);
        assert_eq!(after.options_json, r#"{"Threads":4}"#);
    }

    #[test]
    fn get_finds_by_id_and_reports_missing() {
        let conn = migrated_memory_db();
        let e = ensure_bundled(&conn, NOW).unwrap();
        assert_eq!(get(&conn, e.id).unwrap(), e);
        assert!(matches!(get(&conn, 999), Err(AppError::NotFound(_))));
    }

    #[test]
    fn list_puts_bundled_engines_first() {
        let conn = migrated_memory_db();
        conn.execute(
            "INSERT INTO engines (name, path, created_at, updated_at) VALUES ('Aardvark', '/opt/a', 1, 1)",
            [],
        )
        .unwrap();
        ensure_bundled(&conn, NOW).unwrap();
        let names: Vec<String> = list(&conn).unwrap().into_iter().map(|e| e.name).collect();
        assert_eq!(names, [BUNDLED_STOCKFISH_NAME, "Aardvark"]);
    }
}

//! The user database: one SQLite file in the app-data folder.
//!
//! Startup sequence (docs/database.md):
//!   1. refuse a database newer than this app (file left untouched)
//!   2. `quick_check`
//!   3. connection pragmas (WAL, synchronous FULL, foreign keys, busy timeout)
//!   4. if migrations are pending on an existing database: verified backup first
//!   5. migrate (one transaction)
//!   6. after migrating: `integrity_check` + `foreign_key_check`

pub mod backup;
pub mod custom_puzzles;
pub mod engines;
pub mod games;
pub mod imports;
pub mod migrations;
pub mod my_puzzles;
pub mod puzzles;
pub mod settings;
pub mod vision;

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use rusqlite::Connection;

use crate::error::{AppError, AppResult};

pub const DB_FILE_NAME: &str = "eighth-rank.db";
pub const BACKUPS_DIR_NAME: &str = "backups";

/// What happened while opening the database.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartupReport {
    pub schema_version: usize,
    /// `Some(v)` if migrations ran, starting from schema `v` (0 = new database).
    pub migrated_from: Option<usize>,
    /// The verified backup taken before migrating, if one was needed.
    pub backup: Option<PathBuf>,
}

/// Opens (or creates) the database file and runs the startup sequence.
pub fn open(
    path: &Path,
    backups_dir: &Path,
    now_ms: i64,
) -> AppResult<(Connection, StartupReport)> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut conn = Connection::open(path)?;
    let report = startup(&mut conn, backups_dir, now_ms)?;
    Ok((conn, report))
}

pub fn startup(conn: &mut Connection, backups_dir: &Path, now_ms: i64) -> AppResult<StartupReport> {
    let supported = migrations::LATEST_VERSION;
    let found = user_version(conn)?;
    if found > supported {
        return Err(AppError::DatabaseTooNew { found, supported });
    }
    quick_check(conn)?;
    apply_connection_pragmas(conn)?;

    let mut report = StartupReport {
        schema_version: found,
        migrated_from: None,
        backup: None,
    };
    if found < supported {
        if found > 0 {
            let prefix = format!("pre-migration-v{found}-to-v{supported}");
            let dest = backup::backup_path(conn, backups_dir, &prefix, now_ms)?;
            backup::backup_verified(conn, &dest)?;
            report.backup = Some(dest);
        }
        migrations::migrations().to_latest(conn)?;
        integrity_check(conn)?;
        foreign_key_check(conn)?;
        report.migrated_from = Some(found);
        report.schema_version = supported;
        if let Some(made) = &report.backup {
            prune_pre_migration_backups(backups_dir, made);
        }
    }
    Ok(report)
}

/// Name of the backups taken before a migration (`pre-migration-v<from>-to-v<to>-<time>.db`).
pub const PRE_MIGRATION_KIND: &str = "pre-migration";
/// How many pre-migration backups are kept (the newest); older ones are deleted.
pub const PRE_MIGRATION_KEPT: usize = 3;

/// After a successful migration, keeps only the newest [`PRE_MIGRATION_KEPT`]
/// pre-migration backups so they never pile up. Housekeeping only: a failure
/// is logged and never stops the app from starting.
fn prune_pre_migration_backups(backups_dir: &Path, made: &Path) {
    match backup::prune(
        backups_dir,
        PRE_MIGRATION_KIND,
        PRE_MIGRATION_KEPT,
        Some(made),
    ) {
        Ok(removed) => {
            for path in removed {
                log::info!("removed an older pre-migration backup: {}", path.display());
            }
        }
        Err(err) => log::warn!("could not remove older pre-migration backups: {err}"),
    }
}

pub fn apply_connection_pragmas(conn: &Connection) -> AppResult<()> {
    // journal_mode returns the resulting mode; in-memory databases report "memory".
    let mode: String = conn.query_row("PRAGMA journal_mode = WAL", [], |r| r.get(0))?;
    if mode != "wal" && mode != "memory" {
        return Err(AppError::Database(rusqlite::Error::InvalidParameterName(
            format!("could not enable WAL (journal_mode is {mode})"),
        )));
    }
    conn.pragma_update(None, "synchronous", "FULL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.busy_timeout(Duration::from_secs(5))?;
    Ok(())
}

pub fn user_version(conn: &Connection) -> AppResult<usize> {
    let v: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    usize::try_from(v).map_err(|_| AppError::DatabaseCorrupt(format!("invalid schema version {v}")))
}

fn check_rows(conn: &Connection, sql: &str) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn quick_check(conn: &Connection) -> AppResult<()> {
    let rows = check_rows(conn, "PRAGMA quick_check")?;
    if rows == ["ok"] {
        Ok(())
    } else {
        Err(AppError::DatabaseCorrupt(rows.join("; ")))
    }
}

pub fn integrity_check(conn: &Connection) -> AppResult<()> {
    let rows = check_rows(conn, "PRAGMA integrity_check")?;
    if rows == ["ok"] {
        Ok(())
    } else {
        Err(AppError::DatabaseCorrupt(rows.join("; ")))
    }
}

pub fn foreign_key_check(conn: &Connection) -> AppResult<()> {
    let mut stmt = conn.prepare("PRAGMA foreign_key_check")?;
    let problems: Vec<String> = stmt
        .query_map([], |r| {
            Ok(format!(
                "{} row {} -> {}",
                r.get::<_, String>(0)?,
                r.get::<_, Option<i64>>(1)?.unwrap_or_default(),
                r.get::<_, String>(2)?
            ))
        })?
        .collect::<Result<_, _>>()?;
    if problems.is_empty() {
        Ok(())
    } else {
        Err(AppError::DatabaseCorrupt(format!(
            "foreign key violations: {}",
            problems.join("; ")
        )))
    }
}

/// The open database, shared by commands. rusqlite connections are not
/// `Sync`, so access goes through a mutex. Queries are short; nothing awaits
/// while holding the lock.
pub struct Db(Mutex<Connection>);

impl Db {
    pub fn new(conn: Connection) -> Self {
        Db(Mutex::new(conn))
    }

    pub fn lock(&self) -> MutexGuard<'_, Connection> {
        // A panic while holding the lock cannot leave SQLite inconsistent
        // (statements are atomic), so recover the guard instead of poisoning
        // every later command.
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[cfg(test)]
pub(crate) mod test_support {
    use super::*;

    pub const NOW: i64 = 1_765_372_500_042;

    /// A fresh, fully migrated in-memory database.
    pub fn migrated_memory_db() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        let dir = std::env::temp_dir();
        startup(&mut conn, &dir, NOW).unwrap();
        conn
    }
}

#[cfg(test)]
mod upgrade_tests;

#[cfg(test)]
mod tests {
    use super::test_support::*;
    use super::*;

    fn table_names(conn: &Connection) -> Vec<String> {
        check_rows(
            conn,
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .unwrap()
    }

    #[test]
    fn fresh_database_migrates_to_latest_without_a_backup() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("data").join(DB_FILE_NAME);
        let backups = dir.path().join(BACKUPS_DIR_NAME);

        let (conn, report) = open(&db_path, &backups, NOW).unwrap();

        assert_eq!(
            report,
            StartupReport {
                schema_version: migrations::LATEST_VERSION,
                migrated_from: Some(0),
                backup: None,
            }
        );
        assert_eq!(user_version(&conn).unwrap(), migrations::LATEST_VERSION);
        assert_eq!(
            table_names(&conn),
            [
                "custom_puzzles",
                "engines",
                "game_accounts",
                "games",
                "personal_puzzle_reviews",
                "personal_puzzles",
                "puzzle_progress",
                "settings",
                "vision_answers",
                "vision_sessions"
            ]
        );
        assert!(!backups.exists(), "a brand-new database needs no backup");
    }

    #[test]
    fn reopening_an_up_to_date_database_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join(DB_FILE_NAME);
        let backups = dir.path().join(BACKUPS_DIR_NAME);
        drop(open(&db_path, &backups, NOW).unwrap());

        let (_conn, report) = open(&db_path, &backups, NOW).unwrap();
        assert_eq!(report.migrated_from, None);
        assert_eq!(report.backup, None);
        assert!(!backups.exists());
    }

    #[test]
    fn connection_pragmas_are_applied() {
        let dir = tempfile::tempdir().unwrap();
        let (conn, _) = open(&dir.path().join(DB_FILE_NAME), dir.path(), NOW).unwrap();
        let get = |p: &str| -> String {
            conn.query_row(&format!("PRAGMA {p}"), [], |r| {
                r.get::<_, rusqlite::types::Value>(0)
            })
            .map(|v| match v {
                rusqlite::types::Value::Integer(i) => i.to_string(),
                rusqlite::types::Value::Text(t) => t,
                other => format!("{other:?}"),
            })
            .unwrap()
        };
        assert_eq!(get("journal_mode"), "wal");
        assert_eq!(get("synchronous"), "2"); // FULL
        assert_eq!(get("foreign_keys"), "1");
        assert_eq!(get("busy_timeout"), "5000");
    }

    #[test]
    fn every_table_is_strict() {
        let conn = migrated_memory_db();
        let mut stmt = conn
            .prepare("SELECT name, strict FROM pragma_table_list WHERE schema = 'main' AND name NOT LIKE 'sqlite_%'")
            .unwrap();
        let tables: Vec<(String, i64)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert!(!tables.is_empty());
        for (name, strict) in tables {
            assert_eq!(strict, 1, "table {name} must be declared STRICT");
        }
    }

    #[test]
    fn strict_tables_reject_wrong_types_and_bad_json() {
        let conn = migrated_memory_db();
        let wrong_type = conn.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES ('k', '1', 'not a number')",
            [],
        );
        assert!(wrong_type.is_err());
        let bad_json = conn.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES ('k', '{oops', 1)",
            [],
        );
        assert!(bad_json.is_err());
        let bad_status = conn.execute(
            "INSERT INTO games (id, status, mode, white, black, pgn, created_at, updated_at)
             VALUES ('g', 'paused', 'two_player', 'a', 'b', '', 1, 1)",
            [],
        );
        assert!(bad_status.is_err());
    }

    #[test]
    fn database_newer_than_the_app_is_refused_and_left_byte_for_byte_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join(DB_FILE_NAME);
        {
            let (conn, _) = open(&db_path, dir.path(), NOW).unwrap();
            conn.pragma_update(
                None,
                "user_version",
                (migrations::LATEST_VERSION + 5) as i64,
            )
            .unwrap();
            conn.pragma_update(None, "journal_mode", "DELETE").unwrap();
        }
        let before = std::fs::read(&db_path).unwrap();

        let err = open(&db_path, &dir.path().join(BACKUPS_DIR_NAME), NOW).unwrap_err();

        assert!(
            matches!(err, AppError::DatabaseTooNew { found, supported }
                if found == migrations::LATEST_VERSION + 5 && supported == migrations::LATEST_VERSION),
            "{err}"
        );
        assert_eq!(
            std::fs::read(&db_path).unwrap(),
            before,
            "file must not change"
        );
        assert!(!dir.path().join(BACKUPS_DIR_NAME).exists());
    }

    #[test]
    fn a_corrupt_database_is_reported_not_migrated() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join(DB_FILE_NAME);
        // A file with a valid SQLite header but garbage pages.
        let mut bytes = b"SQLite format 3\0".to_vec();
        bytes.extend(std::iter::repeat_n(0xAB, 4096 * 4));
        std::fs::write(&db_path, &bytes).unwrap();

        let err = open(&db_path, dir.path(), NOW).unwrap_err();
        assert!(
            matches!(err, AppError::DatabaseCorrupt(_) | AppError::Database(_)),
            "{err}"
        );
        assert_eq!(
            std::fs::read(&db_path).unwrap(),
            bytes,
            "file must not change"
        );
    }

    #[test]
    fn db_lock_survives_a_panic_in_another_thread() {
        let db = std::sync::Arc::new(Db::new(migrated_memory_db()));
        let db2 = db.clone();
        let _ = std::thread::spawn(move || {
            let _guard = db2.lock();
            panic!("simulated crash while holding the lock");
        })
        .join();
        let n: i64 = db.lock().query_row("SELECT 1", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
    }
}

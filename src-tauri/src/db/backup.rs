//! Verified database backups.
//!
//! `VACUUM INTO` writes a consistent, compact copy even while the app is using
//! the database. A backup only counts once the copy has been reopened and has
//! passed `PRAGMA integrity_check` with the same schema version.

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};

use super::{integrity_check, user_version};
use crate::error::{AppError, AppResult};

/// A unique file name like `<prefix>-20261210-131500-042.db` inside `dir`.
pub fn backup_path(conn: &Connection, dir: &Path, prefix: &str, now_ms: i64) -> AppResult<PathBuf> {
    if prefix.is_empty()
        || !prefix
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err(AppError::InvalidInput(format!(
            "bad backup prefix: {prefix:?}"
        )));
    }
    let stamp: String = conn.query_row(
        "SELECT strftime('%Y%m%d-%H%M%S', ?1 / 1000, 'unixepoch')",
        [now_ms],
        |r| r.get(0),
    )?;
    let millis = now_ms.rem_euclid(1000);
    let base = format!("{prefix}-{stamp}-{millis:03}");
    let mut candidate = dir.join(format!("{base}.db"));
    let mut n = 1;
    while candidate.exists() {
        n += 1;
        candidate = dir.join(format!("{base}-{n}.db"));
    }
    Ok(candidate)
}

/// Writes a copy of the open database to `dest` and verifies it.
/// On any failure the partial copy is removed and an error is returned.
pub fn backup_verified(conn: &Connection, dest: &Path) -> AppResult<()> {
    if dest.exists() {
        return Err(AppError::Backup(format!(
            "{} already exists",
            dest.display()
        )));
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let dest_str = dest
        .to_str()
        .ok_or_else(|| AppError::Backup(format!("path is not valid UTF-8: {}", dest.display())))?;

    let result = (|| -> AppResult<()> {
        let source_version = user_version(conn)?;
        conn.execute("VACUUM INTO ?1", [dest_str])
            .map_err(|e| AppError::Backup(format!("could not write {}: {e}", dest.display())))?;
        verify_backup(dest, source_version)
    })();

    if result.is_err() {
        let _ = std::fs::remove_file(dest);
    }
    result
}

/// Reopens a backup read-only and checks its integrity and schema version.
pub fn verify_backup(path: &Path, expected_version: usize) -> AppResult<()> {
    let fail =
        |e: AppError| AppError::Backup(format!("{} failed verification: {e}", path.display()));
    let copy = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| fail(e.into()))?;
    integrity_check(&copy).map_err(fail)?;
    let version = user_version(&copy).map_err(fail)?;
    if version != expected_version {
        return Err(AppError::Backup(format!(
            "{} has schema {version}, expected {expected_version}",
            path.display()
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::migrated_memory_db;

    const NOW: i64 = 1_765_372_500_042; // 2025-12-10 13:15:00.042 UTC

    #[test]
    fn backup_names_carry_prefix_utc_timestamp_and_millis() {
        let conn = migrated_memory_db();
        let dir = tempfile::tempdir().unwrap();
        let path = backup_path(&conn, dir.path(), "pre-migration-v1-to-v2", NOW).unwrap();
        assert_eq!(
            path.file_name().unwrap().to_str().unwrap(),
            "pre-migration-v1-to-v2-20251210-131500-042.db"
        );
    }

    #[test]
    fn backup_names_never_overwrite_an_existing_file() {
        let conn = migrated_memory_db();
        let dir = tempfile::tempdir().unwrap();
        let first = backup_path(&conn, dir.path(), "daily", NOW).unwrap();
        std::fs::write(&first, b"x").unwrap();
        let second = backup_path(&conn, dir.path(), "daily", NOW).unwrap();
        assert_ne!(first, second);
        assert!(second.to_str().unwrap().ends_with("-2.db"));
    }

    #[test]
    fn backup_prefix_is_validated() {
        let conn = migrated_memory_db();
        let dir = tempfile::tempdir().unwrap();
        for bad in ["", "../evil", "a b", "x/y"] {
            assert!(matches!(
                backup_path(&conn, dir.path(), bad, NOW),
                Err(AppError::InvalidInput(_))
            ));
        }
    }

    #[test]
    fn verified_backup_contains_the_same_data_and_version() {
        let conn = migrated_memory_db();
        conn.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES ('k', '\"v\"', 1)",
            [],
        )
        .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("nested").join("b.db");
        backup_verified(&conn, &dest).unwrap();

        let copy = Connection::open(&dest).unwrap();
        let value: String = copy
            .query_row("SELECT value FROM settings WHERE key = 'k'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(value, "\"v\"");
        assert_eq!(user_version(&copy).unwrap(), user_version(&conn).unwrap());
    }

    #[test]
    fn backup_refuses_to_overwrite() {
        let conn = migrated_memory_db();
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("b.db");
        std::fs::write(&dest, b"precious").unwrap();
        assert!(matches!(
            backup_verified(&conn, &dest),
            Err(AppError::Backup(_))
        ));
        assert_eq!(std::fs::read(&dest).unwrap(), b"precious");
    }

    #[cfg(unix)]
    #[test]
    fn failed_backup_leaves_no_partial_file() {
        use std::os::unix::fs::PermissionsExt;
        let conn = migrated_memory_db();
        let dir = tempfile::tempdir().unwrap();
        let read_only = dir.path().join("read-only");
        std::fs::create_dir(&read_only).unwrap();
        std::fs::set_permissions(&read_only, std::fs::Permissions::from_mode(0o555)).unwrap();

        let dest = read_only.join("b.db");
        let err = backup_verified(&conn, &dest).unwrap_err();

        std::fs::set_permissions(&read_only, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(matches!(err, AppError::Backup(_)), "{err}");
        assert!(!dest.exists());
    }

    #[test]
    fn verification_rejects_a_file_that_is_not_a_database() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("garbage.db");
        std::fs::write(&path, vec![0x42u8; 8192]).unwrap();
        assert!(matches!(verify_backup(&path, 1), Err(AppError::Backup(_))));
    }

    #[test]
    fn verification_rejects_a_wrong_schema_version() {
        let conn = migrated_memory_db();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("b.db");
        backup_verified(&conn, &path).unwrap();
        let err = verify_backup(&path, 99).unwrap_err();
        assert!(err.to_string().contains("expected 99"), "{err}");
    }
}

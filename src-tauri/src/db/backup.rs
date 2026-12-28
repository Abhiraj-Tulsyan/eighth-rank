//! Verified database backups.
//!
//! `VACUUM INTO` writes a consistent, compact copy even while the app is using
//! the database. A backup only counts once the copy has been reopened and has
//! passed `PRAGMA integrity_check` with the same schema version.

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};

use super::{integrity_check, user_version};
use crate::error::{AppError, AppResult};

/// A prefix is letters, digits, `-` and `.` (for versions, as in
/// `pre-update-0.3.0-to-0.3.1`), starting with a letter or digit, and never `..`.
fn valid_prefix(prefix: &str) -> bool {
    prefix.starts_with(|c: char| c.is_ascii_alphanumeric())
        && prefix
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
        && !prefix.contains("..")
}

/// A unique file name like `<prefix>-20261210-131500-042.db` inside `dir`.
pub fn backup_path(conn: &Connection, dir: &Path, prefix: &str, now_ms: i64) -> AppResult<PathBuf> {
    if !valid_prefix(prefix) {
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

/// The time a backup was taken, from its name (`…-20261210-131500-042[-n].db`,
/// as written by [`backup_path`]), in an order that sorts oldest first.
fn taken_at(name: &str) -> Option<(String, u32)> {
    let stem = name.strip_suffix(".db")?;
    let parts: Vec<&str> = stem.split('-').collect();
    let digits = |s: &str, n: usize| s.len() == n && s.bytes().all(|b| b.is_ascii_digit());
    (0..parts.len().saturating_sub(2)).rev().find_map(|i| {
        let (date, time, millis) = (parts[i], parts[i + 1], parts[i + 2]);
        if !(digits(date, 8) && digits(time, 6) && digits(millis, 3)) {
            return None;
        }
        let rest = &parts[i + 3..];
        let n = match rest {
            [] => 1,
            [n] if !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) => n.parse().ok()?,
            _ => return None,
        };
        Some((format!("{date}{time}{millis}"), n))
    })
}

/// Keeps the newest `keep` backups whose names start with `<kind>-` in `dir`
/// and deletes the older ones. Files of other kinds, and files whose names do
/// not carry a backup time, are never touched. `made`, the one just written,
/// is always kept. Returns what was deleted.
pub fn prune(dir: &Path, kind: &str, keep: usize, made: Option<&Path>) -> AppResult<Vec<PathBuf>> {
    if !valid_prefix(kind) {
        return Err(AppError::InvalidInput(format!("bad backup kind: {kind:?}")));
    }
    let start = format!("{kind}-");
    let mut found: Vec<((String, u32), PathBuf)> = Vec::new();
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err.into()),
    };
    for entry in entries {
        let entry = entry?;
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if !name.starts_with(&start) || !entry.file_type()?.is_file() {
            continue;
        }
        if let Some(at) = taken_at(&name) {
            found.push((at, entry.path()));
        }
    }
    // The one just made is the newest, whatever its name says: the clock may have gone back.
    found.sort_by_key(|(at, path)| (Some(path.as_path()) == made, at.clone()));
    let excess = found.len().saturating_sub(keep);
    let mut removed = Vec::new();
    for (_, path) in found.into_iter().take(excess) {
        std::fs::remove_file(&path)?;
        removed.push(path);
    }
    Ok(removed)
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
        for bad in ["", "../evil", "a b", "x/y", ".hidden", "a..b", "x\\y"] {
            assert!(
                matches!(
                    backup_path(&conn, dir.path(), bad, NOW),
                    Err(AppError::InvalidInput(_))
                ),
                "{bad:?} must be refused"
            );
        }
        // Versions are written with dots.
        let path = backup_path(&conn, dir.path(), "pre-update-0.3.0-to-0.3.1", NOW).unwrap();
        assert_eq!(
            path.file_name().unwrap().to_str().unwrap(),
            "pre-update-0.3.0-to-0.3.1-20251210-131500-042.db"
        );
    }

    #[test]
    fn the_time_a_backup_was_taken_is_read_from_its_name() {
        assert_eq!(
            taken_at("pre-update-0.3.0-to-0.3.1-20251210-131500-042.db"),
            Some(("20251210131500042".into(), 1))
        );
        assert_eq!(
            taken_at("pre-migration-v1-to-v2-20251210-131500-042-3.db"),
            Some(("20251210131500042".into(), 3))
        );
        for no_time in [
            "notes.txt",
            "pre-update-0.3.0-to-0.3.1.db",
            "pre-update-2025121-131500-042.db",
            "pre-update-20251210-131500-042-x.db",
            "pre-update-20251210-131500-042.db.tmp",
        ] {
            assert_eq!(taken_at(no_time), None, "{no_time}");
        }
    }

    #[test]
    fn pruning_keeps_the_newest_of_one_kind_and_touches_nothing_else() {
        let dir = tempfile::tempdir().unwrap();
        let names = [
            // Taken in this order (oldest first), whatever the versions in the names.
            "pre-update-0.9.0-to-0.10.0-20260101-000000-000.db",
            "pre-update-0.10.0-to-0.11.0-20260201-000000-000.db",
            "pre-update-0.2.0-to-0.3.0-20260301-000000-000.db",
            "pre-update-0.3.0-to-0.3.1-20260301-000000-000-2.db",
            "pre-update-0.3.1-to-0.4.0-20260401-120000-500.db",
            // Other kinds and unrelated files stay.
            "pre-migration-v1-to-v2-20250101-000000-000.db",
            "pre-update-notes.txt",
            "my-copy.db",
        ];
        for name in names {
            std::fs::write(dir.path().join(name), b"x").unwrap();
        }
        let removed = prune(dir.path(), "pre-update", 3, None).unwrap();
        let removed: Vec<_> = removed
            .iter()
            .map(|p| p.file_name().unwrap().to_str().unwrap().to_owned())
            .collect();
        assert_eq!(removed, [names[0], names[1]]);
        let mut left: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        let mut expected = vec![names[2], names[3], names[4], names[5], names[6], names[7]];
        expected.sort();
        assert_eq!(left, expected);

        // Fewer than `keep`: nothing goes. A missing folder is not an error.
        assert!(prune(dir.path(), "pre-update", 3, None).unwrap().is_empty());
        assert!(
            prune(&dir.path().join("none"), "pre-update", 3, None)
                .unwrap()
                .is_empty()
        );
        assert!(matches!(
            prune(dir.path(), "../x", 3, None),
            Err(AppError::InvalidInput(_))
        ));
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

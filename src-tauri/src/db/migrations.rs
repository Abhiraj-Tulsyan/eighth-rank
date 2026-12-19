//! The list of migrations, embedded into the app at compile time.
//!
//! Rules (docs/database.md): append only. A migration is frozen once merged
//! into `main` — never edit, rename, delete or reorder an entry. Tests check
//! this list against `src-tauri/migrations/` and `migrations.lock`.

use rusqlite_migration::{M, Migrations};

/// (file name, SQL) in the order they run. Version N = after entry N has run.
pub const MIGRATIONS: &[(&str, &str)] = &[
    (
        "0001_initial.sql",
        include_str!("../../migrations/0001_initial.sql"),
    ),
    (
        "0002_puzzle_progress.sql",
        include_str!("../../migrations/0002_puzzle_progress.sql"),
    ),
    (
        "0003_board_vision.sql",
        include_str!("../../migrations/0003_board_vision.sql"),
    ),
    (
        "0004_my_puzzles.sql",
        include_str!("../../migrations/0004_my_puzzles.sql"),
    ),
    (
        "0005_custom_puzzles.sql",
        include_str!("../../migrations/0005_custom_puzzles.sql"),
    ),
    (
        "0006_online_game_id.sql",
        include_str!("../../migrations/0006_online_game_id.sql"),
    ),
    (
        "0007_imported_games.sql",
        include_str!("../../migrations/0007_imported_games.sql"),
    ),
];

/// The schema version this build of the app understands.
pub const LATEST_VERSION: usize = MIGRATIONS.len();

pub fn migrations() -> Migrations<'static> {
    Migrations::new(
        MIGRATIONS
            .iter()
            .map(|(_, sql)| M::up(sql).foreign_key_check())
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::collections::BTreeMap;
    use std::path::PathBuf;

    fn migrations_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("migrations")
    }

    fn read_lock() -> BTreeMap<String, String> {
        let text = std::fs::read_to_string(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("migrations.lock"),
        )
        .expect("src-tauri/migrations.lock is missing: run `pnpm migrations:lock`");
        text.lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && !l.starts_with('#'))
            .map(|l| {
                let (name, hash) = l
                    .split_once(' ')
                    .unwrap_or_else(|| panic!("malformed lock line: {l}"));
                (name.to_string(), hash.trim().to_string())
            })
            .collect()
    }

    #[test]
    fn migration_definitions_are_valid() {
        migrations().validate().unwrap();
    }

    #[test]
    fn every_file_in_the_migrations_folder_is_registered_in_order() {
        let mut files: Vec<String> = std::fs::read_dir(migrations_dir())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .filter(|n| n.ends_with(".sql"))
            .collect();
        files.sort();
        let registered: Vec<&str> = MIGRATIONS.iter().map(|(n, _)| *n).collect();
        assert_eq!(
            files, registered,
            "src-tauri/migrations/ and MIGRATIONS in db/migrations.rs must list the same files in the same order"
        );
    }

    #[test]
    fn migration_files_are_numbered_without_gaps() {
        for (i, (name, _)) in MIGRATIONS.iter().enumerate() {
            let expected = format!("{:04}_", i + 1);
            assert!(
                name.starts_with(&expected),
                "migration #{} should start with {expected}, found {name}",
                i + 1
            );
        }
    }

    #[test]
    fn frozen_migrations_match_their_locked_checksums() {
        let lock = read_lock();
        for (name, sql) in MIGRATIONS {
            let actual = hex::encode(Sha256::digest(sql.as_bytes()));
            let locked = lock.get(*name).unwrap_or_else(|| {
                panic!("{name} is not in migrations.lock: run `pnpm migrations:lock`")
            });
            assert_eq!(
                &actual, locked,
                "{name} changed after it was locked. Frozen migrations must never be edited — write a new migration instead (docs/database.md)."
            );
        }
        for name in lock.keys() {
            assert!(
                MIGRATIONS.iter().any(|(n, _)| n == name),
                "{name} is in migrations.lock but no longer exists. Frozen migrations must never be deleted."
            );
        }
    }

    #[test]
    fn migrations_use_lf_line_endings() {
        for (name, sql) in MIGRATIONS {
            assert!(
                !sql.contains('\r'),
                "{name} contains CR characters; checksums require LF (see .gitattributes)"
            );
        }
    }
}

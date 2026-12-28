//! The upgrade guarantee (docs/database.md): a database saved by ANY released
//! version must upgrade to the latest schema with every row intact, and with a
//! verified backup taken first.
//!
//! `src-tauri/tests/fixtures/db/v<N>.db` holds a database for every schema
//! version, filled with representative data. Fixtures are frozen like
//! migrations. When you add migration N, generate its fixture in the same PR:
//!
//!     cargo test --manifest-path src-tauri/Cargo.toml --features dev-tools -- --ignored generate_fixture
//!
//! (only missing fixtures are written; existing ones are never overwritten)

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use rusqlite::types::Value;

use super::*;

/// A board as Rust names them, for the online games saved here.
const BOARD: &str = "0123456789abcdef0123456789abcdef";

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/db")
}

fn fixture_path(version: usize) -> PathBuf {
    fixtures_dir().join(format!("v{version}.db"))
}

/// Representative data for each schema version. Add a `seed_vN` when a
/// migration changes what data can be stored.
fn seed(conn: &Connection, version: usize) {
    match version {
        1 => seed_v1(conn),
        2 => {
            seed_v1(conn);
            seed_v2(conn);
        }
        3 => {
            seed_v1(conn);
            seed_v2(conn);
            seed_v3(conn);
        }
        4 => {
            seed_v1(conn);
            seed_v2(conn);
            seed_v3(conn);
            seed_v4(conn);
        }
        5 => {
            seed_v1(conn);
            seed_v2(conn);
            seed_v3(conn);
            seed_v4(conn);
            seed_v5(conn);
        }
        6 => {
            seed_v1(conn);
            seed_v2(conn);
            seed_v3(conn);
            seed_v4(conn);
            seed_v5(conn);
            seed_v6(conn);
        }
        7 => {
            seed_v1(conn);
            seed_v2(conn);
            seed_v3(conn);
            seed_v4(conn);
            seed_v5(conn);
            seed_v6(conn);
            seed_v7(conn);
        }
        v => panic!("no seed data defined for schema v{v}: add seed_v{v} in upgrade_tests.rs"),
    }
}

fn seed_v1(conn: &Connection) {
    conn.execute_batch(
        r#"
        INSERT INTO settings (key, value, updated_at) VALUES
          ('appearance.colorScheme', '"dark"', 1765000000000),
          ('board.coordinates', 'true', 1765000000001),
          ('player.name', '"Ångström ♞ 名前"', 1765000000002);
        INSERT INTO engines (id, name, path, is_bundled, options, created_at, updated_at) VALUES
          (1, 'Stockfish 19', 'bundled:stockfish', 1, '{}', 1765000000000, 1765000000000),
          (2, 'Berserk 13', '/opt/engines/berserk', 0, '{"Threads":2,"Hash":256}', 1765000000000, 1765000000100);
        "#,
    )
    .unwrap();
    conn.execute_batch(
        r#"
        INSERT INTO games (id, status, mode, white, black, engine_setup, start_fen, pgn, result, termination, ply_count, created_at, updated_at) VALUES
          ('01938a6b-0000-7000-8000-000000000001', 'finished', 'two_player', 'Alice', 'Bob', NULL, NULL,
           '1. e4 e5 2. Qh5 { risky } Nc6 (2... g6 3. Qf3) 3. Bc4 Nf6?? $4 4. Qxf7# 1-0', '1-0', 'checkmate', 7,
           1765000000000, 1765000001000),
          ('01938a6b-0000-7000-8000-000000000002', 'in_progress', 'vs_engine', 'You', 'Stockfish 19 · Level 4',
           '{"engineId":1,"level":4,"elo":1700,"movetimeMs":500}', NULL, '1. d4 d5 2. c4 *', '*', NULL, 3,
           1765000000001, 1765000001001),
          ('01938a6b-0000-7000-8000-000000000003', 'finished', 'analysis', '名前', 'Ångström', NULL,
           '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', '1. Rd8# 1-0', '1-0', 'checkmate', 1,
           1765000000002, 1765000001002);
        "#,
    )
    .unwrap();
}

fn seed_v2(conn: &Connection) {
    conn.execute_batch(
        r#"
        INSERT INTO puzzle_progress (puzzle_id, solved, attempts, first_tried_at, last_tried_at) VALUES
          ('00008', 1, 1, 1765000000000, 1765000000000),
          ('0000D', 0, 3, 1765000000100, 1765000009000),
          ('zZ9xY', 1, 2, 1765000000200, 1765000005000);
        "#,
    )
    .unwrap();
}

fn seed_v3(conn: &Connection) {
    conn.execute_batch(
        r#"
        INSERT INTO vision_sessions (id, drill, variant, side, coordinates, planned_questions, sprint_seconds, started_at, ended_at, completed) VALUES
          ('01938a6b-0000-7000-8000-0000000000b1', 'find-square', '', 'white', 'edges', 10, NULL, 1765000000000, 1765000030000, 1),
          ('01938a6b-0000-7000-8000-0000000000b2', 'distance', 'knight', 'black', 'hidden', NULL, 30, 1765000100000, 1765000130000, 1),
          ('01938a6b-0000-7000-8000-0000000000b3', 'diagonal-name', '', 'random', 'squares', 20, NULL, 1765000200000, 1765000210000, 0);
        INSERT INTO vision_answers (session_id, ordinal, side, target, prompt, given, correct, review, ms) VALUES
          ('01938a6b-0000-7000-8000-0000000000b1', 0, 'white', 'e4', 'e4', 'e4', 1, 0, 1234),
          ('01938a6b-0000-7000-8000-0000000000b1', 1, 'white', 'd5', 'd5', 'e4', 0, 0, 2950),
          ('01938a6b-0000-7000-8000-0000000000b1', 2, 'white', 'a1', 'a1', 'a1', 1, 1, 0),
          ('01938a6b-0000-7000-8000-0000000000b2', 0, 'black', 'a1', 'Na1-b2', '2', 0, 0, 4100),
          ('01938a6b-0000-7000-8000-0000000000b2', 1, 'black', 'h8', 'Nh8-g6', '1', 1, 0, 3600000),
          ('01938a6b-0000-7000-8000-0000000000b3', 0, 'white', 'b1-h7', 'b1-h7', 'a2-g8', 0, 0, 5000),
          ('01938a6b-0000-7000-8000-0000000000b3', 1, 'black', 'a1-h8', 'a1-h8', 'a1-h8', 1, 0, 2100);
        "#,
    )
    .unwrap();
}

fn seed_v4(conn: &Connection) {
    // Your puzzles: one from a game that is still saved, one whose game was
    // deleted (no such game), one learned; tries with every result.
    conn.execute_batch(
        r#"
        INSERT INTO personal_puzzles (id, game_id, game_started_at, opponent, ply, fen, position, last_move, last_move_san,
            played, kind, solution, accepted, evals, wc_lost, material_lost, theme, explanation_key, explanation_params,
            explanation_text, engine, depth, stage, status, due_on, lapses, created_at, reviewed_at) VALUES
          ('01938a6b-0000-7000-8000-0000000000d1', '01938a6b-0000-7000-8000-000000000002', 1765000000001, 'Stockfish 19 · Level 4', 4,
           'rnbqkbnr/ppp2ppp/8/3pp3/2PP4/8/PP2PPPP/RNBQKBNR w KQkq - 0 3', 'rnbqkbnr/ppp2ppp/8/3pp3/2PP4/8/PP2PPPP/RNBQKBNR w KQkq -',
           'e7e5', 'e5', 'd1a4', 'safe', '["d4e5"]', '["d4e5","c4d5","g1f3"]', '{"best":{"cp":45},"played":{"cp":-160}}',
           0.27, 0, 'position', 'betterMove', '{"best":"dxe5","before":56,"after":29}',
           'dxe5 was better: your winning chances went from 56% to 29%.', 'Stockfish 19', 18, 2, 'active', '2026-12-18', 1,
           1765000002000, 1765000003000),
          ('01938a6b-0000-7000-8000-0000000000d2', '01938a6b-0000-7000-8000-0000000000ff', NULL, 'Stockfish 19 · Level 1 名前', 12,
           '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 30', '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - -', NULL, NULL, 'g1f1', 'win',
           '["d1d8"]', '["d1d8"]', '{"best":{"mate":1}}', 0.02, 0, 'mate', 'missedMate', '{"best":"Rd8#","mateIn":1}',
           'Rd8# was mate in one.', 'Stockfish 19', 18, 0, 'active', '2026-12-11', 0, 1765000004000, NULL),
          ('01938a6b-0000-7000-8000-0000000000d3', NULL, NULL, 'Berserk 13 · Level 8', 30,
           'r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2R1/PqP3PP/7K w - - 0 25', 'r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2R1/PqP3PP/7K w - -', 'f2g3', 'Bxg3',
           'h2g3', 'win', '["e6e7","b2b1","b3c1"]', '["e6e7"]', '{}', 0.61, 5, 'win', 'betterMove', '{}', 'Re7 was better.',
           'Berserk 13', 22, 6, 'learned', NULL, 3, 1765000005000, 1765000009000);
        INSERT INTO personal_puzzle_reviews (id, puzzle_id, reviewed_at, reviewed_on, result, time_ms, stage_before, stage_after) VALUES
          (1, '01938a6b-0000-7000-8000-0000000000d1', 1765000002500, '2026-12-11', 'missed', 61000, 0, 0),
          (2, '01938a6b-0000-7000-8000-0000000000d1', 1765000002800, '2026-12-12', 'with_hint', 15000, 0, 0),
          (3, '01938a6b-0000-7000-8000-0000000000d1', 1765000003000, '2026-12-13', 'first_try', 4000, 0, 1),
          (4, '01938a6b-0000-7000-8000-0000000000d3', 1765000009000, '2027-02-13', 'first_try', 0, 5, 6);
        "#,
    )
    .unwrap();
}

fn seed_v5(conn: &Connection) {
    // Puzzles you made: a mate in one with a note, a longer line with a
    // promotion and no note, an edited one, two sharing a name, one for Black.
    conn.execute_batch(
        r#"
        INSERT INTO custom_puzzles (id, format, name, note, fen, side, solution, created_at, updated_at) VALUES
          ('01938a6b-0000-7000-8000-0000000000f1', 1, 'Mate on f7',
           'Scholar''s mate: the queen and the bishop aim at f7.',
           'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', 'white',
           '{"v":1,"line":["h5f7"]}', 1765000010000, 1765000010000),
          ('01938a6b-0000-7000-8000-0000000000f2', 1, 'Ångström ♞ 名前', NULL,
           '8/4P1k1/8/8/8/8/6K1/8 w - - 0 60', 'white', '{"v":1,"line":["e7e8q","g7f6","e8e5"]}',
           1765000011000, 1765000019000),
          ('01938a6b-0000-7000-8000-0000000000f3', 1, 'Back rank', NULL,
           '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 30', 'white', '{"v":1,"line":["d1d8"]}',
           1765000012000, 1765000012000),
          ('01938a6b-0000-7000-8000-0000000000f4', 1, 'Back rank', 'Black this time',
           '3r2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 30', 'black', '{"v":1,"line":["d8d1"]}',
           1765000013000, 1765000013000);
        "#,
    )
    .unwrap();
}

fn seed_v6(conn: &Connection) {
    // Online games with their online game ids: a game and its rematch, on one
    // board (its id and its name, which only this computer knows).
    conn.execute_batch(
        r#"
        INSERT INTO games (id, status, mode, white, black, engine_setup, start_fen, pgn, result, termination, ply_count, online_game_id, online_board, name, created_at, updated_at) VALUES
          ('01938a6b-0000-7000-8000-0000000000e1', 'finished', 'two_player', 'You', 'Friend',
           '{"opponent":"online","timeControl":{"minutes":5,"increment":3},"color":"white","protocol":2}', NULL,
           '[TimeControl "300+3"] 1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0', '1-0', 'Checkmate — White wins', 7,
           '9f86d081884c7d659a2feaa0c55ad015', '6b86b273ff34fce19d6b804eff5a3f57', 'Tuesday blitz ♞', 1765000300000, 1765000360000),
          ('01938a6b-0000-7000-8000-0000000000e2', 'in_progress', 'two_player', 'Friend', 'You',
           '{"opponent":"online","timeControl":{"minutes":5,"increment":3},"color":"black","protocol":2}', NULL,
           '[TimeControl "300+3"] 1. d4 d5 *', '*', NULL, 2,
           '3e23e8160039594a33894f6564e1b134', '6b86b273ff34fce19d6b804eff5a3f57', 'Tuesday blitz ♞', 1765000370000, 1765000380000);
        "#,
    )
    .unwrap();
}

fn seed_v7(conn: &Connection) {
    // A connected Chess.com account and a game brought in for it.
    conn.execute_batch(
        r#"
        INSERT INTO game_accounts (source, account_id, username, last_end_time, last_game_id, connected_at, synced_at) VALUES
          ('chesscom', '41474230', 'erik', 1765000500000, 'live/150000001', 1765000400000, 1765000450000);
        INSERT INTO games (id, status, mode, white, black, engine_setup, start_fen, pgn, result, termination, ply_count, source, source_id, source_account, created_at, updated_at) VALUES
          ('01938a6b-0000-7000-8000-0000000000f1', 'finished', 'analysis', 'erik', 'Hikaru',
           '{"source":"chesscom","playerColor":"white","timeClass":"blitz","timeControl":"180+2","rated":true,"whiteRating":2100,"blackRating":3200}', NULL,
           '[Event "Live Chess"] [Site "Chess.com"] 1. e4 e5 2. Nf3 Nc6 1-0', '1-0', 'Black resigned — White wins', 4,
           'chesscom', 'live/150000001', '41474230', 1765000300000, 1765000500000);
        "#,
    )
    .unwrap();
}

/// Builds the fixture for `version` by running migrations 1..=version only.
fn build_fixture(version: usize, dest: &Path) {
    let mut conn = Connection::open_in_memory().unwrap();
    migrations::migrations()
        .to_version(&mut conn, version)
        .unwrap();
    seed(&conn, version);
    conn.execute("VACUUM INTO ?1", [dest.to_str().unwrap()])
        .unwrap();
}

/// A tool, not a test (the `dev-tools` feature): writes the missing fixtures.
#[cfg(feature = "dev-tools")]
#[test]
#[ignore = "run explicitly to create the fixture for a new schema version"]
fn generate_fixture() {
    std::fs::create_dir_all(fixtures_dir()).unwrap();
    for version in 1..=migrations::LATEST_VERSION {
        let path = fixture_path(version);
        if path.exists() {
            println!("{} exists (frozen), skipped", path.display());
        } else {
            build_fixture(version, &path);
            println!("wrote {}", path.display());
        }
    }
}

#[test]
fn every_schema_version_has_a_committed_fixture() {
    for version in 1..=migrations::LATEST_VERSION {
        assert!(
            fixture_path(version).is_file(),
            "missing {}: generate it with `cargo test --features dev-tools -- --ignored generate_fixture` and commit it",
            fixture_path(version).display()
        );
    }
}

#[test]
fn committed_fixtures_have_the_schema_version_in_their_name() {
    for version in 1..=migrations::LATEST_VERSION {
        let conn = Connection::open(fixture_path(version)).unwrap();
        assert_eq!(user_version(&conn).unwrap(), version);
    }
}

type Snapshot = BTreeMap<String, (Vec<String>, Vec<Vec<Value>>)>;

/// Every table, its columns, and every row (ordered by rowid / primary key).
fn snapshot(conn: &Connection) -> Snapshot {
    let mut tables = conn
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .unwrap();
    let names: Vec<String> = tables
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    names
        .into_iter()
        .map(|table| {
            let rows = select_columns(conn, &table, None);
            (table, rows)
        })
        .collect()
}

/// Reads `columns` (or all columns) of `table`, ordered by the first column.
fn select_columns(
    conn: &Connection,
    table: &str,
    columns: Option<&[String]>,
) -> (Vec<String>, Vec<Vec<Value>>) {
    let cols: Vec<String> = match columns {
        Some(c) => c.to_vec(),
        None => {
            let mut stmt = conn
                .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
                .unwrap();
            stmt.query_map([], |r| r.get(0))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap()
        }
    };
    let list = cols
        .iter()
        .map(|c| format!("\"{c}\""))
        .collect::<Vec<_>>()
        .join(", ");
    let mut stmt = conn
        .prepare(&format!("SELECT {list} FROM \"{table}\" ORDER BY 1"))
        .unwrap();
    let n = cols.len();
    let rows = stmt
        .query_map([], |r| {
            (0..n)
                .map(|i| r.get::<_, Value>(i))
                .collect::<Result<Vec<_>, _>>()
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    (cols, rows)
}

#[test]
fn upgrading_every_fixture_keeps_every_row_and_takes_a_verified_backup() {
    for version in 1..=migrations::LATEST_VERSION {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join(DB_FILE_NAME);
        std::fs::copy(fixture_path(version), &db_path).unwrap();
        let before = snapshot(&Connection::open(&db_path).unwrap());
        assert!(
            before.values().any(|(_, rows)| !rows.is_empty()),
            "fixture v{version} has no data to protect"
        );

        let backups = dir.path().join(BACKUPS_DIR_NAME);
        let (conn, report) = open(&db_path, &backups, 1_765_372_500_042).unwrap();

        // 1. Now on the latest schema.
        assert_eq!(
            report.schema_version,
            migrations::LATEST_VERSION,
            "fixture v{version}"
        );
        assert_eq!(user_version(&conn).unwrap(), migrations::LATEST_VERSION);

        // 2. A verified backup was taken if (and only if) migrations ran.
        if version < migrations::LATEST_VERSION {
            assert_eq!(report.migrated_from, Some(version));
            let backup = report
                .backup
                .as_ref()
                .expect("a backup must be taken before migrating");
            backup::verify_backup(backup, version).unwrap();
            assert_eq!(
                snapshot(&Connection::open(backup).unwrap()),
                before,
                "the backup must equal the pre-upgrade data exactly"
            );
        } else {
            assert_eq!(report.migrated_from, None);
            assert_eq!(report.backup, None);
        }

        // 3. Every original row is still there with the same values in its
        //    original columns. (Migrations may add columns or tables; they may
        //    never lose rows or change existing values. A migration that has
        //    to transform data must add an explicit expectation here.)
        for (table, (columns, rows)) in &before {
            let (_, after_rows) = select_columns(&conn, table, Some(columns));
            assert_eq!(
                &after_rows, rows,
                "table {table} changed when upgrading from v{version}"
            );
        }

        // 4. Healthy afterwards.
        integrity_check(&conn).unwrap();
        foreign_key_check(&conn).unwrap();
    }
}

/// Files in a backups folder, sorted.
fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn after_a_migration_only_the_newest_three_pre_migration_backups_are_kept() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join(DB_FILE_NAME);
    std::fs::copy(fixture_path(1), &db_path).unwrap();
    let backups = dir.path().join(BACKUPS_DIR_NAME);
    std::fs::create_dir_all(&backups).unwrap();
    // Three older pre-migration backups, and files of other kinds.
    for name in [
        "pre-migration-v1-to-v2-20240101-000000-000.db",
        "pre-migration-v1-to-v2-20240601-000000-000.db",
        "pre-migration-v2-to-v3-20250101-000000-000.db",
        "pre-update-0.3.0-to-0.3.1-20230101-000000-000.db",
        "my-own-copy.db",
    ] {
        std::fs::write(backups.join(name), b"x").unwrap();
    }

    let (_conn, report) = open(&db_path, &backups, 1_765_372_500_042).unwrap();
    let new_backup = report.backup.expect("a backup before migrating");
    let new_name = new_backup
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    assert!(new_name.starts_with(&format!(
        "pre-migration-v1-to-v{}-20251210-",
        migrations::LATEST_VERSION
    )));
    let mut expected = vec![
        "my-own-copy.db".to_owned(),
        "pre-migration-v1-to-v2-20240601-000000-000.db".to_owned(),
        "pre-migration-v2-to-v3-20250101-000000-000.db".to_owned(),
        new_name,
        "pre-update-0.3.0-to-0.3.1-20230101-000000-000.db".to_owned(),
    ];
    expected.sort();
    assert_eq!(
        names_in(&backups),
        expected,
        "only the oldest pre-migration backup goes"
    );
}

#[test]
fn the_backup_just_made_is_kept_when_the_clock_went_back() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join(DB_FILE_NAME);
    std::fs::copy(fixture_path(1), &db_path).unwrap();
    let backups = dir.path().join(BACKUPS_DIR_NAME);
    std::fs::create_dir_all(&backups).unwrap();
    // Made while the computer's clock was ahead (2027); it says December 2025 now.
    for month in 1..=3 {
        std::fs::write(
            backups.join(format!(
                "pre-migration-v1-to-v2-20270{month}01-000000-000.db"
            )),
            b"x",
        )
        .unwrap();
    }
    let (_conn, report) = open(&db_path, &backups, 1_765_372_500_042).unwrap();
    let made = report.backup.expect("a backup before migrating");
    assert!(made.exists(), "{} is gone", made.display());
    assert_eq!(names_in(&backups).len(), 3);
}

#[test]
fn without_a_migration_no_backup_is_removed() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join(DB_FILE_NAME);
    std::fs::copy(fixture_path(migrations::LATEST_VERSION), &db_path).unwrap();
    let backups = dir.path().join(BACKUPS_DIR_NAME);
    std::fs::create_dir_all(&backups).unwrap();
    for day in 1..=5 {
        std::fs::write(
            backups.join(format!("pre-migration-v1-to-v2-2024010{day}-000000-000.db")),
            b"x",
        )
        .unwrap();
    }
    let (_conn, report) = open(&db_path, &backups, 1_765_372_500_042).unwrap();
    assert_eq!(report.backup, None);
    assert_eq!(names_in(&backups).len(), 5);
}

#[test]
fn simulated_upgrade_from_an_older_schema_backs_up_first() {
    // Exercises the backup path even while only one migration exists: build a
    // database at v1, pretend the app knows one more migration, and upgrade.
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join(DB_FILE_NAME);
    build_fixture(1, &db_path);
    let before = snapshot(&Connection::open(&db_path).unwrap());

    let mut extended: Vec<rusqlite_migration::M> = migrations::MIGRATIONS
        .iter()
        .map(|(_, sql)| rusqlite_migration::M::up(sql))
        .collect();
    extended.push(rusqlite_migration::M::up(
        "ALTER TABLE games ADD COLUMN opening_name TEXT; CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT;",
    ));
    let extended = rusqlite_migration::Migrations::new(extended);

    let mut conn = Connection::open(&db_path).unwrap();
    let backups = dir.path().join(BACKUPS_DIR_NAME);
    let dest = backup::backup_path(&conn, &backups, "pre-migration-v1-to-v2", 1).unwrap();
    backup::backup_verified(&conn, &dest).unwrap();
    extended.to_latest(&mut conn).unwrap();

    assert_eq!(user_version(&conn).unwrap(), migrations::LATEST_VERSION + 1);
    assert_eq!(snapshot(&Connection::open(&dest).unwrap()), before);
    for (table, (columns, rows)) in &before {
        assert_eq!(
            &select_columns(&conn, table, Some(columns)).1,
            rows,
            "{table}"
        );
    }
}

#[test]
fn a_failing_migration_rolls_back_completely() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join(DB_FILE_NAME);
    build_fixture(1, &db_path);
    let before = snapshot(&Connection::open(&db_path).unwrap());

    let mut broken: Vec<rusqlite_migration::M> = migrations::MIGRATIONS
        .iter()
        .map(|(_, sql)| rusqlite_migration::M::up(sql))
        .collect();
    // Half succeeds, then fails: the first statement must be undone too.
    broken.push(rusqlite_migration::M::up(
        "DELETE FROM games; CREATE TABLE oops (x INTEGER) STRICT; THIS IS NOT SQL;",
    ));
    let mut conn = Connection::open(&db_path).unwrap();
    assert!(
        rusqlite_migration::Migrations::new(broken)
            .to_latest(&mut conn)
            .is_err()
    );

    assert_eq!(user_version(&conn).unwrap(), 1);
    assert_eq!(
        snapshot(&conn),
        before,
        "nothing may change when a migration fails"
    );
}

#[test]
fn seed_data_round_trips_through_the_fixture() {
    // Guards the fixture itself: the values we promise to keep are really there.
    let conn = Connection::open(fixture_path(1)).unwrap();
    let name: String = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'player.name'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(name, "\"Ångström ♞ 名前\"");
    let pgn: String = conn
        .query_row(
            "SELECT pgn FROM games WHERE id = '01938a6b-0000-7000-8000-000000000001'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(pgn.contains("{ risky }") && pgn.contains("(2... g6 3. Qf3)") && pgn.contains("$4"));
    let options: String = conn
        .query_row("SELECT options FROM engines WHERE id = 2", [], |r| r.get(0))
        .unwrap();
    assert_eq!(options, r#"{"Threads":2,"Hash":256}"#);
}

#[test]
fn upgrading_from_v3_adds_your_puzzles_empty_and_keeps_everything_else() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join(DB_FILE_NAME);
    std::fs::copy(fixture_path(3), &db_path).unwrap();
    let backups = dir.path().join(BACKUPS_DIR_NAME);
    let (conn, report) = open(&db_path, &backups, 1_765_372_500_042).unwrap();
    assert_eq!(report.migrated_from, Some(3));
    let backup = report.backup.expect("a backup before adding the tables");
    assert!(
        backup
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with(&format!(
                "pre-migration-v3-to-v{}-",
                migrations::LATEST_VERSION
            ))
    );
    for table in ["personal_puzzles", "personal_puzzle_reviews"] {
        let rows: i64 = conn
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 0, "{table}");
    }
    // The games and progress of v3 are all there to make puzzles from.
    assert_eq!(super::games::count(&conn).unwrap(), 3);
    assert_eq!(super::my_puzzles::list(&conn).unwrap(), []);
}

#[test]
fn upgrading_from_v4_adds_your_own_puzzles_empty_and_keeps_everything_else() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join(DB_FILE_NAME);
    std::fs::copy(fixture_path(4), &db_path).unwrap();
    let backups = dir.path().join(BACKUPS_DIR_NAME);
    let (conn, report) = open(&db_path, &backups, 1_765_372_500_042).unwrap();
    assert_eq!(report.migrated_from, Some(4));
    let backup = report.backup.expect("a backup before adding the table");
    assert!(
        backup
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with(&format!(
                "pre-migration-v4-to-v{}-",
                migrations::LATEST_VERSION
            ))
    );
    assert_eq!(super::custom_puzzles::list(&conn).unwrap(), []);
    // Everything of v4 is there: the games and the puzzles from them.
    assert_eq!(super::games::count(&conn).unwrap(), 3);
    assert_eq!(super::my_puzzles::list(&conn).unwrap().len(), 3);
}

#[test]
fn puzzles_made_with_schema_v5_are_listed() {
    // The upgrade fixture holds puzzles written by the first schema that had them.
    let conn = Connection::open(fixture_path(5)).unwrap();
    let all = super::custom_puzzles::list(&conn).unwrap();
    let names: Vec<&str> = all.iter().map(|p| p.name.as_str()).collect();
    assert_eq!(
        names,
        ["Back rank", "Back rank", "Ångström ♞ 名前", "Mate on f7"],
        "the newest first"
    );
    assert_eq!(all[0].note.as_deref(), Some("Black this time"));
    assert_eq!(all[0].side, super::custom_puzzles::Side::Black);
    assert_eq!(all[2].solution.line, ["e7e8q", "g7f6", "e8e5"]);
    assert!(
        all.iter()
            .all(|p| p.problem.is_none() && p.format == 1 && p.solution.v == 1),
        "every puzzle of the fixture is well formed and of format 1"
    );
    assert_eq!(
        (all[2].created_at, all[2].updated_at),
        (1_765_000_011_000, 1_765_000_019_000)
    );
    assert_eq!(
        all[3].note.as_deref(),
        Some("Scholar's mate: the queen and the bishop aim at f7.")
    );
}

#[test]
fn upgrading_from_v5_gives_each_online_game_a_placeholder_and_keeps_every_game() {
    // What 0.7.0 saved (schema 5): two online games (with no id then), a game
    // here, a game against the computer and a free board.
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join(DB_FILE_NAME);
    {
        let mut conn = Connection::open(&db_path).unwrap();
        migrations::migrations().to_version(&mut conn, 5).unwrap();
        conn.execute_batch(
            r#"
            INSERT INTO games (id, status, mode, white, black, engine_setup, pgn, result, ply_count, created_at, updated_at) VALUES
              ('01938a6b-0000-7000-8000-0000000000a1', 'finished', 'two_player', 'You', 'Friend',
               '{"opponent":"online","timeControl":{"minutes":5,"increment":3},"color":"white","protocol":2}',
               '1. e4 e5 0-1', '0-1', 2, 1, 2),
              ('01938a6b-0000-7000-8000-0000000000a2', 'in_progress', 'two_player', 'Friend', 'You',
               '{"opponent":"online","timeControl":{"minutes":3,"increment":2},"color":"black","protocol":1}',
               '1. d4 *', '*', 1, 3, 4),
              ('01938a6b-0000-7000-8000-0000000000a3', 'finished', 'two_player', 'Alice', 'Bob',
               '{"opponent":"friend","timeControl":null,"turnBoard":false}', '1. f3 e5 2. g4 Qh4# 0-1', '0-1', 4, 5, 6),
              ('01938a6b-0000-7000-8000-0000000000a4', 'in_progress', 'vs_engine', 'You', 'Stockfish 19 · Level 4',
               '{"level":4,"playerColor":"white"}', '1. e4 *', '*', 1, 7, 8),
              ('01938a6b-0000-7000-8000-0000000000a5', 'in_progress', 'two_player', 'White', 'Black', NULL, '*', '*', 0, 9, 10);
            "#,
        )
        .unwrap();
    }
    let before = snapshot(&Connection::open(&db_path).unwrap());
    let (conn, report) = open(
        &db_path,
        &dir.path().join(BACKUPS_DIR_NAME),
        1_765_372_500_042,
    )
    .unwrap();
    assert_eq!(report.migrated_from, Some(5));
    // Every game is there as it was.
    let (columns, rows) = &before["games"];
    assert_eq!(&select_columns(&conn, "games", Some(columns)).1, rows);
    // The two online games have a placeholder each; no other game has an id.
    let mut stmt = conn
        .prepare("SELECT id, online_game_id FROM games ORDER BY id")
        .unwrap();
    let ids: Vec<(String, Option<String>)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let game = |n: u32| format!("01938a6b-0000-7000-8000-0000000000a{n}");
    assert_eq!(
        ids,
        vec![
            (game(1), Some(format!("legacy-{}", game(1)))),
            (game(2), Some(format!("legacy-{}", game(2)))),
            (game(3), None),
            (game(4), None),
            (game(5), None),
        ]
    );
    // Listed as before: the online games marked online (the newest first).
    let marks: Vec<bool> = super::games::list(&conn, 10, 0, None, None)
        .unwrap()
        .iter()
        .map(|g| g.online)
        .collect();
    assert_eq!(marks, [false, false, false, true, true]);
    // No board on this computer is known for them: no name.
    let names: Vec<Option<String>> = super::games::list(&conn, 10, 0, None, None)
        .unwrap()
        .into_iter()
        .map(|g| g.name)
        .collect();
    assert_eq!(names, [None, None, None, None, None]);
    // A game half played in 0.7.0 is never taken over: a 0.8.0 save is a game of
    // its own, and a placeholder can neither be saved under nor changed.
    let new_game = super::games::GameInput {
        id: None,
        status: "in_progress".into(),
        mode: "two_player".into(),
        white: "Friend".into(),
        black: "You".into(),
        engine_setup_json: Some(
            r#"{"opponent":"online","timeControl":{"minutes":3,"increment":2},"color":"black","protocol":2}"#.into(),
        ),
        start_fen: None,
        pgn: "1. d4 d5 *".into(),
        result: "*".into(),
        termination: None,
        ply_count: 2,
    };
    let placeholder = format!("legacy-{}", game(2));
    assert!(super::games::save_online(&conn, &new_game, &placeholder, BOARD, "Rahul", 11).is_err());
    let row = super::games::save_online(
        &conn,
        &new_game,
        "9f86d081884c7d659a2feaa0c55ad015",
        BOARD,
        "Rahul",
        11,
    )
    .unwrap();
    // A new row, not the 0.7.0 game's: compared whole (a new id is random, and one in 256
    // ends in "a2" too: this test once failed so on Windows).
    assert_ne!(row, "01938a6b-0000-7000-8000-0000000000a2");
    // The new game has its board's name; the old ones keep none.
    let found = super::games::list(&conn, 10, 0, None, Some("rahul")).unwrap();
    assert_eq!(
        found
            .iter()
            .map(|g| (g.id.as_str(), g.name.as_deref()))
            .collect::<Vec<_>>(),
        [(row.as_str(), Some("Rahul"))]
    );
    assert!(
        conn.execute(
            "UPDATE games SET online_game_id = '9f86d081884c7d659a2feaa0c55ad01f' WHERE id = ?1",
            [game(2)],
        )
        .is_err()
    );
    assert_eq!(super::games::count(&conn).unwrap(), 6);
    // The game continued at start is still the one against the computer.
    assert_eq!(
        super::games::latest_unfinished(&conn, None)
            .unwrap()
            .unwrap()
            .id,
        game(4)
    );
}

#[test]
fn upgrading_from_v6_keeps_every_game_as_played_here_and_connects_no_account() {
    use super::games::{GameOpponent, list};
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join(DB_FILE_NAME);
    std::fs::copy(fixture_path(6), &db_path).unwrap();
    let (conn, report) = open(
        &db_path,
        &dir.path().join(BACKUPS_DIR_NAME),
        1_765_372_500_042,
    )
    .unwrap();
    assert_eq!(report.migrated_from, Some(6));
    let all = list(&conn, 500, 0, None, None).unwrap();
    assert!(!all.is_empty());
    assert_eq!(
        list(&conn, 500, 0, Some(GameOpponent::Here), None).unwrap(),
        all
    );
    assert_eq!(
        list(&conn, 500, 0, Some(GameOpponent::Chesscom), None).unwrap(),
        []
    );
    assert_eq!(super::imports::account(&conn, "chesscom").unwrap(), None);
}

#[test]
fn a_chesscom_account_and_its_games_saved_with_schema_v7_are_read() {
    use super::games::{GameOpponent, list};
    let conn = Connection::open(fixture_path(7)).unwrap();
    let account = super::imports::account(&conn, "chesscom").unwrap().unwrap();
    assert_eq!(
        (
            account.account_id.as_str(),
            account.username.as_str(),
            account.last_end_time,
            account.last_game_id.as_deref(),
            account.connected_at,
            account.synced_at
        ),
        (
            "41474230",
            "erik",
            Some(1_765_000_500_000),
            Some("live/150000001"),
            1_765_000_400_000,
            Some(1_765_000_450_000)
        )
    );
    let games = list(&conn, 500, 0, Some(GameOpponent::Chesscom), None).unwrap();
    assert_eq!(games.len(), 1);
    let g = &games[0];
    assert_eq!(
        (
            g.white.as_str(),
            g.black.as_str(),
            g.result.as_str(),
            g.mode.as_str()
        ),
        ("erik", "Hikaru", "1-0", "analysis")
    );
    assert_eq!(g.source_id.as_deref(), Some("live/150000001"));
    assert!(
        g.source_details_json
            .as_deref()
            .unwrap()
            .contains(r#""whiteRating":2100"#)
    );
    assert!(
        list(&conn, 500, 0, Some(GameOpponent::Here), None)
            .unwrap()
            .iter()
            .all(|h| h.source.is_none())
    );
}

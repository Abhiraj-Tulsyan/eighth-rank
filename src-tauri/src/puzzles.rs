//! The puzzle collection: puzzles chosen from the lichess database by
//! `scripts/select-puzzles.mjs`, shipped as `resources/puzzles.tsv.gz`, and
//! loaded into their own SQLite file (`puzzles.db`) the first time they are
//! needed, or again when an update ships a different set.
//!
//! Only puzzles live here; what you did with them is in the user database
//! (`db::puzzles`), so a new puzzle set never touches your progress.

use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};

use flate2::read::GzDecoder;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::{AppError, AppResult};

pub const STORE_FILE_NAME: &str = "puzzles.db";
const HEADER: &str = "id\tfen\tmoves\trating\tthemes";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Puzzle {
    pub id: String,
    /// The position before the opponent's move that sets the puzzle.
    pub fen: String,
    /// UCI moves: the opponent's first, then yours and theirs in turn.
    pub moves: Vec<String>,
    pub rating: i64,
    pub themes: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PuzzleFilter {
    pub min_rating: i64,
    pub max_rating: i64,
    /// Every one of these themes (lichess names, e.g. "fork", "endgame").
    pub themes: Vec<String>,
    /// Varies the order; the same seed gives the same puzzles.
    pub seed: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeCount {
    pub theme: String,
    pub count: i64,
}

pub struct PuzzleStore {
    conn: Connection,
}

impl PuzzleStore {
    /// Opens the store at `path`, (re)building it from `source` if it is missing or older.
    pub fn open(path: &Path, source: &Path) -> AppResult<PuzzleStore> {
        let source_hash = sha256_of(source)?;
        if path.exists() {
            let conn = Connection::open(path)?;
            let built_from: Option<String> = conn
                .query_row(
                    "SELECT value FROM meta WHERE key = 'source_sha256'",
                    [],
                    |r| r.get(0),
                )
                .optional()
                .unwrap_or(None);
            if built_from.as_deref() == Some(source_hash.as_str()) {
                return Ok(PuzzleStore { conn });
            }
            drop(conn);
        }
        build(path, source, &source_hash)?;
        Ok(PuzzleStore {
            conn: Connection::open(path)?,
        })
    }

    pub fn count(&self) -> AppResult<i64> {
        Ok(self
            .conn
            .query_row("SELECT COUNT(*) FROM puzzles", [], |r| r.get(0))?)
    }

    /// Up to `limit` puzzles matching `filter`, in an order set by its seed.
    pub fn candidates(&self, filter: &PuzzleFilter, limit: usize) -> AppResult<Vec<Puzzle>> {
        let mut sql = String::from(
            "SELECT id, fen, moves, rating, themes FROM puzzles WHERE rating BETWEEN ?1 AND ?2",
        );
        for i in 0..filter.themes.len() {
            sql.push_str(&format!(
                " AND instr(' ' || themes || ' ', ' ' || ?{} || ' ') > 0",
                i + 4
            ));
        }
        // A cheap, repeatable shuffle: Knuth's multiplicative hash of the row number, plus the seed.
        sql.push_str(" ORDER BY (rowid * 2654435761 + ?3) % 4294967296 LIMIT ");
        sql.push_str(&limit.to_string());
        let mut values: Vec<rusqlite::types::Value> = vec![
            filter.min_rating.into(),
            filter.max_rating.into(),
            i64::from(filter.seed).into(),
        ];
        values.extend(filter.themes.iter().map(|t| t.clone().into()));
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(values), |r| {
                Ok(Puzzle {
                    id: r.get(0)?,
                    fen: r.get(1)?,
                    moves: r
                        .get::<_, String>(2)?
                        .split(' ')
                        .map(String::from)
                        .collect(),
                    rating: r.get(3)?,
                    themes: r
                        .get::<_, String>(4)?
                        .split(' ')
                        .map(String::from)
                        .collect(),
                })
            })?
            .collect::<Result<_, _>>()?;
        Ok(rows)
    }

    /// The first puzzle matching `filter` that is not in `solved` (or the first one, if all are).
    pub fn next(
        &self,
        filter: &PuzzleFilter,
        solved: impl Fn(&[String]) -> AppResult<HashSet<String>>,
    ) -> AppResult<Option<Puzzle>> {
        let candidates = self.candidates(filter, 200)?;
        let ids: Vec<String> = candidates.iter().map(|p| p.id.clone()).collect();
        let done = solved(&ids)?;
        Ok(candidates
            .iter()
            .find(|p| !done.contains(&p.id))
            .or(candidates.first())
            .cloned())
    }

    /// Every theme and how many puzzles have it, most common first.
    pub fn themes(&self) -> AppResult<Vec<ThemeCount>> {
        let mut stmt = self
            .conn
            .prepare("SELECT theme, count FROM themes ORDER BY count DESC, theme")?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ThemeCount {
                    theme: r.get(0)?,
                    count: r.get(1)?,
                })
            })?
            .collect::<Result<_, _>>()?;
        Ok(rows)
    }

    /// How many puzzles have a rating in `min..=max`.
    pub fn count_rated(&self, min: i64, max: i64) -> AppResult<i64> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM puzzles WHERE rating BETWEEN ?1 AND ?2",
            params![min, max],
            |r| r.get(0),
        )?)
    }

    /// The ratings of the puzzles in `ids` that exist in this set.
    pub fn ratings_of(&self, ids: &[String]) -> AppResult<Vec<i64>> {
        let mut stmt = self
            .conn
            .prepare_cached("SELECT rating FROM puzzles WHERE id = ?1")?;
        let mut ratings = Vec::new();
        for id in ids {
            if let Some(r) = stmt.query_row([id], |r| r.get(0)).optional()? {
                ratings.push(r);
            }
        }
        Ok(ratings)
    }
}

fn sha256_of(path: &Path) -> AppResult<String> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}

/// Builds the store in a temporary file and renames it into place when complete,
/// so a crash mid-way never leaves a half-built puzzle set.
fn build(path: &Path, source: &Path, source_hash: &str) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp: PathBuf = path.with_extension("db.building");
    let _ = std::fs::remove_file(&tmp);
    {
        let mut conn = Connection::open(&tmp)?;
        conn.execute_batch(
            "PRAGMA journal_mode = OFF;
             PRAGMA synchronous = OFF;
             CREATE TABLE puzzles (
               id     TEXT    PRIMARY KEY,
               fen    TEXT    NOT NULL,
               moves  TEXT    NOT NULL,
               rating INTEGER NOT NULL,
               themes TEXT    NOT NULL
             ) STRICT;
             CREATE INDEX puzzles_by_rating ON puzzles (rating);
             CREATE TABLE themes (theme TEXT PRIMARY KEY, count INTEGER NOT NULL) STRICT;
             CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;",
        )?;
        let tx = conn.transaction()?;
        {
            let mut insert = tx.prepare(
                "INSERT INTO puzzles (id, fen, moves, rating, themes) VALUES (?1, ?2, ?3, ?4, ?5)",
            )?;
            let mut lines = BufReader::new(GzDecoder::new(std::fs::File::open(source)?)).lines();
            let header = lines.next().transpose()?.unwrap_or_default();
            if header != HEADER {
                return Err(AppError::InvalidInput(format!(
                    "not a puzzle set: {}",
                    source.display()
                )));
            }
            let mut counts: std::collections::BTreeMap<String, i64> = Default::default();
            for line in lines {
                let line = line?;
                let fields: Vec<&str> = line.split('\t').collect();
                let [id, fen, moves, rating, themes] = fields[..] else {
                    return Err(AppError::InvalidInput(format!("bad puzzle line: {line}")));
                };
                let rating: i64 = rating
                    .parse()
                    .map_err(|_| AppError::InvalidInput(format!("bad puzzle rating: {line}")))?;
                insert.execute(params![id, fen, moves, rating, themes])?;
                for theme in themes.split(' ').filter(|t| !t.is_empty()) {
                    *counts.entry(theme.to_string()).or_default() += 1;
                }
            }
            let mut theme = tx.prepare("INSERT INTO themes (theme, count) VALUES (?1, ?2)")?;
            for (name, count) in counts {
                theme.execute(params![name, count])?;
            }
            tx.execute(
                "INSERT INTO meta (key, value) VALUES ('source_sha256', ?1)",
                [source_hash],
            )?;
        }
        tx.commit()?;
    }
    std::fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::Compression;
    use flate2::write::GzEncoder;
    use std::io::Write;

    const SET: &str = "id\tfen\tmoves\trating\tthemes
p1\t6k1/5ppp/8/8/8/8/5PPP/R5K1 b - - 0 1\th7h6 a1a8\t600\tmateIn1 endgame oneMove backRankMate
p2\tr1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3\tf1c4 g8f6 f3g5\t1200\topening fork short
p3\t8/8/8/8/8/5k2/6p1/6K1 w - - 0 1\tg1g2 f3e2 g2g1\t1500\tendgame pawnEndgame
p4\tr1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3\tf1b5 a7a6 b5c6\t2300\tmiddlegame fork
";

    fn gz(text: &str, dir: &Path, name: &str) -> PathBuf {
        let path = dir.join(name);
        let mut enc = GzEncoder::new(
            std::fs::File::create(&path).unwrap(),
            Compression::default(),
        );
        enc.write_all(text.as_bytes()).unwrap();
        enc.finish().unwrap();
        path
    }

    fn filter(min: i64, max: i64, themes: &[&str], seed: u32) -> PuzzleFilter {
        PuzzleFilter {
            min_rating: min,
            max_rating: max,
            themes: themes.iter().map(|t| t.to_string()).collect(),
            seed,
        }
    }

    #[test]
    fn builds_from_the_bundled_set_once_and_rebuilds_when_it_changes() {
        let dir = tempfile::tempdir().unwrap();
        let source = gz(SET, dir.path(), "puzzles.tsv.gz");
        let path = dir.path().join(STORE_FILE_NAME);
        let store = PuzzleStore::open(&path, &source).unwrap();
        assert_eq!(store.count().unwrap(), 4);
        drop(store);
        // Opening again with the same set reuses the file (no temporary file left behind).
        let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
        assert_eq!(
            PuzzleStore::open(&path, &source).unwrap().count().unwrap(),
            4
        );
        assert_eq!(
            std::fs::metadata(&path).unwrap().modified().unwrap(),
            modified
        );
        assert!(!path.with_extension("db.building").exists());
        // An update with a different set rebuilds it.
        let smaller = SET.lines().take(3).collect::<Vec<_>>().join("\n") + "\n";
        let source2 = gz(&smaller, dir.path(), "puzzles.tsv.gz");
        assert_eq!(
            PuzzleStore::open(&path, &source2).unwrap().count().unwrap(),
            2
        );
    }

    #[test]
    fn refuses_a_file_that_is_not_a_puzzle_set() {
        let dir = tempfile::tempdir().unwrap();
        let source = gz("hello\tworld\n", dir.path(), "x.gz");
        assert!(matches!(
            PuzzleStore::open(&dir.path().join(STORE_FILE_NAME), &source),
            Err(AppError::InvalidInput(_))
        ));
    }

    #[test]
    fn picks_by_rating_and_themes_and_keeps_the_moves_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let store = PuzzleStore::open(
            &dir.path().join(STORE_FILE_NAME),
            &gz(SET, dir.path(), "s.gz"),
        )
        .unwrap();
        let ids = |f: &PuzzleFilter| {
            store
                .candidates(f, 10)
                .unwrap()
                .into_iter()
                .map(|p| p.id)
                .collect::<HashSet<_>>()
        };
        assert_eq!(ids(&filter(0, 9999, &[], 1)).len(), 4);
        assert_eq!(
            ids(&filter(1000, 1999, &[], 1)),
            HashSet::from(["p2".into(), "p3".into()])
        );
        assert_eq!(
            ids(&filter(0, 9999, &["fork"], 1)),
            HashSet::from(["p2".into(), "p4".into()])
        );
        assert_eq!(
            ids(&filter(0, 9999, &["fork", "opening"], 1)),
            HashSet::from(["p2".into()])
        );
        assert_eq!(
            ids(&filter(0, 9999, &["endgame", "mateIn1"], 1)),
            HashSet::from(["p1".into()])
        );
        // "mate" alone must not match "mateIn1" (whole theme names only).
        assert!(ids(&filter(0, 9999, &["mate"], 1)).is_empty());
        let p1 = store
            .candidates(&filter(0, 700, &[], 1), 1)
            .unwrap()
            .remove(0);
        assert_eq!(p1.moves, ["h7h6", "a1a8"]);
        assert_eq!(p1.themes, ["mateIn1", "endgame", "oneMove", "backRankMate"]);
    }

    #[test]
    fn the_same_seed_gives_the_same_order_and_solved_puzzles_come_last() {
        let dir = tempfile::tempdir().unwrap();
        let store = PuzzleStore::open(
            &dir.path().join(STORE_FILE_NAME),
            &gz(SET, dir.path(), "s.gz"),
        )
        .unwrap();
        let order = |seed| {
            store
                .candidates(&filter(0, 9999, &[], seed), 10)
                .unwrap()
                .into_iter()
                .map(|p| p.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(order(7), order(7));
        let first = order(7)[0].clone();
        let none_solved = store
            .next(&filter(0, 9999, &[], 7), |_| Ok(HashSet::new()))
            .unwrap()
            .unwrap();
        assert_eq!(none_solved.id, first);
        let next = store
            .next(&filter(0, 9999, &[], 7), |_| {
                Ok(HashSet::from([first.clone()]))
            })
            .unwrap()
            .unwrap();
        assert_ne!(next.id, first);
        // All solved: still offers one (to play again) rather than nothing.
        let all: HashSet<String> = order(7).into_iter().collect();
        assert!(
            store
                .next(&filter(0, 9999, &[], 7), |_| Ok(all.clone()))
                .unwrap()
                .is_some()
        );
        // Nothing matches: no puzzle.
        assert!(
            store
                .next(&filter(5000, 6000, &[], 7), |_| Ok(HashSet::new()))
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn counts_themes_and_ratings() {
        let dir = tempfile::tempdir().unwrap();
        let store = PuzzleStore::open(
            &dir.path().join(STORE_FILE_NAME),
            &gz(SET, dir.path(), "s.gz"),
        )
        .unwrap();
        let themes = store.themes().unwrap();
        assert_eq!(
            themes[0],
            ThemeCount {
                theme: "endgame".into(),
                count: 2
            }
        );
        assert!(themes.contains(&ThemeCount {
            theme: "backRankMate".into(),
            count: 1
        }));
        assert_eq!(store.count_rated(1000, 1999).unwrap(), 2);
        assert_eq!(
            store
                .ratings_of(&["p4".into(), "nope".into(), "p1".into()])
                .unwrap(),
            [2300, 600]
        );
    }

    #[test]
    fn the_bundled_set_loads_with_every_level_and_all_73_themes() {
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/puzzles.tsv.gz");
        let dir = tempfile::tempdir().unwrap();
        let store = PuzzleStore::open(&dir.path().join(STORE_FILE_NAME), &source).unwrap();
        assert!(store.count().unwrap() > 250_000);
        for (min, max) in [
            (0, 999),
            (1000, 1399),
            (1400, 1799),
            (1800, 2199),
            (2200, 9999),
        ] {
            assert!(
                store.count_rated(min, max).unwrap() > 40_000,
                "level {min}-{max}"
            );
        }
        assert_eq!(store.themes().unwrap().len(), 73);
    }
}

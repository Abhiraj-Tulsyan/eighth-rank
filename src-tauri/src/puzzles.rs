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

/// Learn → Tactics and mates: one round of a step's puzzles, easiest first.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RoundFilter {
    /// Every one of these themes (lichess names, e.g. "fork").
    pub themes: Vec<String>,
    /// None of these themes (e.g. "mate", so a fork puzzle is about winning material).
    pub without: Vec<String>,
    /// The highest rating taken (the beginner range).
    pub max_rating: i64,
    /// Which round: 0 is the easiest `size` puzzles, 1 the next `size`, and so on.
    pub round: u32,
    /// Puzzles in a round (1 to 50).
    pub size: u32,
}

/// The most puzzles one round can have.
pub const MAX_ROUND_SIZE: u32 = 50;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PuzzleRound {
    /// The round's puzzles, easiest first (by rating, then id); never the same puzzle twice.
    pub puzzles: Vec<Puzzle>,
    /// How many full rounds the matching puzzles make. A round past the last
    /// starts from the first again.
    pub rounds: u32,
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
        use std::io::Seek;
        let mut input = std::fs::File::open(source)?;
        let hash = sha256_of(&mut input)?;
        input.rewind()?;
        Self::open_source(path, input, source, &hash)
    }

    /// Both ABIs share the base APK's asset. Stream it directly, including when
    /// Play has repackaged the asset with ZIP compression.
    #[cfg(any(target_os = "android", test))]
    pub(crate) fn open_apk(path: &Path, apk: &Path) -> AppResult<PuzzleStore> {
        const ASSET: &str = "assets/puzzles.bin";
        let mut archive =
            zip::ZipArchive::new(std::fs::File::open(apk)?).map_err(std::io::Error::from)?;
        let hash = sha256_of(archive.by_name(ASSET).map_err(std::io::Error::from)?)?;
        let input = archive.by_name(ASSET).map_err(std::io::Error::from)?;
        Self::open_source(path, input, Path::new(ASSET), &hash)
    }

    fn open_source(
        path: &Path,
        input: impl Read,
        source: &Path,
        source_hash: &str,
    ) -> AppResult<PuzzleStore> {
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
            if built_from.as_deref() == Some(source_hash) {
                return Ok(PuzzleStore { conn });
            }
            drop(conn);
        }
        build(path, source, source_hash, input)?;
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
            .query_map(rusqlite::params_from_iter(values), puzzle_from_row)?
            .collect::<Result<_, _>>()?;
        Ok(rows)
    }

    /// One round of puzzles with every theme in `filter.themes` and none in
    /// `filter.without`, rated up to `filter.max_rating`: the matching puzzles
    /// are ordered easiest first (by rating, then id) and cut into rounds of
    /// `filter.size`; round `filter.round` is returned (counting from the
    /// first again after the last full round). Only full rounds are made, so
    /// no round repeats a puzzle and no two rounds share one, until the count
    /// starts again. Fewer matching puzzles than one round: they all, as round 0.
    pub fn round(&self, filter: &RoundFilter) -> AppResult<PuzzleRound> {
        if filter.size == 0 || filter.size > MAX_ROUND_SIZE {
            return Err(AppError::InvalidInput(format!(
                "a round has 1 to {MAX_ROUND_SIZE} puzzles, not {}",
                filter.size
            )));
        }
        let mut conditions = String::from("rating <= ?1");
        let mut values: Vec<rusqlite::types::Value> = vec![filter.max_rating.into()];
        for (theme, wanted) in filter
            .themes
            .iter()
            .map(|t| (t, true))
            .chain(filter.without.iter().map(|t| (t, false)))
        {
            values.push(theme.clone().into());
            let test = if wanted { "> 0" } else { "= 0" };
            conditions.push_str(&format!(
                " AND instr(' ' || themes || ' ', ' ' || ?{} || ' ') {test}",
                values.len()
            ));
        }
        let matching: i64 = self.conn.query_row(
            &format!("SELECT COUNT(*) FROM puzzles WHERE {conditions}"),
            rusqlite::params_from_iter(values.iter()),
            |r| r.get(0),
        )?;
        if matching == 0 {
            return Ok(PuzzleRound {
                puzzles: Vec::new(),
                rounds: 0,
            });
        }
        let size = i64::from(filter.size);
        let rounds = (matching / size).max(1);
        let offset = (i64::from(filter.round) % rounds) * size;
        let mut stmt = self.conn.prepare(&format!(
            "SELECT id, fen, moves, rating, themes FROM puzzles WHERE {conditions}
             ORDER BY rating, id LIMIT {size} OFFSET {offset}"
        ))?;
        let puzzles = stmt
            .query_map(rusqlite::params_from_iter(values.iter()), puzzle_from_row)?
            .collect::<Result<_, _>>()?;
        Ok(PuzzleRound {
            puzzles,
            rounds: u32::try_from(rounds).unwrap_or(u32::MAX),
        })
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

/// A puzzle from a row of `id, fen, moves, rating, themes`.
fn puzzle_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Puzzle> {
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
}

pub(crate) fn sha256_of(mut file: impl Read) -> AppResult<String> {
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
fn build(path: &Path, source: &Path, source_hash: &str, input: impl Read) -> AppResult<()> {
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
            let mut lines = BufReader::new(GzDecoder::new(input)).lines();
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
    fn android_rebuilds_an_evicted_index_and_preserves_the_last_good_index_on_errors() {
        use zip::CompressionMethod::{Deflated, Stored};
        let dir = tempfile::tempdir().unwrap();
        let source = gz(SET, dir.path(), "set.gz");
        let path = dir.path().join("cache").join(STORE_FILE_NAME);
        let apk = dir.path().join("base.apk");
        let package = |bytes: &[u8], compression| {
            let mut archive = zip::ZipWriter::new(std::fs::File::create(&apk).unwrap());
            archive
                .start_file(
                    "assets/puzzles.bin",
                    zip::write::SimpleFileOptions::default().compression_method(compression),
                )
                .unwrap();
            archive.write_all(bytes).unwrap();
            archive.finish().unwrap();
        };
        let data = std::fs::read(&source).unwrap();
        package(&data, Stored);
        let store = PuzzleStore::open_apk(&path, &apk).unwrap();
        assert_eq!(store.count().unwrap(), 4);
        assert_eq!(
            store.candidates(&filter(0, 800, &[], 0), 1).unwrap()[0].id,
            "p1"
        );
        drop(store);
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
        package(&data, Deflated);
        assert_eq!(
            PuzzleStore::open_apk(&path, &apk).unwrap().count().unwrap(),
            4
        );

        package(&data[..data.len() / 2], Stored);
        assert!(PuzzleStore::open_apk(&path, &apk).is_err());
        assert_eq!(
            PuzzleStore::open(&path, &source).unwrap().count().unwrap(),
            4
        );

        let next = std::fs::read(gz(&SET.replace("p1", "p5"), dir.path(), "next.gz")).unwrap();
        package(&next, Stored);
        let store = PuzzleStore::open_apk(&path, &apk).unwrap();
        assert_eq!(
            store.candidates(&filter(0, 800, &[], 0), 1).unwrap()[0].id,
            "p5"
        );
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

    /// `(id, rating, themes)` rows for the round tests; the position does not matter there.
    fn set_of(rows: &[(&str, i64, &str)]) -> String {
        let mut text = String::from(HEADER);
        for (id, rating, themes) in rows {
            text.push_str(&format!(
                "\n{id}\t6k1/5ppp/8/8/8/8/5PPP/R5K1 b - - 0 1\th7h6 a1a8\t{rating}\t{themes}"
            ));
        }
        text + "\n"
    }

    fn round_filter(themes: &[&str], without: &[&str], max: i64, round: u32) -> RoundFilter {
        RoundFilter {
            themes: themes.iter().map(|t| t.to_string()).collect(),
            without: without.iter().map(|t| t.to_string()).collect(),
            max_rating: max,
            round,
            size: 5,
        }
    }

    #[test]
    fn a_round_is_the_easiest_puzzles_of_its_themes_and_rounds_never_share_one() {
        // 23 beginner forks (ratings with ties), forks that mate, harder forks, pins.
        let mut rows: Vec<(String, i64, &str)> = (0..23)
            .map(|i| {
                (
                    format!("f{i:02}"),
                    900 - (i / 2) * 25,
                    "fork short middlegame",
                )
            })
            .collect();
        rows.extend((0..3).map(|i| (format!("m{i}"), 400, "fork mate mateIn2")));
        rows.extend((0..4).map(|i| (format!("h{i}"), 1200, "fork short")));
        rows.extend((0..5).map(|i| (format!("p{i}"), 500, "pin short")));
        let borrowed: Vec<(&str, i64, &str)> = rows
            .iter()
            .map(|(id, r, t)| (id.as_str(), *r, *t))
            .collect();
        let dir = tempfile::tempdir().unwrap();
        let store = PuzzleStore::open(
            &dir.path().join(STORE_FILE_NAME),
            &gz(&set_of(&borrowed), dir.path(), "s.gz"),
        )
        .unwrap();

        let rounds: Vec<PuzzleRound> = (0..4)
            .map(|r| {
                store
                    .round(&round_filter(&["fork"], &["mate"], 999, r))
                    .unwrap()
            })
            .collect();
        // 23 matching puzzles make 4 full rounds of 5 (the last 3 are never shown).
        assert!(rounds.iter().all(|r| r.rounds == 4 && r.puzzles.len() == 5));
        let all: Vec<&Puzzle> = rounds.iter().flat_map(|r| &r.puzzles).collect();
        // No repeats within a round or across rounds.
        assert_eq!(all.iter().map(|p| &p.id).collect::<HashSet<_>>().len(), 20);
        // Easiest first: ratings never go down, ties by id; only beginner forks without mate.
        for pair in all.windows(2) {
            assert!((pair[0].rating, &pair[0].id) < (pair[1].rating, &pair[1].id));
        }
        assert!(all.iter().all(|p| p.rating <= 999
            && p.themes.contains(&"fork".to_string())
            && !p.themes.contains(&"mate".to_string())));
        // The easiest: f22 (rating 625), then f21 and f20 (650, by id), …
        assert_eq!(
            rounds[0]
                .puzzles
                .iter()
                .map(|p| p.id.as_str())
                .collect::<Vec<_>>(),
            ["f22", "f20", "f21", "f18", "f19"]
        );
        // After the last full round, the first comes again.
        assert_eq!(
            store
                .round(&round_filter(&["fork"], &["mate"], 999, 4))
                .unwrap(),
            rounds[0]
        );
        // Without the exclusion, the forks that mate (rated 400) come first.
        let with_mates = store.round(&round_filter(&["fork"], &[], 999, 0)).unwrap();
        assert_eq!(with_mates.puzzles[0].id, "m0");
        assert_eq!(with_mates.rounds, 5); // 26 puzzles
        // A higher limit lets the harder forks in, after the others.
        let harder = store
            .round(&round_filter(&["fork"], &["mate"], 1399, 4))
            .unwrap();
        assert_eq!(harder.rounds, 5); // 27 puzzles
        assert_eq!(
            harder
                .puzzles
                .iter()
                .map(|p| p.id.as_str())
                .collect::<Vec<_>>(),
            ["f03", "f00", "f01", "h0", "h1"]
        );
    }

    #[test]
    fn a_small_or_empty_match_and_a_wrong_size() {
        let dir = tempfile::tempdir().unwrap();
        let store = PuzzleStore::open(
            &dir.path().join(STORE_FILE_NAME),
            &gz(SET, dir.path(), "s.gz"),
        )
        .unwrap();
        // Fewer than a round: all of them, as the only round.
        let forks = store.round(&round_filter(&["fork"], &[], 9999, 3)).unwrap();
        assert_eq!(forks.rounds, 1);
        assert_eq!(
            forks.puzzles.iter().map(|p| &p.id).collect::<Vec<_>>(),
            ["p2", "p4"]
        );
        // Whole theme names only, and nothing at all.
        let none = store.round(&round_filter(&["mate"], &[], 9999, 0)).unwrap();
        assert_eq!(
            none,
            PuzzleRound {
                puzzles: vec![],
                rounds: 0
            }
        );
        // Every theme must match; a theme left out removes its puzzles.
        let both = store
            .round(&round_filter(
                &["fork", "opening"],
                &["middlegame"],
                9999,
                0,
            ))
            .unwrap();
        assert_eq!(both.puzzles.len(), 1);
        assert_eq!(both.puzzles[0].id, "p2");
        for size in [0, MAX_ROUND_SIZE + 1] {
            let filter = RoundFilter {
                size,
                ..round_filter(&["fork"], &[], 9999, 0)
            };
            assert!(matches!(
                store.round(&filter),
                Err(AppError::InvalidInput(_))
            ));
        }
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

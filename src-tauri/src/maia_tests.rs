//! Expected values: the original Maia-3 code and weights
//! (tests/fixtures/maia/reference.json, made by scripts/maia/reference.py).
use super::*;
use std::collections::BTreeMap;
use std::path::PathBuf;

#[derive(serde::Deserialize)]
struct Reference {
    name: String,
    fens: Vec<String>,
    rating: u32,
    win: f64,
    draw: f64,
    loss: f64,
    moves: BTreeMap<String, f64>,
}

fn references() -> Vec<Reference> {
    serde_json::from_str(include_str!("../tests/fixtures/maia/reference.json")).unwrap()
}

fn shipped() -> AppResult<Vec<u8>> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    Ok(std::fs::read(root.join("resources").join("maia3-5m.onnx"))?)
}

/// The 16-bit weights move a chance by less than this (measured: 0.0007).
const CLOSE: f64 = 0.001;

#[test]
fn answers_as_the_original_maia_does() {
    let maia = Maia::default();
    let references = references();
    assert_eq!(references.len(), 20);
    for r in &references {
        let moves: Vec<String> = r.moves.keys().cloned().collect();
        let answer = maia.answer(shipped, &r.fens, &moves, r.rating).unwrap();
        for (m, chance) in moves.iter().zip(&answer.moves) {
            assert!(
                (chance - r.moves[m]).abs() < CLOSE,
                "{}: {m} is {chance}, the original says {}",
                r.name,
                r.moves[m]
            );
        }
        assert!((answer.moves.iter().sum::<f64>() - 1.0).abs() < 1e-9);
        for (ours, theirs) in [
            (answer.win, r.win),
            (answer.draw, r.draw),
            (answer.loss, r.loss),
        ] {
            assert!((ours - theirs).abs() < CLOSE, "{}: {ours} {theirs}", r.name);
        }
    }
}

#[test]
fn the_rating_and_the_earlier_positions_change_the_answer() {
    let maia = Maia::default();
    let r = &references()[2];
    let moves: Vec<String> = r.moves.keys().cloned().collect();
    let ask = |fens: &[String], rating| maia.answer(shipped, fens, &moves, rating).unwrap().moves;
    let far = |a: &[f64], b: &[f64]| a.iter().zip(b).any(|(a, b)| (a - b).abs() > 0.02);
    let usual = ask(&r.fens, r.rating);
    assert!(far(&usual, &ask(&r.fens, 2600)));
    assert!(far(&usual, &ask(&r.fens[r.fens.len() - 1..], r.rating)));
    // Only the last eight positions count.
    let mut longer = vec![references()[14].fens[0].clone(); 5];
    let eight = &references()[16];
    longer.extend(eight.fens.clone());
    let moves: Vec<String> = eight.moves.keys().cloned().collect();
    assert_eq!(
        maia.answer(shipped, &longer, &moves, 2400).unwrap().moves,
        maia.answer(shipped, &eight.fens, &moves, 2400)
            .unwrap()
            .moves
    );
}

#[test]
fn every_square_pair_and_promotion_has_its_own_place() {
    // utils.py and models.py of the original: e2e4 796, e1g1 262, a7a8q 4096, a7a8n 4099, h7h8n 4351.
    for (white, black, index) in [
        ("e2e4", "e7e5", 796),
        ("e1g1", "e8g8", 262),
        ("a7a8q", "a2a1q", 4096),
        ("a7a8n", "a2a1n", 4099),
        ("h7h8n", "h2h1n", 4351),
    ] {
        assert_eq!(move_index(white, false), Some(index), "{white}");
        assert_eq!(move_index(black, true), Some(index), "{black}");
    }
    for wrong in [
        "", "e2", "e2e", "i2e4", "e9e4", "e2e4q", "a7a8k", "a7a8qq", "é2e4",
    ] {
        assert_eq!(move_index(wrong, false), None, "{wrong}");
    }
}

#[test]
fn refuses_what_is_not_a_position_a_move_or_a_rating() {
    let maia = Maia::default();
    let start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".to_string();
    let e4 = vec!["e2e4".to_string()];
    let unread = || panic!("the file is not read for a wrong question");
    let refused = |fens: &[String], moves: &[String], rating| {
        let error = maia.answer(unread, fens, moves, rating).unwrap_err();
        assert!(matches!(error, AppError::InvalidInput(_)), "{error}");
    };
    refused(&[], &e4, 1000);
    refused(std::slice::from_ref(&start), &[], 1000);
    refused(std::slice::from_ref(&start), &["e2e9".into()], 1000);
    for rating in [0, 599, 2601] {
        refused(std::slice::from_ref(&start), &e4, rating);
    }
    for fen in [
        "",
        "8/8/8/8/8/8/8/8",
        "8/8/8/8/8/8/8/8 x",
        "8/8/8/8/8/8/8 w",
        "8/8/8/8/8/8/8/8/8 w",
        "7/8/8/8/8/8/8/8 w",
        "9/8/8/8/8/8/8/8 w",
        "ppppppppp/8/8/8/8/8/8/8 w",
        "8/8/8/8/8/8/8/7x w",
    ] {
        refused(&[fen.into()], &e4, 1000);
    }
}

#[test]
fn says_that_its_file_is_missing_or_broken_and_tries_again_next_time() {
    let maia = Maia::default();
    let r = &references()[0];
    let moves: Vec<String> = r.moves.keys().cloned().collect();
    let missing = || Err(std::io::Error::from(std::io::ErrorKind::NotFound).into());
    let error = maia.answer(missing, &r.fens, &moves, 1000).unwrap_err();
    assert!(
        error
            .to_string()
            .starts_with("Maia's file cannot be read. Install 8th Rank again. (")
    );
    // Cut short, or one bit of a weight changed (that file loads, and plays other moves).
    let cut = || Ok(shipped()?[..1000].to_vec());
    let changed = || {
        let mut bytes = shipped()?;
        let middle = bytes.len() / 2;
        bytes[middle] ^= 0x40;
        Ok(bytes)
    };
    for error in [
        maia.answer(cut, &r.fens, &moves, 1000).unwrap_err(),
        maia.answer(changed, &r.fens, &moves, 1000).unwrap_err(),
    ] {
        assert_eq!(
            error.to_string(),
            "Maia's file cannot be read. Install 8th Rank again. (it is damaged)"
        );
    }
    maia.answer(shipped, &r.fens, &moves, 1000).unwrap();
}

/// The app looks for Maia beside the puzzles (commands.rs), and every installer packs this list.
#[test]
fn every_installer_packs_the_network_and_its_licence_beside_the_puzzles() {
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let packed = config["bundle"]["resources"].as_array().unwrap();
    for file in ["puzzles.tsv.gz", "maia3-5m.onnx", "maia3-5m-LICENSE.txt"] {
        let path = format!("resources/{file}");
        assert!(packed.iter().any(|p| p == path.as_str()), "{path}");
    }
}

#[test]
fn reads_the_file_from_the_android_package() {
    use std::io::Write;
    let dir = tempfile::tempdir().unwrap();
    let apk = dir.path().join("base.apk");
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&apk).unwrap());
    let options = zip::write::SimpleFileOptions::default();
    zip.start_file("assets/maia3-5m.onnx", options).unwrap();
    zip.write_all(b"the network").unwrap();
    zip.finish().unwrap();
    assert_eq!(from_apk(&apk).unwrap(), b"the network");
    zip::ZipWriter::new(std::fs::File::create(&apk).unwrap())
        .finish()
        .unwrap();
    assert!(from_apk(&apk).is_err());
}

/// Stepping through a game asks again before the last answer has come.
#[test]
fn questions_asked_at_the_same_time_are_all_answered() {
    let maia = Maia::default();
    let r = &references()[2];
    let moves: Vec<String> = r.moves.keys().cloned().collect();
    let ask = || maia.answer(shipped, &r.fens, &moves, r.rating).unwrap();
    let expected = ask().moves;
    std::thread::scope(|s| {
        let asked: Vec<_> = (0..8).map(|_| s.spawn(ask)).collect();
        for a in asked {
            assert_eq!(a.join().unwrap().moves, expected);
        }
    });
}

/// One failure must not silence Maia until the app is opened again.
#[test]
fn answers_again_after_a_panic() {
    let maia = Maia::default();
    let r = &references()[0];
    let moves: Vec<String> = r.moves.keys().cloned().collect();
    let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        maia.answer(
            || panic!("while it holds the network"),
            &r.fens,
            &moves,
            1000,
        )
    }));
    assert!(panicked.is_err());
    maia.answer(shipped, &r.fens, &moves, 1000).unwrap();
}

/// One worker thread for all questions together: Stockfish may need the other cores.
/// It runs in a program of its own, where nothing else has started the workers.
#[cfg(target_os = "linux")]
#[test]
fn all_questions_share_one_worker_thread() {
    const ALONE: &str = "MAIA_THREADS_ALONE";
    if std::env::var_os(ALONE).is_none() {
        let name = "maia::tests::all_questions_share_one_worker_thread";
        let run = std::process::Command::new(std::env::current_exe().unwrap())
            .args([name, "--exact", "--nocapture"])
            .env(ALONE, "1")
            .env(crate::startup_env::RTEN_THREADS_ENV, "1")
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&run.stdout);
        assert!(run.status.success() && said.contains("1 passed"), "{said}");
        return;
    }
    // path-ok: only Linux has it
    let workers = || {
        let tasks = std::fs::read_dir("/proc/self/task").unwrap();
        tasks
            .filter_map(|t| std::fs::read_to_string(t.ok()?.path().join("comm")).ok())
            .filter(|name| name.starts_with("rten"))
            .count()
    };
    let maia = Maia::default();
    let r = &references()[2];
    let moves: Vec<String> = r.moves.keys().cloned().collect();
    let done = std::sync::atomic::AtomicUsize::new(0);
    let most = std::thread::scope(|s| {
        for _ in 0..4 {
            s.spawn(|| {
                for _ in 0..10 {
                    maia.answer(shipped, &r.fens, &moves, r.rating).unwrap();
                }
                done.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            });
        }
        let mut most = 0;
        while done.load(std::sync::atomic::Ordering::SeqCst) < 4 {
            most = most.max(workers());
            std::thread::yield_now();
        }
        most
    });
    assert_eq!(most, 1);
}

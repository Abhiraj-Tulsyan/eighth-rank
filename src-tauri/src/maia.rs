//! Maia-3, the human-like opponent: a small neural network that says how
//! likely a player of a given rating is to choose each move, and who usually
//! wins from here. It does not calculate, so it says nothing about which move
//! is good: Stockfish judges (docs/maia.md).
//!
//! The window knows the rules of chess and sends the legal moves; this file
//! turns positions into the network's numbers and its scores into chances.
//! The network is the official 5M model converted by scripts/maia/export.py
//! and run by `rten` (pure Rust, the same on every system).
use std::sync::{Arc, Mutex};

use rten::{Model, RunOptions, ThreadPool, Value};
use rten_tensor::NdTensor;
use rten_tensor::prelude::*;
use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::puzzles::sha256_of;

/// The ratings the network learned from (docs/maia.md).
pub const RATINGS: std::ops::RangeInclusive<u32> = 600..=2600;
/// The network that ships (docs/maia.md). A damaged file would mostly still load and play other
/// moves, and now and then ask for so much memory that the whole app closes.
const SHA256: &str = "6e3210e236b9281a993e363a00a94abde45b4a6387d688923a7f70f09222059d";
/// It sees the last eight positions; before a game is that long, the first one repeats.
const POSITIONS: usize = 8;
/// One plane per piece: the side to move's P N B R Q K, then the other side's.
const PIECES: usize = 12;

/// What Maia expects in a position, from the side to move's view. Chances are 0–1.
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MaiaAnswer {
    /// How likely each move is, in the order the moves were given; they add up to 1.
    pub moves: Vec<f64>,
    pub win: f64,
    pub draw: f64,
    pub loss: f64,
}

/// The network, read at its first use and kept.
#[derive(Clone, Default)]
pub struct Maia(Arc<Mutex<Option<Model>>>);

impl Maia {
    /// `fens`: the positions of the game so far, oldest first, the one to move
    /// in last. `moves`: every legal move there (UCI, castling as the king's two squares).
    pub fn answer(
        &self,
        file: impl FnOnce() -> AppResult<Vec<u8>>,
        fens: &[String],
        moves: &[String],
        rating: u32,
    ) -> AppResult<MaiaAnswer> {
        if !RATINGS.contains(&rating) {
            return Err(invalid(format!("Maia has no rating {rating}")));
        }
        let (tokens, black) = encode(fens)?;
        let indexes = moves
            .iter()
            .map(|m| move_index(m, black).ok_or_else(|| invalid(format!("not a move: {m}"))))
            .collect::<AppResult<Vec<_>>>()?;
        if indexes.is_empty() {
            return Err(invalid("there is no legal move".into()));
        }
        // A panic while running leaves nothing half-done: the model is only read.
        let mut model = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if model.is_none() {
            let unreadable = |why: String| {
                AppError::Maia(format!(
                    "Maia's file cannot be read. Install 8th Rank again. ({why})"
                ))
            };
            let bytes = file().map_err(|e| unreadable(e.to_string()))?;
            if sha256_of(bytes.as_slice())? != SHA256 {
                return Err(unreadable("it is damaged".into()));
            }
            *model = Some(Model::load(bytes).map_err(failed)?);
        }
        let Some(model) = model.as_ref() else {
            return Err(failed("not loaded"));
        };
        let (policy, value) = run(model, tokens, rating as f32)?;
        let moves = chances(indexes.iter().map(|&i| policy[i]));
        let [loss, draw, win] = chances(value.into_iter())[..] else {
            return Err(failed("unexpected output"));
        };
        Ok(MaiaAnswer {
            moves,
            win,
            draw,
            loss,
        })
    }
}

/// The scores of all 4352 moves and of loss, draw and win.
fn run(model: &Model, tokens: Vec<f32>, rating: f32) -> AppResult<(Vec<f32>, Vec<f32>)> {
    let node = |name: &str| model.node_id(name).map_err(failed);
    let tokens = NdTensor::from_data([1, 64, POSITIONS * PIECES], tokens);
    let elo = || Value::from(NdTensor::from_data([1], vec![rating]));
    let inputs = vec![
        (node("tokens")?, Value::from(tokens).into()),
        (node("self_elo")?, elo().into()),
        (node("oppo_elo")?, elo().into()),
    ];
    // One thread: a move takes a few milliseconds, and Stockfish may be judging.
    let options =
        RunOptions::default().with_thread_pool(Some(ThreadPool::with_num_threads(1).into()));
    let [policy, value] = model
        .run_n(inputs, [node("policy")?, node("value")?], Some(options))
        .map_err(failed)?;
    let numbers = |v: Value, n: usize| {
        let v = v.into_tensor::<f32>().map(|t| t.to_vec());
        v.filter(|v| v.len() == n && v.iter().all(|x| x.is_finite()))
            .ok_or_else(|| failed("unexpected output"))
    };
    Ok((numbers(policy, 64 * 64 + 8 * 8 * 4)?, numbers(value, 3)?))
}

/// The network's input for the last eight positions, and whether Black is to
/// move. Each position is seen by the side to move in it: for Black the board
/// is turned upside down and the colours swap.
fn encode(fens: &[String]) -> AppResult<(Vec<f32>, bool)> {
    let last = fens.len().saturating_sub(POSITIONS);
    let boards = fens[last..]
        .iter()
        .map(|f| pieces(f).ok_or_else(|| invalid(format!("not a position: {f}"))))
        .collect::<AppResult<Vec<_>>>()?;
    let Some((_, black)) = boards.last() else {
        return Err(invalid("no position".into()));
    };
    let mut tokens = vec![0.0; 64 * POSITIONS * PIECES];
    for slot in 0..POSITIONS {
        let (board, _) = &boards[(slot + boards.len()).saturating_sub(POSITIONS)];
        for &(square, piece) in board {
            tokens[(square * POSITIONS + slot) * PIECES + piece] = 1.0;
        }
    }
    Ok((tokens, *black))
}

/// A FEN's pieces as (square a1 = 0 … h8 = 63, plane), seen by the side to move, and whether that is Black.
fn pieces(fen: &str) -> Option<(Vec<(usize, usize)>, bool)> {
    let mut fields = fen.split(' ');
    let (board, turn) = (fields.next()?, fields.next()?);
    let black = match turn {
        "w" => false,
        "b" => true,
        _ => return None,
    };
    let mut out = Vec::with_capacity(32);
    let ranks: Vec<&str> = board.split('/').collect();
    for (from_top, rank) in ranks.iter().enumerate() {
        let mut file = 0;
        for c in rank.chars() {
            if let Some(empty) = c.to_digit(9) {
                file += empty as usize;
                continue;
            }
            let role = "pnbrqk".find(c.to_ascii_lowercase())?;
            let theirs = c.is_ascii_lowercase() != black;
            let row = if black { from_top } else { 7 - from_top.min(7) };
            out.push((row * 8 + file, role + if theirs { 6 } else { 0 }));
            file += 1;
        }
        if file != 8 {
            return None;
        }
    }
    (ranks.len() == 8).then_some((out, black))
}

/// Where the network keeps a move's score: from × 64 + to, seen by the mover;
/// promotions follow, by the two files and the piece (queen, rook, bishop, knight).
fn move_index(uci: &str, black: bool) -> Option<usize> {
    let b = uci.as_bytes();
    let square = |i: usize| {
        let file = b.get(i)?.checked_sub(b'a').filter(|f| *f < 8)? as usize;
        let rank = b.get(i + 1)?.checked_sub(b'1').filter(|r| *r < 8)? as usize;
        Some((file, if black { 7 - rank } else { rank }))
    };
    let ((from_file, from_rank), (to_file, to_rank)) = (square(0)?, square(2)?);
    match b.len() {
        4 => Some((from_rank * 8 + from_file) * 64 + to_rank * 8 + to_file),
        5 if (from_rank, to_rank) == (6, 7) => {
            let piece = "qrbn".find(b[4] as char)?;
            Some(64 * 64 + (from_file * 8 + to_file) * 4 + piece)
        }
        _ => None,
    }
}

/// Scores as chances that add up to 1 (softmax).
fn chances(scores: impl Iterator<Item = f32> + Clone) -> Vec<f64> {
    let top = scores.clone().fold(f32::MIN, f32::max);
    let weights: Vec<f64> = scores.map(|s| f64::from(s - top).exp()).collect();
    let sum: f64 = weights.iter().sum();
    weights.into_iter().map(|w| w / sum).collect()
}

/// The network's file from the Android package, shared by both processor types.
#[cfg(any(target_os = "android", test))]
pub(crate) fn from_apk(apk: &std::path::Path) -> AppResult<Vec<u8>> {
    use std::io::Read;
    let mut archive =
        zip::ZipArchive::new(std::fs::File::open(apk)?).map_err(std::io::Error::from)?;
    let mut bytes = Vec::new();
    archive
        .by_name("assets/maia3-5m.onnx")
        .map_err(std::io::Error::from)?
        .read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn invalid(message: String) -> AppError {
    AppError::InvalidInput(message)
}

pub(crate) fn failed(e: impl std::fmt::Display) -> AppError {
    AppError::Maia(format!("Maia could not answer: {e}"))
}

#[cfg(test)]
#[path = "maia_tests.rs"]
mod tests;

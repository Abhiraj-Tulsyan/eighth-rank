//! Listening: speech to text with Cohere Transcribe 2.0 Nano (Apache-2.0,
//! 456M parameters), on the app's ONNX Runtime. Chosen by the owner after a
//! live test with their own voice (2026-12-10): the most accurate of twelve
//! models on spelled chess moves, about 60–90 ms per phrase on 8 threads.
//!
//! The export (Masterx/cohere-transcribe-2.0-nano-ONNX) has three parts:
//! a preprocessor (waveform → 128 log-mel bands), an encoder (features →
//! cross-attention keys and values) and a decoder run one token at a time
//! with its own key/value cache. The prompt asks for verbatim English with
//! punctuation; decoding is greedy and stops at <|endoftext|>.
//!
//! The decoder is the full-precision (fp32) one. The export's smaller decoder
//! is partly 8-bit, and on CPUs without the VNNI instructions (most AMD chips
//! before Zen 4, Intel desktop chips before 12th gen) it hears nonsense:
//! measured on a CI runner's AMD EPYC 7763, "Knight f3." became "formation.";
//! the fp32 decoder hears it right on every CPU tried. The encoder stays fp16.

use std::collections::HashMap;
use std::path::Path;

use ort::session::{Session, SessionInputValue, SessionOutputs};
use ort::value::{DynValue, Tensor, ValueType};

use super::audio::SAMPLE_RATE;
use super::model::{self, ModelFile};
use crate::error::{AppError, AppResult};

/// Files of one revision of the ONNX export, so the download never changes under us.
macro_rules! masterx {
    ($file:literal) => {
        concat!(
            "https://huggingface.co/Masterx/cohere-transcribe-2.0-nano-ONNX/resolve/",
            "631c0c4e359270fa367d66941638e028265efdc4/onnx/",
            $file
        )
    };
}
macro_rules! augmented {
    ($file:literal) => {
        concat!(
            "https://huggingface.co/AugmentedHearing/cohere-transcribe-2.0-nano-onnx/resolve/",
            "c0ae7fc1dd08f12e7bc4a381a08b271e0e9a7632/",
            $file
        )
    };
}

/// The model's folder under <data>/models: an encoder or decoder and its
/// weights file must sit side by side under the names the export uses.
const DIR: &str = "cohere-transcribe-2.0-nano";

/// fp16 encoder + fp32 decoder (works on every CPU; see above), the preprocessor and the vocabulary.
pub const FILES: [ModelFile; 6] = [
    ModelFile {
        name: "cohere-transcribe-2.0-nano/encoder_model_fp16.onnx",
        url: masterx!("encoder_model_fp16.onnx"),
        sha256: "b2ea3019521d6f700d7ef1365d6962e097a1ae84bd0d6a77a1847efd63167168",
        size: 959_736,
    },
    ModelFile {
        name: "cohere-transcribe-2.0-nano/encoder_model_fp16.onnx_data",
        url: masterx!("encoder_model_fp16.onnx_data"),
        sha256: "86f4cf1b42cc3f48e15e2222b2970386d4e6a4709f890c75843196951add1d65",
        size: 733_889_024,
    },
    ModelFile {
        name: "cohere-transcribe-2.0-nano/decoder_model_merged.onnx",
        url: masterx!("decoder_model_merged.onnx"),
        sha256: "2e104abfdb442fae74550de28a20e129b9283f25b51bb6edae8f9e10807fec30",
        size: 138_976,
    },
    ModelFile {
        name: "cohere-transcribe-2.0-nano/decoder_model_merged.onnx_data",
        url: masterx!("decoder_model_merged.onnx_data"),
        sha256: "20f1f5dbfc215309aa828423591c9ee5c25bde79bcc75982d65c581af9b4de35",
        size: 369_152_000,
    },
    ModelFile {
        name: "cohere-transcribe-2.0-nano/preprocessor.onnx",
        url: augmented!("preprocessor.onnx"),
        sha256: "af35125d4b94b6425f222d1d85c11fe839b66c709770177ad1c174ce347d548d",
        size: 1_190_501,
    },
    ModelFile {
        name: "cohere-transcribe-2.0-nano/vocab.txt",
        url: augmented!("vocab.txt"),
        sha256: "21ab6cd6f8e45f78021764f2e904e66434ff3a82508463a7f0a218eada320899",
        size: 207_432,
    },
];

/// Less than this much speech is not a move: on a fraction of a second of
/// noise the model writes "Yeah." or "Thank you." (measured).
pub const MIN_SPEECH_SAMPLES: usize = SAMPLE_RATE as usize * 3 / 10;

const VOCAB_SIZE: usize = 16_384;

pub struct Cohere {
    pre: Session,
    encoder: Session,
    decoder: Session,
    layers: usize,
    pieces: Vec<String>,
    prompt: Vec<i64>,
    end: i64,
}

fn onnx_error(what: &str, e: impl std::fmt::Display) -> AppError {
    AppError::Speech(format!("speech recognition ({what}): {e}"))
}

fn session(path: &Path, threads: usize) -> AppResult<Session> {
    let env = super::tts::environment()?;
    Session::builder(env)
        .map_err(|e| onnx_error("setup", e))?
        .with_intra_threads(threads)
        .map_err(|e| onnx_error("setup", e))?
        .commit_from_file(path)
        .map_err(|e| onnx_error(&path.display().to_string(), e))
}

fn f32_out(outputs: &SessionOutputs, name: &str) -> AppResult<(Vec<usize>, Vec<f32>)> {
    let (shape, data) = outputs[name]
        .try_extract_tensor::<f32>()
        .map_err(|e| onnx_error(name, e))?;
    Ok((shape.iter().map(|&d| d as usize).collect(), data.to_vec()))
}

fn argmax(xs: &[f32]) -> usize {
    xs.iter()
        .enumerate()
        .fold(
            (0, f32::NEG_INFINITY),
            |b, (i, &x)| if x > b.1 { (i, x) } else { b },
        )
        .0
}

/// The vocabulary: one "piece id" per line.
pub fn read_vocab(text: &str) -> AppResult<Vec<String>> {
    let mut pieces = Vec::new();
    for line in text.lines().filter(|l| !l.is_empty()) {
        let (piece, id) = line
            .rsplit_once(' ')
            .ok_or_else(|| AppError::Speech(format!("unreadable vocabulary line: {line:?}")))?;
        let id: usize = id
            .parse()
            .map_err(|_| AppError::Speech(format!("unreadable vocabulary id: {line:?}")))?;
        if pieces.len() <= id {
            pieces.resize(id + 1, String::new());
        }
        pieces[id] = piece.to_string();
    }
    Ok(pieces)
}

/// Token pieces to text: control tokens dropped, "▁" is a space.
pub fn detokenize(pieces: &[String], tokens: &[i64]) -> String {
    let text: String = tokens
        .iter()
        .filter_map(|&id| pieces.get(id as usize))
        .map(String::as_str)
        .filter(|p| !(p.starts_with('<') && p.ends_with('>')))
        .collect();
    text.replace('▁', " ").trim().to_string()
}

impl Cohere {
    /// Loads the model from `<data>/models`; every file must be downloaded.
    pub fn load(data_dir: &Path, threads: usize) -> AppResult<Cohere> {
        for file in &FILES {
            if !model::is_installed(data_dir, file) {
                return Err(AppError::NotFound(
                    "the speech model is not downloaded yet".into(),
                ));
            }
        }
        let dir = model::models_dir(data_dir).join(DIR);
        let pieces = read_vocab(&std::fs::read_to_string(dir.join("vocab.txt"))?)?;
        let ids: HashMap<&str, i64> = pieces
            .iter()
            .enumerate()
            .map(|(i, p)| (p.as_str(), i as i64))
            .collect();
        let id = |p: &str| {
            ids.get(p)
                .copied()
                .ok_or_else(|| AppError::Speech(format!("the vocabulary has no {p}")))
        };
        let prompt = [
            "▁",
            "<|startofcontext|>",
            "<|startoftranscript|>",
            "<|pnc|>",
            "<|verbatim|>",
            "<|en|>",
        ]
        .iter()
        .map(|p| id(p))
        .collect::<AppResult<Vec<i64>>>()?;
        let end = id("<|endoftext|>")?;
        let encoder = session(&dir.join("encoder_model_fp16.onnx"), threads)?;
        let layers = encoder
            .outputs()
            .iter()
            .filter(|o| o.name().starts_with("cross_attn.") && o.name().ends_with(".key"))
            .count();
        let mut cohere = Cohere {
            pre: session(&dir.join("preprocessor.onnx"), threads)?,
            encoder,
            decoder: session(&dir.join("decoder_model_merged.onnx"), threads)?,
            layers,
            pieces,
            prompt,
            end,
        };
        // The first run is slow (allocations): do it now, not on the first move.
        cohere.transcribe(&vec![0.0; SAMPLE_RATE as usize])?;
        Ok(cohere)
    }

    /// The words in `audio` (16 kHz mono).
    pub fn transcribe(&mut self, audio: &[f32]) -> AppResult<String> {
        let out = self
            .pre
            .run(ort::inputs![
                "waveform" => Tensor::from_array(([1usize, audio.len()], audio.to_vec())).map_err(|e| onnx_error("input", e))?,
            ])
            .map_err(|e| onnx_error("preprocessor", e))?;
        let (shape, features) = f32_out(&out, "features")?;
        drop(out);
        let frames = shape.get(1).copied().unwrap_or(0);
        let mut out = self
            .encoder
            .run(ort::inputs![
                "input_features" => Tensor::from_array((shape, features)).map_err(|e| onnx_error("input", e))?,
                "input_lengths" => Tensor::from_array(([1usize], vec![frames as i64])).map_err(|e| onnx_error("input", e))?,
            ])
            .map_err(|e| onnx_error("encoder", e))?;
        let mut cross: Vec<(String, DynValue)> = Vec::new();
        for i in 0..self.layers {
            for kind in ["key", "value"] {
                let name = format!("cross_attn.{i}.encoder.{kind}");
                let value = out
                    .remove(&name)
                    .ok_or_else(|| onnx_error("encoder", format!("no {name}")))?;
                cross.push((name, value));
            }
        }
        drop(out);
        let source = match cross.first().map(|c| c.1.dtype()) {
            Some(ValueType::Tensor { shape, .. }) if shape.len() > 2 => shape[2] as usize,
            _ => return Err(onnx_error("encoder", "unexpected cross-attention shape")),
        };
        let bias = Tensor::from_array(([1usize, 1, 1, source], vec![0f32; source]))
            .map_err(|e| onnx_error("input", e))?;
        let max_tokens = audio.len() / 1600 + 16;
        let mut past: Vec<(Vec<usize>, Vec<f32>)> =
            vec![(vec![1, 4, 0, 128], Vec::new()); 2 * self.layers];
        let mut input = self.prompt.clone();
        let mut position = 0i64;
        let mut tokens = Vec::new();
        while tokens.len() < max_tokens {
            let n = input.len();
            let mut inputs: Vec<(String, SessionInputValue)> = vec![
                (
                    "input_ids".into(),
                    Tensor::from_array(([1usize, n], input.clone()))
                        .map_err(|e| onnx_error("input", e))?
                        .into(),
                ),
                (
                    "position_ids".into(),
                    Tensor::from_array((
                        [1usize, n],
                        (position..position + n as i64).collect::<Vec<_>>(),
                    ))
                    .map_err(|e| onnx_error("input", e))?
                    .into(),
                ),
                ("cross_bias".into(), (&bias).into()),
            ];
            for (name, value) in &cross {
                inputs.push((name.clone(), value.into()));
            }
            for i in 0..self.layers {
                for (j, kind) in ["key", "value"].iter().enumerate() {
                    let (shape, data) = &past[2 * i + j];
                    inputs.push((
                        format!("past_key_values.{i}.decoder.{kind}"),
                        Tensor::from_array((shape.clone(), data.clone()))
                            .map_err(|e| onnx_error("input", e))?
                            .into(),
                    ));
                }
            }
            let out = self
                .decoder
                .run(inputs)
                .map_err(|e| onnx_error("decoder", e))?;
            let (_, logits) = f32_out(&out, "logits")?;
            if logits.len() < VOCAB_SIZE {
                return Err(onnx_error("decoder", "unexpected output size"));
            }
            let next = argmax(&logits[logits.len() - VOCAB_SIZE..]) as i64;
            for i in 0..self.layers {
                for (j, kind) in ["key", "value"].iter().enumerate() {
                    past[2 * i + j] = f32_out(&out, &format!("present.{i}.decoder.{kind}"))?;
                }
            }
            position += n as i64;
            if next == self.end {
                break;
            }
            tokens.push(next);
            input = vec![next];
        }
        Ok(detokenize(&self.pieces, &tokens))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_vocabulary_is_read_by_id_and_text_drops_control_tokens() {
        let pieces = read_vocab("<|endoftext|> 3\n▁Knight 7\n▁f 5\n3 6\n").unwrap();
        assert_eq!(pieces[3], "<|endoftext|>");
        assert_eq!(detokenize(&pieces, &[7, 5, 6, 3]), "Knight f3");
        assert!(read_vocab("no-id-here").is_err());
        assert!(read_vocab("piece x").is_err());
    }

    #[test]
    fn the_files_are_pinned_to_one_revision_with_sizes_and_hashes() {
        let total: u64 = FILES.iter().map(|f| f.size).sum();
        assert_eq!(total, 1_105_537_669); // about 1.1 GB
        for f in &FILES {
            assert_eq!(f.sha256.len(), 64, "{}", f.name);
            assert!(f.name.starts_with(DIR), "{}", f.name);
            assert!(
                f.url.contains("/resolve/")
                    && f.url.ends_with(f.name.rsplit('/').next().unwrap_or(""))
            );
        }
    }

    /// A damaged download (every file the right size, the wrong content) is
    /// reported as an error, never a crash.
    #[cfg(unix)]
    #[test]
    fn a_damaged_model_is_reported_not_crashed_on() {
        let dir = tempfile::tempdir().unwrap();
        let vocab = model::model_path(dir.path(), &FILES[5]);
        for file in &FILES {
            let path = model::model_path(dir.path(), file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            // Zeros, without using the disk.
            std::fs::File::create(&path)
                .unwrap()
                .set_len(file.size)
                .unwrap();
        }
        let write_vocab = |pieces: &[&str]| {
            let mut text: String = pieces
                .iter()
                .enumerate()
                .map(|(i, p)| format!("{p} {i}\n"))
                .collect();
            let fill = FILES[5].size as usize - text.len() - " 99\n".len();
            text.push_str(&format!("{} 99\n", "a".repeat(fill)));
            std::fs::write(&vocab, text).unwrap();
        };
        let control = [
            "▁",
            "<|startofcontext|>",
            "<|startoftranscript|>",
            "<|verbatim|>",
            "<|en|>",
            "<|endoftext|>",
        ];
        write_vocab(&control);
        let err = Cohere::load(dir.path(), 1).err().unwrap();
        assert!(err.to_string().contains("has no <|pnc|>"), "{err}");
        write_vocab(&[&control[..], &["<|pnc|>"]].concat());
        let err = Cohere::load(dir.path(), 1).err().unwrap();
        assert!(err.to_string().contains("speech recognition ("), "{err}");
    }

    #[test]
    fn listening_needs_the_model_downloaded_first() {
        let dir = tempfile::tempdir().unwrap();
        let err = Cohere::load(dir.path(), 1).err().unwrap();
        assert!(matches!(err, AppError::NotFound(_)), "{err}");
    }

    /// Kokoro saying "knight f three" (a committed fixture): the model writes
    /// the move, and the same words again the second time (nothing of one
    /// phrase is left over for the next). (On eSpeak's robotic voice it
    /// writes "then i have three": the sound matching in the frontend is
    /// there for that.)
    #[test]
    fn hears_a_chess_move() {
        let Some(models) = super::super::testing::listening_models() else {
            return; // needs the downloaded model (EIGHTH_RANK_COHERE_DATA)
        };
        let data = models.data();
        let mut cohere = Cohere::load(data.path(), 4).unwrap();
        let audio =
            super::super::audio::tests_support::read_wav(&super::super::testing::knight_f_three());
        let started = std::time::Instant::now();
        let text = cohere.transcribe(&audio).unwrap();
        println!("heard {text:?} in {:?}", started.elapsed());
        assert!(super::super::testing::names_knight_f3(&text), "{text}");
        assert_eq!(cohere.transcribe(&audio).unwrap(), text);
    }
}

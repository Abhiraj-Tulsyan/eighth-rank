//! Speech to text with Whisper: whisper.cpp, compiled into the app from its
//! source by the whisper-rs crate. The model file (downloaded once, see
//! model.rs) is the only thing it needs; nothing leaves the computer.

use std::path::Path;

use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

use super::audio::SAMPLE_RATE;
use crate::error::{AppError, AppResult};

/// Whisper continues from a prompt in the same style, so a short list of
/// moves makes it write "knight f3" rather than "Night F3." or "nice three".
pub const CHESS_PROMPT: &str = "Chess moves: e4, knight f3, bishop takes c6, queen h5, rook d1, \
king e2, castles short, castles long, e takes d5, knight b d2, e8 queen, check. Take it back.";

/// Whisper needs at least a second of audio; shorter clips are padded with silence.
const MIN_SAMPLES: usize = SAMPLE_RATE as usize * 11 / 10;

pub struct Recognizer {
    ctx: WhisperContext,
}

impl Recognizer {
    pub fn load(model: &Path) -> AppResult<Recognizer> {
        let path = model
            .to_str()
            .ok_or_else(|| AppError::Speech(format!("unusable model path: {}", model.display())))?;
        let ctx = WhisperContext::new_with_params(path, WhisperContextParameters::default())
            .map_err(|e| AppError::Speech(format!("the speech model could not be loaded: {e}")))?;
        Ok(Recognizer { ctx })
    }

    /// The words in `audio` (16 kHz mono), as Whisper wrote them.
    pub fn transcribe(&self, audio: &[f32]) -> AppResult<String> {
        let mut samples = audio.to_vec();
        if samples.len() < MIN_SAMPLES {
            samples.resize(MIN_SAMPLES, 0.0);
        }
        let mut state = self
            .ctx
            .create_state()
            .map_err(|e| AppError::Speech(format!("speech recognition failed to start: {e}")))?;
        let mut params = FullParams::new(SamplingStrategy::BeamSearch {
            beam_size: 5,
            patience: -1.0,
        });
        params.set_language(Some("en"));
        params.set_n_threads(threads());
        params.set_initial_prompt(CHESS_PROMPT);
        params.set_no_context(true);
        params.set_single_segment(true);
        params.set_no_timestamps(true);
        params.set_suppress_nst(true);
        params.set_temperature(0.0);
        params.set_print_special(false);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        state
            .full(params, &samples)
            .map_err(|e| AppError::Speech(format!("speech recognition failed: {e}")))?;
        let mut text = String::new();
        for i in 0..state.full_n_segments() {
            if let Some(segment) = state.get_segment(i) {
                text.push_str(
                    &segment
                        .to_str_lossy()
                        .map_err(|e| AppError::Speech(e.to_string()))?,
                );
            }
        }
        Ok(text.trim().to_string())
    }
}

fn threads() -> i32 {
    std::thread::available_parallelism()
        .map(|n| n.get().min(8) as i32)
        .unwrap_or(4)
}

/// Reads a WAV file as 16 kHz mono (tests and tools).
#[cfg(test)]
pub fn read_wav(path: &Path) -> Vec<f32> {
    let mut reader = hound::WavReader::open(path).expect("readable WAV");
    let spec = reader.spec();
    let samples: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Int => reader
            .samples::<i32>()
            .map(|s| s.expect("sample") as f32 / (1i64 << (spec.bits_per_sample - 1)) as f32)
            .collect(),
        hound::SampleFormat::Float => reader
            .samples::<f32>()
            .map(|s| s.expect("sample"))
            .collect(),
    };
    let mono = super::audio::to_mono(&samples, spec.channels as usize);
    super::audio::resample(&mono, spec.sample_rate, SAMPLE_RATE)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// The model for tests: EIGHTH_RANK_WHISPER_MODEL, or the developer cache.
    pub fn test_model() -> Option<std::path::PathBuf> {
        let path = std::env::var_os("EIGHTH_RANK_WHISPER_MODEL")
            .map(std::path::PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME").map(|h| {
                    std::path::PathBuf::from(h)
                        .join(".cache/eighth-rank-dev/models/ggml-base.en.bin")
                })
            })?;
        path.exists().then_some(path)
    }

    /// A tool, not a test: transcribes every WAV in EIGHTH_RANK_VOICE_SAMPLES.
    #[test]
    #[ignore]
    fn transcribe_a_folder() {
        let model = test_model().expect("a Whisper model");
        let dir = std::env::var("EIGHTH_RANK_VOICE_SAMPLES").expect("EIGHTH_RANK_VOICE_SAMPLES");
        let started = std::time::Instant::now();
        let recognizer = Recognizer::load(&model).unwrap();
        println!("load: {:?}", started.elapsed());
        let mut files: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        files.sort();
        for file in files
            .iter()
            .filter(|f| f.extension().is_some_and(|e| e == "wav"))
        {
            let audio = read_wav(file);
            let t = std::time::Instant::now();
            let text = recognizer.transcribe(&audio).unwrap();
            println!(
                "{} {:>5} ms  {text:?}",
                file.display(),
                t.elapsed().as_millis()
            );
        }
    }
}

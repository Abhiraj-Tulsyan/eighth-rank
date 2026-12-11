//! Speaking with a natural voice, fully offline. A prototype: the app does not
//! use it yet (blindfold play still speaks through speech.rs on Linux).
//!
//! Text becomes phonemes with eSpeak NG (the pure-Rust port in the `espeak-ng`
//! crate; its English data is compiled into the app and written out next to
//! the models), then a neural voice turns the phonemes into sound, run by ONNX
//! Runtime (`ort`):
//!
//! - Piper voices (VITS, piper1-gpl): about 63 MB each, 22.05 kHz;
//! - Kokoro-82M (StyleTTS 2, Apache-2.0): 92 MB (int8), 24 kHz.
//!
//! The voice files are downloaded once into `<data>/models` and checked
//! against their published size and SHA-256, like the speech model
//! (model.rs). Only voices whose licence allows redistribution and commercial
//! use are listed here.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use espeak_ng::Translator;
use ort::environment::Environment;
use ort::session::Session;
use ort::value::Tensor;
use serde::Deserialize;

use super::model::{self, ModelFile};
use crate::error::{AppError, AppResult};

/// Sound to play: mono samples in -1..1.
pub struct Speech {
    pub samples: Vec<f32>,
    pub sample_rate: u32,
}

impl Speech {
    pub fn seconds(&self) -> f32 {
        self.samples.len() as f32 / self.sample_rate as f32
    }
}

pub struct PiperVoice {
    pub id: &'static str,
    pub model: ModelFile,
    /// The voice's .onnx.json: phoneme ids, eSpeak language, sample rate.
    pub config: ModelFile,
    pub licence: &'static str,
}

pub struct KokoroVoice {
    pub id: &'static str,
    pub model: ModelFile,
    /// The speaker: 510 style vectors of 256 floats, one per input length.
    pub style: ModelFile,
    pub licence: &'static str,
    /// eSpeak's language for the phonemes: "en-us", or "en-gb" for British speakers.
    pub lang: &'static str,
}

#[derive(Clone, Copy)]
pub enum Voice {
    Piper(&'static PiperVoice),
    Kokoro(&'static KokoroVoice),
}

impl Voice {
    pub fn id(self) -> &'static str {
        match self {
            Voice::Piper(v) => v.id,
            Voice::Kokoro(v) => v.id,
        }
    }

    pub fn licence(self) -> &'static str {
        match self {
            Voice::Piper(v) => v.licence,
            Voice::Kokoro(v) => v.licence,
        }
    }

    /// The files to download, in the order they are needed.
    pub fn files(self) -> [&'static ModelFile; 2] {
        match self {
            Voice::Piper(v) => [&v.model, &v.config],
            Voice::Kokoro(v) => [&v.model, &v.style],
        }
    }

    pub fn is_installed(self, data_dir: &Path) -> bool {
        self.files()
            .iter()
            .all(|f| model::is_installed(data_dir, f))
    }
}

/// Files of the rhasspy/piper-voices repository, pinned to one revision.
macro_rules! piper_url {
    ($voice:literal, $file:literal) => {
        concat!(
            "https://huggingface.co/rhasspy/piper-voices/resolve/",
            "b955d4c0b44d917ff51af8cd5710545f874ccc54/en/en_US/",
            $voice,
            "/medium/",
            $file
        )
    };
}

/// Files of onnx-community/Kokoro-82M-v1.0-ONNX, pinned to one revision.
macro_rules! kokoro_url {
    ($file:literal) => {
        concat!(
            "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/",
            "1939ad2a8e416c0acfeecc08a694d14ef25f2231/",
            $file
        )
    };
}

/// Kathleen: U.S. English, female. Recorded for the Open Home Foundation's
/// voice datasets (CC0), finetuned from the hifi_tts_92 base (below).
pub const PIPER_KATHLEEN: PiperVoice = PiperVoice {
    id: "piper-kathleen",
    model: ModelFile {
        name: "en_US-kathleen-medium.onnx",
        url: piper_url!("kathleen", "en_US-kathleen-medium.onnx"),
        sha256: "173115e17ff8efb7aa895a4957fb0bccf7c6d9048d82f8c5821902a68f959cc3",
        size: 63_221_984,
    },
    config: ModelFile {
        name: "en_US-kathleen-medium.onnx.json",
        url: piper_url!("kathleen", "en_US-kathleen-medium.onnx.json"),
        sha256: "9cb87b28715abfe6d73a70df52283fe29849950ecce74d2c36556db91d93c124",
        size: 6_285,
    },
    licence: "dataset CC0; base model trained on Hi-Fi TTS (CC BY 4.0, NVIDIA)",
};

/// hifi_tts_92: Cori Samuel (LibriVox) from NVIDIA's Hi-Fi TTS dataset,
/// trained from scratch with U.S. English phonemes.
pub const PIPER_HIFI_TTS_92: PiperVoice = PiperVoice {
    id: "piper-hifi_tts_92",
    model: ModelFile {
        name: "en_US-hifi_tts_92-medium.onnx",
        url: piper_url!("hifi_tts_92", "en_US-hifi_tts_92-medium.onnx"),
        sha256: "14d19c09e5b08c9416ef856fd669118f91813b0772714e3d989adbd70f05ff91",
        size: 63_221_984,
    },
    config: ModelFile {
        name: "en_US-hifi_tts_92-medium.onnx.json",
        url: piper_url!("hifi_tts_92", "en_US-hifi_tts_92-medium.onnx.json"),
        sha256: "e593b75cb2795f02e3094831754746d1a9a5abfeb1f05f948c8d1753874e288b",
        size: 6_409,
    },
    licence: "CC BY 4.0 (Hi-Fi TTS dataset, NVIDIA)",
};

/// LJ Speech: U.S. English, female, trained from scratch on a public-domain
/// dataset.
pub const PIPER_LJSPEECH: PiperVoice = PiperVoice {
    id: "piper-ljspeech",
    model: ModelFile {
        name: "en_US-ljspeech-medium.onnx",
        url: piper_url!("ljspeech", "en_US-ljspeech-medium.onnx"),
        sha256: "6f52a751e2349abe7a76735eb09dc1875298c77ea2342ffd2fef79ff81b87f22",
        size: 63_531_379,
    },
    config: ModelFile {
        name: "en_US-ljspeech-medium.onnx.json",
        url: piper_url!("ljspeech", "en_US-ljspeech-medium.onnx.json"),
        sha256: "141d612cc0a95ed7efc1ca936b845c2364967f2e9217c5dbfcf69fc4d6c65860",
        size: 4_972,
    },
    licence: "public domain (LJ Speech dataset)",
};

/// Kristin: U.S. English, female, trained from scratch on LibriVox
/// recordings (public domain).
pub const PIPER_KRISTIN: PiperVoice = PiperVoice {
    id: "piper-kristin",
    model: ModelFile {
        name: "en_US-kristin-medium.onnx",
        url: piper_url!("kristin", "en_US-kristin-medium.onnx"),
        sha256: "5849957f929cbf720c258f8458692d6103fff2f0e3d3b19c8259474bb06a18d4",
        size: 63_531_379,
    },
    config: ModelFile {
        name: "en_US-kristin-medium.onnx.json",
        url: piper_url!("kristin", "en_US-kristin-medium.onnx.json"),
        sha256: "5681426d4aead22195de70531eeeeddb46493cfaffc5764b2ea3db73428b651c",
        size: 4_968,
    },
    licence: "public domain (LibriVox recordings)",
};

/// Kokoro-82M v1.0, int8, with its "af_heart" voice (U.S. English, female).
pub const KOKORO_AF_HEART: KokoroVoice = KokoroVoice {
    id: "kokoro-af_heart",
    model: ModelFile {
        name: "kokoro-v1.0-int8.onnx",
        url: kokoro_url!("onnx/model_quantized.onnx"),
        sha256: "fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478",
        size: 92_361_116,
    },
    style: ModelFile {
        name: "kokoro-v1.0-af_heart.bin",
        url: kokoro_url!("voices/af_heart.bin"),
        sha256: "d583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b",
        size: 522_240,
    },
    licence: "Apache-2.0 (hexgrad/Kokoro-82M)",
    lang: "en-us",
};

pub const VOICES: [Voice; 5] = [
    Voice::Kokoro(&KOKORO_AF_HEART),
    Voice::Piper(&PIPER_KATHLEEN),
    Voice::Piper(&PIPER_HIFI_TTS_92),
    Voice::Piper(&PIPER_LJSPEECH),
    Voice::Piper(&PIPER_KRISTIN),
];

/// Where eSpeak NG's English data is written (it is compiled into the app).
pub fn espeak_data_dir(data_dir: &Path) -> PathBuf {
    model::models_dir(data_dir).join("espeak-ng-data")
}

/// A loaded voice, ready to speak.
pub struct Synthesizer {
    phonemizer: Translator,
    engine: Engine,
}

enum Engine {
    Piper {
        session: Mutex<Session>,
        config: PiperConfig,
    },
    Kokoro {
        session: Mutex<Session>,
        styles: Vec<f32>,
    },
}

impl Synthesizer {
    /// Loads `voice` from `<data>/models`; its files must be downloaded.
    pub fn load(data_dir: &Path, voice: Voice) -> AppResult<Synthesizer> {
        for file in voice.files() {
            if !model::is_installed(data_dir, file) {
                return Err(AppError::NotFound(format!(
                    "the voice file {} is not downloaded yet",
                    file.name
                )));
            }
        }
        let espeak_dir = espeak_data_dir(data_dir);
        espeak_ng::install_bundled_language(&espeak_dir, "en")?;
        let path = |file: &ModelFile| model::model_path(data_dir, file);
        let (language, engine) = match voice {
            Voice::Piper(v) => {
                let config: PiperConfig = serde_json::from_slice(&std::fs::read(path(&v.config))?)
                    .map_err(|e| AppError::Speech(format!("unreadable voice settings: {e}")))?;
                let session = Mutex::new(open_session(&path(&v.model))?);
                (
                    config.espeak.voice.clone(),
                    Engine::Piper { session, config },
                )
            }
            Voice::Kokoro(v) => {
                let styles = read_styles(&std::fs::read(path(&v.style))?)?;
                let session = Mutex::new(open_session(&path(&v.model))?);
                (v.lang.to_string(), Engine::Kokoro { session, styles })
            }
        };
        let mut phonemizer = Translator::new(&language, Some(&espeak_dir)).map_err(espeak_error)?;
        if matches!(engine, Engine::Kokoro { .. }) {
            // Mark the letters of one phoneme ("a^ɪ") so the Kokoro mapping
            // can tell a diphthong from two vowels side by side.
            phonemizer.options.ipa_tie = Some('^');
        }
        Ok(Synthesizer { phonemizer, engine })
    }

    /// `text` spoken by this voice.
    pub fn synthesize(&self, text: &str) -> AppResult<Speech> {
        let text = crate::speech::check_text(text)?;
        let sentences = phonemize(&self.phonemizer, text)?;
        match &self.engine {
            Engine::Piper { session, config } => {
                let mut session = session.lock().unwrap_or_else(|e| e.into_inner());
                let mut samples = Vec::new();
                for sentence in &sentences {
                    let ids = piper_ids(sentence, config);
                    let mut chunk = run_piper(&mut session, config, ids)?;
                    normalize_peak(&mut chunk);
                    samples.extend(chunk);
                }
                Ok(Speech {
                    samples,
                    sample_rate: config.audio.sample_rate,
                })
            }
            Engine::Kokoro { session, styles } => {
                let ids = kokoro_ids(&kokoro_phonemes(&sentences.join(" ")));
                if ids.len() > KOKORO_MAX_TOKENS {
                    return Err(AppError::InvalidInput("text to say is too long".into()));
                }
                let mut session = session.lock().unwrap_or_else(|e| e.into_inner());
                let samples = run_kokoro(&mut session, styles, ids)?;
                Ok(Speech {
                    samples,
                    sample_rate: KOKORO_SAMPLE_RATE,
                })
            }
        }
    }
}

fn espeak_error(e: espeak_ng::Error) -> AppError {
    AppError::Speech(format!("text could not be turned into phonemes: {e}"))
}

fn ort_error(e: impl std::fmt::Display) -> AppError {
    AppError::Speech(format!("the voice failed: {e}"))
}

/// The one ONNX Runtime environment of the process (it allows only one).
pub(crate) fn environment() -> AppResult<&'static Environment> {
    static ENVIRONMENT: OnceLock<Environment> = OnceLock::new();
    static CREATING: Mutex<()> = Mutex::new(());
    if let Some(env) = ENVIRONMENT.get() {
        return Ok(env);
    }
    let _creating = CREATING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(env) = ENVIRONMENT.get() {
        return Ok(env);
    }
    // No telemetry: ONNX Runtime's Windows builds report usage by default.
    let env = ort::init()
        .with_name("eighth-rank")
        .with_telemetry(false)
        .build()
        .map_err(ort_error)?;
    Ok(ENVIRONMENT.get_or_init(|| env))
}

/// Threads for synthesis (a tool can override it to measure).
pub static TTS_THREADS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

fn open_session(model: &Path) -> AppResult<Session> {
    let chosen = TTS_THREADS.load(std::sync::atomic::Ordering::Relaxed);
    let threads = if chosen > 0 {
        chosen
    } else {
        // Measured on "knight takes e 5, check" (int8): 181 ms on 4 threads, 137 ms on 8, 124 ms on 16.
        std::thread::available_parallelism().map_or(4, |n| n.get().min(8))
    };
    Session::builder(environment()?)
        .map_err(ort_error)?
        .with_intra_threads(threads)
        .map_err(ort_error)?
        .commit_from_file(model)
        .map_err(ort_error)
}

// --- Text to phonemes -------------------------------------------------------

/// Text to IPA phonemes, one string per sentence, keeping the punctuation the
/// voices were trained with: ", " after a clause, "." "?" or "!" at the end
/// (as piper1-gpl's espeak phonemizer and kokoro.js write it).
fn phonemize(translator: &Translator, text: &str) -> AppResult<Vec<String>> {
    let text = say_file_a(text);
    let mut sentences = Vec::new();
    let mut current = String::new();
    for (words, mark) in clauses(&text) {
        let ipa = translator.text_to_ipa(words).map_err(espeak_error)?;
        current.push_str(strip_language_flags(&ipa.replace('\n', " ")).trim());
        match mark {
            Some(mark @ ('.' | '!' | '?')) => {
                current.push(mark);
                sentences.push(std::mem::take(&mut current));
            }
            Some(mark) => {
                current.push(mark);
                current.push(' ');
            }
            None => {}
        }
    }
    let rest = current.trim_end();
    if !rest.is_empty() {
        sentences.push(rest.to_string());
    }
    Ok(sentences)
}

/// The punctuation that ends a clause, when a space or the end follows it.
const CLAUSE_MARKS: [char; 6] = [',', ';', ':', '.', '!', '?'];

/// "e 4, check" → [("e 4", Some(',')), (" check", None)].
fn clauses(text: &str) -> Vec<(&str, Option<char>)> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut chars = text.char_indices().peekable();
    while let Some((i, c)) = chars.next() {
        let at_break = chars.peek().is_none_or(|(_, next)| next.is_whitespace());
        if CLAUSE_MARKS.contains(&c) && at_break {
            out.push((&text[start..i], Some(c)));
            start = i + c.len_utf8();
        }
    }
    if !text[start..].trim().is_empty() {
        out.push((&text[start..], None));
    }
    out
}

/// eSpeak reads a lone "a" as the article ("uh"); before a rank ("a 1",
/// "A one") it is the file, said like the letter. "eh" is what eSpeak reads
/// as /eɪ/.
pub(crate) fn say_file_a(text: &str) -> String {
    let words: Vec<&str> = text.split(' ').collect();
    const RANKS: [&str; 8] = [
        "one", "two", "three", "four", "five", "six", "seven", "eight",
    ];
    let is_rank = |w: &&str| {
        w.starts_with(|c: char| ('1'..='8').contains(&c))
            || RANKS.contains(&w.to_lowercase().as_str())
    };
    words
        .iter()
        .enumerate()
        .map(|(i, w)| {
            if (*w == "a" || *w == "A") && words.get(i + 1).is_some_and(is_rank) {
                "eh"
            } else {
                w
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Drops eSpeak's language-switch flags, e.g. "(fr)", around foreign words.
fn strip_language_flags(ipa: &str) -> String {
    let mut out = String::with_capacity(ipa.len());
    let mut depth = 0usize;
    for c in ipa.chars() {
        match c {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out
}

// --- Piper ------------------------------------------------------------------

#[derive(Deserialize)]
struct PiperConfig {
    audio: PiperAudio,
    espeak: PiperEspeak,
    inference: PiperInference,
    phoneme_id_map: HashMap<String, Vec<i64>>,
    #[serde(default)]
    num_speakers: u32,
    /// Piper 1.5 voices give each English diphthong one id.
    #[serde(default)]
    vowel_clusters: Vec<Vec<String>>,
}

#[derive(Deserialize)]
struct PiperAudio {
    sample_rate: u32,
}

#[derive(Deserialize)]
struct PiperEspeak {
    voice: String,
}

#[derive(Deserialize)]
struct PiperInference {
    noise_scale: f32,
    length_scale: f32,
    noise_w: f32,
}

/// piper1-gpl's `phonemes_to_ids`: "^", then each phoneme followed by the
/// pad "_", then "$". Phonemes the voice does not know are left out.
fn phonemes_to_ids(phonemes: &[String], map: &HashMap<String, Vec<i64>>) -> Vec<i64> {
    let get = |p: &str| map.get(p).map(Vec::as_slice).unwrap_or_default();
    let mut ids = Vec::with_capacity(phonemes.len() * 2 + 3);
    ids.extend_from_slice(get("^"));
    ids.extend_from_slice(get("_"));
    for phoneme in phonemes {
        if let Some(id) = map.get(phoneme) {
            ids.extend_from_slice(id);
            ids.extend_from_slice(get("_"));
        } else {
            log::debug!("the voice has no id for the phoneme {phoneme:?}");
        }
    }
    ids.extend_from_slice(get("$"));
    ids
}

/// piper1-gpl's `_merge_known_vowel_clusters`: the longest known cluster
/// starting at each phoneme becomes one phoneme.
fn merge_vowel_clusters(phonemes: Vec<String>, clusters: &[Vec<String>]) -> Vec<String> {
    let longest = clusters.iter().map(Vec::len).max().unwrap_or(0);
    if longest < 2 {
        return phonemes;
    }
    let mut out = Vec::with_capacity(phonemes.len());
    let mut i = 0;
    while i < phonemes.len() {
        let found = (2..=longest.min(phonemes.len() - i))
            .rev()
            .find(|&n| clusters.iter().any(|c| c[..] == phonemes[i..i + n]));
        match found {
            Some(n) => {
                out.push(phonemes[i..i + n].concat());
                i += n;
            }
            None => {
                out.push(phonemes[i].clone());
                i += 1;
            }
        }
    }
    out
}

fn piper_ids(sentence: &str, config: &PiperConfig) -> Vec<i64> {
    // One phoneme per code point, as piper1-gpl splits them (it also applies
    // NFD first, which changes nothing in eSpeak's English output).
    let phonemes = sentence.chars().map(String::from).collect();
    let phonemes = merge_vowel_clusters(phonemes, &config.vowel_clusters);
    phonemes_to_ids(&phonemes, &config.phoneme_id_map)
}

/// piper1-gpl scales each sentence so its loudest sample is at full scale
/// (`normalize_audio`, on by default); its voices come out quiet otherwise.
fn normalize_peak(audio: &mut [f32]) {
    let peak = audio.iter().fold(0.0f32, |m, s| m.max(s.abs()));
    let scale = if peak < 1e-8 { 0.0 } else { 1.0 / peak };
    for s in audio {
        *s = (*s * scale).clamp(-1.0, 1.0);
    }
}

fn run_piper(session: &mut Session, config: &PiperConfig, ids: Vec<i64>) -> AppResult<Vec<f32>> {
    let n = ids.len();
    let inference = &config.inference;
    let scales = vec![
        inference.noise_scale,
        inference.length_scale,
        inference.noise_w,
    ];
    let mut inputs = ort::inputs![
        "input" => Tensor::from_array(([1usize, n], ids)).map_err(ort_error)?,
        "input_lengths" => Tensor::from_array(([1usize], vec![n as i64])).map_err(ort_error)?,
        "scales" => Tensor::from_array(([3usize], scales)).map_err(ort_error)?,
    ];
    if config.num_speakers > 1 {
        let sid = Tensor::from_array(([1usize], vec![0i64])).map_err(ort_error)?;
        inputs.push(("sid".into(), sid.into()));
    }
    let outputs = session.run(inputs).map_err(ort_error)?;
    let (_, audio) = outputs["output"]
        .try_extract_tensor::<f32>()
        .map_err(ort_error)?;
    Ok(audio.to_vec())
}

// --- Kokoro -----------------------------------------------------------------

const KOKORO_SAMPLE_RATE: u32 = 24_000;
/// The model reads at most 512 tokens, two of which are the pads at each end.
const KOKORO_MAX_TOKENS: usize = 510;
const KOKORO_STYLE_LEN: usize = 256;

/// Kokoro v1.0's phoneme vocabulary (hexgrad/Kokoro-82M config.json); 0 is
/// the pad.
const KOKORO_VOCAB: [(char, i64); 114] = [
    (';', 1),
    (':', 2),
    (',', 3),
    ('.', 4),
    ('!', 5),
    ('?', 6),
    ('—', 9),
    ('…', 10),
    ('"', 11),
    ('(', 12),
    (')', 13),
    ('“', 14),
    ('”', 15),
    (' ', 16),
    ('\u{303}', 17),
    ('ʣ', 18),
    ('ʥ', 19),
    ('ʦ', 20),
    ('ʨ', 21),
    ('ᵝ', 22),
    ('ꭧ', 23),
    ('A', 24),
    ('I', 25),
    ('O', 31),
    ('Q', 33),
    ('S', 35),
    ('T', 36),
    ('W', 39),
    ('Y', 41),
    ('ᵊ', 42),
    ('a', 43),
    ('b', 44),
    ('c', 45),
    ('d', 46),
    ('e', 47),
    ('f', 48),
    ('h', 50),
    ('i', 51),
    ('j', 52),
    ('k', 53),
    ('l', 54),
    ('m', 55),
    ('n', 56),
    ('o', 57),
    ('p', 58),
    ('q', 59),
    ('r', 60),
    ('s', 61),
    ('t', 62),
    ('u', 63),
    ('v', 64),
    ('w', 65),
    ('x', 66),
    ('y', 67),
    ('z', 68),
    ('ɑ', 69),
    ('ɐ', 70),
    ('ɒ', 71),
    ('æ', 72),
    ('β', 75),
    ('ɔ', 76),
    ('ɕ', 77),
    ('ç', 78),
    ('ɖ', 80),
    ('ð', 81),
    ('ʤ', 82),
    ('ə', 83),
    ('ɚ', 85),
    ('ɛ', 86),
    ('ɜ', 87),
    ('ɟ', 90),
    ('ɡ', 92),
    ('ɥ', 99),
    ('ɨ', 101),
    ('ɪ', 102),
    ('ʝ', 103),
    ('ɯ', 110),
    ('ɰ', 111),
    ('ŋ', 112),
    ('ɳ', 113),
    ('ɲ', 114),
    ('ɴ', 115),
    ('ø', 116),
    ('ɸ', 118),
    ('θ', 119),
    ('œ', 120),
    ('ɹ', 123),
    ('ɾ', 125),
    ('ɻ', 126),
    ('ʁ', 128),
    ('ɽ', 129),
    ('ʂ', 130),
    ('ʃ', 131),
    ('ʈ', 132),
    ('ʧ', 133),
    ('ʊ', 135),
    ('ʋ', 136),
    ('ʌ', 138),
    ('ɣ', 139),
    ('ɤ', 140),
    ('χ', 142),
    ('ʎ', 143),
    ('ʒ', 147),
    ('ʔ', 148),
    ('ˈ', 156),
    ('ˌ', 157),
    ('ː', 158),
    ('ʰ', 162),
    ('ʲ', 164),
    ('↓', 169),
    ('→', 171),
    ('↗', 172),
    ('↘', 173),
    ('ᵻ', 177),
];

/// eSpeak's IPA (with "^" ties) in the phonemes Kokoro v1.0 was trained on:
/// misaki's `EspeakFallback` for U.S. English (hexgrad/misaki, espeak.py).
fn kokoro_phonemes(espeak: &str) -> String {
    // Longest first, as misaki sorts them.
    const E2M: [(&str, &str); 20] = [
        ("ʔˌn\u{329}", "ʔn"),
        ("ʔn\u{329}", "ʔn"),
        ("a^ɪ", "I"),
        ("a^ʊ", "W"),
        ("d^ʒ", "ʤ"),
        ("e^ɪ", "A"),
        ("t^ʃ", "ʧ"),
        ("ɔ^ɪ", "Y"),
        ("ə^l", "ᵊl"),
        ("ʲo", "jo"),
        ("ʲə", "jə"),
        ("e", "A"),
        ("ʲ", ""),
        ("ɚ", "əɹ"),
        ("r", "ɹ"),
        ("x", "k"),
        ("ç", "k"),
        ("ɐ", "ə"),
        ("ɬ", "l"),
        ("\u{303}", ""),
    ];
    let mut ps = espeak.trim().to_string();
    for (from, to) in E2M {
        ps = ps.replace(from, to);
    }
    // A syllabic consonant ("n̩") becomes "ᵊn".
    let mut syllabic = String::with_capacity(ps.len());
    let mut chars = ps.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{329}' {
            continue;
        }
        if !c.is_whitespace() && chars.peek() == Some(&'\u{329}') {
            syllabic.push('ᵊ');
        }
        syllabic.push(c);
    }
    syllabic
        .replace("o^ʊ", "O")
        .replace("ɜːɹ", "ɜɹ")
        .replace("ɜː", "ɜɹ")
        .replace("ɪə", "iə")
        .replace('ː', "")
        .replace('o', "ɔ")
        .replace('ɾ', "T")
        .replace('ʔ', "t")
        .replace('^', "")
}

fn kokoro_ids(phonemes: &str) -> Vec<i64> {
    phonemes
        .chars()
        .filter_map(|c| {
            KOKORO_VOCAB
                .iter()
                .find(|(v, _)| *v == c)
                .map(|(_, id)| *id)
        })
        .collect()
}

/// The voice file: 510 rows of 256 little-endian f32.
fn read_styles(bytes: &[u8]) -> AppResult<Vec<f32>> {
    if bytes.len() != KOKORO_MAX_TOKENS * KOKORO_STYLE_LEN * 4 {
        return Err(AppError::Speech("the voice file has the wrong size".into()));
    }
    Ok(bytes
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .collect())
}

/// The speaker's style for an input of `tokens` tokens (Kokoro picks it by
/// length).
fn style_for(styles: &[f32], tokens: usize) -> &[f32] {
    let row = tokens.min(KOKORO_MAX_TOKENS - 1);
    &styles[row * KOKORO_STYLE_LEN..(row + 1) * KOKORO_STYLE_LEN]
}

fn run_kokoro(session: &mut Session, styles: &[f32], ids: Vec<i64>) -> AppResult<Vec<f32>> {
    let style = style_for(styles, ids.len()).to_vec();
    let mut padded = Vec::with_capacity(ids.len() + 2);
    padded.push(0);
    padded.extend(ids);
    padded.push(0);
    let n = padded.len();
    let outputs = session
        .run(ort::inputs![
            "input_ids" => Tensor::from_array(([1usize, n], padded)).map_err(ort_error)?,
            "style" => Tensor::from_array(([1usize, KOKORO_STYLE_LEN], style)).map_err(ort_error)?,
            "speed" => Tensor::from_array(([1usize], vec![1.0f32])).map_err(ort_error)?,
        ])
        .map_err(ort_error)?;
    let (_, audio) = outputs["waveform"]
        .try_extract_tensor::<f32>()
        .map_err(ort_error)?;
    Ok(audio.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn translator(language: &str, tie: bool) -> (tempfile::TempDir, Translator) {
        let dir = tempfile::tempdir().unwrap();
        let data = espeak_data_dir(dir.path());
        espeak_ng::install_bundled_language(&data, "en").unwrap();
        let mut t = Translator::new(language, Some(&data)).unwrap();
        if tie {
            t.options.ipa_tie = Some('^');
        }
        (dir, t)
    }

    #[test]
    fn the_english_phoneme_data_is_written_out_from_the_app() {
        let dir = tempfile::tempdir().unwrap();
        let data = espeak_data_dir(dir.path());
        espeak_ng::install_bundled_language(&data, "en").unwrap();
        for file in ["en_dict", "phontab", "phondata", "phonindex", "intonations"] {
            assert!(data.join(file).is_file(), "{file} missing");
        }
        assert!(data.starts_with(model::models_dir(dir.path())));
    }

    /// Expected phonemes: eSpeak NG's C library (espeak_TextToPhonemes, IPA,
    /// en-us), the reference the Rust port is checked against; the clause
    /// punctuation is put back as piper1-gpl does (", " and a final "?").
    #[test]
    fn moves_become_espeak_phonemes_with_their_punctuation() {
        let (_dir, t) = translator("en-us", false);
        assert_eq!(
            phonemize(&t, "knight takes e 5, check").unwrap(),
            ["nˈaɪt tˈeɪks ˈiː fˈaɪv, tʃˈɛk"]
        );
        assert_eq!(
            phonemize(&t, "Which one: knight b d 2 or knight f d 2?").unwrap(),
            ["wˌɪtʃ wˈʌn: nˈaɪt bˈiː dˈiː tˈuː ɔːɹ nˈaɪt ˈɛf dˈiː tˈuː?"]
        );
        assert_eq!(
            phonemize(&t, "short castle. Check!").unwrap(),
            ["ʃˈɔːɹt kˈæsəl.", "tʃˈɛk!"]
        );
    }

    #[test]
    fn the_a_file_is_said_as_the_letter_not_the_article() {
        let (_dir, t) = translator("en-us", false);
        let rook = phonemize(&t, "rook a 1").unwrap().concat();
        assert!(rook.contains("ˈeɪ"), "{rook}");
        assert!(!rook.contains('ɐ'), "{rook}");
        assert_eq!(say_file_a("b takes a 3, check"), "b takes eh 3, check");
        assert_eq!(say_file_a("promotes to a queen"), "promotes to a queen");
        assert_eq!(say_file_a("a"), "a");
    }

    #[test]
    fn clauses_split_only_at_punctuation_before_a_space_or_the_end() {
        assert_eq!(
            clauses("e 4, check"),
            [("e 4", Some(',')), (" check", None)]
        );
        assert_eq!(
            clauses("Which one: b?"),
            [("Which one", Some(':')), (" b", Some('?'))]
        );
        assert_eq!(clauses("2.5"), [("2.5", None)]);
        assert!(clauses("").is_empty());
    }

    /// piper1-gpl voice.py: audio / max(abs(audio)); silence stays silent.
    #[test]
    fn piper_sentences_are_scaled_to_full_scale() {
        let mut audio = [0.1, -0.2, 0.05];
        normalize_peak(&mut audio);
        assert_eq!(audio, [0.5, -1.0, 0.25]);
        let mut silence = [0.0, 1e-9];
        normalize_peak(&mut silence);
        assert_eq!(silence, [0.0, 0.0]);
    }

    #[test]
    fn language_flags_are_dropped() {
        assert_eq!(strip_language_flags("(fr)bɔ̃ʒˈuʁ(en) wˈʌn"), "bɔ̃ʒˈuʁ wˈʌn");
    }

    /// piper1-gpl phoneme_ids.py: BOS, PAD, then each phoneme and a PAD, EOS.
    #[test]
    fn piper_ids_put_a_pad_after_the_start_and_every_phoneme() {
        let map: HashMap<String, Vec<i64>> = [("_", 0), ("^", 1), ("$", 2), ("a", 14), ("b", 15)]
            .into_iter()
            .map(|(k, v)| (k.to_string(), vec![v]))
            .collect();
        let phonemes = ["a", "?", "b"].map(String::from);
        assert_eq!(phonemes_to_ids(&phonemes, &map), [1, 0, 14, 0, 15, 0, 2]);
    }

    /// piper1-gpl `_merge_known_vowel_clusters`, with the clusters the Piper
    /// 1.5 English voices list in their .onnx.json.
    #[test]
    fn english_diphthongs_become_one_piper_phoneme() {
        let clusters: Vec<Vec<String>> =
            [["a", "ɪ"], ["a", "ʊ"], ["e", "ɪ"], ["o", "ʊ"], ["ɔ", "ɪ"]]
                .iter()
                .map(|c| c.map(String::from).to_vec())
                .collect();
        let split = |s: &str| s.chars().map(String::from).collect::<Vec<_>>();
        assert_eq!(
            merge_vowel_clusters(split("nˈaɪt tˈeɪks"), &clusters),
            ["n", "ˈ", "aɪ", "t", " ", "t", "ˈ", "eɪ", "k", "s"]
        );
        assert_eq!(merge_vowel_clusters(split("aɪ"), &[]), ["a", "ɪ"]);
    }

    /// Expected: misaki's U.S. "gold" lexicon (hexgrad/misaki us_gold.json),
    /// which Kokoro was trained on: knight nˈIt, check ʧˈɛk, castle kˈæsᵊl,
    /// four fˈɔɹ, five fˈIv, short ʃˈɔɹt, queen kwˈin, mate mˈAt, which wˌɪʧ,
    /// one wˈʌn, or ɔɹ, two tˈu.
    #[test]
    fn espeak_phonemes_become_the_ones_kokoro_was_trained_on() {
        let (_dir, t) = translator("en-us", true);
        let kokoro = |text: &str| kokoro_phonemes(&phonemize(&t, text).unwrap().join(" "));
        assert_eq!(
            kokoro("knight takes e 5, check"),
            "nˈIt tˈAks ˈi fˈIv, ʧˈɛk"
        );
        assert_eq!(kokoro("short castle"), "ʃˈɔɹt kˈæsᵊl");
        assert_eq!(kokoro("queen h 5, mate"), "kwˈin ˈAʧ fˈIv, mˈAt");
        assert_eq!(
            kokoro("Which one: knight b d 2 or knight f d 2?"),
            "wˌɪʧ wˈʌn: nˈIt bˈi dˈi tˈu ɔɹ nˈIt ˈɛf dˈi tˈu?"
        );
        // misaki: a syllabic consonant gets a schwa in front.
        assert_eq!(kokoro_phonemes("bˈʌʔn\u{329}"), "bˈʌtn");
        assert_eq!(kokoro_phonemes("kˈɑːtn\u{329}"), "kˈɑtᵊn");
    }

    /// Ids from hexgrad/Kokoro-82M config.json.
    #[test]
    fn kokoro_ids_follow_the_published_vocabulary() {
        assert_eq!(kokoro_ids("nˈIt, ʧ?"), [56, 156, 25, 62, 3, 16, 133, 6]);
        assert_eq!(kokoro_ids("¿x"), [66], "unknown symbols are left out");
        let mut ids: Vec<i64> = KOKORO_VOCAB.iter().map(|(_, id)| *id).collect();
        ids.dedup();
        assert_eq!(ids.len(), 114);
        assert!(ids.iter().all(|&id| id > 0), "0 is the pad");
    }

    #[test]
    fn the_kokoro_style_is_picked_by_input_length() {
        let bytes: Vec<u8> = (0..KOKORO_MAX_TOKENS * KOKORO_STYLE_LEN)
            .flat_map(|i| ((i / KOKORO_STYLE_LEN) as f32).to_le_bytes())
            .collect();
        let styles = read_styles(&bytes).unwrap();
        assert_eq!(style_for(&styles, 7), [7.0; KOKORO_STYLE_LEN]);
        assert_eq!(style_for(&styles, 9999), [509.0; KOKORO_STYLE_LEN]);
        assert!(read_styles(&bytes[4..]).is_err());
    }

    #[test]
    fn a_voice_that_is_not_downloaded_is_reported_as_missing() {
        let dir = tempfile::tempdir().unwrap();
        for voice in VOICES {
            assert!(!voice.is_installed(dir.path()));
            let err = Synthesizer::load(dir.path(), voice).err().unwrap();
            assert!(matches!(err, AppError::NotFound(_)), "{err}");
        }
    }

    #[test]
    fn every_voice_file_is_pinned_to_a_revision_size_and_hash() {
        let mut names = std::collections::HashSet::new();
        let mut ids = std::collections::HashSet::new();
        for voice in VOICES {
            assert!(!voice.licence().is_empty());
            assert!(ids.insert(voice.id()), "{} twice", voice.id());
            for file in voice.files() {
                assert!(names.insert(file.name), "{} twice", file.name);
                assert_eq!(file.sha256.len(), 64);
                assert!(file.sha256.chars().all(|c| c.is_ascii_hexdigit()));
                assert!(file.size > 0);
                assert!(file.url.starts_with("https://huggingface.co/"));
                assert!(
                    file.url
                        .contains("/resolve/b955d4c0b44d917ff51af8cd5710545f874ccc54/")
                        || file
                            .url
                            .contains("/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/"),
                    "{} is not pinned to a revision",
                    file.url
                );
            }
        }
        // The Piper files are stored under their published names.
        for voice in VOICES {
            if let Voice::Piper(v) = voice {
                assert!(v.model.url.ends_with(v.model.name));
                assert!(v.config.url.ends_with(v.config.name));
            }
        }
    }

    /// A damaged download (the right size, the wrong content) is reported as
    /// an error, never a crash.
    #[cfg(unix)]
    #[test]
    fn a_damaged_voice_is_reported_not_crashed_on() {
        let dir = tempfile::tempdir().unwrap();
        for file in Voice::Kokoro(&KOKORO_AF_HEART).files() {
            let path = model::model_path(dir.path(), file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            // Zeros, without using the disk.
            std::fs::File::create(&path)
                .unwrap()
                .set_len(file.size)
                .unwrap();
        }
        let err = Synthesizer::load(dir.path(), Voice::Kokoro(&KOKORO_AF_HEART))
            .err()
            .unwrap();
        assert!(err.to_string().contains("the voice failed"), "{err}");
    }

    #[test]
    fn synthesizer_can_be_shared_between_threads() {
        fn shared<T: Send + Sync>() {}
        shared::<Synthesizer>();
    }

    // With the voice downloaded (EIGHTH_RANK_TTS_DATA, a data folder with the
    // voice pack; CI caches it). Without it these return at once.

    use crate::voice::testing::{self, rms, speaking_models};

    /// The app's voice: Kokoro with "Heart", in a data folder of its own.
    fn heart() -> Option<(tempfile::TempDir, Synthesizer)> {
        let data = speaking_models()?.data();
        let synth = Synthesizer::load(data.path(), Voice::Kokoro(&KOKORO_AF_HEART)).unwrap();
        Some((data, synth))
    }

    /// Speech at Kokoro's 24 kHz, clearly audible, and as long as the words
    /// take to say: five words and a pause, at a natural 2–4 words a second,
    /// take 1 to 3.5 s; more words take longer.
    #[test]
    fn kokoro_says_a_move_as_speech_of_a_natural_length() {
        let Some((_data, heart)) = heart() else {
            return; // needs the downloaded voice
        };
        let speech = heart.synthesize("knight takes e 5, check").unwrap();
        println!("{} s, RMS {}", speech.seconds(), rms(&speech.samples));
        assert_eq!(speech.sample_rate, 24_000);
        assert!(
            (1.0..3.5).contains(&speech.seconds()),
            "{} s",
            speech.seconds()
        );
        assert!(speech.samples.iter().all(|s| s.is_finite()));
        assert!(rms(&speech.samples) > 0.02, "{}", rms(&speech.samples));
        let short = heart.synthesize("e 4").unwrap();
        let long = heart
            .synthesize("Which one: knight b d 2 or knight f d 2?")
            .unwrap();
        assert!(short.seconds() < speech.seconds() && speech.seconds() < long.seconds());
        // Two sentences are said one after the other.
        let castle = heart.synthesize("short castle").unwrap();
        let castle_check = heart.synthesize("short castle. Check!").unwrap();
        assert!(castle_check.seconds() > castle.seconds() + 0.2);
    }

    /// "Heart" is a U.S. English woman's voice: its pitch is in the range of
    /// women's speaking voices (typically 165–255 Hz; men's 85–155 Hz).
    #[test]
    fn the_heart_voice_speaks_at_a_womans_pitch() {
        let Some((_data, heart)) = heart() else {
            return;
        };
        let speech = heart.synthesize("knight takes e 5, check").unwrap();
        let f0 = testing::pitch(&speech.samples, speech.sample_rate).unwrap();
        println!("pitch {f0} Hz");
        assert!((160.0..300.0).contains(&f0), "{f0} Hz");
    }

    /// The voice's language decides the accent. British English says
    /// "short" without its r and "castle" without the vowel of "cat"
    /// (Cambridge Dictionary: UK /ʃɔːt/, /ˈkɑː.səl/; US /ʃɔːrt/, /ˈkæs.əl/).
    #[test]
    fn the_language_setting_decides_the_accent() {
        static BRITISH_HEART: KokoroVoice = KokoroVoice {
            id: "kokoro-af_heart-en-gb",
            lang: "en-gb",
            ..KOKORO_AF_HEART
        };
        let Some(models) = speaking_models() else {
            return;
        };
        let data = models.data();
        let said = |voice: &'static KokoroVoice, text: &str| {
            let synth = Synthesizer::load(data.path(), Voice::Kokoro(voice)).unwrap();
            let phonemes = kokoro_phonemes(&phonemize(&synth.phonemizer, text).unwrap().join(" "));
            (phonemes, synth.synthesize(text).unwrap())
        };
        let (us, us_speech) = said(&KOKORO_AF_HEART, "short castle");
        let (uk, uk_speech) = said(&BRITISH_HEART, "short castle");
        assert_eq!(us, "ʃˈɔɹt kˈæsᵊl");
        assert!(!uk.contains('ɹ') && !uk.contains('æ'), "{uk}");
        assert!(us_speech.seconds() > 0.4 && uk_speech.seconds() > 0.4);
        assert_ne!(us_speech.samples, uk_speech.samples);
    }

    #[test]
    fn text_kokoro_cannot_say_at_once_is_refused() {
        let Some((_data, heart)) = heart() else {
            return;
        };
        // 150 times "double-u" (/ˈdʌbəljuː/, nine sounds): far over the 510 the model reads.
        let err = heart.synthesize(&"w ".repeat(150)).err().unwrap();
        assert!(matches!(err, AppError::InvalidInput(_)), "{err}");
        let err = heart.synthesize(" ").err().unwrap();
        assert!(matches!(err, AppError::InvalidInput(_)), "{err}");
    }

    /// What Kokoro says, the speech model hears (with both downloaded).
    #[test]
    fn the_speech_model_hears_what_kokoro_says() {
        let Some((_data, heart)) = heart() else {
            return;
        };
        let Some(listening) = testing::listening_models() else {
            return;
        };
        let data = listening.data();
        let mut cohere = super::super::cohere::Cohere::load(data.path(), 4).unwrap();
        let mut hear = |text: &str| {
            let speech = heart.synthesize(text).unwrap();
            let audio = super::super::audio::resample(
                &speech.samples,
                speech.sample_rate,
                super::super::audio::SAMPLE_RATE,
            );
            cohere.transcribe(&audio).unwrap()
        };
        let text = hear("knight f 3");
        assert!(testing::names_knight_f3(&text), "{text}");
        let text = hear("short castle").to_lowercase();
        assert!(text.contains("short castle"), "{text}");
    }
}

/// Hand-run tools (the `dev-tools` feature), not tests: they write voice
/// samples to listen to, or measure speed. Each takes its folders from
/// EIGHTH_RANK_TTS_DATA (a data folder; voices are downloaded into its
/// models/ folder when missing) and EIGHTH_RANK_TTS_SAMPLES (where the WAV
/// files go), e.g.
///
///     EIGHTH_RANK_TTS_DATA=<data> EIGHTH_RANK_TTS_SAMPLES=<out> cargo test --release \
///       --manifest-path src-tauri/Cargo.toml --features dev-tools -- --ignored --nocapture write_sample_phrases
#[cfg(all(test, feature = "dev-tools"))]
mod tools {
    use super::*;

    /// The phrases the owner compares the voices with.
    const SAMPLE_PHRASES: [&str; 6] = [
        "knight takes e 5, check",
        "e 4",
        "short castle",
        "bishop f 4",
        "queen h 5, mate",
        "Which one: knight b d 2 or knight f d 2?",
    ];

    /// A tool: the three comparison lines in more Kokoro speakers (same model,
    /// one 0.5 MB style file each), written as EIGHTH_RANK_TTS_SAMPLES/kokoro-<id>/pN.wav.
    #[test]
    #[ignore]
    fn write_kokoro_speakers() {
        use std::sync::atomic::AtomicBool;
        let data =
            PathBuf::from(std::env::var("EIGHTH_RANK_TTS_DATA").expect("EIGHTH_RANK_TTS_DATA"));
        let out = PathBuf::from(
            std::env::var("EIGHTH_RANK_TTS_SAMPLES").expect("EIGHTH_RANK_TTS_SAMPLES"),
        );
        const SPEAKERS: [(&str, &str, &str); 8] = [
            (
                "af_bella",
                "f69d836209b78eb8c66e75e3cda491e26ea838a3674257e9d4e5703cbaf55c8b",
                "en-us",
            ),
            (
                "af_nicole",
                "cd2191ab31b914ed7b318416b0e4440fdf392ddad9106a060819aa600a64f59a",
                "en-us",
            ),
            (
                "af_sarah",
                "4409fbc125afabacc615d94db5398d847006a737b0247d6892b7a9a0007a2f0a",
                "en-us",
            ),
            (
                "am_michael",
                "1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1",
                "en-us",
            ),
            (
                "am_fenrir",
                "c27989f741f7ee34d273a39d8a595cc0837d35f5ced9a29b7cc162614616df43",
                "en-us",
            ),
            (
                "am_puck",
                "fcf73c989033e9233e0b98713eca600c8c74dcc1614b37009d5450ff4a2274a0",
                "en-us",
            ),
            (
                "bf_emma",
                "669fe0647f9dd04fcab92f1439a40eeb4c8b4ab1f82e4996fe3d918ce4a63b73",
                "en-gb",
            ),
            (
                "bm_george",
                "c4b235a4c1f2cd3b939fed08b899ce9385638b763f7b73a59616c4fc9bd6c9bc",
                "en-gb",
            ),
        ];
        const LINES: [&str; 3] = [
            "knight takes e 5, check",
            "short castle",
            "Which one: knight b d 2 or knight f d 2?",
        ];
        for (name, sha, lang) in SPEAKERS {
            let file: &'static str = Box::leak(format!("kokoro-v1.0-{name}.bin").into_boxed_str());
            let url: &'static str = Box::leak(
                format!(
                    "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/voices/{name}.bin"
                )
                .into_boxed_str(),
            );
            let voice: &'static KokoroVoice = Box::leak(Box::new(KokoroVoice {
                id: Box::leak(format!("kokoro-{name}").into_boxed_str()),
                model: KOKORO_AF_HEART.model,
                style: ModelFile {
                    name: file,
                    url,
                    sha256: sha,
                    size: 522_240,
                },
                licence: KOKORO_AF_HEART.licence,
                lang,
            }));
            if !model::is_installed(&data, &voice.style) {
                model::download(&data, &voice.style, &AtomicBool::new(false), |_| {}).unwrap();
            }
            let synth = Synthesizer::load(&data, Voice::Kokoro(voice)).unwrap();
            let dir = out.join(voice.id);
            std::fs::create_dir_all(&dir).unwrap();
            for (i, line) in LINES.iter().enumerate() {
                let t = std::time::Instant::now();
                let speech = synth.synthesize(line).unwrap();
                println!("{} {:>4} ms {line:?}", voice.id, t.elapsed().as_millis());
                write_wav(&dir.join(format!("p{}.wav", i + 1)), &speech);
            }
        }
    }

    /// A tool: Kokoro's speed by model file and thread count, on one phrase.
    #[test]
    #[ignore]
    fn kokoro_speed() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let data =
            PathBuf::from(std::env::var("EIGHTH_RANK_TTS_DATA").expect("EIGHTH_RANK_TTS_DATA"));
        let variants: [(&str, &str, &str, u64); 3] = [
            (
                "int8",
                "onnx/model_quantized.onnx",
                "fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478",
                92_361_116,
            ),
            (
                "fp16",
                "onnx/model_fp16.onnx",
                "ba4527a874b42b21e35f468c10d326fdff3c7fc8cac1f85e9eb6c0dfc35c334a",
                163_234_740,
            ),
            (
                "fp32",
                "onnx/model.onnx",
                "8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb",
                325_532_232,
            ),
        ];
        for (label, path, sha, size) in variants {
            let name: &'static str =
                Box::leak(format!("kokoro-v1.0-{label}.onnx").into_boxed_str());
            let url: &'static str = Box::leak(
                format!("https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/{path}")
                    .into_boxed_str(),
            );
            let voice: &'static KokoroVoice = Box::leak(Box::new(KokoroVoice {
                id: "kokoro-speed",
                model: ModelFile {
                    name,
                    url,
                    sha256: Box::leak(sha.to_string().into_boxed_str()),
                    size,
                },
                style: KOKORO_AF_HEART.style,
                licence: "",
                lang: "en-us",
            }));
            if !model::is_installed(&data, &voice.model) {
                model::download(&data, &voice.model, &AtomicBool::new(false), |_| {}).unwrap();
            }
            for threads in [1, 2, 4, 8, 12, 16] {
                TTS_THREADS.store(threads, Ordering::Relaxed);
                let synth = Synthesizer::load(&data, Voice::Kokoro(voice)).unwrap();
                synth.synthesize("e 4").unwrap(); // warm up
                let mut times = Vec::new();
                for _ in 0..5 {
                    let t = std::time::Instant::now();
                    synth.synthesize("knight takes e 5, check").unwrap();
                    times.push(t.elapsed().as_millis());
                }
                times.sort();
                println!(
                    "{label} threads {threads:>2}: median {} ms (min {} max {})",
                    times[2], times[0], times[4]
                );
            }
        }
        TTS_THREADS.store(0, Ordering::Relaxed);
    }

    /// A tool: the comparison lines from each Kokoro model file (same speaker),
    /// to hear whether int8 loses anything against fp16 / fp32.
    #[test]
    #[ignore]
    fn write_kokoro_variants() {
        let data =
            PathBuf::from(std::env::var("EIGHTH_RANK_TTS_DATA").expect("EIGHTH_RANK_TTS_DATA"));
        let out = PathBuf::from(
            std::env::var("EIGHTH_RANK_TTS_SAMPLES").expect("EIGHTH_RANK_TTS_SAMPLES"),
        );
        const LINES: [&str; 3] = [
            "knight takes e 5, check",
            "short castle",
            "Which one: knight b d 2 or knight f d 2?",
        ];
        for (label, size) in [
            ("int8", 92_361_116u64),
            ("fp16", 163_234_740),
            ("fp32", 325_532_232),
        ] {
            let file = if label == "int8" {
                "kokoro-v1.0-int8.onnx".to_string()
            } else {
                format!("kokoro-v1.0-{label}.onnx")
            };
            let voice: &'static KokoroVoice = Box::leak(Box::new(KokoroVoice {
                id: "kokoro-variant",
                model: ModelFile {
                    name: Box::leak(file.into_boxed_str()),
                    url: "",
                    sha256: "",
                    size,
                },
                style: KOKORO_AF_HEART.style,
                licence: "",
                lang: "en-us",
            }));
            let synth = Synthesizer::load(&data, Voice::Kokoro(voice)).unwrap();
            let dir = out.join(format!("kokoro-heart-{label}"));
            std::fs::create_dir_all(&dir).unwrap();
            for (i, line) in LINES.iter().enumerate() {
                write_wav(
                    &dir.join(format!("p{}.wav", i + 1)),
                    &synth.synthesize(line).unwrap(),
                );
            }
            println!("{label}: written");
        }
    }

    fn write_wav(path: &Path, speech: &Speech) {
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: speech.sample_rate,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        // Every sample peaks at the same level (90 %), so voices are
        // compared, not volumes (Kokoro's output is not normalised).
        let peak = speech.samples.iter().fold(1e-8f32, |m, s| m.max(s.abs()));
        let scale = 0.9 / peak * f32::from(i16::MAX);
        let mut wav = hound::WavWriter::create(path, spec).unwrap();
        for s in &speech.samples {
            wav.write_sample((s * scale) as i16).unwrap();
        }
        wav.finalize().unwrap();
    }

    /// Letters and digits only, lower case: "Knight takes e5, check." and
    /// "knight takes e 5, check" compare equal.
    fn squashed(text: &str) -> String {
        text.chars()
            .filter(char::is_ascii_alphanumeric)
            .map(|c| c.to_ascii_lowercase())
            .collect()
    }

    /// A tool, not a test: says the sample phrases with every voice into
    /// EIGHTH_RANK_TTS_SAMPLES/<voice>/NN.wav, downloading the voices into
    /// EIGHTH_RANK_TTS_DATA/models first if needed (checked like the app
    /// does). Prints how long each phrase took and, when the speech model is
    /// at hand, what it hears in it. Silent: it only writes files.
    #[test]
    #[ignore]
    fn write_sample_phrases() {
        use std::sync::atomic::AtomicBool;
        use std::time::Instant;

        let data =
            PathBuf::from(std::env::var("EIGHTH_RANK_TTS_DATA").expect("EIGHTH_RANK_TTS_DATA"));
        let out = PathBuf::from(
            std::env::var("EIGHTH_RANK_TTS_SAMPLES").expect("EIGHTH_RANK_TTS_SAMPLES"),
        );
        let mut listener = crate::voice::testing::listening_models().map(|models| {
            let data = models.data();
            super::super::cohere::Cohere::load(data.path(), 8).unwrap()
        });
        for voice in VOICES {
            for file in voice.files() {
                if !model::is_installed(&data, file) {
                    println!("downloading {}", file.url);
                    model::download(&data, file, &AtomicBool::new(false), |_| {}).unwrap();
                }
            }
            let started = Instant::now();
            let synth = Synthesizer::load(&data, voice).unwrap();
            println!(
                "\n{} ({}): loaded in {:?}",
                voice.id(),
                voice.licence(),
                started.elapsed()
            );
            let dir = out.join(voice.id());
            std::fs::create_dir_all(&dir).unwrap();
            for (i, phrase) in SAMPLE_PHRASES.iter().enumerate() {
                let started = Instant::now();
                let speech = synth.synthesize(phrase).unwrap();
                let took = started.elapsed();
                let path = dir.join(format!("{:02}.wav", i + 1));
                write_wav(&path, &speech);
                let heard = listener.as_mut().map(|w| {
                    let audio = super::super::audio::resample(
                        &speech.samples,
                        speech.sample_rate,
                        super::super::audio::SAMPLE_RATE,
                    );
                    w.transcribe(&audio).unwrap()
                });
                let verdict = match &heard {
                    Some(h) if squashed(h) == squashed(phrase) => "same",
                    Some(_) => "DIFFERENT",
                    None => "",
                };
                println!(
                    "{:>5} ms  {:.2} s of audio  {phrase:?}  heard: {heard:?} {verdict}",
                    took.as_millis(),
                    speech.seconds(),
                );
            }
        }
    }
}

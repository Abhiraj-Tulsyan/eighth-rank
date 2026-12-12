//! What the voice tests share (docs/testing.md, "Voice"):
//!
//! - the downloaded models, from a data folder named in an environment
//!   variable. Each test gets a data folder of its own with the model files
//!   linked into it, so nothing is ever written into the given folder;
//! - the private, silent sound server that `scripts/virtual-audio.mjs` starts:
//!   a virtual speaker whose output the tests record, and a virtual microphone
//!   they play recordings into;
//! - measurements of sound (level, length, pitch) to check what was heard.
//!
//! A test that needs models or sound it does not have returns early. When
//! the variable is set but the setup is broken, the test fails instead: CI
//! sets them all, and a broken setup must not pass as a skipped test.

use std::path::{Path, PathBuf};

use super::model::{self, ModelFile};

/// Model files from a data folder, ready to be linked into a test's own.
pub struct Models {
    files: Vec<(PathBuf, &'static ModelFile)>,
}

impl Models {
    /// The `files` of the data folder named by `var`; None when `var` is not set.
    #[cfg_attr(all(target_os = "macos", target_arch = "x86_64"), allow(dead_code))]
    fn from_env(var: &str, files: &[&'static ModelFile]) -> Option<Models> {
        let source = PathBuf::from(std::env::var_os(var)?);
        let files = files
            .iter()
            .map(|&file| {
                assert!(
                    model::is_installed(&source, file),
                    "{var} is set, but {} has no {} of the published size",
                    source.display(),
                    file.name
                );
                (model::model_path(&source, file), file)
            })
            .collect();
        Some(Models { files })
    }

    /// Both sets, in one data folder.
    pub fn and(mut self, other: Models) -> Models {
        self.files.extend(other.files);
        self
    }

    /// Links the files into `data_dir`'s models folder.
    pub fn link_into(&self, data_dir: &Path) {
        for (source, file) in &self.files {
            let target = model::model_path(data_dir, file);
            if let Some(dir) = target.parent() {
                std::fs::create_dir_all(dir).unwrap();
            }
            link(source, &target);
        }
    }

    /// A new data folder holding (links to) the files.
    pub fn data(&self) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        self.link_into(dir.path());
        dir
    }
}

#[cfg(unix)]
fn link(source: &Path, target: &Path) {
    std::os::unix::fs::symlink(source, target).unwrap();
}

#[cfg(not(unix))]
fn link(source: &Path, target: &Path) {
    if std::fs::hard_link(source, target).is_err() {
        std::fs::copy(source, target).unwrap();
    }
}

/// Listening (Cohere Transcribe): EIGHTH_RANK_COHERE_DATA, a data folder with
/// the model downloaded.
#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
pub fn listening_models() -> Option<Models> {
    Models::from_env("EIGHTH_RANK_COHERE_DATA", &super::pack::listening_files())
}

/// Speaking (Kokoro and its Heart voice): EIGHTH_RANK_TTS_DATA, a data folder
/// with the voice downloaded.
#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
pub fn speaking_models() -> Option<Models> {
    Models::from_env(
        "EIGHTH_RANK_TTS_DATA",
        &super::pack::speaking_files().unwrap_or_default(),
    )
}

/// The committed recording of Kokoro saying "knight f three" (16 kHz mono).
pub fn knight_f_three() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/voice/kokoro-knight-f-three.wav")
}

/// Does `text` (what the speech model heard) name the move knight to f3?
pub fn names_knight_f3(text: &str) -> bool {
    let text = text.to_lowercase();
    (text.contains("knight") || text.contains("night"))
        && (text.contains("f3") || text.contains("f three") || text.contains("f 3"))
}

// --- Measuring sound ---------------------------------------------------------

/// A sine wave: `hz`, peak `amplitude`, `seconds` long.
pub fn tone(hz: f32, amplitude: f32, seconds: f32, rate: u32) -> Vec<f32> {
    let n = (seconds * rate as f32).round() as usize;
    (0..n)
        .map(|i| amplitude * (std::f32::consts::TAU * hz * i as f32 / rate as f32).sin())
        .collect()
}

/// Root mean square: a sine of peak A measures A/√2.
pub fn rms(samples: &[f32]) -> f32 {
    (samples.iter().map(|s| s * s).sum::<f32>() / samples.len().max(1) as f32).sqrt()
}

/// The frames `loud_span` measures in: 30 ms.
fn frame_len(rate: u32) -> usize {
    rate as usize * 30 / 1000
}

/// Where the sound is: the first and last 30 ms frame louder than `level`
/// (RMS), as sample positions (start of the first, end of the last).
pub fn loud_span(samples: &[f32], rate: u32, level: f32) -> Option<(usize, usize)> {
    let frame = frame_len(rate);
    let loud: Vec<usize> = samples
        .chunks(frame)
        .enumerate()
        .filter(|(_, f)| rms(f) > level)
        .map(|(i, _)| i)
        .collect();
    Some((
        *loud.first()? * frame,
        ((loud.last()? + 1) * frame).min(samples.len()),
    ))
}

/// The frequency of a steady tone, from its upward zero crossings.
pub fn frequency(samples: &[f32], rate: u32) -> f32 {
    let crossings = samples
        .windows(2)
        .filter(|w| w[0] < 0.0 && w[1] >= 0.0)
        .count();
    crossings as f32 * rate as f32 / samples.len() as f32
}

/// The voice's typical pitch (fundamental frequency, Hz): the median over its
/// voiced 40 ms frames of the strongest autocorrelation lag between 60 and
/// 400 Hz, the range of adult speaking voices.
pub fn pitch(samples: &[f32], rate: u32) -> Option<f32> {
    let frame = rate as usize * 40 / 1000;
    let (shortest, longest) = (rate as usize / 400, rate as usize / 60);
    let loudest = samples.chunks(frame).map(rms).fold(0.0, f32::max);
    let mut found: Vec<f32> = samples
        .chunks_exact(frame)
        .filter(|f| rms(f) > loudest * 0.3)
        .filter_map(|f| {
            let energy: f32 = f.iter().map(|s| s * s).sum();
            let (lag, corr) = (shortest..=longest)
                .map(|lag| {
                    let c: f32 = f.iter().zip(&f[lag..]).map(|(a, b)| a * b).sum();
                    (lag, c / energy)
                })
                .max_by(|a, b| a.1.total_cmp(&b.1))?;
            // Clearly periodic only (a voiced sound, not a hiss).
            (corr > 0.5).then_some(rate as f32 / lag as f32)
        })
        .collect();
    if found.is_empty() {
        return None;
    }
    found.sort_by(f32::total_cmp);
    Some(found[found.len() / 2])
}

/// Writes mono samples as a 32-bit float WAV file.
pub fn write_wav(path: &Path, samples: &[f32], rate: u32) {
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: rate,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let mut wav = hound::WavWriter::create(path, spec).unwrap();
    for &s in samples {
        wav.write_sample(s).unwrap();
    }
    wav.finalize().unwrap();
}

// --- The virtual speaker and microphone --------------------------------------

#[cfg(target_os = "linux")]
pub use virtual_audio::{Playing, Recording, VirtualAudio, virtual_audio};

#[cfg(target_os = "linux")]
mod virtual_audio {
    use std::path::Path;
    use std::process::{Child, Command, Stdio};
    use std::sync::{Mutex, MutexGuard};
    use std::time::{Duration, Instant};

    /// The devices scripts/virtual-audio.mjs creates.
    pub const SPEAKER: &str = "eighth-rank-test-speaker";
    pub const MICROPHONE_FEED: &str = "eighth-rank-test-mic-feed";
    pub const MICROPHONE: &str = "eighth-rank-test-microphone";
    /// The rate tests record the speaker at.
    pub const RECORDING_RATE: u32 = 48_000;

    /// The sound server is shared: tests that play or record take turns.
    static TURN: Mutex<()> = Mutex::new(());

    /// This test's turn on the private sound server.
    pub struct VirtualAudio {
        _turn: MutexGuard<'static, ()>,
    }

    /// The private sound server of scripts/virtual-audio.mjs, or None when
    /// EIGHTH_RANK_VIRTUAL_AUDIO is not set (the test is skipped). When it is
    /// set, nothing is played or recorded unless every sound stays in that
    /// server: this process talks to its runtime folder only, and the default
    /// speaker and microphone there are the virtual ones.
    pub fn virtual_audio() -> Option<VirtualAudio> {
        let runtime = std::env::var_os("EIGHTH_RANK_VIRTUAL_AUDIO")?;
        let turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        for var in ["XDG_RUNTIME_DIR", "PIPEWIRE_RUNTIME_DIR"] {
            assert_eq!(
                std::env::var_os(var).as_ref(),
                Some(&runtime),
                "{var} is not the private sound server's folder: \
                 run the tests through scripts/virtual-audio.mjs"
            );
        }
        let runtime = Path::new(&runtime);
        assert!(
            !runtime.starts_with("/run"),
            "{} is a system folder, not a private one",
            runtime.display()
        );
        assert!(
            runtime.join("pipewire-0").exists(),
            "no private PipeWire in {}",
            runtime.display()
        );
        assert_eq!(node_name("@DEFAULT_AUDIO_SINK@").as_deref(), Some(SPEAKER));
        assert_eq!(
            node_name("@DEFAULT_AUDIO_SOURCE@").as_deref(),
            Some(MICROPHONE)
        );
        // A fresh start: nothing of the last test still plays or records.
        let in_use =
            || linked(&format!("{SPEAKER}:playback")) || linked(&format!("{MICROPHONE}:capture"));
        wait_until(
            "the last test's sound streams closing",
            || !in_use(),
            Duration::from_secs(5),
        );
        Some(VirtualAudio { _turn: turn })
    }

    fn node_name(target: &str) -> Option<String> {
        let out = Command::new("wpctl")
            .args(["inspect", target])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()?;
        String::from_utf8_lossy(&out.stdout)
            .lines()
            .find_map(|line| {
                let value = line.trim().trim_start_matches('*').trim();
                let value = value.strip_prefix("node.name")?.trim().strip_prefix('=')?;
                Some(value.trim().trim_matches('"').to_string())
            })
    }

    /// Is any port whose name starts with `port` linked to something?
    fn linked(port: &str) -> bool {
        let Ok(out) = Command::new("pw-link").arg("-l").output() else {
            return false;
        };
        let text = String::from_utf8_lossy(&out.stdout);
        let lines: Vec<&str> = text.lines().collect();
        lines.windows(2).any(|w| {
            w[0].starts_with(port)
                && (w[1].trim_start().starts_with("|->") || w[1].trim_start().starts_with("|<-"))
        })
    }

    fn wait_until(what: &str, check: impl Fn() -> bool, limit: Duration) {
        let deadline = Instant::now() + limit;
        while !check() {
            assert!(
                Instant::now() < deadline,
                "{what} did not happen in {limit:?}"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    impl VirtualAudio {
        /// Plays a WAV file into the virtual microphone (returns once it is playing).
        pub fn play_into_microphone(&self, wav: &Path) -> Playing {
            let child = Command::new("pw-play")
                .arg("--target")
                .arg(MICROPHONE_FEED)
                .arg(wav)
                .stdin(Stdio::null())
                .spawn()
                .expect("pw-play");
            let playing = Playing { child };
            wait_until(
                "playing into the microphone",
                || linked(&format!("{MICROPHONE_FEED}:playback")),
                Duration::from_secs(5),
            );
            playing
        }

        /// Waits until something records from the virtual microphone (the app
        /// has opened it).
        pub fn wait_until_the_microphone_is_open(&self, limit: Duration) {
            wait_until(
                "the microphone being opened",
                || linked(&format!("{MICROPHONE}:capture")),
                limit,
            );
        }

        /// Records what the virtual speaker plays, from now until `stop`.
        pub fn record_speaker(&self) -> Recording {
            let dir = tempfile::tempdir().unwrap();
            let file = dir.path().join("speaker.wav");
            let child = Command::new("pw-record")
                .args(["--target", SPEAKER, "-P", "{ stream.capture.sink = true }"])
                .args(["--rate", &RECORDING_RATE.to_string(), "--channels", "2"])
                .args(["--format", "f32"])
                .arg(&file)
                .stdin(Stdio::null())
                .spawn()
                .expect("pw-record");
            let recording = Recording {
                child: Some(child),
                file,
                _dir: dir,
            };
            wait_until(
                "recording the speaker",
                || linked(&format!("{SPEAKER}:monitor")),
                Duration::from_secs(5),
            );
            // Linked is not yet recording: wait for the first 50 ms of sound
            // in the file (a busy computer starts the recorder late).
            let started = 8 * RECORDING_RATE as u64 / 20;
            wait_until(
                "the speaker recording starting",
                || std::fs::metadata(&recording.file).is_ok_and(|m| m.len() > 4_096 + started),
                Duration::from_secs(5),
            );
            recording
        }
    }

    /// A recording being played into the microphone; stopped when dropped.
    pub struct Playing {
        child: Child,
    }

    impl Playing {
        /// Waits until the whole file has been played.
        pub fn finish(mut self) {
            self.child.wait().unwrap();
        }
    }

    impl Drop for Playing {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    /// What the virtual speaker played, being recorded.
    pub struct Recording {
        child: Option<Child>,
        file: std::path::PathBuf,
        _dir: tempfile::TempDir,
    }

    impl Recording {
        /// Waits until the speaker has played `seconds` of sound louder than
        /// `level` (as `loud_span` measures it), read from the recording as
        /// it grows. Sound comes out a while after it is asked for: the
        /// speaker opens first (later on a busy computer), and the app's
        /// voice starts with a third of a second of silence. A test that
        /// stops a sound waits for this, never for a fixed time.
        pub fn wait_until_heard(&self, level: f32, seconds: f32, limit: Duration) {
            let heard = || {
                let mut so_far = read_f32_wav(&self.file, 2);
                // Whole frames only, as the finished recording will have
                // them: what is heard here is then heard there too.
                let frame = super::frame_len(RECORDING_RATE);
                so_far.truncate(so_far.len() / frame * frame);
                super::loud_span(&so_far, RECORDING_RATE, level).is_some_and(|(start, end)| {
                    (end - start) as f32 / RECORDING_RATE as f32 >= seconds
                })
            };
            wait_until(
                &format!("{seconds} s of sound from the speaker"),
                heard,
                limit,
            );
        }

        /// Stops recording after `after` (for the last sound to arrive) and
        /// returns what was heard: mono (the channels averaged), at RECORDING_RATE.
        pub fn stop(mut self, after: Duration) -> Vec<f32> {
            std::thread::sleep(after);
            let mut child = self.child.take().unwrap();
            // SIGINT: pw-record finishes the file. By process id, never by name.
            let _ = Command::new("kill")
                .args(["-INT", &child.id().to_string()])
                .status();
            let deadline = Instant::now() + Duration::from_secs(3);
            while child.try_wait().unwrap().is_none() {
                if Instant::now() > deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            read_f32_wav(&self.file, 2)
        }
    }

    impl Drop for Recording {
        fn drop(&mut self) {
            if let Some(child) = self.child.as_mut() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    /// The samples of a 32-bit float WAV file, channels averaged. Read to the
    /// end of the file, whatever its header says (a recorder may not have
    /// written the final sizes).
    fn read_f32_wav(path: &Path, channels: usize) -> Vec<f32> {
        let bytes = std::fs::read(path).unwrap();
        let mut at = 12;
        while bytes.get(at..at + 4).is_some_and(|id| id != b"data") {
            let size = u32::from_le_bytes(bytes[at + 4..at + 8].try_into().unwrap()) as usize;
            at += 8 + size + size % 2;
        }
        let data = bytes.get(at + 8..).unwrap_or_default();
        data.chunks_exact(4 * channels)
            .map(|frame| {
                frame
                    .chunks_exact(4)
                    .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
                    .sum::<f32>()
                    / channels as f32
            })
            .collect()
    }
}

#[cfg(target_os = "linux")]
pub use virtual_audio::RECORDING_RATE;

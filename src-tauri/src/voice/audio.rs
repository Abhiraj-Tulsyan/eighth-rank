//! Microphone audio made ready for the recognizer (16 kHz mono), and
//! end-of-speech detection: the player presses a key, speaks, and listening
//! stops by itself shortly after they stop talking.

/// The speech model's input rate.
pub const SAMPLE_RATE: u32 = 16_000;

/// Removes steady background noise (hiss, fans, hum, keyboard clatter) with
/// RNNoise, a small neural network from the Xiph/Opus project, ported to Rust
/// (nnnoiseless, BSD licence). It works on 48 kHz mono in 10 ms frames and
/// costs a few percent of one core. Speech goes through; what is left of the
/// room is much quieter, so the end of a phrase is found sooner and the model
/// hears the words more clearly.
///
/// It learns the room slowly (measured on hiss: −3 dB after 0.5 s, −6 dB
/// after 1 s, −12 dB after 2–3 s), so one denoiser is kept for the whole
/// session: what it learned while listening before carries over.
pub struct Denoiser {
    state: Box<nnnoiseless::DenoiseState<'static>>,
    pending: Vec<f32>,
}

impl Default for Denoiser {
    fn default() -> Self {
        Denoiser {
            state: nnnoiseless::DenoiseState::new(),
            pending: Vec::new(),
        }
    }
}

impl Denoiser {
    /// The rate RNNoise works at.
    pub const RATE: u32 = 48_000;
    const FRAME: usize = nnnoiseless::DenoiseState::FRAME_SIZE;

    /// 48 kHz mono in (−1…1); returns the cleaned audio that is ready (whole
    /// 10 ms frames; the rest waits for the next call).
    pub fn process(&mut self, samples: &[f32]) -> Vec<f32> {
        self.pending.extend_from_slice(samples);
        let frames = self.pending.len() / Self::FRAME;
        let mut out = vec![0.0; frames * Self::FRAME];
        let mut input = [0.0f32; nnnoiseless::DenoiseState::FRAME_SIZE];
        for (i, chunk) in self.pending.chunks_exact(Self::FRAME).enumerate() {
            // RNNoise expects 16-bit sample values.
            for (dst, src) in input.iter_mut().zip(chunk) {
                *dst = src * 32_768.0;
            }
            let frame_out = &mut out[i * Self::FRAME..(i + 1) * Self::FRAME];
            self.state.process_frame(frame_out, &input);
            for v in frame_out.iter_mut() {
                *v /= 32_768.0;
            }
        }
        self.pending.drain(..frames * Self::FRAME);
        out
    }
}

/// Interleaved frames to one channel (the average of the channels).
pub fn to_mono(interleaved: &[f32], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return interleaved.to_vec();
    }
    interleaved
        .chunks_exact(channels)
        .map(|frame| frame.iter().sum::<f32>() / channels as f32)
        .collect()
}

/// Changes the sample rate. Going down, each output sample is the average of
/// the input samples it covers (a simple low-pass, so mic hiss above the new
/// rate does not fold into speech); going up, it interpolates linearly.
pub fn resample(input: &[f32], from: u32, to: u32) -> Vec<f32> {
    if from == to || input.is_empty() {
        return input.to_vec();
    }
    let ratio = f64::from(from) / f64::from(to);
    let out_len = ((input.len() as f64) / ratio).floor() as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let start = i as f64 * ratio;
        if ratio > 1.0 {
            let a = start.floor() as usize;
            let b = ((start + ratio).floor() as usize).clamp(a + 1, input.len());
            out.push(input[a..b].iter().sum::<f32>() / (b - a) as f32);
        } else {
            let a = start.floor() as usize;
            let frac = (start - a as f64) as f32;
            let next = input.get(a + 1).copied().unwrap_or(input[a]);
            out.push(input[a] * (1.0 - frac) + next * frac);
        }
    }
    out
}

/// What the end-pointer has heard so far.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Heard {
    /// Nothing said yet.
    Waiting,
    /// Someone is speaking.
    Speaking,
    /// They spoke and have stopped: the recording is ready.
    Done,
    /// Nothing was said before the time ran out.
    Nothing,
}

/// Frame length for the loudness check: 30 ms at 16 kHz.
pub const FRAME: usize = 480;

/// Decides when speech starts and ends, from loudness (16 kHz mono input).
///
/// The first moments after the microphone opens are skipped (many microphones
/// start with a loud pop). The next frames set the room's noise level from the
/// quietest of them, so a player who starts talking at once does not raise
/// it; speech is anything clearly louder. The recording keeps a little audio
/// from before the speech started (a soft first consonant is not cut) and
/// ends after `end_silence_ms` of quiet.
pub struct EndPointer {
    pending: Vec<f32>,
    kept: Vec<f32>,
    noise: Option<f32>,
    calibration: Vec<f32>,
    frames: usize,
    loud_frames: usize,
    quiet_after_speech: usize,
    speech_started_at: Option<usize>,
    state: Heard,
    last_level: f32,
    end_silence_frames: usize,
    wait_frames: usize,
    max_frames: usize,
}

const SKIP_FRAMES: usize = 6; // 180 ms: the microphone's start-up pop
const CALIBRATION_FRAMES: usize = 5; // 150 ms
const START_FRAMES: usize = 3; // 90 ms of sound before it counts as speech
const LEAD_IN_FRAMES: usize = 10; // 300 ms kept from before the speech
/// Speech must be this many times louder than the room's noise (8 dB), and
/// above `MIN_SPEECH_RMS` (so a silent, digital-zero input never counts as
/// speech). Once speaking, it ends only below `END_FACTOR` times the noise,
/// so the quieter ends of words do not cut the phrase.
const SPEECH_FACTOR: f32 = 2.5;
const END_FACTOR: f32 = 1.8;
const MIN_SPEECH_RMS: f32 = 0.003;

fn rms(frame: &[f32]) -> f32 {
    (frame.iter().map(|s| s * s).sum::<f32>() / frame.len().max(1) as f32).sqrt()
}

impl EndPointer {
    /// `end_silence_ms`: quiet that ends the phrase; `wait_ms`: how long to
    /// wait for speech to start; `max_ms`: the longest recording.
    pub fn new(end_silence_ms: u32, wait_ms: u32, max_ms: u32) -> Self {
        let frames = |ms: u32| (ms as usize * SAMPLE_RATE as usize / 1000).div_ceil(FRAME);
        EndPointer {
            pending: Vec::new(),
            kept: Vec::new(),
            noise: None,
            calibration: Vec::new(),
            frames: 0,
            loud_frames: 0,
            quiet_after_speech: 0,
            speech_started_at: None,
            state: Heard::Waiting,
            last_level: 0.0,
            end_silence_frames: frames(end_silence_ms),
            wait_frames: frames(wait_ms),
            max_frames: frames(max_ms),
        }
    }

    pub fn state(&self) -> Heard {
        self.state
    }

    /// Adds 16 kHz mono audio; returns what has been heard so far.
    pub fn push(&mut self, samples: &[f32]) -> Heard {
        self.pending.extend_from_slice(samples);
        while self.pending.len() >= FRAME && matches!(self.state, Heard::Waiting | Heard::Speaking)
        {
            let frame: Vec<f32> = self.pending.drain(..FRAME).collect();
            self.frame(&frame);
        }
        self.state
    }

    /// The level of the last frame (root mean square, 0–1), for a level meter.
    pub fn level(&self) -> f32 {
        self.last_level
    }

    fn frame(&mut self, frame: &[f32]) {
        self.frames += 1;
        let level = rms(frame);
        self.last_level = level;
        if self.frames <= SKIP_FRAMES {
            return; // the start-up pop: neither kept nor measured
        }
        self.kept.extend_from_slice(frame);
        let Some(noise) = self.noise else {
            self.calibration.push(level);
            if self.calibration.len() == CALIBRATION_FRAMES {
                // The quietest frame: talking straight away does not make the room "loud".
                self.noise = self.calibration.iter().copied().reduce(f32::min);
            }
            return;
        };
        let loud = level > (noise * SPEECH_FACTOR).max(MIN_SPEECH_RMS);
        match self.state {
            Heard::Waiting => {
                if loud {
                    self.loud_frames += 1;
                    if self.loud_frames >= START_FRAMES {
                        self.state = Heard::Speaking;
                        self.speech_started_at = Some(self.kept.len() / FRAME - START_FRAMES);
                    }
                } else {
                    self.loud_frames = 0;
                    // The room's level follows changes: down at once, up slowly (a fan starting).
                    self.noise = Some(if level < noise {
                        level
                    } else {
                        noise * 0.97 + level * 0.03
                    });
                    if self.frames >= self.wait_frames {
                        self.state = Heard::Nothing;
                    }
                }
            }
            Heard::Speaking => {
                let quiet = level < (noise * END_FACTOR).max(MIN_SPEECH_RMS);
                self.quiet_after_speech = if quiet {
                    self.quiet_after_speech + 1
                } else {
                    0
                };
                if self.quiet_after_speech >= self.end_silence_frames {
                    self.state = Heard::Done;
                }
            }
            Heard::Done | Heard::Nothing => {}
        }
        if self.state == Heard::Speaking && self.frames >= self.max_frames {
            self.state = Heard::Done;
        }
    }

    /// The recording: from a little before the speech to the end of it.
    pub fn speech(&self) -> &[f32] {
        let Some(start) = self.speech_started_at else {
            return &[];
        };
        let from = start.saturating_sub(LEAD_IN_FRAMES) * FRAME;
        &self.kept[from.min(self.kept.len())..]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(ms: u32, amplitude: f32) -> Vec<f32> {
        let n = (SAMPLE_RATE * ms / 1000) as usize;
        (0..n)
            .map(|i| {
                amplitude
                    * (i as f32 * 2.0 * std::f32::consts::PI * 220.0 / SAMPLE_RATE as f32).sin()
            })
            .collect()
    }

    fn hiss(ms: u32, amplitude: f32) -> Vec<f32> {
        let n = (SAMPLE_RATE * ms / 1000) as usize;
        // deterministic pseudo-noise
        let mut x: u32 = 12345;
        (0..n)
            .map(|_| {
                x = x.wrapping_mul(1_103_515_245).wrapping_add(12345);
                amplitude * ((x >> 16) as f32 / 32768.0 - 1.0)
            })
            .collect()
    }

    /// "knight f three" (espeak-ng, 16 kHz), the speech the noise tests use.
    fn speech_48k() -> Vec<f32> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/voice/knight-f-three.wav");
        let mut reader = hound::WavReader::open(path).expect("fixture");
        let samples: Vec<f32> = reader
            .samples::<i16>()
            .map(|s| f32::from(s.unwrap()) / 32_768.0)
            .collect();
        resample(&samples, SAMPLE_RATE, Denoiser::RATE)
    }

    #[test]
    fn noise_removal_quietens_hiss_and_keeps_speech() {
        let rate = Denoiser::RATE as usize;
        let speech = speech_48k();
        let lead = rate / 2; // half a second of room noise before the speech
        let len = lead + speech.len() + rate / 2;
        let hiss_level = 0.02; // a hissy webcam mic
        let mut x: u32 = 99;
        let noisy: Vec<f32> = (0..len)
            .map(|i| {
                x = x.wrapping_mul(1_103_515_245).wrapping_add(12345);
                let noise = hiss_level * ((x >> 16) as f32 / 32768.0 - 1.0) * 1.7;
                let voice = if i >= lead {
                    speech.get(i - lead).copied().unwrap_or(0.0)
                } else {
                    0.0
                };
                voice + noise
            })
            .collect();
        let mut d = Denoiser::default();
        // Earlier listening: three seconds of the same room, which it learns from.
        let mut y: u32 = 7;
        let earlier: Vec<f32> = (0..rate * 3)
            .map(|_| {
                y = y.wrapping_mul(1_103_515_245).wrapping_add(12345);
                hiss_level * ((y >> 16) as f32 / 32768.0 - 1.0) * 1.7
            })
            .collect();
        d.process(&earlier);
        let mut clean = Vec::new();
        for chunk in noisy.chunks(441) {
            clean.extend(d.process(chunk)); // odd chunk sizes, as a microphone sends
        }
        assert!(clean.len() + 480 > noisy.len());
        let db = |a: f32, b: f32| 20.0 * (a / b).log10();
        // Measured: before any speech RNNoise takes off about 5 dB of hiss; once it
        // has heard speech, about 30 dB (the quiet after a phrase is what ends it).
        let noise_before = rms(&noisy[..lead]);
        let noise_after = rms(&clean[..lead]);
        assert!(
            db(noise_after, noise_before) < -3.0,
            "noise before speech {noise_before} -> {noise_after}"
        );
        let tail = lead + speech.len() + rate / 10..clean.len();
        let (tail_before, tail_after) = (rms(&noisy[tail.clone()]), rms(&clean[tail]));
        assert!(
            db(tail_after, tail_before) < -15.0,
            "noise after speech {tail_before} -> {tail_after}"
        );
        // The speech keeps most of its level (within 6 dB).
        let words = lead..lead + speech.len();
        let speech_before = rms(&noisy[words.clone()]);
        let speech_after = rms(&clean[words]);
        assert!(
            db(speech_after, speech_before) > -6.0,
            "speech {speech_before} -> {speech_after}"
        );
    }

    #[test]
    fn mono_is_the_average_of_the_channels() {
        assert_eq!(to_mono(&[1.0, 0.0, 0.5, 0.5], 2), vec![0.5, 0.5]);
        assert_eq!(to_mono(&[0.25, 0.5], 1), vec![0.25, 0.5]);
    }

    #[test]
    fn resampling_keeps_duration_and_level() {
        let one_second_48k = vec![0.5f32; 48_000];
        let out = resample(&one_second_48k, 48_000, SAMPLE_RATE);
        assert_eq!(out.len(), 16_000);
        assert!(out.iter().all(|s| (s - 0.5).abs() < 1e-6));
        let up = resample(&vec![0.25f32; 8_000], 8_000, SAMPLE_RATE);
        assert_eq!(up.len(), 16_000);
        assert!(up.iter().all(|s| (s - 0.25).abs() < 1e-6));
        let odd = resample(&vec![0.1f32; 44_100], 44_100, SAMPLE_RATE);
        assert_eq!(odd.len(), 16_000);
        assert_eq!(
            resample(&[0.3, 0.4], SAMPLE_RATE, SAMPLE_RATE),
            vec![0.3, 0.4]
        );
        assert!(resample(&[], 48_000, SAMPLE_RATE).is_empty());
    }

    #[test]
    fn going_down_a_rate_averages_away_hiss_above_the_new_rate() {
        // A tone at 24 kHz (alternating samples at 48 kHz) is above what 16 kHz can hold.
        let alternating: Vec<f32> = (0..48_000)
            .map(|i| if i % 2 == 0 { 0.5 } else { -0.5 })
            .collect();
        let out = resample(&alternating, 48_000, SAMPLE_RATE);
        assert!(rms(&out) < 0.2, "{}", rms(&out));
    }

    #[test]
    fn a_phrase_in_a_quiet_room_ends_after_the_silence() {
        let mut ep = EndPointer::new(600, 5_000, 8_000);
        assert_eq!(ep.push(&hiss(400, 0.001)), Heard::Waiting);
        assert_eq!(ep.push(&tone(800, 0.2)), Heard::Speaking);
        assert_eq!(ep.push(&hiss(300, 0.001)), Heard::Speaking); // a pause between words
        assert_eq!(ep.push(&tone(400, 0.2)), Heard::Speaking);
        assert_eq!(ep.push(&hiss(700, 0.001)), Heard::Done);
        // Kept: up to 300 ms before the speech, all of it, and the quiet that ended it.
        let kept_ms = ep.speech().len() as u32 * 1000 / SAMPLE_RATE;
        assert!((1_900..=2_600).contains(&kept_ms), "{kept_ms} ms");
        // Nothing more is taken once done.
        assert_eq!(ep.push(&tone(500, 0.2)), Heard::Done);
    }

    /// The owner's webcam microphone, measured: a loud pop as it opens (RMS 0.17),
    /// then steady hiss at about 0.01. Speech at a normal distance is only a few
    /// times louder. Measuring the room during the pop made speech "too quiet".
    #[test]
    fn a_start_up_pop_and_a_hissy_webcam_mic_still_hear_normal_speech() {
        let mut ep = EndPointer::new(700, 6_000, 8_000);
        assert_eq!(ep.push(&tone(200, 0.24)), Heard::Waiting); // the pop (RMS 0.17)
        assert_eq!(ep.push(&hiss(500, 0.017)), Heard::Waiting); // hiss, RMS about 0.01
        assert_eq!(ep.push(&tone(900, 0.045)), Heard::Speaking); // "knight f three", RMS about 0.03
        assert_eq!(ep.push(&hiss(800, 0.017)), Heard::Done);
    }

    #[test]
    fn talking_straight_away_does_not_make_the_room_seem_loud() {
        let mut ep = EndPointer::new(700, 6_000, 8_000);
        ep.push(&hiss(200, 0.002)); // skipped
        ep.push(&hiss(60, 0.002)); // one quiet frame or two while the player draws breath
        assert_eq!(ep.push(&tone(900, 0.1)), Heard::Speaking);
        assert_eq!(ep.push(&hiss(800, 0.002)), Heard::Done);
        assert!(!ep.speech().is_empty());
    }

    #[test]
    fn the_level_is_reported_for_a_meter() {
        let mut ep = EndPointer::new(700, 6_000, 8_000);
        ep.push(&tone(300, 0.1));
        assert!(
            (ep.level() - 0.1 / 2f32.sqrt()).abs() < 0.01,
            "{}",
            ep.level()
        );
    }

    #[test]
    fn a_noisy_room_raises_the_bar_for_speech() {
        let mut ep = EndPointer::new(600, 2_000, 8_000);
        ep.push(&hiss(400, 0.05)); // a loud fan
        assert_eq!(ep.push(&hiss(500, 0.05)), Heard::Waiting); // the fan is not speech
        assert_eq!(ep.push(&tone(500, 0.4)), Heard::Speaking); // a voice over it is
    }

    #[test]
    fn silence_until_the_wait_runs_out_means_nothing_was_said() {
        let mut ep = EndPointer::new(600, 1_000, 8_000);
        assert_eq!(ep.push(&hiss(900, 0.001)), Heard::Waiting);
        assert_eq!(ep.push(&hiss(200, 0.001)), Heard::Nothing);
        assert!(ep.speech().is_empty());
        // A digitally silent input (a muted mic) never counts as speech either.
        let mut muted = EndPointer::new(600, 600, 8_000);
        assert_eq!(muted.push(&vec![0.0; 16_000]), Heard::Nothing);
    }

    #[test]
    fn one_click_is_not_speech_and_a_long_talk_is_cut_at_the_limit() {
        let mut ep = EndPointer::new(600, 5_000, 2_000);
        ep.push(&hiss(400, 0.001));
        assert_eq!(ep.push(&tone(30, 0.5)), Heard::Waiting); // a 30 ms click
        assert_eq!(ep.push(&hiss(300, 0.001)), Heard::Waiting);
        assert_eq!(ep.push(&tone(3_000, 0.2)), Heard::Done); // talking past the 2 s limit
    }
}

/// Reading WAV files as 16 kHz mono, for tests and tools.
#[cfg(test)]
pub mod tests_support {
    use super::*;

    pub fn read_wav(path: &std::path::Path) -> Vec<f32> {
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
        resample(
            &to_mono(&samples, spec.channels as usize),
            spec.sample_rate,
            SAMPLE_RATE,
        )
    }
}

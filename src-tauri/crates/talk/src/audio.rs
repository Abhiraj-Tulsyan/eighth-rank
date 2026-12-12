//! What a channel reads from and plays to: [`AudioIo`]. The real one is
//! [`crate::devices::CpalAudio`] (the computer's microphone and speaker);
//! [`TestAudio`] makes a tone or silence and records what it is given, so
//! tests never touch a real device.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::{ChannelError, FRAME, SAMPLE_RATE};

/// Sound in and out, in 20 ms frames of mono 48 kHz samples (−1.0..1.0).
/// The channel's thread calls everything but `start`.
pub trait AudioIo: Send + 'static {
    /// Opens the devices (called once, by `join`, before the channel starts).
    fn start(&mut self) -> Result<(), ChannelError>;
    /// The next 20 ms of the microphone ([`FRAME`] samples), if one is
    /// ready. Called every few milliseconds.
    fn mic_frame(&mut self) -> Option<Vec<f32>>;
    /// 20 ms of the friend's voice to play.
    fn play_frame(&mut self, frame: &[f32]);
    /// A device problem since the last call (a device unplugged…).
    fn error(&mut self) -> Option<ChannelError> {
        None
    }
    /// Closes the devices.
    fn stop(&mut self);
}

/// What a [`TestAudio`] says into the microphone.
#[derive(Clone, Debug)]
pub enum Source {
    /// A sine: frequency (Hz) and peak amplitude.
    Tone(f32, f32),
    Silence,
}

/// The sound a [`TestAudio`] was given to play (shared with the test).
#[derive(Clone, Default)]
pub struct Recording(Arc<Mutex<Vec<f32>>>);

impl Recording {
    pub fn samples(&self) -> Vec<f32> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
    pub fn len(&self) -> usize {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).len()
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
    /// The last `n` samples (fewer if fewer were played).
    pub fn last(&self, n: usize) -> Vec<f32> {
        let all = self.0.lock().unwrap_or_else(|e| e.into_inner());
        all[all.len().saturating_sub(n)..].to_vec()
    }
}

/// A microphone that says a tone (or nothing) in real time, and a speaker
/// that records. For tests: no device is opened.
pub struct TestAudio {
    source: Arc<Mutex<Source>>,
    started: Option<Instant>,
    frames: u64,
    played: Recording,
    fail: Option<ChannelError>,
    lost: Arc<Mutex<Option<ChannelError>>>,
}

impl TestAudio {
    pub fn tone(hz: f32, amplitude: f32) -> TestAudio {
        TestAudio::with(Source::Tone(hz, amplitude))
    }

    pub fn silence() -> TestAudio {
        TestAudio::with(Source::Silence)
    }

    fn with(source: Source) -> TestAudio {
        TestAudio {
            source: Arc::new(Mutex::new(source)),
            started: None,
            frames: 0,
            played: Recording::default(),
            fail: None,
            lost: Arc::default(),
        }
    }

    /// One whose `start` fails with `error` (no microphone…).
    pub fn failing(error: ChannelError) -> TestAudio {
        TestAudio {
            fail: Some(error),
            ..TestAudio::silence()
        }
    }

    /// What it plays, as it plays.
    pub fn recording(&self) -> Recording {
        self.played.clone()
    }

    /// A handle to change what the microphone says while the channel runs.
    pub fn source(&self) -> Arc<Mutex<Source>> {
        self.source.clone()
    }

    /// A handle to make a device fail while the channel runs.
    pub fn breaker(&self) -> Arc<Mutex<Option<ChannelError>>> {
        self.lost.clone()
    }
}

impl AudioIo for TestAudio {
    fn start(&mut self) -> Result<(), ChannelError> {
        if let Some(e) = self.fail.take() {
            return Err(e);
        }
        self.started = Some(Instant::now());
        Ok(())
    }

    fn mic_frame(&mut self) -> Option<Vec<f32>> {
        let started = self.started?;
        let due = Duration::from_millis(20 * (self.frames + 1));
        if started.elapsed() < due {
            return None;
        }
        let first = self.frames as usize * FRAME;
        self.frames += 1;
        let source = self
            .source
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        Some(match source {
            Source::Silence => vec![0.0; FRAME],
            Source::Tone(hz, amp) => (first..first + FRAME)
                .map(|i| amp * (std::f32::consts::TAU * hz * i as f32 / SAMPLE_RATE as f32).sin())
                .collect(),
        })
    }

    fn play_frame(&mut self, frame: &[f32]) {
        self.played
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .extend_from_slice(frame);
    }

    fn error(&mut self) -> Option<ChannelError> {
        self.lost.lock().unwrap_or_else(|e| e.into_inner()).take()
    }

    fn stop(&mut self) {
        self.started = None;
    }
}

/// Linear resampling, kept across calls (one per stream direction).
pub struct Resampler {
    from: u32,
    to: u32,
    /// Position of the next output sample, in input samples from `last`.
    pos: f64,
    last: Option<f32>,
}

impl Resampler {
    pub fn new(from: u32, to: u32) -> Resampler {
        Resampler {
            from,
            to,
            pos: 0.0,
            last: None,
        }
    }

    pub fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        if self.from == self.to {
            out.extend_from_slice(input);
            return;
        }
        if input.is_empty() {
            return;
        }
        // The signal, with the last sample of the previous call in front.
        let mut buf = Vec::with_capacity(input.len() + 1);
        buf.extend(self.last);
        buf.extend_from_slice(input);
        let step = f64::from(self.from) / f64::from(self.to);
        while (self.pos as usize) + 1 < buf.len() {
            let i = self.pos as usize;
            let frac = (self.pos - i as f64) as f32;
            out.push(buf[i] + (buf[i + 1] - buf[i]) * frac);
            self.pos += step;
        }
        // From now on, positions count from this call's last sample.
        self.pos -= (buf.len() - 1) as f64;
        self.last = buf.last().copied();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_audio_paces_a_tone_and_records() {
        let mut a = TestAudio::tone(1000.0, 0.5);
        assert!(a.mic_frame().is_none(), "nothing before start");
        a.start().unwrap();
        let rec = a.recording();
        let t = Instant::now();
        let mut frames = Vec::new();
        while frames.len() < 3 {
            if let Some(f) = a.mic_frame() {
                frames.push(f);
            }
        }
        assert!(t.elapsed() >= Duration::from_millis(55));
        assert!(frames.iter().all(|f| f.len() == FRAME));
        // Continuous across frames: the third frame goes on where the second stopped.
        let joined: Vec<f32> = frames.concat();
        assert!(crate::codec::tests::tone_share(&joined, 1000.0) > 0.95);
        *a.source().lock().unwrap() = Source::Silence;
        std::thread::sleep(Duration::from_millis(25));
        assert_eq!(a.mic_frame().unwrap(), vec![0.0; FRAME]);
        a.play_frame(&[0.25; 10]);
        assert_eq!(rec.len(), 10);
        assert_eq!(rec.last(3), vec![0.25; 3]);
        assert!(!rec.is_empty());
        assert!(a.error().is_none());
        *a.breaker().lock().unwrap() = Some(ChannelError::DeviceLost);
        assert_eq!(a.error(), Some(ChannelError::DeviceLost));
        a.stop();
        assert!(a.mic_frame().is_none());
        let mut f = TestAudio::failing(ChannelError::NoMicrophone);
        assert_eq!(f.start(), Err(ChannelError::NoMicrophone));
        assert!(f.start().is_ok(), "fails once");
    }

    fn tone_at(hz: f32, rate: u32, seconds: f32) -> Vec<f32> {
        (0..(rate as f32 * seconds) as usize)
            .map(|i| 0.5 * (std::f32::consts::TAU * hz * i as f32 / rate as f32).sin())
            .collect()
    }

    /// The share of `hz` in `x` sampled at `rate` (Goertzel).
    fn share(x: &[f32], hz: f32, rate: u32) -> f32 {
        // The helper measures at 48 kHz: scale the frequency to the rate.
        crate::codec::tests::tone_share(x, hz * 48_000.0 / rate as f32)
    }

    /// 44.1, 48 and 16 kHz both ways, fed in uneven chunks: a 440 Hz tone
    /// stays 440 Hz and one second stays one second.
    #[test]
    fn resampling_between_44_1_48_and_16_khz_keeps_a_tone_and_the_length() {
        for (from, to) in [
            (44_100, 48_000),
            (48_000, 44_100),
            (16_000, 48_000),
            (48_000, 16_000),
            (48_000, 48_000),
        ] {
            let tone = tone_at(440.0, from, 1.0);
            let mut r = Resampler::new(from, to);
            let mut out = Vec::new();
            for chunk in tone.chunks(333) {
                r.process(chunk, &mut out);
            }
            assert!(
                (out.len() as i64 - i64::from(to)).abs() <= 2,
                "{from}→{to}: {}",
                out.len()
            );
            let mid = &out[to as usize / 20..to as usize * 19 / 20];
            assert!(
                share(mid, 440.0, to) > 0.95,
                "{from}→{to}: {}",
                share(mid, 440.0, to)
            );
            let rms = (mid.iter().map(|v| v * v).sum::<f32>() / mid.len() as f32).sqrt();
            assert!(
                (rms - 0.5 / 2f32.sqrt()).abs() < 0.01,
                "{from}→{to}: level {rms}"
            );
        }
        // Nothing in, nothing out; a chunk of one sample at a time works too.
        let mut r = Resampler::new(48_000, 24_000);
        let mut o = Vec::new();
        r.process(&[], &mut o);
        assert!(o.is_empty());
        for _ in 0..960 {
            r.process(&[0.0], &mut o);
        }
        assert!((o.len() as i64 - 480).abs() <= 1);
    }
}

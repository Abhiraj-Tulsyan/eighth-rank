//! What a channel reads from and plays to: [`AudioIo`]. The real one is
//! [`crate::devices::CpalAudio`] (the computer's microphone and speaker);
//! [`TestAudio`] makes a tone or silence and records what it is given, so
//! tests never touch a real device.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::{ChannelError, FRAME, SAMPLE_RATE};

/// Which device: the microphone or the speaker.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Which {
    Microphone,
    Speaker,
}

impl Which {
    /// The error when none of this kind can be opened.
    pub fn none_error(self) -> ChannelError {
        match self {
            Which::Microphone => ChannelError::NoMicrophone,
            Which::Speaker => ChannelError::NoSpeaker,
        }
    }
}

/// Why a device would not open.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OpenError {
    /// No device with that id is on this computer now (or none at all, for the default).
    NotThere,
    /// It is there but would not open (busy, refused…).
    Failed(ChannelError),
}

/// Sound in and out, in 20 ms frames of mono 48 kHz samples (−1.0..1.0).
/// The channel opens both sides before it starts (`open`), may open either
/// again while it runs (another device chosen, or the one in use lost), and
/// calls everything else from its thread.
pub trait AudioIo: Send + 'static {
    /// Opens `which` on the device with this id ([`crate::devices`]; None:
    /// the system's default), in place of the one open before.
    fn open(&mut self, which: Which, device: Option<&str>) -> Result<(), OpenError>;
    /// The next 20 ms of the microphone ([`FRAME`] samples), if one is
    /// ready. Called every few milliseconds.
    fn mic_frame(&mut self) -> Option<Vec<f32>>;
    /// 20 ms of the friend's voice to play.
    fn play_frame(&mut self, frame: &[f32]);
    /// A device that stopped working since the last call (unplugged…).
    fn lost(&mut self) -> Option<Which> {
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
    /// These samples, over and over (a recording of speech…).
    Samples(Arc<Vec<f32>>),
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

/// The devices of a [`TestAudio`] (shared with the test): which are
/// plugged in, which are open, and what goes wrong.
#[derive(Debug, Default)]
pub struct TestDevices {
    /// Microphones and speakers that can be opened by id (the default always can).
    pub microphones: Vec<String>,
    pub speakers: Vec<String>,
    /// What is open now on each side (Some(None): the default).
    pub microphone: Option<Option<String>>,
    pub speaker: Option<Option<String>>,
    /// Every open, in order: (which, the id asked for).
    pub opens: Vec<(Which, Option<String>)>,
    /// The next `lost` call says this side stopped working.
    pub lose: Option<Which>,
    /// Opening this side fails, even the default: (which, the error).
    pub failing: Vec<(Which, ChannelError)>,
    /// Opening a device takes this long (a sound server on a busy computer).
    pub slow_open: Duration,
}

/// A microphone that says a tone (or nothing) in real time, and a speaker
/// that records. For tests: no device is opened.
pub struct TestAudio {
    source: Arc<Mutex<Source>>,
    started: Option<Instant>,
    frames: u64,
    played: Recording,
    devices: Arc<Mutex<TestDevices>>,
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
            devices: Arc::default(),
        }
    }

    /// One that cannot open its microphone (`NoMicrophone`), its speaker
    /// (`NoSpeaker`), or either (any other error), not even the default.
    pub fn failing(error: ChannelError) -> TestAudio {
        let a = TestAudio::silence();
        {
            let mut d = a.devices.lock().unwrap_or_else(|e| e.into_inner());
            match error {
                ChannelError::NoMicrophone => d.failing.push((Which::Microphone, error)),
                ChannelError::NoSpeaker => d.failing.push((Which::Speaker, error)),
                e => {
                    d.failing.push((Which::Microphone, e.clone()));
                    d.failing.push((Which::Speaker, e));
                }
            }
        }
        a
    }

    /// With these devices plugged in, besides the default.
    pub fn plugged(self, microphones: &[&str], speakers: &[&str]) -> TestAudio {
        {
            let mut d = self.devices.lock().unwrap_or_else(|e| e.into_inner());
            d.microphones = microphones.iter().map(|s| (*s).to_owned()).collect();
            d.speakers = speakers.iter().map(|s| (*s).to_owned()).collect();
        }
        self
    }

    /// What it plays, as it plays.
    pub fn recording(&self) -> Recording {
        self.played.clone()
    }

    /// A handle to change what the microphone says while the channel runs.
    pub fn source(&self) -> Arc<Mutex<Source>> {
        self.source.clone()
    }

    /// Its devices: what is open, and what to unplug or break while the channel runs.
    pub fn devices(&self) -> Arc<Mutex<TestDevices>> {
        self.devices.clone()
    }
}

impl AudioIo for TestAudio {
    fn open(&mut self, which: Which, device: Option<&str>) -> Result<(), OpenError> {
        let mut d = self.devices.lock().unwrap_or_else(|e| e.into_inner());
        d.opens.push((which, device.map(str::to_owned)));
        if let Some((_, e)) = d.failing.iter().find(|(w, _)| *w == which) {
            return Err(OpenError::Failed(e.clone()));
        }
        let present = match which {
            Which::Microphone => &d.microphones,
            Which::Speaker => &d.speakers,
        };
        if device.is_some_and(|id| !present.iter().any(|p| p == id)) {
            return Err(OpenError::NotThere);
        }
        let open = Some(device.map(str::to_owned));
        match which {
            Which::Microphone => d.microphone = open,
            Which::Speaker => d.speaker = open,
        }
        let slow = d.slow_open;
        drop(d);
        std::thread::sleep(slow);
        if which == Which::Microphone {
            self.started = Some(Instant::now());
            self.frames = 0;
        }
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
            Source::Samples(s) if s.is_empty() => vec![0.0; FRAME],
            Source::Samples(s) => (first..first + FRAME).map(|i| s[i % s.len()]).collect(),
        })
    }

    fn play_frame(&mut self, frame: &[f32]) {
        self.played
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .extend_from_slice(frame);
    }

    fn lost(&mut self) -> Option<Which> {
        let mut d = self.devices.lock().unwrap_or_else(|e| e.into_inner());
        let lost = d.lose.take()?;
        match lost {
            Which::Microphone => d.microphone = None,
            Which::Speaker => d.speaker = None,
        }
        Some(lost)
    }

    fn stop(&mut self) {
        self.started = None;
        let mut d = self.devices.lock().unwrap_or_else(|e| e.into_inner());
        d.microphone = None;
        d.speaker = None;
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
        let mut a = TestAudio::tone(1000.0, 0.5).plugged(&["usb mic"], &["usb speaker"]);
        assert!(
            a.mic_frame().is_none(),
            "nothing before the microphone opens"
        );
        // The third frame is due 60 ms after the microphone opens: timed from before it opens,
        // so a slow machine between the open and the first look can never shorten the wait
        // (CI's macOS once took over 5 ms there and saw under 55 ms).
        let t = Instant::now();
        a.open(Which::Microphone, None).unwrap();
        a.open(Which::Speaker, Some("usb speaker")).unwrap();
        let rec = a.recording();
        let mut frames = Vec::new();
        while frames.len() < 3 {
            if let Some(f) = a.mic_frame() {
                frames.push(f);
            }
        }
        assert!(t.elapsed() >= Duration::from_millis(60));
        assert!(frames.iter().all(|f| f.len() == FRAME));
        // Continuous across frames: the third frame goes on where the second stopped.
        let joined: Vec<f32> = frames.concat();
        assert!(crate::codec::tests::tone_share(&joined, 1000.0) > 0.95);
        *a.source().lock().unwrap() = Source::Silence;
        std::thread::sleep(Duration::from_millis(25));
        assert_eq!(a.mic_frame().unwrap(), vec![0.0; FRAME]);
        *a.source().lock().unwrap() = Source::Samples(Arc::new(vec![0.5, -0.5]));
        std::thread::sleep(Duration::from_millis(25));
        let f = a.mic_frame().unwrap();
        assert!(f.iter().all(|v| v.abs() == 0.5), "a recording, looped");
        *a.source().lock().unwrap() = Source::Samples(Arc::new(Vec::new()));
        std::thread::sleep(Duration::from_millis(25));
        assert_eq!(a.mic_frame().unwrap(), vec![0.0; FRAME]);
        a.play_frame(&[0.25; 10]);
        assert_eq!(rec.len(), 10);
        assert_eq!(rec.last(3), vec![0.25; 3]);
        assert!(!rec.is_empty());
        assert_eq!(rec.samples().len(), 10);
        let devices = a.devices();
        {
            let d = devices.lock().unwrap();
            assert_eq!(d.microphone, Some(None));
            assert_eq!(d.speaker, Some(Some("usb speaker".into())));
        }
        assert_eq!(
            a.open(Which::Microphone, Some("not plugged in")),
            Err(OpenError::NotThere)
        );
        a.open(Which::Microphone, Some("usb mic")).unwrap();
        assert!(a.lost().is_none());
        devices.lock().unwrap().lose = Some(Which::Speaker);
        assert_eq!(a.lost(), Some(Which::Speaker));
        assert!(a.lost().is_none(), "told once");
        assert_eq!(devices.lock().unwrap().speaker, None);
        a.stop();
        assert!(a.mic_frame().is_none());
        assert_eq!(devices.lock().unwrap().opens.len(), 4);
        let mut f = TestAudio::failing(ChannelError::NoMicrophone);
        assert_eq!(
            f.open(Which::Microphone, None),
            Err(OpenError::Failed(ChannelError::NoMicrophone))
        );
        assert!(f.open(Which::Speaker, None).is_ok());
        let mut f = TestAudio::failing(ChannelError::NoSpeaker);
        assert!(f.open(Which::Microphone, None).is_ok());
        assert!(f.open(Which::Speaker, None).is_err());
        let mut f = TestAudio::failing(ChannelError::Internal("x".into()));
        assert!(f.open(Which::Microphone, None).is_err());
        assert!(f.open(Which::Speaker, None).is_err());
        assert_eq!(Which::Microphone.none_error(), ChannelError::NoMicrophone);
        assert_eq!(Which::Speaker.none_error(), ChannelError::NoSpeaker);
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

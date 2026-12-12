//! Playing the app's own voice (Kokoro) through the default speaker, one
//! phrase at a time: a new phrase, or `stop`, cuts off the one playing (the
//! app stops speaking before it listens, so the microphone does not hear it).

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample};

use crate::error::{AppError, AppResult};

/// Mono samples at `from` Hz as interleaved frames for an output with
/// `channels` channels at `to` Hz (linear interpolation; voices are 24 kHz,
/// speakers usually 48 kHz).
pub fn to_output(samples: &[f32], from: u32, to: u32, channels: usize) -> Vec<f32> {
    let channels = channels.max(1);
    if samples.is_empty() {
        return Vec::new();
    }
    let ratio = f64::from(from) / f64::from(to);
    let frames = ((samples.len() as f64) / ratio).floor() as usize;
    let mut out = Vec::with_capacity(frames * channels);
    for i in 0..frames {
        let pos = i as f64 * ratio;
        let a = pos.floor() as usize;
        let frac = (pos - a as f64) as f32;
        let x = samples[a.min(samples.len() - 1)];
        let y = samples.get(a + 1).copied().unwrap_or(x);
        let v = x + (y - x) * frac;
        out.extend(std::iter::repeat_n(v, channels));
    }
    out
}

#[derive(Default)]
pub struct Player {
    playing: Mutex<Option<Arc<AtomicBool>>>,
}

impl Player {
    /// Starts playing (returns at once); cuts off whatever was playing.
    pub fn play(&self, samples: Arc<Vec<f32>>, sample_rate: u32) {
        let stop = Arc::new(AtomicBool::new(false));
        if let Some(old) = self
            .playing
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .replace(Arc::clone(&stop))
        {
            old.store(true, Ordering::Relaxed);
        }
        std::thread::spawn(move || {
            if let Err(e) = play_blocking(&samples, sample_rate, &stop) {
                log::warn!("the voice could not be played: {e}");
            }
        });
    }

    pub fn stop(&self) {
        if let Some(old) = self
            .playing
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            old.store(true, Ordering::Relaxed);
        }
    }
}

fn build<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    data: Arc<Vec<f32>>,
    pos: Arc<AtomicUsize>,
) -> AppResult<cpal::Stream>
where
    T: SizedSample + FromSample<f32>,
{
    device
        .build_output_stream::<T, _, _>(
            config,
            move |out: &mut [T], _| {
                let start = pos.fetch_add(out.len(), Ordering::Relaxed);
                for (i, slot) in out.iter_mut().enumerate() {
                    *slot = T::from_sample_(data.get(start + i).copied().unwrap_or(0.0));
                }
            },
            |e| log::warn!("speaker: {e}"),
            None,
        )
        .map_err(|e| AppError::Speech(format!("the speaker could not be opened: {e}")))
}

fn play_blocking(samples: &[f32], sample_rate: u32, stop: &AtomicBool) -> AppResult<()> {
    let host = crate::voice::devices::host();
    let device = host
        .default_output_device()
        .ok_or_else(|| AppError::Speech("no speaker was found".into()))?;
    let supported = device
        .default_output_config()
        .map_err(|e| AppError::Speech(format!("the speaker could not be used: {e}")))?;
    let channels = usize::from(supported.channels());
    let data = Arc::new(to_output(
        samples,
        sample_rate,
        supported.sample_rate(),
        channels,
    ));
    let len = data.len();
    let pos = Arc::new(AtomicUsize::new(0));
    let config = supported.config();
    let stream = match supported.sample_format() {
        SampleFormat::F32 => build::<f32>(&device, config, Arc::clone(&data), Arc::clone(&pos))?,
        SampleFormat::I16 => build::<i16>(&device, config, Arc::clone(&data), Arc::clone(&pos))?,
        SampleFormat::I32 => build::<i32>(&device, config, Arc::clone(&data), Arc::clone(&pos))?,
        SampleFormat::U16 => build::<u16>(&device, config, Arc::clone(&data), Arc::clone(&pos))?,
        other => {
            return Err(AppError::Speech(format!(
                "the speaker's sample format ({other}) is not supported"
            )));
        }
    };
    stream
        .play()
        .map_err(|e| AppError::Speech(format!("the speaker could not start: {e}")))?;
    while pos.load(Ordering::Relaxed) < len && !stop.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(20));
    }
    // Let the last buffer drain before closing.
    if !stop.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(120));
    }
    Ok(())
}

/// The last `capacity` phrases spoken, so a repeated one ("short castle",
/// "e 4") plays at once instead of being made again.
pub struct PhraseCache<T> {
    capacity: usize,
    map: HashMap<String, Arc<T>>,
    order: VecDeque<String>,
}

impl<T> PhraseCache<T> {
    pub fn new(capacity: usize) -> Self {
        PhraseCache {
            capacity: capacity.max(1),
            map: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    pub fn get_or_make(
        &mut self,
        text: &str,
        make: impl FnOnce() -> AppResult<T>,
    ) -> AppResult<Arc<T>> {
        if let Some(found) = self.map.get(text) {
            let found = Arc::clone(found);
            self.order.retain(|t| t != text);
            self.order.push_back(text.to_string());
            return Ok(found);
        }
        let made = Arc::new(make()?);
        if self.map.len() == self.capacity
            && let Some(oldest) = self.order.pop_front()
        {
            self.map.remove(&oldest);
        }
        self.map.insert(text.to_string(), Arc::clone(&made));
        self.order.push_back(text.to_string());
        Ok(made)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_24khz_voice_becomes_48khz_stereo_frames() {
        let out = to_output(&[0.0, 1.0, 0.0], 24_000, 48_000, 2);
        // Twice the frames, each written to both channels, with the midpoints filled in.
        assert_eq!(
            out,
            vec![0.0, 0.0, 0.5, 0.5, 1.0, 1.0, 0.5, 0.5, 0.0, 0.0, 0.0, 0.0]
        );
        assert_eq!(to_output(&[0.25; 48], 48_000, 48_000, 1), vec![0.25; 48]);
        assert_eq!(to_output(&[0.5; 480], 48_000, 24_000, 1).len(), 240);
        assert!(to_output(&[], 24_000, 48_000, 2).is_empty());
    }

    #[test]
    fn repeated_phrases_are_made_once_and_the_oldest_is_dropped() {
        let mut cache = PhraseCache::new(2);
        let made = std::cell::Cell::new(0);
        let get = |cache: &mut PhraseCache<String>, text: &str| {
            cache
                .get_or_make(text, || {
                    made.set(made.get() + 1);
                    Ok(text.to_uppercase())
                })
                .unwrap()
        };
        assert_eq!(*get(&mut cache, "e 4"), "E 4");
        assert_eq!(*get(&mut cache, "e 4"), "E 4");
        assert_eq!(made.get(), 1);
        get(&mut cache, "short castle");
        get(&mut cache, "e 4"); // used again: now the newest
        get(&mut cache, "knight f 3"); // the cache is full: "short castle" goes
        assert_eq!(made.get(), 3);
        get(&mut cache, "e 4");
        assert_eq!(made.get(), 3);
        get(&mut cache, "short castle");
        assert_eq!(made.get(), 4);
    }

    #[test]
    fn a_failure_is_not_cached() {
        let mut cache: PhraseCache<String> = PhraseCache::new(4);
        assert!(
            cache
                .get_or_make("x", || Err(AppError::Speech("no".into())))
                .is_err()
        );
        assert_eq!(*cache.get_or_make("x", || Ok("ok".into())).unwrap(), "ok");
    }

    #[test]
    fn stop_and_a_new_phrase_cut_off_the_one_playing() {
        let player = Player::default();
        let first = Arc::new(AtomicBool::new(false));
        *player.playing.lock().unwrap() = Some(Arc::clone(&first));
        player.stop();
        assert!(first.load(Ordering::Relaxed));
        assert!(player.playing.lock().unwrap().is_none());
    }

    /// The speaker through cpal, as the app opens it, recorded from the
    /// virtual speaker (scripts/virtual-audio.mjs): what comes out.
    #[cfg(target_os = "linux")]
    mod with_a_virtual_speaker {
        use super::*;
        use crate::voice::testing::{
            RECORDING_RATE, frequency, loud_span, rms, tone, virtual_audio,
        };

        const RATE: u32 = 24_000; // the voice's rate
        const LOUD: f32 = 0.05;

        /// Seconds of sound in a recording, and the sound itself.
        fn heard(recording: &[f32]) -> (f32, &[f32]) {
            let (start, end) = loud_span(recording, RECORDING_RATE, LOUD).expect("a sound");
            let at = |i: usize| i as f32 / RECORDING_RATE as f32;
            println!(
                "sound from {} s to {} s of {} s recorded",
                at(start),
                at(end),
                at(recording.len())
            );
            (
                (end - start) as f32 / RECORDING_RATE as f32,
                &recording[start..end],
            )
        }

        /// A phrase comes out whole and in order: half a second at 440 Hz then
        /// half a second at 880 Hz (amplitude 0.5) is heard as one second of
        /// sound, 440 Hz then 880 Hz, at an RMS level of 0.5/√2 ≈ 0.354.
        #[test]
        fn a_phrase_comes_out_of_the_speaker_whole() {
            let Some(audio) = virtual_audio() else {
                return; // needs the virtual speaker
            };
            let mut phrase = tone(440.0, 0.5, 0.5, RATE);
            phrase.extend(tone(880.0, 0.5, 0.5, RATE));
            let recording = audio.record_speaker();
            play_blocking(&phrase, RATE, &AtomicBool::new(false)).unwrap();
            let recorded = recording.stop(Duration::from_millis(300));
            let (seconds, sound) = heard(&recorded);
            // The middle of each half (the edges are 30 ms frames).
            let tenth = RECORDING_RATE as usize / 10;
            let first = &sound[tenth..4 * tenth];
            let last = &sound[sound.len() - 4 * tenth..sound.len() - tenth];
            let (low, high) = (
                frequency(first, RECORDING_RATE),
                frequency(last, RECORDING_RATE),
            );
            println!(
                "heard {seconds} s: {low} Hz, then {high} Hz; RMS {}",
                rms(first)
            );
            assert!((seconds - 1.0).abs() < 0.05, "{seconds} s");
            assert!((low - 440.0).abs() < 5.0, "{low} Hz first");
            assert!((high - 880.0).abs() < 8.0, "{high} Hz last");
            assert!((rms(first) - 0.354).abs() < 0.02, "{}", rms(first));
        }

        /// Of three seconds, only what played before `stop` is heard.
        #[test]
        fn stop_cuts_the_phrase_off() {
            let Some(audio) = virtual_audio() else {
                return;
            };
            let recording = audio.record_speaker();
            let player = Player::default();
            player.play(Arc::new(tone(440.0, 0.5, 3.0, RATE)), RATE);
            // Once some of it has come out (the speaker may open late).
            recording.wait_until_heard(LOUD, 0.3, Duration::from_secs(10));
            player.stop();
            let recorded = recording.stop(Duration::from_millis(1_000));
            let (seconds, _) = heard(&recorded);
            println!("heard {seconds} s");
            assert!((0.3..1.2).contains(&seconds), "{seconds} s of 3 s heard");
        }

        /// A new phrase cuts off the one playing: the first (440 Hz) stops,
        /// the second (880 Hz, half a second) plays whole after it.
        #[test]
        fn a_new_phrase_cuts_off_the_one_playing() {
            let Some(audio) = virtual_audio() else {
                return;
            };
            let recording = audio.record_speaker();
            let player = Player::default();
            player.play(Arc::new(tone(440.0, 0.5, 3.0, RATE)), RATE);
            recording.wait_until_heard(LOUD, 0.3, Duration::from_secs(10));
            player.play(Arc::new(tone(880.0, 0.5, 0.5, RATE)), RATE);
            let recorded = recording.stop(Duration::from_millis(1_500));
            let (seconds, sound) = heard(&recorded);
            println!("heard {seconds} s");
            assert!(seconds < 1.8, "{seconds} s: the first phrase went on");
            // The middle of the last half second (the edges are 30 ms frames).
            let tenth = RECORDING_RATE as usize / 10;
            let last = &sound[sound.len() - 4 * tenth..sound.len() - tenth];
            assert!(
                (frequency(last, RECORDING_RATE) - 880.0).abs() < 8.0,
                "{} Hz at the end",
                frequency(last, RECORDING_RATE)
            );
        }
    }
}

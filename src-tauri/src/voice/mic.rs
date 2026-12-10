//! Recording one spoken phrase from the default microphone: it starts when
//! asked and stops by itself shortly after the player stops talking.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample};

use super::audio::{Denoiser, EndPointer, Heard, SAMPLE_RATE, resample, to_mono};
use crate::error::{AppError, AppResult};

/// How long a phrase may be, and how long to wait for it to start.
pub struct Limits {
    pub end_silence_ms: u32,
    pub wait_ms: u32,
    pub max_ms: u32,
}

pub const LIMITS: Limits = Limits {
    // Long enough for the pause in "knight … f3", short enough not to wait around.
    end_silence_ms: 550,
    wait_ms: 6_000,
    max_ms: 8_000,
};

fn mic_error(what: &str, e: impl std::fmt::Display) -> AppError {
    AppError::Speech(format!("{what}: {e}"))
}

fn build<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    tx: mpsc::Sender<Vec<f32>>,
) -> AppResult<cpal::Stream>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    device
        .build_input_stream::<T, _, _>(
            config,
            move |data: &[T], _| {
                let _ = tx.send(data.iter().map(|s| f32::from_sample_(*s)).collect());
            },
            |e| log::warn!("microphone: {e}"),
            None,
        )
        .map_err(|e| mic_error("the microphone could not be opened", e))
}

/// What happens while recording.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MicEvent {
    /// Speech started, or ended.
    Heard(Heard),
    /// The loudness now (RMS, 0–1), about ten times a second, for a meter.
    Level(f32),
}

/// Records one phrase as 16 kHz mono, telling `on_event` what it hears.
/// Returns an empty recording if nothing was said or `cancel` was set.
pub fn record_phrase(
    limits: &Limits,
    cancel: &AtomicBool,
    denoiser: &mut Denoiser,
    mut on_event: impl FnMut(MicEvent),
) -> AppResult<Vec<f32>> {
    let host = cpal::default_host();
    let device = host
        .default_input_device()
        .ok_or_else(|| AppError::Speech("no microphone was found".into()))?;
    let supported = device
        .default_input_config()
        .map_err(|e| mic_error("the microphone could not be used", e))?;
    let channels = usize::from(supported.channels());
    let rate = supported.sample_rate();
    let config = supported.config();
    let (tx, rx) = mpsc::channel();
    let stream = match supported.sample_format() {
        SampleFormat::F32 => build::<f32>(&device, config, tx)?,
        SampleFormat::I16 => build::<i16>(&device, config, tx)?,
        SampleFormat::I32 => build::<i32>(&device, config, tx)?,
        SampleFormat::U16 => build::<u16>(&device, config, tx)?,
        SampleFormat::U8 => build::<u8>(&device, config, tx)?,
        SampleFormat::I8 => build::<i8>(&device, config, tx)?,
        other => {
            return Err(AppError::Speech(format!(
                "the microphone's sample format ({other}) is not supported"
            )));
        }
    };
    stream
        .play()
        .map_err(|e| mic_error("the microphone could not start", e))?;

    let mut ends = EndPointer::new(limits.end_silence_ms, limits.wait_ms, limits.max_ms);
    let mut last = Heard::Waiting;
    // If the microphone sends nothing at all, give up instead of waiting forever.
    let deadline =
        Instant::now() + Duration::from_millis(u64::from(limits.wait_ms + limits.max_ms) + 2_000);
    let mut got_audio = false;
    let mut level_sent = Instant::now();
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Ok(Vec::new());
        }
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(chunk) => {
                got_audio = true;
                // Microphone → one channel → noise removed (at 48 kHz) → 16 kHz for Whisper.
                let mono = resample(&to_mono(&chunk, channels), rate, Denoiser::RATE);
                let clean = denoiser.process(&mono);
                let heard = ends.push(&resample(&clean, Denoiser::RATE, SAMPLE_RATE));
                if level_sent.elapsed() >= Duration::from_millis(100) {
                    level_sent = Instant::now();
                    on_event(MicEvent::Level(ends.level()));
                }
                if heard != last {
                    on_event(MicEvent::Heard(heard));
                    last = heard;
                }
                if matches!(heard, Heard::Done | Heard::Nothing) {
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(AppError::Speech("the microphone stopped".into()));
            }
        }
        if Instant::now() > deadline {
            if !got_audio {
                return Err(AppError::Speech("the microphone sent no sound".into()));
            }
            break;
        }
    }
    drop(stream);
    Ok(ends.speech().to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;
    use cpal::traits::{DeviceTrait, HostTrait};

    /// A tool, not a test: which microphone the app opens and how loud it is.
    /// Prints levels only; nothing is kept.
    #[test]
    #[ignore]
    fn microphone_levels() {
        let host = cpal::default_host();
        println!("host: {:?}", host.id());
        let device = host.default_input_device().expect("a default input");
        println!(
            "default input: {:?}",
            device.description().map(|d| d.name().to_string())
        );
        let config = device.default_input_config().expect("a config");
        println!("config: {config:?}");
        for d in host.input_devices().expect("devices") {
            println!(
                "  input device: {:?}",
                d.description().map(|d| d.name().to_string())
            );
        }
        // Raw levels, every 250 ms, straight from the stream.
        let (tx, rx) = mpsc::channel();
        let channels = usize::from(config.channels());
        let rate = config.sample_rate();
        let stream = build::<f32>(&device, config.config(), tx).expect("stream");
        stream.play().expect("play");
        let mut window = Vec::new();
        let until = Instant::now() + Duration::from_secs(3);
        while Instant::now() < until {
            if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(100)) {
                window.extend(to_mono(&chunk, channels));
                if window.len() >= rate as usize / 4 {
                    let rms =
                        (window.iter().map(|s| s * s).sum::<f32>() / window.len() as f32).sqrt();
                    let peak = window.iter().fold(0f32, |m, s| m.max(s.abs()));
                    println!("level rms {rms:.5} peak {peak:.5}");
                    window.clear();
                }
            }
        }
        drop(stream);
        let cancel = AtomicBool::new(false);
        let limits = Limits {
            end_silence_ms: 700,
            wait_ms: 3_000,
            max_ms: 3_000,
        };
        let started = Instant::now();
        let audio = record_phrase(&limits, &cancel, &mut Denoiser::default(), |e| {
            if let MicEvent::Heard(h) = e {
                println!("{:>5} ms: {h:?}", started.elapsed().as_millis());
            }
        })
        .expect("recording");
        println!("kept {} samples", audio.len());
    }
}

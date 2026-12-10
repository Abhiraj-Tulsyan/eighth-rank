//! Recording one spoken phrase from the default microphone: it starts when
//! asked and stops by itself shortly after the player stops talking.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample};

use super::audio::{EndPointer, Heard, SAMPLE_RATE, resample, to_mono};
use crate::error::{AppError, AppResult};

/// How long a phrase may be, and how long to wait for it to start.
pub struct Limits {
    pub end_silence_ms: u32,
    pub wait_ms: u32,
    pub max_ms: u32,
}

pub const LIMITS: Limits = Limits {
    end_silence_ms: 700,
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

/// Records one phrase as 16 kHz mono. `on_heard` is told when speech starts
/// and when it ends. Returns an empty recording if nothing was said or
/// `cancel` was set.
pub fn record_phrase(
    limits: &Limits,
    cancel: &AtomicBool,
    mut on_heard: impl FnMut(Heard),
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
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Ok(Vec::new());
        }
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(chunk) => {
                got_audio = true;
                let heard = ends.push(&resample(&to_mono(&chunk, channels), rate, SAMPLE_RATE));
                if heard != last {
                    on_heard(heard);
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

//! Echo cancelling: WebRTC's AEC3, through `sonora` (a pure-Rust port of
//! WebRTC's audio processing, BSD-3-Clause). Always on in a call (no
//! setting): with laptop speakers, the friend's voice would otherwise come
//! back to them from our microphone.
//!
//! The render reference is exactly what we give the speaker (the 48 kHz
//! frames before the device's own resampling), and it goes in before the
//! microphone's frame of the same moment; both in 10 ms halves of our 20 ms
//! frames, as WebRTC's processing works in 10 ms. Noise suppression is on at
//! a moderate level ([`Settings::noise`]); no automatic gain (the person's
//! level stays theirs).
//!
//! `sonora` 0.3.0 sets flush-to-zero on the calling thread for each call and
//! restores it, so it is called only from the channel's own thread, which
//! starts no thread while it runs.

use sonora::config::{EchoCanceller, HighPassFilter, NoiseSuppression, NoiseSuppressionLevel};
use sonora::{AudioProcessing, Config, StreamConfig};

use crate::{FRAME, SAMPLE_RATE};

/// 10 ms at 48 kHz: what one processing call takes.
pub const HALF: usize = FRAME / 2;

/// What runs on the microphone's sound.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Settings {
    /// Noise suppression (moderate) besides the echo canceller.
    pub noise: bool,
}

impl Default for Settings {
    fn default() -> Settings {
        Settings { noise: true }
    }
}

/// The echo canceller of one channel.
pub struct Echo {
    apm: AudioProcessing,
    scratch: Vec<f32>,
}

impl Echo {
    pub fn new(settings: Settings) -> Echo {
        let config = Config {
            echo_canceller: Some(EchoCanceller::default()),
            noise_suppression: settings.noise.then(|| NoiseSuppression {
                level: NoiseSuppressionLevel::Moderate,
                ..NoiseSuppression::default()
            }),
            high_pass_filter: Some(HighPassFilter::default()),
            gain_controller2: None,
            ..Config::default()
        };
        let stream = StreamConfig::new(SAMPLE_RATE, 1);
        let apm = AudioProcessing::builder()
            .config(config)
            .capture_config(stream)
            .render_config(stream)
            .build();
        Echo {
            apm,
            scratch: vec![0.0; HALF],
        }
    }

    /// 20 ms going to the speaker (the reference: what may come back).
    pub fn render(&mut self, frame: &[f32]) {
        for half in frame.chunks_exact(HALF) {
            let _ = self
                .apm
                .process_render_f32(&[half], &mut [&mut self.scratch[..]]);
        }
    }

    /// 20 ms from the microphone, with the echo of what we played taken out.
    pub fn capture(&mut self, frame: &mut [f32]) {
        for half in frame.chunks_exact_mut(HALF) {
            self.scratch.copy_from_slice(half);
            if self
                .apm
                .process_capture_f32(&[&self.scratch[..]], &mut [half])
                .is_err()
            {
                // A frame it would not take: the sound as it came.
                half.copy_from_slice(&self.scratch);
            }
        }
    }

    /// What AEC3 measures (ERLE, delay), for tests and diagnostics.
    pub fn stats(&self) -> sonora::AudioProcessingStats {
        self.apm.statistics().clone()
    }
}

#[cfg(test)]
#[path = "echo_tests.rs"]
pub(crate) mod tests;

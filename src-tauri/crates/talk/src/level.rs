//! How loud a side is, for the meter and the "speaking" light.

/// Below this a frame is silence for the meter (dBFS).
pub const FLOOR_DB: f32 = -60.0;
/// A frame louder than this counts as speech (dBFS).
pub const SPEAKING_DB: f32 = -42.0;
/// Speaking stays on this many frames (20 ms each) after the last loud one.
pub const HANGOVER_FRAMES: u32 = 15;
/// Frames per report (100 ms).
pub const REPORT_EVERY: u32 = 5;

/// RMS level of samples in dB relative to full scale: a full-scale sine
/// (peak 1.0) is 20·log10(1/√2) = −3.01 dBFS; silence is −∞.
pub fn dbfs(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return f32::NEG_INFINITY;
    }
    let ms = samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32;
    10.0 * ms.log10()
}

/// The meter's 0.0–1.0 for a level: −60 dBFS and below is 0, 0 dBFS is 1.
pub fn meter(db: f32) -> f32 {
    ((db - FLOOR_DB) / -FLOOR_DB).clamp(0.0, 1.0)
}

/// One side's level over the frames since the last report.
#[derive(Default)]
pub struct Meter {
    peak_db: Option<f32>,
    hangover: u32,
    frames: u32,
}

impl Meter {
    /// Adds a frame; every [`REPORT_EVERY`] frames returns (level, speaking).
    pub fn frame(&mut self, samples: &[f32]) -> Option<(f32, bool)> {
        let db = dbfs(samples);
        self.peak_db = Some(self.peak_db.map_or(db, |p| p.max(db)));
        if db > SPEAKING_DB {
            self.hangover = HANGOVER_FRAMES;
        } else {
            self.hangover = self.hangover.saturating_sub(1);
        }
        self.frames += 1;
        if self.frames < REPORT_EVERY {
            return None;
        }
        self.frames = 0;
        let level = meter(self.peak_db.take().unwrap_or(f32::NEG_INFINITY));
        Some((level, self.hangover > 0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codec::tests::sine;

    #[test]
    fn a_full_scale_sine_is_minus_3_01_dbfs() {
        let db = dbfs(&sine(1000.0, 1.0, 0, 48_000));
        assert!((db - (-3.0103)).abs() < 0.01, "{db}");
        // Half the amplitude: 6.02 dB less.
        let half = dbfs(&sine(1000.0, 0.5, 0, 48_000));
        assert!((db - half - 6.0206).abs() < 0.01);
        assert_eq!(dbfs(&[0.0; 10]), f32::NEG_INFINITY);
        assert_eq!(dbfs(&[]), f32::NEG_INFINITY);
        assert_eq!(meter(f32::NEG_INFINITY), 0.0);
        assert_eq!(meter(0.0), 1.0);
        assert_eq!(meter(-30.0), 0.5);
    }

    #[test]
    fn speaking_has_a_hangover_and_reports_come_every_100_ms() {
        let mut m = Meter::default();
        let loud = sine(300.0, 0.3, 0, crate::FRAME);
        let quiet = [0.0; crate::FRAME];
        let mut reports = Vec::new();
        for i in 0..40 {
            let frame: &[f32] = if i < 5 { &loud } else { &quiet };
            if let Some(r) = m.frame(frame) {
                reports.push(r);
            }
        }
        assert_eq!(reports.len(), 8);
        assert!(reports[0].0 > 0.5 && reports[0].1);
        // 15 frames of hangover after frame 4: still speaking at frame 9 and 14, not at 19.
        assert!(reports[1].1 && reports[2].1 && !reports[3].1);
        assert_eq!(reports[3].0, 0.0);
    }
}

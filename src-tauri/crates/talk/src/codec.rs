//! Opus at 48 kHz mono, 20 ms frames, 24 kbit/s VBR for speech, with DTX
//! (in silence the encoder sends a small update about every 400 ms) and
//! in-band FEC (each packet can rebuild the one before it).

use crate::FRAME;

/// Frames this short are DTX "nothing new": not sent.
pub const DTX_MAX: usize = 2;
pub const BITRATE: i32 = 24_000;

pub struct Encoder(opus::Encoder);

impl Encoder {
    pub fn new() -> Result<Encoder, String> {
        let e = || -> Result<opus::Encoder, opus::Error> {
            let mut enc =
                opus::Encoder::new(48_000, opus::Channels::Mono, opus::Application::Voip)?;
            enc.set_bitrate(opus::Bitrate::Bits(BITRATE))?;
            enc.set_vbr(true)?;
            enc.set_inband_fec(true)?;
            enc.set_packet_loss_perc(10)?;
            enc.set_dtx(true)?;
            Ok(enc)
        };
        e().map(Encoder).map_err(|e| format!("opus encoder: {e}"))
    }

    /// One 20 ms frame (`FRAME` samples, −1.0..1.0) as an Opus packet.
    pub fn encode(&mut self, pcm: &[f32]) -> Option<Vec<u8>> {
        debug_assert_eq!(pcm.len(), FRAME);
        let mut out = [0u8; 1500];
        let n = self.0.encode_float(pcm, &mut out).ok()?;
        Some(out[..n].to_vec())
    }
}

pub struct Decoder(opus::Decoder);

impl Decoder {
    pub fn new() -> Result<Decoder, String> {
        opus::Decoder::new(48_000, opus::Channels::Mono)
            .map(Decoder)
            .map_err(|e| format!("opus decoder: {e}"))
    }

    /// A packet's 20 ms. A packet that does not decode is concealed.
    pub fn decode(&mut self, packet: &[u8]) -> Vec<f32> {
        self.run(packet, false)
    }

    /// The frame before `next`, from `next`'s in-band FEC (or concealed).
    pub fn recover(&mut self, next: &[u8]) -> Vec<f32> {
        self.run(next, true)
    }

    /// A lost frame, concealed (packet loss concealment).
    pub fn conceal(&mut self) -> Vec<f32> {
        self.run(&[], false)
    }

    fn run(&mut self, packet: &[u8], fec: bool) -> Vec<f32> {
        let mut out = vec![0.0f32; FRAME];
        match self.0.decode_float(packet, &mut out, fec) {
            Ok(n) if n == FRAME => out,
            Ok(_) | Err(_) if !packet.is_empty() => self.conceal(),
            _ => vec![0.0; FRAME],
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// Goertzel: the power of `hz` in `x`, relative to the signal's power
    /// (1.0 when all of it is that tone).
    pub fn tone_share(x: &[f32], hz: f32) -> f32 {
        let n = x.len() as f32;
        let w = std::f32::consts::TAU * hz / crate::SAMPLE_RATE as f32;
        let c = 2.0 * w.cos();
        let (mut s1, mut s2) = (0.0f32, 0.0f32);
        for &v in x {
            let s = v + c * s1 - s2;
            s2 = s1;
            s1 = s;
        }
        let power = s1 * s1 + s2 * s2 - c * s1 * s2;
        let energy: f32 = x.iter().map(|v| v * v).sum();
        if energy == 0.0 {
            0.0
        } else {
            2.0 * power / (n * energy)
        }
    }

    pub fn sine(hz: f32, amp: f32, start: usize, len: usize) -> Vec<f32> {
        (start..start + len)
            .map(|i| amp * (std::f32::consts::TAU * hz * i as f32 / 48_000.0).sin())
            .collect()
    }

    #[test]
    fn goertzel_finds_the_tone_it_is_given() {
        let x = sine(1000.0, 0.5, 0, 4800);
        assert!(tone_share(&x, 1000.0) > 0.95);
        assert!(tone_share(&x, 1500.0) < 0.01);
        assert_eq!(tone_share(&[0.0; 100], 1000.0), 0.0);
    }

    /// A 1 kHz sine through encode and decode comes out as 1 kHz (after the
    /// codec's start-up) at about its level.
    #[test]
    fn a_sine_comes_through_opus() {
        let mut enc = Encoder::new().unwrap();
        let mut dec = Decoder::new().unwrap();
        let mut out = Vec::new();
        for i in 0..50 {
            let pkt = enc.encode(&sine(1000.0, 0.5, i * FRAME, FRAME)).unwrap();
            assert!(pkt.len() > DTX_MAX && pkt.len() < 200, "{}", pkt.len());
            out.extend(dec.decode(&pkt));
        }
        let tail = &out[out.len() - 4800..];
        assert!(
            tone_share(tail, 1000.0) > 0.9,
            "{}",
            tone_share(tail, 1000.0)
        );
        let rms = (tail.iter().map(|v| v * v).sum::<f32>() / tail.len() as f32).sqrt();
        assert!((rms - 0.5 / 2f32.sqrt()).abs() < 0.08, "rms {rms}");
    }

    /// Digital silence: after a few frames the encoder sends DTX frames
    /// (≤ 2 bytes) with a small update now and then.
    #[test]
    fn silence_becomes_dtx() {
        let mut enc = Encoder::new().unwrap();
        let sizes: Vec<usize> = (0..100)
            .map(|_| enc.encode(&[0.0; FRAME]).unwrap().len())
            .collect();
        let dtx = sizes.iter().filter(|&&n| n <= DTX_MAX).count();
        assert!(dtx > 80, "{sizes:?}");
        assert!(sizes.iter().all(|&n| n < 20), "{sizes:?}");
    }

    /// A lost packet: rebuilt from the next one's FEC, or concealed; garbage
    /// is concealed, never an error.
    #[test]
    fn loss_is_recovered_or_concealed() {
        let mut enc = Encoder::new().unwrap();
        let mut dec = Decoder::new().unwrap();
        let pkts: Vec<Vec<u8>> = (0..30)
            .map(|i| enc.encode(&sine(440.0, 0.5, i * FRAME, FRAME)).unwrap())
            .collect();
        for p in &pkts[..20] {
            dec.decode(p);
        }
        let fec = dec.recover(&pkts[21]);
        assert_eq!(fec.len(), FRAME);
        assert!(tone_share(&fec, 440.0) > 0.5);
        let plc = dec.conceal();
        assert_eq!(plc.len(), FRAME);
        assert_eq!(dec.decode(&[0xff; 3]).len(), FRAME);
    }
}

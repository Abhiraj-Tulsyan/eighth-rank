//! The echo canceller on a simulated room, silent and deterministic (no
//! device, no recording): a far-end talker played into a room (a direct
//! path after a delay, then ~60 reflections decaying over 200 ms, about
//! 10 dB quieter than what was played), heard by our microphone with a
//! near-end talker and a little noise. The talkers are speech-like signals
//! made here from a seed (a pulse train at a voice's pitch through three
//! formant resonators, in syllables and pauses), so every run is the same.
//!
//! What is measured, and the reference: ITU-T G.168 (echo cancellers)
//! asks for at least 20 dB of echo return loss enhancement once converged;
//! that is the bar here. Near-end speech must come through a double talk
//! (no clipping of the local talker), and a change of the echo's delay in
//! the middle of a call must be followed. The numbers are printed (run with
//! `--nocapture`).

use super::*;
use crate::codec::tests::tone_share;

const RATE: usize = SAMPLE_RATE as usize;

/// splitmix64.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    /// 0.0..1.0
    fn unit(&mut self) -> f32 {
        (self.next() >> 40) as f32 / (1u64 << 24) as f32
    }
    fn between(&mut self, a: f32, b: f32) -> f32 {
        a + (b - a) * self.unit()
    }
}

/// A two-pole resonator at `hz` with bandwidth `bw` (Hz).
struct Resonator {
    a1: f32,
    a2: f32,
    gain: f32,
    y1: f32,
    y2: f32,
}

impl Resonator {
    fn new(hz: f32, bw: f32) -> Resonator {
        let r = (-std::f32::consts::PI * bw / RATE as f32).exp();
        let theta = std::f32::consts::TAU * hz / RATE as f32;
        Resonator {
            a1: 2.0 * r * theta.cos(),
            a2: -r * r,
            gain: 1.0 - r,
            y1: 0.0,
            y2: 0.0,
        }
    }
    fn tick(&mut self, x: f32) -> f32 {
        let y = self.gain * x + self.a1 * self.y1 + self.a2 * self.y2;
        self.y2 = self.y1;
        self.y1 = y;
        y
    }
}

/// `secs` of a speech-like talker at pitch `f0` (Hz): syllables of 120–300
/// ms with their own vowel (formants), pitch and loudness, and pauses of
/// 50–250 ms (a longer one now and then), at about −20 dBFS while talking.
pub(crate) fn speechlike(seed: u64, f0: f32, secs: f32) -> Vec<f32> {
    let mut rng = Rng(seed);
    let n = (secs * RATE as f32) as usize;
    let mut out = Vec::with_capacity(n);
    while out.len() < n {
        let len = (rng.between(0.12, 0.30) * RATE as f32) as usize;
        let pitch = f0 * rng.between(0.85, 1.15);
        let formants = [
            rng.between(300.0, 850.0),
            rng.between(900.0, 2300.0),
            rng.between(2400.0, 3200.0),
        ];
        let mut res: Vec<Resonator> = formants
            .iter()
            .map(|&f| Resonator::new(f, 80.0 + f * 0.05))
            .collect();
        let loud = rng.between(0.6, 1.0);
        let mut phase = 0.0f32;
        for i in 0..len {
            phase += pitch / RATE as f32;
            let pulse = if phase >= 1.0 {
                phase -= 1.0;
                1.0
            } else {
                0.0
            };
            let breath = (rng.unit() - 0.5) * 0.02;
            let x = pulse + breath;
            let y: f32 = res.iter_mut().map(|r| r.tick(x)).sum();
            // Up and down within the syllable (a raised cosine).
            let env = 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / len as f32).cos();
            out.push(y * env * loud);
        }
        let pause = if rng.unit() < 0.15 {
            rng.between(0.4, 0.8)
        } else {
            rng.between(0.05, 0.25)
        };
        out.extend(std::iter::repeat_n(0.0, (pause * RATE as f32) as usize));
    }
    out.truncate(n);
    // About −20 dBFS RMS over the talking parts.
    let active: Vec<f32> = out.iter().copied().filter(|v| v.abs() > 1e-4).collect();
    let r = rms(&active).max(1e-9);
    let g = 0.1 / r;
    out.iter().map(|v| v * g).collect()
}

fn rms(x: &[f32]) -> f32 {
    if x.is_empty() {
        return 0.0;
    }
    (x.iter().map(|v| v * v).sum::<f32>() / x.len() as f32).sqrt()
}

fn power(x: &[f32]) -> f64 {
    x.iter().map(|&v| f64::from(v) * f64::from(v)).sum::<f64>() / x.len().max(1) as f64
}

fn db(ratio: f64) -> f64 {
    10.0 * ratio.max(1e-20).log10()
}

/// A room: the direct path after `delay_ms` and 60 reflections over the
/// next 200 ms, decaying by 60 dB in 300 ms (RT60), about 10 dB below what
/// the speaker played in all.
fn room(seed: u64, delay_ms: f32) -> Vec<(usize, f32)> {
    let mut rng = Rng(seed);
    let d = (delay_ms / 1000.0 * RATE as f32) as usize;
    let mut taps = vec![(d, 0.25f32)];
    for _ in 0..60 {
        let after = rng.between(0.002, 0.2);
        let decay = 10f32.powf(-3.0 * after / 0.3);
        let sign = if rng.unit() < 0.5 { -1.0 } else { 1.0 };
        taps.push((
            d + (after * RATE as f32) as usize,
            sign * 0.12 * decay * rng.between(0.3, 1.0),
        ));
    }
    taps
}

/// `x` through the room (taps of the room before `switch` samples, then `later`'s).
fn through(x: &[f32], first: &[(usize, f32)], later: Option<(usize, &[(usize, f32)])>) -> Vec<f32> {
    let mut y = vec![0.0f32; x.len()];
    for (i, out) in y.iter_mut().enumerate() {
        let taps = match later {
            Some((at, l)) if i >= at => l,
            _ => first,
        };
        *out = taps
            .iter()
            .filter(|(d, _)| *d <= i)
            .map(|(d, g)| g * x[i - d])
            .sum();
    }
    y
}

/// What the canceller gives for a call: `far` played, `mic` heard (same length).
fn run(far: &[f32], mic: &[f32], settings: Settings) -> (Vec<f32>, Echo) {
    let mut echo = Echo::new(settings);
    let mut out = Vec::with_capacity(mic.len());
    for (f, m) in far.chunks_exact(FRAME).zip(mic.chunks_exact(FRAME)) {
        echo.render(f);
        let mut frame = m.to_vec();
        echo.capture(&mut frame);
        out.extend(frame);
    }
    (out, echo)
}

fn noise(seed: u64, n: usize, level: f32) -> Vec<f32> {
    let mut rng = Rng(seed);
    (0..n).map(|_| (rng.unit() - 0.5) * 2.0 * level).collect()
}

fn add(a: &[f32], b: &[f32]) -> Vec<f32> {
    a.iter().zip(b).map(|(x, y)| x + y).collect()
}

fn span(x: &[f32], from_s: f32, to_s: f32) -> &[f32] {
    &x[(from_s * RATE as f32) as usize..(to_s * RATE as f32) as usize]
}

/// ERLE over [from, to) s: the echo heard against what is left of it.
fn erle(mic: &[f32], out: &[f32], from_s: f32, to_s: f32) -> f64 {
    db(power(span(mic, from_s, to_s)) / power(span(out, from_s, to_s)))
}

/// Far end only (the friend talks, we are quiet) for 20 s, at the echo
/// delays a computer has (40–250 ms): the echo is taken out by at least
/// 20 dB once converged (ITU-T G.168), with noise suppression on and off.
#[test]
fn the_echo_of_the_friend_is_taken_out_at_every_delay() {
    for delay in [40.0, 120.0, 250.0] {
        for noise_on in [true, false] {
            let far = speechlike(1, 120.0, 20.0);
            let echo = through(&far, &room(7, delay), None);
            let mic = add(&echo, &noise(3, far.len(), 0.0005));
            let (out, e) = run(&far, &mic, Settings { noise: noise_on });
            let early = erle(&mic, &out, 1.0, 4.0);
            let late = erle(&mic, &out, 8.0, 20.0);
            println!(
                "delay {delay} ms, noise suppression {noise_on}: ERLE {early:.1} dB in 1-4 s, {late:.1} dB in 8-20 s; AEC3's own: {:?} dB, delay {:?} ms",
                e.stats().echo_return_loss_enhancement,
                e.stats().delay_median_ms
            );
            assert!(late >= 20.0, "delay {delay} ms: {late:.1} dB");
        }
    }
}

/// Both talk at once for 4 s (double talk): our voice comes through,
/// attenuated by at most 3 dB (ITU-T P.340's full-duplex type 1), and is
/// not cut out: at most one 20 ms stretch in ten of our talking comes out
/// more than 10 dB below the same call with no echo at all (so the
/// high-pass filter and noise suppression, which act on both alike, are not
/// counted). The frame-by-frame numbers are printed.
#[test]
fn our_voice_comes_through_while_the_friend_talks() {
    let far = speechlike(1, 120.0, 20.0);
    let echo = through(&far, &room(7, 120.0), None);
    let mut near = vec![0.0; far.len()];
    let ours = speechlike(9, 210.0, 4.0);
    let start = 12 * RATE;
    near[start..start + ours.len()].copy_from_slice(&ours);
    let quiet = noise(3, far.len(), 0.0005);
    let (out, _) = run(&far, &add(&add(&echo, &near), &quiet), Settings::default());
    let (alone, _) = run(&far, &add(&near, &quiet), Settings::default());
    let (from, to) = (12.5, 15.5);
    let kept = db(power(span(&out, from, to)) / power(span(&near, from, to)));
    let harm: Vec<f32> = span(&out, from, to)
        .iter()
        .zip(span(&alone, from, to))
        .map(|(o, a)| o - a)
        .collect();
    let changed = db(power(span(&alone, from, to)) / power(&harm));
    // Frame by frame where we talk: how far below the no-echo call.
    let mut worst = 0.0f64;
    let mut clipped = 0;
    let mut talking = 0;
    for (o, a) in span(&out, from, to)
        .chunks_exact(FRAME)
        .zip(span(&alone, from, to).chunks_exact(FRAME))
    {
        if rms(a) < 0.01 {
            continue; // a pause
        }
        talking += 1;
        let below = db(power(a) / power(o).max(1e-12));
        worst = worst.max(below);
        if below > 10.0 {
            clipped += 1;
        }
    }
    let echo_level = db(power(span(&near, from, to)) / power(span(&echo, from, to)));
    println!(
        "double talk: our voice at {kept:.1} dB of what we said; {talking} frames of talking, the most one fell {worst:.1} dB below the no-echo call, {clipped} by more than 10 dB; all the echo changed is {changed:.1} dB below our voice (it was {echo_level:.1} dB below it in the microphone)"
    );
    assert!(kept.abs() < 3.0, "{kept:.1} dB");
    assert!(talking > 40, "{talking}");
    assert!(
        clipped * 10 <= talking,
        "{clipped} of {talking}, worst {worst:.1} dB"
    );
}

/// The echo's delay changes in the middle of the call (another audio
/// route, the speaker's buffer growing): from 60 to 200 ms at 10 s. The
/// echo is followed: at least 20 dB again within 6 s.
#[test]
fn a_change_of_delay_in_the_middle_is_followed() {
    let far = speechlike(4, 140.0, 24.0);
    let first = room(5, 60.0);
    let later = room(5, 200.0);
    let echo = through(&far, &first, Some((10 * RATE, &later)));
    let mic = add(&echo, &noise(3, far.len(), 0.0005));
    let (out, _) = run(&far, &mic, Settings::default());
    let before = erle(&mic, &out, 6.0, 10.0);
    let just_after = erle(&mic, &out, 10.0, 12.0);
    let later_on = erle(&mic, &out, 16.0, 24.0);
    println!(
        "delay 60 → 200 ms at 10 s: ERLE {before:.1} dB before, {just_after:.1} dB in the 2 s after, {later_on:.1} dB from 16 s"
    );
    assert!(before >= 20.0 && later_on >= 20.0);
}

/// No friend's voice, only ours: nothing is taken away from it (its level
/// stays within 3 dB); a steady tone stays that tone (noise suppression
/// takes a tone that never changes for noise and lowers it, by about the
/// 12 dB its moderate level is meant to take off noise, but keeps it); and
/// digital silence stays silence.
#[test]
fn with_no_echo_our_voice_and_a_tone_pass() {
    let silence = vec![0.0; 4 * RATE];
    let ours = speechlike(11, 200.0, 4.0);
    let (out, _) = run(&silence, &ours, Settings::default());
    let kept = db(power(span(&out, 1.0, 4.0)) / power(span(&ours, 1.0, 4.0)));
    println!("our voice alone: {kept:.1} dB");
    assert!(kept.abs() < 3.0, "{kept:.1} dB");
    // A steady tone, which the tests of calls send: noise suppression must
    // not take it for noise and remove it.
    let tone = crate::codec::tests::sine(1000.0, 0.3, 0, 10 * RATE);
    let silence = vec![0.0; tone.len()];
    let (out, _) = run(&silence, &tone, Settings::default());
    let late = span(&out, 6.0, 10.0);
    let kept = db(power(late) / power(span(&tone, 6.0, 10.0)));
    println!(
        "a steady 1 kHz tone after 6 s: {kept:.1} dB, share {}",
        tone_share(late, 1000.0)
    );
    assert!(tone_share(late, 1000.0) > 0.9);
    assert!(kept > -18.0, "{kept:.1} dB");
    let (out, _) = run(&silence, &silence, Settings::default());
    assert!(out.iter().all(|v| v.abs() < 1e-6));
}

/// The high-pass filter runs on the whole band at 48 kHz (sonora's
/// `HighPassFilter { apply_in_full_band: true }`): left to the echo
/// canceller's own (split-band) one, sonora 0.3.0 differs from WebRTC's
/// output by up to 0.16 at 48 kHz (fixed on its main branch after 0.3.0:
/// with the full-band filter, 0.3.0 and that fix give the same samples,
/// measured in docs/voice-channel-plan.md).
#[test]
fn the_high_pass_filter_runs_on_the_whole_band() {
    let echo = Echo::new(Settings::default());
    let config = echo.apm.config();
    assert!(config.echo_canceller.is_some());
    assert!(
        config
            .high_pass_filter
            .as_ref()
            .is_some_and(|h| h.apply_in_full_band)
    );
    assert!(config.gain_controller2.is_none(), "no automatic gain");
    assert!(config.noise_suppression.is_some());
    assert!(
        Echo::new(Settings { noise: false })
            .apm
            .config()
            .noise_suppression
            .is_none()
    );
}

/// The pieces sonora runs on whichever instructions this CPU has (AVX2,
/// SSE2, NEON) give what its plain (scalar) code gives: a CPU without AVX2
/// takes those paths. (The pipeline picks its backend once, by itself; the
/// kernels are compared here, as sonora's own tests do.)
#[test]
fn every_backend_of_this_cpu_agrees_with_the_plain_code() {
    let a = speechlike(1, 120.0, 0.1);
    let b = speechlike(2, 180.0, 0.1);
    let scalar = sonora_backends::scalar_dot(&a, &b);
    for backend in sonora_backends::available() {
        let got = sonora_backends::dot(backend, &a, &b);
        println!("{backend:?}: {got} (scalar {scalar})");
        assert!((got - scalar).abs() <= 1e-4 * scalar.abs().max(1.0));
    }
}

mod sonora_backends {
    pub use sonora_simd::SimdBackend;

    pub fn available() -> Vec<SimdBackend> {
        sonora_simd::available_backends()
    }

    pub fn dot(backend: SimdBackend, a: &[f32], b: &[f32]) -> f32 {
        backend.dot_product(a, b)
    }

    pub fn scalar_dot(a: &[f32], b: &[f32]) -> f32 {
        SimdBackend::Scalar.dot_product(a, b)
    }
}

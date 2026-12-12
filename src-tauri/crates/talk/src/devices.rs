//! The computer's microphones and speakers (cpal), and [`CpalAudio`], the
//! [`AudioIo`] a real call uses.
//!
//! On Linux, cpal's PulseAudio host (a pure-Rust client of the PulseAudio
//! protocol, which PipeWire's `pipewire-pulse` speaks too) comes first: its
//! devices have the names a desktop shows ("B100 Analog Stereo"). Without a
//! sound server cpal falls back to ALSA, whose names are codes
//! (`plughw:CARD=B100,DEV=0`).

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat, SizedSample};

use crate::audio::{AudioIo, OpenError, Resampler, Which};
use crate::{ChannelError, FRAME, SAMPLE_RATE};

/// A microphone or speaker: an id to ask for it by (stable while it is
/// plugged in, and again when it comes back) and a name to show.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Device {
    pub id: String,
    pub name: String,
}

/// The microphones and speakers; the system's default first in each list.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Devices {
    pub inputs: Vec<Device>,
    pub outputs: Vec<Device>,
    pub default_input: Option<Device>,
    pub default_output: Option<Device>,
}

fn name(device: &cpal::Device) -> Option<String> {
    device.description().ok().map(|d| d.name().to_owned())
}

fn id(device: &cpal::Device) -> Option<String> {
    device.id().ok().map(|i| i.to_string())
}

fn describe(device: &cpal::Device) -> Option<Device> {
    Some(Device {
        id: id(device)?,
        name: name(device)?,
    })
}

/// A PulseAudio "monitor" source: what a speaker plays, not a microphone.
fn is_monitor(id: &str) -> bool {
    id.starts_with("pulseaudio:") && id.ends_with(".monitor")
}

/// `default` first, then the others once each (by id), in the host's order.
fn ordered(default: Option<Device>, all: impl Iterator<Item = Device>) -> Vec<Device> {
    let mut out: Vec<Device> = default.into_iter().collect();
    for d in all {
        if !out.iter().any(|o| o.id == d.id) {
            out.push(d);
        }
    }
    out
}

pub fn devices() -> Devices {
    let host = cpal::default_host();
    let default_input = host.default_input_device().as_ref().and_then(describe);
    let default_output = host.default_output_device().as_ref().and_then(describe);
    let inputs: Vec<Device> = host
        .input_devices()
        .map(|ds| ds.filter_map(|d| describe(&d)).collect())
        .unwrap_or_default();
    let outputs: Vec<Device> = host
        .output_devices()
        .map(|ds| ds.filter_map(|d| describe(&d)).collect())
        .unwrap_or_default();
    Devices {
        inputs: ordered(
            default_input.clone(),
            inputs.into_iter().filter(|d| !is_monitor(&d.id)),
        ),
        outputs: ordered(default_output.clone(), outputs.into_iter()),
        default_input,
        default_output,
    }
}

/// Most sound waiting in either direction (200 ms): older sound is dropped,
/// so a slow consumer never builds up delay.
const MAX_QUEUED_MS: usize = 200;
/// Sound the speaker waits for before it starts (and again after more than
/// [`MAX_QUEUED_MS`] of nothing to play).
const PRIME_MS: usize = 40;

type Queue = Arc<Mutex<VecDeque<f32>>>;
/// Which stream stopped working (set from cpal's error callbacks).
type Lost = Arc<Mutex<Option<Which>>>;

/// The computer's microphone and speaker.
pub struct CpalAudio {
    mic_stream: Option<cpal::Stream>,
    speaker_stream: Option<cpal::Stream>,
    mic: Queue,
    mic_rate: u32,
    mic48: VecDeque<f32>,
    mic_resampler: Resampler,
    speaker: Queue,
    speaker_rate: u32,
    speaker_resampler: Resampler,
    lost: Lost,
}

impl Default for CpalAudio {
    fn default() -> CpalAudio {
        CpalAudio::new()
    }
}

impl CpalAudio {
    pub fn new() -> CpalAudio {
        CpalAudio {
            mic_stream: None,
            speaker_stream: None,
            mic: Queue::default(),
            mic_rate: SAMPLE_RATE,
            mic48: VecDeque::new(),
            mic_resampler: Resampler::new(SAMPLE_RATE, SAMPLE_RATE),
            speaker: Queue::default(),
            speaker_rate: SAMPLE_RATE,
            speaker_resampler: Resampler::new(SAMPLE_RATE, SAMPLE_RATE),
            lost: Lost::default(),
        }
    }
}

/// The device with id `wanted`, or the default one.
fn find(
    wanted: Option<&str>,
    default: Option<cpal::Device>,
    mut all: impl Iterator<Item = cpal::Device>,
) -> Option<cpal::Device> {
    match wanted {
        None => default,
        // The default device itself may not be among the listed ones.
        Some(w) if default.as_ref().and_then(id).as_deref() == Some(w) => default,
        Some(w) => all.find(|d| id(d).as_deref() == Some(w)),
    }
}

/// The buffer a stream asks for. PulseAudio (and PipeWire's pulse server)
/// picks its own when asked for none: for a record stream that can be
/// seconds of sound delivered at once, far behind and more than the 200 ms
/// kept here. A call asks for 20 ms (one frame), within what the device
/// allows. ALSA keeps its own default (its devices choose well and refuse
/// sizes they do not like).
fn buffer_for(
    host: cpal::HostId,
    rate: u32,
    allowed: &cpal::SupportedBufferSize,
) -> cpal::BufferSize {
    #[cfg(target_os = "linux")]
    if host == cpal::HostId::PulseAudio {
        let want = rate / 50;
        return cpal::BufferSize::Fixed(match allowed {
            cpal::SupportedBufferSize::Range { min, max } => want.clamp(*min, *max),
            cpal::SupportedBufferSize::Unknown => want,
        });
    }
    let _ = (host, rate, allowed);
    cpal::BufferSize::Default
}

/// Whether a stream's error means its device is gone (glitches and reroutes are not).
fn device_gone(e: &cpal::Error) -> bool {
    use cpal::ErrorKind as K;
    matches!(
        e.kind(),
        K::DeviceNotAvailable | K::StreamInvalidated | K::HostUnavailable
    )
}

fn keep_last(q: &mut VecDeque<f32>, max: usize) {
    if q.len() > max {
        let extra = q.len() - max;
        q.drain(..extra);
    }
}

/// Interleaved samples of `channels` channels, averaged into mono.
fn downmix<T>(data: &[T], channels: usize, out: &mut VecDeque<f32>)
where
    T: Sample,
    f32: FromSample<T>,
{
    for frame in data.chunks(channels.max(1)) {
        let sum: f32 = frame.iter().map(|s| f32::from_sample(*s)).sum();
        out.push_back(sum / frame.len() as f32);
    }
}

/// Fills the speaker's buffers from the queue (mono, at the device's rate):
/// the same sample in every channel. It starts once 40 ms are queued.
///
/// When it runs dry (the channel's thread came late: a busy computer) it
/// plays silence and keeps its place: the sound that then comes late for
/// those moments is skipped, so what plays stays exactly as far behind what
/// the channel gave it as before. The echo canceller takes what the channel
/// gives as its reference: had the speaker waited for 40 ms again, the echo
/// would come back later than that reference by the gap, at every gap, and
/// the canceller would lose it each time (a busy computer then sent the
/// friend's voice back: 18 dB taken out instead of 60). After more than
/// 200 ms of nothing (the friend's sound stopped, not late) it starts again
/// from 40 ms.
pub(crate) struct Speaker {
    prime: usize,
    primed: bool,
    /// Moments played as silence whose sound has not come yet (to skip).
    owed: usize,
    max_owed: usize,
}

impl Speaker {
    pub(crate) fn new(rate: u32) -> Speaker {
        Speaker {
            prime: rate as usize * PRIME_MS / 1000,
            primed: false,
            owed: 0,
            max_owed: rate as usize * MAX_QUEUED_MS / 1000,
        }
    }

    pub(crate) fn fill<T: Sample + FromSample<f32>>(
        &mut self,
        q: &mut VecDeque<f32>,
        data: &mut [T],
        channels: usize,
    ) {
        self.primed = self.primed || q.len() >= self.prime;
        for frame in data.chunks_mut(channels.max(1)) {
            let mut sample = None;
            if self.primed {
                // What came too late for its moment is skipped.
                let late = self.owed.min(q.len());
                q.drain(..late);
                self.owed -= late;
                sample = q.pop_front();
                if sample.is_none() {
                    self.owed += 1;
                    if self.owed > self.max_owed {
                        // Not late: nothing to play. Start again from 40 ms.
                        self.primed = false;
                        self.owed = 0;
                    }
                }
            }
            frame.fill(T::from_sample(sample.unwrap_or(0.0)));
        }
    }
}

/// A device that would not open. Busy (another program holds it): a
/// failure worth saying as such. Anything else (missing, refused by the
/// system's privacy settings, no sound card at all: ALSA's "Unknown PCM
/// default" on a computer with no sound device) is "no microphone" (or
/// speaker) for the person.
fn open_error(which: Which, e: &cpal::Error) -> ChannelError {
    use cpal::ErrorKind as K;
    match (which, e.kind()) {
        (Which::Microphone, K::DeviceBusy) => {
            ChannelError::Internal(format!("the microphone is busy: {e}"))
        }
        (Which::Speaker, K::DeviceBusy) => {
            ChannelError::Internal(format!("the speaker is busy: {e}"))
        }
        (Which::Microphone, _) => ChannelError::NoMicrophone,
        (Which::Speaker, _) => ChannelError::NoSpeaker,
    }
}

fn input_stream<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    queue: Queue,
    lost: Lost,
) -> Result<cpal::Stream, cpal::Error>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let channels = usize::from(config.channels).max(1);
    let max = config.sample_rate as usize * MAX_QUEUED_MS / 1000;
    device.build_input_stream::<T, _, _>(
        config,
        move |data: &[T], _| {
            let mut q = queue.lock().unwrap_or_else(|e| e.into_inner());
            downmix(data, channels, &mut q);
            keep_last(&mut q, max);
        },
        move |e| {
            if device_gone(&e) {
                *lost.lock().unwrap_or_else(|e| e.into_inner()) = Some(Which::Microphone);
            }
        },
        None,
    )
}

fn output_stream<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    queue: Queue,
    lost: Lost,
) -> Result<cpal::Stream, cpal::Error>
where
    T: SizedSample + FromSample<f32>,
{
    let channels = usize::from(config.channels).max(1);
    let mut speaker = Speaker::new(config.sample_rate);
    device.build_output_stream::<T, _, _>(
        config,
        move |data: &mut [T], _| {
            let mut q = queue.lock().unwrap_or_else(|e| e.into_inner());
            speaker.fill(&mut q, data, channels);
        },
        move |e| {
            if device_gone(&e) {
                *lost.lock().unwrap_or_else(|e| e.into_inner()) = Some(Which::Speaker);
            }
        },
        None,
    )
}

impl CpalAudio {
    fn open_microphone(&mut self, wanted: Option<&str>) -> Result<(), OpenError> {
        let host = cpal::default_host();
        let mic = find(
            wanted,
            host.default_input_device(),
            host.input_devices().into_iter().flatten(),
        )
        .ok_or(OpenError::NotThere)?;
        let failed = |e: &cpal::Error| OpenError::Failed(open_error(Which::Microphone, e));
        let cfg = mic.default_input_config().map_err(|e| failed(&e))?;
        let mut config = cfg.config();
        config.buffer_size = buffer_for(host.id(), cfg.sample_rate(), cfg.buffer_size());
        // The old stream stops before the new one starts.
        self.mic_stream = None;
        self.mic = Queue::default();
        self.mic48.clear();
        self.mic_rate = cfg.sample_rate();
        self.mic_resampler = Resampler::new(self.mic_rate, SAMPLE_RATE);
        let (q, l) = (self.mic.clone(), self.lost.clone());
        let stream = match cfg.sample_format() {
            SampleFormat::F32 => input_stream::<f32>(&mic, config, q, l),
            SampleFormat::I16 => input_stream::<i16>(&mic, config, q, l),
            SampleFormat::I32 => input_stream::<i32>(&mic, config, q, l),
            SampleFormat::U16 => input_stream::<u16>(&mic, config, q, l),
            SampleFormat::U8 => input_stream::<u8>(&mic, config, q, l),
            SampleFormat::I8 => input_stream::<i8>(&mic, config, q, l),
            _ => return Err(OpenError::Failed(ChannelError::NoMicrophone)),
        }
        .map_err(|e| failed(&e))?;
        stream.play().map_err(|e| failed(&e))?;
        self.mic_stream = Some(stream);
        Ok(())
    }

    fn open_speaker(&mut self, wanted: Option<&str>) -> Result<(), OpenError> {
        let host = cpal::default_host();
        let speaker = find(
            wanted,
            host.default_output_device(),
            host.output_devices().into_iter().flatten(),
        )
        .ok_or(OpenError::NotThere)?;
        let failed = |e: &cpal::Error| OpenError::Failed(open_error(Which::Speaker, e));
        let cfg = speaker.default_output_config().map_err(|e| failed(&e))?;
        let mut config = cfg.config();
        config.buffer_size = buffer_for(host.id(), cfg.sample_rate(), cfg.buffer_size());
        self.speaker_stream = None;
        self.speaker = Queue::default();
        self.speaker_rate = cfg.sample_rate();
        self.speaker_resampler = Resampler::new(SAMPLE_RATE, self.speaker_rate);
        let (q, l) = (self.speaker.clone(), self.lost.clone());
        let stream = match cfg.sample_format() {
            SampleFormat::F32 => output_stream::<f32>(&speaker, config, q, l),
            SampleFormat::I16 => output_stream::<i16>(&speaker, config, q, l),
            SampleFormat::I32 => output_stream::<i32>(&speaker, config, q, l),
            SampleFormat::U16 => output_stream::<u16>(&speaker, config, q, l),
            SampleFormat::U8 => output_stream::<u8>(&speaker, config, q, l),
            SampleFormat::I8 => output_stream::<i8>(&speaker, config, q, l),
            _ => return Err(OpenError::Failed(ChannelError::NoSpeaker)),
        }
        .map_err(|e| failed(&e))?;
        stream.play().map_err(|e| failed(&e))?;
        self.speaker_stream = Some(stream);
        Ok(())
    }
}

impl AudioIo for CpalAudio {
    fn open(&mut self, which: Which, device: Option<&str>) -> Result<(), OpenError> {
        match which {
            Which::Microphone => self.open_microphone(device),
            Which::Speaker => self.open_speaker(device),
        }
    }

    fn mic_frame(&mut self) -> Option<Vec<f32>> {
        if self.mic48.len() < FRAME {
            let raw: Vec<f32> = self
                .mic
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .drain(..)
                .collect();
            let mut out = Vec::with_capacity(raw.len() * 2);
            self.mic_resampler.process(&raw, &mut out);
            self.mic48.extend(out);
            keep_last(&mut self.mic48, SAMPLE_RATE as usize * MAX_QUEUED_MS / 1000);
        }
        if self.mic48.len() < FRAME {
            return None;
        }
        Some(self.mic48.drain(..FRAME).collect())
    }

    fn play_frame(&mut self, frame: &[f32]) {
        let mut out = Vec::with_capacity(frame.len() * 2);
        self.speaker_resampler.process(frame, &mut out);
        let mut q = self.speaker.lock().unwrap_or_else(|e| e.into_inner());
        q.extend(out);
        keep_last(&mut q, self.speaker_rate as usize * MAX_QUEUED_MS / 1000);
    }

    fn lost(&mut self) -> Option<Which> {
        self.lost.lock().unwrap_or_else(|e| e.into_inner()).take()
    }

    fn stop(&mut self) {
        self.mic_stream = None;
        self.speaker_stream = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dev(id: &str, name: &str) -> Device {
        Device {
            id: id.into(),
            name: name.into(),
        }
    }

    #[test]
    fn the_default_comes_first_and_each_device_once() {
        let all = [dev("b", "B"), dev("a", "A"), dev("b", "B"), dev("c", "A")];
        assert_eq!(
            ordered(Some(dev("a", "A")), all.clone().into_iter()),
            [dev("a", "A"), dev("b", "B"), dev("c", "A")],
            "two devices of the same name are both kept (by id)"
        );
        assert_eq!(
            ordered(None, all.into_iter()),
            [dev("b", "B"), dev("a", "A"), dev("c", "A")]
        );
        let mut q: VecDeque<f32> = (0..10).map(|i| i as f32).collect();
        keep_last(&mut q, 3);
        assert_eq!(q, [7.0, 8.0, 9.0]);
        keep_last(&mut q, 5);
        assert_eq!(q.len(), 3);
    }

    /// PulseAudio lists what each speaker plays as a "monitor" source: not
    /// a microphone. ALSA's names are left alone.
    #[test]
    fn monitors_are_not_microphones() {
        assert!(is_monitor(
            "pulseaudio:alsa_output.usb-B100-00.analog-stereo.monitor"
        ));
        assert!(!is_monitor(
            "pulseaudio:alsa_input.usb-B100-00.mono-fallback"
        ));
        assert!(!is_monitor("alsa:something.monitor"));
    }

    /// PulseAudio is asked for 20 ms buffers (within what the device
    /// allows); ALSA keeps its own.
    #[test]
    fn a_call_asks_pulseaudio_for_small_buffers() {
        use cpal::{BufferSize as B, SupportedBufferSize as S};
        let range = S::Range { min: 64, max: 4096 };
        #[cfg(target_os = "linux")]
        {
            let pulse = cpal::HostId::PulseAudio;
            assert_eq!(buffer_for(pulse, 48_000, &range), B::Fixed(960));
            assert_eq!(buffer_for(pulse, 44_100, &range), B::Fixed(882));
            assert_eq!(
                buffer_for(
                    pulse,
                    48_000,
                    &S::Range {
                        min: 1024,
                        max: 4096
                    }
                ),
                B::Fixed(1024)
            );
            assert_eq!(buffer_for(pulse, 48_000, &S::Unknown), B::Fixed(960));
            assert_eq!(buffer_for(cpal::HostId::Alsa, 48_000, &range), B::Default);
        }
        #[cfg(not(target_os = "linux"))]
        assert_eq!(
            buffer_for(cpal::default_host().id(), 48_000, &range),
            B::Default
        );
    }

    #[test]
    fn device_errors_that_end_a_call_and_ones_that_do_not() {
        use cpal::ErrorKind as K;
        let e = |k| cpal::Error::new(k);
        assert!(device_gone(&e(K::DeviceNotAvailable)));
        assert!(device_gone(&e(K::StreamInvalidated)));
        assert!(device_gone(&e(K::HostUnavailable)));
        assert!(!device_gone(&e(K::Xrun)));
        assert!(!device_gone(&e(K::DeviceChanged)));
    }

    /// Stereo (or more) in: the channels averaged into mono, from any sample type.
    #[test]
    fn stereo_and_mono_in_become_mono() {
        let mut q = VecDeque::new();
        downmix(&[0.5f32, -0.5, 1.0, 0.0], 2, &mut q);
        assert_eq!(q, [0.0, 0.5]);
        q.clear();
        downmix(&[i16::MAX, i16::MAX, 0, 0], 2, &mut q);
        assert!((q[0] - 1.0).abs() < 1e-3 && q[1] == 0.0, "{q:?}");
        q.clear();
        downmix(&[0.25f32, 0.75], 1, &mut q);
        assert_eq!(q, [0.25, 0.75]);
        q.clear();
        // An odd number of samples (a partial frame) still makes one mono sample.
        downmix(&[128u8, 255, 0], 2, &mut q);
        assert_eq!(q.len(), 2);
        q.clear();
        downmix::<f32>(&[0.5, 0.5], 0, &mut q);
        assert_eq!(q, [0.5, 0.5], "no channels count as one");
    }

    /// Mono out: the same sample in every channel, from 40 ms queued on.
    #[test]
    fn mono_out_fills_every_channel_once_40_ms_are_queued() {
        let mut s = Speaker::new(1_000); // 40 samples of 40 ms at 1 kHz
        let mut q: VecDeque<f32> = std::iter::repeat_n(0.5, 39).collect();
        let mut out = [1.0f32; 4];
        s.fill(&mut q, &mut out, 2);
        assert_eq!(out, [0.0; 4], "not 40 ms yet");
        q.push_back(0.25);
        s.fill(&mut q, &mut out, 2);
        assert_eq!(out, [0.5, 0.5, 0.5, 0.5]);
        let mut stereo16 = [0i16; 6];
        s.fill(&mut q, &mut stereo16, 3);
        assert!(stereo16.iter().all(|&v| v == stereo16[0] && v > 16_000));
        let mut u8out = [0u8; 2];
        Speaker::new(1_000).fill(&mut VecDeque::new(), &mut u8out, 1);
        assert_eq!(u8out, [128, 128], "silence in unsigned samples");
    }

    /// Run dry, the speaker plays silence and keeps its place: what comes
    /// late for those moments is skipped, and the sound after it plays at
    /// its own moment (as far behind as before: the echo canceller's
    /// reference keeps its delay). After more than 200 ms of nothing it
    /// starts again from 40 ms.
    #[test]
    fn run_dry_the_speaker_keeps_its_place() {
        let mut s = Speaker::new(1_000);
        // Samples numbered by the moment they are for: 1, 2, 3…
        let mut q: VecDeque<f32> = (1..=40).map(|i| i as f32).collect();
        let mut out = [0.0f32; 38];
        s.fill(&mut q, &mut out, 1);
        assert_eq!(out[37], 38.0);
        // Two left, then dry for 3 moments (41, 42, 43): silence.
        let mut out = [9.0f32; 5];
        s.fill(&mut q, &mut out, 1);
        assert_eq!(out, [39.0, 40.0, 0.0, 0.0, 0.0]);
        // 41 to 50 come late: 41 to 43 are skipped, 44 plays at its moment.
        q.extend((41..=50).map(|i| i as f32));
        let mut out = [0.0f32; 3];
        s.fill(&mut q, &mut out, 1);
        assert_eq!(out, [44.0, 45.0, 46.0]);
        // Nothing for longer than 200 ms: it waits for 40 ms again.
        let mut long = [1.0f32; 210];
        s.fill(&mut q, &mut long, 1);
        assert_eq!(&long[..4], &[47.0, 48.0, 49.0, 50.0]);
        assert!(long[4..].iter().all(|&v| v == 0.0));
        q.extend(std::iter::repeat_n(0.5, 39));
        let mut out = [1.0f32; 2];
        s.fill(&mut q, &mut out, 1);
        assert_eq!(out, [0.0, 0.0], "not 40 ms yet: nothing skipped");
        q.push_back(0.5);
        s.fill(&mut q, &mut out, 1);
        assert_eq!(out, [0.5, 0.5]);
        assert_eq!(q.len(), 38);
    }

    /// A microphone or speaker the system refuses (privacy settings), that
    /// is missing, or none at all: "no microphone" / "no speaker"; a busy one: a failure.
    #[test]
    fn a_refused_or_missing_device_is_named() {
        use cpal::ErrorKind as K;
        let e = |k| cpal::Error::new(k);
        assert_eq!(
            open_error(Which::Microphone, &e(K::PermissionDenied)),
            ChannelError::NoMicrophone
        );
        assert_eq!(
            open_error(Which::Microphone, &e(K::DeviceNotAvailable)),
            ChannelError::NoMicrophone
        );
        assert_eq!(
            open_error(Which::Speaker, &e(K::PermissionDenied)),
            ChannelError::NoSpeaker
        );
        assert_eq!(
            open_error(Which::Speaker, &e(K::DeviceNotAvailable)),
            ChannelError::NoSpeaker
        );
        assert!(matches!(
            open_error(Which::Microphone, &e(K::DeviceBusy)),
            ChannelError::Internal(_)
        ));
        assert!(matches!(
            open_error(Which::Speaker, &e(K::DeviceBusy)),
            ChannelError::Internal(_)
        ));
        // No sound card at all (ALSA: "Unknown PCM default"), or a format
        // it will not give: nothing to talk with.
        assert_eq!(
            open_error(Which::Speaker, &e(K::UnsupportedConfig)),
            ChannelError::NoSpeaker
        );
        assert_eq!(
            open_error(Which::Microphone, &e(K::BackendError)),
            ChannelError::NoMicrophone
        );
    }

    /// A device asked for by an id the computer does not have.
    #[test]
    fn a_device_that_is_not_there() {
        let mut a = CpalAudio::default();
        assert_eq!(
            a.open(Which::Microphone, Some("no such microphone, 8th Rank test")),
            Err(OpenError::NotThere)
        );
        assert_eq!(
            a.open(Which::Speaker, Some("no such speaker, 8th Rank test")),
            Err(OpenError::NotThere)
        );
        assert!(a.mic_frame().is_none());
        assert!(a.lost().is_none());
        a.stop();
    }
}

/// With the private, silent sound server of scripts/virtual-audio.mjs
/// (`pnpm virtual-audio …`): the real microphone and speaker path. Skipped
/// when it is not running; never touches the computer's own devices.
#[cfg(all(test, target_os = "linux"))]
pub(crate) mod virtual_audio {
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command, Stdio};
    use std::sync::{Mutex, MutexGuard};
    use std::time::{Duration, Instant};

    use super::*;
    use crate::codec::tests::tone_share;

    const SPEAKER: &str = "eighth-rank-test-speaker";
    const FEED: &str = "eighth-rank-test-mic-feed";
    const MICROPHONE: &str = "eighth-rank-test-microphone";
    /// The second test microphone (scripts/virtual-audio.mjs) and its feed.
    const SECOND_MICROPHONE: &str = "8th Rank test microphone 2";
    const SECOND_FEED: &str = "eighth-rank-test-mic2-feed";
    static TURN: Mutex<()> = Mutex::new(());

    pub struct Virtual {
        _turn: MutexGuard<'static, ()>,
        dir: PathBuf,
    }

    fn node_name(target: &str) -> Option<String> {
        let out = Command::new("wpctl")
            .args(["inspect", target])
            .stderr(Stdio::null())
            .output()
            .ok()?;
        String::from_utf8_lossy(&out.stdout).lines().find_map(|l| {
            let v = l.trim().trim_start_matches('*').trim();
            let v = v.strip_prefix("node.name")?.trim().strip_prefix('=')?;
            Some(v.trim().trim_matches('"').to_owned())
        })
    }

    /// The private sound server, or None (the test is skipped). When the
    /// variable is set, the setup must be the private one, or the test fails.
    pub fn virtual_audio() -> Option<Virtual> {
        let runtime = std::env::var_os("EIGHTH_RANK_VIRTUAL_AUDIO")?;
        let turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        for var in ["XDG_RUNTIME_DIR", "PIPEWIRE_RUNTIME_DIR"] {
            assert_eq!(std::env::var_os(var).as_ref(), Some(&runtime), "{var}");
        }
        let runtime = Path::new(&runtime);
        assert!(!runtime.starts_with("/run"), "not a private folder"); // path-ok: Linux only
        assert!(runtime.join("pipewire-0").exists());
        assert_eq!(node_name("@DEFAULT_AUDIO_SINK@").as_deref(), Some(SPEAKER));
        assert_eq!(
            node_name("@DEFAULT_AUDIO_SOURCE@").as_deref(),
            Some(MICROPHONE)
        );
        let dir = runtime.join(format!("talk-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        Some(Virtual { _turn: turn, dir })
    }

    impl Drop for Virtual {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn stop(mut child: Child) {
        // SIGINT finishes pw-record's file; by process id, never by name.
        let _ = Command::new("kill")
            .args(["-INT", &child.id().to_string()])
            .status();
        let until = Instant::now() + Duration::from_secs(3);
        while child.try_wait().ok().flatten().is_none() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = child.kill();
        let _ = child.wait();
    }

    impl Virtual {
        /// Plays a tone into the virtual microphone for `seconds`.
        pub fn say(&self, hz: f32, seconds: f32) -> Child {
            self.say_into(FEED, hz, seconds)
        }

        /// Plays a tone into the feed of a virtual microphone.
        pub fn say_into(&self, feed: &str, hz: f32, seconds: f32) -> Child {
            let path = self.dir.join(format!("tone-{hz}.wav"));
            let n = (seconds * 48_000.0) as usize;
            let samples: Vec<f32> = crate::codec::tests::sine(hz, 0.5, 0, n);
            write_wav(&path, &samples);
            Command::new("pw-play")
                .arg("--target")
                .arg(feed)
                .arg(&path)
                .stdin(Stdio::null())
                .spawn()
                .expect("pw-play")
        }

        /// Records the virtual speaker while `f` runs: mono samples at 48 kHz.
        pub fn record(&self, f: impl FnOnce()) -> Vec<f32> {
            let path = self.dir.join("speaker.wav");
            let child = Command::new("pw-record")
                .args(["--target", SPEAKER, "-P", "{ stream.capture.sink = true }"])
                .args(["--rate", "48000", "--channels", "1", "--format", "f32"])
                .arg(&path)
                .stdin(Stdio::null())
                .spawn()
                .expect("pw-record");
            std::thread::sleep(Duration::from_millis(500));
            f();
            stop(child);
            read_wav(&path)
        }
    }

    fn write_wav(path: &Path, samples: &[f32]) {
        let data: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        let mut out = Vec::new();
        out.extend(b"RIFF");
        out.extend(((36 + data.len()) as u32).to_le_bytes());
        out.extend(b"WAVEfmt ");
        out.extend(16u32.to_le_bytes());
        out.extend(3u16.to_le_bytes()); // IEEE float
        out.extend(1u16.to_le_bytes()); // mono
        out.extend(48_000u32.to_le_bytes());
        out.extend((48_000u32 * 4).to_le_bytes());
        out.extend(4u16.to_le_bytes());
        out.extend(32u16.to_le_bytes());
        out.extend(b"data");
        out.extend((data.len() as u32).to_le_bytes());
        out.extend(data);
        std::fs::write(path, out).unwrap();
    }

    /// The samples of a mono f32 WAV, to the end of the file whatever its header says.
    fn read_wav(path: &Path) -> Vec<f32> {
        let bytes = std::fs::read(path).unwrap_or_default();
        let mut at = 12;
        while bytes.get(at..at + 4).is_some_and(|id| id != b"data") {
            let size = u32::from_le_bytes(bytes[at + 4..at + 8].try_into().unwrap()) as usize;
            at += 8 + size + size % 2;
        }
        bytes
            .get(at + 8..)
            .unwrap_or_default()
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect()
    }

    /// The loudest half second of `x`.
    pub fn loudest(x: &[f32]) -> &[f32] {
        let n = 24_000.min(x.len());
        let mut best = (0, 0.0f32);
        for start in (0..=x.len() - n).step_by(4_800) {
            let e: f32 = x[start..start + n].iter().map(|v| v * v).sum();
            if e > best.1 {
                best = (start, e);
            }
        }
        &x[best.0..best.0 + n]
    }

    #[test]
    fn the_microphone_and_speaker_of_the_private_sound_server() {
        let Some(v) = virtual_audio() else {
            return;
        };
        let d = devices();
        assert!(
            d.default_input.is_some() && d.default_output.is_some(),
            "{d:?}"
        );
        assert_eq!(d.inputs.first(), d.default_input.as_ref());
        assert_eq!(d.outputs.first(), d.default_output.as_ref());
        assert!(
            !d.inputs.iter().any(|i| is_monitor(&i.id)),
            "no speaker's monitor among the microphones: {d:?}"
        );
        // The default microphone, also asked for by its id.
        let default_id = d.default_input.as_ref().map(|i| i.id.clone());
        for input in [None, default_id] {
            let mut a = CpalAudio::default();
            a.open(Which::Microphone, input.as_deref()).unwrap();
            a.open(Which::Speaker, None).unwrap();
            let playing = v.say(700.0, 1.5);
            let mut heard = Vec::new();
            let until = Instant::now() + Duration::from_secs(3);
            while Instant::now() < until {
                while let Some(f) = a.mic_frame() {
                    assert_eq!(f.len(), FRAME);
                    heard.extend(f);
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            stop(playing);
            assert!(tone_share(loudest(&heard), 700.0) > 0.8);
            assert!(a.lost().is_none());
            a.stop();
        }
        // With PulseAudio (pipewire-pulse in the private setup), every
        // device has an id of its own: switching microphones while running
        // hears the second one only.
        if let Some(second) = d.inputs.iter().find(|i| i.name == SECOND_MICROPHONE) {
            let mut a = CpalAudio::default();
            a.open(Which::Microphone, None).unwrap();
            a.open(Which::Microphone, Some(&second.id)).unwrap();
            let playing = v.say_into(SECOND_FEED, 500.0, 1.5);
            let first = v.say(700.0, 1.5);
            let mut heard = Vec::new();
            let until = Instant::now() + Duration::from_secs(3);
            while Instant::now() < until {
                while let Some(f) = a.mic_frame() {
                    heard.extend(f);
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            stop(playing);
            stop(first);
            let loud = loudest(&heard);
            assert!(tone_share(loud, 500.0) > 0.8, "the second microphone");
            assert!(tone_share(loud, 700.0) < 0.1, "not the first");
            a.stop();
        }
        // The speaker plays what it is given.
        let mut a = CpalAudio::default();
        a.open(Which::Microphone, None).unwrap();
        a.open(Which::Speaker, None).unwrap();
        let heard = v.record(|| {
            // A frame every 20 ms, on time, as the channel plays them.
            let start = Instant::now();
            for i in 0..75 {
                let due = start + Duration::from_millis(20 * i as u64);
                std::thread::sleep(due.saturating_duration_since(Instant::now()));
                a.play_frame(&crate::codec::tests::sine(900.0, 0.5, i * FRAME, FRAME));
            }
            std::thread::sleep(Duration::from_millis(300));
        });
        a.stop();
        let share = tone_share(loudest(&heard), 900.0);
        assert!(share > 0.8, "{share} in {} samples", heard.len());
        let mut no_speaker = CpalAudio::default();
        assert_eq!(
            no_speaker.open(Which::Speaker, Some("no such speaker, 8th Rank test")),
            Err(OpenError::NotThere)
        );
    }
}

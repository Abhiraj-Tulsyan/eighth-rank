//! The voice channel behind a call, as the runner uses it: [`CallMedia`]
//! opens one, [`MediaCall`] is one. In the app it is the `talk` crate
//! ([`TalkMedia`]); the runner's tests use a fake. Nothing here knows about
//! games: the keys and the signals come from the session and the relay.

use std::sync::Arc;

use serde::{Deserialize, Serialize};

use super::call::{MediaEvent, MediaProblem, MediaSignalIn, MediaSignalOut};

/// What a voice channel needs to join a call.
#[derive(Clone)]
pub struct MediaConfig {
    /// Our SFrame key id: creator 0, joiner 1.
    pub me: u8,
    pub send: [u8; 32],
    pub receive: [u8; 32],
    /// The microphone and speaker chosen in the app's settings, by id
    /// (None: the system's default).
    pub input: Option<String>,
    pub output: Option<String>,
}

impl std::fmt::Debug for MediaConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MediaConfig")
            .field("me", &self.me)
            .field("input", &self.input)
            .field("output", &self.output)
            .finish_non_exhaustive()
    }
}

/// A microphone or a speaker.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum DeviceKind {
    Microphone,
    Speaker,
}

impl DeviceKind {
    pub fn to_talk(self) -> talk::Which {
        match self {
            DeviceKind::Microphone => talk::Which::Microphone,
            DeviceKind::Speaker => talk::Which::Speaker,
        }
    }
}

/// Why the system's default device is used instead of the chosen one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum DeviceFallback {
    /// "Your saved microphone is not connected: using the default one."
    Missing,
    /// "Your microphone stopped working: using the default one."
    Lost,
}

/// Said to the window: the call goes on with the default device.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceNotice {
    pub kind: DeviceKind,
    pub why: DeviceFallback,
}

/// A microphone or speaker the window can offer: its id (what is saved) and its name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioDevice {
    pub id: String,
    pub name: String,
}

/// The computer's microphones and speakers (`call_devices`): the system's
/// default of each, then all of them (the default among them).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CallDevices {
    pub microphones: Vec<AudioDevice>,
    pub speakers: Vec<AudioDevice>,
    pub default_microphone: Option<AudioDevice>,
    pub default_speaker: Option<AudioDevice>,
}

impl From<talk::Devices> for CallDevices {
    fn from(d: talk::Devices) -> CallDevices {
        let one = |d: talk::Device| AudioDevice {
            id: d.id,
            name: d.name,
        };
        CallDevices {
            microphones: d.inputs.into_iter().map(one).collect(),
            speakers: d.outputs.into_iter().map(one).collect(),
            default_microphone: d.default_input.map(one),
            default_speaker: d.default_output.map(one),
        }
    }
}

/// What a voice channel says (from its own thread).
#[derive(Debug, Clone, PartialEq)]
pub enum MediaOut {
    Event(MediaEvent),
    /// About 10 a second for each side: 0–100 for a meter, and whether that side speaks.
    Level {
        me: bool,
        level: u8,
        speaking: bool,
    },
    /// The default device took the chosen one's place (for the window).
    Device(DeviceNotice),
}

pub type MediaSink = Arc<dyn Fn(MediaOut) + Send + Sync>;

/// One joined voice channel.
pub trait MediaCall: Send {
    fn signal(&self, signal: MediaSignalIn);
    fn set_muted(&self, muted: bool);
    /// The connection was lost: a new one (its offer comes back as a
    /// [`MediaSignalOut::Replace`]).
    fn replace(&self);
    /// Another microphone or speaker while the call goes on (None: the default).
    fn set_device(&self, kind: DeviceKind, device: Option<String>);
    /// Closes it (without waiting for its thread).
    fn leave(self: Box<Self>);
}

/// Opens voice channels.
pub trait CallMedia: Send + Sync {
    fn join(
        &self,
        config: MediaConfig,
        sink: MediaSink,
    ) -> Result<Box<dyn MediaCall>, MediaProblem>;
}

/// The real one: the `talk` crate on the computer's microphone and speaker.
pub struct TalkMedia;

fn problem(e: &talk::ChannelError) -> MediaProblem {
    match e {
        talk::ChannelError::NoMicrophone => MediaProblem::NoMicrophone,
        talk::ChannelError::NoSpeaker => MediaProblem::NoSpeaker,
        talk::ChannelError::CannotConnect => MediaProblem::CannotConnect,
        talk::ChannelError::DeviceLost
        | talk::ChannelError::BadSignal(_)
        | talk::ChannelError::Internal(_) => MediaProblem::Other,
    }
}

/// A `talk` event as the call takes it (None: nothing to tell).
pub fn from_talk(event: talk::Event) -> Option<MediaOut> {
    Some(match event {
        talk::Event::State(talk::ChannelState::Connected) => MediaOut::Event(MediaEvent::Connected),
        talk::Event::State(talk::ChannelState::Reconnecting) => {
            MediaOut::Event(MediaEvent::Reconnecting)
        }
        talk::Event::State(_) => return None,
        talk::Event::Device { which, why } => MediaOut::Device(DeviceNotice {
            kind: match which {
                talk::Which::Microphone => DeviceKind::Microphone,
                talk::Which::Speaker => DeviceKind::Speaker,
            },
            why: match why {
                talk::Fallback::Missing => DeviceFallback::Missing,
                talk::Fallback::Lost => DeviceFallback::Lost,
            },
        }),
        talk::Event::Hearing { ok } => MediaOut::Event(MediaEvent::Hearing(ok)),
        talk::Event::Level {
            who,
            level,
            speaking,
        } => MediaOut::Level {
            me: who == talk::Who::Me,
            level: (level.clamp(0.0, 1.0) * 100.0).round() as u8,
            speaking,
        },
        talk::Event::Error(e) => MediaOut::Event(MediaEvent::Failed(problem(&e))),
    })
}

/// A `talk` signal as the call takes it.
pub fn signal_from_talk(signal: talk::SignalOut) -> MediaOut {
    MediaOut::Event(MediaEvent::Signal(match signal {
        talk::SignalOut::Publish { offer } => MediaSignalOut::Publish { offer },
        talk::SignalOut::Answer { sdp } => MediaSignalOut::Answer { sdp },
        talk::SignalOut::Replace { offer } => MediaSignalOut::Replace { offer },
    }))
}

/// A signal from the relay as `talk` takes it.
pub fn to_talk(signal: MediaSignalIn) -> talk::SignalIn {
    match signal {
        MediaSignalIn::Answer { sdp } => talk::SignalIn::Answer { sdp },
        MediaSignalIn::Offer { sdp } => talk::SignalIn::Offer { sdp },
    }
}

struct TalkCall(talk::Channel);

impl MediaCall for TalkCall {
    fn signal(&self, signal: MediaSignalIn) {
        self.0.signal(to_talk(signal));
    }

    fn set_muted(&self, muted: bool) {
        self.0.set_muted(muted);
    }

    fn replace(&self) {
        self.0.replace();
    }

    fn set_device(&self, kind: DeviceKind, device: Option<String>) {
        self.0.set_device(kind.to_talk(), device);
    }

    fn leave(self: Box<Self>) {
        // `leave` waits for the channel's thread: not on the runner's.
        let channel = self.0;
        std::thread::spawn(move || channel.leave());
    }
}

impl CallMedia for TalkMedia {
    fn join(
        &self,
        config: MediaConfig,
        sink: MediaSink,
    ) -> Result<Box<dyn MediaCall>, MediaProblem> {
        join_talk(config, sink, None)
    }
}

/// Joins a `talk` channel: on the system's devices, or on `audio` (tests).
pub fn join_talk(
    config: MediaConfig,
    sink: MediaSink,
    audio: Option<Box<dyn talk::AudioIo>>,
) -> Result<Box<dyn MediaCall>, MediaProblem> {
    Ok(Box::new(TalkCall(join_channel(config, sink, audio)?)))
}

/// The `talk` channel itself (tests read its counters).
pub fn join_channel(
    config: MediaConfig,
    sink: MediaSink,
    audio: Option<Box<dyn talk::AudioIo>>,
) -> Result<talk::Channel, MediaProblem> {
    let signals = sink.clone();
    let cfg = talk::ChannelConfig {
        me: config.me,
        keys: talk::ChannelKeys {
            send: config.send,
            receive: config.receive,
        },
        input: config.input,
        output: config.output,
    };
    let on_signal: Box<dyn Fn(talk::SignalOut) + Send + Sync> =
        Box::new(move |s| signals(signal_from_talk(s)));
    let on_event: Box<dyn Fn(talk::Event) + Send + Sync> = Box::new(move |e| {
        if let Some(out) = from_talk(e) {
            sink(out);
        }
    });
    match audio {
        None => talk::Channel::join(cfg, on_signal, on_event),
        Some(audio) => talk::Channel::join_with(cfg, audio, on_signal, on_event),
    }
    .map_err(|e| problem(&e))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A real `talk` channel on test audio (no device): it publishes at
    /// once, takes mute, reports an answer it cannot use, and leaves.
    #[test]
    fn a_talk_channel_publishes_takes_signals_and_leaves() {
        let (tx, rx) = std::sync::mpsc::channel();
        let tx = std::sync::Mutex::new(tx);
        let sink: MediaSink = Arc::new(move |out| {
            let _ = tx.lock().unwrap().send(out);
        });
        let config = MediaConfig {
            me: 0,
            send: [1; 32],
            receive: [2; 32],
            input: None,
            output: None,
        };
        let audio: Box<dyn talk::AudioIo> = Box::new(talk::TestAudio::silence());
        let call = match join_talk(config, sink, Some(audio)) {
            Ok(call) => call,
            // No network route on this computer: the channel cannot bind.
            Err(problem) => {
                assert_eq!(problem, MediaProblem::CannotConnect);
                return;
            }
        };
        let first = rx
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("the offer to publish");
        let MediaOut::Event(MediaEvent::Signal(MediaSignalOut::Publish { offer })) = first else {
            panic!("expected the publish offer, got {first:?}");
        };
        assert!(offer.starts_with("v=0"));
        assert!(!offer.contains("a=candidate"), "no address leaves the app");
        call.set_muted(true);
        // Another microphone that is not there: the default, said.
        call.set_device(DeviceKind::Microphone, Some("not plugged in".into()));
        let notice =
            std::iter::from_fn(|| rx.recv_timeout(std::time::Duration::from_secs(10)).ok())
                .find(|o| matches!(o, MediaOut::Device(_)));
        assert_eq!(
            notice,
            Some(MediaOut::Device(DeviceNotice {
                kind: DeviceKind::Microphone,
                why: DeviceFallback::Missing
            }))
        );
        // A new connection: a new offer, still with no address in it.
        call.replace();
        let replaced =
            std::iter::from_fn(|| rx.recv_timeout(std::time::Duration::from_secs(10)).ok())
                .find_map(|o| match o {
                    MediaOut::Event(MediaEvent::Signal(MediaSignalOut::Replace { offer })) => {
                        Some(offer)
                    }
                    _ => None,
                })
                .expect("the replacement's offer");
        assert!(replaced.starts_with("v=0") && !replaced.contains("a=candidate"));
        assert_ne!(replaced, offer, "a new peer connection");
        call.signal(MediaSignalIn::Answer {
            sdp: "not an answer".into(),
        });
        let failed =
            std::iter::from_fn(|| rx.recv_timeout(std::time::Duration::from_secs(10)).ok())
                .find(|o| matches!(o, MediaOut::Event(MediaEvent::Failed(_))));
        assert_eq!(
            failed,
            Some(MediaOut::Event(MediaEvent::Failed(MediaProblem::Other)))
        );
        call.leave();
        // A failing microphone is told as such when joining.
        let audio: Box<dyn talk::AudioIo> =
            Box::new(talk::TestAudio::failing(talk::ChannelError::NoMicrophone));
        let config = MediaConfig {
            me: 1,
            send: [1; 32],
            receive: [2; 32],
            input: None,
            output: None,
        };
        assert_eq!(
            join_talk(config, Arc::new(|_| {}), Some(audio)).err(),
            Some(MediaProblem::NoMicrophone)
        );
        assert_eq!(
            to_talk(MediaSignalIn::Offer { sdp: "o".into() }),
            talk::SignalIn::Offer { sdp: "o".into() }
        );
    }

    #[test]
    fn talk_events_become_the_calls_inputs() {
        assert_eq!(
            from_talk(talk::Event::State(talk::ChannelState::Connected)),
            Some(MediaOut::Event(MediaEvent::Connected))
        );
        assert_eq!(
            from_talk(talk::Event::State(talk::ChannelState::Closed)),
            None
        );
        assert_eq!(
            from_talk(talk::Event::State(talk::ChannelState::Reconnecting)),
            Some(MediaOut::Event(MediaEvent::Reconnecting))
        );
        assert_eq!(
            from_talk(talk::Event::Device {
                which: talk::Which::Speaker,
                why: talk::Fallback::Lost
            }),
            Some(MediaOut::Device(DeviceNotice {
                kind: DeviceKind::Speaker,
                why: DeviceFallback::Lost
            }))
        );
        assert_eq!(
            from_talk(talk::Event::Device {
                which: talk::Which::Microphone,
                why: talk::Fallback::Missing
            }),
            Some(MediaOut::Device(DeviceNotice {
                kind: DeviceKind::Microphone,
                why: DeviceFallback::Missing
            }))
        );
        assert_eq!(
            signal_from_talk(talk::SignalOut::Replace { offer: "r".into() }),
            MediaOut::Event(MediaEvent::Signal(MediaSignalOut::Replace {
                offer: "r".into()
            }))
        );
        assert_eq!(DeviceKind::Microphone.to_talk(), talk::Which::Microphone);
        assert_eq!(DeviceKind::Speaker.to_talk(), talk::Which::Speaker);
        let listed = CallDevices::from(talk::Devices {
            inputs: vec![talk::Device {
                id: "m".into(),
                name: "Mic".into(),
            }],
            outputs: vec![],
            default_input: Some(talk::Device {
                id: "m".into(),
                name: "Mic".into(),
            }),
            default_output: None,
        });
        assert_eq!(
            serde_json::to_value(&listed).unwrap(),
            serde_json::json!({
                "microphones": [{"id": "m", "name": "Mic"}],
                "speakers": [],
                "defaultMicrophone": {"id": "m", "name": "Mic"},
                "defaultSpeaker": null
            })
        );
        assert_eq!(
            from_talk(talk::Event::Hearing { ok: false }),
            Some(MediaOut::Event(MediaEvent::Hearing(false)))
        );
        assert_eq!(
            from_talk(talk::Event::Level {
                who: talk::Who::Friend,
                level: 0.426,
                speaking: true
            }),
            Some(MediaOut::Level {
                me: false,
                level: 43,
                speaking: true
            })
        );
        assert_eq!(
            from_talk(talk::Event::Level {
                who: talk::Who::Me,
                level: 7.0,
                speaking: false
            }),
            Some(MediaOut::Level {
                me: true,
                level: 100,
                speaking: false
            })
        );
        for (e, p) in [
            (talk::ChannelError::NoMicrophone, MediaProblem::NoMicrophone),
            (talk::ChannelError::NoSpeaker, MediaProblem::NoSpeaker),
            (
                talk::ChannelError::CannotConnect,
                MediaProblem::CannotConnect,
            ),
            (talk::ChannelError::DeviceLost, MediaProblem::Other),
            (
                talk::ChannelError::BadSignal("x".into()),
                MediaProblem::Other,
            ),
            (
                talk::ChannelError::Internal("x".into()),
                MediaProblem::Other,
            ),
        ] {
            assert_eq!(
                from_talk(talk::Event::Error(e)),
                Some(MediaOut::Event(MediaEvent::Failed(p)))
            );
        }
        assert_eq!(
            signal_from_talk(talk::SignalOut::Publish { offer: "o".into() }),
            MediaOut::Event(MediaEvent::Signal(MediaSignalOut::Publish {
                offer: "o".into()
            }))
        );
        assert_eq!(
            signal_from_talk(talk::SignalOut::Answer { sdp: "a".into() }),
            MediaOut::Event(MediaEvent::Signal(MediaSignalOut::Answer {
                sdp: "a".into()
            }))
        );
        let config = MediaConfig {
            me: 1,
            send: [0xAB; 32],
            receive: [0xCD; 32],
            input: Some("pulseaudio:usb-mic".into()),
            output: None,
        };
        let text = format!("{config:?}");
        assert!(!text.contains("171") && !text.contains("205"), "{text}");
        assert!(text.contains("usb-mic"), "{text}");
    }
}

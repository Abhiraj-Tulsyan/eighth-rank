//! The voice channel behind a call, as the runner uses it: [`CallMedia`]
//! opens one, [`MediaCall`] is one. In the app it is the `talk` crate
//! ([`TalkMedia`]); the runner's tests use a fake. Nothing here knows about
//! games: the keys and the signals come from the session and the relay.

use std::sync::Arc;

use super::call::{MediaEvent, MediaProblem, MediaSignalIn, MediaSignalOut};

/// What a voice channel needs to join a call.
#[derive(Clone)]
pub struct MediaConfig {
    /// Our SFrame key id: creator 0, joiner 1.
    pub me: u8,
    pub send: [u8; 32],
    pub receive: [u8; 32],
}

impl std::fmt::Debug for MediaConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MediaConfig")
            .field("me", &self.me)
            .finish_non_exhaustive()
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
}

pub type MediaSink = Arc<dyn Fn(MediaOut) + Send + Sync>;

/// One joined voice channel.
pub trait MediaCall: Send {
    fn signal(&self, signal: MediaSignalIn);
    fn set_muted(&self, muted: bool);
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

/// The real one: the `talk` crate on the system's default microphone and speaker.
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
        talk::Event::State(_) => return None,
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
        input: None,
        output: None,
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
        };
        let text = format!("{config:?}");
        assert!(!text.contains("171") && !text.contains("205"), "{text}");
    }
}

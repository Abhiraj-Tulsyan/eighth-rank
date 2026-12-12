//! A voice call in an online game (docs/voice-channel-plan.md, §4.3): who
//! asked, who agreed, and what goes where, as a state machine without input
//! or output (as `session.rs` is).
//!
//! **Nothing starts without consent.** One player presses Talk; the relay is
//! asked first whether voice is available (`voice-check`), so a refusal ("not
//! available this month") never rings the friend. Then the request goes to
//! the friend in a sealed frame; the friend sees Accept / Decline. Only after
//! the friend's own Accept (or both pressed Talk at once) does either app
//! open its microphone: each joins the voice channel for itself, and the
//! relay subscribes each side to the other only when both have joined. Either
//! side can mute or hang up at any time.
//!
//! - A request stamped more than [`STALE`] before the relay's time now is
//!   ignored, so one resent after a reconnect cannot ring late.
//! - Two requests that cross: the lower call id wins; the other side takes it
//!   as accepted (both pressed Talk, both agreed).
//! - No answer in [`RING_FOR`]: the caller ends it ("No answer.").
//! - Media not up [`CONNECT_WAIT`] after the agreement: "Voice could not
//!   connect from this network."
//! - The relay link dropping, the room ending, or leaving ends the call.
//!
//! The machine knows nothing about audio: the runner turns [`CallOutput::Join`]
//! into a `talk` channel and feeds back its signals and events.

use serde::{Deserialize, Serialize};

use super::keys::call_tag;
use super::message::{CallEndWhy, CallId, CallMessage};
use super::relay::ControlOut;

/// The caller waits this long for an answer.
pub const RING_FOR: u64 = 30_000;
/// The friend's prompt goes away this long after the request came (the
/// caller gives up at [`RING_FOR`]; a little more covers the way there).
pub const RINGING_FOR: u64 = RING_FOR + 5_000;
/// A request stamped longer ago than this (relay time) never rings.
pub const STALE: u64 = 30_000;
/// The relay answers `voice-check` within this, or voice is "not available right now".
pub const CHECK_WAIT: u64 = 10_000;
/// From the agreement to our media being up.
pub const CONNECT_WAIT: u64 = 25_000;

/// What the person pressed (the window's `online_call` command).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum CallAction {
    Talk,
    Accept,
    Decline,
    HangUp,
    Mute,
    Unmute,
    /// Close the last notice.
    Dismiss,
}

/// Whether Talk can be offered.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum CallAvailability {
    /// This app, the friend's and the relay can all do calls.
    Yes,
    /// The friend's app cannot ("Your friend's app is too old for calls.").
    FriendTooOld,
    /// Not now: not in a game, not connected, or the relay cannot.
    No,
}

/// Where the call is, for the window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum CallPhase {
    Idle,
    /// Talk pressed: asking the server.
    Checking,
    /// Our request is out; the friend has not answered.
    Calling,
    /// The friend wants to talk: Accept or Decline.
    Ringing,
    /// Both agreed; the voice connection is being made.
    Connecting,
    InCall,
}

/// The last thing worth telling the person about a call (shown until the
/// next call or dismissed).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum CallNotice {
    /// "Voice is not available this month."
    NotThisMonth,
    /// "Voice is not available right now."
    NotNow,
    /// "Voice could not connect from this network."
    Network,
    /// "Your friend declined."
    Declined,
    /// "No answer."
    NoAnswer,
    /// "You missed a call from your friend."
    Missed,
    /// "Call ended."
    Ended,
    /// "Call ended: your connection to the server dropped."
    Dropped,
    /// "Call ended: calls can last up to the server's limit."
    TooLong,
    /// "Voice was lost. Call again?"
    Lost,
    /// "Your friend's voice could not connect."
    FriendFailed,
    /// "No microphone found."
    NoMicrophone,
    /// "No speaker found."
    NoSpeaker,
}

/// Everything the window shows about the call.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CallView {
    pub available: CallAvailability,
    pub phase: CallPhase,
    pub muted: bool,
    pub friend_muted: bool,
    /// The friend's audio is arriving (only in a call).
    pub hearing: bool,
    pub notice: Option<CallNotice>,
}

/// Why the relay refused (`voice-unavailable`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    Month,
    /// Off, service, busy, or a reason this app does not know.
    NotNow,
}

/// The relay's `voice-*` messages, as the call needs them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VoiceIn {
    Ready { tag: String },
    Answer { tag: String, sdp: String },
    Offer { tag: String, sdp: String },
    Peer { tag: String },
    Unavailable { tag: String, refusal: Refusal },
    Closed { tag: String, why: String },
}

impl VoiceIn {
    fn tag(&self) -> &str {
        match self {
            VoiceIn::Ready { tag }
            | VoiceIn::Answer { tag, .. }
            | VoiceIn::Offer { tag, .. }
            | VoiceIn::Peer { tag }
            | VoiceIn::Unavailable { tag, .. }
            | VoiceIn::Closed { tag, .. } => tag,
        }
    }
}

/// What the voice channel asks the relay to carry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MediaSignalOut {
    Publish { offer: String },
    Answer { sdp: String },
}

/// What the relay said, for the voice channel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MediaSignalIn {
    Answer { sdp: String },
    Offer { sdp: String },
}

/// What went wrong in the voice channel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaProblem {
    NoMicrophone,
    NoSpeaker,
    /// Never connected, or lost (no TURN in milestone 1).
    CannotConnect,
    Other,
}

/// What the voice channel said.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MediaEvent {
    Signal(MediaSignalOut),
    Connected,
    Hearing(bool),
    Failed(MediaProblem),
}

/// The room as the call needs it (the runner reads it from the session).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CallLink {
    /// A game is on (between the start and leaving).
    pub playing: bool,
    /// Our connection to the relay is up and seated.
    pub seated: bool,
    /// The relay said it understands voice.
    pub relay_voice: bool,
    /// The friend's hello came (and whether it said `+calls`).
    pub friend_calls: Option<bool>,
    /// The relay's time now, as estimated (None until a round trip).
    pub relay_now: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CallInput {
    Press(CallAction),
    /// A friend's call message, delivered, with the relay's stamp.
    Peer {
        stamp: u64,
        message: CallMessage,
    },
    Relay(VoiceIn),
    Media(MediaEvent),
    Link(CallLink),
    /// A call message could not be sent (too many waiting): the call stops.
    SendFailed,
    Tick,
    /// The room is over for this app.
    Closed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CallOutput {
    /// A sealed call message to the friend.
    SendPeer(CallMessage),
    /// A `voice-*` message to the relay.
    SendRelay(ControlOut),
    /// Open the microphone and join call `call`'s voice channel.
    Join {
        call: CallId,
    },
    Signal(MediaSignalIn),
    Mute(bool),
    /// Close the voice channel.
    Leave,
    /// Tell the window.
    View(CallView),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Idle,
    Checking {
        call: CallId,
        since: u64,
    },
    Calling {
        call: CallId,
        since: u64,
    },
    Ringing {
        call: CallId,
        since: u64,
    },
    /// Both agreed; `connected` once our media is up, `offered` once the
    /// relay offered the friend's track (the friend joined too).
    Live {
        call: CallId,
        since: u64,
        connected: bool,
        offered: bool,
        muted: bool,
        friend_muted: bool,
        hearing: bool,
    },
}

/// Where call ids come from (the OS in the app; seeded in tests).
pub type CallIds = Box<dyn FnMut() -> CallId + Send>;

/// One room's calls.
pub struct Call {
    state: State,
    link: CallLink,
    notice: Option<CallNotice>,
    shown: Option<CallView>,
    out: Vec<CallOutput>,
    random: CallIds,
}

impl std::fmt::Debug for Call {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Call")
            .field("state", &self.state)
            .field("notice", &self.notice)
            .finish_non_exhaustive()
    }
}

fn os_random() -> CallId {
    let mut call = [0u8; 16];
    getrandom::fill(&mut call).expect("the operating system's random numbers");
    call
}

impl Default for Call {
    fn default() -> Self {
        Call::new(os_random)
    }
}

impl Call {
    /// `random` makes call ids (the OS in the app; fixed or seeded in tests).
    pub fn new(random: impl FnMut() -> CallId + Send + 'static) -> Call {
        Call {
            state: State::Idle,
            link: CallLink::default(),
            notice: None,
            shown: None,
            out: Vec::new(),
            random: Box::new(random),
        }
    }

    pub fn available(&self) -> CallAvailability {
        let l = &self.link;
        if !(l.playing && l.seated && l.relay_voice) {
            return CallAvailability::No;
        }
        match l.friend_calls {
            Some(true) => CallAvailability::Yes,
            Some(false) => CallAvailability::FriendTooOld,
            None => CallAvailability::No,
        }
    }

    pub fn view(&self) -> CallView {
        let (phase, muted, friend_muted, hearing) = match self.state {
            State::Idle => (CallPhase::Idle, false, false, false),
            State::Checking { .. } => (CallPhase::Checking, false, false, false),
            State::Calling { .. } => (CallPhase::Calling, false, false, false),
            State::Ringing { .. } => (CallPhase::Ringing, false, false, false),
            State::Live {
                connected,
                offered,
                muted,
                friend_muted,
                hearing,
                ..
            } => (
                if connected && offered {
                    CallPhase::InCall
                } else {
                    CallPhase::Connecting
                },
                muted,
                friend_muted,
                connected && offered && hearing,
            ),
        };
        CallView {
            available: self.available(),
            phase,
            muted,
            friend_muted,
            hearing,
            notice: self.notice,
        }
    }

    /// The call in progress (asking, ringing or live), if any.
    pub fn current(&self) -> Option<CallId> {
        match self.state {
            State::Idle => None,
            State::Checking { call, .. }
            | State::Calling { call, .. }
            | State::Ringing { call, .. }
            | State::Live { call, .. } => Some(call),
        }
    }

    /// Whether the voice channel is (or should be) open.
    pub fn live(&self) -> bool {
        matches!(self.state, State::Live { .. })
    }

    /// When [`CallInput::Tick`] is due.
    pub fn next_wake(&self) -> Option<u64> {
        match self.state {
            State::Idle => None,
            State::Checking { since, .. } => Some(since + CHECK_WAIT),
            State::Calling { since, .. } => Some(since + RING_FOR),
            State::Ringing { since, .. } => Some(since + RINGING_FOR),
            State::Live {
                since,
                connected,
                offered,
                ..
            } if !(connected && offered) => Some(since + CONNECT_WAIT),
            State::Live { .. } => None,
        }
    }

    /// Handles one input; a press that does not fit the call's state is an
    /// error (for the window), and changes nothing.
    pub fn handle(&mut self, now: u64, input: CallInput) -> Result<Vec<CallOutput>, String> {
        match input {
            CallInput::Press(action) => self.press(now, action)?,
            CallInput::Peer { stamp, message } => self.peer(now, stamp, message),
            CallInput::Relay(v) => self.relay(now, v),
            CallInput::Media(e) => self.media(now, e),
            CallInput::Link(link) => self.on_link(link),
            CallInput::SendFailed => {
                if let Some(call) = self.current() {
                    self.stop(call, Some(CallNotice::NotNow), None);
                }
            }
            CallInput::Tick => self.tick(now),
            CallInput::Closed => {
                self.link = CallLink::default();
                if let Some(call) = self.current() {
                    self.stop(call, None, None);
                }
            }
        }
        Ok(self.finish())
    }

    fn finish(&mut self) -> Vec<CallOutput> {
        let view = self.view();
        if self.shown.as_ref() != Some(&view) {
            self.shown = Some(view.clone());
            self.out.push(CallOutput::View(view));
        }
        std::mem::take(&mut self.out)
    }

    fn press(&mut self, now: u64, action: CallAction) -> Result<(), String> {
        match (action, self.state) {
            (CallAction::Talk, State::Idle) => {
                match self.available() {
                    CallAvailability::Yes => {}
                    CallAvailability::FriendTooOld => {
                        return Err("Your friend's app is too old for calls.".into());
                    }
                    CallAvailability::No => return Err("Voice is not available right now.".into()),
                }
                let call = (self.random)();
                self.notice = None;
                self.state = State::Checking { call, since: now };
                self.out.push(CallOutput::SendRelay(ControlOut::VoiceCheck {
                    call: call_tag(&call),
                }));
            }
            (CallAction::Talk, State::Ringing { .. }) => {
                return self.press(now, CallAction::Accept);
            }
            // Hang up on a call that is ringing here: decline it.
            (CallAction::HangUp, State::Ringing { .. }) => {
                return self.press(now, CallAction::Decline);
            }
            (CallAction::Accept, State::Ringing { call, .. }) => {
                self.out
                    .push(CallOutput::SendPeer(CallMessage::Accept { call }));
                self.go_live(now, call);
            }
            (CallAction::Decline, State::Ringing { call, .. }) => {
                self.out
                    .push(CallOutput::SendPeer(CallMessage::Decline { call }));
                self.state = State::Idle;
            }
            (CallAction::HangUp, State::Checking { .. }) => self.state = State::Idle,
            (CallAction::HangUp, State::Calling { call, .. }) => {
                self.out.push(CallOutput::SendPeer(CallMessage::End {
                    call,
                    why: CallEndWhy::HangUp,
                }));
                self.state = State::Idle;
            }
            (CallAction::HangUp, State::Live { call, .. }) => {
                self.stop(call, Some(CallNotice::Ended), Some(CallEndWhy::HangUp));
            }
            (CallAction::Mute | CallAction::Unmute, State::Live { call, .. }) => {
                let muted = action == CallAction::Mute;
                if let State::Live { muted: m, .. } = &mut self.state
                    && *m != muted
                {
                    *m = muted;
                    self.out.push(CallOutput::Mute(muted));
                    self.out
                        .push(CallOutput::SendPeer(CallMessage::Mute { call, muted }));
                }
            }
            (CallAction::Dismiss, _) => self.notice = None,
            (CallAction::Talk, _) => return Err("A call is already on.".into()),
            (CallAction::Accept | CallAction::Decline, _) => {
                return Err("There is no call to answer.".into());
            }
            (CallAction::HangUp, _) => return Err("There is no call to hang up.".into()),
            (CallAction::Mute | CallAction::Unmute, _) => {
                return Err("There is no call to mute.".into());
            }
        }
        Ok(())
    }

    /// Both agreed to `call`: open our side.
    fn go_live(&mut self, now: u64, call: CallId) {
        self.notice = None;
        self.state = State::Live {
            call,
            since: now,
            connected: false,
            offered: false,
            muted: false,
            friend_muted: false,
            hearing: false,
        };
        self.out.push(CallOutput::Join { call });
    }

    /// Ends `call` here: the channel closes, the relay and (with `tell`) the
    /// friend are told.
    fn stop(&mut self, call: CallId, notice: Option<CallNotice>, tell: Option<CallEndWhy>) {
        if let Some(why) = tell {
            self.out
                .push(CallOutput::SendPeer(CallMessage::End { call, why }));
        }
        if self.live() {
            self.out.push(CallOutput::Leave);
            self.out.push(CallOutput::SendRelay(ControlOut::VoiceClose {
                call: call_tag(&call),
            }));
        }
        self.state = State::Idle;
        if notice.is_some() {
            self.notice = notice;
        }
    }

    fn peer(&mut self, now: u64, stamp: u64, message: CallMessage) {
        let current = self.current();
        let ours = current == Some(message.call());
        match message {
            CallMessage::Request { call } => {
                let stale = self
                    .link
                    .relay_now
                    .is_some_and(|t| t.saturating_sub(stamp) > STALE);
                if stale || self.available() == CallAvailability::No {
                    return;
                }
                match self.state {
                    State::Idle | State::Ringing { .. } => {
                        self.notice = None;
                        self.state = State::Ringing { call, since: now };
                    }
                    // Both pressed Talk: the lower id wins, and both agreed.
                    State::Calling { call: mine, .. } | State::Checking { call: mine, .. }
                        if call < mine =>
                    {
                        self.out
                            .push(CallOutput::SendPeer(CallMessage::Accept { call }));
                        self.go_live(now, call);
                    }
                    _ => {}
                }
            }
            CallMessage::Accept { call } if ours => {
                if let State::Calling { .. } = self.state {
                    self.go_live(now, call);
                }
            }
            // An answer to a call this app no longer has (it ended it, or
            // restarted since): the friend must not wait in it alone.
            CallMessage::Accept { call } => {
                self.out.push(CallOutput::SendPeer(CallMessage::End {
                    call,
                    why: CallEndWhy::HangUp,
                }));
            }
            CallMessage::Decline { .. } if ours => {
                if let State::Calling { .. } = self.state {
                    self.state = State::Idle;
                    self.notice = Some(CallNotice::Declined);
                }
            }
            CallMessage::End { call, why } if ours => {
                let notice = match (self.state, why) {
                    (State::Ringing { .. }, _) => CallNotice::Missed,
                    (_, CallEndWhy::Failed) => CallNotice::FriendFailed,
                    _ => CallNotice::Ended,
                };
                self.stop(call, Some(notice), None);
            }
            CallMessage::Mute { muted, .. } if ours => {
                if let State::Live { friend_muted, .. } = &mut self.state {
                    *friend_muted = muted;
                }
            }
            // About another call (an old one, or one that lost a crossing).
            _ => {}
        }
    }

    fn relay(&mut self, now: u64, v: VoiceIn) {
        let Some(call) = self.current() else {
            return;
        };
        if v.tag() != call_tag(&call) {
            return;
        }
        match (v, self.state) {
            (VoiceIn::Ready { .. }, State::Checking { call, .. }) => {
                self.state = State::Calling { call, since: now };
                self.out
                    .push(CallOutput::SendPeer(CallMessage::Request { call }));
            }
            (VoiceIn::Unavailable { refusal, .. }, State::Checking { .. }) => {
                self.state = State::Idle;
                self.notice = Some(refusal_notice(refusal));
            }
            (VoiceIn::Unavailable { refusal, .. }, State::Live { call, .. }) => {
                self.stop(
                    call,
                    Some(refusal_notice(refusal)),
                    Some(CallEndWhy::Failed),
                );
            }
            (VoiceIn::Answer { sdp, .. }, State::Live { .. }) => {
                self.out
                    .push(CallOutput::Signal(MediaSignalIn::Answer { sdp }));
            }
            (VoiceIn::Offer { sdp, .. }, State::Live { .. }) => {
                if let State::Live { offered, .. } = &mut self.state {
                    *offered = true;
                }
                self.out
                    .push(CallOutput::Signal(MediaSignalIn::Offer { sdp }));
            }
            (VoiceIn::Closed { why, .. }, State::Live { call, .. }) => {
                let notice = match why.as_str() {
                    "max-length" => CallNotice::TooLong,
                    _ => CallNotice::Ended,
                };
                self.stop(call, Some(notice), None);
            }
            _ => {}
        }
    }

    fn media(&mut self, _now: u64, e: MediaEvent) {
        let State::Live {
            call, connected, ..
        } = self.state
        else {
            return;
        };
        let tag = call_tag(&call);
        match e {
            MediaEvent::Signal(MediaSignalOut::Publish { offer }) => {
                self.out.push(CallOutput::SendRelay(ControlOut::VoiceOpen {
                    call: tag,
                    sdp: offer,
                }));
            }
            MediaEvent::Signal(MediaSignalOut::Answer { sdp }) => {
                self.out
                    .push(CallOutput::SendRelay(ControlOut::VoiceAnswer {
                        call: tag,
                        sdp,
                    }));
            }
            MediaEvent::Connected => {
                if let State::Live { connected, .. } = &mut self.state {
                    *connected = true;
                }
            }
            MediaEvent::Hearing(ok) => {
                if let State::Live { hearing, .. } = &mut self.state {
                    *hearing = ok;
                }
            }
            MediaEvent::Failed(problem) => {
                let notice = match problem {
                    MediaProblem::NoMicrophone => CallNotice::NoMicrophone,
                    MediaProblem::NoSpeaker => CallNotice::NoSpeaker,
                    MediaProblem::CannotConnect if connected => CallNotice::Lost,
                    MediaProblem::CannotConnect => CallNotice::Network,
                    MediaProblem::Other if connected => CallNotice::Lost,
                    MediaProblem::Other => CallNotice::NotNow,
                };
                self.stop(call, Some(notice), Some(CallEndWhy::Failed));
            }
        }
    }

    fn on_link(&mut self, link: CallLink) {
        let was_seated = self.link.seated;
        self.link = link;
        let Some(call) = self.current() else {
            return;
        };
        if !link.playing {
            self.stop(call, None, None);
        } else if was_seated && !link.seated {
            // The relay ends the call when our connection drops (contract
            // §11.3, 6): end it here too, and tell the friend when back (a
            // ring we started stops ringing there; one ringing here just goes).
            let (tell, notice) = match self.state {
                State::Ringing { .. } => (None, None),
                State::Checking { .. } => (None, Some(CallNotice::Dropped)),
                State::Calling { .. } => (Some(CallEndWhy::HangUp), Some(CallNotice::Dropped)),
                _ => (Some(CallEndWhy::Failed), Some(CallNotice::Dropped)),
            };
            self.stop(call, notice, tell);
        }
    }

    fn tick(&mut self, now: u64) {
        let due = self.next_wake().is_some_and(|t| t <= now);
        if !due {
            return;
        }
        match self.state {
            State::Idle => {}
            State::Checking { .. } => {
                self.state = State::Idle;
                self.notice = Some(CallNotice::NotNow);
            }
            State::Calling { call, .. } => {
                self.out.push(CallOutput::SendPeer(CallMessage::End {
                    call,
                    why: CallEndWhy::NoAnswer,
                }));
                self.state = State::Idle;
                self.notice = Some(CallNotice::NoAnswer);
            }
            State::Ringing { .. } => {
                self.state = State::Idle;
                self.notice = Some(CallNotice::Missed);
            }
            // Up here, but the friend's side never joined.
            State::Live {
                call,
                connected: true,
                ..
            } => {
                self.stop(
                    call,
                    Some(CallNotice::FriendFailed),
                    Some(CallEndWhy::Failed),
                );
            }
            State::Live { call, .. } => {
                self.stop(call, Some(CallNotice::Network), Some(CallEndWhy::Failed));
            }
        }
    }
}

fn refusal_notice(refusal: Refusal) -> CallNotice {
    match refusal {
        Refusal::Month => CallNotice::NotThisMonth,
        Refusal::NotNow => CallNotice::NotNow,
    }
}

/// The relay's `voice-*` message as the call takes it; None for others.
pub fn voice_in(control: &super::relay::ControlIn) -> Option<VoiceIn> {
    use super::relay::ControlIn as C;
    Some(match control {
        C::VoiceReady { call } => VoiceIn::Ready { tag: call.clone() },
        C::VoiceAnswer { call, sdp } => VoiceIn::Answer {
            tag: call.clone(),
            sdp: sdp.clone(),
        },
        C::VoiceOffer { call, sdp } => VoiceIn::Offer {
            tag: call.clone(),
            sdp: sdp.clone(),
        },
        C::VoicePeer { call, .. } => VoiceIn::Peer { tag: call.clone() },
        C::VoiceUnavailable { call, reason } => VoiceIn::Unavailable {
            tag: call.clone(),
            refusal: if reason == "month" {
                Refusal::Month
            } else {
                Refusal::NotNow
            },
        },
        C::VoiceClosed { call, why } => VoiceIn::Closed {
            tag: call.clone(),
            why: why.clone(),
        },
        _ => return None,
    })
}

#[cfg(test)]
#[path = "call_tests.rs"]
mod tests;

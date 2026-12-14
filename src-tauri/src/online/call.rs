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
//! side can hang up at any time.
//!
//! **Voice on / Voice off** (owner, 2026-12-14): each side has a switch only it
//! controls. Off, the call is silent both ways but stays connected: this side
//! sends silence and plays nothing of the friend at once, and tells the friend
//! ([`CallMessage::Pause`]), whose app goes silent too and shows "On hold".
//! Sound flows only while both sides are on; only the side that turned its
//! voice off can turn it on again (no new Accept). The app lets one call at a
//! time hold its voice ([`Call::voice_hold`], the manager's rule).
//!
//! - A request stamped more than [`STALE`] before the relay's time now is
//!   ignored, so one resent after a reconnect cannot ring late.
//! - Two requests that cross: the lower call id wins; the other side takes it
//!   as accepted (both pressed Talk, both agreed).
//! - No answer in [`RING_FOR`]: the caller ends it ("No answer.").
//! - Media not up [`CONNECT_WAIT`] after the agreement: "Voice could not
//!   connect: this network may block calls" (the friend: "Your friend's
//!   network blocked the call."). A call that never connected is never
//!   reconnected.
//! - **Reconnecting** (§4.6): media that was up and is lost (Wi-Fi to a
//!   hotspot, sleep) shows "Reconnecting voice…"; the side that lost it makes
//!   a new session (`voice-replace`) after [`RECONNECT_FIRST`], then after
//!   each of [`RECONNECT_WAITS`] (the last one again), and gives up at
//!   [`RECONNECT_FOR`]: "Voice was lost." on both sides. The consent of the
//!   call stands: nobody accepts again.
//! - The friend's voice not arriving (a paused app still sends a little), for
//!   [`NOT_ARRIVING`]: "Your friend's voice is not arriving", and the
//!   friend's side is asked to make a new session ([`CallMessage::Reconnect`]).
//! - The relay link dropping (the game resumes it) does not end a call: the
//!   media does not go through the relay. `voice-*` messages wait for the
//!   resume. A request still ringing goes on ringing (its messages are resent).
//! - The room ending, or leaving, ends the call.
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
/// Voice lost: the first new session is made this long after…
pub const RECONNECT_FIRST: u64 = 2_000;
/// …and the next ones after these waits (the last one repeats).
pub const RECONNECT_WAITS: [u64; 3] = [4_000, 8_000, 16_000];
/// Reconnecting gives up this long after the loss: "Voice was lost."
pub const RECONNECT_FOR: u64 = 60_000;
/// The friend's voice not arriving this long: said (unless the call is paused), and the
/// friend's side is asked to connect again…
pub const NOT_ARRIVING: u64 = 10_000;
/// …again this long after, at most [`MAX_ASKS`] times while it lasts.
pub const ASK_AGAIN: u64 = 20_000;
pub const MAX_ASKS: u8 = 3;
/// `voice-*` messages kept while the relay link is down (sent on its return).
const MAX_WAITING: usize = 8;

/// What the person pressed (the window's `online_call` command).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum CallAction {
    Talk,
    Accept,
    Decline,
    HangUp,
    /// This side's voice off: silent both ways, the call stays.
    VoiceOff,
    /// This side's voice on again.
    VoiceOn,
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
    /// The voice connection was lost: a new one is being made (no new Accept).
    Reconnecting,
}

/// The last thing worth telling the person about a call (shown until the
/// next call or dismissed).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum CallNotice {
    /// "Voice hours are finished for this month. …" (with Support 8th Rank)
    NotThisMonth,
    /// "Voice is not available right now."
    NotNow,
    /// "Voice could not connect: this network may block calls (…). The game goes on."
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
    /// "Your friend's network blocked the call. The game goes on."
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
    /// This side turned its voice off: "You paused this call".
    pub paused: bool,
    /// The friend turned theirs off: "On hold: your friend paused this call".
    pub friend_paused: bool,
    /// The friend's audio is arriving (only in a call).
    pub hearing: bool,
    /// In a call, nobody paused, and nothing of the friend's voice
    /// for [`NOT_ARRIVING`]: "Your friend's voice is not arriving".
    pub not_arriving: bool,
    pub notice: Option<CallNotice>,
}

/// What a call holds of the app's one voice (the manager lets one call at a
/// time hold it).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum VoiceHold {
    None = 0,
    /// Our Talk is being asked or rings at the friend.
    Calling = 1,
    /// A call with our voice on (whether the friend paused or not).
    On = 2,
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
    Publish {
        offer: String,
    },
    Answer {
        sdp: String,
    },
    /// A new session's offer, after [`CallOutput::Replace`].
    Replace {
        offer: String,
    },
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
    /// Up (the first time, or again after a loss).
    Connected,
    /// It was up and is lost: waiting for [`CallOutput::Replace`].
    Reconnecting,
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
    /// The relay says the friend's app is connected (meaningful while we are seated).
    pub friend_here: bool,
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
    /// Silent both ways (either side paused): the microphone sends silence
    /// and the friend's voice is not played; or both back.
    Silent(bool),
    /// The voice connection was lost: make a new one (a new session's offer
    /// comes back as [`MediaSignalOut::Replace`]).
    Replace,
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
        paused: bool,
        friend_paused: bool,
        hearing: bool,
        /// Our media was lost and is being replaced.
        lost: Option<Lost>,
        /// Since when the friend's voice has not been arriving (in a call nobody paused).
        silent_since: Option<u64>,
        not_arriving: bool,
        /// Asks to the friend to connect again, and when the next may go.
        asks: u8,
        next_ask: u64,
        /// Since when the relay has said the friend's app is away (its
        /// window closed, its computer off): after [`RECONNECT_FOR`] the
        /// call is lost.
        away_since: Option<u64>,
    },
}

/// A lost voice connection being replaced.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Lost {
    since: u64,
    /// New sessions asked for so far.
    attempts: u8,
    /// When the next one is due.
    next: u64,
}

/// The wait after attempt `n` (1, 2, …).
fn wait_after(attempts: u8) -> u64 {
    let i = usize::from(attempts.max(1) - 1).min(RECONNECT_WAITS.len() - 1);
    RECONNECT_WAITS[i]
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
    /// `voice-*` messages waiting for the relay link to come back.
    waiting: Vec<ControlOut>,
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
            waiting: Vec::new(),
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
        let (phase, paused, friend_paused, hearing, not_arriving) = match self.state {
            State::Idle => (CallPhase::Idle, false, false, false, false),
            State::Checking { .. } => (CallPhase::Checking, false, false, false, false),
            State::Calling { .. } => (CallPhase::Calling, false, false, false, false),
            State::Ringing { .. } => (CallPhase::Ringing, false, false, false, false),
            State::Live {
                connected,
                offered,
                paused,
                friend_paused,
                hearing,
                lost,
                not_arriving,
                ..
            } => {
                let phase = if lost.is_some() {
                    CallPhase::Reconnecting
                } else if connected && offered {
                    CallPhase::InCall
                } else {
                    CallPhase::Connecting
                };
                let in_call = phase == CallPhase::InCall;
                (
                    phase,
                    paused,
                    friend_paused,
                    in_call && hearing,
                    // A paused call shows that, not "not arriving".
                    in_call && not_arriving && !paused && !friend_paused,
                )
            }
        };
        CallView {
            available: self.available(),
            phase,
            paused,
            friend_paused,
            hearing,
            not_arriving,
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

    /// What this call holds of the app's one voice: our Talk being asked or
    /// ringing at the friend, or a call with our voice on (paused by the
    /// friend or not). A call ringing here holds nothing: Accept takes it.
    pub fn voice_hold(&self) -> VoiceHold {
        match self.state {
            State::Checking { .. } | State::Calling { .. } => VoiceHold::Calling,
            State::Live { paused: false, .. } => VoiceHold::On,
            State::Live { paused: true, .. } | State::Idle | State::Ringing { .. } => {
                VoiceHold::None
            }
        }
    }

    /// Silent both ways: a call where either side turned its voice off.
    fn silent(&self) -> bool {
        matches!(self.state, State::Live { paused, friend_paused, .. } if paused || friend_paused)
    }

    /// Changes this side's or the friend's switch; the channel follows when
    /// the call turns silent or sounds again.
    fn set_paused(&mut self, ours: bool, to: bool) {
        let was = self.silent();
        if let State::Live {
            paused,
            friend_paused,
            ..
        } = &mut self.state
        {
            *(if ours { paused } else { friend_paused }) = to;
        }
        let now = self.silent();
        if now != was {
            self.out.push(CallOutput::Silent(now));
        }
    }

    /// When [`CallInput::Tick`] is due.
    pub fn next_wake(&self) -> Option<u64> {
        let base = self.next_wake_of_state();
        match self.state {
            State::Live {
                away_since: Some(t),
                ..
            } => Some(base.map_or(t + RECONNECT_FOR, |b| b.min(t + RECONNECT_FOR))),
            _ => base,
        }
    }

    fn next_wake_of_state(&self) -> Option<u64> {
        match self.state {
            State::Idle => None,
            State::Checking { since, .. } => Some(since + CHECK_WAIT),
            State::Calling { since, .. } => Some(since + RING_FOR),
            State::Ringing { since, .. } => Some(since + RINGING_FOR),
            State::Live { lost: Some(l), .. } => {
                let give_up = l.since + RECONNECT_FOR;
                // The next attempt only once the relay can carry it.
                Some(if self.link.seated {
                    l.next.min(give_up)
                } else {
                    give_up
                })
            }
            State::Live {
                since,
                connected,
                offered,
                ..
            } if !(connected && offered) => Some(since + CONNECT_WAIT),
            State::Live {
                silent_since: Some(t),
                not_arriving,
                asks,
                next_ask,
                ..
            } => {
                if !not_arriving {
                    Some(t + NOT_ARRIVING)
                } else if asks < MAX_ASKS {
                    Some(next_ask)
                } else {
                    None
                }
            }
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
            CallInput::Link(link) => self.on_link(now, link),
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
                self.waiting.clear();
            }
        }
        self.watch_hearing(now);
        Ok(self.finish())
    }

    /// In a call where the friend should be heard but is not: since when.
    /// (A paused app still sends a small update about every 400 ms, so the
    /// friend's track is "arriving" while either side has paused too: nothing
    /// arriving then is a fault as well, found before the call goes on.)
    /// Heard again: forgotten.
    fn watch_hearing(&mut self, now: u64) {
        if let State::Live {
            connected,
            offered,
            hearing,
            lost,
            silent_since,
            not_arriving,
            asks,
            ..
        } = &mut self.state
        {
            if *connected && *offered && lost.is_none() && !*hearing {
                silent_since.get_or_insert(now);
            } else {
                *silent_since = None;
                *not_arriving = false;
                if *hearing {
                    *asks = 0;
                }
            }
        }
    }

    /// A `voice-*` message to the relay: now, or once the link is back.
    fn relay_out(&mut self, control: ControlOut) {
        if self.link.seated {
            self.out.push(CallOutput::SendRelay(control));
        } else {
            if self.waiting.len() >= MAX_WAITING {
                self.waiting.remove(0);
            }
            self.waiting.push(control);
        }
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
                self.relay_out(ControlOut::VoiceCheck {
                    call: call_tag(&call),
                });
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
            (CallAction::VoiceOff | CallAction::VoiceOn, State::Live { call, paused, .. }) => {
                let off = action == CallAction::VoiceOff;
                if paused != off {
                    self.set_paused(true, off);
                    self.out.push(CallOutput::SendPeer(CallMessage::Pause {
                        call,
                        paused: off,
                    }));
                }
            }
            (CallAction::Dismiss, _) => self.notice = None,
            (CallAction::Talk, _) => return Err("A call is already on.".into()),
            (CallAction::Accept | CallAction::Decline, _) => {
                return Err("There is no call to answer.".into());
            }
            (CallAction::HangUp, _) => return Err("There is no call to hang up.".into()),
            (CallAction::VoiceOff | CallAction::VoiceOn, _) => {
                return Err("There is no call to turn on or off.".into());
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
            paused: false,
            friend_paused: false,
            hearing: false,
            lost: None,
            silent_since: None,
            not_arriving: false,
            asks: 0,
            next_ask: 0,
            away_since: None,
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
            self.relay_out(ControlOut::VoiceClose {
                call: call_tag(&call),
            });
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
                    (_, CallEndWhy::Lost) => CallNotice::Lost,
                    _ => CallNotice::Ended,
                };
                self.stop(call, Some(notice), None);
            }
            // The friend does not hear us: a new session, as after a loss
            // of our own (unless one is being made already).
            CallMessage::Reconnect { .. } if ours => {
                if let State::Live {
                    connected: true,
                    lost: None,
                    ..
                } = self.state
                {
                    self.lose(now);
                    if let State::Live { lost: Some(l), .. } = &mut self.state {
                        l.next = now;
                    }
                    self.replace_if_due(now);
                }
            }
            // A call this app no longer has: the friend must not wait in it.
            CallMessage::Reconnect { call } => {
                self.out.push(CallOutput::SendPeer(CallMessage::End {
                    call,
                    why: CallEndWhy::HangUp,
                }));
            }
            CallMessage::Pause { paused, .. } if ours => self.set_paused(false, paused),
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

    fn media(&mut self, now: u64, e: MediaEvent) {
        let State::Live {
            call, connected, ..
        } = self.state
        else {
            return;
        };
        let tag = call_tag(&call);
        match e {
            MediaEvent::Signal(MediaSignalOut::Publish { offer }) => {
                self.relay_out(ControlOut::VoiceOpen {
                    call: tag,
                    sdp: offer,
                });
            }
            MediaEvent::Signal(MediaSignalOut::Replace { offer }) => {
                self.relay_out(ControlOut::VoiceReplace {
                    call: tag,
                    sdp: offer,
                });
            }
            MediaEvent::Signal(MediaSignalOut::Answer { sdp }) => {
                self.relay_out(ControlOut::VoiceAnswer { call: tag, sdp });
            }
            MediaEvent::Connected => {
                if let State::Live {
                    connected, lost, ..
                } = &mut self.state
                {
                    *connected = true;
                    *lost = None;
                }
            }
            MediaEvent::Reconnecting if connected => self.lose(now),
            MediaEvent::Reconnecting => {}
            MediaEvent::Hearing(ok) => {
                if let State::Live { hearing, .. } = &mut self.state {
                    *hearing = ok;
                }
            }
            // Trouble on a connection that was up (a signal it could not
            // use…): a new one, as after a loss; the give-up time decides.
            MediaEvent::Failed(MediaProblem::Other | MediaProblem::CannotConnect) if connected => {
                self.lose(now);
            }
            MediaEvent::Failed(problem) => {
                // The friend hears "Call ended." for a device of ours (not
                // "your friend's network blocked the call").
                let (notice, why) = match problem {
                    MediaProblem::NoMicrophone => (CallNotice::NoMicrophone, CallEndWhy::HangUp),
                    MediaProblem::NoSpeaker => (CallNotice::NoSpeaker, CallEndWhy::HangUp),
                    MediaProblem::CannotConnect => (CallNotice::Network, CallEndWhy::Failed),
                    MediaProblem::Other => (CallNotice::NotNow, CallEndWhy::Failed),
                };
                self.stop(call, Some(notice), Some(why));
            }
        }
    }

    /// Our media was up and is lost: reconnecting starts (once).
    fn lose(&mut self, now: u64) {
        if let State::Live {
            lost: lost @ None,
            hearing,
            ..
        } = &mut self.state
        {
            *lost = Some(Lost {
                since: now,
                attempts: 0,
                next: now + RECONNECT_FIRST,
            });
            *hearing = false;
        }
    }

    /// A new session, if one is due and the relay can carry its offer.
    fn replace_if_due(&mut self, now: u64) {
        if !self.link.seated {
            return;
        }
        if let State::Live { lost: Some(l), .. } = &mut self.state
            && now >= l.next
        {
            l.attempts = l.attempts.saturating_add(1);
            l.next = now + wait_after(l.attempts);
            self.out.push(CallOutput::Replace);
        }
    }

    fn on_link(&mut self, now: u64, link: CallLink) {
        let was_seated = self.link.seated;
        self.link = link;
        if let State::Live { away_since, .. } = &mut self.state {
            if link.seated && !link.friend_here {
                away_since.get_or_insert(now);
            } else if link.friend_here {
                *away_since = None;
            }
        }
        if link.seated && !was_seated {
            // Back: what waited goes now (in order).
            for control in std::mem::take(&mut self.waiting) {
                self.out.push(CallOutput::SendRelay(control));
            }
        }
        let Some(call) = self.current() else {
            return;
        };
        if !link.playing {
            self.stop(call, None, None);
        } else if was_seated && !link.seated {
            // The game resumes the relay link by itself. A call goes on: its
            // media does not use the relay (its `voice-*` messages wait); a
            // ring goes on (its messages are resent; it times out as ever).
            // Only a check the relay has not answered is lost with it.
            if let State::Checking { .. } = self.state {
                self.stop(call, Some(CallNotice::Dropped), None);
            }
        }
    }

    fn tick(&mut self, now: u64) {
        // Reconnecting: a new session when due (and the relay link is up).
        if let State::Live { lost: Some(_), .. } = self.state {
            self.replace_if_due(now);
        }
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
            // The friend's app has been away for a minute (closed, off).
            State::Live {
                call,
                away_since: Some(t),
                ..
            } if now >= t + RECONNECT_FOR => {
                self.stop(call, Some(CallNotice::Lost), Some(CallEndWhy::Lost));
            }
            State::Live {
                call,
                lost: Some(l),
                ..
            } => {
                if now >= l.since + RECONNECT_FOR {
                    self.stop(call, Some(CallNotice::Lost), Some(CallEndWhy::Lost));
                }
            }
            // Up here, but the friend's side never joined.
            State::Live {
                call,
                connected: true,
                offered: false,
                ..
            } => {
                self.stop(
                    call,
                    Some(CallNotice::FriendFailed),
                    Some(CallEndWhy::Failed),
                );
            }
            State::Live {
                call,
                connected: false,
                ..
            } => {
                self.stop(call, Some(CallNotice::Network), Some(CallEndWhy::Failed));
            }
            // In a call, the friend's voice not arriving.
            State::Live {
                call,
                silent_since: Some(t),
                ..
            } => {
                if let State::Live {
                    not_arriving,
                    asks,
                    next_ask,
                    ..
                } = &mut self.state
                {
                    if now >= t + NOT_ARRIVING {
                        *not_arriving = true;
                    }
                    if *not_arriving && *asks < MAX_ASKS && now >= *next_ask {
                        *asks += 1;
                        *next_ask = now + ASK_AGAIN;
                        self.out
                            .push(CallOutput::SendPeer(CallMessage::Reconnect { call }));
                    }
                }
            }
            State::Live { .. } => {}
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

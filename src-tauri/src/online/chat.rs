//! Chat in an online game asks first (owner, 2026-12-12): who invited, who
//! agreed, and whether the friend's lines are shown, as a state machine
//! without input or output (as `call.rs` is for calls, and with the same
//! rules).
//!
//! **Nothing is shown without consent.** One player presses Invite to chat;
//! the friend sees "Your friend wants to chat." with Accept and Decline. Only
//! once both agreed (the friend's Accept, or both invited at once) is chat
//! open: lines can be sent, and the friend's lines are shown. Either side can
//! end it for both at any time (End chat), and invite again later.
//!
//! - An invitation stamped more than [`STALE`] before the relay's time now is
//!   ignored, so one resent after a reconnect cannot pop up late.
//! - Two invitations that cross: the lower chat id wins; the other side takes
//!   it as accepted (both invited, both agreed), as calls do.
//! - No answer in [`ASK_FOR`]: the inviter takes it back ("No answer.").
//! - A friend whose `hello` does not say it asks first (0.6.0) cannot take an
//!   invitation: chat is open without asking, as it was, and no invitation is
//!   ever sent to it ([`ChatAvailability::FriendOld`]).
//! - The room ending (leaving, the friend leaving) closes chat silently. A
//!   reconnect does not: chat messages wait and are resent like moves. The
//!   state is kept in the session file, so a restarted app is still in the
//!   same chat as its friend.
//!
//! The session (`session.rs`) feeds this machine the friend's chat signals in
//! the order they were sent, and asks [`Chat::lines_open`] for each of the
//! friend's chat lines as it is delivered: a line that comes while chat is
//! not open is dropped there (its words never reach the window).

use serde::{Deserialize, Serialize};

use super::message::{ChatId, ChatSignal};

/// The inviter waits this long for an answer.
pub const ASK_FOR: u64 = 30_000;
/// The friend's prompt goes away this long after the invitation came (the
/// inviter gives up at [`ASK_FOR`]; a little more covers the way there).
pub const ASKED_FOR: u64 = ASK_FOR + 5_000;
/// An invitation stamped longer ago than this (relay time) never pops up.
pub const STALE: u64 = 30_000;

/// What the person pressed (the window's `online_chat` command).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum ChatAction {
    Invite,
    Accept,
    Decline,
    /// Take back our invitation.
    Cancel,
    /// End the open chat for both.
    End,
    /// Close the last notice.
    Dismiss,
}

/// Whether chat can ask, or is open without asking.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum ChatAvailability {
    /// Both apps ask first: Invite to chat.
    Yes,
    /// The friend's app is older (0.6.0): chat is open without asking.
    FriendOld,
    /// Not now: not in a game (before it starts, or after the room ended).
    No,
}

/// Where chat is, for the window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum ChatPhase {
    Idle,
    /// Our invitation is out; the friend has not answered.
    Inviting,
    /// The friend wants to chat: Accept or Decline.
    Invited,
    /// Both agreed (or the friend's app is older): lines go both ways.
    Open,
}

/// The last thing worth telling the person about chat (shown until the next
/// invitation or dismissed).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum ChatNotice {
    /// "Your friend declined."
    Declined,
    /// "No answer."
    NoAnswer,
    /// "You missed an invitation to chat."
    Missed,
    /// "Chat ended."
    Ended,
}

/// Everything the window shows about chat's consent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatView {
    pub available: ChatAvailability,
    pub phase: ChatPhase,
    pub notice: Option<ChatNotice>,
}

/// The room as chat needs it (the session reads it from itself).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ChatLink {
    /// A game is on (between the start and leaving).
    pub playing: bool,
    /// The friend's hello came, and whether it said its chat asks first.
    pub friend_asks: Option<bool>,
    /// The relay's time now, as estimated (None until a round trip).
    pub relay_now: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChatInput {
    Press(ChatAction),
    /// A friend's chat signal, delivered in order, with the relay's stamp.
    Peer {
        stamp: u64,
        signal: ChatSignal,
    },
    Link(ChatLink),
    /// The signal just asked for could not be sent (too many waiting).
    SendFailed,
    Tick,
}

/// A chat signal to seal and send to the friend.
pub type ChatOutput = ChatSignal;

/// Where chat stands. Kept in the session file (no words are in it).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "state", deny_unknown_fields)]
pub enum ChatState {
    Idle,
    Inviting {
        #[serde(with = "id_hex")]
        chat: ChatId,
        since: u64,
    },
    Invited {
        #[serde(with = "id_hex")]
        chat: ChatId,
        since: u64,
    },
    Open {
        #[serde(with = "id_hex")]
        chat: ChatId,
    },
}

/// A chat id as 32 hex digits in the session file.
mod id_hex {
    use serde::{Deserializer, Serializer};

    use super::super::log::hex_bytes;

    pub fn serialize<S: Serializer>(id: &[u8; 16], s: S) -> Result<S::Ok, S::Error> {
        hex_bytes::serialize(id, s)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<[u8; 16], D::Error> {
        hex_bytes::deserialize(d)?
            .try_into()
            .map_err(|_| serde::de::Error::custom("a chat id is 16 bytes"))
    }
}

/// Where chat ids come from (the OS in the app; seeded in tests).
pub type ChatIds = Box<dyn FnMut() -> ChatId + Send>;

/// One room's chat consent.
pub struct Chat {
    state: ChatState,
    link: ChatLink,
    notice: Option<ChatNotice>,
    out: Vec<ChatOutput>,
    random: ChatIds,
    /// Every chat this app was open in since it started (tests read it).
    opened: Vec<ChatId>,
}

impl std::fmt::Debug for Chat {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Chat")
            .field("state", &self.state)
            .field("notice", &self.notice)
            .finish_non_exhaustive()
    }
}

fn os_random() -> ChatId {
    let mut chat = [0u8; 16];
    getrandom::fill(&mut chat).expect("the operating system's random numbers");
    chat
}

impl Default for Chat {
    fn default() -> Self {
        Chat::new(os_random)
    }
}

impl Chat {
    /// `random` makes chat ids (the OS in the app; fixed or seeded in tests).
    pub fn new(random: impl FnMut() -> ChatId + Send + 'static) -> Chat {
        Chat {
            state: ChatState::Idle,
            link: ChatLink::default(),
            notice: None,
            out: Vec::new(),
            random: Box::new(random),
            opened: Vec::new(),
        }
    }

    /// Back where a saved session left it (the link comes with the next input).
    pub fn restored(&mut self, state: ChatState) {
        self.state = state;
        if let ChatState::Open { chat } = state {
            self.opened.push(chat);
        }
    }

    /// Where chat stands, for the session file.
    pub fn state(&self) -> ChatState {
        self.state
    }

    pub fn available(&self) -> ChatAvailability {
        match (self.link.playing, self.link.friend_asks) {
            (true, Some(true)) => ChatAvailability::Yes,
            (true, Some(false)) => ChatAvailability::FriendOld,
            _ => ChatAvailability::No,
        }
    }

    /// Whether lines go both ways now: open by consent, or with an older
    /// friend's app (open without asking). The friend's lines that arrive
    /// otherwise are dropped, and the window cannot send.
    pub fn lines_open(&self) -> bool {
        match self.available() {
            ChatAvailability::FriendOld => true,
            ChatAvailability::Yes => matches!(self.state, ChatState::Open { .. }),
            ChatAvailability::No => false,
        }
    }

    pub fn view(&self) -> ChatView {
        let available = self.available();
        let phase = match (available, self.state) {
            (ChatAvailability::FriendOld, _) => ChatPhase::Open,
            (ChatAvailability::No, _) | (_, ChatState::Idle) => ChatPhase::Idle,
            (_, ChatState::Inviting { .. }) => ChatPhase::Inviting,
            (_, ChatState::Invited { .. }) => ChatPhase::Invited,
            (_, ChatState::Open { .. }) => ChatPhase::Open,
        };
        ChatView {
            available,
            phase,
            notice: self.notice,
        }
    }

    /// The chat in progress (invited, inviting or open), if any.
    pub fn current(&self) -> Option<ChatId> {
        match self.state {
            ChatState::Idle => None,
            ChatState::Inviting { chat, .. }
            | ChatState::Invited { chat, .. }
            | ChatState::Open { chat } => Some(chat),
        }
    }

    /// The open chat's id (by consent), if any.
    pub fn open_chat(&self) -> Option<ChatId> {
        match self.state {
            ChatState::Open { chat } => Some(chat),
            _ => None,
        }
    }

    /// Every chat this app has been open in since it started.
    pub fn opened(&self) -> &[ChatId] {
        &self.opened
    }

    /// When [`ChatInput::Tick`] is due.
    pub fn next_wake(&self) -> Option<u64> {
        match self.state {
            ChatState::Inviting { since, .. } => Some(since + ASK_FOR),
            ChatState::Invited { since, .. } => Some(since + ASKED_FOR),
            ChatState::Idle | ChatState::Open { .. } => None,
        }
    }

    /// Whether a press would send a signal to the friend (the session checks
    /// there is room for one first, so a refused press changes nothing).
    pub fn press_sends(&self, action: ChatAction) -> bool {
        !matches!(action, ChatAction::Dismiss)
            && !matches!(
                (action, self.state),
                (
                    ChatAction::Invite,
                    ChatState::Inviting { .. } | ChatState::Open { .. }
                )
            )
    }

    /// Handles one input; returns the signals to send, in order. A press that
    /// does not fit is an error (for the window), and changes nothing.
    pub fn handle(&mut self, now: u64, input: ChatInput) -> Result<Vec<ChatOutput>, String> {
        match input {
            ChatInput::Press(action) => self.press(now, action)?,
            ChatInput::Peer { stamp, signal } => self.peer(now, stamp, signal),
            ChatInput::Link(link) => {
                self.link = link;
                if !link.playing {
                    // The room is over: chat closes with it, silently.
                    self.state = ChatState::Idle;
                }
            }
            // The agreement we sent could not go: the friend never heard it.
            ChatInput::SendFailed => {
                if matches!(self.state, ChatState::Open { .. }) {
                    self.state = ChatState::Idle;
                }
            }
            ChatInput::Tick => self.tick(now),
        }
        Ok(std::mem::take(&mut self.out))
    }

    fn open(&mut self, chat: ChatId) {
        self.notice = None;
        self.state = ChatState::Open { chat };
        self.opened.push(chat);
    }

    fn press(&mut self, now: u64, action: ChatAction) -> Result<(), String> {
        match (action, self.state) {
            (ChatAction::Dismiss, _) => self.notice = None,
            (_, _) if self.available() == ChatAvailability::FriendOld => {
                return Err("Your friend's app is older, so chat is open without asking.".into());
            }
            (_, _) if self.available() == ChatAvailability::No => {
                return Err("Chat is not available now.".into());
            }
            (ChatAction::Invite, ChatState::Idle) => {
                let chat = (self.random)();
                self.notice = None;
                self.state = ChatState::Inviting { chat, since: now };
                self.out.push(ChatSignal::Invite { chat });
            }
            // Both want to chat.
            (ChatAction::Invite | ChatAction::Accept, ChatState::Invited { chat, .. }) => {
                self.out.push(ChatSignal::Accept { chat });
                self.open(chat);
            }
            (ChatAction::Decline | ChatAction::End, ChatState::Invited { chat, .. }) => {
                self.out.push(ChatSignal::Decline { chat });
                self.state = ChatState::Idle;
            }
            (ChatAction::Cancel | ChatAction::End, ChatState::Inviting { chat, .. }) => {
                self.out.push(ChatSignal::End { chat });
                self.state = ChatState::Idle;
            }
            (ChatAction::End, ChatState::Open { chat }) => {
                self.out.push(ChatSignal::End { chat });
                self.state = ChatState::Idle;
                self.notice = Some(ChatNotice::Ended);
            }
            (ChatAction::Invite, ChatState::Open { .. }) => {
                return Err("Chat is already open.".into());
            }
            (ChatAction::Invite, _) => {
                return Err("Your invitation is waiting for your friend's answer.".into());
            }
            (ChatAction::Accept | ChatAction::Decline, _) => {
                return Err("There is no invitation to answer.".into());
            }
            (ChatAction::Cancel, _) => return Err("There is no invitation to take back.".into()),
            (ChatAction::End, _) => return Err("Chat is not open.".into()),
        }
        Ok(())
    }

    fn peer(&mut self, now: u64, stamp: u64, signal: ChatSignal) {
        // Outside a game, or from an app that cannot send them: never answered.
        if self.available() != ChatAvailability::Yes {
            return;
        }
        let ours = self.current() == Some(signal.chat());
        match signal {
            ChatSignal::Invite { chat } => {
                let stale = self
                    .link
                    .relay_now
                    .is_some_and(|t| t.saturating_sub(stamp) > STALE);
                if stale {
                    return;
                }
                match self.state {
                    // An invitation while open here: the friend's app no
                    // longer counts this chat as open, so neither does this
                    // one (its lines stop) until the new one is answered.
                    ChatState::Idle | ChatState::Invited { .. } | ChatState::Open { .. } => {
                        self.notice = None;
                        self.state = ChatState::Invited { chat, since: now };
                    }
                    // Both invited: the lower id wins, and both agreed.
                    ChatState::Inviting { chat: mine, .. } if chat < mine => {
                        self.out.push(ChatSignal::Accept { chat });
                        self.open(chat);
                    }
                    ChatState::Inviting { .. } => {}
                }
            }
            ChatSignal::Accept { chat } if ours => {
                if let ChatState::Inviting { .. } = self.state {
                    self.open(chat);
                }
            }
            // An answer to an invitation this app no longer has (it took it
            // back, or gave up): the friend must not sit in it alone.
            ChatSignal::Accept { chat } => self.out.push(ChatSignal::End { chat }),
            ChatSignal::Decline { .. } if ours => {
                if let ChatState::Inviting { .. } = self.state {
                    self.state = ChatState::Idle;
                    self.notice = Some(ChatNotice::Declined);
                }
            }
            ChatSignal::End { .. } if ours => {
                self.notice = Some(match self.state {
                    ChatState::Invited { .. } => ChatNotice::Missed,
                    _ => ChatNotice::Ended,
                });
                self.state = ChatState::Idle;
            }
            // About another chat (an old one, or one that lost a crossing).
            _ => {}
        }
    }

    fn tick(&mut self, now: u64) {
        if !self.next_wake().is_some_and(|t| t <= now) {
            return;
        }
        match self.state {
            ChatState::Inviting { chat, .. } => {
                self.out.push(ChatSignal::End { chat });
                self.state = ChatState::Idle;
                self.notice = Some(ChatNotice::NoAnswer);
            }
            ChatState::Invited { .. } => {
                self.state = ChatState::Idle;
                self.notice = Some(ChatNotice::Missed);
            }
            ChatState::Idle | ChatState::Open { .. } => {}
        }
    }
}

#[cfg(test)]
#[path = "chat_tests.rs"]
mod tests;

//! Chat's consent machine (owner, 2026-12-12): every press in every state,
//! the friend's signals, crossing invitations, time, an older friend's app,
//! and a property test that chat never opens without the person's own
//! Invite or Accept.

use proptest::prelude::*;

use super::*;

const A: ChatId = [1; 16];
const LOWER: ChatId = [0; 16];
const HIGHER: ChatId = [2; 16];
const NOW: u64 = 1_000_000;

fn ours() -> ChatId {
    A
}

fn link() -> ChatLink {
    ChatLink {
        playing: true,
        friend_asks: Some(true),
        relay_now: Some(NOW),
    }
}

/// A chat machine in a game with a friend whose chat asks first.
fn ready() -> Chat {
    let mut c = Chat::new(ours);
    c.handle(0, ChatInput::Link(link())).unwrap();
    c
}

fn press(c: &mut Chat, now: u64, a: ChatAction) -> Vec<ChatOutput> {
    c.handle(now, ChatInput::Press(a)).unwrap()
}

fn peer(c: &mut Chat, now: u64, signal: ChatSignal) -> Vec<ChatOutput> {
    c.handle(now, ChatInput::Peer { stamp: NOW, signal })
        .unwrap()
}

fn phase(c: &Chat) -> ChatPhase {
    c.view().phase
}

fn inviting() -> Chat {
    let mut c = ready();
    assert_eq!(
        press(&mut c, 0, ChatAction::Invite),
        vec![ChatSignal::Invite { chat: A }]
    );
    c
}

fn invited(chat: ChatId) -> Chat {
    let mut c = ready();
    assert!(peer(&mut c, 0, ChatSignal::Invite { chat }).is_empty());
    c
}

fn open() -> Chat {
    let mut c = invited(HIGHER);
    press(&mut c, 10, ChatAction::Accept);
    c
}

#[test]
fn invite_accept_and_end() {
    let mut c = inviting();
    assert_eq!(phase(&c), ChatPhase::Inviting);
    assert!(!c.lines_open(), "nothing shows before the friend agrees");
    assert!(peer(&mut c, 100, ChatSignal::Accept { chat: A }).is_empty());
    assert_eq!(phase(&c), ChatPhase::Open);
    assert!(c.lines_open());
    assert_eq!(c.open_chat(), Some(A));
    assert_eq!(c.opened(), &[A]);
    assert_eq!(c.next_wake(), None, "an open chat has no deadline");
    // Either side ends it for both: here, we do.
    assert_eq!(
        press(&mut c, 200, ChatAction::End),
        vec![ChatSignal::End { chat: A }]
    );
    assert_eq!(
        c.view(),
        ChatView {
            available: ChatAvailability::Yes,
            phase: ChatPhase::Idle,
            notice: Some(ChatNotice::Ended)
        }
    );
    assert!(!c.lines_open());
    // And again later: a new chat.
    press(&mut c, 300, ChatAction::Invite);
    assert_eq!(phase(&c), ChatPhase::Inviting);
    assert_eq!(c.view().notice, None, "a new invitation clears the notice");
}

#[test]
fn the_friend_invites_and_we_accept_or_decline() {
    let mut c = invited(HIGHER);
    assert_eq!(phase(&c), ChatPhase::Invited);
    assert!(!c.lines_open());
    assert_eq!(
        press(&mut c, 10, ChatAction::Accept),
        vec![ChatSignal::Accept { chat: HIGHER }]
    );
    assert!(c.lines_open());
    // The friend ends it: "Chat ended."
    assert!(peer(&mut c, 20, ChatSignal::End { chat: HIGHER }).is_empty());
    assert_eq!(phase(&c), ChatPhase::Idle);
    assert_eq!(c.view().notice, Some(ChatNotice::Ended));

    let mut c = invited(HIGHER);
    assert_eq!(
        press(&mut c, 10, ChatAction::Decline),
        vec![ChatSignal::Decline { chat: HIGHER }]
    );
    assert_eq!(phase(&c), ChatPhase::Idle);
    assert_eq!(c.view().notice, None);
}

#[test]
fn a_decline_tells_the_inviter() {
    let mut c = inviting();
    assert!(peer(&mut c, 50, ChatSignal::Decline { chat: A }).is_empty());
    assert_eq!(phase(&c), ChatPhase::Idle);
    assert_eq!(c.view().notice, Some(ChatNotice::Declined));
    press(&mut c, 60, ChatAction::Dismiss);
    assert_eq!(c.view().notice, None);
}

#[test]
fn no_answer_in_30_seconds_takes_the_invitation_back_on_both_sides() {
    let mut c = inviting();
    assert_eq!(c.next_wake(), Some(ASK_FOR));
    assert!(c.handle(ASK_FOR - 1, ChatInput::Tick).unwrap().is_empty());
    assert_eq!(phase(&c), ChatPhase::Inviting);
    assert_eq!(
        c.handle(ASK_FOR, ChatInput::Tick).unwrap(),
        vec![ChatSignal::End { chat: A }]
    );
    assert_eq!(phase(&c), ChatPhase::Idle);
    assert_eq!(c.view().notice, Some(ChatNotice::NoAnswer));
    // The friend's side: the inviter's end comes, or its own prompt goes a little later.
    let mut f = invited(A);
    peer(&mut f, 30_000, ChatSignal::End { chat: A });
    assert_eq!(f.view().notice, Some(ChatNotice::Missed));
    let mut f = invited(A);
    assert_eq!(f.next_wake(), Some(ASKED_FOR));
    f.handle(ASKED_FOR, ChatInput::Tick).unwrap();
    assert_eq!(phase(&f), ChatPhase::Idle);
    assert_eq!(f.view().notice, Some(ChatNotice::Missed));
    // A late Accept for the invitation we gave up: the friend must not sit in it alone.
    assert_eq!(
        peer(&mut c, 40_000, ChatSignal::Accept { chat: A }),
        vec![ChatSignal::End { chat: A }]
    );
    assert_eq!(phase(&c), ChatPhase::Idle);
}

#[test]
fn cancelling_an_invitation_ends_it_for_the_friend() {
    let mut c = inviting();
    assert_eq!(
        press(&mut c, 5, ChatAction::Cancel),
        vec![ChatSignal::End { chat: A }]
    );
    assert_eq!(phase(&c), ChatPhase::Idle);
    assert_eq!(c.view().notice, None);
    // End on an invitation is a cancel too; End on the friend's is a decline.
    let mut c = inviting();
    assert_eq!(
        press(&mut c, 5, ChatAction::End),
        vec![ChatSignal::End { chat: A }]
    );
    let mut c = invited(HIGHER);
    assert_eq!(
        press(&mut c, 5, ChatAction::End),
        vec![ChatSignal::Decline { chat: HIGHER }]
    );
}

#[test]
fn crossing_invitations_open_one_chat_the_lower_id() {
    // Ours is A (1); the friend's LOWER (0) wins: we accept it at once.
    let mut c = inviting();
    assert_eq!(
        peer(&mut c, 10, ChatSignal::Invite { chat: LOWER }),
        vec![ChatSignal::Accept { chat: LOWER }]
    );
    assert_eq!(c.open_chat(), Some(LOWER));
    assert!(c.lines_open());
    // The friend's HIGHER (2) loses to ours: ignored, the friend accepts ours.
    let mut c = inviting();
    assert!(peer(&mut c, 10, ChatSignal::Invite { chat: HIGHER }).is_empty());
    assert_eq!(phase(&c), ChatPhase::Inviting);
    peer(&mut c, 20, ChatSignal::Accept { chat: A });
    assert_eq!(c.open_chat(), Some(A));
    // Both sides, played out: each takes the other's invitation, one chat results.
    let mut x = Chat::new(|| LOWER);
    let mut y = Chat::new(|| HIGHER);
    for m in [&mut x, &mut y] {
        m.handle(0, ChatInput::Link(link())).unwrap();
    }
    let from_x = press(&mut x, 0, ChatAction::Invite);
    let from_y = press(&mut y, 0, ChatAction::Invite);
    let mut to_x = Vec::new();
    for s in from_x {
        to_x.extend(peer(&mut y, 5, s));
    }
    for s in from_y.into_iter().chain(to_x) {
        assert!(peer(&mut x, 5, s).is_empty());
    }
    assert_eq!(x.open_chat(), Some(LOWER));
    assert_eq!(y.open_chat(), Some(LOWER));
}

#[test]
fn inviting_when_invited_is_accepting() {
    let mut c = invited(HIGHER);
    assert_eq!(
        press(&mut c, 5, ChatAction::Invite),
        vec![ChatSignal::Accept { chat: HIGHER }]
    );
    assert_eq!(c.open_chat(), Some(HIGHER));
}

#[test]
fn a_stale_invitation_never_pops_up() {
    let mut c = ready();
    let stale = ChatInput::Peer {
        stamp: NOW - STALE - 1,
        signal: ChatSignal::Invite { chat: HIGHER },
    };
    c.handle(5, stale).unwrap();
    assert_eq!(phase(&c), ChatPhase::Idle);
    c.handle(
        5,
        ChatInput::Peer {
            stamp: NOW - STALE,
            signal: ChatSignal::Invite { chat: HIGHER },
        },
    )
    .unwrap();
    assert_eq!(phase(&c), ChatPhase::Invited);
}

#[test]
fn an_invitation_while_open_closes_the_old_chat_until_answered() {
    let mut c = open();
    assert!(peer(&mut c, 50, ChatSignal::Invite { chat: [7; 16] }).is_empty());
    assert_eq!(phase(&c), ChatPhase::Invited);
    assert!(!c.lines_open());
}

#[test]
fn signals_about_another_chat_change_nothing() {
    let mut c = open();
    for s in [
        ChatSignal::Decline { chat: A },
        ChatSignal::End { chat: A },
        ChatSignal::Accept { chat: HIGHER },
    ] {
        peer(&mut c, 50, s);
    }
    assert_eq!(c.open_chat(), Some(HIGHER));
    // An inviter's own accept of a chat we are invited to: not ours to open.
    let mut c = invited(HIGHER);
    peer(&mut c, 5, ChatSignal::Accept { chat: HIGHER });
    assert_eq!(phase(&c), ChatPhase::Invited);
    // A decline of a chat that is open is not ours either.
    let mut c = open();
    peer(&mut c, 5, ChatSignal::Decline { chat: HIGHER });
    assert_eq!(phase(&c), ChatPhase::Open);
}

#[test]
fn presses_that_do_not_fit_are_refused_and_change_nothing() {
    let mut c = ready();
    for (action, error) in [
        (ChatAction::Accept, "There is no invitation to answer."),
        (ChatAction::Decline, "There is no invitation to answer."),
        (ChatAction::Cancel, "There is no invitation to take back."),
        (ChatAction::End, "Chat is not open."),
    ] {
        assert_eq!(c.handle(0, ChatInput::Press(action)), Err(error.into()));
        assert_eq!(phase(&c), ChatPhase::Idle);
    }
    let mut c = inviting();
    assert_eq!(
        c.handle(1, ChatInput::Press(ChatAction::Invite)),
        Err("Your invitation is waiting for your friend's answer.".into())
    );
    let mut c = open();
    assert_eq!(
        c.handle(1, ChatInput::Press(ChatAction::Invite)),
        Err("Chat is already open.".into())
    );
    assert_eq!(
        c.handle(1, ChatInput::Press(ChatAction::Cancel)),
        Err("There is no invitation to take back.".into())
    );
    assert_eq!(c.open_chat(), Some(HIGHER));
    // Dismiss always fits, and sends nothing.
    assert!(!c.press_sends(ChatAction::Dismiss));
    assert!(press(&mut c, 2, ChatAction::Dismiss).is_empty());
}

#[test]
fn an_older_friend_means_chat_is_open_without_asking_and_nothing_is_ever_sent() {
    let mut c = Chat::new(ours);
    c.handle(
        0,
        ChatInput::Link(ChatLink {
            friend_asks: Some(false),
            ..link()
        }),
    )
    .unwrap();
    assert_eq!(
        c.view(),
        ChatView {
            available: ChatAvailability::FriendOld,
            phase: ChatPhase::Open,
            notice: None
        }
    );
    assert!(c.lines_open());
    for action in [
        ChatAction::Invite,
        ChatAction::Accept,
        ChatAction::Decline,
        ChatAction::Cancel,
        ChatAction::End,
    ] {
        assert_eq!(
            c.handle(1, ChatInput::Press(action)),
            Err("Your friend's app is older, so chat is open without asking.".into())
        );
    }
    // Whatever comes (it cannot, from such an app), nothing is ever sent back.
    for s in [
        ChatSignal::Invite { chat: LOWER },
        ChatSignal::Accept { chat: A },
        ChatSignal::End { chat: A },
    ] {
        assert!(peer(&mut c, 2, s).is_empty());
    }
    assert!(c.handle(1_000_000, ChatInput::Tick).unwrap().is_empty());
    assert_eq!(c.next_wake(), None);
}

#[test]
fn chat_is_closed_outside_a_game_and_the_room_ending_closes_it_silently() {
    let mut c = Chat::new(ours);
    assert_eq!(c.view().available, ChatAvailability::No);
    assert!(!c.lines_open());
    assert_eq!(
        c.handle(0, ChatInput::Press(ChatAction::Invite)),
        Err("Chat is not available now.".into())
    );
    // Before the friend's hello came: not yet either.
    c.handle(
        0,
        ChatInput::Link(ChatLink {
            friend_asks: None,
            ..link()
        }),
    )
    .unwrap();
    assert_eq!(c.view().available, ChatAvailability::No);
    let mut c = open();
    let out = c
        .handle(
            5,
            ChatInput::Link(ChatLink {
                playing: false,
                ..link()
            }),
        )
        .unwrap();
    assert!(out.is_empty(), "nothing is sent when the room is over");
    assert_eq!(
        c.view(),
        ChatView {
            available: ChatAvailability::No,
            phase: ChatPhase::Idle,
            notice: None
        }
    );
    assert!(!c.lines_open());
    assert_eq!(c.state(), ChatState::Idle);
}

#[test]
fn an_agreement_that_could_not_be_sent_leaves_chat_closed() {
    let mut c = inviting();
    peer(&mut c, 5, ChatSignal::Invite { chat: LOWER });
    assert!(c.lines_open());
    c.handle(5, ChatInput::SendFailed).unwrap();
    assert!(!c.lines_open());
    assert_eq!(phase(&c), ChatPhase::Idle);
    // Not open: a failed send changes nothing.
    let mut c = inviting();
    c.handle(5, ChatInput::SendFailed).unwrap();
    assert_eq!(phase(&c), ChatPhase::Inviting);
}

#[test]
fn a_restored_state_carries_on_where_it_was() {
    for state in [
        ChatState::Open { chat: HIGHER },
        ChatState::Inviting {
            chat: A,
            since: 100,
        },
        ChatState::Invited {
            chat: HIGHER,
            since: 200,
        },
    ] {
        let mut c = Chat::new(ours);
        c.restored(state);
        c.handle(300, ChatInput::Link(link())).unwrap();
        assert_eq!(c.state(), state);
    }
    let mut c = Chat::new(ours);
    c.restored(ChatState::Open { chat: HIGHER });
    c.handle(0, ChatInput::Link(link())).unwrap();
    assert!(c.lines_open());
    assert_eq!(c.opened(), &[HIGHER]);
    // A restored invitation times out from when it was made.
    let mut c = Chat::new(ours);
    c.restored(ChatState::Inviting {
        chat: A,
        since: 100,
    });
    c.handle(0, ChatInput::Link(link())).unwrap();
    assert_eq!(c.next_wake(), Some(100 + ASK_FOR));
}

fn any_input() -> impl Strategy<Value = ChatInput> {
    let id = prop_oneof![Just(LOWER), Just(A), Just(HIGHER), Just([9u8; 16])];
    let signal = (0u8..4, id).prop_map(|(k, chat)| match k {
        0 => ChatSignal::Invite { chat },
        1 => ChatSignal::Accept { chat },
        2 => ChatSignal::Decline { chat },
        _ => ChatSignal::End { chat },
    });
    prop_oneof![
        (0u8..6).prop_map(|a| ChatInput::Press(match a {
            0 => ChatAction::Invite,
            1 => ChatAction::Accept,
            2 => ChatAction::Decline,
            3 => ChatAction::Cancel,
            4 => ChatAction::End,
            _ => ChatAction::Dismiss,
        })),
        (signal, NOW - 40_000..NOW + 10)
            .prop_map(|(signal, stamp)| ChatInput::Peer { stamp, signal }),
        Just(ChatInput::Tick),
        Just(ChatInput::SendFailed),
        any::<bool>().prop_map(|playing| ChatInput::Link(ChatLink { playing, ..link() })),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    /// Chat opens only after the person's own Invite or Accept (or the
    /// friend's acceptance of the person's own invitation); every signal sent
    /// names the chat in progress or the one just left; nothing is sent once
    /// the room is over.
    #[test]
    fn chat_never_opens_without_the_persons_own_invite_or_accept(
        inputs in proptest::collection::vec((0u64..20_000, any_input()), 1..80)
    ) {
        let mut c = ready();
        let mut now = 0;
        let mut consented = false;
        for (gap, input) in inputs {
            now += gap;
            let pressed = matches!(input, ChatInput::Press(ChatAction::Invite | ChatAction::Accept));
            let before = c.current();
            let result = c.handle(now, input);
            if pressed && result.is_ok() {
                consented = true;
            }
            let out = result.unwrap_or_default();
            if c.lines_open() {
                prop_assert!(consented, "chat opened without Invite or Accept");
            }
            for s in &out {
                prop_assert!(
                    Some(s.chat()) == before || Some(s.chat()) == c.current() || matches!(s, ChatSignal::End { .. }),
                    "a signal about a chat that is not ours: {:?}", s
                );
            }
            if !c.view().available.eq(&ChatAvailability::Yes) {
                prop_assert!(out.is_empty(), "sent outside a game: {:?}", out);
                prop_assert_eq!(c.view().phase, ChatPhase::Idle);
            }
            if c.view().phase == ChatPhase::Idle {
                consented = false;
            }
        }
    }
}

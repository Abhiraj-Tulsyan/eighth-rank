//! The call's consent machine (docs/voice-channel-plan.md §4.3, §8.1): every
//! press in every state, the friend's messages, the relay's answers, the
//! voice channel's events, time, and a property test that nothing joins a
//! call without the person's own Talk or Accept.

use proptest::prelude::*;

use super::*;
use crate::online::message::CallEndWhy;

const A: CallId = [1; 16];
const LOWER: CallId = [0; 16];
const HIGHER: CallId = [2; 16];

fn ours() -> CallId {
    A
}

fn link() -> CallLink {
    CallLink {
        playing: true,
        seated: true,
        relay_voice: true,
        friend_calls: Some(true),
        relay_now: Some(1_000_000),
    }
}

/// A call machine in a game where calls are possible.
fn ready() -> Call {
    let mut c = Call::new(ours);
    c.handle(0, CallInput::Link(link())).unwrap();
    c
}

fn tag(call: &CallId) -> String {
    call_tag(call)
}

fn press(c: &mut Call, now: u64, a: CallAction) -> Vec<CallOutput> {
    c.handle(now, CallInput::Press(a)).unwrap()
}

fn peer(c: &mut Call, now: u64, m: CallMessage) -> Vec<CallOutput> {
    c.handle(
        now,
        CallInput::Peer {
            stamp: 1_000_000,
            message: m,
        },
    )
    .unwrap()
}

fn relay(c: &mut Call, now: u64, v: VoiceIn) -> Vec<CallOutput> {
    c.handle(now, CallInput::Relay(v)).unwrap()
}

fn media(c: &mut Call, now: u64, e: MediaEvent) -> Vec<CallOutput> {
    c.handle(now, CallInput::Media(e)).unwrap()
}

/// The outputs without the window's views.
fn acts(out: &[CallOutput]) -> Vec<CallOutput> {
    out.iter()
        .filter(|o| !matches!(o, CallOutput::View(_)))
        .cloned()
        .collect()
}

fn phase(c: &Call) -> CallPhase {
    c.view().phase
}

/// Talk pressed and the relay said yes: our request is out.
fn calling() -> Call {
    let mut c = ready();
    press(&mut c, 0, CallAction::Talk);
    relay(&mut c, 10, VoiceIn::Ready { tag: tag(&A) });
    c
}

/// A call both agreed to, media connected.
fn in_call() -> Call {
    let mut c = calling();
    peer(&mut c, 20, CallMessage::Accept { call: A });
    media(&mut c, 30, MediaEvent::Connected);
    // Up here, but not in a call until the friend's track is offered.
    assert_eq!(phase(&c), CallPhase::Connecting);
    relay(
        &mut c,
        31,
        VoiceIn::Offer {
            tag: tag(&A),
            sdp: "o".into(),
        },
    );
    assert_eq!(phase(&c), CallPhase::InCall);
    c
}

#[test]
fn talk_asks_the_relay_first_and_rings_the_friend_only_when_voice_is_available() {
    let mut c = ready();
    assert_eq!(c.view().available, CallAvailability::Yes);
    let out = press(&mut c, 0, CallAction::Talk);
    assert_eq!(
        acts(&out),
        vec![CallOutput::SendRelay(ControlOut::VoiceCheck {
            call: tag(&A)
        })]
    );
    assert_eq!(phase(&c), CallPhase::Checking);
    // Nothing reaches the friend before the relay answers.
    let out = relay(&mut c, 10, VoiceIn::Ready { tag: tag(&A) });
    assert_eq!(
        acts(&out),
        vec![CallOutput::SendPeer(CallMessage::Request { call: A })]
    );
    assert_eq!(phase(&c), CallPhase::Calling);
    // The friend accepts: our side joins.
    let out = peer(&mut c, 20, CallMessage::Accept { call: A });
    assert_eq!(acts(&out), vec![CallOutput::Join { call: A }]);
    assert_eq!(phase(&c), CallPhase::Connecting);
}

#[test]
fn a_refusal_from_the_relay_is_told_in_plain_words_and_never_rings() {
    for (refusal, notice) in [
        (Refusal::Month, CallNotice::NotThisMonth),
        (Refusal::NotNow, CallNotice::NotNow),
    ] {
        let mut c = ready();
        press(&mut c, 0, CallAction::Talk);
        let out = relay(
            &mut c,
            5,
            VoiceIn::Unavailable {
                tag: tag(&A),
                refusal,
            },
        );
        assert_eq!(acts(&out), vec![]);
        assert_eq!(c.view().phase, CallPhase::Idle);
        assert_eq!(c.view().notice, Some(notice));
    }
    // No answer from the relay at all.
    let mut c = ready();
    press(&mut c, 0, CallAction::Talk);
    assert_eq!(c.next_wake(), Some(CHECK_WAIT));
    c.handle(CHECK_WAIT - 1, CallInput::Tick).unwrap();
    assert_eq!(phase(&c), CallPhase::Checking);
    c.handle(CHECK_WAIT, CallInput::Tick).unwrap();
    assert_eq!(c.view().notice, Some(CallNotice::NotNow));
    assert_eq!(phase(&c), CallPhase::Idle);
}

#[test]
fn the_friend_answers_with_accept_or_decline() {
    // Ringing: Accept joins; Decline tells the friend and stays out.
    let mut c = ready();
    let out = peer(&mut c, 5, CallMessage::Request { call: A });
    assert_eq!(acts(&out), vec![]);
    assert_eq!(phase(&c), CallPhase::Ringing);
    let out = press(&mut c, 6, CallAction::Accept);
    assert_eq!(
        acts(&out),
        vec![
            CallOutput::SendPeer(CallMessage::Accept { call: A }),
            CallOutput::Join { call: A }
        ]
    );
    let mut c = ready();
    peer(&mut c, 5, CallMessage::Request { call: A });
    let out = press(&mut c, 6, CallAction::Decline);
    assert_eq!(
        acts(&out),
        vec![CallOutput::SendPeer(CallMessage::Decline { call: A })]
    );
    assert_eq!(phase(&c), CallPhase::Idle);
    // The caller hears "Your friend declined."
    let mut c = calling();
    peer(&mut c, 30, CallMessage::Decline { call: A });
    assert_eq!(c.view().notice, Some(CallNotice::Declined));
    assert_eq!(phase(&c), CallPhase::Idle);
}

#[test]
fn hang_up_while_ringing_declines_and_a_new_call_can_follow() {
    let mut c = ready();
    peer(&mut c, 0, CallMessage::Request { call: A });
    let out = press(&mut c, 1, CallAction::HangUp);
    assert_eq!(
        acts(&out),
        vec![CallOutput::SendPeer(CallMessage::Decline { call: A })]
    );
    assert_eq!(phase(&c), CallPhase::Idle);
    // A new request (a new call) rings again.
    peer(&mut c, 2, CallMessage::Request { call: HIGHER });
    assert_eq!(phase(&c), CallPhase::Ringing);
    assert_eq!(c.current(), Some(HIGHER));
}

#[test]
fn after_a_decline_or_a_hang_up_talk_starts_a_new_call() {
    static NEXT: std::sync::Mutex<usize> = std::sync::Mutex::new(0);
    fn next() -> CallId {
        let mut n = NEXT.lock().unwrap();
        *n += 1;
        [*n as u8 + 10; 16]
    }
    let mut c = Call::new(next);
    c.handle(0, CallInput::Link(link())).unwrap();
    press(&mut c, 0, CallAction::Talk);
    let first = c.current().unwrap();
    relay(&mut c, 1, VoiceIn::Ready { tag: tag(&first) });
    peer(&mut c, 2, CallMessage::Decline { call: first });
    assert_eq!(c.view().notice, Some(CallNotice::Declined));
    // Talk again: a new id, the notice goes.
    press(&mut c, 3, CallAction::Talk);
    let second = c.current().unwrap();
    assert_ne!(first, second);
    assert_eq!(c.view().notice, None);
    relay(&mut c, 4, VoiceIn::Ready { tag: tag(&second) });
    peer(&mut c, 5, CallMessage::Accept { call: second });
    media(&mut c, 6, MediaEvent::Connected);
    press(&mut c, 7, CallAction::HangUp);
    assert_eq!(phase(&c), CallPhase::Idle);
    // And once more after the hang-up.
    press(&mut c, 8, CallAction::Talk);
    let third = c.current().unwrap();
    assert!(third != first && third != second);
    assert_eq!(phase(&c), CallPhase::Checking);
}

#[test]
fn replayed_late_or_foreign_call_messages_change_nothing() {
    // In a call: an old call's accept, decline, end or mute is not ours.
    let mut c = in_call();
    // An accept of a call this app does not have: the friend is told it is over.
    let out = peer(&mut c, 100, CallMessage::Accept { call: HIGHER });
    assert_eq!(
        acts(&out),
        vec![CallOutput::SendPeer(CallMessage::End {
            call: HIGHER,
            why: CallEndWhy::HangUp
        })]
    );
    assert_eq!(phase(&c), CallPhase::InCall);
    for m in [
        CallMessage::Decline { call: HIGHER },
        CallMessage::End {
            call: HIGHER,
            why: CallEndWhy::HangUp,
        },
        CallMessage::Mute {
            call: HIGHER,
            muted: true,
        },
        // Our own call's accept again (a resend that came twice).
        CallMessage::Accept { call: A },
        // A request while the call is on.
        CallMessage::Request { call: HIGHER },
        CallMessage::Request { call: A },
    ] {
        let out = peer(&mut c, 100, m);
        assert_eq!(acts(&out), vec![], "{m:?}");
        assert_eq!(phase(&c), CallPhase::InCall, "{m:?}");
        assert!(!c.view().friend_muted, "{m:?}");
    }
    // Idle: accept, decline, end and mute of a call that is over do nothing.
    let mut c = ready();
    for m in [
        CallMessage::Decline { call: A },
        CallMessage::End {
            call: A,
            why: CallEndWhy::Failed,
        },
        CallMessage::Mute {
            call: A,
            muted: true,
        },
    ] {
        let out = peer(&mut c, 0, m);
        assert_eq!(acts(&out), vec![], "{m:?}");
        assert_eq!(phase(&c), CallPhase::Idle);
        assert_eq!(c.view().notice, None);
    }
    // The relay's messages about a call that is over are dropped too.
    let mut c = ready();
    for v in [
        VoiceIn::Ready { tag: tag(&A) },
        VoiceIn::Answer {
            tag: tag(&A),
            sdp: "a".into(),
        },
        VoiceIn::Offer {
            tag: tag(&A),
            sdp: "o".into(),
        },
        VoiceIn::Closed {
            tag: tag(&A),
            why: "hangup".into(),
        },
        VoiceIn::Unavailable {
            tag: tag(&A),
            refusal: Refusal::Month,
        },
    ] {
        assert_eq!(acts(&relay(&mut c, 0, v)), vec![]);
    }
    assert_eq!(c.view().notice, None);
    // Media of a channel that is closed changes nothing.
    assert_eq!(acts(&media(&mut c, 0, MediaEvent::Connected)), vec![]);
    // A request resent after its end (stamped long ago) never rings again.
    let mut c = ready();
    let relay_now = link().relay_now.unwrap();
    c.handle(
        0,
        CallInput::Peer {
            stamp: relay_now - 40_000,
            message: CallMessage::Request { call: A },
        },
    )
    .unwrap();
    assert_eq!(phase(&c), CallPhase::Idle);
    // With no estimate of relay time yet, a request rings (it cannot be judged old).
    let mut c = Call::new(ours);
    c.handle(
        0,
        CallInput::Link(CallLink {
            relay_now: None,
            ..link()
        }),
    )
    .unwrap();
    c.handle(
        0,
        CallInput::Peer {
            stamp: 0,
            message: CallMessage::Request { call: A },
        },
    )
    .unwrap();
    assert_eq!(phase(&c), CallPhase::Ringing);
}

#[test]
fn no_answer_in_thirty_seconds_ends_the_call_on_both_sides() {
    let mut c = calling();
    c.handle(10 + RING_FOR - 1, CallInput::Tick).unwrap();
    assert_eq!(phase(&c), CallPhase::Calling);
    let out = c.handle(10 + RING_FOR, CallInput::Tick).unwrap();
    assert_eq!(
        acts(&out),
        vec![CallOutput::SendPeer(CallMessage::End {
            call: A,
            why: CallEndWhy::NoAnswer
        })]
    );
    assert_eq!(c.view().notice, Some(CallNotice::NoAnswer));
    // The friend's prompt goes when the caller gives up…
    let mut f = ready();
    peer(&mut f, 0, CallMessage::Request { call: A });
    peer(
        &mut f,
        RING_FOR,
        CallMessage::End {
            call: A,
            why: CallEndWhy::NoAnswer,
        },
    );
    assert_eq!(f.view().notice, Some(CallNotice::Missed));
    assert_eq!(phase(&f), CallPhase::Idle);
    // …or by itself a little later, if that message never came.
    let mut f = ready();
    peer(&mut f, 0, CallMessage::Request { call: A });
    f.handle(RINGING_FOR, CallInput::Tick).unwrap();
    assert_eq!(f.view().notice, Some(CallNotice::Missed));
}

#[test]
fn a_request_older_than_thirty_seconds_never_rings() {
    let mut c = ready();
    let now_relay = link().relay_now.unwrap();
    c.handle(
        0,
        CallInput::Peer {
            stamp: now_relay - STALE - 1,
            message: CallMessage::Request { call: A },
        },
    )
    .unwrap();
    assert_eq!(phase(&c), CallPhase::Idle);
    c.handle(
        0,
        CallInput::Peer {
            stamp: now_relay - STALE,
            message: CallMessage::Request { call: A },
        },
    )
    .unwrap();
    assert_eq!(phase(&c), CallPhase::Ringing);
}

#[test]
fn crossing_requests_become_one_call_the_lower_id_wins() {
    // We called with A; the friend's lower request crossed ours: we take theirs.
    let mut c = calling();
    let out = peer(&mut c, 15, CallMessage::Request { call: LOWER });
    assert_eq!(
        acts(&out),
        vec![
            CallOutput::SendPeer(CallMessage::Accept { call: LOWER }),
            CallOutput::Join { call: LOWER }
        ]
    );
    assert_eq!(c.current(), Some(LOWER));
    // A higher one is left for the friend to drop (it takes ours).
    let mut c = calling();
    let out = peer(&mut c, 15, CallMessage::Request { call: HIGHER });
    assert_eq!(acts(&out), vec![]);
    assert_eq!(phase(&c), CallPhase::Calling);
    // And the same while still asking the relay.
    let mut c = ready();
    press(&mut c, 0, CallAction::Talk);
    let out = peer(&mut c, 1, CallMessage::Request { call: LOWER });
    assert!(acts(&out).contains(&CallOutput::Join { call: LOWER }));
    // The relay's late "ready" for our own call changes nothing.
    let out = relay(&mut c, 2, VoiceIn::Ready { tag: tag(&A) });
    assert_eq!(acts(&out), vec![]);
}

#[test]
fn signals_go_between_the_voice_channel_and_the_relay_under_the_calls_tag() {
    let mut c = calling();
    peer(&mut c, 20, CallMessage::Accept { call: A });
    let out = media(
        &mut c,
        21,
        MediaEvent::Signal(MediaSignalOut::Publish {
            offer: "v=0 offer".into(),
        }),
    );
    assert_eq!(
        acts(&out),
        vec![CallOutput::SendRelay(ControlOut::VoiceOpen {
            call: tag(&A),
            sdp: "v=0 offer".into()
        })]
    );
    let out = relay(
        &mut c,
        22,
        VoiceIn::Answer {
            tag: tag(&A),
            sdp: "answer".into(),
        },
    );
    assert_eq!(
        acts(&out),
        vec![CallOutput::Signal(MediaSignalIn::Answer {
            sdp: "answer".into()
        })]
    );
    let out = relay(
        &mut c,
        23,
        VoiceIn::Offer {
            tag: tag(&A),
            sdp: "offer".into(),
        },
    );
    assert_eq!(
        acts(&out),
        vec![CallOutput::Signal(MediaSignalIn::Offer {
            sdp: "offer".into()
        })]
    );
    let out = media(
        &mut c,
        24,
        MediaEvent::Signal(MediaSignalOut::Answer { sdp: "mine".into() }),
    );
    assert_eq!(
        acts(&out),
        vec![CallOutput::SendRelay(ControlOut::VoiceAnswer {
            call: tag(&A),
            sdp: "mine".into()
        })]
    );
    // Messages about another call are not ours.
    let out = relay(
        &mut c,
        25,
        VoiceIn::Offer {
            tag: tag(&HIGHER),
            sdp: "x".into(),
        },
    );
    assert_eq!(acts(&out), vec![]);
    relay(&mut c, 26, VoiceIn::Peer { tag: tag(&A) });
    media(&mut c, 27, MediaEvent::Connected);
    assert_eq!(phase(&c), CallPhase::InCall);
    media(&mut c, 28, MediaEvent::Hearing(true));
    assert!(c.view().hearing);
}

#[test]
fn mute_keeps_the_call_and_tells_the_friend() {
    let mut c = in_call();
    let out = press(&mut c, 40, CallAction::Mute);
    assert_eq!(
        acts(&out),
        vec![
            CallOutput::Mute(true),
            CallOutput::SendPeer(CallMessage::Mute {
                call: A,
                muted: true
            })
        ]
    );
    assert!(c.view().muted);
    // Pressing it twice sends nothing more.
    assert_eq!(acts(&press(&mut c, 41, CallAction::Mute)), vec![]);
    press(&mut c, 42, CallAction::Unmute);
    assert!(!c.view().muted);
    peer(
        &mut c,
        43,
        CallMessage::Mute {
            call: A,
            muted: true,
        },
    );
    assert!(c.view().friend_muted);
    assert_eq!(phase(&c), CallPhase::InCall);
}

#[test]
fn hang_up_from_either_side_closes_everything() {
    let mut c = in_call();
    let out = press(&mut c, 50, CallAction::HangUp);
    assert_eq!(
        acts(&out),
        vec![
            CallOutput::SendPeer(CallMessage::End {
                call: A,
                why: CallEndWhy::HangUp
            }),
            CallOutput::Leave,
            CallOutput::SendRelay(ControlOut::VoiceClose { call: tag(&A) })
        ]
    );
    assert_eq!(phase(&c), CallPhase::Idle);
    assert_eq!(c.view().notice, Some(CallNotice::Ended));
    // The friend hung up.
    let mut c = in_call();
    let out = peer(
        &mut c,
        50,
        CallMessage::End {
            call: A,
            why: CallEndWhy::HangUp,
        },
    );
    assert_eq!(
        acts(&out),
        vec![
            CallOutput::Leave,
            CallOutput::SendRelay(ControlOut::VoiceClose { call: tag(&A) })
        ]
    );
    assert_eq!(c.view().notice, Some(CallNotice::Ended));
    // The friend's voice failed.
    let mut c = in_call();
    peer(
        &mut c,
        50,
        CallMessage::End {
            call: A,
            why: CallEndWhy::Failed,
        },
    );
    assert_eq!(c.view().notice, Some(CallNotice::FriendFailed));
    // The relay closed it.
    for (why, notice) in [
        ("hangup", CallNotice::Ended),
        ("left", CallNotice::Ended),
        ("max-length", CallNotice::TooLong),
        ("expired", CallNotice::Ended),
    ] {
        let mut c = in_call();
        let out = relay(
            &mut c,
            50,
            VoiceIn::Closed {
                tag: tag(&A),
                why: why.into(),
            },
        );
        assert!(acts(&out).contains(&CallOutput::Leave), "{why}");
        assert_eq!(c.view().notice, Some(notice), "{why}");
    }
    // Cancelling our own ring tells the friend; while asking the relay, nobody.
    let mut c = calling();
    let out = press(&mut c, 12, CallAction::HangUp);
    assert_eq!(
        acts(&out),
        vec![CallOutput::SendPeer(CallMessage::End {
            call: A,
            why: CallEndWhy::HangUp
        })]
    );
    let mut c = ready();
    press(&mut c, 0, CallAction::Talk);
    assert_eq!(acts(&press(&mut c, 1, CallAction::HangUp)), vec![]);
    assert_eq!(phase(&c), CallPhase::Idle);
}

#[test]
fn voice_that_cannot_connect_or_has_no_microphone_ends_the_call_with_its_reason() {
    for (problem, connected, notice) in [
        (MediaProblem::CannotConnect, false, CallNotice::Network),
        (MediaProblem::CannotConnect, true, CallNotice::Lost),
        (MediaProblem::NoMicrophone, false, CallNotice::NoMicrophone),
        (MediaProblem::NoSpeaker, false, CallNotice::NoSpeaker),
        (MediaProblem::Other, false, CallNotice::NotNow),
        (MediaProblem::Other, true, CallNotice::Lost),
    ] {
        let mut c = calling();
        peer(&mut c, 20, CallMessage::Accept { call: A });
        if connected {
            media(&mut c, 21, MediaEvent::Connected);
        }
        let out = media(&mut c, 22, MediaEvent::Failed(problem));
        assert_eq!(
            acts(&out),
            vec![
                CallOutput::SendPeer(CallMessage::End {
                    call: A,
                    why: CallEndWhy::Failed
                }),
                CallOutput::Leave,
                CallOutput::SendRelay(ControlOut::VoiceClose { call: tag(&A) })
            ],
            "{problem:?}"
        );
        assert_eq!(c.view().notice, Some(notice), "{problem:?}");
    }
    // Up here, but the friend's side never joined (its app restarted).
    let mut c = calling();
    peer(&mut c, 20, CallMessage::Accept { call: A });
    media(&mut c, 21, MediaEvent::Connected);
    assert_eq!(phase(&c), CallPhase::Connecting);
    let out = c.handle(20 + CONNECT_WAIT, CallInput::Tick).unwrap();
    assert!(acts(&out).contains(&CallOutput::Leave));
    assert_eq!(c.view().notice, Some(CallNotice::FriendFailed));
    // Not up in time.
    let mut c = calling();
    peer(&mut c, 20, CallMessage::Accept { call: A });
    assert_eq!(c.next_wake(), Some(20 + CONNECT_WAIT));
    c.handle(20 + CONNECT_WAIT, CallInput::Tick).unwrap();
    assert_eq!(c.view().notice, Some(CallNotice::Network));
    // A refusal at voice-open (the month ran out between check and open).
    let mut c = calling();
    peer(&mut c, 20, CallMessage::Accept { call: A });
    relay(
        &mut c,
        21,
        VoiceIn::Unavailable {
            tag: tag(&A),
            refusal: Refusal::Month,
        },
    );
    assert_eq!(c.view().notice, Some(CallNotice::NotThisMonth));
    assert_eq!(phase(&c), CallPhase::Idle);
}

#[test]
fn losing_the_relay_or_the_room_ends_the_call() {
    let mut c = in_call();
    let out = c
        .handle(
            60,
            CallInput::Link(CallLink {
                seated: false,
                ..link()
            }),
        )
        .unwrap();
    assert!(acts(&out).contains(&CallOutput::Leave));
    assert_eq!(c.view().notice, Some(CallNotice::Dropped));
    assert_eq!(c.view().available, CallAvailability::No);
    // Calling: the friend is told to stop ringing (when we are back).
    let mut c = calling();
    let out = c
        .handle(
            15,
            CallInput::Link(CallLink {
                seated: false,
                ..link()
            }),
        )
        .unwrap();
    assert_eq!(
        acts(&out),
        vec![CallOutput::SendPeer(CallMessage::End {
            call: A,
            why: CallEndWhy::HangUp
        })]
    );
    // Asking the relay: nothing went to the friend yet.
    let mut c = ready();
    press(&mut c, 0, CallAction::Talk);
    let out = c
        .handle(
            1,
            CallInput::Link(CallLink {
                seated: false,
                ..link()
            }),
        )
        .unwrap();
    assert_eq!(acts(&out), vec![]);
    assert_eq!(c.view().notice, Some(CallNotice::Dropped));
    // Ringing, the prompt just goes.
    let mut c = ready();
    peer(&mut c, 0, CallMessage::Request { call: A });
    c.handle(
        1,
        CallInput::Link(CallLink {
            seated: false,
            ..link()
        }),
    )
    .unwrap();
    assert_eq!(phase(&c), CallPhase::Idle);
    assert_eq!(c.view().notice, None);
    // The room is over.
    let mut c = in_call();
    let out = c.handle(70, CallInput::Closed).unwrap();
    assert!(acts(&out).contains(&CallOutput::Leave));
    assert_eq!(c.view().available, CallAvailability::No);
    // The game left (leaving).
    let mut c = in_call();
    let out = c
        .handle(
            70,
            CallInput::Link(CallLink {
                playing: false,
                ..link()
            }),
        )
        .unwrap();
    assert!(acts(&out).contains(&CallOutput::Leave));
    // A message could not go out.
    let mut c = calling();
    c.handle(12, CallInput::SendFailed).unwrap();
    assert_eq!(c.view().notice, Some(CallNotice::NotNow));
}

#[test]
fn talk_is_offered_only_when_both_apps_and_the_relay_can() {
    let mut c = Call::new(ours);
    assert_eq!(c.view().available, CallAvailability::No);
    for (l, want) in [
        (link(), CallAvailability::Yes),
        (
            CallLink {
                friend_calls: Some(false),
                ..link()
            },
            CallAvailability::FriendTooOld,
        ),
        (
            CallLink {
                friend_calls: None,
                ..link()
            },
            CallAvailability::No,
        ),
        (
            CallLink {
                relay_voice: false,
                ..link()
            },
            CallAvailability::No,
        ),
        (
            CallLink {
                seated: false,
                ..link()
            },
            CallAvailability::No,
        ),
    ] {
        c.handle(0, CallInput::Link(l)).unwrap();
        assert_eq!(c.view().available, want, "{l:?}");
    }
    c.handle(
        0,
        CallInput::Link(CallLink {
            friend_calls: Some(false),
            ..link()
        }),
    )
    .unwrap();
    assert_eq!(
        c.handle(0, CallInput::Press(CallAction::Talk)),
        Err("Your friend's app is too old for calls.".into())
    );
    c.handle(
        0,
        CallInput::Link(CallLink {
            relay_voice: false,
            ..link()
        }),
    )
    .unwrap();
    assert_eq!(
        c.handle(0, CallInput::Press(CallAction::Talk)),
        Err("Voice is not available right now.".into())
    );
    // A request from a friend while we cannot take calls is not shown.
    peer(&mut c, 0, CallMessage::Request { call: A });
    assert_eq!(phase(&c), CallPhase::Idle);
}

#[test]
fn presses_that_do_not_fit_are_refused_and_change_nothing() {
    let mut c = ready();
    for (a, err) in [
        (CallAction::Accept, "There is no call to answer."),
        (CallAction::Decline, "There is no call to answer."),
        (CallAction::HangUp, "There is no call to hang up."),
        (CallAction::Mute, "There is no call to mute."),
        (CallAction::Unmute, "There is no call to mute."),
    ] {
        assert_eq!(c.handle(0, CallInput::Press(a)), Err(err.into()));
    }
    let mut c = calling();
    assert_eq!(
        c.handle(1, CallInput::Press(CallAction::Talk)),
        Err("A call is already on.".into())
    );
    // Talk while ringing answers the call.
    let mut c = ready();
    peer(&mut c, 0, CallMessage::Request { call: A });
    let out = press(&mut c, 1, CallAction::Talk);
    assert!(acts(&out).contains(&CallOutput::Join { call: A }));
    // A notice stays until the next call or Dismiss.
    let mut c = calling();
    peer(&mut c, 2, CallMessage::Decline { call: A });
    assert_eq!(c.view().notice, Some(CallNotice::Declined));
    press(&mut c, 3, CallAction::Dismiss);
    assert_eq!(c.view().notice, None);
}

#[test]
fn the_window_is_told_only_when_something_changed() {
    let mut c = Call::new(ours);
    let out = c.handle(0, CallInput::Link(link())).unwrap();
    assert_eq!(out.len(), 1);
    assert!(matches!(out[0], CallOutput::View(_)));
    assert_eq!(c.handle(1, CallInput::Link(link())).unwrap(), vec![]);
    assert_eq!(c.handle(2, CallInput::Tick).unwrap(), vec![]);
}

#[test]
fn the_relays_voice_messages_are_read_for_the_call() {
    use crate::online::relay::read_control;
    let read = |t: &str| voice_in(&read_control(t).unwrap());
    assert_eq!(
        read(r#"{"type":"voice-unavailable","call":"T","reason":"month","now":1}"#),
        Some(VoiceIn::Unavailable {
            tag: "T".into(),
            refusal: Refusal::Month
        })
    );
    for reason in ["off", "service", "busy", "later"] {
        assert_eq!(
            read(&format!(
                r#"{{"type":"voice-unavailable","call":"T","reason":"{reason}","now":1}}"#
            )),
            Some(VoiceIn::Unavailable {
                tag: "T".into(),
                refusal: Refusal::NotNow
            })
        );
    }
    assert_eq!(
        read(r#"{"type":"voice-peer","call":"T","state":"on","now":1}"#),
        Some(VoiceIn::Peer { tag: "T".into() })
    );
    assert_eq!(
        read(r#"{"type":"voice-closed","call":"T","why":"left","now":1}"#),
        Some(VoiceIn::Closed {
            tag: "T".into(),
            why: "left".into()
        })
    );
    assert_eq!(
        read(r#"{"type":"peer","state":"here","now":1}"#),
        None,
        "not a voice message"
    );
}

// ----------------------------------------------------------------------
// Property: no Join without the person's own Talk or Accept for that call;
// a call always ends at Idle after hang-up, end or the room's end.
// ----------------------------------------------------------------------

fn any_call() -> impl Strategy<Value = CallId> {
    prop_oneof![Just(LOWER), Just(A), Just(HIGHER)]
}

fn any_input() -> impl Strategy<Value = CallInput> {
    let action = prop_oneof![
        Just(CallAction::Talk),
        Just(CallAction::Accept),
        Just(CallAction::Decline),
        Just(CallAction::HangUp),
        Just(CallAction::Mute),
        Just(CallAction::Unmute),
        Just(CallAction::Dismiss),
    ];
    let why = prop_oneof![
        Just(CallEndWhy::HangUp),
        Just(CallEndWhy::NoAnswer),
        Just(CallEndWhy::Failed)
    ];
    let message = prop_oneof![
        any_call().prop_map(|call| CallMessage::Request { call }),
        any_call().prop_map(|call| CallMessage::Accept { call }),
        any_call().prop_map(|call| CallMessage::Decline { call }),
        (any_call(), why).prop_map(|(call, why)| CallMessage::End { call, why }),
        (any_call(), any::<bool>()).prop_map(|(call, muted)| CallMessage::Mute { call, muted }),
    ];
    let voice = prop_oneof![
        any_call().prop_map(|c| VoiceIn::Ready { tag: call_tag(&c) }),
        any_call().prop_map(|c| VoiceIn::Answer {
            tag: call_tag(&c),
            sdp: "a".into()
        }),
        any_call().prop_map(|c| VoiceIn::Offer {
            tag: call_tag(&c),
            sdp: "o".into()
        }),
        any_call().prop_map(|c| VoiceIn::Unavailable {
            tag: call_tag(&c),
            refusal: Refusal::NotNow
        }),
        any_call().prop_map(|c| VoiceIn::Closed {
            tag: call_tag(&c),
            why: "hangup".into()
        }),
    ];
    let event = prop_oneof![
        Just(MediaEvent::Connected),
        Just(MediaEvent::Hearing(true)),
        Just(MediaEvent::Failed(MediaProblem::CannotConnect)),
        Just(MediaEvent::Signal(MediaSignalOut::Publish {
            offer: "o".into()
        })),
    ];
    let link =
        (any::<bool>(), any::<bool>(), any::<bool>()).prop_map(|(playing, seated, voice)| {
            CallInput::Link(CallLink {
                playing,
                seated,
                relay_voice: voice,
                friend_calls: Some(true),
                relay_now: Some(1_000_000),
            })
        });
    prop_oneof![
        3 => action.prop_map(CallInput::Press),
        3 => (0u64..1_100_000, message).prop_map(|(stamp, message)| CallInput::Peer { stamp, message }),
        2 => voice.prop_map(CallInput::Relay),
        1 => event.prop_map(CallInput::Media),
        1 => link,
        1 => Just(CallInput::Tick),
        1 => Just(CallInput::SendFailed),
        1 => Just(CallInput::Closed),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    #[test]
    fn nothing_joins_without_the_persons_own_talk_or_accept(
        inputs in proptest::collection::vec((0u64..2_000, any_input()), 1..60)
    ) {
        let mut c = ready();
        let mut now = 0;
        // Whether the person pressed Talk or Accept since the call machine was last idle.
        let mut consented = false;
        let mut open = false;
        for (gap, input) in inputs {
            now += gap;
            let pressed = matches!(
                input,
                CallInput::Press(CallAction::Talk | CallAction::Accept)
            );
            let closed = input == CallInput::Closed;
            let result = c.handle(now, input);
            if pressed && result.is_ok() {
                consented = true;
            }
            for o in result.unwrap_or_default() {
                match o {
                    CallOutput::Join { .. } => {
                        prop_assert!(consented, "joined without Talk or Accept");
                        prop_assert!(!open, "joined twice");
                        open = true;
                    }
                    CallOutput::Leave => {
                        prop_assert!(open, "left a channel that was not open");
                        open = false;
                    }
                    _ => {}
                }
            }
            // The channel is open exactly while the machine is live.
            prop_assert_eq!(open, c.live());
            if c.view().phase == CallPhase::Idle {
                consented = false;
            }
            if closed {
                prop_assert_eq!(c.view().phase, CallPhase::Idle);
            }
        }
    }
}

//! The call's consent machine (docs/voice-channel-plan.md §4.3, §8.1): every
//! press in every state, the friend's messages, the relay's answers, the
//! voice channel's events, time, and a property test that nothing joins a
//! call without the person's own Talk or Accept.

use proptest::prelude::*;

use super::*;
use crate::online::message::CallEndWhy;

const A: CallId = [1; 16];
const B: CallId = [2; 16];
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
        friend_here: true,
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
    media(&mut c, 32, MediaEvent::Hearing(true));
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
        CallMessage::Pause {
            call: HIGHER,
            paused: true,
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
        assert!(!c.view().friend_paused, "{m:?}");
    }
    // Idle: accept, decline, end and pause of a call that is over do nothing.
    let mut c = ready();
    for m in [
        CallMessage::Decline { call: A },
        CallMessage::End {
            call: A,
            why: CallEndWhy::Failed,
        },
        CallMessage::Pause {
            call: A,
            paused: true,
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
fn voice_off_keeps_the_call_and_tells_the_friend() {
    let mut c = in_call();
    let out = press(&mut c, 40, CallAction::VoiceOff);
    assert_eq!(
        acts(&out),
        vec![
            CallOutput::Silent(true),
            CallOutput::SendPeer(CallMessage::Pause {
                call: A,
                paused: true
            })
        ]
    );
    assert!(c.view().paused);
    // Pressing it twice sends nothing more.
    assert_eq!(acts(&press(&mut c, 41, CallAction::VoiceOff)), vec![]);
    press(&mut c, 42, CallAction::VoiceOn);
    assert!(!c.view().paused);
    peer(
        &mut c,
        43,
        CallMessage::Pause {
            call: A,
            paused: true,
        },
    );
    assert!(c.view().friend_paused);
    assert_eq!(phase(&c), CallPhase::InCall);
}

#[test]
fn the_call_sounds_only_while_both_sides_have_their_voice_on() {
    let mut c = in_call();
    let pause = |paused| CallMessage::Pause { call: A, paused };
    // The friend pauses: silent both ways here too, at once.
    assert_eq!(
        acts(&peer(&mut c, 40, pause(true))),
        vec![CallOutput::Silent(true)]
    );
    assert!(c.view().friend_paused && !c.view().paused);
    // We pause as well: already silent; the friend is told.
    assert_eq!(
        acts(&press(&mut c, 41, CallAction::VoiceOff)),
        vec![CallOutput::SendPeer(pause(true))]
    );
    // The friend comes back: still silent, ours is off (only we turn it on).
    assert_eq!(acts(&peer(&mut c, 42, pause(false))), vec![]);
    assert!(c.view().paused && !c.view().friend_paused);
    // Ours back on: sound both ways.
    assert_eq!(
        acts(&press(&mut c, 43, CallAction::VoiceOn)),
        vec![
            CallOutput::Silent(false),
            CallOutput::SendPeer(pause(false))
        ]
    );
    assert!(!c.view().paused && !c.view().friend_paused);
    // Voice on when it is on already: nothing.
    assert_eq!(acts(&press(&mut c, 44, CallAction::VoiceOn)), vec![]);
    // A pause stays through the friend's state messages repeated (a resend).
    peer(&mut c, 45, pause(true));
    assert_eq!(acts(&peer(&mut c, 46, pause(true))), vec![]);
    assert_eq!(phase(&c), CallPhase::InCall);
    // Hanging up while paused ends the call as ever.
    let out = press(&mut c, 47, CallAction::HangUp);
    assert!(acts(&out).contains(&CallOutput::Leave));
    assert_eq!(phase(&c), CallPhase::Idle);
}

#[test]
fn what_a_call_holds_of_the_apps_one_voice() {
    use crate::online::call::VoiceHold;
    let mut c = ready();
    assert_eq!(c.voice_hold(), VoiceHold::None);
    press(&mut c, 0, CallAction::Talk);
    assert_eq!(c.voice_hold(), VoiceHold::Calling, "asking the relay");
    relay(&mut c, 10, VoiceIn::Ready { tag: tag(&A) });
    assert_eq!(c.voice_hold(), VoiceHold::Calling, "ringing at the friend");
    let mut c = in_call();
    assert_eq!(c.voice_hold(), VoiceHold::On);
    // Paused by the friend: our voice is still on (only we can turn it off).
    peer(
        &mut c,
        40,
        CallMessage::Pause {
            call: A,
            paused: true,
        },
    );
    assert_eq!(c.voice_hold(), VoiceHold::On);
    press(&mut c, 41, CallAction::VoiceOff);
    assert_eq!(c.voice_hold(), VoiceHold::None);
    press(&mut c, 42, CallAction::HangUp);
    assert_eq!(c.voice_hold(), VoiceHold::None);
    // A call ringing here holds nothing until Accept.
    let mut c = ready();
    peer(&mut c, 0, CallMessage::Request { call: B });
    assert_eq!(phase(&c), CallPhase::Ringing);
    assert_eq!(c.voice_hold(), VoiceHold::None);
    press(&mut c, 1, CallAction::Accept);
    assert_eq!(c.voice_hold(), VoiceHold::On);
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
        (MediaProblem::NoMicrophone, false, CallNotice::NoMicrophone),
        (MediaProblem::NoMicrophone, true, CallNotice::NoMicrophone),
        (MediaProblem::NoSpeaker, false, CallNotice::NoSpeaker),
        (MediaProblem::Other, false, CallNotice::NotNow),
    ] {
        let mut c = calling();
        peer(&mut c, 20, CallMessage::Accept { call: A });
        if connected {
            media(&mut c, 21, MediaEvent::Connected);
        }
        let out = media(&mut c, 22, MediaEvent::Failed(problem));
        let why = match problem {
            MediaProblem::NoMicrophone | MediaProblem::NoSpeaker => CallEndWhy::HangUp,
            _ => CallEndWhy::Failed,
        };
        assert_eq!(
            acts(&out),
            vec![
                CallOutput::SendPeer(CallMessage::End { call: A, why }),
                CallOutput::Leave,
                CallOutput::SendRelay(ControlOut::VoiceClose { call: tag(&A) })
            ],
            "{problem:?}"
        );
        assert_eq!(c.view().notice, Some(notice), "{problem:?}");
    }
    // Trouble on a connection that was up is a loss: reconnecting, not the end.
    for problem in [MediaProblem::CannotConnect, MediaProblem::Other] {
        let mut c = in_call();
        let out = media(&mut c, 60, MediaEvent::Failed(problem));
        assert_eq!(acts(&out), vec![], "{problem:?}");
        assert_eq!(phase(&c), CallPhase::Reconnecting, "{problem:?}");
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

/// The owner's 0.7.0 choice: the relay link dropping (the game resumes it
/// by itself) does not end a call: its media does not go through the relay.
/// What the call has to tell the relay waits for the link and goes, in
/// order, when it is back. A ring goes on (its messages are resent) and
/// times out as ever. Only a check the relay never answered is lost.
#[test]
fn a_dropped_relay_link_keeps_the_call_and_its_messages_wait() {
    let down = CallLink {
        seated: false,
        ..link()
    };
    let mut c = in_call();
    let out = c.handle(60, CallInput::Link(down)).unwrap();
    assert_eq!(acts(&out), vec![]);
    assert_eq!(phase(&c), CallPhase::InCall);
    assert_eq!(c.view().notice, None);
    // Talk is not offered meanwhile (a new call needs the relay)…
    assert_eq!(c.view().available, CallAvailability::No);
    // …but Voice off works (sealed messages are resent when the link is back).
    let out = press(&mut c, 61, CallAction::VoiceOff);
    assert!(acts(&out).contains(&CallOutput::Silent(true)));
    // Hanging up while the link is down: the channel closes now, the
    // relay is told when it is back.
    let out = press(&mut c, 62, CallAction::HangUp);
    assert_eq!(
        acts(&out),
        vec![
            CallOutput::SendPeer(CallMessage::End {
                call: A,
                why: CallEndWhy::HangUp
            }),
            CallOutput::Leave,
        ]
    );
    let out = c.handle(63, CallInput::Link(link())).unwrap();
    assert_eq!(
        acts(&out),
        vec![CallOutput::SendRelay(ControlOut::VoiceClose {
            call: tag(&A)
        })]
    );
    // Joining while the link is down: the offer waits, then goes.
    let mut c = calling();
    c.handle(15, CallInput::Link(down)).unwrap();
    assert_eq!(phase(&c), CallPhase::Calling, "the ring goes on");
    peer(&mut c, 16, CallMessage::Accept { call: A });
    let out = media(
        &mut c,
        17,
        MediaEvent::Signal(MediaSignalOut::Publish {
            offer: "v=0".into(),
        }),
    );
    assert_eq!(acts(&out), vec![]);
    let out = c.handle(18, CallInput::Link(link())).unwrap();
    assert_eq!(
        acts(&out),
        vec![CallOutput::SendRelay(ControlOut::VoiceOpen {
            call: tag(&A),
            sdp: "v=0".into()
        })]
    );
    // A ring whose link drops goes on, and times out as ever.
    let mut c = calling();
    c.handle(15, CallInput::Link(down)).unwrap();
    let out = c.handle(10 + RING_FOR, CallInput::Tick).unwrap();
    assert!(acts(&out).contains(&CallOutput::SendPeer(CallMessage::End {
        call: A,
        why: CallEndWhy::NoAnswer
    })));
    assert_eq!(c.view().notice, Some(CallNotice::NoAnswer));
    // Ringing here: the prompt stays.
    let mut c = ready();
    peer(&mut c, 0, CallMessage::Request { call: A });
    c.handle(1, CallInput::Link(down)).unwrap();
    assert_eq!(phase(&c), CallPhase::Ringing);
    // Asking the relay: that answer is lost with the link.
    let mut c = ready();
    press(&mut c, 0, CallAction::Talk);
    let out = c.handle(1, CallInput::Link(down)).unwrap();
    assert_eq!(acts(&out), vec![]);
    assert_eq!(c.view().notice, Some(CallNotice::Dropped));
    // At most a few messages wait; the oldest go first.
    let mut c = in_call();
    c.handle(60, CallInput::Link(down)).unwrap();
    for i in 0..12 {
        media(
            &mut c,
            61,
            MediaEvent::Signal(MediaSignalOut::Answer {
                sdp: format!("v=0 {i}"),
            }),
        );
    }
    let out = c.handle(70, CallInput::Link(link())).unwrap();
    let sent: Vec<String> = acts(&out)
        .into_iter()
        .filter_map(|o| match o {
            CallOutput::SendRelay(ControlOut::VoiceAnswer { sdp, .. }) => Some(sdp),
            _ => None,
        })
        .collect();
    assert_eq!(sent.len(), 8);
    assert_eq!(sent[0], "v=0 4");
    assert_eq!(sent[7], "v=0 11");
}

/// docs/voice-channel-plan.md §4.6, as the owner chose it (2026-12-12): lost
/// media shows "Reconnecting voice…"; a new session after 2 s, then 4, 8,
/// 16, 16 s; nobody accepts again; back in the call when it connects;
/// "Voice was lost." on both sides after 60 s.
#[test]
fn lost_voice_reconnects_on_a_schedule_and_gives_up_after_a_minute() {
    let mut c = in_call();
    assert!(c.view().hearing);
    let out = media(&mut c, 100, MediaEvent::Reconnecting);
    assert_eq!(acts(&out), vec![]);
    assert_eq!(phase(&c), CallPhase::Reconnecting);
    assert!(!c.view().hearing);
    // Said once: a second loss changes nothing.
    media(&mut c, 101, MediaEvent::Reconnecting);
    let mut attempts = Vec::new();
    let mut now = 100;
    while let Some(at) = c.next_wake() {
        now = at;
        let out = c.handle(now, CallInput::Tick).unwrap();
        for o in acts(&out) {
            match o {
                CallOutput::Replace => {
                    attempts.push(now - 100);
                    // The new offer goes to the relay as voice-replace.
                    let out = media(
                        &mut c,
                        now,
                        MediaEvent::Signal(MediaSignalOut::Replace {
                            offer: format!("v=0 {now}"),
                        }),
                    );
                    assert_eq!(
                        acts(&out),
                        vec![CallOutput::SendRelay(ControlOut::VoiceReplace {
                            call: tag(&A),
                            sdp: format!("v=0 {now}")
                        })]
                    );
                }
                CallOutput::SendPeer(CallMessage::End { why, .. }) => {
                    assert_eq!(why, CallEndWhy::Lost);
                }
                CallOutput::Leave | CallOutput::SendRelay(ControlOut::VoiceClose { .. }) => {}
                other => panic!("{other:?}"),
            }
        }
        if phase(&c) == CallPhase::Idle {
            break;
        }
        assert_eq!(phase(&c), CallPhase::Reconnecting);
    }
    assert_eq!(attempts, vec![2_000, 6_000, 14_000, 30_000, 46_000]);
    assert_eq!(now - 100, RECONNECT_FOR);
    assert_eq!(c.view().notice, Some(CallNotice::Lost));
    assert_eq!(c.next_wake(), None);
    // The friend's side hears of it as "Voice was lost."
    let mut f = in_call();
    peer(
        &mut f,
        200,
        CallMessage::End {
            call: A,
            why: CallEndWhy::Lost,
        },
    );
    assert_eq!(f.view().notice, Some(CallNotice::Lost));

    // Back on the second attempt: in the call again, no new Accept.
    let mut c = in_call();
    media(&mut c, 100, MediaEvent::Reconnecting);
    c.handle(2_100, CallInput::Tick).unwrap();
    c.handle(6_100, CallInput::Tick).unwrap();
    relay(
        &mut c,
        6_200,
        VoiceIn::Answer {
            tag: tag(&A),
            sdp: "v=0 a".into(),
        },
    );
    let out = media(&mut c, 6_300, MediaEvent::Connected);
    assert_eq!(acts(&out), vec![]);
    assert_eq!(phase(&c), CallPhase::InCall);
    // Until the friend is heard again, the not-arriving watch runs.
    assert_eq!(c.next_wake(), Some(6_300 + NOT_ARRIVING));
    media(&mut c, 6_400, MediaEvent::Hearing(true));
    assert_eq!(c.next_wake(), None, "nothing pending");
    // Back by itself before the first attempt (a short blip): no attempt at all.
    let mut c = in_call();
    media(&mut c, 100, MediaEvent::Reconnecting);
    media(&mut c, 1_500, MediaEvent::Connected);
    assert_eq!(phase(&c), CallPhase::InCall);
    assert_eq!(acts(&c.handle(2_100, CallInput::Tick).unwrap()), vec![]);

    // The relay link down too (a new network): the attempts wait for it.
    let mut c = in_call();
    let down = CallLink {
        seated: false,
        ..link()
    };
    c.handle(100, CallInput::Link(down)).unwrap();
    media(&mut c, 100, MediaEvent::Reconnecting);
    assert_eq!(c.next_wake(), Some(100 + RECONNECT_FOR), "only the give-up");
    assert_eq!(acts(&c.handle(2_100, CallInput::Tick).unwrap()), vec![]);
    c.handle(5_000, CallInput::Link(link())).unwrap();
    assert_eq!(c.next_wake(), Some(2_100), "due now");
    let out = c.handle(5_001, CallInput::Tick).unwrap();
    assert_eq!(acts(&out), vec![CallOutput::Replace]);

    // Hanging up while reconnecting ends it as ever.
    let mut c = in_call();
    media(&mut c, 100, MediaEvent::Reconnecting);
    let out = press(&mut c, 200, CallAction::HangUp);
    assert!(acts(&out).contains(&CallOutput::Leave));
    assert_eq!(c.view().notice, Some(CallNotice::Ended));
    assert_eq!(c.next_wake(), None);
    // Leaving the room while reconnecting ends it.
    let mut c = in_call();
    media(&mut c, 100, MediaEvent::Reconnecting);
    let out = c.handle(200, CallInput::Closed).unwrap();
    assert!(acts(&out).contains(&CallOutput::Leave));
    // A call that never connected is never reconnected.
    let mut c = calling();
    peer(&mut c, 20, CallMessage::Accept { call: A });
    media(&mut c, 21, MediaEvent::Reconnecting);
    assert_eq!(phase(&c), CallPhase::Connecting);
    assert_eq!(c.next_wake(), Some(20 + CONNECT_WAIT));
}

/// "Your friend's voice is not arriving" after 10 s without it; the
/// friend's side is asked to connect again (at most three times, 20 s
/// apart), and does so at once, without asking anyone. An app asked about a
/// call it no longer has (it restarted) ends it, so nobody stays in a call
/// alone.
#[test]
fn the_friends_voice_not_arriving_is_said_and_the_friend_reconnects() {
    let mut c = in_call();
    media(&mut c, 100, MediaEvent::Hearing(false));
    assert!(!c.view().not_arriving);
    assert_eq!(c.next_wake(), Some(100 + NOT_ARRIVING));
    let out = c.handle(100 + NOT_ARRIVING, CallInput::Tick).unwrap();
    assert_eq!(
        acts(&out),
        vec![CallOutput::SendPeer(CallMessage::Reconnect { call: A })]
    );
    assert!(c.view().not_arriving);
    assert_eq!(phase(&c), CallPhase::InCall, "still in the call");
    let mut asked = 1;
    let mut now = 100 + NOT_ARRIVING;
    while let Some(at) = c.next_wake() {
        now = at;
        asked += acts(&c.handle(now, CallInput::Tick).unwrap()).len();
    }
    assert_eq!(asked, usize::from(MAX_ASKS));
    assert_eq!(now, 100 + NOT_ARRIVING + 2 * ASK_AGAIN);
    // Heard again: the line goes.
    media(&mut c, now + 1, MediaEvent::Hearing(true));
    assert!(!c.view().not_arriving);
    // A paused friend's app still sends a small update every 400 ms: nothing
    // arriving then is a fault too, and the friend is asked; the window
    // shows "paused", not "not arriving".
    let mut c = in_call();
    peer(
        &mut c,
        100,
        CallMessage::Pause {
            call: A,
            paused: true,
        },
    );
    media(&mut c, 101, MediaEvent::Hearing(false));
    let out = c.handle(101 + NOT_ARRIVING, CallInput::Tick).unwrap();
    assert_eq!(
        acts(&out),
        vec![CallOutput::SendPeer(CallMessage::Reconnect { call: A })]
    );
    assert!(!c.view().not_arriving);
    assert!(c.view().friend_paused);
    // The friend's side: asked, it makes a new session at once.
    let mut f = in_call();
    let out = peer(&mut f, 300, CallMessage::Reconnect { call: A });
    assert_eq!(acts(&out), vec![CallOutput::Replace]);
    assert_eq!(phase(&f), CallPhase::Reconnecting);
    // Asked again meanwhile: nothing more.
    assert_eq!(
        acts(&peer(&mut f, 301, CallMessage::Reconnect { call: A })),
        vec![]
    );
    media(&mut f, 900, MediaEvent::Connected);
    assert_eq!(phase(&f), CallPhase::InCall);
    // Asked about a call this app does not have: it is ended for the friend.
    let mut f = ready();
    let out = peer(&mut f, 10, CallMessage::Reconnect { call: B });
    assert_eq!(
        acts(&out),
        vec![CallOutput::SendPeer(CallMessage::End {
            call: B,
            why: CallEndWhy::HangUp
        })]
    );
}

/// The friend's app away (its window closed, its computer off) for a
/// minute during a call: "Voice was lost." here; the friend is told when it
/// comes back. Back within the minute: nothing happens.
#[test]
fn a_friend_away_for_a_minute_loses_the_call() {
    let away = CallLink {
        friend_here: false,
        ..link()
    };
    let mut c = in_call();
    c.handle(100, CallInput::Link(away)).unwrap();
    assert_eq!(c.next_wake(), Some(100 + RECONNECT_FOR));
    c.handle(30_000, CallInput::Link(link())).unwrap();
    assert_eq!(c.next_wake(), None, "back in time");
    c.handle(40_000, CallInput::Link(away)).unwrap();
    let out = c.handle(40_000 + RECONNECT_FOR, CallInput::Tick).unwrap();
    assert_eq!(
        acts(&out),
        vec![
            CallOutput::SendPeer(CallMessage::End {
                call: A,
                why: CallEndWhy::Lost
            }),
            CallOutput::Leave,
            CallOutput::SendRelay(ControlOut::VoiceClose { call: tag(&A) })
        ]
    );
    assert_eq!(c.view().notice, Some(CallNotice::Lost));
    // While we are not seated ourselves, the relay's word is old: no clock.
    let mut c = in_call();
    c.handle(
        100,
        CallInput::Link(CallLink {
            seated: false,
            friend_here: false,
            ..link()
        }),
    )
    .unwrap();
    assert_eq!(c.next_wake(), None);
}

#[test]
fn the_room_ending_or_leaving_ends_the_call() {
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
        (CallAction::VoiceOff, "There is no call to turn on or off."),
        (CallAction::VoiceOn, "There is no call to turn on or off."),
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
        Just(CallAction::VoiceOff),
        Just(CallAction::VoiceOn),
        Just(CallAction::Dismiss),
    ];
    let why = prop_oneof![
        Just(CallEndWhy::HangUp),
        Just(CallEndWhy::NoAnswer),
        Just(CallEndWhy::Failed),
        Just(CallEndWhy::Lost)
    ];
    let message = prop_oneof![
        any_call().prop_map(|call| CallMessage::Request { call }),
        any_call().prop_map(|call| CallMessage::Accept { call }),
        any_call().prop_map(|call| CallMessage::Decline { call }),
        (any_call(), why).prop_map(|(call, why)| CallMessage::End { call, why }),
        (any_call(), any::<bool>()).prop_map(|(call, paused)| CallMessage::Pause { call, paused }),
        any_call().prop_map(|call| CallMessage::Reconnect { call }),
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
        Just(MediaEvent::Reconnecting),
        Just(MediaEvent::Hearing(true)),
        Just(MediaEvent::Hearing(false)),
        Just(MediaEvent::Failed(MediaProblem::CannotConnect)),
        Just(MediaEvent::Signal(MediaSignalOut::Publish {
            offer: "o".into()
        })),
        Just(MediaEvent::Signal(MediaSignalOut::Replace {
            offer: "r".into()
        })),
    ];
    let link = (any::<bool>(), any::<bool>(), any::<bool>(), any::<bool>()).prop_map(
        |(playing, seated, voice, here)| {
            CallInput::Link(CallLink {
                playing,
                seated,
                relay_voice: voice,
                friend_calls: Some(true),
                friend_here: here,
                relay_now: Some(1_000_000),
            })
        },
    );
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

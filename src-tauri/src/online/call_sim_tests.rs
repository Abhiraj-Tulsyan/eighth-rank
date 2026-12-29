//! Calls between two simulated apps through the relay model (sim.rs): the
//! real sessions and call machines, the relay's voice signalling (contract
//! §11) with a stand-in for Cloudflare, and a seeded network that delays,
//! cuts, duplicates and reorders, restarts the relay and crashes the apps.
//! Whatever the people press and whatever the network does, the two sides
//! never end up in different calls, never open two voice channels at once,
//! and calls never break the game.

use super::*;
use crate::online::call::{CallAction, CallPhase};
use crate::online::message::CallId;

fn with_voice(mut net: Net) -> Net {
    net.relay.voice = Some(VoiceModel::On);
    // The relay's flag comes with the next `resumed`: reconnect both now.
    for app in 0..2 {
        net.cut_now(app, 1, 2);
    }
    net.run_for(15_000);
    net
}

fn phase(net: &Net, app: usize) -> Option<CallPhase> {
    net.apps[app].call.view.as_ref().map(|v| v.phase)
}

fn current(net: &Net, app: usize) -> Option<CallId> {
    net.apps[app].call.machine.current()
}

/// The two sides agree: both out of any call, or both in the same one.
fn agree(net: &Net) -> Result<(), String> {
    let (a, b) = (phase(net, 0), phase(net, 1));
    let idle = |p: Option<CallPhase>| p.is_none_or(|p| p == CallPhase::Idle);
    if idle(a) && idle(b) {
        return Ok(());
    }
    if a == Some(CallPhase::InCall)
        && b == Some(CallPhase::InCall)
        && current(net, 0) == current(net, 1)
    {
        return Ok(());
    }
    Err(format!(
        "the apps disagree: A {a:?} {:?}, B {b:?} {:?}",
        current(net, 0),
        current(net, 1)
    ))
}

#[test]
fn a_call_through_the_simulated_relay_connects_and_hangs_up() {
    let mut net = with_voice(Net::started(7, (20, 80)));
    net.call_press(0, CallAction::Talk).unwrap();
    net.run_for(2_000);
    assert_eq!(phase(&net, 1), Some(CallPhase::Ringing));
    assert_eq!(phase(&net, 0), Some(CallPhase::Calling));
    assert!(net.apps[0].call.joins.is_empty() && net.apps[1].call.joins.is_empty());
    net.call_press(1, CallAction::Accept).unwrap();
    net.run_for(2_000);
    assert_eq!(phase(&net, 0), Some(CallPhase::InCall));
    assert_eq!(phase(&net, 1), Some(CallPhase::InCall));
    assert_eq!(net.apps[0].call.joins, net.apps[1].call.joins);
    net.call_press(1, CallAction::HangUp).unwrap();
    net.run_for(2_000);
    assert_eq!(phase(&net, 0), Some(CallPhase::Idle));
    assert_eq!(phase(&net, 1), Some(CallPhase::Idle));
    assert!(net.apps[0].call.media.is_none() && net.apps[1].call.media.is_none());
    // The game goes on.
    net.send_now(
        0,
        OnlineMessage::Move {
            ply: 0,
            uci: "e2e4".into(),
            think_ms: 10,
            board: sim_board(&["e2e4".into()]),
        },
    )
    .unwrap();
    net.run_for(2_000);
    assert_eq!(net.window_view(1, 1).len(), 1);
}

#[test]
fn both_pressing_talk_at_once_make_one_call_with_one_channel_each() {
    for seed in 0..40 {
        let mut net = with_voice(Net::started(seed, (10, 300)));
        net.call_press(0, CallAction::Talk).unwrap();
        net.call_press(1, CallAction::Talk).unwrap();
        net.run_for(5_000);
        assert_eq!(phase(&net, 0), Some(CallPhase::InCall), "seed {seed}");
        assert_eq!(phase(&net, 1), Some(CallPhase::InCall), "seed {seed}");
        assert_eq!(current(&net, 0), current(&net, 1), "seed {seed}");
        assert_eq!(net.apps[0].call.joins.len(), 1, "seed {seed}");
        assert_eq!(net.apps[1].call.joins.len(), 1, "seed {seed}");
    }
}

#[test]
fn decline_no_answer_and_calling_again() {
    let mut net = with_voice(Net::started(11, (20, 80)));
    net.call_press(0, CallAction::Talk).unwrap();
    net.run_for(1_500);
    net.call_press(1, CallAction::Decline).unwrap();
    net.run_for(1_500);
    assert_eq!(phase(&net, 0), Some(CallPhase::Idle));
    // No answer: the ring stops on both sides after 30 s.
    net.call_press(0, CallAction::Talk).unwrap();
    net.run_for(1_500);
    assert_eq!(phase(&net, 1), Some(CallPhase::Ringing));
    net.run_for(31_000);
    assert_eq!(phase(&net, 0), Some(CallPhase::Idle));
    assert_eq!(phase(&net, 1), Some(CallPhase::Idle));
    // And again: this time it is answered.
    net.call_press(1, CallAction::Talk).unwrap();
    net.run_for(1_500);
    net.call_press(0, CallAction::Accept).unwrap();
    net.run_for(1_500);
    agree(&net).unwrap();
    assert_eq!(phase(&net, 0), Some(CallPhase::InCall));
    assert!(net.apps.iter().all(|a| a.call.joins.len() == 1));
}

#[test]
fn a_crash_during_a_call_ends_it_on_both_sides() {
    let mut net = with_voice(Net::started(19, (20, 80)));
    net.call_press(0, CallAction::Talk).unwrap();
    net.run_for(1_500);
    net.call_press(1, CallAction::Accept).unwrap();
    net.run_for(1_500);
    assert_eq!(phase(&net, 1), Some(CallPhase::InCall));
    net.crash_now(1);
    net.run_for(30_000);
    agree(&net).unwrap();
    assert_eq!(phase(&net, 0), Some(CallPhase::Idle));
    // B is back in the game and can call again.
    net.call_press(1, CallAction::Talk).unwrap();
    net.run_for(2_000);
    net.call_press(0, CallAction::Accept).unwrap();
    net.run_for(2_000);
    assert_eq!(phase(&net, 0), Some(CallPhase::InCall));
    agree(&net).unwrap();
}

/// Both apps in a call, hearing each other.
fn in_call(seed: u64) -> Net {
    let mut net = with_voice(Net::started(seed, (20, 80)));
    net.call_press(0, CallAction::Talk).unwrap();
    net.run_for(1_500);
    net.call_press(1, CallAction::Accept).unwrap();
    net.run_for(2_000);
    for app in 0..2 {
        assert_eq!(phase(&net, app), Some(CallPhase::InCall), "seed {seed}");
        assert!(hearing(&net, app), "seed {seed}: app {app} hears");
    }
    net
}

fn hearing(net: &Net, app: usize) -> bool {
    net.apps[app].call.view.as_ref().is_some_and(|v| v.hearing)
}

fn notice(net: &Net, app: usize) -> Option<crate::online::call::CallNotice> {
    net.apps[app].call.view.as_ref().and_then(|v| v.notice)
}

/// The game still works: a move from each side arrives.
fn game_goes_on(net: &mut Net) {
    let before = net.window_view(1, 1).len();
    net.send_now(
        0,
        OnlineMessage::Move {
            ply: 0,
            uci: "e2e4".into(),
            think_ms: 10,
            board: sim_board(&["e2e4".into()]),
        },
    )
    .unwrap();
    net.run_for(3_000);
    assert_eq!(net.window_view(1, 1).len(), before + 1, "the move arrived");
}

/// The owner's 0.7.0 choice: a Wi-Fi blip, a switch to a hotspot or a
/// laptop sleep does not end the call. A's voice network goes dark for 9 s:
/// A says "Reconnecting voice…" and makes new sessions on the schedule; once
/// the network is back one connects and both hear each other again, with no
/// new Accept and no new channel.
#[test]
fn a_lost_voice_network_reconnects_by_itself() {
    for seed in 0..20 {
        let mut net = in_call(seed);
        net.block_media(0, true);
        net.run_for(5_000);
        assert_eq!(phase(&net, 0), Some(CallPhase::Reconnecting), "seed {seed}");
        assert!(!hearing(&net, 1), "seed {seed}: B no longer hears A");
        net.run_for(4_000);
        net.block_media(0, false);
        // The next attempt (4 or 8 s apart) connects.
        net.run_for(12_000);
        for app in 0..2 {
            assert_eq!(
                phase(&net, app),
                Some(CallPhase::InCall),
                "seed {seed}: {app}"
            );
            assert!(hearing(&net, app), "seed {seed}: app {app} hears again");
            assert_eq!(net.apps[app].call.joins.len(), 1, "no new call");
        }
        assert!(net.apps[0].call.replaces >= 2, "seed {seed}");
        assert_eq!(net.apps[1].call.replaces, 0, "seed {seed}: B never lost it");
        agree(&net).unwrap();
        game_goes_on(&mut net);
    }
}

/// Both sides lose their voice network at once (the SFU unreachable for
/// both): each reconnects for itself and both hear each other again.
#[test]
fn both_sides_losing_voice_at_once_both_reconnect() {
    for seed in 0..20 {
        let mut net = in_call(100 + seed);
        net.block_media(0, true);
        net.block_media(1, true);
        net.run_for(7_000);
        for app in 0..2 {
            assert_eq!(
                phase(&net, app),
                Some(CallPhase::Reconnecting),
                "seed {seed}"
            );
        }
        net.block_media(0, false);
        net.block_media(1, false);
        net.run_for(20_000);
        for app in 0..2 {
            assert_eq!(
                phase(&net, app),
                Some(CallPhase::InCall),
                "seed {seed}: {app}"
            );
            assert!(hearing(&net, app), "seed {seed}: app {app}");
        }
        agree(&net).unwrap();
    }
}

/// A network that never comes back: "Voice was lost." on both sides after
/// a minute; the game goes on, and a new call works once the network does.
#[test]
fn voice_that_never_comes_back_is_lost_on_both_sides_and_the_game_goes_on() {
    let mut net = in_call(201);
    net.block_media(0, true);
    net.run_for(4_000 + 59_000);
    assert_eq!(phase(&net, 0), Some(CallPhase::Reconnecting));
    net.run_for(3_000);
    for app in 0..2 {
        assert_eq!(phase(&net, app), Some(CallPhase::Idle), "{app}");
        assert_eq!(
            notice(&net, app),
            Some(crate::online::call::CallNotice::Lost)
        );
        assert!(net.apps[app].call.media.is_none());
    }
    // 2 s, then 4, 8, 16, 16: five attempts in the minute.
    assert_eq!(net.apps[0].call.replaces, 5);
    game_goes_on(&mut net);
    net.block_media(0, false);
    net.call_press(1, CallAction::Talk).unwrap();
    net.run_for(1_500);
    net.call_press(0, CallAction::Accept).unwrap();
    net.run_for(2_000);
    assert_eq!(phase(&net, 0), Some(CallPhase::InCall));
    agree(&net).unwrap();
}

/// A network that blocks voice from the start (some office, college or
/// hotel Wi-Fi): A cannot connect and says why, B is told its friend's
/// network blocked the call; nothing is ever reconnected, and the game is
/// untouched.
#[test]
fn a_network_that_blocks_voice_from_the_start_says_so_on_both_sides() {
    use crate::online::call::CallNotice;
    let mut net = with_voice(Net::started(301, (20, 80)));
    net.block_media(0, true);
    net.call_press(0, CallAction::Talk).unwrap();
    net.run_for(1_500);
    net.call_press(1, CallAction::Accept).unwrap();
    net.run_for(2_000);
    assert_eq!(phase(&net, 0), Some(CallPhase::Connecting));
    net.run_for(30_000);
    assert_eq!(notice(&net, 0), Some(CallNotice::Network));
    assert_eq!(notice(&net, 1), Some(CallNotice::FriendFailed));
    for app in 0..2 {
        assert_eq!(phase(&net, app), Some(CallPhase::Idle));
        assert!(net.apps[app].call.media.is_none());
        assert_eq!(net.apps[app].call.replaces, 0, "never reconnected");
    }
    assert!(net.trace.iter().all(|l| !l.contains("Reconnecting")));
    game_goes_on(&mut net);
}

/// The relay link drops during a call (the game resumes it): the call
/// goes on, both still hear each other, nobody pressed anything. A relay
/// restart likewise: the room finds the call in the ledger when the seats
/// come back.
#[test]
fn the_relay_link_dropping_or_the_relay_restarting_keeps_the_call() {
    for seed in 0..10 {
        let mut net = in_call(400 + seed);
        net.cut_now(0, 50, 3_000);
        net.run_for(20_000);
        for app in 0..2 {
            assert_eq!(phase(&net, app), Some(CallPhase::InCall), "seed {seed}");
            assert!(hearing(&net, app), "seed {seed}");
            assert_eq!(net.apps[app].call.joins.len(), 1);
        }
        net.restart_relay_now();
        net.run_for(20_000);
        for app in 0..2 {
            assert_eq!(phase(&net, app), Some(CallPhase::InCall), "seed {seed}");
        }
        // Voice lost now, while the relay link is down too (a new network):
        // the attempts wait for the link and then succeed.
        net.block_media(1, true);
        net.cut_now(1, 50, 2_000);
        net.run_for(6_000);
        net.block_media(1, false);
        net.run_for(25_000);
        for app in 0..2 {
            assert_eq!(
                phase(&net, app),
                Some(CallPhase::InCall),
                "seed {seed}: {app}"
            );
            assert!(hearing(&net, app), "seed {seed}: {app}");
        }
        // Then the call ends as ever.
        net.call_press(0, CallAction::HangUp).unwrap();
        net.run_for(3_000);
        agree(&net).unwrap();
        assert_eq!(phase(&net, 1), Some(CallPhase::Idle));
    }
}

/// A drop during ringing: there is no voice to reconnect; the request and
/// its answer are resent when the link is back, or the ring times out.
#[test]
fn a_drop_while_ringing_reconnects_nothing_and_the_ring_ends_as_ever() {
    let mut net = with_voice(Net::started(501, (20, 80)));
    net.call_press(0, CallAction::Talk).unwrap();
    net.run_for(1_500);
    assert_eq!(phase(&net, 1), Some(CallPhase::Ringing));
    net.cut_now(1, 50, 1_000);
    net.run_for(5_000);
    assert_eq!(phase(&net, 1), Some(CallPhase::Ringing), "the prompt stays");
    net.call_press(1, CallAction::Accept).unwrap();
    net.run_for(5_000);
    agree(&net).unwrap();
    assert_eq!(phase(&net, 0), Some(CallPhase::InCall));
    net.call_press(0, CallAction::HangUp).unwrap();
    net.run_for(2_000);
    // Unanswered: both stop at 30 s.
    net.call_press(0, CallAction::Talk).unwrap();
    net.run_for(1_500);
    net.cut_now(0, 50, 1_000);
    net.run_for(35_000);
    agree(&net).unwrap();
    assert_eq!(phase(&net, 0), Some(CallPhase::Idle));
    assert!(net.apps.iter().all(|a| a.call.replaces == 0));
}

/// Hanging up, or leaving the room, while reconnecting ends the call on
/// both sides at once; the game ending (a resignation) does not: the call
/// belongs to the room.
#[test]
fn hang_up_leave_or_the_game_ending_during_reconnect() {
    let mut net = in_call(601);
    net.block_media(0, true);
    net.run_for(6_000);
    assert_eq!(phase(&net, 0), Some(CallPhase::Reconnecting));
    net.call_press(1, CallAction::HangUp).unwrap();
    net.run_for(2_000);
    agree(&net).unwrap();
    assert_eq!(phase(&net, 0), Some(CallPhase::Idle));
    // The game ends while reconnecting: the call goes on and comes back.
    let mut net = in_call(602);
    net.block_media(0, true);
    net.run_for(6_000);
    net.send_now(1, OnlineMessage::Resign).unwrap();
    net.run_for(2_000);
    assert_eq!(phase(&net, 0), Some(CallPhase::Reconnecting));
    net.block_media(0, false);
    net.run_for(20_000);
    for app in 0..2 {
        assert_eq!(phase(&net, app), Some(CallPhase::InCall), "{app}");
    }
    // Leaving the room while reconnecting: over on both sides.
    net.block_media(1, true);
    net.run_for(6_000);
    assert_eq!(phase(&net, 1), Some(CallPhase::Reconnecting));
    net.leave_now(1);
    net.run_for(5_000);
    // The room is over for both (A: "your friend left"): no call, no channel.
    for app in 0..2 {
        assert_eq!(net.apps[app].call.machine.current(), None, "{app}");
        assert!(net.apps[app].call.media.is_none(), "{app}");
    }
}

/// The friend's voice stops arriving although the friend's side looks fine
/// to itself (its answer to the SFU's offer was lost on the way): after
/// 10 s "Your friend's voice is not arriving", and the friend is asked to
/// connect again; its new session is offered here, and it is heard again.
#[test]
fn a_friend_whose_voice_does_not_arrive_is_asked_to_reconnect() {
    let mut net = in_call(701);
    // B stops hearing A (its subscription broke, A does not know).
    net.apps[1].call.listening_to = Some("nothing".into());
    net.run_for(5_000);
    assert!(!hearing(&net, 1));
    assert!(!net.apps[1].call.view.as_ref().unwrap().not_arriving);
    net.run_for(7_000);
    // A was asked, made a new session, and is heard again.
    assert_eq!(net.apps[0].call.replaces, 1);
    net.run_for(5_000);
    for app in 0..2 {
        assert_eq!(phase(&net, app), Some(CallPhase::InCall), "{app}");
        assert!(hearing(&net, app), "{app}");
    }
    assert!(!net.apps[1].call.view.as_ref().unwrap().not_arriving);
}

/// A replacement while everything works (the friend asked, or a forced one
/// as the live test makes): the call says "Reconnecting voice…", is back in
/// the call, and hears again (found through Cloudflare: the call stayed "not
/// arriving" although the sound flowed, because "heard" was never said again).
#[test]
fn a_replacement_while_all_is_well_comes_back_hearing() {
    let mut net = in_call(801);
    let generation = net.apps[0].call.generation;
    // As the friend's ask does: A replaces at once.
    let call = current(&net, 0).unwrap();
    net.apps[0]
        .call
        .pending
        .push_back(crate::online::call::CallInput::Peer {
            stamp: u64::MAX / 2,
            message: crate::online::message::CallMessage::Reconnect { call },
        });
    // (A press makes the app take what waits for its call machine now.)
    net.call_press(0, CallAction::Dismiss).unwrap();
    net.run_for(300);
    assert!(net.apps[0].call.generation > generation, "a new connection");
    net.run_for(5_000);
    for app in 0..2 {
        assert_eq!(phase(&net, app), Some(CallPhase::InCall), "{app}");
        assert!(hearing(&net, app), "app {app} hears again");
        assert!(!net.apps[app].call.view.as_ref().unwrap().not_arriving);
    }
    net.run_for(15_000);
    assert_eq!(net.apps[0].call.replaces, 1, "no more replacements");
    assert_eq!(net.apps[1].call.replaces, 0);
}

/// What the people do: any press, at any time, by either.
fn press_at_random(net: &mut Net, dice: &mut Dice) {
    let app = dice.between(0, 2) as usize;
    let action = match dice.between(0, 10) {
        0..=2 => CallAction::Talk,
        3..=4 => CallAction::Accept,
        5 => CallAction::Decline,
        6..=7 => CallAction::HangUp,
        8 => CallAction::VoiceOff,
        _ => CallAction::VoiceOn,
    };
    let _ = net.call_press(app, action);
}

fn rough() -> Faults {
    Faults {
        latency: (10, 400),
        cut: 15,
        notice_max: 20_000,
        restart: 1,
        skew_back: 0,
        skew_max: 2_000,
        crash: 2,
        sleep: 0,
        duplicate: 10,
        late: 10,
    }
}

/// Seeds: 120 by default; `SIM_CALL_SEEDS=n` for more (nightly-style runs).
#[test]
fn random_calls_on_a_rough_network_never_leave_the_two_sides_in_different_calls() {
    let seeds: u64 = std::env::var("SIM_CALL_SEEDS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(120);
    let mut calls_made = 0;
    for seed in 0..seeds {
        let mut net = with_voice(Net::started(1_000 + seed, (10, 300)));
        net.faults = rough();
        let mut dice = Dice::new(seed ^ 0xBEEF);
        for _ in 0..40 {
            press_at_random(&mut net, &mut dice);
            // A voice network goes dark or comes back now and then.
            if dice.between(0, 10) == 0 {
                let app = dice.between(0, 2) as usize;
                let blocked = !net.media_blocked[app];
                net.block_media(app, blocked);
            }
            let gap = dice.between(0, 4_000);
            net.run_for(gap);
        }
        net.heal();
        // Long enough for every ring (30 s), connection wait (25 s) and
        // reconnection (60 s) to end.
        net.run_for(90_000);
        // Nothing left half-way: agreed, and channels open only in a call.
        if let Err(e) = agree(&net) {
            let tail: Vec<&String> = net.trace.iter().rev().take(150).rev().collect();
            panic!(
                "seed {}: {e}\n{}\n{}",
                1_000 + seed,
                net.describe(),
                tail.iter()
                    .map(|l| l.as_str())
                    .collect::<Vec<_>>()
                    .join("\n")
            );
        }
        for app in 0..2 {
            assert_eq!(
                net.apps[app].call.media.is_some(),
                phase(&net, app) == Some(CallPhase::InCall),
                "seed {}: app {app}",
                1_000 + seed
            );
            // Calls never broke the game.
            assert!(
                !net.apps[app].reports.iter().any(|p| matches!(
                    p,
                    super::super::diary::Problem::UnknownMessage
                        | super::super::diary::Problem::LogMismatch
                        | super::super::diary::Problem::Conflict
                        | super::super::diary::Problem::DecryptFailed
                )),
                "seed {}: app {app} reported {:?}",
                1_000 + seed,
                net.apps[app].reports
            );
            calls_made += net.apps[app].call.joins.len();
        }
        // After all that, a call still works.
        if net.apps.iter().all(|a| a.session.is_some()) {
            let _ = net.call_press(0, CallAction::HangUp);
            net.run_for(3_000);
            if net.call_press(0, CallAction::Talk).is_ok() {
                net.run_for(3_000);
                let _ = net.call_press(1, CallAction::Accept);
                net.run_for(3_000);
                if let Err(e) = agree(&net) {
                    let tail: Vec<&String> = net.trace.iter().rev().take(150).rev().collect();
                    panic!(
                        "seed {} (after healing): {e}\n{}\n{}",
                        1_000 + seed,
                        net.describe(),
                        tail.iter()
                            .map(|l| l.as_str())
                            .collect::<Vec<_>>()
                            .join("\n")
                    );
                }
            }
        }
    }
    assert!(
        calls_made > seeds as usize,
        "the people did talk: {calls_made}"
    );
}

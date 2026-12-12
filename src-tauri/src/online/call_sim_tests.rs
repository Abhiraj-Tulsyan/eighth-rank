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

/// What the people do: any press, at any time, by either.
fn press_at_random(net: &mut Net, dice: &mut Dice) {
    let app = dice.between(0, 2) as usize;
    let action = match dice.between(0, 10) {
        0..=2 => CallAction::Talk,
        3..=4 => CallAction::Accept,
        5 => CallAction::Decline,
        6..=7 => CallAction::HangUp,
        8 => CallAction::Mute,
        _ => CallAction::Unmute,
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
            let gap = dice.between(0, 4_000);
            net.run_for(gap);
        }
        net.heal();
        // Long enough for every ring (30 s) and connection wait (25 s) to end.
        net.run_for(70_000);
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

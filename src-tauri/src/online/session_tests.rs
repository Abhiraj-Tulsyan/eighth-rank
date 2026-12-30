//! Session tests: single flows by hand through the relay model, and whole
//! rooms through the simulated network (`sim.rs`) with seeded faults.
//!
//! The CI simulation (`simulated_rooms_*`) plays 10,020 games on Linux: 3,340
//! rooms of three games each (two rematches), on fixed seeds, spread over ten
//! tests so they run side by side; Windows and macOS play the first 1,002. The
//! players chat in them too. Every seed that ever failed is replayed from
//! `sim_regressions.txt` (without chat, so each keeps the story it failed
//! with). A soak on fresh seeds runs by hand:
//! `SIM_FROM=100000 SIM_COUNT=34000 cargo test --release --lib online::session::tests::soak -- --ignored --nocapture`.

use super::*;
use crate::online::diary::{DiaryEvent, Problem};
use crate::online::events::{OnlineEnd, OnlineEvent};
use crate::online::message::OnlineMessage;
use crate::online::relay::Endpoint;
use crate::online::sim::impolite::Ending;
use crate::online::sim::{self, Faults, Net, play_room, play_room_with};

/// The fault mix of a seed: mostly rough, some calm, some with one kind of
/// trouble only, so every path is taken alone and in company.
fn faults_for(seed: u64) -> Faults {
    match seed % 8 {
        0 => Faults::CALM,
        1 => Faults {
            cut: 30,
            notice_max: 40_000,
            ..Faults::CALM
        },
        2 => Faults {
            restart: 15,
            skew_back: 700,
            ..Faults::CALM
        },
        3 => Faults {
            crash: 15,
            ..Faults::CALM
        },
        4 => Faults {
            duplicate: 60,
            late: 60,
            latency: (5, 900),
            ..Faults::CALM
        },
        5 => Faults {
            sleep: 25,
            ..Faults::CALM
        },
        6 => Faults::ROUGH,
        _ => Faults::ROUGH.put_in_order(),
    }
}

const ROOMS_PER_TEST: u64 = 334;
const GAMES_PER_ROOM: u32 = 3;

fn rooms(first: u64, count: u64) -> sim::Outcome {
    let mut total = sim::Outcome::default();
    for seed in first..first + count {
        let o = play_room_with(seed, faults_for(seed), GAMES_PER_ROOM, true);
        total.games += o.games;
        total.plies += o.plies;
        total.messages += o.messages;
        total.chats += o.chats;
        total.chats_opened += o.chats_opened;
        total.chat_lines_shown += o.chat_lines_shown;
        total.chat_refused += o.chat_refused;
        total.chat_dropped += o.chat_dropped;
        total.both_inviting += o.both_inviting;
        total.legacy_rooms += o.legacy_rooms;
        total.frames += o.frames;
        total.resends_with_receipt += o.resends_with_receipt;
        total.rate_drops += o.rate_drops;
        total.quiet_drops += o.quiet_drops;
        total.restarts += o.restarts;
        total.crashes += o.crashes;
        total.reconnects += o.reconnects;
        total.gaps += o.gaps;
        total.resends += o.resends;
    }
    println!("rooms {first}..{}: {total:?}", first + count);
    total
}

/// One block of the CI simulation: 334 rooms of three games on fixed seeds.
fn simulated_block(block: u64) {
    let o = rooms(10_000 + block * ROOMS_PER_TEST, ROOMS_PER_TEST);
    assert_eq!(o.games, ROOMS_PER_TEST as u32 * GAMES_PER_ROOM);
    assert_eq!(
        o.rate_drops, 0,
        "an honest app never goes over the relay's rate"
    );
    assert!(
        o.chats > ROOMS_PER_TEST as usize,
        "the players chatted: {o:?}"
    );
    // Chat asks first: chats were opened and lines shown in them,
    // lines were refused while chat was closed, invitations crossed,
    // and some rooms had an older app (open without asking).
    assert!(o.chats_opened > ROOMS_PER_TEST as usize, "{o:?}");
    assert!(o.chat_lines_shown > ROOMS_PER_TEST as usize, "{o:?}");
    assert!(
        o.chat_refused > 0 && o.both_inviting > 0 && o.chat_dropped > 0,
        "{o:?}"
    );
    assert!(o.legacy_rooms > 0, "{o:?}");
}

/// The first block runs on every system.
#[test]
fn simulated_rooms_0() {
    simulated_block(0);
}

// The other nine run on Linux only (owner, 2026-12-19). The simulation is the
// session's own logic on a simulated network and clock, the same code on every
// system, and a block took about 90 s on Windows. Run them anywhere with
// `cargo test -- --include-ignored simulated_rooms`.
macro_rules! simulated_rooms {
    ($($name:ident: $block:expr),* $(,)?) => {$(
        #[test]
        #[cfg_attr(
            not(target_os = "linux"),
            ignore = "the whole simulation runs on Linux; block 0 runs here"
        )]
        fn $name() {
            simulated_block($block);
        }
    )*};
}

simulated_rooms! {
    simulated_rooms_1: 1,
    simulated_rooms_2: 2,
    simulated_rooms_3: 3,
    simulated_rooms_4: 4,
    simulated_rooms_5: 5,
    simulated_rooms_6: 6,
    simulated_rooms_7: 7,
    simulated_rooms_8: 8,
    simulated_rooms_9: 9,
}

/// Every seed that once failed, replayed with today's code.
#[test]
fn simulated_regressions() {
    let seeds: Vec<u64> = include_str!("sim_regressions.txt")
        .lines()
        .map(|l| l.split('#').next().unwrap_or("").trim())
        .filter(|l| !l.is_empty())
        .map(|l| l.parse().expect("a seed"))
        .collect();
    assert!(seeds.len() >= 10);
    for seed in seeds {
        play_room(seed, Faults::ROUGH, GAMES_PER_ROOM);
    }
}

/// Fresh seeds by hand (`SIM_FROM`, `SIM_COUNT`); add each failing seed to
/// `sim_regressions.txt`.
#[test]
#[ignore]
fn soak() {
    let from = std::env::var("SIM_FROM")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(100_000);
    let count = std::env::var("SIM_COUNT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(1000);
    let o = rooms(from, count);
    println!("{} games, {} plies", o.games, o.plies);
}

/// Replays one seed (`SIM_SEED`) with its whole story.
#[test]
#[ignore]
fn replay_one_seed() {
    let seed = std::env::var("SIM_SEED")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(1);
    let chat = std::env::var("SIM_CHAT").is_ok_and(|v| v == "1");
    let o = play_room_with(seed, faults_for(seed), GAMES_PER_ROOM, chat);
    println!("{o:?}");
}

// ---------------------------------------------------------------------------
// Impolite players (sim_impolite.rs), and the window's rules on their games
// (src/features/online/simTraces.test.ts)
// ---------------------------------------------------------------------------

const IMPOLITE_ROOMS_PER_TEST: u64 = 150;

fn impolite_rooms(first: u64, count: u64) -> sim::Outcome {
    let mut total = sim::Outcome::default();
    for seed in first..first + count {
        let (o, _) = sim::impolite::play_impolite_room(seed, faults_for(seed), GAMES_PER_ROOM);
        total.games += o.games;
        total.plies += o.plies;
        total.messages += o.messages;
        total.rate_drops += o.rate_drops;
        total.reconnects += o.reconnects;
        total.crashes += o.crashes;
        total.restarts += o.restarts;
        total.rudeness.add(&o.rudeness);
    }
    println!("impolite rooms {first}..{}: {total:?}", first + count);
    total
}

macro_rules! impolite_rooms {
    ($($name:ident: $block:expr),* $(,)?) => {$(
        #[test]
        fn $name() {
            let o = impolite_rooms(30_000 + $block * IMPOLITE_ROOMS_PER_TEST, IMPOLITE_ROOMS_PER_TEST);
            assert_eq!(o.games, IMPOLITE_ROOMS_PER_TEST as u32 * GAMES_PER_ROOM);
            assert_eq!(o.rate_drops, 0, "an honest app never goes over the relay's rate");
            // Every kind of rudeness happened.
            let r = o.rudeness;
            for (what, n) in [
                ("moves in the last second", r.last_second),
                ("moves after zero", r.after_zero),
                ("resignations as the flag falls", r.resign_at_flag),
                ("resignations on the friend's turn", r.resign_on_friends_turn),
                ("going away in a scramble", r.away_in_scramble),
                ("draw offers with moves", r.offers),
                ("late accepts", r.accepts),
                ("late declines", r.declines),
                ("flag claims", r.claims),
                ("rematch offers", r.rematch_offers),
                ("accepts of crossing rematch offers", r.crossed_rematch_accepts),
            ] {
                assert!(n > 0, "no {what}: {r:?}");
            }
        }
    )*};
}

impolite_rooms! {
    impolite_rooms_0: 0,
    impolite_rooms_1: 1,
    impolite_rooms_2: 2,
    impolite_rooms_3: 3,
}

/// The sample `pnpm test` replays through the window's rules for both seats
/// (`simTraces.test.ts`): these seeds' traces, gzipped JSON.
const SAMPLE_FROM: u64 = 50_000;

/// The sample's faults: `faults_for` in the relay's order ([`Faults::put_in_order`]). Rooms out of
/// it stay in the Rust simulation (`impolite_rooms_*`, `simulated_rooms_*`), which checks that both
/// apps still end every game with the same game.
fn sample_faults_for(seed: u64) -> Faults {
    faults_for(seed).put_in_order()
}
const SAMPLE_COUNT: u64 = 60;
/// Rooms with chat where a win on time was final before the friend's move, made in time, was here:
/// a chat line sent twice had put the horizon too late (`GameLog::peer_horizon`).
const SAMPLE_ALSO: [u64; 3] = [100_505, 103_963, 104_017];

fn sample_path() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("src")
        .join("test")
        .join("fixtures")
        .join("online-sim-traces.json.gz")
}

/// The committed sample is what this code plays: a change to the session,
/// the relay model or the players changes it, and the sample must be made
/// again (`UPDATE_SIM_TRACES=1`), so `pnpm test` runs today's games through
/// the window's rules.
#[test]
fn the_impolite_sample_is_current() {
    use std::io::{Read, Write};
    let seeds = (SAMPLE_FROM..SAMPLE_FROM + SAMPLE_COUNT).chain(SAMPLE_ALSO);
    let traces = sim::impolite::impolite_traces(seeds, sample_faults_for);
    let path = sample_path();
    if std::env::var("UPDATE_SIM_TRACES").is_ok_and(|v| v == "1") {
        let file = std::fs::File::create(&path).unwrap();
        let mut gz = flate2::write::GzEncoder::new(file, flate2::Compression::best());
        gz.write_all(&serde_json::to_vec(&traces).unwrap()).unwrap();
        gz.finish().unwrap();
        return;
    }
    let bytes =
        std::fs::read(&path).expect("the sample (src/test/fixtures/online-sim-traces.json.gz)");
    let mut text = String::new();
    flate2::read::GzDecoder::new(&bytes[..])
        .read_to_string(&mut text)
        .unwrap();
    let committed: serde_json::Value = serde_json::from_str(&text).unwrap();
    let rooms = |v: &serde_json::Value| v["rooms"].as_array().cloned().unwrap_or_default();
    let (now, then) = (rooms(&traces), rooms(&committed));
    let first = now
        .iter()
        .zip(&then)
        .position(|(a, b)| a != b)
        .map(|i| now[i]["seed"].clone());
    assert!(
        now == then,
        "the impolite sample changed (first at seed {first:?}, {} rooms now, {} committed): make it again with \
         `UPDATE_SIM_TRACES=1 cargo test --manifest-path src-tauri/Cargo.toml --features talk/testing --lib \
         online::session::tests::the_impolite_sample_is_current`, then `pnpm test` replays it through log.ts",
        now.len(),
        then.len()
    );
}

/// Replays one impolite seed (`SIM_SEED`) with its whole story, and writes
/// its trace to `SIM_TRACE_OUT` if set (with the sample's faults, so a
/// sample seed plays the same room).
#[test]
#[ignore]
fn replay_one_impolite_seed() {
    let seed = std::env::var("SIM_SEED")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(1);
    let (o, trace) =
        sim::impolite::play_impolite_room(seed, sample_faults_for(seed), GAMES_PER_ROOM);
    println!("{o:?}");
    if let Ok(path) = std::env::var("SIM_TRACE_OUT") {
        let all = serde_json::json!({ "format": 1, "rooms": [trace] });
        std::fs::write(path, serde_json::to_vec(&all).unwrap()).unwrap();
    }
}

#[test]
fn a_calm_room_plays_three_games_and_both_logs_agree() {
    let o = play_room(8, Faults::CALM, 3);
    assert_eq!(o.games, 3);
    assert!(o.plies >= 18, "{o:?}");
    assert_eq!(
        o.restarts + u64::from(o.crashes) + u64::from(o.reconnects),
        0
    );
}

// ---------------------------------------------------------------------------
// Research findings (docs/online-testing.md), one scenario each
// ---------------------------------------------------------------------------

/// The moves the scripted games play, in turn.
const LINE: [&str; 4] = ["e2e4", "e7e5", "g1f3", "b8c6"];

/// The simulated board after the scripted line's first `plies` moves.
fn board_after(plies: u32) -> String {
    let line: Vec<String> = (0..plies)
        .map(|p| LINE[p as usize % 4].to_owned())
        .collect();
    sim::sim_board(&line)
}

fn mv(ply: u32) -> OnlineMessage {
    OnlineMessage::Move {
        ply,
        uci: LINE[ply as usize % 4].into(),
        think_ms: 1000,
        board: board_after(ply + 1),
    }
}

fn agree(net: &Net, game: u32) {
    let a = net.view(0, game).unwrap();
    let b = net.view(1, game).unwrap();
    assert_eq!(a, b, "seed {}", net.seed);
}

#[test]
fn a_lost_sync_leaves_no_gap_and_nothing_waits() {
    // Syncs are unsequenced: losing them loses nothing.
    let mut net = Net::started(11, (30, 30));
    net.relay.drop_syncs = 50;
    net.send_now(0, mv(0)).unwrap();
    net.run_for(60_000); // a long think: only syncs travel, and are lost
    net.send_now(1, mv(1)).unwrap();
    net.run_for(5_000);
    for app in 0..2 {
        let log = net.apps[app].session.as_ref().unwrap().log(1).unwrap();
        assert!(log.buffered.is_empty());
    }
    net.relay.drop_syncs = 0;
    net.run_for(40_000);
    agree(&net, 1);
    for app in 0..2 {
        let log = net.apps[app].session.as_ref().unwrap().log(1).unwrap();
        assert_eq!(log.unacked_count(), 0);
    }
}

#[test]
fn after_a_sleep_a_flag_waits_for_proof_that_nothing_was_missed() {
    // A (creator, White) moves; A's laptop sleeps; B moves into A's dead line
    // (the relay still thinks A is there). A wakes much later and asks at
    // once: its horizon must stay below B's move until B's move is held, so
    // A cannot see a flag fall that did not.
    let mut net = Net::started(12, (40, 40));
    net.send_now(0, mv(0)).unwrap();
    net.run_for(2_000);
    net.send_now(1, mv(1)).unwrap();
    net.run_for(2_000);
    net.send_now(0, mv(2)).unwrap();
    net.run_for(2_000);
    net.sleep_now(0, 180_000);
    net.relay.void = Some(0);
    net.run_for(10_000);
    let b_move = net.send_now(1, mv(3)).unwrap();
    let b_sent_at = sim::EPOCH + net.now;
    net.run_for(1_000);
    net.cut_now(0, 60_000, 171_000);
    net.relay.void = None;
    net.run_for(171_000);
    let claim = net.send_now(0, OnlineMessage::FlagClaim).unwrap();
    assert_eq!(claim.seq, 0, "a claim is an asking sync, not logged");
    let mut passed_without_move = false;
    for _ in 0..600 {
        net.run_for(100);
        let s = net.apps[0].session.as_ref().unwrap();
        let held = s.log(1).unwrap().recv_upto() >= b_move.seq;
        if !held && s.horizon(1).is_some_and(|h| h >= b_sent_at) {
            passed_without_move = true;
        }
        if held {
            break;
        }
    }
    assert!(
        !passed_without_move,
        "the horizon passed B's move before A held it"
    );
    net.run_for(60_000);
    agree(&net, 1);
    let view = net.view(0, 1).unwrap();
    let b = view
        .iter()
        .find(|e| e.0 == crate::online::Role::Joiner && e.1 == b_move.seq)
        .unwrap();
    assert!(
        b.2.unwrap() < b_sent_at + 1_000,
        "B's move keeps the stamp of when it was made"
    );
}

/// G2 (research-online-robustness.md): A offers a draw on its turn and its
/// network drops; B accepts while A is away (the relay delivers nothing to an
/// absent seat and keeps no copy); A comes back and the move it made offline
/// goes out first, stamped after B's acceptance, its receipt on the new
/// connection. A's horizon must stay below the acceptance until A holds it:
/// otherwise A's window could see B lose on time (the draw arriving later),
/// while B's window shows a draw.
#[test]
fn a_reconnect_does_not_pass_the_friends_frames_sent_while_we_were_away() {
    // B's link is slow (1 s each way), A's fast: A's move's receipt comes
    // long before B's resend of the acceptance.
    let mut net = Net::started_on(62, (30, 30), [Some((30, 30)), Some((1_000, 1_000))]);
    net.send_now(0, mv(0)).unwrap();
    net.run_for(3_000);
    net.send_now(1, mv(1)).unwrap();
    net.run_for(3_000);
    let offer = net
        .send_now(0, OnlineMessage::DrawOffer { ply: 2 })
        .unwrap();
    net.run_for(3_000);
    assert!(
        net.window_view(1, 1)
            .iter()
            .any(|e| matches!(e.message, OnlineMessage::DrawOffer { .. })),
        "B sees the offer"
    );
    // A's network drops: the relay notices at once, A's app soon after, and
    // A cannot get back for 3 s.
    net.cut_now(0, 50, 100);
    net.run_for(150);
    assert_eq!(
        net.apps[0].session.as_ref().unwrap().connection_label(),
        "reconnecting"
    );
    net.sleep_now(0, 3_000);
    net.run_for(50);
    let accept = net
        .send_now(
            1,
            OnlineMessage::DrawAccept {
                offer_seq: offer.seq,
            },
        )
        .unwrap();
    // Meanwhile A plays on, offline: its move waits for the connection.
    net.send_now(0, mv(2)).unwrap();
    net.run_for(2_500);
    let accepted_at = net.apps[1]
        .session
        .as_ref()
        .unwrap()
        .log(1)
        .unwrap()
        .own(accept.seq)
        .and_then(|e| e.receipt_stamp)
        .expect("the relay stamped B's acceptance while A was away");
    let mut a_move_back = false;
    let mut passed = None;
    for _ in 0..400 {
        net.run_for(25);
        let s = net.apps[0].session.as_ref().unwrap();
        let log = s.log(1).unwrap();
        let held = log.recv_upto() >= accept.seq;
        if held {
            break;
        }
        let mine = log.last_own_move().unwrap();
        if mine.receipt_stamp.is_some_and(|t| t > accepted_at) {
            a_move_back = true;
        }
        if s.horizon(1).is_some_and(|h| h >= accepted_at) {
            passed = Some(s.horizon(1));
        }
    }
    assert!(
        a_move_back,
        "A's move went out after B's acceptance was stamped"
    );
    assert_eq!(
        passed, None,
        "A's horizon passed B's acceptance ({accepted_at}) before A held it"
    );
    net.run_for(20_000);
    agree(&net, 1);
    // Once held, the horizon moves on (B's later frames and syncs).
    let h = net.apps[0].session.as_ref().unwrap().horizon(1);
    assert!(h.is_some_and(|h| h >= accepted_at), "{h:?}");
}

/// Found by the impolite players (sim_impolite.rs, replayed through log.ts):
/// the horizon moved back when the connection dropped (the relay's time on
/// the old line no longer counted), so a flag the window had shown final
/// ("Your friend ran out of time") became undecided again, and the game came
/// back to life on the screen until the line was back. A horizon is a
/// promise about frames held, and held frames stay held: it never moves back.
#[test]
fn the_horizon_never_moves_back_when_the_line_drops() {
    let mut net = Net::started(64, (30, 30));
    net.send_now(0, mv(0)).unwrap();
    net.run_for(2_000);
    net.send_now(1, mv(1)).unwrap();
    net.run_for(2_000);
    // B thinks, its app quiet: A's horizon comes from the relay's time on A's line.
    net.sleep_now(1, 60_000);
    net.send_now(0, mv(2)).unwrap();
    net.run_for(150);
    let before = net.apps[0].session.as_ref().unwrap().horizon(1);
    let from_b = net.apps[0]
        .session
        .as_ref()
        .unwrap()
        .log(1)
        .unwrap()
        .peer_horizon();
    assert!(before > from_b, "{before:?} vs {from_b:?}");
    let moved = net.apps[0]
        .session
        .as_ref()
        .unwrap()
        .log(1)
        .unwrap()
        .last_own_move()
        .unwrap()
        .receipt_stamp;
    assert!(
        before.is_some_and(|h| moved.is_some_and(|m| h >= m)),
        "the relay's time on this line: {before:?} vs {moved:?}"
    );
    // A's line dies; A notices and reconnects meanwhile.
    net.cut_now(0, 50, 100);
    for _ in 0..200 {
        net.run_for(50);
        let h = net.apps[0].session.as_ref().unwrap().horizon(1);
        assert!(h >= before, "the horizon moved back: {h:?} < {before:?}");
    }
    net.run_for(60_000);
    agree(&net, 1);
}

/// The other side of G2: on a connection open since before a rematch
/// began, the friend can have sent nothing in the new game while we were
/// away (we never were). So if the friend's app is gone without a word in
/// the new game, its flag still falls here: the horizon follows the relay's
/// time (`Session::begun_after`).
#[test]
fn after_a_rematch_the_friends_silence_still_counts_on_a_line_open_since_before_it() {
    let mut net = Net::started(63, (30, 30));
    net.send_now(1, OnlineMessage::Resign).unwrap();
    net.run_for(2_000);
    net.send_now(0, OnlineMessage::RematchOffer).unwrap();
    net.run_for(2_000);
    // The creator's app is gone for good as the joiner accepts: it never
    // hears of game 2, and sends nothing in it.
    net.cut_now(0, 10, 10_000_000);
    net.sleep_now(0, 10_000_000);
    net.run_for(20);
    net.send_now(1, OnlineMessage::RematchAccept).unwrap();
    net.run_for(2_000);
    assert_eq!(net.apps[0].session.as_ref().unwrap().current_game(), 1);
    assert_eq!(net.apps[1].session.as_ref().unwrap().current_game(), 2);
    // Game 2: the joiner is White.
    net.send_now(1, mv(0)).unwrap();
    net.run_for(2_000);
    let s = net.apps[1].session.as_ref().unwrap();
    let log = s.log(2).unwrap();
    assert!(log.peer.is_empty(), "nothing from the creator in game 2");
    assert_eq!(log.peer_horizon(), None);
    let moved = log.last_own_move().unwrap().receipt_stamp.unwrap();
    // White's move started Black's clock: 5 min + 0.5 s.
    let deadline = moved + 300_000 + 500;
    net.run_for(301_000);
    net.send_now(1, OnlineMessage::FlagClaim).unwrap();
    net.run_for(2_000);
    let h = net.apps[1].session.as_ref().unwrap().horizon(2);
    assert!(h.is_some_and(|h| h > deadline), "{h:?} vs {deadline}");
}

/// White has moved (5+3, game 1) and Black's app has said it holds the move; then Black's line
/// dies. `relay_notices`: after how many ms the relay sees it close. `back`: when Black's app is
/// there again, in ms from its deadline (None: never). Returns the room and Black's deadline.
fn black_goes_away_on_its_turn(relay_notices: u64, back: Option<i64>) -> (Net, u64) {
    let mut net = Net::started(12, (40, 40));
    for ply in 0..3 {
        net.send_now(ply as usize % 2, mv(ply)).unwrap();
        net.run_for(2_000);
    }
    net.run_for(10_000);
    let white = net.apps[0].session.as_ref().unwrap();
    assert_eq!(
        white.log(1).unwrap().unacked_count(),
        0,
        "nothing of White's goes again, so nothing but its syncs asks the relay"
    );
    let due = net.judged(0, 1).unwrap().deadline().unwrap();
    let away = back.map_or(10_000_000, |b| {
        (due as i64 + b - net.true_offset() - net.now as i64) as u64
    });
    net.cut_now(1, relay_notices, 100);
    net.sleep_now(1, away);
    (net, due)
}

/// Runs until relay time `t`.
fn run_to(net: &mut Net, t: u64) {
    net.run_for((t as i64 - net.true_offset() - net.now as i64) as u64);
}

/// H3 (docs/online-testing.md): "A friend who closed the laptop and never came back still loses
/// on time, provided I stayed connected." The receipt of our claim proves that no move came in
/// time, but the window hears it only in a `log` event, and a friend who is gone sends nothing
/// that brings one.
fn a_friend_gone_for_good_loses_on_time(relay_notices: u64) {
    let (mut net, due) = black_goes_away_on_its_turn(relay_notices, None);
    run_to(&mut net, due - 1_000);
    assert_eq!(net.judged(0, 1).unwrap().end, None, "a second is left");
    run_to(&mut net, due + 100);
    net.send_now(0, OnlineMessage::FlagClaim).unwrap();
    net.run_for(1_000);
    let known = net.apps[0].session.as_ref().unwrap().horizon(1);
    assert!(known.is_some_and(|h| h > due), "{known:?} vs {due}");
    let white = |net: &Net| net.judged(0, 1).map(|j| (j.end, j.final_)).unwrap();
    let won = (Some(Ending::Flag(Color::Black)), true);
    assert_eq!(
        white(&net),
        won,
        "a second after the claim White's window shows the win, confirmed"
    );
    net.crash_now(0);
    net.run_for(30_000); // It comes back within 20 s.
    assert_eq!(white(&net), won, "and still does after a restart");
}

#[test]
fn a_friend_gone_for_good_loses_on_time_when_the_relay_saw_the_line_close() {
    a_friend_gone_for_good_loses_on_time(10);
}

/// A closed lid or no signal: the line dies without a word, and the relay goes on saying `here`
/// for many minutes (R8, F2).
#[test]
fn a_friend_gone_for_good_loses_on_time_while_the_relay_still_says_here() {
    a_friend_gone_for_good_loses_on_time(10_000_000);
}

/// The same line dying around the deadline: at the claim the friend's app still counts as heard.
/// The win shows once its silence has lasted 45 s, not with whatever sync goes out next.
#[test]
fn a_friend_whose_line_dies_just_before_the_deadline_has_lost_after_45_silent_seconds() {
    for seed in 1_000..1_020 {
        for died_before in [500, 3_000, 30_000] {
            let mut net = Net::started(seed, (40, 40));
            for ply in 0..3 {
                net.send_now(ply as usize % 2, mv(ply)).unwrap();
                net.run_for(2_000);
            }
            let due = net.judged(0, 1).unwrap().deadline().unwrap();
            run_to(&mut net, due - died_before);
            net.cut_now(1, 10_000_000, 100);
            net.sleep_now(1, 10_000_000);
            run_to(&mut net, due + 100);
            net.send_now(0, OnlineMessage::FlagClaim).unwrap();
            net.run_for(45_000);
            let white = net.judged(0, 1).unwrap();
            assert_eq!(
                (white.end, white.final_),
                (Some(Ending::Flag(Color::Black)), true),
                "seed {seed}, the line died {died_before} ms before the deadline"
            );
        }
    }
}

/// Both saw the result on time and closed the app. Opened again while the friend is away, the app
/// still shows it: nothing but the friend could tell it again, and until then the game would stand
/// there as going on (and hold up an update).
#[test]
fn a_result_on_time_stays_after_a_restart_while_the_friend_is_away() {
    let flag = (Some(Ending::Flag(Color::Black)), true);
    for who in [0, 1] {
        let mut net = Net::started(12, (40, 40));
        for ply in 0..3 {
            net.send_now(ply as usize % 2, mv(ply)).unwrap();
            net.run_for(2_000);
        }
        let due = net.judged(0, 1).unwrap().deadline().unwrap();
        run_to(&mut net, due + 100);
        net.send_now(0, OnlineMessage::FlagClaim).unwrap();
        net.run_for(20_000);
        let shown = |net: &Net| net.judged(who, 1).map(|j| (j.end, j.final_)).unwrap();
        assert_eq!(shown(&net), flag, "app {who} shows the result");
        net.cut_now(1 - who, 10, 100);
        net.sleep_now(1 - who, 1_000_000_000);
        net.crash_now(who);
        net.run_for(30_000); // It comes back within 20 s.
        assert_eq!(shown(&net), flag, "app {who} still shows it, opened again");
    }
}

/// The same with no claim: an ordinary sync of the friend's moved the horizon past its deadline
/// before White's app claimed anything (#143).
#[test]
fn a_result_on_time_without_a_claim_stays_after_a_restart() {
    let won = (Some(Ending::Flag(Color::Black)), true);
    let mut net = Net::started(195, (40, 40));
    for ply in 0..3 {
        net.send_now(ply as usize % 2, mv(ply)).unwrap();
        net.run_for(2_000);
    }
    let due = net.judged(0, 1).unwrap().deadline().unwrap();
    run_to(&mut net, due + 200);
    let shown = |net: &Net| net.judged(0, 1).map(|j| (j.end, j.final_)).unwrap();
    assert_eq!(shown(&net), won, "shown with no claim sent");
    net.cut_now(1, 10, 100);
    net.sleep_now(1, 1_000_000_000);
    net.crash_now(0);
    net.run_for(30_000);
    assert_eq!(shown(&net), won, "still shown, opened again");
}

/// Your own time ran out while the friend is away: nobody claims it, and the loss stays shown
/// after the app is opened again (#143).
#[test]
fn a_loss_on_time_with_the_friend_away_stays_after_a_restart() {
    let lost = (Some(Ending::Flag(Color::Black)), true);
    let mut net = Net::started(12, (40, 40));
    for ply in 0..3 {
        net.send_now(ply as usize % 2, mv(ply)).unwrap();
        net.run_for(2_000);
    }
    net.run_for(10_000);
    let due = net.judged(1, 1).unwrap().deadline().unwrap();
    net.cut_now(0, 10, 100);
    net.sleep_now(0, 1_000_000_000);
    run_to(&mut net, due + 35_000);
    let shown = |net: &Net| net.judged(1, 1).map(|j| (j.end, j.final_)).unwrap();
    assert_eq!(shown(&net), lost);
    net.crash_now(1);
    net.run_for(30_000);
    assert_eq!(shown(&net), lost, "still shown, opened again");
}

/// A rematch offered after a win on time, and the app closed before the relay's receipt: the offer
/// goes out again and its time is open until the friend is back, but the win stays final (#147).
#[test]
fn a_rematch_offer_sent_twice_leaves_the_result_final() {
    let (mut net, due) = black_goes_away_on_its_turn(10, None);
    run_to(&mut net, due + 20);
    net.send_now(0, OnlineMessage::FlagClaim).unwrap();
    net.run_for(1000);
    let shown = |net: &Net| net.judged(0, 1).map(|j| (j.end, j.final_)).unwrap();
    let won = (Some(Ending::Flag(Color::Black)), true);
    assert_eq!(shown(&net), won);
    let sent = net.send_now(0, OnlineMessage::RematchOffer).unwrap();
    net.crash_now(0);
    net.run_for(90_000);
    let log = net.apps[0].session.as_ref().unwrap().log(1).unwrap();
    assert!(!log.own(sent.seq).unwrap().certain(), "its time is open");
    assert_eq!(shown(&net), won);
}

/// The friend comes back around its deadline with a move it made on the dead line. The relay's
/// stamp decides (docs/online-play.md §6): there before the deadline, the game goes on; after it,
/// the win White's window has shown already stands, and the friend's own app shows it too.
#[test]
fn a_friend_back_with_a_move_plays_on_before_its_deadline_and_has_lost_after_it() {
    let flag = Some(Ending::Flag(Color::Black));
    for (back, plies, end) in [(-3_000, 4, None), (3_000, 3, flag)] {
        let (mut net, due) = black_goes_away_on_its_turn(10, Some(back));
        net.send_now(1, mv(3)).unwrap();
        run_to(&mut net, due + 100);
        net.send_now(0, OnlineMessage::FlagClaim).unwrap();
        net.run_for(1_000);
        let shown = |app: usize, net: &Net| {
            let j = net.judged(app, 1).unwrap();
            (j.plies, j.end, j.final_, j.left)
        };
        let told = shown(0, &net);
        assert_eq!(
            (told.0, told.1, told.2),
            (plies, end, end.is_some()),
            "{back} ms"
        );
        net.run_for(30_000);
        assert_eq!(shown(0, &net), told, "{back} ms: White's window");
        assert_eq!(shown(1, &net), told, "{back} ms: Black's window");
        agree(&net, 1);
    }
}

#[test]
fn a_long_absence_never_sends_a_resend_storm() {
    // B is away; A sends until 16 messages wait; then B comes back: the
    // resends go out at most 4 a second and the relay never drops one.
    let mut net = Net::started(13, (30, 30));
    net.cut_now(1, 100, 100);
    net.run_for(150);
    net.sleep_now(1, 600_000);
    net.run_for(1_000);
    let mut sent = 0;
    for i in 0..40 {
        if net.send_now(0, OnlineMessage::DrawOffer { ply: i }).is_ok() {
            sent += 1;
        }
        net.run_for(500);
    }
    assert_eq!(sent, MAX_PENDING, "at most 16 waiting");
    net.heal();
    net.run_for(120_000);
    assert_eq!(net.relay.stats.rate_drops, 0);
    let diary = net.apps[0].session.as_ref().unwrap().diary();
    let times: Vec<i64> = diary
        .entries
        .iter()
        .filter(|e| matches!(e.event, DiaryEvent::Resent { .. }))
        .map(|e| e.at)
        .collect();
    assert!(!times.is_empty());
    for (i, t) in times.iter().enumerate() {
        let in_second = times[i..].iter().take_while(|u| **u < t + 1000).count();
        assert!(in_second <= 4, "{in_second} resends within a second");
    }
    agree(&net, 1);
}

/// Found by the real-app test "A is offline for 30 s on B's move" (CI run
/// 50393667620): B's move went out again on its own schedule while A was
/// away, and A came back under a second later. The relay's receipt said
/// that copy found A away, yet B's resend for A's return, and the one A's
/// gap asked for, were both dropped as "sent moments ago", so A had the
/// move only after its next quiet sync, 28 s later, with its clock running.
#[test]
fn a_copy_that_found_the_friend_away_goes_again_the_moment_the_friend_is_back() {
    let mut net = Net::started(71, (30, 30));
    net.send_now(0, mv(0)).unwrap();
    net.run_for(2_000);
    // A's network goes: the relay notices at once, A soon after, and A
    // stays away.
    net.cut_now(0, 50, 100);
    net.run_for(150);
    net.sleep_now(0, 600_000);
    let reply = net.send_now(1, mv(1)).unwrap();
    // B sends its move again on its own schedule, into a room without A.
    let resent = |net: &Net| {
        net.apps[1]
            .session
            .as_ref()
            .unwrap()
            .diary()
            .entries
            .iter()
            .any(|e| {
                matches!(e.event, DiaryEvent::Resent { seq, why: ResendWhy::NoAck, .. } if seq == reply.seq)
            })
    };
    let mut waited = 0;
    while !resent(&net) {
        assert!(waited < 60_000, "B never sent its move again");
        net.run_for(10);
        waited += 10;
    }
    // Wait for that copy's receipt, then A is back.
    net.run_for(200);
    net.heal();
    net.run_for(3_000);
    let held = net.apps[0]
        .session
        .as_ref()
        .unwrap()
        .log(1)
        .unwrap()
        .recv_upto();
    assert!(
        held >= reply.seq,
        "3 s after A is back it holds B's frames up to {held}, not B's move ({})",
        reply.seq
    );
    agree(&net, 1);
}

// A copy that reached nobody, or may not have, must not wait for the next
// quiet sync or its own schedule (8 to 30 s), a clock running meanwhile. Found
// by an independent review of the fix above; each scenario below failed
// before (held after 3 to 10 s).

/// How long after `from` app A holds B's frame `seq` (gives up after 60 s).
fn held_after(net: &mut Net, seq: u64) -> u64 {
    let mut ms = 0;
    while ms < 60_000 {
        if net.apps[0]
            .session
            .as_ref()
            .unwrap()
            .log(1)
            .unwrap()
            .recv_upto()
            >= seq
        {
            break;
        }
        net.run_for(10);
        ms += 10;
    }
    ms
}

/// The relay's stamp on B's frame `seq`, as A's window has it.
fn stamp_of_b(net: &Net, seq: u64) -> u64 {
    net.view(0, 1)
        .unwrap()
        .iter()
        .find(|e| e.0 == crate::online::Role::Joiner && e.1 == seq)
        .and_then(|e| e.2)
        .expect("A holds B's frame with its stamp")
}

fn resent(net: &Net, app: usize, seq: u64, why: Option<ResendWhy>) -> usize {
    net.apps[app]
        .session
        .as_ref()
        .unwrap()
        .diary()
        .entries
        .iter()
        .filter(|e| {
            matches!(e.event, DiaryEvent::Resent { seq: s, why: w, .. }
                if s == seq && why.is_none_or(|why| why == w))
        })
        .count()
}

/// A's line dies without a word: the relay still holds it, so B's copies go
/// into it and their receipts say A is here. A finds out and comes back 0.2 s
/// after one of B's copies, on a new connection that replaces the old one with
/// no word to B. A's gap report came too soon after that copy and was dropped.
#[test]
fn a_friend_back_from_a_silent_line_gets_the_move_its_gap_asks_for() {
    for seed in [71, 72, 73] {
        let mut net = Net::started(seed, (30, 30));
        net.send_now(0, mv(0)).unwrap();
        net.run_for(2_000);
        net.cut_now(0, 600_000, 600_000);
        let reply = net.send_now(1, mv(1)).unwrap();
        let mut waited = 0;
        while resent(&net, 1, reply.seq, None) == 0 {
            assert!(waited < 60_000, "B never sent its move again");
            net.run_for(10);
            waited += 10;
        }
        net.run_for(200);
        // A's ping finds its line dead now; it reconnects.
        net.cut_now(0, 600_000, 1);
        let ms = held_after(&mut net, reply.seq);
        assert!(
            ms <= 3_000,
            "seed {seed}: A held B's move {ms} ms after it came back"
        );
        agree(&net, 1);
    }
}

/// The same while B moves: A has noticed its dead line and waits out its
/// first backoff, B's move goes into the old line ("here"), A is back 0.3 to
/// 0.7 s later.
#[test]
fn a_move_into_a_friends_line_that_is_being_replaced_arrives_at_once() {
    for seed in [71, 72, 73, 74, 75] {
        let mut net = Net::started(seed, (30, 30));
        net.send_now(0, mv(0)).unwrap();
        net.run_for(2_000);
        net.cut_now(0, 600_000, 5_000);
        net.run_for(5_100);
        let reply = net.send_now(1, mv(1)).unwrap();
        let ms = held_after(&mut net, reply.seq);
        assert!(
            ms <= 3_000,
            "seed {seed}: A held B's move {ms} ms after it was played"
        );
        agree(&net, 1);
    }
}

/// B's line dies as it moves, before the relay has the move: B reconnects
/// 0.4 to 0.6 s later and sends it at once, so the relay's stamp (which stops
/// B's clock) is not seconds late.
#[test]
fn a_move_lost_with_its_own_connection_goes_on_the_next_one_and_keeps_its_time() {
    let mut net = Net::started(72, (30, 30));
    net.send_now(0, mv(0)).unwrap();
    net.run_for(2_000);
    net.cut_now(1, 10, 10);
    let played = sim::EPOCH + net.now;
    let reply = net.send_now(1, mv(1)).unwrap();
    let ms = held_after(&mut net, reply.seq);
    net.run_for(2_000);
    let late = stamp_of_b(&net, reply.seq) - played;
    assert!(
        ms <= 1_500 && late <= 1_500,
        "A held B's move after {ms} ms, stamped {late} ms after it was played"
    );
    assert!(resent(&net, 1, reply.seq, Some(ResendWhy::Reconnect)) >= 1);
    agree(&net, 1);
}

/// The relay restarts 10 ms after B's move left B, before it arrived.
#[test]
fn a_move_lost_in_a_relay_restart_keeps_its_time() {
    for seed in [81, 82, 83] {
        let mut net = Net::started(seed, (30, 30));
        net.send_now(0, mv(0)).unwrap();
        net.run_for(2_000);
        let played = sim::EPOCH + net.now;
        let reply = net.send_now(1, mv(1)).unwrap();
        net.run_for(10);
        net.restart_relay_now();
        held_after(&mut net, reply.seq);
        net.run_for(2_000);
        let late = stamp_of_b(&net, reply.seq) - played;
        assert!(
            late <= 1_500,
            "seed {seed}: B's move stamped {late} ms after it was played"
        );
        agree(&net, 1);
    }
}

/// The relay refuses a copy for rate ("send it again later"): it goes again
/// through the resend pacer, not 8 to 12 s later on its schedule.
#[test]
fn a_copy_the_relay_refused_for_rate_goes_again_at_once() {
    let mut net = Net::started(91, (30, 30));
    net.send_now(0, mv(0)).unwrap();
    net.run_for(2_000);
    let reply = net.send_now(1, mv(1)).unwrap();
    net.run_for(60);
    let now = net.now;
    let text = format!(
        r#"{{"type":"error","code":"rate","game":1,"seq":{},"now":{}}}"#,
        reply.seq,
        sim::EPOCH + now
    );
    let actions = net.apps[1]
        .session
        .as_mut()
        .unwrap()
        .handle(now, Input::Text(text));
    net.run_actions_for(1, actions);
    net.run_for(1_000);
    assert_eq!(resent(&net, 1, reply.seq, Some(ResendWhy::Rate)), 1);
    net.run_for(5_000);
    agree(&net, 1);
}

#[test]
fn rejected_seat_ticket_only_reports_on_a_live_connection() {
    // A saved board can outlive its room. A rejection after successfully
    // resuming the same board is still an unexpected live disconnect.
    let mut net = Net::started(14, (30, 30));
    net.send_now(0, mv(0)).unwrap();
    net.run_for(2_000);
    let saved = net.apps[1].saved.clone().unwrap();
    let reject = |session: &mut Session, now| {
        let out = session.handle(
            now,
            Input::Closed {
                code: Some(4403),
                no_pong: false,
            },
        );
        assert!(out.contains(&Action::Emit(OnlineEvent::Ended {
            reason: OnlineEnd::CannotResume
        })));
        out.contains(&Action::Report(Problem::UnexpectedClose))
    };
    let (mut stale, _) = Session::restore(net.now, &saved, sim::APP_VERSION, 91).unwrap();
    stale.handle(net.now, Input::Connected);
    assert!(!reject(&mut stale, net.now + 1));
    let (live, actions) = Session::restore(net.now, &saved, sim::APP_VERSION, 92).unwrap();
    net.apps[1].session = Some(live);
    net.run_actions_for(1, actions);
    net.run_for(3_000);
    let live = net.apps[1].session.as_mut().unwrap();
    assert!(live.ever_seated);
    assert!(reject(live, net.now));
}

#[test]
fn two_copies_on_one_seat_do_not_fight() {
    // A second copy of the joiner's app resumes the same saved session: the
    // first is replaced (4001) and stops for good; it never reconnects.
    let mut net = Net::started(14, (30, 30));
    net.send_now(0, mv(0)).unwrap();
    net.run_for(2_000);
    let saved = net.apps[1].saved.clone().unwrap();
    let (copy, actions) = Session::restore(net.now, &saved, sim::APP_VERSION, 99).unwrap();
    let mut first = net.apps[1].session.replace(copy).unwrap();
    net.run_actions_for(1, actions);
    net.run_for(3_000);
    let out = first.handle(
        net.now,
        Input::Text(r#"{"type":"error","code":"replaced","now":1}"#.into()),
    );
    assert!(out.contains(&Action::Emit(OnlineEvent::Ended {
        reason: OnlineEnd::Replaced
    })));
    assert!(
        !out.iter().any(|a| matches!(a, Action::Connect { .. })),
        "never reconnects"
    );
    assert!(out.contains(&Action::Finished));
    assert!(
        !out.contains(&Action::DeleteSaved),
        "the other copy runs the file"
    );
    assert!(first.handle(net.now + 60_000, Input::Tick).is_empty());
    net.send_now(1, mv(1)).unwrap();
    net.run_for(5_000);
    agree(&net, 1);
}

#[test]
fn a_crash_between_sealing_and_saving_never_reuses_a_sequence_number_on_the_wire() {
    let mut net = Net::started(15, (30, 30));
    net.send_now(0, mv(0)).unwrap();
    net.run_for(2_000);
    let saved = net.apps[1].saved.clone().unwrap();
    let now = net.now;
    let s = net.apps[1].session.as_mut().unwrap();
    let (sent, actions) = s.send(now, mv(1)).unwrap();
    let save_at = actions
        .iter()
        .position(|a| matches!(a, Action::Save(_)))
        .unwrap();
    let first_send = actions
        .iter()
        .position(
            |a| matches!(a, Action::SendBinary(b) if b.len() == crate::online::frame::FRAME_LEN),
        )
        .unwrap();
    assert!(save_at < first_send, "saved before it is sent");
    // The app dies before the save is done: nothing was sent.
    net.apps[1].session = None;
    let (s, actions) = Session::restore(net.now, &saved, sim::APP_VERSION, 7).unwrap();
    net.apps[1].session = Some(s);
    net.run_actions_for(1, actions);
    net.run_for(3_000);
    let other = OnlineMessage::Move {
        ply: 1,
        uci: "c7c5".into(),
        think_ms: 1,
        board: sim::sim_board(&["e2e4".into(), "c7c5".into()]),
    };
    let again = net.send_now(1, other.clone()).unwrap();
    assert_eq!(again.seq, sent.seq, "the seq that never left is used again");
    net.run_for(5_000);
    agree(&net, 1);
    let view = net.view(0, 1).unwrap();
    assert!(view.iter().any(|e| e.3 == other));
    assert!(!view.iter().any(|e| e.3 == mv(1)));
}

#[test]
fn a_half_open_line_is_found_and_nothing_sent_into_it_is_lost() {
    let mut net = Net::started(16, (30, 30));
    net.send_now(0, mv(0)).unwrap();
    net.run_for(2_000);
    // A's line dies silently: the relay forwards into it for 30 s; A finds
    // out by its ping (here after 40 s).
    net.relay.void = Some(0);
    net.cut_now(0, 30_000, 40_000);
    let b = net.send_now(1, mv(1)).unwrap();
    net.run_for(1_000);
    net.relay.void = None;
    net.run_for(90_000);
    agree(&net, 1);
    let log = net.apps[0].session.as_ref().unwrap().log(1).unwrap();
    assert!(
        log.recv_upto() >= b.seq,
        "B's move arrived after the reconnect"
    );
}

#[test]
fn a_late_handshake_frame_is_dropped_quietly_and_the_next_join_works() {
    // The creator's SPAKE2 message is on its way when the joiner's line
    // dies: the relay drops it (an ended attempt), nobody gets 4400, and the
    // creator's "resume after 4400" safety net never fires.
    let mut net = Net::new(
        31,
        Faults {
            latency: (40, 40),
            ..Faults::CALM
        },
    );
    net.scripted = true;
    net.start();
    net.run_for(500);
    net.join_again();
    for _ in 0..100 {
        net.run_for(5);
        let joining = net.apps[0]
            .session
            .as_ref()
            .is_some_and(|s| format!("{s:?}").contains("Exchanging"));
        if joining {
            break;
        }
    }
    net.cut_now(1, 1, 100);
    net.run_for(5_000);
    assert!(net.relay.stats.quiet_drops >= 1, "{:?}", net.relay.stats);
    assert_eq!(net.relay.stats.protocol_closes, 0);
    let diary = net.apps[0]
        .session
        .as_ref()
        .unwrap()
        .diary()
        .lines()
        .join("\n");
    assert!(!diary.contains("code=4400"), "{diary}");
    // The friend tries again: the game starts.
    net.apps[1].session = None;
    net.join_again();
    net.run_for(10_000);
    assert!(net.apps[1].saved.is_some(), "the second attempt got in");
    assert_eq!(net.relay.stats.protocol_closes, 0);
}

#[test]
fn latency_is_the_round_trip_to_the_relay() {
    // 50 ms each way: every receipt comes 100 ms after its frame left.
    let mut net = Net::started(17, (50, 50));
    for ply in 0..6 {
        net.send_now((ply % 2) as usize, mv(ply)).unwrap();
        net.run_for(1_000);
    }
    let s = net.apps[0].session.as_ref().unwrap();
    assert_eq!(s.latency().median(), Some(100));
    assert_eq!(s.latency().p90(), Some(100));
}

#[test]
fn the_connection_line_follows_a_connection_that_turns_slow() {
    // Fast for ten of the creator's moves (100 ms round trip), then 800 ms each way.
    let mut net = Net::started(17, (50, 50));
    for ply in 0..20 {
        net.send_now((ply % 2) as usize, mv(ply)).unwrap();
        net.run_for(1_000);
    }
    net.faults.latency = (800, 800);
    for ply in 20..24 {
        net.send_now((ply % 2) as usize, mv(ply)).unwrap();
        net.run_for(4_000);
    }
    let s = net.apps[0].session.as_ref().unwrap();
    // Two slow frames of the last three: the line says slow (1,600 ms round trip)...
    assert_eq!(s.latency().recent(), Some(1_600));
    // ...while the whole window, mostly fast, still has a fast median.
    assert_eq!(s.latency().median(), Some(100));
}

#[test]
fn a_frame_that_does_not_open_is_reported_once() {
    let mut net = Net::started(18, (30, 30));
    let now = net.now;
    let s = net.apps[0].session.as_mut().unwrap();
    let plain = crate::online::frame::Plaintext::new(
        &crate::online::message::Message::Ready,
        0,
        0,
        0,
        [0; 8],
    )
    .unwrap();
    let room = crate::online::code::Room::parse("00000").unwrap();
    let bad =
        crate::online::frame::seal(&[9; 32], &room, crate::online::Role::Joiner, 1, 3, &plain);
    let mut stamped = (sim::EPOCH + now).to_be_bytes().to_vec();
    stamped.extend([0; 16]);
    stamped.extend_from_slice(&bad);
    let mut reports = 0;
    for _ in 0..5 {
        let out = s.handle(now, Input::Binary(stamped.clone()));
        reports += out
            .iter()
            .filter(|a| **a == Action::Report(Problem::DecryptFailed))
            .count();
    }
    assert_eq!(reports, 1);
    assert!(!s.ended(), "the game goes on");
}

#[test]
fn a_second_protocol_close_ends_the_game_with_one_report() {
    let mut net = Net::started(19, (30, 30));
    let now = net.now;
    let s = net.apps[0].session.as_mut().unwrap();
    let first = s.handle(
        now,
        Input::Closed {
            code: Some(4400),
            no_pong: false,
        },
    );
    assert!(!first.iter().any(|a| matches!(a, Action::Report(_))));
    let back = s.handle(now + 1_000, Input::Tick);
    assert!(back.iter().any(|a| matches!(a, Action::Connect { .. })));
    s.handle(now + 1_100, Input::Connected);
    let second = s.handle(
        now + 2_000,
        Input::Closed {
            code: Some(4400),
            no_pong: false,
        },
    );
    assert_eq!(
        second
            .iter()
            .filter(|a| matches!(a, Action::Report(Problem::UnexpectedClose)))
            .count(),
        1
    );
    assert!(second.contains(&Action::Finished));
}

/// The relay's own error (4500) is retried, but not for ever: the third
/// within 10 minutes ends the game, kept to return to later ("The online play
/// server had a problem. You can return to this game later."), and is
/// reported once. Errors further apart are each retried.
#[test]
fn a_third_relay_error_within_ten_minutes_ends_the_game_kept_to_return_to() {
    let mut net = Net::started(20, (30, 30));
    let start = net.now;
    let s = net.apps[0].session.as_mut().unwrap();
    let close = |s: &mut Session, at: u64| {
        s.handle(
            at,
            Input::Closed {
                code: Some(4500),
                no_pong: false,
            },
        )
    };
    let back = |s: &mut Session, at: u64| {
        let tick = s.handle(at + 20_000, Input::Tick);
        assert!(
            tick.iter().any(|a| matches!(a, Action::Connect { .. })),
            "reconnects after a relay error"
        );
        s.handle(at + 20_100, Input::Connected);
    };
    // Two errors, then one 10 minutes after the first: each is retried.
    for at in [start, start + 300_000, start + 600_000] {
        let out = close(s, at);
        assert!(!out.contains(&Action::Finished), "{at}");
        assert!(out.iter().any(|a| matches!(
            a,
            Action::Emit(OnlineEvent::Connection {
                state: crate::online::events::ConnectionState::Reconnecting,
                ..
            })
        )));
        back(s, at);
    }
    // A third within 10 minutes of the second: the game ends, saved.
    let out = close(s, start + 610_000);
    assert!(out.contains(&Action::Finished));
    assert!(out.contains(&Action::Emit(OnlineEvent::Ended {
        reason: OnlineEnd::RelayError
    })));
    assert!(
        out.iter().any(|a| matches!(a, Action::Save(_))),
        "the game stays saved, to be returned to"
    );
    assert!(!out.contains(&Action::DeleteSaved));
    assert!(s.ended());
    // Reported once in the session (the first error), never again.
    assert!(!out.iter().any(|a| matches!(a, Action::Report(_))));
    assert!(s.handle(start + 700_000, Input::Tick).is_empty());
}

#[test]
fn network_weather_files_no_report() {
    // Drops, reconnects, restarts, sleep and the friend away are not
    // failures: play_room fails on any report.
    for seed in [21, 22, 23, 24] {
        play_room(seed, Faults::ROUGH, 2);
    }
}

#[test]
fn the_creator_allows_three_join_attempts_per_code() {
    let (mut s, _) = Session::create(
        0,
        crate::online::message::GameSetup {
            time_control: crate::online::message::TimeControl {
                minutes: 5,
                increment: 0,
            },
            creator_color: crate::online::message::Color::White,
        },
        "0.6.0",
        1,
        Box::new(|| crate::online::code::GameCode::new(5, 6).unwrap()),
    );
    s.handle(1, Input::Connected);
    s.handle(
        2,
        Input::Text(r#"{"type":"created","ticket":"t","expires":9,"now":1}"#.into()),
    );
    for attempt in 1..=3u64 {
        let out = s.handle(
            10 * attempt,
            Input::Text(format!(
                r#"{{"type":"peer","state":"joining","attempt":{attempt},"now":1}}"#
            )),
        );
        assert!(
            out.iter()
                .any(|a| matches!(a, Action::SendBinary(b) if b[3] == attempt as u8)),
            "attempt {attempt}: SPAKE2 sent, naming the attempt"
        );
        s.handle(
            10 * attempt + 5,
            Input::Text(r#"{"type":"peer","state":"left","now":1,"attempts":1}"#.into()),
        );
    }
    // A fourth (say a restarted relay forgot the count): the code is burned.
    let out = s.handle(
        100,
        Input::Text(r#"{"type":"peer","state":"joining","attempt":1,"now":1}"#.into()),
    );
    assert!(out.contains(&Action::SendText(r#"{"type":"failed","attempt":1}"#.into())));
    assert!(!out.iter().any(|a| matches!(a, Action::SendBinary(_))));
}

#[test]
fn a_wrong_code_burns_the_code_and_the_creator_shows_a_new_one() {
    let mut net = Net::new(
        32,
        Faults {
            latency: (20, 20),
            ..Faults::CALM
        },
    );
    net.scripted = true;
    net.start();
    net.run_for(500);
    assert!(net.apps[0].saved.is_none(), "nothing saved while waiting");
    let right = net.joiner_code_for_tests().unwrap();
    let wrong = crate::online::code::GameCode::new(right.room_number(), 12_345).unwrap();
    let (s, actions) = Session::join(net.now, wrong, sim::APP_VERSION, 3);
    net.apps[1].session = Some(s);
    net.run_actions_for(1, actions);
    net.run_for(3_000);
    assert!(matches!(
        net.apps[1].player_ended(),
        Some(OnlineEnd::WrongCode)
    ));
    // The creator shows a new code (another room) and waits.
    let code_now = net.joiner_code_for_tests().unwrap();
    assert_ne!(code_now.room_number(), right.room_number());
    assert!(net.apps[0].session.is_some());
}

#[test]
fn another_rules_version_in_hello_stops_the_game() {
    use crate::online::frame::{Plaintext, seal};
    use crate::online::keys::RoomKeys;
    use crate::online::message::{Hello, Message};
    let mut net = Net::started(33, (20, 20));
    // A frame from the creator's seat, sealed with the right key, saying
    // hello with another rules version.
    let saved = net.apps[1].saved.clone().unwrap();
    let room = crate::online::code::Room::parse(&saved.room).unwrap();
    let keys = RoomKeys::derive(&saved.shared_key.clone().try_into().unwrap(), &room);
    let joiner = net.apps[1].session.as_mut().unwrap();
    let log = joiner.log(1).unwrap();
    let (seq, ack) = (log.recv_upto() + 1, log.sent_hi());
    let (hash, plies) = log.cut_hash(log.cut(ack, seq - 1)).unwrap();
    let hello = Message::Hello(Hello {
        protocol: 1,
        rules: crate::online::message::RULES_VERSION + 1,
        app_version: "9.9.9".into(),
        setup: None,
    });
    let plain = Plaintext::new(&hello, 0, ack, plies, hash).unwrap();
    let frame = seal(
        &keys.game_key(1, crate::online::Role::Creator),
        &room,
        crate::online::Role::Creator,
        1,
        seq,
        &plain,
    );
    let mut stamped = (sim::EPOCH + net.now + 5).to_be_bytes().to_vec();
    stamped.extend([0; 16]);
    stamped.extend_from_slice(&frame);
    let out = joiner.handle(net.now, Input::Binary(stamped));
    assert!(out.contains(&Action::Emit(OnlineEvent::Ended {
        reason: OnlineEnd::UpdateNeeded
    })));
}

#[test]
fn a_relay_that_cannot_be_reached_ends_create_and_join_after_three_tries() {
    let setup = crate::online::message::GameSetup {
        time_control: crate::online::message::TimeControl {
            minutes: 5,
            increment: 0,
        },
        creator_color: crate::online::message::Color::White,
    };
    let (mut creator, _) = Session::create(
        0,
        setup,
        "0.6.0",
        1,
        Box::new(|| crate::online::code::GameCode::new(5, 6).unwrap()),
    );
    let code = crate::online::code::GameCode::new(5, 6).unwrap();
    let (mut joiner, _) = Session::join(0, code, "0.6.0", 2);
    for s in [&mut creator, &mut joiner] {
        let mut now = 0;
        let mut ended = None;
        for _ in 0..3 {
            let out = s.handle(
                now,
                Input::Closed {
                    code: None,
                    no_pong: false,
                },
            );
            if let Some(reason) = out.iter().find_map(|a| match a {
                Action::Emit(OnlineEvent::Ended { reason }) => Some(reason.clone()),
                _ => None,
            }) {
                ended = Some(reason);
                break;
            }
            now += 20_000;
            let again = s.handle(now, Input::Tick);
            assert!(
                again.iter().any(|a| matches!(a, Action::Connect { .. })),
                "tries again"
            );
        }
        assert_eq!(ended, Some(OnlineEnd::Unreachable));
    }
}

#[test]
fn a_seed_replays_exactly() {
    // A failing seed must be reproducible: the same seed, the same story.
    for seed in [7u64, 106_270] {
        let a = play_room(seed, Faults::ROUGH, 2);
        let b = play_room(seed, Faults::ROUGH, 2);
        assert_eq!(format!("{a:?}"), format!("{b:?}"), "seed {seed}");
    }
}

fn sent_binaries(actions: &[Action]) -> Vec<Vec<u8>> {
    actions
        .iter()
        .filter_map(|a| match a {
            Action::SendBinary(b) => Some(b.clone()),
            _ => None,
        })
        .collect()
}

#[test]
fn a_creator_back_in_a_waiting_room_after_a_restart_joins_the_game_its_friend_brings() {
    // Contract §5.4.3: after a relay restart the creator comes back first
    // (code ticket: "waiting"); then the joiner's seat ticket brings it into
    // the game with `ticket` and `peer here`. The creator kept its keys.
    let code = crate::online::code::GameCode::new(77, 88).unwrap();
    let setup = crate::online::message::GameSetup {
        time_control: crate::online::message::TimeControl {
            minutes: 3,
            increment: 2,
        },
        creator_color: crate::online::message::Color::White,
    };
    let (mut c, _) = Session::create(0, setup, "0.6.0", 1, Box::new(move || code));
    c.handle(1, Input::Connected);
    c.handle(
        2,
        Input::Text(r#"{"type":"created","ticket":"CODE","expires":9,"now":2}"#.into()),
    );
    let (mut j, _) = Session::join(3, code, "0.6.0", 2);
    j.handle(4, Input::Connected);
    let j_pake = sent_binaries(&j.handle(
        5,
        Input::Text(r#"{"type":"joined","ticket":"JCODE","expires":9,"attempt":1,"now":5}"#.into()),
    ));
    let c_pake = sent_binaries(&c.handle(
        6,
        Input::Text(r#"{"type":"peer","state":"joining","attempt":1,"now":6}"#.into()),
    ));
    let j_confirm = sent_binaries(&j.handle(7, Input::Binary(c_pake[0].clone())));
    c.handle(8, Input::Binary(j_pake[0].clone()));
    let out = c.handle(9, Input::Binary(j_confirm[0].clone()));
    assert!(out.contains(&Action::SendText(r#"{"type":"start","attempt":1}"#.into())));
    // The joiner gets the creator's confirmation (then the relay restarts).
    j.handle(9, Input::Binary(sent_binaries(&out)[0].clone()));
    // The relay restarts; the creator comes back with its code ticket first.
    c.handle(
        10,
        Input::Closed {
            code: Some(1001),
            no_pong: false,
        },
    );
    let out = c.handle(2_000, Input::Tick);
    assert!(out.iter().any(|a| matches!(
        a,
        Action::Connect {
            endpoint: Endpoint::Resume,
            ..
        }
    )));
    c.handle(2_010, Input::Connected);
    let out = c.handle(
        2_020,
        Input::Text(
            r#"{"type":"resumed","role":"creator","state":"waiting","peer":"none","expires":9,"now":2020}"#
                .into(),
        ),
    );
    assert!(
        out.iter()
            .any(|a| matches!(a, Action::Emit(OnlineEvent::Waiting { .. })))
    );
    // The joiner comes back with its seat ticket: the creator's ticket, then
    // peer here. The creator says hello in game 1 (sealed with the kept keys).
    let out = c.handle(
        2_030,
        Input::Text(
            r#"{"type":"ticket","role":"creator","ticket":"SEAT","started":5,"expires":9,"now":2030}"#
                .into(),
        ),
    );
    let hello: Vec<Vec<u8>> = sent_binaries(&out)
        .into_iter()
        .filter(|b| b.len() == crate::online::frame::FRAME_LEN)
        .collect();
    assert_eq!(hello.len(), 1, "{out:?}");
    // The joiner can open it: the same keys.
    let mut stamped = 2_030u64.to_be_bytes().to_vec();
    stamped.extend([0; 16]);
    stamped.extend_from_slice(&hello[0]);
    j.handle(
        2_031,
        Input::Text(
            r#"{"type":"ticket","role":"joiner","ticket":"JSEAT","started":5,"expires":9,"now":2031}"#
                .into(),
        ),
    );
    let out = j.handle(2_040, Input::Binary(stamped));
    assert!(
        out.iter()
            .any(|a| matches!(a, Action::Emit(OnlineEvent::Invitation { .. }))),
        "{out:?}"
    );
}

#[test]
fn a_joiner_back_before_its_creator_tries_again_on_not_yet() {
    // 4408 `not-yet`: the joiner's code ticket reached an empty room.
    let code = crate::online::code::GameCode::new(5, 9).unwrap();
    let (mut j, _) = Session::join(0, code, "0.6.0", 2);
    j.handle(1, Input::Connected);
    j.handle(
        2,
        Input::Text(r#"{"type":"joined","ticket":"JCODE","expires":9,"attempt":1,"now":2}"#.into()),
    );
    // Confirmed (keys made) as far as the joiner knows; then the line drops.
    let creator_msg = {
        use crate::online::pake::{DefaultPake, Pake};
        let (_, m) = DefaultPake::start(crate::online::Role::Creator, &code.password());
        crate::online::frame::handshake(
            crate::online::Role::Creator,
            1,
            &crate::online::frame::Handshake::Pake(m),
        )
    };
    j.handle(3, Input::Binary(creator_msg));
    j.handle(
        4,
        Input::Closed {
            code: None,
            no_pong: false,
        },
    );
    let out = j.handle(2_000, Input::Tick);
    assert!(out.iter().any(|a| matches!(
        a,
        Action::Connect {
            endpoint: Endpoint::Resume,
            ..
        }
    )));
    j.handle(2_010, Input::Connected);
    let out = j.handle(
        2_020,
        Input::Text(r#"{"type":"error","code":"not-yet","now":2020}"#.into()),
    );
    assert!(
        !out.iter()
            .any(|a| matches!(a, Action::Emit(OnlineEvent::Ended { .. })))
    );
    assert!(out.iter().any(|a| matches!(
        a,
        Action::Emit(OnlineEvent::Connection {
            state: crate::online::events::ConnectionState::Reconnecting,
            ..
        })
    )));
}

// ---------------------------------------------------------------------------
// The running clock both windows draw (docs/online-play.md §6)
// ---------------------------------------------------------------------------

use crate::online::message::Color;
use crate::online::sim::LAG_MS;

/// One moment at which both windows drew the same running clock.
#[derive(Debug, Clone, Copy)]
struct ClockSeen {
    plies: usize,
    color: Color,
    /// A's start − B's start (ms): positive when A's window shows more time.
    diff: i64,
    /// Each window's start − the stamp in this computer's time (the true start).
    error: [i64; 2],
}

/// Compares the two windows' running clocks now, when both show the same moves, all stamped.
fn watch_clocks(net: &Net, seen: &mut Vec<ClockSeen>) {
    let (Some(a), Some(b)) = (net.shown_clock(0, 1), net.shown_clock(1, 1)) else {
        return;
    };
    if (a.stamp, a.plies) != (b.stamp, b.plies) {
        return;
    }
    let truth = a.stamp as i64 - net.true_offset();
    seen.push(ClockSeen {
        plies: a.plies,
        color: a.color,
        diff: a.since - b.since,
        error: [a.since - truth, b.since - truth],
    });
}

/// Plays half-moves `plies` (A, the creator, is White), each mover thinking
/// `think(ply)` ms from when its window shows its turn and reporting that
/// think time, and compares both windows' clocks every 50 ms.
fn play_watching_clocks(
    net: &mut Net,
    plies: std::ops::Range<u32>,
    think: impl Fn(u32) -> u64,
    seen: &mut Vec<ClockSeen>,
) {
    for ply in plies {
        let mover = (ply % 2) as usize;
        let mut waited = 0;
        while net.plies_shown(mover, 1) < ply as usize {
            net.run_for(10);
            waited += 10;
            if waited % 50 == 0 {
                watch_clocks(net, seen);
            }
            assert!(waited < 120_000, "move {ply} never reached app {mover}");
        }
        let think = think(ply);
        let mut thought = 0;
        while thought < think {
            let step = 50.min(think - thought);
            net.run_for(step);
            thought += step;
            watch_clocks(net, seen);
        }
        let turn = net.turn_since(mover, 1).unwrap_or(net.now);
        let message = OnlineMessage::Move {
            ply,
            uci: LINE[ply as usize % 4].into(),
            think_ms: (net.now - turn) as u32,
            board: board_after(ply + 1),
        };
        net.send_now(mover, message).unwrap();
    }
}

/// A's link in one stretch of the game: (to the relay, back) in ms, and its half-moves.
struct Stretch {
    link: (u64, u64),
    plies: std::ops::Range<u32>,
}

/// Checks the clocks both windows drew while the next move was played on A's
/// link `link`, from A's third turn on it (a change of speed is measured by
/// A's frames sent on the new link):
/// - B's own clock and A's view of it (your friend's clock: from the stamp in
///   estimated relay time) agree within `friend_bound` ms;
/// - A's own clock is what the relay will charge (docs/online-testing.md H16):
///   from its turn, or earlier by the way up beyond the 0.5 s allowance, so it
///   differs from B's view of it by `min(down, LAG − up)`, within `own_bound`.
fn check_stretch(seen: &[ClockSeen], s: &Stretch, friend_bound: i64, own_bound: i64) -> String {
    let in_stretch = |c: &&ClockSeen| s.plies.contains(&(c.plies as u32));
    let first_counted = s.plies.start as usize + 4;
    let (up, down) = (s.link.0 as i64, s.link.1 as i64);
    let own_expected = down.min(LAG_MS - up);
    let mut friend = (i64::MAX, i64::MIN);
    let mut own = (i64::MAX, i64::MIN);
    for c in seen.iter().filter(in_stretch) {
        match c.color {
            Color::Black => {
                assert!(
                    c.diff.abs() <= friend_bound,
                    "A's link {:?}: B's clock as A draws it differs by {} ms: {c:?}",
                    s.link,
                    c.diff
                );
                friend = (friend.0.min(c.diff), friend.1.max(c.diff));
            }
            Color::White if c.plies >= first_counted => {
                assert!(
                    (c.diff - own_expected).abs() <= own_bound,
                    "A's link {:?}: A's own clock differs from B's view by {} ms, not {own_expected}: {c:?}",
                    s.link,
                    c.diff
                );
                own = (own.0.min(c.diff), own.1.max(c.diff));
            }
            Color::White => {}
        }
    }
    assert!(
        friend.0 <= friend.1 && own.0 <= own.1,
        "nothing compared on {:?}",
        s.link
    );
    format!(
        "A's link {:?}: friend's clock A−B {}…{} ms; A's own clock A−B {}…{} ms (H16: {own_expected})",
        s.link, friend.0, friend.1, own.0, own.1
    )
}

#[test]
fn each_window_has_the_relay_time_estimate_as_its_game_starts() {
    // Round trips measured during the join reach the window with the game, before any move.
    let net = Net::started(30, (40, 40));
    for app in 0..2 {
        let Some(OnlineEvent::Clock {
            offset_ms, up_ms, ..
        }) = net.clock_seen(app)
        else {
            panic!("app {app} has no estimate when its game starts");
        };
        assert_eq!((offset_ms, up_ms), (net.true_offset(), 40), "app {app}");
    }
}

#[test]
fn both_windows_draw_the_same_running_clock_while_one_link_turns_slow() {
    // The owner's two-window test, longer: A's link turns slow (800 ms, then
    // 3 s each way) and normal again; B thinks long at times, so A's frames go
    // out again with their receipts and syncs overlap.
    let mut net = Net::started(31, (5, 5));
    let mut seen = Vec::new();
    let stretches = [
        Stretch {
            link: (5, 5),
            plies: 0..10,
        },
        Stretch {
            link: (800, 800),
            plies: 10..40,
        },
        Stretch {
            link: (3_000, 3_000),
            plies: 40..100,
        },
        Stretch {
            link: (5, 5),
            plies: 100..110,
        },
    ];
    for s in &stretches {
        net.links[0] = Some(s.link);
        let think = |ply: u32| match ply % 6 {
            1 => 20_000,
            3 => 12_000,
            5 => 2_000,
            2 => 7_000,
            _ => 1_000,
        };
        play_watching_clocks(&mut net, s.plies.clone(), think, &mut seen);
    }
    net.run_for(5_000);
    for s in &stretches {
        eprintln!("{}", check_stretch(&seen, s, 50, 50));
    }
    // Every moment, not only from the third turn: the friend's clock never parts by more than 0.5 s.
    let worst = seen
        .iter()
        .filter(|c| c.color == Color::Black)
        .map(|c| c.diff.abs())
        .max();
    assert!(worst.is_some_and(|w| w <= 500), "{worst:?}");
    // And each window's friend's clock is the stamp in this computer's time, within 10 ms.
    for c in &seen {
        let friend = if c.color == Color::Black { 0 } else { 1 };
        assert!(c.error[friend].abs() <= 10, "{c:?}");
    }
    let resent = net.apps[0]
        .session
        .as_ref()
        .unwrap()
        .clock_trace()
        .iter()
        .filter(|t| !t.clean)
        .count();
    assert!(
        resent > 0,
        "the test meant receipts that measure nothing (resends, overlapping syncs)"
    );
}

#[test]
fn a_lopsided_link_parts_the_clocks_by_at_most_half_its_asymmetry() {
    // A's link is lopsided from the start (1.5 s up, 100 ms back): no round
    // trip can tell the two ways apart, so A's estimate is half the difference off.
    let mut net = Net::started_on(32, (5, 5), [Some((1_500, 100)), None]);
    let mut seen = Vec::new();
    play_watching_clocks(
        &mut net,
        0..24,
        |ply| if ply % 2 == 1 { 6_000 } else { 1_000 },
        &mut seen,
    );
    let half = (1_500 - 100) / 2;
    for c in seen.iter().filter(|c| c.plies > 4) {
        match c.color {
            // Your friend's clock: half the asymmetry early (A's offset is half of it too high).
            Color::Black => assert!((c.diff + half).abs() <= 50, "{c:?}"),
            // Your own: exactly H16, since the way up is measured against the same
            // offset and the error cancels: from the stamp, 1.5 s − 0.5 s earlier.
            Color::White => assert!((c.diff - (LAG_MS - 1_500)).abs() <= 50, "{c:?}"),
        }
    }
    let friend = seen
        .iter()
        .filter(|c| c.plies > 4 && c.color == Color::Black)
        .count();
    assert!(friend > 0);
    eprintln!(
        "lopsided from the start: friend's clock A−B ≈ −{half} ms (half the asymmetry); A's own clock A−B ≈ {} ms (H16)",
        LAG_MS - 1_500
    );
    // A link that was fast first keeps that measure: then a lopsided link costs nothing.
    let mut net = Net::started(33, (5, 5));
    let mut seen = Vec::new();
    play_watching_clocks(&mut net, 0..6, |_| 1_000, &mut seen);
    net.links[0] = Some((1_500, 100));
    play_watching_clocks(
        &mut net,
        6..30,
        |ply| if ply % 2 == 1 { 6_000 } else { 1_000 },
        &mut seen,
    );
    let lopsided = Stretch {
        link: (1_500, 100),
        plies: 6..30,
    };
    eprintln!("{}", check_stretch(&seen, &lopsided, 50, 50));
}

// ---------------------------------------------------------------------------
// Chat (owner, 2026-12-12): sequenced, acknowledged and resent like a move,
// at most one a second, never in the way of the game
// ---------------------------------------------------------------------------

fn chat(text: &str) -> OnlineMessage {
    OnlineMessage::Chat { text: text.into() }
}

/// The game's own entries (no chat), as both apps must hold them: who sent
/// each, its stamp and what it says (sequence numbers differ when chat took some).
fn game_entries(
    net: &Net,
    app: usize,
    game: u32,
) -> Vec<(crate::online::Role, Option<u64>, OnlineMessage)> {
    net.view(app, game)
        .unwrap()
        .into_iter()
        .filter(|e| !e.3.is_chat())
        .map(|e| (e.0, e.2, e.3))
        .collect()
}

/// The friend's chat messages a window was shown, in the order shown.
fn chat_seen(net: &Net, app: usize) -> Vec<String> {
    net.apps[app].chat_shown.values().cloned().collect()
}

/// Nothing a chat said is in a diary, a report or a session file.
fn no_words_kept(net: &Net, words: &[&str]) {
    for (i, a) in net.apps.iter().enumerate() {
        assert!(a.reports.is_empty(), "app {i} reported {:?}", a.reports);
        let diary = a
            .session
            .as_ref()
            .map(|s| s.diary().lines().join("\n"))
            .unwrap_or_default();
        let file = a
            .saved
            .as_ref()
            .map(|s| serde_json::to_string(s).unwrap())
            .unwrap_or_default();
        for w in words {
            assert!(!diary.contains(w), "app {i}'s diary holds {w:?}");
            assert!(!file.contains(w), "app {i}'s file holds {w:?}");
            assert!(
                !file.contains(&crate::online::log::hex_bytes::encode(w.as_bytes())),
                "app {i}'s file holds {w:?} as hex"
            );
        }
        if a.sent.iter().any(|(_, _, m)| m.is_chat()) {
            assert!(
                diary.contains("kind=chat"),
                "app {i}: a chat frame is noted by its kind"
            );
        }
    }
}

#[test]
fn chat_is_at_most_one_a_second_and_must_be_one_line_of_plain_text() {
    let mut net = Net::started(21, (30, 30));
    net.open_chat_now();
    net.send_now(0, chat("Hi there, friend!")).unwrap();
    let err = net
        .send_now(0, chat("Once more, with feeling"))
        .unwrap_err();
    assert_eq!(err, "Wait a second between chat messages.");
    net.run_for(999);
    assert!(
        net.send_now(0, chat("Once more, with feeling")).is_err(),
        "999 ms later: still too soon"
    );
    net.run_for(1);
    net.send_now(0, chat("Once more, with feeling")).unwrap();
    // Each player has their own second; a move is never held back by chat.
    net.send_now(1, chat("Hello back from Black")).unwrap();
    net.send_now(0, mv(0)).unwrap();
    // Not one line of plain text within the limits: refused before it is sent.
    net.run_for(1_000);
    for bad in [
        String::new(),
        "   ".into(),
        "a".repeat(101),
        "क".repeat(67),
        "two\nlines".into(),
        "tab\there".into(),
    ] {
        let err = net.send_now(0, chat(&bad)).unwrap_err();
        assert!(err.starts_with("malformed message"), "{bad:?}: {err}");
    }
    // The longest allowed go through.
    net.send_now(0, chat(&"a".repeat(100))).unwrap();
    net.run_for(1_000);
    net.send_now(0, chat(&"क".repeat(66))).unwrap();
    net.run_for(5_000);
    assert_eq!(
        chat_seen(&net, 1),
        vec![
            "Hi there, friend!",
            "Once more, with feeling",
            &"a".repeat(100),
            &"क".repeat(66)
        ]
    );
    assert_eq!(chat_seen(&net, 0), vec!["Hello back from Black"]);
    agree(&net, 1);
    no_words_kept(
        &net,
        &[
            "Hi there, friend!",
            "Once more, with feeling",
            "Hello back from Black",
            &"a".repeat(100),
            &"क".repeat(66),
        ],
    );
}

#[test]
fn chat_never_takes_the_room_the_game_needs_while_the_friend_is_away() {
    // B is away: A's frames wait. Chat stops at 8 waiting; moves, offers and
    // resigning still have the other 8.
    let mut net = Net::started(22, (30, 30));
    net.open_chat_now();
    net.cut_now(1, 100, 100);
    net.run_for(150);
    net.sleep_now(1, 600_000);
    net.run_for(1_000);
    let mut said = Vec::new();
    for i in 0..12 {
        let text = format!("Are you still there? ({i})");
        match net.send_now(0, chat(&text)) {
            Ok(_) => said.push(text),
            Err(e) => assert_eq!(
                e,
                "Your last messages have not reached your friend's app yet. Try again when it is back."
            ),
        }
        net.run_for(1_000);
    }
    let waiting = net.apps[0]
        .session
        .as_ref()
        .unwrap()
        .log(1)
        .unwrap()
        .unacked_count();
    assert_eq!(waiting, MAX_PENDING_CHAT, "chat stops at 8 waiting");
    assert_eq!(said.len(), MAX_PENDING_CHAT);
    net.send_now(0, mv(0)).unwrap();
    net.send_now(0, OnlineMessage::DrawOffer { ply: 1 })
        .unwrap();
    net.send_now(0, OnlineMessage::Resign).unwrap();
    // B comes back: everything arrives once, in order, and the game is as sent.
    net.heal();
    net.run_for(120_000);
    agree(&net, 1);
    assert_eq!(chat_seen(&net, 1), said);
    let game: Vec<OnlineMessage> = game_entries(&net, 1, 1).into_iter().map(|e| e.2).collect();
    assert_eq!(
        game,
        vec![
            mv(0),
            OnlineMessage::DrawOffer { ply: 1 },
            OnlineMessage::Resign
        ]
    );
    let words: Vec<&str> = said.iter().map(String::as_str).collect();
    no_words_kept(&net, &words);
}

/// Plays one scripted game: a move a second, and with `talk` both players
/// chat 600 ms before each move (never at the same moment, so the moves'
/// frames travel exactly as without chat).
fn scripted_game(seed: u64, talk: bool, rough: bool) -> Net {
    let mut net = Net::started(seed, (30, 30));
    // Chat asks first: open, with or without talking after (the same frames either way).
    net.open_chat_now();
    let lines = ["gg so far", "नमस्ते 👋", "<b>still text</b>", "🙂🙂🙂"];
    for ply in 0..12u32 {
        let mover = (ply % 2) as usize;
        net.run_for(400);
        if talk {
            for app in 0..2 {
                let text = format!("{} #{ply}/{app}", lines[(ply as usize + app) % lines.len()]);
                net.send_now(app, chat(&text)).unwrap();
            }
        }
        if rough && ply == 4 {
            // B's line dies right after its chat: B notices 3 s later.
            net.cut_now(1, 2_000, 3_000);
        }
        if rough && ply == 8 {
            // A crashes with its chat just sealed, and comes back from its file.
            net.crash_now(0);
            net.run_for(25_000);
        }
        net.run_for(600);
        net.send_now(mover, mv(ply)).unwrap();
    }
    net.run_for(1_000);
    net.send_now(1, OnlineMessage::Resign).unwrap();
    net.heal();
    net.run_for(60_000);
    net
}

#[test]
fn chat_between_the_moves_leaves_every_move_its_stamp_and_the_result_as_they_were() {
    let quiet = scripted_game(23, false, false);
    let talking = scripted_game(23, true, false);
    for app in 0..2 {
        // The same moves, think times, stamps and resignation, in the same order.
        assert_eq!(
            game_entries(&talking, app, 1),
            game_entries(&quiet, app, 1),
            "app {app}"
        );
    }
    agree(&talking, 1);
    // Every chat message reached the friend's window once, in the order sent.
    for app in 0..2 {
        let sent: Vec<String> = talking.apps[1 - app]
            .sent
            .iter()
            .filter_map(|(_, _, m)| match m {
                OnlineMessage::Chat { text } => Some(text.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(sent.len(), 12);
        assert_eq!(chat_seen(&talking, app), sent, "app {app}");
    }
    // The log hash both apps check counts a chat's place: they agreed throughout.
    let words: Vec<String> = talking
        .apps
        .iter()
        .flat_map(|a| &a.sent)
        .filter_map(|(_, _, m)| match m {
            OnlineMessage::Chat { text } => Some(text.clone()),
            _ => None,
        })
        .collect();
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    no_words_kept(&talking, &words);
}

#[test]
fn chat_through_a_cut_line_and_a_crash_arrives_once_in_order_and_the_game_agrees() {
    let quiet = scripted_game(24, false, true);
    let talking = scripted_game(24, true, true);
    let messages = |net: &Net, app: usize| -> Vec<(crate::online::Role, OnlineMessage)> {
        game_entries(net, app, 1)
            .into_iter()
            .map(|e| (e.0, e.2))
            .collect()
    };
    for app in 0..2 {
        assert_eq!(messages(&talking, app), messages(&quiet, app), "app {app}");
    }
    // A was restarted from its file: its chat keeps only its place there.
    let a = without_chat(&talking, 0);
    let b = without_chat(&talking, 1);
    assert_eq!(a, b, "both logs agree, entry for entry");
    assert!(talking.apps[0].crashes == 1);
    for app in 0..2 {
        let sent: Vec<String> = talking.apps[1 - app]
            .sent
            .iter()
            .filter_map(|(_, _, m)| match m {
                OnlineMessage::Chat { text } => Some(text.clone()),
                _ => None,
            })
            .collect();
        assert!(sent.len() >= 11, "app {}: {sent:?}", 1 - app);
        assert_eq!(chat_seen(&talking, app), sent, "app {app}");
    }
    let words: Vec<String> = talking
        .apps
        .iter()
        .flat_map(|a| &a.sent)
        .filter_map(|(_, _, m)| match m {
            OnlineMessage::Chat { text } => Some(text.clone()),
            _ => None,
        })
        .collect();
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    no_words_kept(&talking, &words);
}

fn without_chat(net: &Net, app: usize) -> Vec<sim::ViewEntry> {
    sim::without_chat_words(net.view(app, 1).unwrap())
}

#[test]
fn a_chat_from_the_friends_rematch_reaches_the_window_when_the_rematch_starts_here() {
    // B accepts A's rematch and chats at once in game 2. A's copy of the
    // accept is lost on the way, so B's chat (game 2) reaches A before A has
    // started game 2; A acknowledges it, then crashes. Once B's accept comes
    // again and game 2 starts on A, the chat is shown there all the same.
    let mut net = Net::started(25, (30, 30));
    net.open_chat_now();
    net.send_now(1, OnlineMessage::Resign).unwrap();
    net.run_for(2_000);
    net.send_now(0, OnlineMessage::RematchOffer).unwrap();
    net.run_for(2_000);
    net.relay.drop_logged = 1;
    net.send_now(1, OnlineMessage::RematchAccept).unwrap();
    assert_eq!(net.apps[1].session.as_ref().unwrap().current_game(), 2);
    net.run_for(1_000);
    net.send_now(1, chat("rematch: good luck")).unwrap();
    net.run_for(6_000);
    {
        let a = net.apps[0].session.as_ref().unwrap();
        assert_eq!(a.current_game(), 1, "A has not seen the accept yet");
        assert_eq!(
            a.log(2).unwrap().recv_upto(),
            1,
            "but holds B's chat of game 2"
        );
        let file = net.apps[0].saved.as_ref().unwrap();
        let g2 = file.logs.iter().find(|l| l.game == 2).unwrap();
        assert!(
            !g2.peer[0].body.is_empty(),
            "not shown yet: its words are kept for now"
        );
    }
    assert!(!net.apps[0].chat_shown.contains_key(&(2, 1)));
    net.crash_now(0);
    net.run_for(90_000);
    let a = net.apps[0].session.as_ref().unwrap();
    assert_eq!(a.current_game(), 2);
    assert_eq!(
        net.apps[0].chat_shown.get(&(2, 1)).map(String::as_str),
        Some("rematch: good luck")
    );
    // Shown: the file keeps no words any more.
    no_words_kept(&net, &["rematch: good luck"]);
}

#[test]
fn a_chat_frame_measures_the_relay_time_like_any_frame_and_its_words_stay_out_of_the_trace() {
    // A chat message is a sealed frame like a move: sent once, stamped as it
    // arrives, its receipt on the same connection. So it is a round trip for
    // the clock as a move is (docs/online-play.md §6), and the trace keeps
    // only its number and times.
    let mut net = Net::started_on(34, (5, 5), [Some((300, 300)), None]);
    net.open_chat_now();
    let words = "a chat that times the line";
    let sent = net.send_now(0, chat(words)).unwrap();
    net.run_for(2_000);
    let s = net.apps[0].session.as_ref().unwrap();
    let t = s
        .clock_trace()
        .iter()
        .find(|t| t.seq == sent.seq)
        .expect("the chat frame's receipt is in the trace");
    assert!(t.clean, "{t:?}");
    assert_eq!(
        (t.received - t.sent, t.stamp - t.sent),
        (600, net.true_offset() as u64 + 300)
    );
    assert_eq!(s.relay_clock().up(), Some(300));
    let trace = serde_json::to_string(s.clock_trace()).unwrap();
    assert!(!trace.contains(words));
    no_words_kept(&net, &[words]);
}

// ---------------------------------------------------------------------------
// Chat asks first (owner, 2026-12-12): an invitation, consent, ending it, and
// an older friend's app (open without asking)
// ---------------------------------------------------------------------------

use crate::online::chat::{ChatAction, ChatAvailability, ChatNotice, ChatPhase, ChatState};

/// What app `app`'s window was last told about chat.
fn chat_view(net: &Net, app: usize) -> crate::online::chat::ChatView {
    net.apps[app].chat_view.expect("a chat view")
}

fn chat_phase(net: &Net, app: usize) -> ChatPhase {
    chat_view(net, app).phase
}

/// The chat invitations in app `app`'s own log of game `game`.
fn signals_sent(net: &Net, app: usize, game: u32) -> Vec<crate::online::message::ChatSignal> {
    net.apps[app]
        .session
        .as_ref()
        .unwrap()
        .log(game)
        .unwrap()
        .own
        .iter()
        .filter_map(|e| match e.message {
            crate::online::message::Message::ChatSignal(s) => Some(s),
            _ => None,
        })
        .collect()
}

#[test]
fn chat_opens_only_after_the_friend_accepts_and_either_side_ends_it_for_both() {
    let mut net = Net::started(41, (30, 30));
    for app in 0..2 {
        assert_eq!(
            chat_view(&net, app),
            crate::online::chat::ChatView {
                available: ChatAvailability::Yes,
                phase: ChatPhase::Idle,
                notice: None
            }
        );
    }
    // Nothing goes before both agreed.
    assert_eq!(
        net.send_now(0, chat("anyone there?")).unwrap_err(),
        "Chat is not open. Invite your friend to chat first."
    );
    net.chat_press(0, ChatAction::Invite).unwrap();
    net.run_for(1_000);
    assert_eq!(chat_phase(&net, 0), ChatPhase::Inviting);
    assert_eq!(chat_phase(&net, 1), ChatPhase::Invited);
    assert!(net.send_now(0, chat("still waiting")).is_err());
    assert!(net.send_now(1, chat("not yet")).is_err());
    net.chat_press(1, ChatAction::Accept).unwrap();
    net.run_for(1_000);
    assert_eq!(chat_phase(&net, 0), ChatPhase::Open);
    assert_eq!(chat_phase(&net, 1), ChatPhase::Open);
    net.send_now(0, chat("hello!")).unwrap();
    net.send_now(1, chat("hi back")).unwrap();
    net.send_now(0, mv(0)).unwrap();
    net.run_for(2_000);
    assert_eq!(chat_seen(&net, 1), vec!["hello!"]);
    assert_eq!(chat_seen(&net, 0), vec!["hi back"]);
    // B ends it: both closed, A told "Chat ended."; nothing more goes either way.
    net.chat_press(1, ChatAction::End).unwrap();
    net.run_for(1_000);
    assert_eq!(chat_view(&net, 0).notice, Some(ChatNotice::Ended));
    assert_eq!(chat_view(&net, 1).notice, Some(ChatNotice::Ended));
    for app in 0..2 {
        assert_eq!(chat_phase(&net, app), ChatPhase::Idle);
        assert!(net.send_now(app, chat("after the end")).is_err());
    }
    // Either can invite again later.
    net.run_for(1_000);
    net.chat_press(1, ChatAction::Invite).unwrap();
    net.run_for(1_000);
    net.chat_press(0, ChatAction::Accept).unwrap();
    net.run_for(1_000);
    net.send_now(1, chat("again")).unwrap();
    net.run_for(1_000);
    assert_eq!(chat_seen(&net, 0), vec!["hi back", "again"]);
    // The invitations are in the logs, never in the window's game view.
    assert_eq!(signals_sent(&net, 0, 1).len(), 2, "A: invite, accept");
    assert_eq!(signals_sent(&net, 1, 1).len(), 3, "B: accept, end, invite");
    assert!(net.window_view(0, 1).iter().all(|e| matches!(
        e.message,
        OnlineMessage::Chat { .. } | OnlineMessage::Move { .. }
    )));
    agree(&net, 1);
    let diary = net.apps[0]
        .session
        .as_ref()
        .unwrap()
        .diary()
        .lines()
        .join("\n");
    assert!(diary.contains("kind=chatSignal"), "{diary}");
    no_words_kept(&net, &["hello!", "hi back", "again"]);
}

#[test]
fn a_decline_and_an_unanswered_invitation_tell_the_inviter() {
    let mut net = Net::started(42, (30, 30));
    net.chat_press(0, ChatAction::Invite).unwrap();
    net.run_for(1_000);
    net.chat_press(1, ChatAction::Decline).unwrap();
    net.run_for(1_000);
    assert_eq!(chat_view(&net, 0).notice, Some(ChatNotice::Declined));
    assert_eq!(chat_phase(&net, 0), ChatPhase::Idle);
    assert_eq!(chat_phase(&net, 1), ChatPhase::Idle);
    // No answer: after 30 s the inviter takes it back, and the prompt goes there too.
    net.chat_press(0, ChatAction::Invite).unwrap();
    net.run_for(29_000);
    assert_eq!(chat_phase(&net, 1), ChatPhase::Invited);
    net.run_for(2_000);
    assert_eq!(chat_view(&net, 0).notice, Some(ChatNotice::NoAnswer));
    assert_eq!(chat_view(&net, 1).notice, Some(ChatNotice::Missed));
    assert_eq!(chat_phase(&net, 1), ChatPhase::Idle);
    // Cancelling takes it back at once.
    net.chat_press(1, ChatAction::Invite).unwrap();
    net.run_for(1_000);
    assert_eq!(chat_phase(&net, 0), ChatPhase::Invited);
    net.chat_press(1, ChatAction::Cancel).unwrap();
    net.run_for(1_000);
    assert_eq!(chat_phase(&net, 0), ChatPhase::Idle);
    assert!(net.chat_press(0, ChatAction::Accept).is_err());
    assert!(net.apps.iter().all(|a| a.reports.is_empty()));
}

#[test]
fn both_inviting_at_once_opens_one_chat_on_both_sides() {
    for seed in 0..40 {
        let mut net = Net::started(500 + seed, (10, 300));
        net.chat_press(0, ChatAction::Invite).unwrap();
        net.chat_press(1, ChatAction::Invite).unwrap();
        net.run_for(3_000);
        let (a, b) = (net.open_chat(0), net.open_chat(1));
        assert!(a.is_some() && a == b, "seed {seed}: {a:?} {b:?}");
        net.send_now(1, chat("we both wanted to")).unwrap();
        net.run_for(2_000);
        assert_eq!(chat_seen(&net, 0), vec!["we both wanted to"], "seed {seed}");
    }
}

#[test]
fn a_line_that_arrives_after_chat_ended_here_is_dropped_and_never_shown() {
    // A slow line both ways: B's line is on its way when A ends chat.
    let mut net = Net::started_on(43, (5, 5), [Some((400, 400)), Some((400, 400))]);
    net.open_chat_now();
    net.chat_press(0, ChatAction::End).unwrap();
    net.run_for(10);
    // B has not heard yet: its window still says open, so the line goes.
    assert_eq!(chat_phase(&net, 1), ChatPhase::Open);
    net.send_now(1, chat("did you go?")).unwrap();
    net.run_for(3_000);
    assert!(chat_seen(&net, 0).is_empty(), "dropped, never shown");
    // Its place is kept on both apps (the logs agree), without words on A.
    let a = without_chat(&net, 0);
    let b = without_chat(&net, 1);
    assert_eq!(a, b);
    let words = net.window_view(0, 1);
    assert!(words.iter().all(|e| e.message != chat("did you go?")));
    assert_eq!(net.apps[0].session.as_ref().unwrap().chat_dropped(), 1);
    let diary = net.apps[0]
        .session
        .as_ref()
        .unwrap()
        .diary()
        .lines()
        .join("\n");
    assert!(diary.contains("chatDropped game=1"), "{diary}");
    assert_eq!(chat_view(&net, 1).notice, Some(ChatNotice::Ended));
    no_words_kept(&net, &["did you go?"]);
}

#[test]
fn ending_chat_while_the_connection_is_down_reaches_the_friend_when_it_is_back() {
    let mut net = Net::started(44, (30, 30));
    net.open_chat_now();
    // A's line dies (A notices only 8 s later); A ends chat on the dead
    // line; B keeps talking meanwhile.
    net.cut_now(0, 100, 8_000);
    net.run_for(200);
    net.chat_press(0, ChatAction::End).unwrap();
    net.run_for(1_000);
    net.send_now(1, chat("are you there?")).unwrap();
    net.run_for(1_000);
    assert_eq!(chat_phase(&net, 1), ChatPhase::Open, "B has not heard yet");
    net.heal();
    net.run_for(60_000);
    for app in 0..2 {
        assert_eq!(chat_phase(&net, app), ChatPhase::Idle);
        assert_eq!(chat_view(&net, app).notice, Some(ChatNotice::Ended));
    }
    assert!(
        chat_seen(&net, 0).is_empty(),
        "B's line came after A ended chat"
    );
    assert_eq!(without_chat(&net, 0), without_chat(&net, 1));
}

#[test]
fn an_end_lost_on_the_way_is_resent_and_lines_meanwhile_are_dropped_on_arrival() {
    let mut net = Net::started(48, (30, 30));
    net.open_chat_now();
    // A's End is lost between the relay and B (A has its receipt): resent later.
    net.relay.drop_logged = 1;
    net.chat_press(0, ChatAction::End).unwrap();
    net.run_for(500);
    assert_eq!(chat_phase(&net, 1), ChatPhase::Open, "B has not heard");
    net.send_now(1, chat("still here")).unwrap();
    net.run_for(60_000);
    for app in 0..2 {
        assert_eq!(chat_phase(&net, app), ChatPhase::Idle, "app {app}");
    }
    assert!(
        chat_seen(&net, 0).is_empty(),
        "B's line came after A ended chat"
    );
    assert_eq!(net.apps[0].session.as_ref().unwrap().chat_dropped(), 1);
    assert_eq!(without_chat(&net, 0), without_chat(&net, 1));
}

/// #131: two games' logs have no order between them. What the friend's app still misses of the last
/// game's chat goes before the rematch's: else a line comes before the Accept that opens its chat
/// and loses its words, or an old invitation after the new chat's Accept closes it on one side.
#[test]
fn a_rematchs_chat_never_overtakes_the_last_games() {
    for seed in 0..8 {
        // B took A's rematch offer: what it said just before is lost between the relay and A.
        let rematch = |said_by_b: ChatAction, invited: bool| {
            let mut net = Net::started(seed, (30, 30));
            net.send_now(1, OnlineMessage::Resign).unwrap();
            net.run_for(1_000);
            net.send_now(0, OnlineMessage::RematchOffer).unwrap();
            if invited {
                net.chat_press(0, ChatAction::Invite).unwrap();
            }
            net.run_for(1_000);
            net.relay.drop_logged = 2;
            net.chat_press(1, said_by_b).unwrap();
            net.send_now(1, OnlineMessage::RematchAccept).unwrap();
            net.run_for(3_000);
            assert_eq!(net.apps[1].session.as_ref().unwrap().current_game(), 2);
            net
        };

        let mut net = rematch(ChatAction::Accept, true);
        net.send_now(1, chat("good luck")).unwrap();
        net.run_for(60_000);
        assert_eq!(chat_seen(&net, 0), vec!["good luck"], "seed {seed}");
        assert_eq!(net.open_chat(0), net.open_chat(1), "seed {seed}");

        let mut net = rematch(ChatAction::Invite, false);
        net.chat_press(0, ChatAction::Invite).unwrap();
        net.run_for(60_000);
        assert!(net.open_chat(0).is_some(), "seed {seed}: both invited");
        assert_eq!(net.open_chat(0), net.open_chat(1), "seed {seed}");
    }
}

/// While the friend is away, what the last game's chat still waits for must not use up the sending:
/// a move goes out at once.
#[test]
fn old_chat_frames_never_hold_up_a_move_while_the_friend_is_away() {
    let mut net = Net::started(3, (30, 30));
    net.open_chat_now();
    net.send_now(1, OnlineMessage::Resign).unwrap();
    net.run_for(1_000);
    net.send_now(1, OnlineMessage::RematchOffer).unwrap();
    net.run_for(2_000);
    net.cut_now(1, 100, 600_000);
    net.sleep_now(1, 600_000);
    net.run_for(3_000);
    for text in ["one", "two", "three", "four"] {
        net.send_now(0, chat(text)).unwrap();
        net.run_for(1_500);
    }
    net.chat_press(0, ChatAction::End).unwrap();
    net.send_now(0, OnlineMessage::RematchAccept).unwrap();
    net.run_for(1_000);
    for press in [ChatAction::Invite, ChatAction::Cancel].repeat(2) {
        net.chat_press(0, press).unwrap();
        net.run_for(300);
    }
    let seq = net.send_now(0, mv(0)).unwrap().seq;
    net.run_for(1_000);
    let log = net.apps[0].session.as_ref().unwrap().log(2).unwrap();
    assert!(log.own(seq).unwrap().receipt_stamp.is_some());
}

#[test]
fn a_restarted_app_is_still_in_the_same_chat_and_an_invitation_keeps_its_deadline() {
    let mut net = Net::started(45, (30, 30));
    net.open_chat_now();
    let open = net.open_chat(1);
    net.crash_now(1);
    net.run_for(30_000);
    assert_eq!(net.open_chat(1), open, "restored from its file, still open");
    assert_eq!(chat_phase(&net, 1), ChatPhase::Open);
    net.send_now(0, chat("welcome back")).unwrap();
    net.run_for(2_000);
    assert_eq!(chat_seen(&net, 1), vec!["welcome back"]);
    // An invitation pending when the app restarts still ends on time.
    net.chat_press(1, ChatAction::End).unwrap();
    net.run_for(1_000);
    net.chat_press(0, ChatAction::Invite).unwrap();
    net.run_for(1_000);
    assert_eq!(chat_phase(&net, 1), ChatPhase::Invited);
    net.crash_now(1);
    net.run_for(20_000);
    assert_eq!(
        chat_phase(&net, 1),
        ChatPhase::Invited,
        "still asked after the restart"
    );
    net.run_for(20_000);
    for app in 0..2 {
        assert_eq!(chat_phase(&net, app), ChatPhase::Idle, "app {app}");
    }
    assert_eq!(chat_view(&net, 0).notice, Some(ChatNotice::NoAnswer));
    // No words were saved, though chat's state was.
    let file = serde_json::to_string(net.apps[1].saved.as_ref().unwrap()).unwrap();
    assert!(!file.contains("welcome back"));
}

#[test]
fn with_an_older_friends_app_chat_is_open_without_asking_and_no_invitation_is_ever_sent() {
    for versions in [
        [sim::APP_VERSION, sim::OLD_APP_VERSION],
        [sim::OLD_APP_VERSION, sim::APP_VERSION],
    ] {
        let mut net = Net::started_as(46, (30, 30), [None, None], versions);
        assert!(net.legacy());
        for app in 0..2 {
            assert_eq!(
                chat_view(&net, app),
                crate::online::chat::ChatView {
                    available: ChatAvailability::FriendOld,
                    phase: ChatPhase::Open,
                    notice: None
                },
                "app {app}"
            );
            for action in [ChatAction::Invite, ChatAction::End, ChatAction::Accept] {
                assert_eq!(
                    net.chat_press(app, action).unwrap_err(),
                    "Your friend's app is older, so chat is open without asking."
                );
            }
        }
        // Lines go both ways at once, as in 0.6.0.
        net.send_now(0, chat("hello from the creator")).unwrap();
        net.send_now(1, chat("hello from the joiner")).unwrap();
        net.run_for(60_000);
        assert_eq!(chat_seen(&net, 1), vec!["hello from the creator"]);
        assert_eq!(chat_seen(&net, 0), vec!["hello from the joiner"]);
        // Nothing an older app could not read was ever sent, by either.
        for app in 0..2 {
            assert!(signals_sent(&net, app, 1).is_empty(), "app {app}");
        }
        agree(&net, 1);
    }
}

#[test]
fn chat_closes_with_the_room_and_its_state_is_gone_with_the_file() {
    let mut net = Net::started(47, (30, 30));
    net.open_chat_now();
    let now = net.now;
    let actions = net.apps[1].session.as_mut().unwrap().leave(now);
    net.run_actions_for(1, actions);
    net.run_for(5_000);
    assert_eq!(
        chat_view(&net, 0),
        crate::online::chat::ChatView {
            available: ChatAvailability::No,
            phase: ChatPhase::Idle,
            notice: None
        }
    );
    // The room is over: both sessions are gone, and so are their files.
    assert!(
        net.apps
            .iter()
            .all(|a| a.session.is_none() && a.saved.is_none())
    );
    assert!(net.chat_press(0, ChatAction::Invite).is_err());
}

/// Random chat presses and lines on a rough network (cuts, crashes,
/// duplicates, late frames): once things settle, both sides are in the same
/// chat or in none, and the game never broke.
#[test]
fn random_chat_on_a_rough_network_never_leaves_the_two_sides_in_different_chats() {
    let seeds: u64 = std::env::var("SIM_CHAT_SEEDS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(150);
    let mut opened = 0;
    for seed in 0..seeds {
        let mut net = Net::started(2_000 + seed, (10, 300));
        net.faults = Faults {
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
        };
        let mut dice = sim::Dice::new(seed ^ 0xC4A7);
        for i in 0..50 {
            let app = dice.between(0, 2) as usize;
            if dice.chance(400) {
                let _ = net.send_now(app, chat(&format!("line {i}")));
            } else {
                let action = match dice.between(0, 10) {
                    0..=3 => ChatAction::Invite,
                    4..=5 => ChatAction::Accept,
                    6 => ChatAction::Decline,
                    7 => ChatAction::Cancel,
                    8 => ChatAction::End,
                    _ => ChatAction::Dismiss,
                };
                let _ = net.chat_press(app, action);
            }
            let gap = dice.between(0, 3_000);
            net.run_for(gap);
        }
        net.heal();
        // Long enough for every invitation (30 s, 35 s) to end.
        net.run_for(90_000);
        let state = |app: usize| net.apps[app].session.as_ref().map(|s| s.chat().state());
        let ok = match (state(0), state(1)) {
            (Some(ChatState::Idle), Some(ChatState::Idle)) => true,
            (Some(ChatState::Open { chat: a }), Some(ChatState::Open { chat: b })) => a == b,
            _ => false,
        };
        if !ok {
            let tail: Vec<&String> = net.trace.iter().rev().take(150).rev().collect();
            panic!(
                "seed {}: chat disagrees: {:?} vs {:?}\n{}\n{}",
                2_000 + seed,
                state(0),
                state(1),
                net.describe(),
                tail.iter()
                    .map(|l| l.as_str())
                    .collect::<Vec<_>>()
                    .join("\n")
            );
        }
        opened += net.apps[0].chat_opened.len();
        for (app, a) in net.apps.iter().enumerate() {
            assert!(
                !a.reports.iter().any(|p| matches!(
                    p,
                    Problem::UnknownMessage | Problem::LogMismatch | Problem::Conflict
                )),
                "seed {}: app {app} reported {:?}",
                2_000 + seed,
                a.reports
            );
        }
        // The game still agrees, chat lines by their places.
        assert_eq!(
            without_chat(&net, 0),
            without_chat(&net, 1),
            "seed {}",
            2_000 + seed
        );
    }
    assert!(opened > seeds as usize, "the people did chat: {opened}");
}

// ---------------------------------------------------------------------------
// G3 (research-online-robustness.md): crossing rematch offers
// ---------------------------------------------------------------------------

/// What the window does when its log shows the rematch agreed by two
/// crossing offers and nobody has accepted (onlineStore.ts
/// `acceptCrossedRematch`): it sends one `RematchAccept`.
fn window_accepts_crossed_rematch(net: &mut Net, app: usize, game: u32) -> bool {
    let view = net.window_view(app, game);
    let offers = view
        .iter()
        .filter(|e| e.message == OnlineMessage::RematchOffer)
        .count();
    let answered = view.iter().any(|e| {
        matches!(
            e.message,
            OnlineMessage::RematchAccept | OnlineMessage::Leave
        )
    });
    let on_game = net.apps[app]
        .session
        .as_ref()
        .is_some_and(|s| s.current_game() == game);
    offers == 2 && !answered && on_game && net.send_now(app, OnlineMessage::RematchAccept).is_ok()
}

/// Both players press Rematch before either has seen the other's offer
/// (G3, a bug since 0.6.0). Both logs then hold two offers: `log.ts` counts
/// that as agreed and hides Rematch. Rust starts the next game only on an
/// accept (`check_rematch`), so two offers alone never start it (an old,
/// declined offer must never count as a yes); the window then sends one
/// accept, and game 2 starts on both apps.
#[test]
fn crossing_rematch_offers_start_the_next_game_on_both_apps() {
    for both_accept in [false, true] {
        let mut net = Net::started(61, (200, 200));
        net.send_now(1, OnlineMessage::Resign).unwrap();
        net.run_for(2_000);
        // Both press Rematch at the same moment: each offer is on its way while
        // the other is sent (200 ms each way), so they cross.
        net.send_now(0, OnlineMessage::RematchOffer).unwrap();
        net.send_now(1, OnlineMessage::RematchOffer).unwrap();
        net.run_for(10_000);
        for app in 0..2 {
            let s = net.apps[app].session.as_ref().unwrap();
            // Both apps hold both offers…
            assert!(s.log(1).unwrap().rematch_agreed(), "app {app}");
            let offers = net
                .window_view(app, 1)
                .iter()
                .filter(|e| e.message == OnlineMessage::RematchOffer)
                .count();
            assert_eq!(offers, 2, "app {app}: both offers in the window's log");
            // …and Rust's rules are unchanged: no game starts on offers alone.
            assert_eq!(s.current_game(), 1, "app {app}");
        }
        // The windows: the joiner's sends its accept first; the creator's at
        // the same moment too, or only when it has not been told of game 2.
        assert!(window_accepts_crossed_rematch(&mut net, 1, 1));
        if both_accept {
            assert!(window_accepts_crossed_rematch(&mut net, 0, 1));
        }
        net.run_for(10_000);
        if !both_accept {
            // The joiner's accept reached the creator's app, which started game 2:
            // its window has nothing to send.
            assert!(!window_accepts_crossed_rematch(&mut net, 0, 1));
        }
        let games: Vec<u32> = (0..2)
            .map(|app| net.apps[app].session.as_ref().unwrap().current_game())
            .collect();
        assert_eq!(games, vec![2, 2], "the game each app is on ({both_accept})");
        // Game 2 is played as usual; a second accept for game 1 changed nothing.
        net.send_now(1, mv(0)).unwrap(); // colours swap: the joiner is White now
        net.run_for(5_000);
        agree(&net, 1);
        agree(&net, 2);
        for app in 0..2 {
            let a = &net.apps[app];
            assert!(a.reports.is_empty(), "app {app}: {:?}", a.reports);
            assert_eq!(net.plies_shown(app, 2), 1, "app {app}");
            let accepts = net
                .window_view(app, 1)
                .iter()
                .filter(|e| e.message == OnlineMessage::RematchAccept)
                .count();
            assert_eq!(accepts, 1 + usize::from(both_accept), "app {app}");
        }
    }
}

// ---------------------------------------------------------------------------
// The board check (protocol 2): every move and sync carries the board's
// fingerprint; the simulated windows compare (sim.rs `check_boards`)
// ---------------------------------------------------------------------------

use crate::online::message::MismatchOn;

/// The board stops in a game's view: (who said it, ply, where).
fn stops(net: &Net, app: usize, game: u32) -> Vec<(crate::online::Role, u32, MismatchOn)> {
    net.view(app, game)
        .unwrap()
        .into_iter()
        .filter_map(|e| match e.3 {
            OnlineMessage::BoardMismatch { ply, on } => Some((e.0, ply, on)),
            _ => None,
        })
        .collect()
}

#[test]
fn honest_moves_carry_boards_that_always_match_and_syncs_state_the_current_one() {
    let mut net = Net::started(70, (30, 30));
    for ply in 0..6 {
        net.send_now((ply % 2) as usize, mv(ply)).unwrap();
        net.run_for(1_000);
    }
    // A long quiet: syncs go both ways, each with the current board.
    net.run_for(40_000);
    for app in 0..2 {
        assert!(net.apps[app].mismatches.is_empty(), "app {app}");
        assert!(stops(&net, app, 1).is_empty());
        let s = net.apps[app].session.as_ref().unwrap();
        let log = s.log(1).unwrap();
        assert_eq!(
            log.current_board(),
            (
                6,
                crate::online::message::board_from_hex(&board_after(6)).unwrap()
            )
        );
        // The friend's latest sync said the same position.
        assert_eq!(log.peer_board, Some(log.current_board()), "app {app}");
    }
    agree(&net, 1);
}

#[test]
fn a_modified_app_that_claims_another_board_stops_the_game_on_both_apps() {
    let mut net = Net::started(71, (30, 30));
    net.send_now(0, mv(0)).unwrap();
    net.run_for(2_000);
    // B's app claims a board that is not the one its move makes.
    let wrong = OnlineMessage::Move {
        ply: 1,
        uci: LINE[1].into(),
        think_ms: 500,
        board: "0000000000000000".into(),
    };
    net.send_now(1, wrong).unwrap();
    net.run_for(5_000);
    // A's window found it at once and told B: both logs hold the same stop.
    assert_eq!(net.apps[0].mismatches.get(&1), Some(&MismatchOn::Move));
    for app in 0..2 {
        assert_eq!(
            stops(&net, app, 1),
            vec![(crate::online::Role::Creator, 2, MismatchOn::Move)],
            "app {app}"
        );
        // Each app files a report: a real mismatch is a bug worth hearing of.
        assert!(
            net.apps[app].reports.contains(&Problem::BoardMismatch),
            "app {app}: {:?}",
            net.apps[app].reports
        );
    }
    // The diary of the app that found it notes the stop by its kind (no board in it).
    let diary = net.apps[0]
        .session
        .as_ref()
        .unwrap()
        .diary()
        .lines()
        .join("\n");
    assert!(diary.contains("kind=boardMismatch"), "{diary}");
    assert!(!diary.contains("0000000000000000"));
    agree(&net, 1);
}

#[test]
fn a_sync_stating_another_board_stops_the_game_on_both_apps() {
    let mut net = Net::started(72, (30, 30));
    net.send_now(0, mv(0)).unwrap();
    net.run_for(2_000);
    // A's app changes its own record of its move's board afterwards (a modified or broken
    // app): the move itself matched, but A's next sync states another board.
    {
        let log = net.apps[0].session.as_mut().unwrap().logs_mut_for_tests(1);
        if let Message::Game(OnlineMessage::Move { board, .. }) = &mut log.own[1].message {
            *board = "ffffffffffffffff".into();
        }
    }
    // Quiet for long enough that A syncs.
    net.run_for(40_000);
    assert_eq!(net.apps[1].mismatches.get(&1), Some(&MismatchOn::Sync));
    for app in 0..2 {
        assert_eq!(
            stops(&net, app, 1),
            vec![(crate::online::Role::Joiner, 1, MismatchOn::Sync)],
            "app {app}"
        );
    }
}

// ---------------------------------------------------------------------------
// 4429 (docs/online-testing.md R4; owner, 2026-12-13): the relay refused this
// address for too many new connections. The next try waits 60–70 s, and a
// code waiting for its friend is never ended by it.
// ---------------------------------------------------------------------------

fn retry_after(actions: &[Action]) -> Option<u64> {
    actions.iter().find_map(|a| match a {
        Action::Emit(OnlineEvent::Connection {
            state: crate::online::events::ConnectionState::Reconnecting,
            retry_at,
            ..
        }) => *retry_at,
        _ => None,
    })
}

fn ended_in(actions: &[Action]) -> Option<OnlineEnd> {
    actions.iter().find_map(|a| match a {
        Action::Emit(OnlineEvent::Ended { reason }) => Some(reason.clone()),
        _ => None,
    })
}

fn connects(actions: &[Action]) -> bool {
    actions.iter().any(|a| matches!(a, Action::Connect { .. }))
}

/// After a 4429 at `now`: no try before 60 s, one by 70 s.
fn waits_a_minute(s: &mut Session, now: u64, out: &[Action]) {
    assert_eq!(ended_in(out), None, "a 4429 ends nothing");
    let at = retry_after(out).expect("a retry time");
    assert!(
        (now + crate::online::session::RATE_LIMITED_WAIT
            ..=now
                + crate::online::session::RATE_LIMITED_WAIT
                + crate::online::session::RATE_LIMITED_JITTER)
            .contains(&at),
        "retry {} ms after the 4429",
        at - now
    );
    assert!(!connects(&s.handle(now + 59_999, Input::Tick)));
    assert!(connects(&s.handle(at, Input::Tick)));
}

#[test]
fn a_waiting_code_refused_4429_waits_a_minute_and_is_never_ended() {
    use crate::online::relay::Endpoint;
    let setup = crate::online::message::GameSetup {
        time_control: crate::online::message::TimeControl {
            minutes: 5,
            increment: 0,
        },
        creator_color: crate::online::message::Color::White,
    };
    for seed in 0..20u64 {
        // Refused at the door before the room took it (on /create)…
        let code = crate::online::code::GameCode::new(5 + seed as u32, 6).unwrap();
        let (mut creator, _) = Session::create(0, setup, "0.8.0", seed, Box::new(move || code));
        creator.handle(10, Input::Connected);
        let out = creator.handle(
            20,
            Input::Closed {
                code: Some(4429),
                no_pong: false,
            },
        );
        waits_a_minute(&mut creator, 20, &out);
        // …and again once it had its room and the code's ticket (on /resume).
        let mut relay = sim::RelayModel::default();
        let (mut creator, _) = Session::create(0, setup, "0.8.0", seed, Box::new(move || code));
        creator.handle(10, Input::Connected);
        for o in relay.open(10, 1, 0, Endpoint::Create, code.room().as_str()) {
            if let sim::RelayOut::Text(_, t) = o {
                creator.handle(11, Input::Text(t));
            }
        }
        assert_eq!(creator.connection_label(), "connected");
        let out = creator.handle(
            30_000,
            Input::Closed {
                code: Some(4429),
                no_pong: false,
            },
        );
        waits_a_minute(&mut creator, 30_000, &out);
    }
}

#[test]
fn a_game_in_play_refused_4429_waits_a_minute_then_resumes() {
    for seed in 0..10u64 {
        let mut net = Net::started(seed, (20, 60));
        let now = net.now;
        let s = net.apps[1].session.as_mut().unwrap();
        let out = s.handle(
            now,
            Input::Closed {
                code: Some(4429),
                no_pong: false,
            },
        );
        waits_a_minute(s, now, &out);
    }
}

/// Review 2, item 4: Leave during the wait after a 4429 keeps the wait
/// (going now would only be refused again, and count against the network's
/// limit), saves the Leave at once, and gives the leave its time after the
/// wait: it goes when the minute is over.
#[test]
fn leave_during_the_wait_after_a_4429_keeps_the_wait() {
    let mut net = Net::started(30, (20, 60));
    let now = net.now;
    let s = net.apps[1].session.as_mut().unwrap();
    let refused = s.handle(
        now,
        Input::Closed {
            code: Some(4429),
            no_pong: false,
        },
    );
    let at = retry_after(&refused).expect("a retry time");
    let out = s.leave(now + 1_000);
    assert!(s.is_leaving());
    assert!(!connects(&out), "not before its minute");
    assert!(
        out.iter().any(|a| matches!(a, Action::Save(_))),
        "saved at once"
    );
    let before = s.handle(at - 1, Input::Tick);
    assert!(
        !connects(&before) && ended_in(&before).is_none(),
        "still leaving"
    );
    assert!(connects(&s.handle(at, Input::Tick)), "then it goes");
}

#[test]
fn a_join_refused_4429_before_the_key_exchange_ends_with_try_again_in_a_minute() {
    // The person pressed Join: told at once (unchanged since 0.6.0).
    let code = crate::online::code::GameCode::new(5, 6).unwrap();
    let (mut joiner, _) = Session::join(0, code, "0.8.0", 3);
    joiner.handle(10, Input::Connected);
    let out = joiner.handle(
        20,
        Input::Closed {
            code: Some(4429),
            no_pong: false,
        },
    );
    assert_eq!(ended_in(&out), Some(OnlineEnd::RateLimited));
}

/// Leave was pressed, saved and sent, and the app stopped before the leave
/// was done (closed at once, or a panic and a restart from the file): the
/// game restored from its file goes on leaving and ends, file and all,
/// within the leave's wait. Found by the four-thread race test in
/// #22: a move or a resignation made while the line is down is saved at once,
/// not only once the line is back. An app that crashes (or is closed) before
/// then goes on from its file, and the action reaches the friend once.
#[test]
fn an_action_made_while_the_line_is_down_survives_a_crash_before_it_is_back() {
    for (seed, action) in [(91, mv(0)), (92, OnlineMessage::Resign)] {
        let mut net = Net::started(seed, (30, 30));
        net.cut_now(0, 100, 100);
        net.run_for(150);
        assert!(
            !net.apps[0].session.as_ref().unwrap().is_seated(),
            "seed {seed}: the line is down"
        );
        net.send_now(0, action.clone()).unwrap();
        // A crashes before its line is back, and comes back from its file.
        net.crash_now(0);
        net.heal();
        net.run_for(60_000);
        agree(&net, 1);
        let game: Vec<OnlineMessage> = game_entries(&net, 0, 1).into_iter().map(|e| e.2).collect();
        assert_eq!(game, vec![action], "seed {seed}");
    }
}

/// `manager_tests.rs`: a Return right after such a leave ran the game again
/// as if nothing had happened, while the friend had been told it was over.
#[test]
fn a_game_restored_after_its_leave_was_saved_goes_on_leaving() {
    let mut net = Net::started(21, (30, 30));
    net.send_now(0, mv(0)).unwrap();
    net.run_for(1_000);
    net.leave_now(0);
    let saved = net.apps[0].saved.clone().expect("saved before it is sent");
    net.run_for(200);
    // A stops here, before its leave is done.
    net.apps[0].session = None;
    let (s, actions) = Session::restore(net.now, &saved, sim::APP_VERSION, 7).unwrap();
    assert!(s.is_leaving());
    net.apps[0].session = Some(s);
    net.run_actions_for(0, actions);
    net.run_for(LEAVE_WAIT_RECONNECTING);
    assert!(net.apps[0].session.is_none(), "it ended");
    assert!(net.apps[0].saved.is_none(), "its file is gone");
}

// ---------------------------------------------------------------------
// Names (message.rs, "Names"; owner, 2026-12-15)
// ---------------------------------------------------------------------

/// The names an app sent, in order, in every game of the room.
fn names_sent(net: &Net, app: usize) -> Vec<String> {
    let s = net.apps[app].session.as_ref().unwrap();
    (1..=20)
        .filter_map(|game| s.log(game))
        .flat_map(|log| {
            log.own.iter().filter_map(|e| match &e.message {
                crate::online::message::Message::Name(name) => Some(name.clone()),
                _ => None,
            })
        })
        .collect()
}

/// The app's settings now say `name`, as the window tells Rust (`online_my_name`).
fn rename_player(net: &mut Net, app: usize, name: Option<&str>) {
    let now = net.now;
    let actions = net.apps[app]
        .session
        .as_mut()
        .unwrap()
        .set_my_name(now, name);
    net.run_actions_for(app, actions);
}

fn told(name: &str) -> Option<Option<String>> {
    Some(Some(name.to_owned()))
}

#[test]
fn names_in_the_settings_reach_both_windows_after_the_hellos_cleaned() {
    let versions = [sim::APP_VERSION; 2];
    let mut net = Net::started_named(
        48,
        (30, 30),
        [None, None],
        versions,
        [Some("Asha"), Some("  Ravi   Kumar ")],
    );
    net.run_for(5_000);
    assert_eq!(net.apps[1].friend_name_told, told("Asha"));
    assert_eq!(net.apps[0].friend_name_told, told("Ravi Kumar"));
    // Each sent its own once: after its hello, the first message of a room.
    assert_eq!(names_sent(&net, 0), ["Asha"]);
    assert_eq!(names_sent(&net, 1), ["Ravi Kumar"]);
    for app in 0..2 {
        let first = &net.apps[app].session.as_ref().unwrap().log(1).unwrap().own[0].message;
        assert!(
            matches!(first, crate::online::message::Message::Hello(_)),
            "app {app}"
        );
    }
    agree(&net, 1);
}

#[test]
fn a_new_name_reaches_the_friend_at_once_the_same_one_is_not_sent_again_and_none_takes_it_back() {
    let versions = [sim::APP_VERSION; 2];
    let mut net = Net::started_named(49, (30, 30), [None, None], versions, [Some("Asha"), None]);
    net.run_for(5_000);
    assert_eq!(net.apps[1].friend_name_told, told("Asha"));
    // The joiner has no name: it sends none, and its friend's window is never told one.
    assert_eq!(net.apps[0].friend_name_told, None);
    assert!(names_sent(&net, 1).is_empty());
    rename_player(&mut net, 0, Some("Asha Rao"));
    net.run_for(5_000);
    assert_eq!(net.apps[1].friend_name_told, told("Asha Rao"));
    // The same name once cleaned: nothing new goes.
    rename_player(&mut net, 0, Some(" Asha  Rao "));
    rename_player(&mut net, 1, Some("Ravi"));
    net.run_for(5_000);
    assert_eq!(net.apps[0].friend_name_told, told("Ravi"));
    // No name any more: the friend's window shows none again.
    rename_player(&mut net, 0, None);
    net.run_for(5_000);
    assert_eq!(net.apps[1].friend_name_told, Some(None));
    assert_eq!(names_sent(&net, 0), ["Asha", "Asha Rao", ""]);
    agree(&net, 1);
}

#[test]
fn an_older_friends_app_is_never_sent_a_name_and_its_friend_shows_none() {
    for versions in [
        [sim::APP_VERSION, sim::OLD_APP_VERSION],
        [sim::OLD_APP_VERSION, sim::APP_VERSION],
    ] {
        let mut net = Net::started_named(
            50,
            (30, 30),
            [None, None],
            versions,
            [Some("Asha"), Some("Ravi")],
        );
        rename_player(&mut net, 0, Some("Asha Rao"));
        net.run_for(5_000);
        // An app without the mark would end the game on a type it does not know: none was sent.
        for app in 0..2 {
            assert!(names_sent(&net, app).is_empty(), "app {app}");
            assert_eq!(net.apps[app].friend_name_told, None, "app {app}");
        }
        agree(&net, 1);
    }
}

#[test]
fn after_a_restart_the_window_is_told_the_friends_name_again_and_no_name_is_sent_twice() {
    let versions = [sim::APP_VERSION; 2];
    let mut net = Net::started_named(
        51,
        (30, 30),
        [None, None],
        versions,
        [Some("Asha"), Some("Ravi")],
    );
    net.run_for(5_000);
    net.apps[1].friend_name_told = None;
    net.crash_now(1);
    net.run_for(60_000);
    assert_eq!(net.apps[1].friend_name_told, told("Asha"));
    assert_eq!(names_sent(&net, 1), ["Ravi"]);
    agree(&net, 1);
}

/// The window saves a game with each log. A log before the name would write a finished game's row
/// in Games as "Friend" and then again as "Asha", and so move it to the top of the list
/// (docs/database.md, "Online games").
#[test]
fn a_restored_game_names_the_friend_before_its_log() {
    let net = Net::started_named(
        51,
        (30, 30),
        [None, None],
        [sim::APP_VERSION; 2],
        [Some("Asha"), Some("Ravi")],
    );
    let saved = net.apps[1].saved.clone().unwrap();
    let (_, actions) = Session::restore(net.now, &saved, sim::APP_VERSION, 7).unwrap();
    let order: Vec<_> = actions
        .iter()
        .filter_map(|a| match a {
            Action::Emit(OnlineEvent::FriendName { name }) => Some(name.clone()),
            Action::Emit(OnlineEvent::Log { .. }) => Some(None),
            _ => None,
        })
        .collect();
    assert_eq!(order, [Some("Asha".to_owned()), None], "the name, the log");
}

/// Black, away, is out of time, and White's win on time is final. The relay restarts on a machine
/// whose clock is `behind`, and Black is there first with a move it made too late, `back` after its
/// line broke. Answers how long after the restart that move reached the relay.
///
/// The move stays too late in both apps while the clock is behind by less than that (#146). A clock
/// further behind is not covered: the move then gets a stamp below the deadline, and the win is
/// taken back in both apps. Cloudflare's machines differ by milliseconds, and coming back takes
/// several round trips. Stamps that begin ahead of the clock after a restart would cover more, but
/// they made moves that came in time too late
/// (`a_move_made_in_time_counts_when_the_relay_has_just_restarted`).
fn a_win_on_time_stays_when_the_relays_clock_goes_back(
    behind: u64,
    back: u64,
    white_reopened: bool,
) -> u64 {
    let mut net = Net::started(1, (2, 2));
    for ply in 0..3 {
        net.send_now(ply as usize % 2, mv(ply)).unwrap();
        net.run_for(2_000);
    }
    let due = net.judged(0, 1).unwrap().deadline().unwrap();
    run_to(&mut net, due - 2_000);
    net.cut_now(1, 10, back);
    run_to(&mut net, due - 500);
    let late = net.send_now(1, mv(3)).unwrap().seq;
    run_to(&mut net, due + 5);
    net.send_now(0, OnlineMessage::FlagClaim).unwrap();
    net.run_for(5);
    let won = (3, Some(Ending::Flag(Color::Black)), true);
    let shown = |net: &Net, i: usize| {
        net.judged(i, 1)
            .map(|j| (j.plies, j.end, j.final_))
            .unwrap()
    };
    assert_eq!(shown(&net, 0), won);

    if white_reopened {
        net.crash_now(0);
    } else {
        net.sleep_now(0, 8_000);
    }
    let restarted = sim::EPOCH + net.now;
    net.restart_relay_now();
    net.relay.skew -= behind as i64;
    net.run_for(4_000);
    let black = net.apps[1].session.as_ref().unwrap();
    let stamp = black.log(1).unwrap().own(late).unwrap().receipt_stamp;
    assert!(
        stamp.is_some_and(|t| t > due),
        "{stamp:?} after {due} ({behind} behind, back after {back})"
    );
    for _ in 0..600 {
        net.run_for(100);
        // Nothing is shown while the app is closed.
        if net.judged(0, 1).is_some() {
            assert_eq!(shown(&net, 0), won, "White's result at {}", net.now);
        }
    }
    assert_eq!(shown(&net, 0), won, "White's app is back");
    assert_eq!(shown(&net, 1), won, "Black's app agrees");
    stamp.unwrap() + behind - restarted
}

#[test]
fn a_win_on_time_stays_when_the_relays_clock_goes_back_and_the_friend_is_there_first() {
    let mut soonest = u64::MAX;
    // From the first moment after the restart on.
    for back in (1_502..1_630).step_by(8) {
        for reopened in [false, true] {
            let took = a_win_on_time_stays_when_the_relays_clock_goes_back(0, back, reopened);
            a_win_on_time_stays_when_the_relays_clock_goes_back(took - 1, back, reopened);
            soonest = soonest.min(took);
        }
    }
    assert!(
        soonest < 20,
        "Black is there {soonest} ms after the restart"
    );
}

/// White resigns while Black is away, and that is final. Black, away, had resigned too, a little
/// before White did, and gets to the relay first after it restarted with its clock `behind`: White
/// is still the one whose resignation came first, in both apps, while the clock is behind by less
/// than Black needed to come back (#146; further behind is not covered, as above). `back` after its
/// line broke Black notices. Answers how long after the restart its resignation reached the relay.
fn a_resignation_stays_when_the_relays_clock_goes_back(behind: u64, back: u64) -> u64 {
    let mut net = Net::started(1, (2, 2));
    for ply in 0..3 {
        net.send_now(ply as usize % 2, mv(ply)).unwrap();
        net.run_for(2_000);
    }
    net.cut_now(1, 10, back);
    net.run_for(900);
    let second = net.send_now(1, OnlineMessage::Resign).unwrap().seq;
    net.run_for(600);
    let first = net.send_now(0, OnlineMessage::Resign).unwrap().seq;
    net.run_for(5);
    let shown = |net: &Net, i: usize| net.judged(i, 1).map(|j| (j.end, j.final_)).unwrap();
    let lost = (Some(Ending::Resigned(Role::Creator)), true);
    assert_eq!(shown(&net, 0), lost, "final while Black is away");

    net.sleep_now(0, 8_000);
    let restarted = sim::EPOCH + net.now;
    net.restart_relay_now();
    net.relay.skew -= behind as i64;
    for _ in 0..600 {
        net.run_for(100);
        // The window remembers this end as final for as long as it is the same one.
        let end = shown(&net, 0).0;
        assert_eq!(end, lost.0, "White's result at {} ({back})", net.now);
    }
    let stamp = |app: usize, seq| {
        let log = net.apps[app].session.as_ref().unwrap().log(1).unwrap();
        log.own(seq).unwrap().receipt_stamp.unwrap()
    };
    assert!(stamp(1, second) > stamp(0, first), "back after {back}");
    assert_eq!(shown(&net, 0), lost);
    assert_eq!(shown(&net, 1), lost, "Black's app agrees");
    stamp(1, second) + behind - restarted
}

#[test]
fn a_resignation_stays_when_the_relays_clock_goes_back_and_the_friend_is_there_first() {
    let mut soonest = u64::MAX;
    // From the first moment after the restart on.
    for back in (1_044..1_170).step_by(8) {
        let took = a_resignation_stays_when_the_relays_clock_goes_back(0, back);
        a_resignation_stays_when_the_relays_clock_goes_back(took - 1, back);
        soonest = soonest.min(took);
    }
    assert!(
        soonest < 20,
        "Black is there {soonest} ms after the restart"
    );
}

/// Black's line breaks, and Black moves with 27 ms left on its clock. The relay restarts, and the
/// move reaches it 438 ms later than it was made, less than the network's allowance: it counts, in
/// both apps. The stamps of a restarted relay once began 100 ms ahead of its clock, and Black lost
/// this game on time.
#[test]
fn a_move_made_in_time_counts_when_the_relay_has_just_restarted() {
    let mut net = Net::started(1, (2, 2));
    // Each move with the time its player really took.
    let play = |net: &mut Net, ply: u32| {
        let app = ply as usize % 2;
        let mut message = mv(ply);
        if ply > 0
            && let OnlineMessage::Move { think_ms, .. } = &mut message
        {
            *think_ms = (net.now - net.turn_since(app, 1).unwrap()) as _;
        }
        net.send_now(app, message).unwrap().seq
    };
    for ply in 0..3 {
        play(&mut net, ply);
        net.run_for(2_000);
    }
    let due = net.judged(0, 1).unwrap().deadline().unwrap();
    run_to(&mut net, due - 2_000);
    net.cut_now(1, 10, 1_430);
    run_to(&mut net, due - 525);
    let seq = play(&mut net, 3);
    run_to(&mut net, due - 120);
    net.sleep_now(0, 8_000);
    net.restart_relay_now();
    net.run_for(4_000);
    let black = net.apps[1].session.as_ref().unwrap();
    let stamp = black.log(1).unwrap().own(seq).unwrap().receipt_stamp;
    assert_eq!(stamp, Some(due - 89), "the time it reached the relay");
    net.run_for(45_000);
    for app in 0..2 {
        let j = net.judged(app, 1).unwrap();
        assert_eq!((j.plies, j.end), (4, None), "app {app}");
    }
}

/// White's chat line reached Black but its receipt did not reach White, so White sends it again,
/// stamped after Black's deadline. Black's answer in chat follows the first copy, and Black's move,
/// made in time, comes behind it (it goes again at RESEND_RATE). White's window must not call the
/// flag final on the word of the chat line sent twice.
#[test]
fn a_chat_line_sent_twice_never_makes_a_flag_final_before_the_friends_move() {
    let mut net = Net::started(12, (40, 40));
    net.open_chat_now();
    for ply in 0..3 {
        net.send_now(ply as usize % 2, mv(ply)).unwrap();
        net.run_for(2_000);
    }
    net.run_for(10_000);
    let due = net.judged(0, 1).unwrap().deadline().unwrap();
    let chat = |text: &str| OnlineMessage::Chat { text: text.into() };
    run_to(&mut net, due - 20_000);
    net.send_now(0, chat("good luck")).unwrap();
    net.cut_now(0, 60, 500);
    net.sleep_now(0, 23_000);
    net.run_for(5_000);
    net.send_now(1, chat("thanks")).unwrap();
    net.run_for(5_000);
    net.send_now(1, mv(3)).unwrap();
    net.run_for(1_000);
    let black = net.apps[1].session.as_ref().unwrap().log(1).unwrap();
    let moved = black.last_own_move().unwrap().receipt_stamp.unwrap();
    assert!(moved < due, "Black moved in time");
    for _ in 0..4_000 {
        net.run_for(5);
        let j = net.judged(0, 1).unwrap();
        assert!(
            !(j.final_ && j.plies == 3),
            "final without Black's move: {:?} at {}",
            j.end,
            net.now
        );
    }
    assert_eq!(net.judged(0, 1).unwrap().plies, 4, "Black's move counts");
    agree(&net, 1);
}

/// A damaged file: the friend's last entry acknowledges more than we ever sent.
#[test]
fn a_saved_acknowledgement_past_our_own_entries_does_not_crash_the_app() {
    let mut net = Net::started(12, (40, 40));
    for ply in 0..4 {
        net.send_now(ply as usize % 2, mv(ply)).unwrap();
        net.run_for(2_000);
    }
    let mut saved = net.apps[0].saved.clone().unwrap();
    let log = saved.logs.last_mut().unwrap();
    log.peer.last_mut().unwrap().ack = 99;
    // Refused as damaged, or read: both are fine.
    let _ = Session::restore(net.now, &saved, sim::APP_VERSION, 7);
}

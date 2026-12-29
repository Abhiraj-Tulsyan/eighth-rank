//! Manager tests (docs/online-multi-game-plan.md §10.1): several games at
//! once between real runners through the relay model, the limit, codes,
//! names, files and the move from 0.7.0, the supervisor, races and
//! deadlocks, chat kept to its own game, and faults put on one game while
//! the others must not notice. Expected values come from the design (the
//! owner's decisions of 2026-12-13) and the protocol, never from what the
//! code happens to print.
//!
//! Every test runs under a hard time limit (`within`), so a deadlock fails
//! it; most run in Tokio's paused time, so they are fast and the same on
//! every run.

use std::sync::Arc;
use std::time::Duration;

use super::*;
use crate::online::chat::{ChatAction, ChatPhase, ChatView};
use crate::online::events::{OnlineEnd, OnlineEvent, OnlineLogEntry};
use crate::online::message::{OnlineMessage, TEST_BOARD};
use crate::online::testkit::*;
use crate::online::transport::{Connector, Incoming, Outgoing};

const UCI: [&str; 8] = [
    "e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "g8f6", "d2d3", "f8c5",
];

fn mv(ply: u32, uci: &str) -> OnlineMessage {
    OnlineMessage::Move {
        ply,
        uci: uci.into(),
        think_ms: 500,
        board: TEST_BOARD.into(),
    }
}

fn chat(text: &str) -> OnlineMessage {
    OnlineMessage::Chat { text: text.into() }
}

/// Two apps with seeded games (the same story every run).
fn apps(relay: &Arc<MemoryRelay>) -> (App, App) {
    (
        App::with_config(relay, 0, seeded_config(0)),
        App::with_config(relay, 1, seeded_config(1)),
    )
}

/// `n` games between `a` (creates every one) and `b` (joins): the same
/// friend in all of them. Each game's ids on both apps.
async fn games(a: &App, b: &App, n: usize) -> Vec<(GameId, GameId)> {
    let mut out = Vec::new();
    for _ in 0..n {
        out.push(start_game(a, b).await);
    }
    out
}

fn log_of(app: &App, id: &GameId, game: u32) -> Vec<OnlineLogEntry> {
    last_log_in(&app.events_of(id), game)
}

fn moves_of(entries: &[OnlineLogEntry]) -> Vec<String> {
    entries
        .iter()
        .filter_map(|e| match &e.message {
            OnlineMessage::Move { uci, .. } => Some(uci.clone()),
            _ => None,
        })
        .collect()
}

fn chats_of(entries: &[OnlineLogEntry]) -> Vec<(bool, String)> {
    entries
        .iter()
        .filter_map(|e| match &e.message {
            OnlineMessage::Chat { text } => Some((e.mine, text.clone())),
            _ => None,
        })
        .collect()
}

fn ended_of(events: &[OnlineEvent]) -> Option<OnlineEnd> {
    events.iter().find_map(|e| match e {
        OnlineEvent::Ended { reason } => Some(reason.clone()),
        _ => None,
    })
}

fn chat_view(events: &[OnlineEvent]) -> Option<ChatView> {
    events.iter().rev().find_map(|e| match e {
        OnlineEvent::Chat { chat } => Some(*chat),
        _ => None,
    })
}

/// Waits (polling, in the test's time) until `f` holds.
async fn until(what: &str, ms: u64, f: impl Fn() -> bool) {
    within(what, ms, async {
        while !f() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await;
}

/// The code a game of `a` shows (it is still waiting for its friend).
async fn code_shown(a: &App, id: &GameId) -> crate::online::code::GameCode {
    until("a code", 10_000, || code_of(&a.events_of(id)).is_some()).await;
    code_of(&a.events_of(id)).unwrap()
}

/// A move in game `i`: White's (the creator, A) on even plies.
async fn play(a: &App, b: &App, ids: &(GameId, GameId), ply: u32, uci: &str) {
    let (mover, id) = if ply.is_multiple_of(2) {
        (a, &ids.0)
    } else {
        (b, &ids.1)
    };
    mover.online.send(id, mv(ply, uci)).await.unwrap();
}

// ---------------------------------------------------------------------------
// Several games, the limit, codes
// ---------------------------------------------------------------------------

#[tokio::test(start_paused = true)]
async fn ten_games_run_at_once_and_the_eleventh_is_refused() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 9).await;
        // A code still waiting for its friend counts: the 10th.
        let waiting = a.create(setup()).await.unwrap();
        assert_eq!(a.online.games(&a.env()).await.len(), 10);
        assert_eq!(a.create(setup()).await.unwrap_err(), TOO_MANY);
        // Joining someone else's code is the 11th too.
        let c = App::with_config(&relay, 2, seeded_config(2));
        let theirs = c.create(setup()).await.unwrap();
        let code = code_shown(&c, &theirs).await;
        assert_eq!(a.join(code).await.unwrap_err(), TOO_MANY);
        // Your own code says so, even at the limit.
        let mine = code_shown(&a, &waiting).await;
        assert!(
            a.join(mine)
                .await
                .unwrap_err()
                .starts_with("This is the code of your own game")
        );
        // A finished game whose room is still open counts as well.
        a.online
            .send(&pairs[0].0, OnlineMessage::Resign)
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert_eq!(a.create(setup()).await.unwrap_err(), TOO_MANY);
        // Every game plays its own moves.
        for (i, ids) in pairs.iter().enumerate().skip(1) {
            play(&a, &b, ids, 0, UCI[i % 8]).await;
        }
        for (i, ids) in pairs.iter().enumerate().skip(1) {
            let want = vec![UCI[i % 8].to_owned()];
            until("the move in its own game", 10_000, || {
                moves_of(&log_of(&b, &ids.1, 1)) == want
            })
            .await;
        }
        // Leaving one frees a place.
        a.online.leave(a.env(), &waiting).await.unwrap();
        until("the code given up", 10_000, || {
            a.events_of(&waiting)
                .iter()
                .any(|e| matches!(e, OnlineEvent::Ended { .. }))
        })
        .await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(a.online.games(&a.env()).await.len(), 9);
        a.create(setup()).await.unwrap();
        assert_eq!(a.online.running_count(), 10);
        assert!(a.reports.lock().unwrap().is_empty());
        assert!(b.reports.lock().unwrap().is_empty());
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn commands_reach_only_their_own_game_and_an_unknown_id_says_so() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 3).await;
        play(&a, &b, &pairs[1], 0, "d2d4").await;
        until("game 2's move", 10_000, || {
            moves_of(&log_of(&b, &pairs[1].1, 1)) == ["d2d4"]
        })
        .await;
        tokio::time::sleep(Duration::from_secs(1)).await;
        for ids in [&pairs[0], &pairs[2]] {
            assert!(moves_of(&log_of(&a, &ids.0, 1)).is_empty());
            assert!(moves_of(&log_of(&b, &ids.1, 1)).is_empty());
        }
        // Each game's own test log: game 2 has the move, the others none.
        assert_eq!(
            a.online.test_log(&pairs[1].0).await.unwrap()["entries"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert!(
            a.online.test_log(&pairs[0].0).await.unwrap()["entries"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        let unknown = GameId::from_bytes([0xEE; 16]);
        assert_eq!(
            a.online.send(&unknown, mv(0, "e2e4")).await.unwrap_err(),
            NOT_RUNNING
        );
        assert_eq!(
            a.online
                .chat(&unknown, ChatAction::Invite)
                .await
                .unwrap_err(),
            NOT_RUNNING
        );
        // B's ids are not A's: a game is known by its id on its own computer only.
        assert_eq!(
            a.online.send(&pairs[0].1, mv(0, "e2e4")).await.unwrap_err(),
            NOT_RUNNING
        );
        // An ended game's id says so too.
        b.online.leave(b.env(), &pairs[2].1).await.unwrap();
        until("game 3 over", 10_000, || {
            ended_of(&a.events_of(&pairs[2].0)) == Some(OnlineEnd::FriendLeft)
        })
        .await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(
            a.online.send(&pairs[2].0, mv(0, "e2e4")).await.unwrap_err(),
            NOT_RUNNING
        );
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn the_same_code_twice_and_your_own_code_are_refused_at_once() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let mine = a.create(setup()).await.unwrap();
        let code = code_shown(&a, &mine).await;
        let first_group: String = code.display().chars().take(4).collect();
        // A types its own game's code.
        assert_eq!(
            a.join(code).await.unwrap_err(),
            format!("This is the code of your own game '{first_group}'. Send it to your friend.")
        );
        // B joins, then types the same code again: refused, naming the game.
        let joined = b.join(code).await.unwrap();
        b.wait_game(&joined, "the invitation", 10_000, |e| {
            e.iter()
                .any(|e| matches!(e, OnlineEvent::Invitation { .. }))
        })
        .await;
        assert_eq!(
            b.join(code).await.unwrap_err(),
            format!("You already joined this game: '{first_group}'.")
        );
        // Two joins of one code at the same instant (a double click): one game.
        let other = a.create(setup()).await.unwrap();
        let code2 = code_shown(&a, &other).await;
        let (x, y) = tokio::join!(b.join(code2), b.join(code2));
        assert!(x.is_ok() != y.is_ok(), "{x:?} {y:?}");
        assert_eq!(b.online.games(&b.env()).await.len(), 2);
        let second = x.or(y).unwrap();
        b.wait_game(&second, "its invitation", 10_000, |e| {
            e.iter()
                .any(|e| matches!(e, OnlineEvent::Invitation { .. }))
        })
        .await;
        // Nothing of this reached the relay as a second connection to that room.
        let room = code2.room();
        let joins = relay
            .opened_by(1)
            .iter()
            .filter(|(r, e)| r == room.as_str() && *e == crate::online::relay::Endpoint::Join)
            .count();
        assert_eq!(joins, 1);
    })
    .await;
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

#[test]
fn a_name_is_trimmed_at_most_40_characters_and_never_holds_control_characters() {
    assert_eq!(check_name(None), Ok(None));
    assert_eq!(check_name(Some("   ")), Ok(None), "empty: the default");
    assert_eq!(
        check_name(Some("  Tuesday blitz ")),
        Ok(Some("Tuesday blitz".into()))
    );
    let forty = "क".repeat(40);
    assert_eq!(check_name(Some(&forty)), Ok(Some(forty.clone())));
    assert!(check_name(Some(&"x".repeat(41))).is_err());
    assert!(check_name(Some(&format!("{forty}क"))).is_err());
    for bad in [
        "a\nb",
        "tab\there",
        "bell\u{7}",
        "\u{202e}evil",
        "zero\u{200b}width",
        "\u{2066}x",
    ] {
        assert!(check_name(Some(bad)).is_err(), "{bad:?}");
    }
    // Not unique, and any language.
    assert_eq!(check_name(Some("Rahul 2 ♞")), Ok(Some("Rahul 2 ♞".into())));
    assert_eq!(default_name("7KQ2M"), "7KQ2");
}

#[tokio::test(start_paused = true)]
async fn names_stay_on_this_computer_survive_a_restart_and_never_reach_reports() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let mine = a.create(setup()).await.unwrap();
        let code = code_shown(&a, &mine).await;
        let first_group: String = code.display().chars().take(4).collect();
        let ib = b.join(code).await.unwrap();
        b.wait_game(&ib, "the invitation", 10_000, |e| {
            e.iter()
                .any(|e| matches!(e, OnlineEvent::Invitation { .. }))
        })
        .await;
        b.online.accept(&ib).await.unwrap();
        a.wait_game(&mine, "the start", 10_000, |e| {
            e.iter().any(|e| matches!(e, OnlineEvent::Started { .. }))
        })
        .await;
        // The default, the same on both apps: the code's first group.
        assert_eq!(a.online.games(&a.env()).await[0].name, first_group);
        assert_eq!(b.online.games(&b.env()).await[0].name, first_group);
        let secret_name = "Tuesday blitz with Mira";
        a.online
            .rename(a.env(), &mine, Some(secret_name))
            .await
            .unwrap();
        assert_eq!(a.online.games(&a.env()).await[0].name, secret_name);
        assert_eq!(
            b.online.games(&b.env()).await[0].name,
            first_group,
            "names are not shared"
        );
        assert!(
            a.online
                .rename(a.env(), &mine, Some(&"y".repeat(41)))
                .await
                .is_err()
        );
        // In the game's file, outside its session.
        let file = crate::online::saved::load_game(a.dir.path(), &mine)
            .unwrap()
            .unwrap();
        assert_eq!(file.name.as_deref(), Some(secret_name));
        // Play on; then look everywhere the name must not be.
        play(&a, &b, &(mine.clone(), ib.clone()), 0, "e2e4").await;
        a.online.send(&mine, OnlineMessage::Resign).await.unwrap();
        tokio::time::sleep(Duration::from_secs(2)).await;
        let diag = a.online.diagnostics(&a.env(), &mine).await;
        assert!(
            !diag.contains("Tuesday") && !diag.contains("Mira"),
            "{diag}"
        );
        let session = serde_json::to_string(&file.session.diary).unwrap();
        assert!(!session.contains("Tuesday"));
        for (_, text) in relay.texts.lock().unwrap().iter() {
            assert!(!text.contains("Tuesday"), "{text}");
        }
        for (_, _, bytes) in relay.frames.lock().unwrap().iter() {
            assert!(!bytes.windows(7).any(|w| w == b"Tuesday"));
        }
        let friend_saw = serde_json::to_string(&*b.all.lock().unwrap()).unwrap();
        assert!(!friend_saw.contains("Tuesday"));
        assert!(a.reports.lock().unwrap().is_empty());
        // After a restart of the app: the name is still there.
        let a = a.restarted(seeded_config(0)).await;
        let listed = a.online.games(&a.env()).await;
        assert_eq!(listed[0].name, secret_name);
        // Back to the default.
        a.online.rename(a.env(), &mine, Some("  ")).await.unwrap();
        assert_eq!(a.online.games(&a.env()).await[0].name, first_group);
        let file = crate::online::saved::load_game(a.dir.path(), &mine)
            .unwrap()
            .unwrap();
        assert_eq!(file.name, None);
    })
    .await;
}

// ---------------------------------------------------------------------------
// Files, the move from 0.7.0, restarts of the app
// ---------------------------------------------------------------------------

#[tokio::test(start_paused = true)]
async fn each_game_has_its_own_file_and_every_game_comes_back_by_itself_after_a_restart() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 4).await;
        for (i, ids) in pairs.iter().enumerate() {
            play(&a, &b, ids, 0, UCI[i]).await;
        }
        for (i, ids) in pairs.iter().enumerate() {
            until("each move", 10_000, || {
                moves_of(&log_of(&b, &ids.1, 1)) == [UCI[i]]
            })
            .await;
        }
        let mut want: Vec<GameId> = pairs.iter().map(|p| p.0.clone()).collect();
        want.sort();
        assert_eq!(
            crate::online::saved::saved_game_ids(a.dir.path()).unwrap(),
            want
        );
        // A closes and opens again: every game reconnects with nobody pressing anything.
        let opened_before = relay.opened_by(0).len();
        let a = a.restarted(seeded_config(0)).await;
        let listed = a.online.games(&a.env()).await;
        assert_eq!(listed.len(), 4);
        assert!(listed.iter().all(|g| g.running));
        assert_eq!(
            listed.iter().map(|g| g.id.clone()).collect::<Vec<_>>(),
            pairs.iter().map(|p| p.0.clone()).collect::<Vec<_>>(),
            "in the order they were made"
        );
        until("four resumes", 30_000, || {
            relay.opened_by(0).len() >= opened_before + 4
        })
        .await;
        // B plays on in every game before A's window looks: the games are live.
        for (i, ids) in pairs.iter().enumerate() {
            play(&a, &b, ids, 1, UCI[(i + 4) % 8]).await;
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
        // A's window attaches to each: the game as it is now.
        for (i, ids) in pairs.iter().enumerate() {
            a.resume(&ids.0).await.unwrap();
            let want = vec![UCI[i].to_owned(), UCI[(i + 4) % 8].to_owned()];
            until("the game as it is now", 10_000, || {
                moves_of(&log_of(&a, &ids.0, 1)) == want
            })
            .await;
        }
        assert!(a.reports.lock().unwrap().is_empty());
    })
    .await;
}

// ---------------------------------------------------------------------------
// The supervisor: a bug in one game never stops another
// ---------------------------------------------------------------------------

fn lives(app: &App, id: &GameId) -> Vec<u32> {
    let mut l: Vec<u32> = app
        .all
        .lock()
        .unwrap()
        .iter()
        .filter(|e| &e.game == id)
        .map(|e| e.life)
        .collect();
    l.dedup();
    l
}

#[tokio::test(start_paused = true)]
async fn a_game_whose_task_panics_restarts_from_its_file_three_times_then_stops() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 3).await;
        let (g1, g2, g3) = (&pairs[0], &pairs[1], &pairs[2]);
        play(&a, &b, g2, 0, "e2e4").await;
        until("the move", 10_000, || moves_of(&log_of(&b, &g2.1, 1)) == ["e2e4"]).await;
        // Three panics within ten minutes: three restarts, lives 2, 3 and 4,
        // each back from the game's file with its moves.
        for life in 2..=4u32 {
            assert!(a.online.panic_game(&g2.0));
            until("the restart", 30_000, || lives(&a, &g2.0).contains(&life)).await;
            until("the game back", 30_000, || {
                a.all.lock().unwrap().iter().any(|e| {
                    e.game == g2.0
                        && e.life == life
                        && matches!(&e.event, OnlineEvent::Log { entries, .. } if moves_of(entries) == ["e2e4"])
                })
            })
            .await;
        }
        // It still plays (each move after the other's has arrived, as players do:
        // two moves sent at the same instant are ordered by the relay's stamps).
        play(&a, &b, g2, 1, "e7e5").await;
        until("black's move at A", 10_000, || {
            moves_of(&log_of(&a, &g2.0, 1)) == ["e2e4", "e7e5"]
        })
        .await;
        play(&a, &b, g2, 2, "g1f3").await;
        until("moves after the restarts", 10_000, || {
            moves_of(&log_of(&b, &g2.1, 1)) == ["e2e4", "e7e5", "g1f3"]
        })
        .await;
        // The fourth: stopped, kept, reported; the window is told.
        assert!(a.online.panic_game(&g2.0));
        until("stopped", 30_000, || {
            ended_of(&a.events_of(&g2.0)) == Some(OnlineEnd::Stopped)
        })
        .await;
        let listed = a.online.games(&a.env()).await;
        let stopped = listed.iter().find(|g| g.id == g2.0).unwrap();
        assert!(!stopped.running);
        assert!(stopped.saved.is_some());
        assert!(crate::online::saved::game_path(a.dir.path(), &g2.0).exists());
        assert!(a.reports.lock().unwrap().contains(&Problem::GameStopped));
        assert_eq!(a.online.send(&g2.0, mv(3, "b8c6")).await.unwrap_err(), NOT_RUNNING);
        // The other games never noticed: one life, no end, moves flow.
        for ids in [g1, g3] {
            assert_eq!(lives(&a, &ids.0), vec![1]);
            assert_eq!(ended_of(&a.events_of(&ids.0)), None);
            play(&a, &b, ids, 0, "d2d4").await;
        }
        for ids in [g1, g3] {
            until("the others play on", 10_000, || moves_of(&log_of(&b, &ids.1, 1)) == ["d2d4"]).await;
        }
        // Returned to by the person: it runs again (life 5) and plays.
        a.resume(&g2.0).await.unwrap();
        until("life 5", 30_000, || lives(&a, &g2.0).contains(&5)).await;
        play(&a, &b, g2, 3, "b8c6").await;
        until("played after the return", 10_000, || {
            moves_of(&log_of(&a, &g2.0, 1)).len() == 4
        })
        .await;
        // The panics never poisoned anything shared: a new game starts.
        start_game(&a, &b).await;
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn panics_older_than_ten_minutes_do_not_count_toward_the_three() {
    within("the test", 3_600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let ids = start_game(&a, &b).await;
        play(&a, &b, &ids, 0, "e2e4").await;
        for life in 2..=4u32 {
            assert!(a.online.panic_game(&ids.0));
            until("the restart", 30_000, || lives(&a, &ids.0).contains(&life)).await;
        }
        tokio::time::sleep(RESTART_WINDOW + Duration::from_secs(1)).await;
        assert!(a.online.panic_game(&ids.0));
        until("restarted, not stopped", 30_000, || {
            lives(&a, &ids.0).contains(&5)
        })
        .await;
        assert_eq!(ended_of(&a.events_of(&ids.0)), None);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_panic_while_saving_restarts_the_game_from_its_last_complete_file() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let disk = Arc::new(TestDisk::default());
        let config = |app| Config {
            disk: disk.clone(),
            ..seeded_config(app)
        };
        let a = App::with_config(&relay, 0, config(0));
        let b = App::with_config(&relay, 1, seeded_config(1));
        let pairs = games(&a, &b, 2).await;
        let (g1, g2) = (&pairs[0], &pairs[1]);
        play(&a, &b, g2, 0, "e2e4").await;
        until("the move", 10_000, || {
            moves_of(&log_of(&b, &g2.1, 1)) == ["e2e4"]
        })
        .await;
        let before = crate::online::saved::load_game(a.dir.path(), &g2.0)
            .unwrap()
            .unwrap();
        // The next save of game 2 panics: the move it was saving never leaves.
        disk.panic_next.lock().unwrap().insert(g2.0.clone());
        let _ = a.online.send(&g2.0, mv(2, "g1f3")).await;
        until("the restart", 30_000, || lives(&a, &g2.0).contains(&2)).await;
        // The file is the last complete save (nothing half written).
        let after = crate::online::saved::load_game(a.dir.path(), &g2.0)
            .unwrap()
            .unwrap();
        assert_eq!(moves_of_saved(&after), moves_of_saved(&before));
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert_eq!(moves_of(&log_of(&b, &g2.1, 1)), ["e2e4"], "never sent");
        // Both sides go on from the same log; game 1 never noticed.
        play(&a, &b, g2, 1, "e7e5").await;
        until("the friend's move", 10_000, || {
            moves_of(&log_of(&a, &g2.0, 1)) == ["e2e4", "e7e5"]
        })
        .await;
        assert_eq!(lives(&a, &g1.0), vec![1]);
        play(&a, &b, g1, 0, "c2c4").await;
        until("game 1 plays", 10_000, || {
            moves_of(&log_of(&b, &g1.1, 1)) == ["c2c4"]
        })
        .await;
    })
    .await;
}

fn moves_of_saved(file: &crate::online::saved::GameFile) -> usize {
    file.session
        .logs
        .iter()
        .map(|l| l.own.len() + l.peer.len())
        .sum()
}

#[tokio::test(start_paused = true)]
async fn a_waiting_code_whose_task_panics_has_no_file_and_is_stopped() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let playing = start_game(&a, &b).await;
        let waiting = a.create(setup()).await.unwrap();
        code_shown(&a, &waiting).await;
        assert!(a.online.panic_game(&waiting));
        until("stopped", 30_000, || {
            ended_of(&a.events_of(&waiting)) == Some(OnlineEnd::Stopped)
        })
        .await;
        // Nothing to return to: it is gone from the list; the game in play is not.
        let listed = a.online.games(&a.env()).await;
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, playing.0);
        assert_eq!(lives(&a, &waiting), vec![1]);
    })
    .await;
}

// ---------------------------------------------------------------------------
// Races and deadlocks
// ---------------------------------------------------------------------------

#[tokio::test(start_paused = true)]
async fn many_commands_at_once_to_one_game_and_to_several() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 3).await;
        // Eight moves each to games 1 and 2 at the same instant, with
        // diagnostics and test logs for all three in between.
        let mut calls = Vec::new();
        for (g, ids) in pairs.iter().enumerate().take(2) {
            for ply in 0..8u32 {
                let (online, id) = (&a.online, ids.0.clone());
                calls.push(Box::pin(async move {
                    online
                        .send(&id, mv(ply * 2, UCI[(ply as usize + g) % 8]))
                        .await
                        .map(|s| (g, s.seq))
                })
                    as std::pin::Pin<Box<dyn std::future::Future<Output = _>>>);
            }
        }
        let env = a.env();
        let (online, env) = (&a.online, &env);
        let side = futures_util::future::join_all(pairs.iter().map(|ids| {
            let id = ids.0.clone();
            async move {
                let _ = online.diagnostics(env, &id).await;
                online.test_log(&id).await.is_ok()
            }
        }));
        let (sent, looked) = tokio::join!(futures_util::future::join_all(calls), side);
        assert!(looked.into_iter().all(|ok| ok));
        let sent: Vec<(usize, u64)> = sent.into_iter().map(Result::unwrap).collect();
        for g in 0..2 {
            let mut seqs: Vec<u64> = sent
                .iter()
                .filter(|(x, _)| *x == g)
                .map(|(_, s)| *s)
                .collect();
            seqs.sort_unstable();
            seqs.dedup();
            assert_eq!(seqs.len(), 8, "game {g}: each message its own number");
        }
        for ids in &pairs[..2] {
            until("all eight", 10_000, || {
                moves_of(&log_of(&b, &ids.1, 1)).len() == 8
            })
            .await;
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
        for ids in &pairs {
            let (la, lb) = (
                a.online.test_log(&ids.0).await.unwrap(),
                b.online.test_log(&ids.1).await.unwrap(),
            );
            assert_eq!(la["hash"], lb["hash"]);
        }
        assert!(moves_of(&log_of(&b, &pairs[2].1, 1)).is_empty());
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn leaving_a_game_while_it_reconnects_ends_it_and_no_other() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 3).await;
        let room = relay.opened_by(0).last().unwrap().0.clone();
        // Game 3's line is cut; A leaves it at once, mid-reconnect.
        relay.cut_room(0, &room);
        a.online.leave(a.env(), &pairs[2].0).await.unwrap();
        // A's Leave goes out on the line in the instant it is cut (A has not
        // noticed yet), so A counts it as sent and waits for the friend's
        // acknowledgement up to LEAVE_WAIT (3 s). A is back on the line within
        // that time, and the frame lost with the cut goes again at once on the
        // new connection (it went on one that closed before the relay had it),
        // so B is told A left. (Before, it went again only at its resend time,
        // after those 3 s, and B only saw A away.)
        until("left", 30_000, || {
            ended_of(&a.events_of(&pairs[2].0)) == Some(OnlineEnd::Left)
        })
        .await;
        until("B is told", 10_000, || {
            ended_of(&b.events_of(&pairs[2].1)) == Some(OnlineEnd::FriendLeft)
        })
        .await;
        assert!(!crate::online::saved::game_path(a.dir.path(), &pairs[2].0).exists());
        for ids in &pairs[..2] {
            assert_eq!(ended_of(&a.events_of(&ids.0)), None);
            play(&a, &b, ids, 0, "g2g3").await;
            until("the others play", 10_000, || {
                moves_of(&log_of(&b, &ids.1, 1)) == ["g2g3"]
            })
            .await;
        }
        // Nothing more ever comes for the game that ended.
        let count = a.events_of(&pairs[2].0).len();
        tokio::time::sleep(Duration::from_secs(120)).await;
        assert_eq!(a.events_of(&pairs[2].0).len(), count);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn create_and_leave_at_the_same_instant_and_two_games_ending_at_once() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 3).await;
        // A new code while another game is left, at the same instant.
        let (made, left) = tokio::join!(a.create(setup()), a.online.leave(a.env(), &pairs[2].0));
        let made = made.unwrap();
        left.unwrap();
        // A code made and given up before it even showed.
        let gone = a.create(setup()).await.unwrap();
        a.online.leave(a.env(), &gone).await.unwrap();
        until("the code given up", 10_000, || {
            ended_of(&a.events_of(&gone)).is_some()
        })
        .await;
        // Two games ending at the same instant, one by each player.
        let (x, y) = tokio::join!(
            a.online.send(&pairs[0].0, OnlineMessage::Resign),
            b.online.send(&pairs[1].1, OnlineMessage::Resign)
        );
        x.unwrap();
        y.unwrap();
        for (ids, by_a) in [(&pairs[0], true), (&pairs[1], false)] {
            for (app, id) in [(&a, &ids.0), (&b, &ids.1)] {
                until("the resignation on both", 10_000, || {
                    log_of(app, id, 1).iter().any(|e| {
                        e.message == OnlineMessage::Resign && e.mine == ((app.index == 0) == by_a)
                    })
                })
                .await;
            }
        }
        until("the left game over", 30_000, || {
            ended_of(&a.events_of(&pairs[2].0)) == Some(OnlineEnd::Left)
        })
        .await;
        tokio::time::sleep(Duration::from_secs(1)).await;
        let listed: Vec<GameId> = a
            .online
            .games(&a.env())
            .await
            .into_iter()
            .map(|g| g.id)
            .collect();
        assert_eq!(listed, vec![pairs[0].0.clone(), pairs[1].0.clone(), made]);
    })
    .await;
}

// ---------------------------------------------------------------------------
// Chat belongs to its own game, even with the same friend
// ---------------------------------------------------------------------------

async fn wait_chat(app: &App, id: &GameId, what: &str, f: impl Fn(&ChatView) -> bool) {
    app.wait_game(id, what, 10_000, |e| chat_view(e).is_some_and(|c| f(&c)))
        .await;
}

#[tokio::test(start_paused = true)]
async fn chat_in_one_game_never_reaches_or_changes_another_with_the_same_friend() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 3).await;
        let (g1, g2) = (&pairs[0], &pairs[1]);
        for ids in &pairs {
            wait_chat(&b, &ids.1, "chat idle", |c| c.phase == ChatPhase::Idle).await;
        }
        let chat_events = |app: &App, id: &GameId| {
            app.events_of(id)
                .iter()
                .filter(|e| matches!(e, OnlineEvent::Chat { .. }))
                .count()
        };
        let quiet: Vec<(usize, usize)> = pairs[1..]
            .iter()
            .map(|ids| (chat_events(&a, &ids.0), chat_events(&b, &ids.1)))
            .collect();
        // Invite, accept, talk, end: all in game 1.
        a.online.chat(&g1.0, ChatAction::Invite).await.unwrap();
        wait_chat(&b, &g1.1, "invited in game 1", |c| {
            c.phase == ChatPhase::Invited
        })
        .await;
        b.online.chat(&g1.1, ChatAction::Accept).await.unwrap();
        wait_chat(&a, &g1.0, "open in game 1", |c| c.phase == ChatPhase::Open).await;
        a.online
            .send(&g1.0, chat("only for board one"))
            .await
            .unwrap();
        until("the line", 10_000, || {
            chats_of(&log_of(&b, &g1.1, 1)).len() == 1
        })
        .await;
        // Game 2 with the same friend: chat is not open there, a line is refused.
        assert_eq!(
            a.online.send(&g2.0, chat("wrong board")).await.unwrap_err(),
            "Chat is not open. Invite your friend to chat first."
        );
        b.online.chat(&g1.1, ChatAction::End).await.unwrap();
        wait_chat(&a, &g1.0, "ended in game 1", |c| c.phase == ChatPhase::Idle).await;
        tokio::time::sleep(Duration::from_secs(2)).await;
        // Games 2 and 3: not one chat event more, no chat line, on either app.
        for (ids, (qa, qb)) in pairs[1..].iter().zip(quiet) {
            assert_eq!(chat_events(&a, &ids.0), qa);
            assert_eq!(chat_events(&b, &ids.1), qb);
            assert!(chats_of(&log_of(&a, &ids.0, 1)).is_empty());
            assert!(chats_of(&log_of(&b, &ids.1, 1)).is_empty());
        }
        let words = serde_json::to_string(&b.events_of(&g2.1)).unwrap();
        assert!(!words.contains("board one"));
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn invitations_crossing_in_two_games_at_once_stay_in_their_games() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 3).await;
        let (g1, g2, g3) = (&pairs[0], &pairs[1], &pairs[2]);
        for ids in &pairs {
            wait_chat(&a, &ids.0, "chat idle", |c| c.phase == ChatPhase::Idle).await;
            wait_chat(&b, &ids.1, "chat idle", |c| c.phase == ChatPhase::Idle).await;
        }
        // At the same instant: A invites in game 1, B invites in game 2, and
        // in game 3 both invite each other.
        let (x, y, z, w) = tokio::join!(
            a.online.chat(&g1.0, ChatAction::Invite),
            b.online.chat(&g2.1, ChatAction::Invite),
            a.online.chat(&g3.0, ChatAction::Invite),
            b.online.chat(&g3.1, ChatAction::Invite),
        );
        for r in [x, y, z, w] {
            r.unwrap();
        }
        // Game 1: A asks B. Game 2: B asks A. Game 3: both agreed (chat.rs).
        wait_chat(&b, &g1.1, "B invited in 1", |c| {
            c.phase == ChatPhase::Invited
        })
        .await;
        wait_chat(&a, &g1.0, "A inviting in 1", |c| {
            c.phase == ChatPhase::Inviting
        })
        .await;
        wait_chat(&a, &g2.0, "A invited in 2", |c| {
            c.phase == ChatPhase::Invited
        })
        .await;
        wait_chat(&b, &g2.1, "B inviting in 2", |c| {
            c.phase == ChatPhase::Inviting
        })
        .await;
        wait_chat(&a, &g3.0, "open in 3", |c| c.phase == ChatPhase::Open).await;
        wait_chat(&b, &g3.1, "open in 3", |c| c.phase == ChatPhase::Open).await;
        // Answers go to their own game: B accepts 1, A declines 2.
        b.online.chat(&g1.1, ChatAction::Accept).await.unwrap();
        a.online.chat(&g2.0, ChatAction::Decline).await.unwrap();
        wait_chat(&a, &g1.0, "open in 1", |c| c.phase == ChatPhase::Open).await;
        wait_chat(&b, &g2.1, "declined in 2", |c| c.phase == ChatPhase::Idle).await;
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(
            chat_view(&a.events_of(&g3.0)).unwrap().phase,
            ChatPhase::Open
        );
        assert_eq!(
            chat_view(&a.events_of(&g2.0)).unwrap().phase,
            ChatPhase::Idle
        );
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn ending_chat_in_one_game_while_another_is_mid_invitation() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 2).await;
        let (g1, g2) = (&pairs[0], &pairs[1]);
        for ids in &pairs {
            wait_chat(&b, &ids.1, "chat idle", |c| c.phase == ChatPhase::Idle).await;
        }
        a.online.chat(&g1.0, ChatAction::Invite).await.unwrap();
        wait_chat(&b, &g1.1, "invited in 1", |c| c.phase == ChatPhase::Invited).await;
        b.online.chat(&g1.1, ChatAction::Accept).await.unwrap();
        wait_chat(&a, &g1.0, "open in 1", |c| c.phase == ChatPhase::Open).await;
        // Game 2: A's invitation is out when A ends game 1's chat.
        a.online.chat(&g2.0, ChatAction::Invite).await.unwrap();
        wait_chat(&b, &g2.1, "invited in 2", |c| c.phase == ChatPhase::Invited).await;
        a.online.chat(&g1.0, ChatAction::End).await.unwrap();
        wait_chat(&b, &g1.1, "ended in 1", |c| c.phase == ChatPhase::Idle).await;
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(
            chat_view(&b.events_of(&g2.1)).unwrap().phase,
            ChatPhase::Invited
        );
        b.online.chat(&g2.1, ChatAction::Accept).await.unwrap();
        wait_chat(&a, &g2.0, "open in 2", |c| c.phase == ChatPhase::Open).await;
        a.online.send(&g2.0, chat("board two")).await.unwrap();
        until("the line in 2", 10_000, || {
            chats_of(&log_of(&b, &g2.1, 1)).len() == 1
        })
        .await;
        assert_eq!(
            chat_view(&a.events_of(&g1.0)).unwrap().phase,
            ChatPhase::Idle
        );
        assert!(a.online.send(&g1.0, chat("not here")).await.is_err());
    })
    .await;
}

// ---------------------------------------------------------------------------
// Isolation, exact (§10.2): a fault in one game leaves every other game's
// delivered logs (every entry and its relay stamp, from which both windows
// draw the clocks), its chat, its end and its task's life exactly as in the
// same run without the fault, byte for byte. Paused time: every action of
// the script happens at the same virtual millisecond in every run.
//
// (Events that come at the same millisecond may come in either order from
// run to run: a save finishes on a blocking thread at a real moment, so the
// test compares what each game delivered, not how its events interleaved.)
// ---------------------------------------------------------------------------

/// What happens to one game (the faulty one) in a run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Fault {
    None,
    /// A's line is lost (no close frame); it reconnects.
    Cut,
    /// Nothing gets through either way and no close comes, for 30 s: the
    /// unanswered ping finds it.
    HalfOpen,
    /// Everything to A takes 1.5 s, for 20 s (a stalled, slow line).
    SlowLine,
    /// The room's relay closes 4500 twice (the game goes on).
    RelayErrors,
    /// The relay closes 4500 three times within 10 minutes: that game ends.
    RelayGivesUp,
    /// Cut, then the reconnect is refused 4429: that game waits 60–70 s.
    RateLimited,
    /// The room's object restarts twice (its sockets close 1001).
    RoomRestart,
    /// Every frame the relay forwards in that room comes twice.
    Doubled,
    /// Each of A's saves of that game takes 100 ms (real time).
    SlowDisk,
    /// A's saves of that game fail for 10 s (a full disk).
    FailingDisk,
    /// 40 commands at once to that game: a full queue.
    FullQueue,
    /// That game's task panics (restarted from its file).
    Panic,
    /// Someone types a wrong code for the waiting game (its key exchange fails).
    WrongCode,
}

/// One game's events on one app: (ms since the run began, the event's JSON).
type Story = Vec<(u64, String)>;

struct Run {
    /// Per game (in the order made), A's and B's stories.
    stories: Vec<(Story, Story)>,
    /// Per game, what A and B were finally shown (see [`delivered`]).
    delivered: Vec<(String, String)>,
    /// Per game in play, A's and B's final test-log hashes.
    hashes: Vec<(serde_json::Value, serde_json::Value)>,
    reports: (Vec<Problem>, Vec<Problem>),
    a_ended: Vec<Option<OnlineEnd>>,
}

const PLAYED: usize = 4;
const PLIES: u32 = 16;

fn recorder(
    start: tokio::time::Instant,
    into: Arc<std::sync::Mutex<Story>>,
) -> crate::online::runner::EventSink {
    Arc::new(move |e: crate::online::events::GameEvent| {
        let at = start.elapsed().as_millis() as u64;
        into.lock()
            .unwrap()
            .push((at, serde_json::to_string(&(e.life, &e.event)).unwrap()));
    })
}

/// Four games in play between A and B (the same friend in all), and a fifth
/// that is a code waiting for its friend. Each game in play: chat opened,
/// 16 moves at fixed times with a chat line every four, then White resigns.
/// `fault` happens to game `faulty` at its fifth move.
async fn isolation_run(fault: Fault, faulty: usize) -> Run {
    let start = tokio::time::Instant::now();
    let relay = MemoryRelay::new();
    let disk = Arc::new(TestDisk::default());
    let a = App::with_config(
        &relay,
        0,
        Config {
            disk: disk.clone(),
            ..seeded_config(0)
        },
    );
    let b = App::with_config(&relay, 1, seeded_config(1));
    let mut stories = Vec::new();
    let mut ids = Vec::new();
    for g in 0..=PLAYED {
        let (sa, sb) = (
            Arc::new(std::sync::Mutex::new(Story::new())),
            Arc::new(std::sync::Mutex::new(Story::new())),
        );
        let ia = a
            .online
            .create(a.env(), recorder(start, sa.clone()), setup(), None)
            .await
            .unwrap();
        let code = loop {
            let shown = sa.lock().unwrap().iter().find_map(|(_, j)| {
                let (_, e): (u32, OnlineEvent) = serde_json::from_str(j).unwrap();
                match e {
                    OnlineEvent::Waiting { code, .. } => {
                        crate::online::code::GameCode::parse(&code).ok()
                    }
                    _ => None,
                }
            });
            if let Some(c) = shown {
                break c;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        };
        if g == PLAYED {
            // The fifth stays a waiting code.
            stories.push((sa, sb));
            ids.push((ia, code_room_id(code)));
            break;
        }
        let ib = b
            .online
            .join(b.env(), recorder(start, sb.clone()), code, None)
            .await
            .unwrap();
        let has = |s: &Arc<std::sync::Mutex<Story>>, what: &str| {
            s.lock().unwrap().iter().any(|(_, j)| j.contains(what))
        };
        while !has(&sb, "\"type\":\"invitation\"") {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        b.online.accept(&ib).await.unwrap();
        while !has(&sa, "\"type\":\"started\"") || !has(&sb, "\"type\":\"started\"") {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        a.online.chat(&ia, ChatAction::Invite).await.unwrap();
        while !has(&sb, "\"phase\":\"invited\"") {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        b.online.chat(&ib, ChatAction::Accept).await.unwrap();
        stories.push((sa, sb));
        ids.push((ia, ib));
    }
    // From here on everything happens at fixed times from the run's start.
    assert!(
        start.elapsed() < Duration::from_secs(55),
        "the set-up took {:?}",
        start.elapsed()
    );
    let t0 = start + Duration::from_secs(60);
    let (fa, fb) = ids[faulty].clone();
    let room_f = room_of(&relay, faulty);
    for ply in 0..PLIES {
        tokio::time::sleep_until(t0 + Duration::from_millis(1_500 * u64::from(ply))).await;
        if ply == 4 {
            inject(fault, &relay, &disk, &a, &b, &fa, &fb, &room_f).await;
        }
        for g in 0..PLAYED {
            let (ia, ib) = &ids[g];
            let (who, id) = if ply % 2 == 0 { (&a, ia) } else { (&b, ib) };
            let _ = who
                .online
                .send(id, mv(ply, UCI[(ply as usize + g) % 8]))
                .await;
            if ply % 4 == 1 {
                let _ = who
                    .online
                    .send(id, chat(&format!("line {ply} of board {g}")))
                    .await;
            }
        }
    }
    tokio::time::sleep_until(t0 + Duration::from_millis(1_500 * u64::from(PLIES))).await;
    for (ia, _) in ids.iter().take(PLAYED) {
        let _ = a.online.send(ia, OnlineMessage::Resign).await;
    }
    // Long enough for every fault to heal (a 4429 waits up to 70 s).
    tokio::time::sleep(Duration::from_secs(150)).await;
    let mut hashes = Vec::new();
    for (ia, ib) in ids.iter().take(PLAYED) {
        hashes.push((
            a.online
                .test_log(ia)
                .await
                .map(|l| l["hash"].clone())
                .unwrap_or_default(),
            b.online
                .test_log(ib)
                .await
                .map(|l| l["hash"].clone())
                .unwrap_or_default(),
        ));
    }
    let a_ended = stories
        .iter()
        .map(|(sa, _)| ended_of(&story_events(sa)))
        .collect();
    let stories: Vec<(Story, Story)> = stories
        .into_iter()
        .map(|(sa, sb)| (sa.lock().unwrap().clone(), sb.lock().unwrap().clone()))
        .collect();
    let run = Run {
        delivered: stories
            .iter()
            .map(|(sa, sb)| (delivered(sa), delivered(sb)))
            .collect(),
        stories,
        hashes,
        reports: (
            a.reports.lock().unwrap().clone(),
            b.reports.lock().unwrap().clone(),
        ),
        a_ended,
    };
    drop(a);
    drop(b);
    run
}

/// What one app was finally shown of a game: each game number's last log
/// (entries, relay stamps, settled, horizon), the chat's last state, the
/// connection's and the relay clock's last word, how it ended, and the
/// lives its task had.
fn delivered(story: &Story) -> String {
    let mut logs = std::collections::BTreeMap::new();
    let (mut chat, mut clock, mut ended, mut lives) = (None, None, None, Vec::new());
    for (_, j) in story {
        let (life, e): (u32, OnlineEvent) = serde_json::from_str(j).unwrap();
        if lives.last() != Some(&life) {
            lives.push(life);
        }
        match &e {
            OnlineEvent::Log { game, .. } => {
                logs.insert(*game, j.clone());
            }
            OnlineEvent::Chat { .. } => chat = Some(j.clone()),
            OnlineEvent::Clock { .. } => clock = Some(j.clone()),
            OnlineEvent::Ended { .. } => ended = Some(j.clone()),
            _ => {}
        }
    }
    serde_json::json!({ "logs": logs, "chat": chat, "clock": clock, "ended": ended, "lives": lives })
        .to_string()
}

fn story_events(s: &Arc<std::sync::Mutex<Story>>) -> Vec<OnlineEvent> {
    s.lock()
        .unwrap()
        .iter()
        .map(|(_, j)| serde_json::from_str::<(u32, OnlineEvent)>(j).unwrap().1)
        .collect()
}

/// The room of A's `g`th game (the rooms A made, in order).
fn room_of(relay: &MemoryRelay, g: usize) -> String {
    let mut rooms: Vec<String> = Vec::new();
    for (r, e) in relay.opened_by(0) {
        if e == crate::online::relay::Endpoint::Create && !rooms.contains(&r) {
            rooms.push(r);
        }
    }
    rooms[g].clone()
}

/// A stand-in id for the waiting game's other side (nobody joined it).
fn code_room_id(code: crate::online::code::GameCode) -> GameId {
    let mut b = [0u8; 16];
    b[..4].copy_from_slice(&code.room_number().to_be_bytes());
    GameId::from_bytes(b)
}

#[allow(clippy::too_many_arguments)]
async fn inject(
    fault: Fault,
    relay: &Arc<MemoryRelay>,
    disk: &Arc<TestDisk>,
    a: &App,
    b: &App,
    fa: &GameId,
    _fb: &GameId,
    room: &str,
) {
    let later = |ms: u64, f: Box<dyn FnOnce() + Send>| {
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(ms)).await;
            f();
        });
    };
    match fault {
        Fault::None => {}
        Fault::Cut => relay.cut_room(0, room),
        Fault::HalfOpen => {
            relay.fault(room, |f| {
                f.dead.insert(0);
            });
            let (r, room) = (relay.clone(), room.to_owned());
            later(30_000, Box::new(move || r.fault(&room, |f| f.dead.clear())));
        }
        Fault::SlowLine => {
            relay.fault(room, |f| {
                f.slow.insert(0, 1_500);
            });
            let (r, room) = (relay.clone(), room.to_owned());
            later(20_000, Box::new(move || r.fault(&room, |f| f.slow.clear())));
        }
        Fault::RelayErrors | Fault::RelayGivesUp => {
            let times = if fault == Fault::RelayErrors { 2 } else { 3 };
            relay.close_room(room, 4500);
            for i in 1..times {
                let (r, room) = (relay.clone(), room.to_owned());
                later(5_000 * i, Box::new(move || r.close_room(&room, 4500)));
            }
        }
        Fault::RateLimited => {
            relay.fault(room, |f| f.refuse.push_back(4429));
            relay.cut_room(0, room);
        }
        Fault::RoomRestart => {
            relay.restart_room(room);
            let (r, room) = (relay.clone(), room.to_owned());
            later(5_000, Box::new(move || r.restart_room(&room)));
        }
        Fault::Doubled => relay.fault(room, |f| f.double = true),
        Fault::SlowDisk => {
            disk.slow
                .lock()
                .unwrap()
                .insert(fa.clone(), Duration::from_millis(100));
        }
        Fault::FailingDisk => {
            disk.failing.lock().unwrap().insert(fa.clone());
            let d = disk.clone();
            later(10_000, Box::new(move || d.failing.lock().unwrap().clear()));
        }
        Fault::FullQueue => {
            // 40 at once: the queue (32) is full for some, and they are refused.
            let env = a.env();
            let waits: Vec<_> = (0..40).map(|_| a.online.test_log(fa)).collect();
            let answers = futures_util::future::join_all(waits).await;
            assert!(answers.iter().any(|r| r.as_ref().is_err_and(|e| e == BUSY)));
            assert!(answers.iter().any(Result::is_ok));
            let _ = env;
        }
        Fault::Panic => {
            assert!(a.online.panic_game(fa));
        }
        Fault::WrongCode => {
            // The right room, a wrong secret: the key exchange fails.
            let room_n = room_number_of(room);
            let wrong = crate::online::code::GameCode::new(room_n, 1).unwrap();
            let _ = b.join(wrong).await;
        }
    }
}

fn room_number_of(room: &str) -> u32 {
    crate::online::code::Room::parse(room)
        .map(|r| {
            // The room's number from its five symbols.
            r.as_str().chars().fold(0u32, |n, c| {
                n * 32 + crate::online::code::symbol_value(c).unwrap_or(0) as u32
            })
        })
        .unwrap_or(0)
}

fn first_difference(x: &str, y: &str) -> String {
    let i = x
        .chars()
        .zip(y.chars())
        .position(|(p, q)| p != q)
        .unwrap_or(x.len().min(y.len()));
    let around = |s: &str| {
        s.chars()
            .skip(i.saturating_sub(120))
            .take(240)
            .collect::<String>()
    };
    format!("at character {i}: {} vs {}", around(x), around(y))
}

/// The other games' stories are byte-identical to the run without the
/// fault; the faulty game itself still ends with both logs equal.
fn assert_isolated(base: &Run, run: &Run, fault: Fault, faulty: usize) {
    for g in 0..base.stories.len() {
        if g == faulty {
            continue;
        }
        let (ba, bb) = &base.delivered[g];
        let (ra, rb) = &run.delivered[g];
        assert!(
            ba == ra,
            "{fault:?}: game {g} on A changed {}",
            first_difference(ba, ra)
        );
        assert!(
            bb == rb,
            "{fault:?}: game {g} on B changed {}",
            first_difference(bb, rb)
        );
        // Every entry keeps the stamp it had: no message of this game was
        // delayed by the other game's fault.
        if g < PLAYED {
            assert_eq!(base.hashes[g], run.hashes[g], "{fault:?}: game {g}'s logs");
        }
    }
    if faulty < PLAYED && fault != Fault::RelayGivesUp {
        let (x, y) = &run.hashes[faulty];
        assert!(
            x.is_string() && x == y,
            "{fault:?}: the faulty game's two logs differ: {x} vs {y}"
        );
    }
}

/// A fault in one game: the run, against the run without it.
async fn check_fault(fault: Fault, faulty: usize) {
    let base = isolation_run(Fault::None, faulty).await;
    let run = isolation_run(fault, faulty).await;
    assert_isolated(&base, &run, fault, faulty);
    match fault {
        Fault::RelayGivesUp => {
            assert_eq!(run.a_ended[faulty], Some(OnlineEnd::RelayError));
            assert!(run.reports.0.contains(&Problem::RelayError));
        }
        Fault::Panic => {
            assert!(
                run.stories[faulty]
                    .0
                    .iter()
                    .any(|(_, j)| j.starts_with("[2,")),
                "restarted, life 2"
            );
        }
        Fault::WrongCode => {
            assert!(
                run.stories[faulty]
                    .0
                    .iter()
                    .any(|(_, j)| j.contains("\"reason\":\"wrongCode\"")),
                "a new code after the wrong one"
            );
        }
        _ => {}
    }
    for (g, ended) in run.a_ended.iter().enumerate() {
        if g != faulty {
            assert_eq!(ended, &base.a_ended[g], "{fault:?}: game {g}");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn two_runs_without_a_fault_are_the_same_story() {
    within("the test", 3_600_000, async {
        let x = isolation_run(Fault::None, 1).await;
        let y = isolation_run(Fault::None, 1).await;
        assert_isolated(&x, &y, Fault::None, usize::MAX);
        for (a, b) in &x.hashes {
            assert!(a.is_string() && a == b);
        }
        assert!(
            x.reports.0.is_empty() && x.reports.1.is_empty(),
            "{:?}",
            x.reports
        );
    })
    .await;
}

macro_rules! isolation_tests {
    ($($name:ident: $fault:expr, $game:expr;)*) => {
        $(
            #[tokio::test(start_paused = true)]
            async fn $name() {
                within(stringify!($name), 3_600_000, check_fault($fault, $game)).await;
            }
        )*
    };
}

isolation_tests! {
    isolated_a_cut_line: Fault::Cut, 1;
    isolated_a_half_open_line: Fault::HalfOpen, 1;
    isolated_a_slow_stalled_line: Fault::SlowLine, 2;
    isolated_relay_errors: Fault::RelayErrors, 1;
    isolated_the_relay_giving_up_on_one_game: Fault::RelayGivesUp, 3;
    isolated_a_4429_on_one_game: Fault::RateLimited, 1;
    isolated_one_rooms_object_restarting: Fault::RoomRestart, 0;
    isolated_frames_doubled_in_one_room: Fault::Doubled, 1;
    isolated_a_slow_disk: Fault::SlowDisk, 1;
    isolated_a_failing_disk: Fault::FailingDisk, 2;
    isolated_a_full_command_queue: Fault::FullQueue, 1;
    isolated_a_panic: Fault::Panic, 1;
    isolated_a_failed_key_exchange: Fault::WrongCode, 4;
}

// ---------------------------------------------------------------------------
// Connections: spaced, one at a time, games in play first; one game's
// trouble at the door never holds the others for long
// ---------------------------------------------------------------------------

/// A's games' rooms, in the order A made them.
fn rooms_of_a(relay: &MemoryRelay) -> Vec<String> {
    let mut rooms: Vec<String> = Vec::new();
    for (r, e) in relay.opened_by(0) {
        if e == crate::online::relay::Endpoint::Create && !rooms.contains(&r) {
            rooms.push(r);
        }
    }
    rooms
}

/// An app whose openings each take `delay` (and hang for `hang` in the
/// rooms put in `hanging`).
fn slow_door(
    relay: &Arc<MemoryRelay>,
    delay: Duration,
    hang: Duration,
) -> (App, Arc<HangingConnector>) {
    let door = Arc::new(HangingConnector {
        inner: Arc::new(MemoryConnector(relay.clone(), 0)),
        rooms: std::sync::Mutex::default(),
        hang,
        opening: Arc::default(),
        delay,
    });
    let mut a = App::with_config(relay, 0, seeded_config(0));
    a.connector = Some(door.clone());
    (a, door)
}

#[tokio::test(start_paused = true)]
async fn ten_games_reconnect_one_opening_at_a_time_games_in_play_first() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, door) = slow_door(&relay, Duration::from_millis(200), Duration::ZERO);
        let b = App::with_config(&relay, 1, seeded_config(1));
        let pairs = games(&a, &b, 8).await;
        let codes = [
            a.create(setup()).await.unwrap(),
            a.create(setup()).await.unwrap(),
        ];
        for c in &codes {
            code_shown(&a, c).await;
        }
        let rooms = rooms_of_a(&relay);
        let (played, waiting) = rooms.split_at(8);
        assert_eq!(
            door.opening.lock().unwrap().1,
            1,
            "one opening at a time from the start"
        );
        // A minute later (the budget's window is clear), the network changes:
        // every connection of A is lost at once.
        tokio::time::sleep(Duration::from_secs(61)).await;
        let before = relay.opened_by(0).len();
        let cut_at = relay.now();
        relay.cut(0);
        until("all ten back", 60_000, || {
            relay.opened_by(0).len() >= before + 10
        })
        .await;
        let back = relay.now() - cut_at;
        let after: Vec<String> = relay.opened_by(0)[before..]
            .iter()
            .map(|(r, _)| r.clone())
            .collect();
        // Each game reconnects to its own room, once.
        let mut sorted = after.clone();
        sorted.sort();
        let mut want = rooms.clone();
        want.sort();
        assert_eq!(sorted, want);
        // Never two openings at once; after the first, games in play go first.
        assert_eq!(door.opening.lock().unwrap().1, 1);
        let first_code = after[1..].iter().position(|r| waiting.contains(r)).unwrap();
        assert!(
            after[1..=first_code]
                .iter()
                .all(|r| played.contains(r) || r == &after[0]),
            "{after:?}"
        );
        assert!(
            after[first_code + 1..]
                .iter()
                .all(|r| waiting.contains(r) || r == &after[0])
        );
        // Back within the first backoff (≤ 0.6 s) and ten openings of 0.2 s.
        assert!(back <= 600 + 10 * 200 + 500, "took {back} ms");
        // Every game plays on.
        for (i, ids) in pairs.iter().enumerate() {
            play(&a, &b, ids, 0, UCI[i]).await;
        }
        for (i, ids) in pairs.iter().enumerate() {
            until("moves after the storm", 10_000, || {
                moves_of(&log_of(&b, &ids.1, 1)) == [UCI[i]]
            })
            .await;
        }
        // Each game has exactly one live connection at the relay.
        for room in &rooms {
            assert_eq!(relay.live(0, room), 1, "{room}");
        }
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_hanging_handshake_in_one_game_holds_the_others_10_seconds_at_most() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, door) = slow_door(&relay, Duration::from_millis(50), Duration::from_secs(120));
        let b = App::with_config(&relay, 1, seeded_config(1));
        let pairs = games(&a, &b, 4).await;
        let rooms = rooms_of_a(&relay);
        // Game 1's opening hangs (a resolver or a TLS handshake that never answers).
        door.rooms.lock().unwrap().insert(rooms[0].clone());
        let before = relay.opened_by(0).len();
        let cut_at = relay.now();
        relay.cut(0);
        until("the other three back", 60_000, || {
            relay.opened_by(0)[before..]
                .iter()
                .filter(|(r, _)| r != &rooms[0])
                .count()
                >= 3
        })
        .await;
        let back = relay.now() - cut_at;
        assert!(
            back <= (crate::online::transport::Timings::default()
                .connect
                .as_millis() as u64)
                + 2_000,
            "the others waited {back} ms behind the hanging one"
        );
        for (i, ids) in pairs.iter().enumerate().skip(1) {
            play(&a, &b, ids, 0, UCI[i]).await;
            until("a move", 10_000, || {
                moves_of(&log_of(&b, &ids.1, 1)) == [UCI[i]]
            })
            .await;
        }
        // Game 1 comes back once its door opens again.
        door.rooms.lock().unwrap().clear();
        until("game 1 back", 300_000, || relay.live(0, &rooms[0]) == 1).await;
    })
    .await;
}

/// A room that drops at once, before its seat or just after it (review 2:
/// a seat reset the backoff, so a room that seats and drops was retried
/// every 0.6 s): the backoff keeps growing (0.5, 1, 2, 4, 8, then 10 s,
/// each ±20 %) until a connection stays up 10 s, and the other games play on.
#[tokio::test(start_paused = true)]
async fn a_room_that_keeps_dropping_backs_off_and_holds_back_no_other() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 3).await;
        let rooms = rooms_of_a(&relay);
        for fault in [
            |f: &mut RoomFaults| f.refuse_all = Some(1001),
            |f: &mut RoomFaults| f.close_after_seat = Some(1001),
        ] {
            relay.fault(&rooms[1], fault);
            let cut_at = relay.now();
            relay.cut_room(0, &rooms[1]);
            tokio::time::sleep(Duration::from_secs(60)).await;
            let tries: Vec<u64> = relay
                .opened_at(0, &rooms[1])
                .into_iter()
                .filter(|t| *t > cut_at)
                .collect();
            assert!(tries.len() <= 10, "{} tries in a minute", tries.len());
            for (i, gap) in tries.windows(2).map(|w| w[1] - w[0]).enumerate() {
                let base = crate::online::session::BACKOFF
                    .get(i + 1)
                    .copied()
                    .unwrap_or(crate::online::session::BACKOFF_LAST);
                assert!(
                    gap >= base * 80 / 100,
                    "try {i}: {gap} ms after the last ({base} ±20%)"
                );
            }
            // Meanwhile a cut in another room heals at once, and its moves go.
            let cut_other = relay.now();
            relay.cut_room(0, &rooms[2]);
            until("game 3 back", 5_000, || {
                relay.opened_at(0, &rooms[2]).iter().any(|t| *t > cut_other)
                    && relay.live(0, &rooms[2]) == 1
            })
            .await;
            relay.fault(&rooms[1], |f| *f = RoomFaults::default());
            until("game 2 back", 60_000, || relay.live(0, &rooms[1]) == 1).await;
        }
        for g in [0usize, 2] {
            play(&a, &b, &pairs[g], 0, UCI[g]).await;
            until("a move", 10_000, || {
                moves_of(&log_of(&b, &pairs[g].1, 1)) == [UCI[g]]
            })
            .await;
        }
    })
    .await;
}

/// #21: a device switch is sent to every game at once and waits for their
/// answers together, so a few busy games never add their waits up.
#[tokio::test]
async fn a_device_switch_waits_once_however_many_games_are_busy() {
    within("the test", 60_000, async {
        let relay = MemoryRelay::new();
        let disk = Arc::new(TestDisk::default());
        let a = App::with_config(
            &relay,
            0,
            Config {
                disk: disk.clone(),
                ..Config::default()
            },
        );
        let b = App::new(&relay, 1);
        let pairs = games(&a, &b, 2).await;
        // Both of A's games sit in their next save far longer than a switch waits.
        for (id, _) in &pairs {
            disk.stall_next
                .lock()
                .unwrap()
                .insert(id.clone(), Duration::from_secs(12));
        }
        let switch = async {
            // Both games are in their saves by now.
            tokio::time::sleep(Duration::from_millis(300)).await;
            let started = std::time::Instant::now();
            a.online
                .call_device(
                    crate::online::media::DeviceKind::Microphone,
                    Some("usb".into()),
                )
                .await;
            started.elapsed()
        };
        let (_, _, took) = tokio::join!(
            a.online.send(&pairs[0].0, mv(0, "e2e4")),
            a.online.send(&pairs[1].0, mv(0, "e2e4")),
            switch
        );
        // It waited for the busy games, once: about 5 s, not 5 s for each.
        assert!(
            took >= Duration::from_millis(4_500),
            "the switch took {took:?}"
        );
        assert!(
            took < Duration::from_millis(7_000),
            "the switch took {took:?}"
        );
    })
    .await;
}

/// Real time, one thread: a game whose disk and line are slow delays no
/// other game's moves by anything like its own 1 s waits (it would if its
/// save ran on the runtime's thread, or if a queue were shared).
#[tokio::test]
async fn a_slow_disk_and_a_slow_line_in_one_game_delay_no_other() {
    within("the test", 120_000, async {
        let relay = MemoryRelay::new();
        let disk = Arc::new(TestDisk::default());
        let a = App::with_config(
            &relay,
            0,
            Config {
                disk: disk.clone(),
                ..Config::default()
            },
        );
        let b = App::new(&relay, 1);
        let pairs = games(&a, &b, 3).await;
        let rooms = rooms_of_a(&relay);
        disk.slow
            .lock()
            .unwrap()
            .insert(pairs[1].0.clone(), Duration::from_millis(1_000));
        relay.fault(&rooms[1], |f| {
            f.slow.insert(0, 1_000);
        });
        // Game 2 keeps its disk and line busy.
        let busy = async {
            for ply in 0..3u32 {
                let _ = a.online.send(&pairs[1].0, mv(ply * 2, "a2a3")).await;
            }
        };
        let measure = async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let mut worst = Duration::ZERO;
            // The map's lock is never held while game 2 waits on its disk.
            let mut held = 0;
            for ply in 0..6u32 {
                for g in [0usize, 2] {
                    let started = std::time::Instant::now();
                    a.online
                        .send(&pairs[g].0, mv(ply * 2, UCI[ply as usize]))
                        .await
                        .unwrap();
                    let n = ply as usize + 1;
                    while moves_of(&log_of(&b, &pairs[g].1, 1)).len() < n {
                        tokio::time::sleep(Duration::from_millis(1)).await;
                    }
                    worst = worst.max(started.elapsed());
                    held += usize::from(!a.online.map_lock_is_free());
                }
            }
            (worst, held)
        };
        let ((), (worst, held)) = tokio::join!(busy, measure);
        // A move held behind game 2 would take its 1 s wait (disk or line); half of that tells
        // one apart from a busy computer's timer steps (about 16 ms each on Windows).
        assert!(worst < Duration::from_millis(500), "a move took {worst:?}");
        assert_eq!(
            held, 0,
            "the map's lock was held while a game waited on its disk"
        );
        assert!(
            disk.saves
                .lock()
                .unwrap()
                .get(&pairs[1].0)
                .copied()
                .unwrap_or(0)
                >= 1
        );
    })
    .await;
}

// ---------------------------------------------------------------------------
// Nothing of one game reaches another
// ---------------------------------------------------------------------------

#[tokio::test(start_paused = true)]
async fn starting_and_leaving_other_games_never_touches_a_games_connection() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let first = start_game(&a, &b).await;
        let room = rooms_of_a(&relay)[0].clone();
        let opened = relay.opened_at(0, &room).len();
        play(&a, &b, &first, 0, "e2e4").await;
        // Other boards come and go (as another screen took lichess's one socket).
        let second = start_game(&a, &b).await;
        a.online.leave(a.env(), &second.0).await.unwrap();
        let third = a.create(setup()).await.unwrap();
        code_shown(&a, &third).await;
        a.online.leave(a.env(), &third).await.unwrap();
        play(&a, &b, &first, 1, "e7e5").await;
        until("both moves", 10_000, || {
            moves_of(&log_of(&a, &first.0, 1)) == ["e2e4", "e7e5"]
        })
        .await;
        assert_eq!(
            relay.opened_at(0, &room).len(),
            opened,
            "game 1 kept its one connection"
        );
        assert_eq!(relay.live(0, &room), 1);
        assert_eq!(ended_of(&a.events_of(&first.0)), None);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn frames_and_tickets_of_one_game_given_to_another_change_nothing() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 2).await;
        let rooms = rooms_of_a(&relay);
        for ply in 0..4u32 {
            play(&a, &b, &pairs[0], ply, UCI[ply as usize]).await;
        }
        play(&a, &b, &pairs[1], 0, "d2d4").await;
        until("the moves", 10_000, || {
            moves_of(&log_of(&b, &pairs[0].1, 1)).len() == 4
                && moves_of(&log_of(&b, &pairs[1].1, 1)) == ["d2d4"]
        })
        .await;
        tokio::time::sleep(Duration::from_secs(1)).await;
        let before = b.online.test_log(&pairs[1].1).await.unwrap();
        // Every frame the relay forwarded to B in game 1 (from the same
        // friend, the same game number, the same sequence numbers) arrives
        // again on B's connection of game 2, stamped as the relay stamps.
        let frames: Vec<Vec<u8>> = relay
            .forwarded
            .lock()
            .unwrap()
            .iter()
            .filter(|(app, r, _)| *app == 1 && r == &rooms[0])
            .map(|(_, _, f)| f.clone())
            .collect();
        assert!(frames.len() >= 4);
        for f in frames {
            relay.inject(1, &rooms[1], Incoming::Binary(f));
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
        let after = b.online.test_log(&pairs[1].1).await.unwrap();
        assert_eq!(
            before["entries"], after["entries"],
            "game 2's log is untouched"
        );
        assert_eq!(before["hash"], after["hash"]);
        // Dropped and reported (a frame of another room does not open), once.
        assert_eq!(
            b.reports
                .lock()
                .unwrap()
                .iter()
                .filter(|p| **p == Problem::DecryptFailed)
                .count(),
            1
        );
        // Game 2 goes on; game 1 was never touched.
        play(&a, &b, &pairs[1], 1, "d7d5").await;
        until("game 2 plays on", 10_000, || {
            moves_of(&log_of(&a, &pairs[1].0, 1)) == ["d2d4", "d7d5"]
        })
        .await;
        assert_eq!(moves_of(&log_of(&b, &pairs[0].1, 1)).len(), 4);
        // A seat ticket of game 1 used to resume in game 2's room is refused (4403).
        let file = crate::online::saved::load_game(a.dir.path(), &pairs[0].0)
            .unwrap()
            .unwrap();
        let ticket = file.session.seat_ticket.unwrap();
        let wrong = MemoryConnector(relay.clone(), 7);
        let mut link = wrong.connect(&format!("ws://127.0.0.1:1/v2/resume/{}", rooms[1]));
        assert_eq!(link.rx.recv().await, Some(Incoming::Opened));
        link.tx
            .send(Outgoing::Text(format!(
                r#"{{"type":"resume","ticket":"{ticket}"}}"#
            )))
            .await
            .unwrap();
        let closed = within("the refusal", 10_000, async {
            loop {
                match link.rx.recv().await {
                    Some(Incoming::Closed { code, .. }) => break code,
                    Some(_) => {}
                    None => break None,
                }
            }
        })
        .await;
        assert_eq!(closed, Some(4403));
        // And B's own game 2 never noticed the stranger.
        play(&a, &b, &pairs[1], 2, "c2c4").await;
        until("game 2 still plays", 10_000, || {
            moves_of(&log_of(&b, &pairs[1].1, 1)).len() == 3
        })
        .await;
    })
    .await;
}

// ---------------------------------------------------------------------------
// Closing the app, rematches and calls: each stays with its own game
// ---------------------------------------------------------------------------

/// Closing the app while moves are on their way in every game: each game's
/// file holds the move or the state before it (saved before sent), and once
/// the app is back both sides of every game agree.
#[tokio::test(start_paused = true)]
async fn closing_the_app_during_moves_in_every_game_keeps_each_game_whole() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 4).await;
        // The moves are taken (queued for each game) and the app closes at
        // once, before any answer: each game ends its work in order and stops.
        use futures_util::FutureExt;
        for (i, ids) in pairs.iter().enumerate() {
            let _ = a.online.send(&ids.0, mv(0, UCI[i])).now_or_never();
        }
        let a = a.restarted(seeded_config(0)).await;
        let listed = a.online.games(&a.env()).await;
        assert_eq!(listed.len(), 4);
        for ids in &pairs {
            a.resume(&ids.0).await.unwrap();
        }
        tokio::time::sleep(Duration::from_secs(60)).await;
        for ids in &pairs {
            let (la, lb) = (
                a.online.test_log(&ids.0).await.unwrap(),
                b.online.test_log(&ids.1).await.unwrap(),
            );
            assert_eq!(la["hash"], lb["hash"], "{:?}", ids.0);
            assert!(la["entries"].as_array().unwrap().len() <= 1);
        }
        assert!(a.reports.lock().unwrap().is_empty() && b.reports.lock().unwrap().is_empty());
    })
    .await;
}

fn started_games(app: &App, id: &GameId) -> Vec<u32> {
    app.events_of(id)
        .iter()
        .filter_map(|e| match e {
            OnlineEvent::Started { game, .. } => Some(*game),
            _ => None,
        })
        .collect()
}

/// Each game's own id (its Games row is saved under it, docs/database.md
/// schema 6): the same on both apps; another for another game between the
/// same two apps, and for a rematch; the same again after a restart.
#[tokio::test(start_paused = true)]
async fn both_apps_have_the_same_id_for_a_game_a_rematch_its_own_and_a_restart_the_same() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 2).await;
        let ids_of = |app: &App, id: &GameId| -> Vec<(u32, String)> {
            app.events_of(id)
                .iter()
                .filter_map(|e| match e {
                    OnlineEvent::Started {
                        game,
                        online_game_id,
                        ..
                    } => Some((*game, online_game_id.clone())),
                    _ => None,
                })
                .collect()
        };
        until("both games started on both", 10_000, || {
            pairs
                .iter()
                .all(|p| !ids_of(&a, &p.0).is_empty() && !ids_of(&b, &p.1).is_empty())
        })
        .await;
        let first = ids_of(&a, &pairs[0].0)[0].clone();
        let other = ids_of(&a, &pairs[1].0)[0].clone();
        assert!(crate::db::games::is_online_game_id(&first.1), "{first:?}");
        assert_eq!(ids_of(&b, &pairs[0].1)[0], first, "the same on both apps");
        assert_eq!(ids_of(&b, &pairs[1].1)[0], other);
        assert_ne!(first.1, other.1, "two games of the same two apps, two ids");
        // A rematch: game 2 of the room, a new id, the same on both.
        play(&a, &b, &pairs[0], 0, "e2e4").await;
        a.online
            .send(&pairs[0].0, OnlineMessage::Resign)
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_secs(2)).await;
        a.online
            .send(&pairs[0].0, OnlineMessage::RematchOffer)
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_secs(1)).await;
        b.online
            .send(&pairs[0].1, OnlineMessage::RematchAccept)
            .await
            .unwrap();
        until("the rematch on both", 10_000, || {
            ids_of(&a, &pairs[0].0).len() == 2 && ids_of(&b, &pairs[0].1).len() == 2
        })
        .await;
        let rematch = ids_of(&a, &pairs[0].0)[1].clone();
        assert_eq!(rematch.0, 2);
        assert_eq!(ids_of(&b, &pairs[0].1)[1], rematch);
        assert!(rematch.1 != first.1 && rematch.1 != other.1);
        // A restart: worked out again from the keys in the game's file.
        tokio::time::sleep(Duration::from_millis(500)).await;
        let a = a.restarted(seeded_config(0)).await;
        let listed = a.online.games(&a.env()).await;
        let saved = listed
            .iter()
            .find(|g| g.id == pairs[0].0)
            .and_then(|g| g.saved.clone())
            .expect("the game is kept");
        assert_eq!((saved.game, saved.online_game_id), rematch);
        a.resume(&pairs[0].0).await.unwrap();
        until("started again, under the same id", 10_000, || {
            ids_of(&a, &pairs[0].0).last() == Some(&rematch)
        })
        .await;
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn rematches_crossing_two_rooms_at_once_start_only_in_their_own_rooms() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 3).await;
        for ids in &pairs {
            play(&a, &b, ids, 0, "e2e4").await;
            a.online.send(&ids.0, OnlineMessage::Resign).await.unwrap();
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
        // At once: A asks for a rematch in game 1, B in game 2; game 3 stays over.
        let (x, y) = tokio::join!(
            a.online.send(&pairs[0].0, OnlineMessage::RematchOffer),
            b.online.send(&pairs[1].1, OnlineMessage::RematchOffer)
        );
        x.unwrap();
        y.unwrap();
        tokio::time::sleep(Duration::from_secs(1)).await;
        // Each answer goes to its own room, at the same instant too.
        let (x, y) = tokio::join!(
            b.online.send(&pairs[0].1, OnlineMessage::RematchAccept),
            a.online.send(&pairs[1].0, OnlineMessage::RematchAccept)
        );
        x.unwrap();
        y.unwrap();
        for ids in &pairs[..2] {
            until("the rematch on both", 10_000, || {
                started_games(&a, &ids.0).contains(&2) && started_games(&b, &ids.1).contains(&2)
            })
            .await;
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert_eq!(started_games(&a, &pairs[2].0), vec![1]);
        assert_eq!(started_games(&b, &pairs[2].1), vec![1]);
        // An accept with no offer in its own room is refused (game 3).
        assert!(
            a.online
                .send(&pairs[2].0, OnlineMessage::RematchAccept)
                .await
                .is_err()
        );
    })
    .await;
}

/// Voice is not part of this step: a call is what it was in 0.7.0, bound to
/// its own game, and only its commands and events now carry that game's id.
#[tokio::test(start_paused = true)]
async fn a_call_stays_in_its_own_game() {
    use crate::online::call::{CallAction, CallAvailability, CallPhase, CallView};
    within("the test", 600_000, async {
        let relay = MemoryRelay::with_voice(Some(crate::online::sim::VoiceModel::On));
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 2).await;
        let call_of = |app: &App, id: &GameId| -> Option<CallView> {
            app.events_of(id).iter().rev().find_map(|e| match e {
                OnlineEvent::Call { call } => Some(call.clone()),
                _ => None,
            })
        };
        for ids in &pairs {
            until("Talk offered", 10_000, || {
                call_of(&a, &ids.0).is_some_and(|c| c.available == CallAvailability::Yes)
            })
            .await;
        }
        a.online.call(&pairs[0].0, CallAction::Talk).await.unwrap();
        until("ringing in game 1", 10_000, || {
            call_of(&b, &pairs[0].1).is_some_and(|c| c.phase == CallPhase::Ringing)
        })
        .await;
        b.online
            .call(&pairs[0].1, CallAction::Accept)
            .await
            .unwrap();
        until("in the call in game 1", 10_000, || {
            call_of(&a, &pairs[0].0).is_some_and(|c| c.phase == CallPhase::InCall)
        })
        .await;
        // Game 2 never rang and holds no call; B has nothing to answer there.
        for (app, id) in [(&a, &pairs[1].0), (&b, &pairs[1].1)] {
            assert!(call_of(app, id).is_none_or(|c| c.phase == CallPhase::Idle));
        }
        // (Decline: Accept is first refused by the one-voice rule while game 1's call is on.)
        assert_eq!(
            b.online.call(&pairs[1].1, CallAction::Decline).await,
            Err("There is no call to answer.".into())
        );
        assert_eq!(a.media.log.lock().unwrap().joins.len(), 1);
        // Hanging up in game 1 ends that call only; game 2 plays on.
        a.online
            .call(&pairs[0].0, CallAction::HangUp)
            .await
            .unwrap();
        until("the call over", 10_000, || {
            call_of(&b, &pairs[0].1).is_some_and(|c| c.phase == CallPhase::Idle)
        })
        .await;
        play(&a, &b, &pairs[1], 0, "e2e4").await;
        until("game 2's move", 10_000, || {
            moves_of(&log_of(&b, &pairs[1].1, 1)) == ["e2e4"]
        })
        .await;
    })
    .await;
}

// ---------------------------------------------------------------------------
// One voice at a time (owner, 2026-12-14): each board's call has Voice on and
// Voice off; one call per app holds the voice; nothing switches by itself.
// ---------------------------------------------------------------------------

fn call_view(app: &App, id: &GameId) -> Option<crate::online::call::CallView> {
    app.events_of(id).iter().rev().find_map(|e| match e {
        OnlineEvent::Call { call } => Some(call.clone()),
        _ => None,
    })
}

async fn name_of(app: &App, id: &GameId) -> String {
    app.online
        .games(&app.env())
        .await
        .into_iter()
        .find(|g| &g.id == id)
        .map(|g| g.name)
        .expect("the game is listed")
}

async fn until_talk_offered(app: &App, id: &GameId) {
    use crate::online::call::CallAvailability;
    until("Talk offered", 10_000, || {
        call_view(app, id).is_some_and(|c| c.available == CallAvailability::Yes)
    })
    .await;
}

async fn until_phase(app: &App, id: &GameId, phase: crate::online::call::CallPhase) {
    until("the call's phase", 10_000, || {
        call_view(app, id).is_some_and(|c| c.phase == phase)
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn one_call_at_a_time_holds_the_voice_and_each_side_turns_on_only_its_own() {
    use crate::online::call::{CallAction, CallPhase};
    within("the test", 600_000, async {
        let relay = MemoryRelay::with_voice(Some(crate::online::sim::VoiceModel::On));
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 2).await;
        let (one, two) = (pairs[0].clone(), pairs[1].clone());
        for ids in &pairs {
            until_talk_offered(&a, &ids.0).await;
            until_talk_offered(&b, &ids.1).await;
        }
        let (a1, a2) = (name_of(&a, &one.0).await, name_of(&a, &two.0).await);
        let b1 = name_of(&b, &one.1).await;
        // A calls in game 1: while it rings, A cannot call in game 2.
        a.online.call(&one.0, CallAction::Talk).await.unwrap();
        until_phase(&b, &one.1, CallPhase::Ringing).await;
        assert_eq!(
            a.online.call(&two.0, CallAction::Talk).await,
            Err(format!("Cancel your call in '{a1}' first."))
        );
        // B accepts: the call is on, and nothing else can be for A.
        b.online.call(&one.1, CallAction::Accept).await.unwrap();
        until_phase(&a, &one.0, CallPhase::InCall).await;
        assert_eq!(
            a.online.call(&two.0, CallAction::Talk).await,
            Err(format!("Turn off voice in '{a1}' first."))
        );
        // A turns its voice off in game 1: B sees it on hold; the call stays.
        a.online.call(&one.0, CallAction::VoiceOff).await.unwrap();
        until("B sees the call on hold", 10_000, || {
            call_view(&b, &one.1).is_some_and(|c| c.friend_paused && c.phase == CallPhase::InCall)
        })
        .await;
        // B has no way to turn A's side on: its own switch is on already.
        b.online.call(&one.1, CallAction::VoiceOn).await.unwrap();
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert!(call_view(&a, &one.0).is_some_and(|c| c.paused));
        assert!(call_view(&b, &one.1).is_some_and(|c| c.friend_paused));
        // Now A may call in game 2; B's voice is still on in game 1 (A paused,
        // B did not), so B turns it off before it can accept.
        a.online.call(&two.0, CallAction::Talk).await.unwrap();
        until_phase(&b, &two.1, CallPhase::Ringing).await;
        assert_eq!(
            b.online.call(&two.1, CallAction::Accept).await,
            Err(format!("Turn off voice in '{b1}' first."))
        );
        b.online.call(&one.1, CallAction::VoiceOff).await.unwrap();
        b.online.call(&two.1, CallAction::Accept).await.unwrap();
        until_phase(&a, &two.0, CallPhase::InCall).await;
        // Game 1 cannot come back on while game 2's call is on, on either side.
        assert_eq!(
            a.online.call(&one.0, CallAction::VoiceOn).await,
            Err(format!("Turn off voice in '{a2}' first."))
        );
        // Game 2 hung up: game 1 can come back; it sounds once both sides are on.
        a.online.call(&two.0, CallAction::HangUp).await.unwrap();
        until_phase(&b, &two.1, CallPhase::Idle).await;
        a.online.call(&one.0, CallAction::VoiceOn).await.unwrap();
        until("A on, B still off", 10_000, || {
            call_view(&a, &one.0).is_some_and(|c| !c.paused && c.friend_paused)
        })
        .await;
        b.online.call(&one.1, CallAction::VoiceOn).await.unwrap();
        until("both on again, no new Accept", 10_000, || {
            call_view(&a, &one.0).is_some_and(|c| !c.paused && !c.friend_paused)
                && call_view(&b, &one.1).is_some_and(|c| !c.paused && !c.friend_paused)
        })
        .await;
        assert_eq!(
            a.media.log.lock().unwrap().joins.len(),
            2,
            "game 1's call never joined again"
        );
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn two_accepts_at_the_same_moment_only_one_takes_the_voice() {
    use crate::online::call::{CallAction, CallPhase};
    within("the test", 600_000, async {
        let relay = MemoryRelay::with_voice(Some(crate::online::sim::VoiceModel::On));
        let (a, b) = apps(&relay);
        let c = App::with_config(&relay, 2, seeded_config(2));
        let ab = start_game(&a, &b).await;
        let ac = start_game(&a, &c).await;
        for (app, id) in [(&a, &ab.0), (&b, &ab.1), (&a, &ac.0), (&c, &ac.1)] {
            until_talk_offered(app, id).await;
        }
        // B and C call A at once; A presses Accept on both boards at the same moment.
        b.online.call(&ab.1, CallAction::Talk).await.unwrap();
        c.online.call(&ac.1, CallAction::Talk).await.unwrap();
        until_phase(&a, &ab.0, CallPhase::Ringing).await;
        until_phase(&a, &ac.0, CallPhase::Ringing).await;
        let (x, y) = tokio::join!(
            a.online.call(&ab.0, CallAction::Accept),
            a.online.call(&ac.0, CallAction::Accept)
        );
        assert!(x.is_ok() != y.is_ok(), "exactly one wins: {x:?} {y:?}");
        let refused = x.err().or(y.err()).unwrap();
        assert!(refused.starts_with("Turn off voice in '"), "{refused}");
        tokio::time::sleep(Duration::from_secs(2)).await;
        let phases = [ab.0.clone(), ac.0.clone()].map(|id| call_view(&a, &id).map(|v| v.phase));
        assert_eq!(
            phases
                .iter()
                .filter(|p| **p == Some(CallPhase::Ringing))
                .count(),
            1,
            "the other still rings: {phases:?}"
        );
        assert_eq!(
            a.media.log.lock().unwrap().joins.len(),
            1,
            "one channel opened"
        );
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_game_whose_task_crashes_in_a_call_gives_the_voice_back() {
    use crate::online::call::{CallAction, CallPhase};
    within("the test", 600_000, async {
        let relay = MemoryRelay::with_voice(Some(crate::online::sim::VoiceModel::On));
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 2).await;
        let (one, two) = (pairs[0].clone(), pairs[1].clone());
        for ids in &pairs {
            until_talk_offered(&a, &ids.0).await;
            until_talk_offered(&b, &ids.1).await;
        }
        a.online.call(&one.0, CallAction::Talk).await.unwrap();
        until_phase(&b, &one.1, CallPhase::Ringing).await;
        b.online.call(&one.1, CallAction::Accept).await.unwrap();
        until_phase(&a, &one.0, CallPhase::InCall).await;
        assert!(a.online.call(&two.0, CallAction::Talk).await.is_err());
        // A bug in game 1's task: its clean-up never runs, and still the voice is
        // free at once, before the game starts again from its file (1 s later),
        // and so for a game stopped after too many such bugs too.
        assert!(a.online.panic_game(&one.0));
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(lives(&a, &one.0), vec![1], "not started again yet");
        a.online.call(&two.0, CallAction::Talk).await.unwrap();
        until_phase(&b, &two.1, CallPhase::Ringing).await;
    })
    .await;
}

/// At start the app looks for its saved games while the window asks for
/// them too: one look, every game started once, nothing taken for another
/// copy of the app.
#[tokio::test(start_paused = true)]
async fn the_start_ups_look_and_the_windows_first_call_together_start_each_game_once() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 3).await;
        let opened = relay.opened_by(0).len();
        let a = a.restarted(seeded_config(0)).await;
        let env = a.env();
        let (_, listed, _, again) = tokio::join!(
            a.online.load(&env),
            a.online.games(&env),
            a.online.load(&env),
            a.online.games(&env)
        );
        assert_eq!(listed.len(), 3);
        assert_eq!(again.len(), 3);
        assert!(listed.iter().all(|g| g.running && g.life == 1));
        tokio::time::sleep(Duration::from_secs(5)).await;
        assert_eq!(
            relay.opened_by(0).len(),
            opened + 3,
            "each game reconnected once"
        );
        for ids in &pairs {
            a.resume(&ids.0).await.unwrap();
        }
    })
    .await;
}

// ---------------------------------------------------------------------------
// The reviewer's findings (2026-12-13): each test failed before its fix
// ---------------------------------------------------------------------------

/// Review 1: openings that never reached the relay must not use up the
/// budget. The network is gone for 15 s (every opening fails at once), then
/// back: all ten games are back within about 5 s, not a minute later.
#[tokio::test(start_paused = true)]
async fn ten_games_are_back_within_seconds_after_15_s_without_network() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let door = Arc::new(FailingConnector {
            inner: Arc::new(MemoryConnector(relay.clone(), 0)),
            relay: relay.clone(),
            down_until: std::sync::Mutex::new(0),
            tries: std::sync::Mutex::default(),
        });
        let mut a = App::with_config(&relay, 0, seeded_config(0));
        a.connector = Some(door.clone());
        let b = App::with_config(&relay, 1, seeded_config(1));
        let pairs = games(&a, &b, 10).await;
        tokio::time::sleep(Duration::from_secs(61)).await;
        let cut_at = relay.now();
        *door.down_until.lock().unwrap() = cut_at + 15_000;
        relay.cut(0);
        let rooms = rooms_of_a(&relay);
        until("all ten back", 120_000, || {
            rooms.iter().all(|r| relay.live(0, r) == 1)
        })
        .await;
        let back = relay.now() - (cut_at + 15_000);
        assert!(
            back <= 6_000,
            "the games were back {back} ms after the network"
        );
        let failed = door
            .tries
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, f)| *f)
            .count();
        assert!(
            failed >= 20,
            "the outage was felt: {failed} openings failed"
        );
        for (i, ids) in pairs.iter().enumerate() {
            play(&a, &b, ids, 0, UCI[i % 8]).await;
        }
        for (i, ids) in pairs.iter().enumerate() {
            until("a move", 10_000, || {
                moves_of(&log_of(&b, &ids.1, 1)) == [UCI[i % 8]]
            })
            .await;
        }
    })
    .await;
}

/// A game kept on disk on A (the relay failed A's line three times: kept
/// to return to); B plays on.
async fn kept_game(relay: &Arc<MemoryRelay>, a: &App, b: &App) -> (GameId, GameId) {
    let ids = start_game(a, b).await;
    let room = rooms_of_a(relay).last().unwrap().clone();
    for _ in 0..3 {
        until("connected", 30_000, || relay.live(0, &room) == 1).await;
        relay.close_app(0, &room, 4500);
    }
    until("kept", 30_000, || {
        ended_of(&a.events_of(&ids.0)) == Some(OnlineEnd::RelayError)
    })
    .await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    (ids.0, ids.1)
}

/// Review 3: Leave and Return of a kept game at the same moment (its file
/// is slow to read). Whichever wins, the other is refused as busy, and a
/// running game's file is never deleted under it.
#[tokio::test(start_paused = true)]
async fn leave_racing_return_never_deletes_a_running_games_file() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let disk = Arc::new(TestDisk::default());
        let a = App::with_config(
            &relay,
            0,
            Config {
                disk: disk.clone(),
                ..seeded_config(0)
            },
        );
        let b = App::with_config(&relay, 1, seeded_config(1));
        let (ia, ib) = kept_game(&relay, &a, &b).await;
        disk.slow_load
            .lock()
            .unwrap()
            .insert(ia.clone(), Duration::from_millis(300));
        let (returned, left) = tokio::join!(a.resume(&ia), async {
            tokio::task::yield_now().await;
            a.online.leave(a.env(), &ia).await
        });
        assert!(returned.is_ok() != left.is_ok(), "{returned:?} {left:?}");
        assert_eq!(left.err().as_deref().unwrap_or(BUSY), BUSY);
        disk.slow_load.lock().unwrap().clear();
        // Return won: the game runs, its file is there, and it plays.
        assert!(saved::game_path(a.dir.path(), &ia).exists());
        play(&a, &b, &(ia.clone(), ib.clone()), 0, "e2e4").await;
        until("the move", 10_000, || {
            moves_of(&log_of(&b, &ib, 1)) == ["e2e4"]
        })
        .await;
    })
    .await;
}

/// Review 3: a second copy of the app on the same data folder never gets
/// online play while the first holds it, so it can neither run the first's
/// kept game nor make the first's Leave delete a file it runs.
#[tokio::test(start_paused = true)]
async fn a_kept_game_is_left_only_by_the_copy_that_holds_online_play() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let (ia, ib) = kept_game(&relay, &a, &b).await;
        let copy = Online::default();
        assert!(copy.games(&a.env()).await.is_empty());
        assert_eq!(
            copy.resume(a.env(), a.sink(), &ia).await.unwrap_err(),
            OTHER_COPY
        );
        a.online.leave(a.env(), &ia).await.unwrap();
        until("the friend told", 30_000, || {
            ended_of(&b.events_of(&ib)) == Some(OnlineEnd::FriendLeft)
        })
        .await;
        until("its file gone", 10_000, || {
            !saved::game_path(a.dir.path(), &ia).exists()
        })
        .await;
    })
    .await;
}

/// Review 5: a bug while one game's file is restored (a panic) never stops
/// the others: at start the other games start (and the look is done), and a
/// restart after a panic that cannot restore stops that game, kept.
#[tokio::test(start_paused = true)]
async fn a_panic_while_restoring_one_game_stops_that_game_only() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 3).await;
        let bad = pairs[1].0.clone();
        // At start.
        let config = seeded_config(0);
        config.panic_on_restore.lock().unwrap().insert(bad.clone());
        let a = a.restarted(config.clone()).await;
        let listed: Vec<GameId> = a
            .online
            .games(&a.env())
            .await
            .into_iter()
            .map(|g| g.id)
            .collect();
        assert_eq!(listed, vec![pairs[0].0.clone(), pairs[2].0.clone()]);
        assert!(
            saved::game_path(a.dir.path(), &bad).exists(),
            "left for a look"
        );
        // At a restart: the good game panics, and now its restore panics too.
        let good = pairs[0].0.clone();
        config.panic_on_restore.lock().unwrap().insert(good.clone());
        a.resume(&good).await.unwrap();
        assert!(a.online.panic_game(&good));
        until("stopped", 60_000, || {
            ended_of(&a.events_of(&good)) == Some(OnlineEnd::Stopped)
        })
        .await;
        let listed = a.online.games(&a.env()).await;
        assert!(
            listed.iter().any(|g| g.id == good && !g.running),
            "kept, not stuck restarting"
        );
        // The third game never noticed.
        a.resume(&pairs[2].0).await.unwrap();
        play(&a, &b, &pairs[2], 0, "c2c4").await;
        until("its move", 10_000, || {
            moves_of(&log_of(&b, &pairs[2].1, 1)) == ["c2c4"]
        })
        .await;
    })
    .await;
}

/// Review 7: the app-wide lock is an OS file lock; taking it (here slowly)
/// never holds the map's lock, so every other call answers meanwhile. Real
/// time, two threads.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn taking_the_app_lock_never_holds_up_other_calls() {
    within("the test", 60_000, async {
        let relay = MemoryRelay::new();
        let disk = Arc::new(TestDisk::default());
        *disk.slow_lock.lock().unwrap() = Some(Duration::from_millis(800));
        let a = Arc::new(App::with_config(
            &relay,
            0,
            Config {
                disk,
                ..Config::default()
            },
        ));
        let making = tokio::spawn({
            let a = a.clone();
            async move { a.create(setup()).await }
        });
        let started = std::time::Instant::now();
        let mut slowest = Duration::ZERO;
        while started.elapsed() < Duration::from_millis(700) {
            let t = std::time::Instant::now();
            let _ = a.online.running_count();
            slowest = slowest.max(t.elapsed());
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        making.await.unwrap().unwrap();
        assert!(
            slowest < Duration::from_millis(100),
            "a call waited {slowest:?}"
        );
    })
    .await;
}

/// Review 8: an OS lock taken twice in one process refuses the second, so
/// the look for saved games must not take it again when this app holds it.
#[tokio::test(start_paused = true)]
async fn the_look_for_saved_games_works_when_this_app_already_holds_the_lock() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let ids = start_game(&a, &b).await;
        let a = a.restarted(seeded_config(0)).await;
        assert!(a.online.take_lock_for_tests(&a.env()).await);
        let listed = a.online.games(&a.env()).await;
        assert_eq!(listed.len(), 1, "the saved game is found");
        assert_eq!(listed[0].id, ids.0);
        assert!(listed[0].running);
    })
    .await;
}

/// Review 9: a game Rust reconnected at start that ends before any window
/// looked (the friend left) keeps how it ended for the window: its last log
/// and its end come when the window returns to it, then it is forgotten.
#[tokio::test(start_paused = true)]
async fn a_game_that_ends_before_the_window_looks_keeps_its_end_for_the_window() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let ids = start_game(&a, &b).await;
        play(&a, &b, &ids, 0, "e2e4").await;
        until("the move", 10_000, || {
            moves_of(&log_of(&b, &ids.1, 1)) == ["e2e4"]
        })
        .await;
        let a = a.restarted(seeded_config(0)).await;
        a.online.load(&a.env()).await;
        until("A back in the room", 30_000, || {
            relay.live(0, &rooms_of_a(&relay)[0]) == 1
        })
        .await;
        b.online.leave(b.env(), &ids.1).await.unwrap();
        until("over on A", 30_000, || {
            futures_util::FutureExt::now_or_never(a.online.games(&a.env()))
                .is_some_and(|g| g.first().is_some_and(|g| g.over))
        })
        .await;
        assert!(
            !saved::game_path(a.dir.path(), &ids.0).exists(),
            "its room is over: no file"
        );
        a.resume(&ids.0).await.unwrap();
        let shown = a.events_of(&ids.0);
        assert_eq!(ended_of(&shown), Some(OnlineEnd::FriendLeft));
        assert_eq!(moves_of(&last_log_in(&shown, 1)), ["e2e4"]);
        assert!(
            a.online.games(&a.env()).await.is_empty(),
            "taken: forgotten"
        );
    })
    .await;
}

/// The manager's races on a real multi-thread runtime (four threads, real
/// time), round after round, each between a new pair of apps: a kept game
/// is returned to, left, renamed, panicked and listed at once from
/// different threads (who starts first turns each round) while another game
/// plays a move. Whatever wins, every call answers plainly, a game never
/// runs twice, a game whose Leave was refused keeps its file (and the name
/// given), a game whose Leave was answered ends gone with its file or (the
/// panic caught it) kept with the Leave in its file, and the other game's
/// move arrives once. Real time cannot be paused here, so the test waits on
/// events, never on a clock: only a deadlock fails it on time.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn returns_leaves_renames_and_panics_at_once_on_four_threads() {
    const ENDED: &str = "The online game has ended.";
    const NO_SUCH: &str = "There is no such online game.";
    type Call = std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send>>;
    // Only a deadlock fails on time here: the runtime is real (four threads).
    const DEADLOCK_MS: u64 = 120_000;
    within("the test", 20 * DEADLOCK_MS, async {
        let relay = MemoryRelay::new();
        let mut left_games = Vec::new();
        let mut kept_apps = Vec::new();
        for round in 0..20usize {
            let config = Config {
                restarts_max: 0,
                ..seeded_config(2 * round)
            };
            let a = Arc::new(App::with_config(&relay, 2 * round, config));
            let b = Arc::new(App::with_config(
                &relay,
                2 * round + 1,
                seeded_config(2 * round + 1),
            ));
            let other = start_game(&a, &b).await;
            let (ia, _) = start_game(&a, &b).await;
            // Kept: with no restarts allowed, one panic stops it.
            assert!(a.online.panic_game(&ia));
            until("kept", 10_000, || {
                ended_of(&a.events_of(&ia)) == Some(OnlineEnd::Stopped)
            })
            .await;
            let name = format!("Round {round}");
            let (x, y, z, w) = (a.clone(), a.clone(), a.clone(), a.clone());
            let (i1, i2, i3, i4) = (ia.clone(), ia.clone(), ia.clone(), ia.clone());
            let n = name.clone();
            let mut calls: Vec<Call> = vec![
                Box::pin(async move { x.resume(&i1).await }),
                Box::pin(async move { y.online.leave(y.env(), &i2).await }),
                Box::pin(async move { z.online.rename(z.env(), &i3, Some(&n)).await }),
                Box::pin(async move {
                    // Whenever a task of it runs, in the first 0 to 15 ms.
                    for _ in 0..(round % 4) * 5 {
                        if w.online.panic_game(&i4) {
                            return Err("panicked".into());
                        }
                        tokio::time::sleep(Duration::from_millis(1)).await;
                    }
                    Ok(())
                }),
                Box::pin({
                    let a = a.clone();
                    async move {
                        let _ = a.online.games(&a.env()).await;
                        Ok(())
                    }
                }),
                Box::pin({
                    let (a, other) = (a.clone(), other.0.clone());
                    async move { a.online.send(&other, mv(0, "e2e4")).await.map(|_| ()) }
                }),
            ];
            let first = round % calls.len();
            calls.rotate_left(first);
            let handles: Vec<_> = calls.into_iter().map(tokio::spawn).collect();
            let mut results = Vec::new();
            for h in handles {
                results.push(within("a call in the race", 20_000, h).await.unwrap());
            }
            results.rotate_right(first);
            let [returned, left, renamed, panicked, _, moved] = &results[..] else {
                unreachable!()
            };
            let panicked = panicked.is_err();
            let says = format!(
                "round {round}: return {returned:?}, leave {left:?}, \
                 rename {renamed:?}, panic {panicked}"
            );
            let plain = |r: &Result<(), String>, allowed: &[&str]| {
                r.as_ref()
                    .err()
                    .is_none_or(|e| allowed.contains(&e.as_str()))
            };
            assert!(plain(returned, &[BUSY, NO_GAME, ENDED]), "{says}");
            assert!(plain(left, &[BUSY]), "{says}");
            // NOT_RUNNING: the rename met the end of the game's task (the
            // panic); its name then waits for the game to run again (#12).
            assert!(
                plain(renamed, &[BUSY, NO_SUCH, ENDED, NOT_RUNNING]),
                "{says}"
            );
            assert_eq!(moved, &Ok(()), "{says}");
            assert!(
                a.online.most_tasks_at_once(&ia) <= 1,
                "{says}: the game ran twice"
            );
            let file = saved::game_path(a.dir.path(), &ia);
            if left.is_ok() {
                // It ends by itself: looked at once every round has run.
                left_games.push((a.clone(), ia.clone(), file, says));
            } else {
                // Refused: nothing ends it (the friend stays, no Leave runs),
                // so this holds now, whatever else won.
                let listed = a.online.games(&a.env()).await;
                let entry = listed.iter().find(|g| g.id == ia);
                assert!(
                    entry.is_some() && file.exists(),
                    "{says}: the file of a game not left"
                );
                if renamed.is_ok() {
                    assert_eq!(entry.unwrap().name, name, "{says}");
                }
            }
            until("the other game's move, once", DEADLOCK_MS, || {
                moves_of(&log_of(&b, &other.1, 1)) == ["e2e4"]
            })
            .await;
            // Kept running until the end (a dropped app stops its games).
            kept_apps.push((a, b));
        }
        // Each game whose Leave was answered ends by itself: gone (its task
        // deleted the file before it ended), or stopped by the panic and kept
        // with its file, the Leave in it. No call is left to start it again,
        // so its task ending is the event waited for; how long that takes is
        // the relay's business (a leave waits up to 15 s for its line,
        // LEAVE_WAIT_RECONNECTING, longer on a starved computer), so only a
        // deadlock bound applies. That the friend is told is checked where
        // time is the test's (`a_leave_made_while_away_survives_…`).
        for (a, id, file, says) in &left_games {
            let entry = || {
                futures_util::FutureExt::now_or_never(a.online.games(&a.env()))
                    .and_then(|g| g.into_iter().find(|g| &g.id == id))
            };
            until("its task ended", DEADLOCK_MS, || {
                entry().is_none_or(|e| !e.running)
            })
            .await;
            match entry() {
                None => assert!(!file.exists(), "{says}: gone, but its file stayed"),
                Some(e) => {
                    assert!(file.exists(), "{says}: kept without its file");
                    let saved = saved::load_game(a.dir.path(), id).unwrap().unwrap();
                    assert!(
                        saved.session.logs.iter().any(|l| l
                            .own
                            .iter()
                            .any(|o| o.kind == crate::online::message::kind::LEAVE)),
                        "{says}: kept (life {}) without the Leave it answered",
                        e.life
                    );
                }
            }
        }
    })
    .await;
}

/// Leave of a kept game whose file was damaged meanwhile (it can never be
/// returned to): its file is deleted and it is forgotten; one whose file is
/// gone is forgotten. Only then does Leave delete a file itself (review 3).
#[tokio::test(start_paused = true)]
async fn leaving_a_kept_game_whose_file_is_damaged_or_gone_forgets_it() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let (damaged, _) = kept_game(&relay, &a, &b).await;
        let (gone, _) = kept_game(&relay, &a, &b).await;
        let damaged_file = saved::game_path(a.dir.path(), &damaged);
        std::fs::write(&damaged_file, b"{ not a game").unwrap();
        std::fs::remove_file(saved::game_path(a.dir.path(), &gone)).unwrap();
        a.online.leave(a.env(), &damaged).await.unwrap();
        a.online.leave(a.env(), &gone).await.unwrap();
        assert!(!damaged_file.exists());
        assert!(a.online.games(&a.env()).await.is_empty());
    })
    .await;
}

/// The online-test commands without an id act on the only running game.
#[tokio::test(start_paused = true)]
async fn the_test_commands_without_an_id_need_exactly_one_running_game() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        assert_eq!(a.online.only_running(), Err(NOT_RUNNING.to_owned()));
        let one = start_game(&a, &b).await;
        assert_eq!(a.online.only_running(), Ok(one.0));
        start_game(&a, &b).await;
        assert!(a.online.only_running().unwrap_err().starts_with("Several"));
    })
    .await;
}

/// Leave pressed on a kept game (its line is away), then a bug stops the
/// game before its line is back, then Return: the Leave was saved at once
/// (not when the line was back), so the game goes on leaving from its file:
/// the friend is told and the game is gone, file and all. Found by the
/// four-thread race test under load: the Leave was held unsaved while the
/// line was away, lost with the task, and Return brought the game back as
/// if it had never been left (the friend never told).
#[tokio::test(start_paused = true)]
async fn a_leave_made_while_away_survives_a_bug_that_stops_the_game() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let config = Config {
            restarts_max: 0,
            ..seeded_config(0)
        };
        let a = App::with_config(&relay, 0, config);
        let b = App::with_config(&relay, 1, seeded_config(1));
        let (ia, ib) = start_game(&a, &b).await;
        let stopped = || {
            a.events_of(&ia)
                .iter()
                .filter(|e| {
                    matches!(
                        e,
                        OnlineEvent::Ended {
                            reason: OnlineEnd::Stopped
                        }
                    )
                })
                .count()
        };
        // Kept: one panic stops it (no restarts allowed); its line is away.
        assert!(a.online.panic_game(&ia));
        until("kept", 10_000, || stopped() == 1).await;
        // Leave starts it only to leave; the bug comes before its line is back.
        a.online.leave(a.env(), &ia).await.unwrap();
        assert!(a.online.panic_game(&ia));
        until("stopped again", 10_000, || stopped() == 2).await;
        a.resume(&ia).await.unwrap();
        until("the friend told", 30_000, || {
            ended_of(&b.events_of(&ib)) == Some(OnlineEnd::FriendLeft)
        })
        .await;
        until("gone, file and all", 30_000, || {
            futures_util::FutureExt::now_or_never(a.online.games(&a.env()))
                .is_some_and(|g| g.is_empty())
                && !saved::game_path(a.dir.path(), &ia).exists()
        })
        .await;
    })
    .await;
}

/// The supervisor's stop of a game (after a bug) that comes in while a
/// Return already claimed the game (reading its file) leaves the claim
/// alone, so a second start cannot slip in and the game never runs twice.
/// Before, stop set the game back to kept under the claim. Found reading
/// the code while looking for the cause of the four-thread test's failure.
#[tokio::test(start_paused = true)]
async fn a_late_stop_never_takes_back_a_claim_on_the_game() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let (ia, _) = kept_game(&relay, &a, &b).await;
        let life = {
            let mut g = a.online.inner.lock();
            let e = g.map.get_mut(&ia).unwrap();
            e.run = super::Run::Busy;
            e.life
        };
        a.online.inner.stop(&ia, life).await;
        assert!(
            matches!(a.online.inner.lock().map[&ia].run, super::Run::Busy),
            "the claim stays"
        );
        assert_eq!(
            a.online.resume(a.env(), a.sink(), &ia).await.unwrap_err(),
            BUSY
        );
    })
    .await;
}

/// #12 (its comment): the supervisor's stop that finds no file for a game
/// that a start or a rename has claimed meanwhile leaves the game to its
/// claim. Before, it removed the game from the list under the claim.
#[tokio::test(start_paused = true)]
async fn a_stop_that_finds_no_file_never_removes_a_claimed_game() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let (ia, _) = kept_game(&relay, &a, &b).await;
        std::fs::remove_file(saved::game_path(a.dir.path(), &ia)).unwrap();
        let life = {
            let mut g = a.online.inner.lock();
            let e = g.map.get_mut(&ia).unwrap();
            e.run = super::Run::Busy;
            e.life
        };
        a.online.inner.stop(&ia, life).await;
        assert!(
            matches!(
                a.online.inner.lock().map.get(&ia).map(|e| &e.run),
                Some(super::Run::Busy)
            ),
            "the claim stays, and so does its game"
        );
    })
    .await;
}

/// #23: after the window's page reloads, an end that comes before the new
/// page looks at its games waits for it, as one that ended unseen does, and
/// the new page takes it once. Before, the end went to the old page's
/// Channel, gone with that page, and the game was forgotten at once.
#[tokio::test(start_paused = true)]
async fn after_a_reload_an_end_waits_for_the_new_page() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let (ia, ib) = start_game(&a, &b).await;
        let listed =
            || futures_util::FutureExt::now_or_never(a.online.games(&a.env())).unwrap_or_default();
        a.online.page_reloaded();
        b.online.leave(b.env(), &ib).await.unwrap();
        until("over, kept for the new page", 30_000, || {
            listed().iter().any(|g| g.id == ia && g.over)
        })
        .await;
        a.resume(&ia).await.unwrap();
        assert_eq!(ended_of(&a.events_of(&ia)), Some(OnlineEnd::FriendLeft));
        assert!(
            !listed().iter().any(|g| g.id == ia),
            "taken once, then forgotten"
        );
    })
    .await;
}

/// #75: a reload while a code waits gives the code up, as closing the dialog
/// and an app restart do: no page would show it any more, so a friend who
/// enters it must not start a game that plays with nothing on screen.
#[tokio::test(start_paused = true)]
async fn a_reload_gives_up_a_code_that_waits() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let id = a.create(setup()).await.unwrap();
        let code = code_shown(&a, &id).await;
        let listed =
            || futures_util::FutureExt::now_or_never(a.online.games(&a.env())).unwrap_or_default();
        a.online.page_reloaded();
        until("given up", 30_000, || !listed().iter().any(|g| g.id == id)).await;
        // The friend enters it: no game starts on either side.
        if let Ok(joined) = b.join(code).await {
            b.wait_game(&joined, "the end of the join", 30_000, |e| {
                ended_of(e).is_some()
            })
            .await;
            assert!(
                !b.events_of(&joined)
                    .iter()
                    .any(|e| matches!(e, OnlineEvent::Started { .. })),
                "no game started"
            );
        }
        assert!(listed().is_empty(), "nothing runs on A");
    })
    .await;
}

/// Review 2, item 1: a game that ends while no window has it waits for the
/// window with what its file held (the window needs it to show the game and
/// save its result to Games) and holds none of the ten places meanwhile;
/// the window takes its end, and then it is forgotten. One this app left
/// itself (a game kept on disk that no window had) is forgotten at once.
#[tokio::test(start_paused = true)]
async fn a_game_over_unseen_waits_with_its_summary_and_holds_no_place() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let pairs = games(&a, &b, 2).await;
        // New ids and codes after the restart (seeded apart from the first copy's).
        let a = a.restarted(seeded_config(5)).await;
        a.online.load(&a.env()).await;
        let rooms = rooms_of_a(&relay);
        let listed =
            || futures_util::FutureExt::now_or_never(a.online.games(&a.env())).unwrap_or_default();
        for room in &rooms {
            until("back", 30_000, || relay.live(0, room) == 1).await;
        }
        // The friend leaves game 1: it ends while no window has it.
        b.online.leave(b.env(), &pairs[0].1).await.unwrap();
        until("over", 30_000, || {
            listed().iter().any(|g| g.id == pairs[0].0 && g.over)
        })
        .await;
        let over = listed().into_iter().find(|g| g.id == pairs[0].0).unwrap();
        assert!(over.saved.is_some(), "what its file held, for the window");
        // Game 2 is kept (the relay failed its line three times), then left here.
        for _ in 0..3 {
            until("connected", 30_000, || relay.live(0, &rooms[1]) == 1).await;
            relay.close_app(0, &rooms[1], 4500);
        }
        until("kept", 30_000, || {
            listed().iter().any(|g| g.id == pairs[1].0 && !g.running)
        })
        .await;
        a.online.leave(a.env(), &pairs[1].0).await.unwrap();
        until("forgotten", 30_000, || {
            !listed().iter().any(|g| g.id == pairs[1].0)
        })
        .await;
        // The game over holds no place: ten new codes fit, an eleventh does not.
        for _ in 0..MAX_GAMES {
            a.create(setup()).await.unwrap();
        }
        assert_eq!(a.create(setup()).await.unwrap_err(), TOO_MANY);
        // The window takes its end; then it is forgotten.
        a.resume(&pairs[0].0).await.unwrap();
        assert_eq!(
            ended_of(&a.events_of(&pairs[0].0)),
            Some(OnlineEnd::FriendLeft)
        );
        assert!(!listed().iter().any(|g| g.id == pairs[0].0));
    })
    .await;
}

/// Review 2, item 2: a rename that finds the game's command queue full is
/// refused as busy (the window can try again) and changes nothing. Before,
/// it answered Ok while the task never got the name: the list showed the
/// new name, the file kept the old one, and later saves wrote it back.
#[tokio::test(start_paused = true)]
async fn a_rename_that_finds_the_queue_full_is_busy_and_changes_nothing() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let (ia, _) = start_game(&a, &b).await;
        let name_now = || {
            futures_util::FutureExt::now_or_never(a.online.games(&a.env())).unwrap()[0]
                .name
                .clone()
        };
        let before = name_now();
        // In one go, before the task takes any: the queue is full.
        let fills =
            futures_util::future::join_all((0..COMMAND_QUEUE).map(|_| a.online.test_log(&ia)));
        let (_, renamed) = tokio::join!(fills, a.online.rename(a.env(), &ia, Some("Club night")));
        assert_eq!(renamed, Err(BUSY.to_owned()));
        assert_eq!(name_now(), before);
        // With room in the queue it goes through, into the file too.
        a.online
            .rename(a.env(), &ia, Some("Club night"))
            .await
            .unwrap();
        assert_eq!(name_now(), "Club night");
        let file = saved::load_game(a.dir.path(), &ia).unwrap().unwrap();
        assert_eq!(file.name.as_deref(), Some("Club night"));
    })
    .await;
}

/// B2: leaving a game whose line is away keeps trying until the leave's
/// deadline (15 s while away): the first attempt fails, the second opens,
/// and the friend is told. Before, the leave ended at the first failed
/// attempt and the friend was never told.
#[tokio::test(start_paused = true)]
async fn a_leave_whose_first_attempt_fails_tries_again_and_tells_the_friend() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let (ia, ib) = kept_game(&relay, &a, &b).await;
        let room = rooms_of_a(&relay).last().unwrap().clone();
        relay.fault(&room, |f| f.refuse.push_back(1006));
        a.online.leave(a.env(), &ia).await.unwrap();
        until("the friend told", 30_000, || {
            ended_of(&b.events_of(&ib)) == Some(OnlineEnd::FriendLeft)
        })
        .await;
        until("left, file and all", 30_000, || {
            futures_util::FutureExt::now_or_never(a.online.games(&a.env()))
                .is_some_and(|g| g.is_empty())
                && !saved::game_path(a.dir.path(), &ia).exists()
        })
        .await;
    })
    .await;
}

/// #150: Leave is pressed while the line is away, and the app closes before
/// the friend is told. The next start tells the friend and shows the game to
/// no window, which would save it to Games again (it may have been deleted
/// there since). A page loaded again meanwhile is not shown it either.
#[tokio::test(start_paused = true)]
async fn a_game_left_before_a_restart_is_shown_to_no_window_while_its_friend_is_told() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let (ia, ib) = start_game(&a, &b).await;
        let room = rooms_of_a(&relay).last().unwrap().clone();
        // The window shows the games of the list that have something saved.
        let shown = async |app: &App| {
            let listed = app.online.games(&app.env()).await;
            listed.iter().filter(|g| g.saved.is_some()).count()
        };
        assert_eq!(shown(&a).await, 1);
        relay.fault(&room, |f| f.refuse_all = Some(1006));
        relay.cut_room(0, &room);
        tokio::time::sleep(Duration::from_millis(100)).await;
        a.online.leave(a.env(), &ia).await.unwrap();
        a.online.page_reloaded();
        assert_eq!(shown(&a).await, 0, "after a reload");
        assert_eq!(ended_of(&b.events_of(&ib)), None, "not told yet");
        let a = a.restarted(seeded_config(5)).await;
        assert!(saved::game_path(a.dir.path(), &ia).exists());
        relay.fault(&room, |f| f.refuse_all = None);
        let told = || ended_of(&b.events_of(&ib)) == Some(OnlineEnd::FriendLeft);
        for _ in 0..3_000 {
            assert_eq!(shown(&a).await, 0, "after a restart");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(told(), "the friend is told");
        assert!(!saved::game_path(a.dir.path(), &ia).exists());
    })
    .await;
}

/// The look for saved games and the app-wide lock are each taken once, and
/// a refusal (another copy of the app held online play) is tried again at
/// the next use: once the first copy has closed, the second finds the game.
#[tokio::test(start_paused = true)]
async fn a_second_copy_looks_again_once_the_first_has_closed() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let (ia, _) = start_game(&a, &b).await;
        let copy = Online::with_config(seeded_config(3));
        assert!(copy.games(&a.env()).await.is_empty());
        assert_eq!(
            copy.resume(a.env(), a.sink(), &ia).await.unwrap_err(),
            OTHER_COPY
        );
        // The first copy closes (its folder stays).
        let a = a.restarted(seeded_config(0)).await;
        let listed = copy.games(&a.env()).await;
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, ia);
        assert!(listed[0].running);
    })
    .await;
}

// ---------------------------------------------------------------------------
// Names (message.rs, "Names"): the settings' name when each game's task
// starts, and a new one to every running game at once
// ---------------------------------------------------------------------------

/// The latest friend's name game `id`'s window was told (None: never).
fn friend_name_of(app: &App, id: &GameId) -> Option<Option<String>> {
    app.events_of(id).iter().rev().find_map(|e| match e {
        OnlineEvent::FriendName { name } => Some(name.clone()),
        _ => None,
    })
}

#[tokio::test(start_paused = true)]
async fn every_game_sends_the_name_in_the_settings_and_a_new_name_reaches_every_running_game() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        *a.name.lock().unwrap() = Some("Asha".into());
        let pairs = games(&a, &b, 2).await;
        let asha = Some(Some("Asha".to_owned()));
        for (_, on_b) in &pairs {
            until("B told A's name", 10_000, || {
                friend_name_of(&b, on_b) == asha
            })
            .await;
        }
        // B's settings hold no name: A's windows are never told one.
        for (on_a, _) in &pairs {
            assert_eq!(friend_name_of(&a, on_a), None);
        }
        a.online.my_name(Some("Asha Rao".into()));
        let rao = Some(Some("Asha Rao".to_owned()));
        for (_, on_b) in &pairs {
            until("B told A's new name", 10_000, || {
                friend_name_of(&b, on_b) == rao
            })
            .await;
        }
        a.online.my_name(None);
        for (_, on_b) in &pairs {
            until("B told A has no name", 10_000, || {
                friend_name_of(&b, on_b) == Some(None)
            })
            .await;
        }
    })
    .await;
}

/// #47: a name changed in the instant a game's command queue is full reaches
/// that friend too. Before, the full queue made the game miss it for good.
#[tokio::test(start_paused = true)]
async fn a_new_name_reaches_a_game_whose_queue_is_full() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let (ia, ib) = start_game(&a, &b).await;
        // In one go, before the task takes any: the queue is full.
        let fills =
            futures_util::future::join_all((0..COMMAND_QUEUE).map(|_| a.online.test_log(&ia)));
        tokio::join!(fills, async { a.online.my_name(Some("Asha".into())) });
        until("B told A's new name", 10_000, || {
            friend_name_of(&b, &ib) == Some(Some("Asha".to_owned()))
        })
        .await;
    })
    .await;
}

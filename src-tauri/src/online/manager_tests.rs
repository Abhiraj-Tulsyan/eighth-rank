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
    let (mover, id) = if ply % 2 == 0 { (a, &ids.0) } else { (b, &ids.1) };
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
        // A finished game whose room is still open counts as well.
        a.online.send(&pairs[0].0, OnlineMessage::Resign).await.unwrap();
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
            a.online.chat(&unknown, ChatAction::Invite).await.unwrap_err(),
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
            e.iter().any(|e| matches!(e, OnlineEvent::Invitation { .. }))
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
            e.iter().any(|e| matches!(e, OnlineEvent::Invitation { .. }))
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
    for bad in ["a\nb", "tab\there", "bell\u{7}", "\u{202e}evil", "zero\u{200b}width", "\u{2066}x"] {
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
            e.iter().any(|e| matches!(e, OnlineEvent::Invitation { .. }))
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
        assert!(a.online.rename(a.env(), &mine, Some(&"y".repeat(41))).await.is_err());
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
        assert!(!diag.contains("Tuesday") && !diag.contains("Mira"), "{diag}");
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
            until("each move", 10_000, || moves_of(&log_of(&b, &ids.1, 1)) == [UCI[i]]).await;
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
        until("four resumes", 30_000, || relay.opened_by(0).len() >= opened_before + 4).await;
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

#[tokio::test(start_paused = true)]
async fn a_game_left_by_0_7_0_moves_into_the_games_folder_and_goes_on() {
    within("the test", 600_000, async {
        let relay = MemoryRelay::new();
        let (a, b) = apps(&relay);
        let ids = start_game(&a, &b).await;
        play(&a, &b, &ids, 0, "c2c4").await;
        until("the move", 10_000, || moves_of(&log_of(&b, &ids.1, 1)) == ["c2c4"]).await;
        tokio::time::sleep(Duration::from_millis(500)).await;
        // A was 0.7.0: its one file is online-session.json (made here from
        // A's game, then A's own folder is taken away).
        let a = a.restarted(seeded_config(0)).await;
        let file = crate::online::saved::load_game(a.dir.path(), &ids.0)
            .unwrap()
            .unwrap();
        crate::online::saved::save_legacy(a.dir.path(), &file.session).unwrap();
        std::fs::remove_dir_all(crate::online::saved::games_dir(a.dir.path())).unwrap();
        // 0.8.0 starts on that folder.
        let listed = a.online.games(&a.env()).await;
        assert_eq!(listed.len(), 1);
        let moved = crate::online::saved::legacy_id(&file.session);
        assert_eq!(listed[0].id, moved);
        assert!(listed[0].running, "it reconnects by itself");
        assert!(!crate::online::saved::legacy_path(a.dir.path()).exists());
        assert!(crate::online::saved::game_path(a.dir.path(), &moved).exists());
        a.resume(&moved).await.unwrap();
        b.online.send(&ids.1, mv(1, "e7e5")).await.unwrap();
        until("the friend's move after the move", 10_000, || {
            moves_of(&log_of(&a, &moved, 1)) == ["c2c4", "e7e5"]
        })
        .await;
        a.online.send(&moved, mv(2, "g1f3")).await.unwrap();
        until("and ours", 10_000, || {
            moves_of(&log_of(&b, &ids.1, 1)) == ["c2c4", "e7e5", "g1f3"]
        })
        .await;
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
        // It still plays.
        play(&a, &b, g2, 1, "e7e5").await;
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
        until("restarted, not stopped", 30_000, || lives(&a, &ids.0).contains(&5)).await;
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
        until("the move", 10_000, || moves_of(&log_of(&b, &g2.1, 1)) == ["e2e4"]).await;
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
        until("game 1 plays", 10_000, || moves_of(&log_of(&b, &g1.1, 1)) == ["c2c4"]).await;
    })
    .await;
}

fn moves_of_saved(file: &crate::online::saved::GameFile) -> usize {
    file.session.logs.iter().map(|l| l.own.len() + l.peer.len()).sum()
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
                }) as std::pin::Pin<Box<dyn std::future::Future<Output = _>>>);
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
            let mut seqs: Vec<u64> = sent.iter().filter(|(x, _)| *x == g).map(|(_, s)| *s).collect();
            seqs.sort_unstable();
            seqs.dedup();
            assert_eq!(seqs.len(), 8, "game {g}: each message its own number");
        }
        for ids in &pairs[..2] {
            until("all eight", 10_000, || moves_of(&log_of(&b, &ids.1, 1)).len() == 8).await;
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
async fn a_full_queue_answers_busy_for_that_game_only() {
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
        let pairs = games(&a, &b, 2).await;
        // Game 1's task is held in a slow save; its queue fills up behind it.
        disk.slow
            .lock()
            .unwrap()
            .insert(pairs[0].0.clone(), Duration::from_millis(1_500));
        let busy = std::sync::atomic::AtomicUsize::new(0);
        let mut pending = Vec::new();
        for i in 0..(COMMAND_QUEUE as u32 + 8) {
            let online = &a.online;
            let id = pairs[0].0.clone();
            pending.push(async move { online.send(&id, mv(i * 2, "a2a3")).await });
        }
        let game2 = async {
            // Meanwhile game 2 answers at once.
            tokio::task::yield_now().await;
            a.online.send(&pairs[1].0, mv(0, "h2h4")).await
        };
        let (results, other) = tokio::join!(futures_util::future::join_all(pending), game2);
        assert!(other.is_ok(), "{other:?}");
        for r in &results {
            if r.as_ref().is_err_and(|e| e == BUSY) {
                busy.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
        }
        assert!(busy.load(std::sync::atomic::Ordering::SeqCst) >= 1, "{results:?}");
        disk.slow.lock().unwrap().clear();
        until("game 2's move", 10_000, || moves_of(&log_of(&b, &pairs[1].1, 1)) == ["h2h4"]).await;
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
        // Leaving is best effort (up to 3 s for the friend's acknowledgement):
        // the line is down, so A is out at once and B only sees A away.
        until("left", 30_000, || ended_of(&a.events_of(&pairs[2].0)) == Some(OnlineEnd::Left)).await;
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(ended_of(&b.events_of(&pairs[2].1)), None);
        assert!(!crate::online::saved::game_path(a.dir.path(), &pairs[2].0).exists());
        for ids in &pairs[..2] {
            assert_eq!(ended_of(&a.events_of(&ids.0)), None);
            play(&a, &b, ids, 0, "g2g3").await;
            until("the others play", 10_000, || moves_of(&log_of(&b, &ids.1, 1)) == ["g2g3"]).await;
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
        until("the code given up", 10_000, || ended_of(&a.events_of(&gone)).is_some()).await;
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
        let listed: Vec<GameId> = a.online.games(&a.env()).await.into_iter().map(|g| g.id).collect();
        assert_eq!(listed, vec![pairs[0].0.clone(), pairs[1].0.clone(), made]);
    })
    .await;
}

/// The manager's map lock is never held across an `.await`: while one
/// game's task waits on its disk, the map is free, and every other call
/// (the list, another game's commands) answers at once. Real time, one
/// thread: a lock held across the wait, or a save on the runtime's
/// thread, would hold everything for 1.5 s.
#[tokio::test]
async fn the_map_is_free_while_a_game_waits_on_its_disk() {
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
        disk.slow
            .lock()
            .unwrap()
            .insert(pairs[0].0.clone(), Duration::from_millis(1_500));
        let slow = a.online.send(&pairs[0].0, mv(0, "e2e4"));
        let probe = async {
            tokio::time::sleep(Duration::from_millis(100)).await;
            let started = std::time::Instant::now();
            let mut free = 0;
            for _ in 0..20 {
                if a.online.map_lock_is_free() {
                    free += 1;
                }
                assert_eq!(a.online.games(&a.env()).await.len(), 2);
                a.online.send(&pairs[1].0, mv(0, "d2d4")).await.ok();
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            (started.elapsed(), free)
        };
        let (done, (took, free)) = tokio::join!(slow, probe);
        done.unwrap();
        assert!(took < Duration::from_millis(900), "the others waited {took:?}");
        assert!(free >= 15, "the map was held {} times in 20", 20 - free);
        assert!(disk.saves.lock().unwrap()[&pairs[0].0] >= 1);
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
        wait_chat(&b, &g1.1, "invited in game 1", |c| c.phase == ChatPhase::Invited).await;
        b.online.chat(&g1.1, ChatAction::Accept).await.unwrap();
        wait_chat(&a, &g1.0, "open in game 1", |c| c.phase == ChatPhase::Open).await;
        a.online.send(&g1.0, chat("only for board one")).await.unwrap();
        until("the line", 10_000, || chats_of(&log_of(&b, &g1.1, 1)).len() == 1).await;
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
        wait_chat(&b, &g1.1, "B invited in 1", |c| c.phase == ChatPhase::Invited).await;
        wait_chat(&a, &g1.0, "A inviting in 1", |c| c.phase == ChatPhase::Inviting).await;
        wait_chat(&a, &g2.0, "A invited in 2", |c| c.phase == ChatPhase::Invited).await;
        wait_chat(&b, &g2.1, "B inviting in 2", |c| c.phase == ChatPhase::Inviting).await;
        wait_chat(&a, &g3.0, "open in 3", |c| c.phase == ChatPhase::Open).await;
        wait_chat(&b, &g3.1, "open in 3", |c| c.phase == ChatPhase::Open).await;
        // Answers go to their own game: B accepts 1, A declines 2.
        b.online.chat(&g1.1, ChatAction::Accept).await.unwrap();
        a.online.chat(&g2.0, ChatAction::Decline).await.unwrap();
        wait_chat(&a, &g1.0, "open in 1", |c| c.phase == ChatPhase::Open).await;
        wait_chat(&b, &g2.1, "declined in 2", |c| c.phase == ChatPhase::Idle).await;
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(chat_view(&a.events_of(&g3.0)).unwrap().phase, ChatPhase::Open);
        assert_eq!(chat_view(&a.events_of(&g2.0)).unwrap().phase, ChatPhase::Idle);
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
        assert_eq!(chat_view(&b.events_of(&g2.1)).unwrap().phase, ChatPhase::Invited);
        b.online.chat(&g2.1, ChatAction::Accept).await.unwrap();
        wait_chat(&a, &g2.0, "open in 2", |c| c.phase == ChatPhase::Open).await;
        a.online.send(&g2.0, chat("board two")).await.unwrap();
        until("the line in 2", 10_000, || chats_of(&log_of(&b, &g2.1, 1)).len() == 1).await;
        assert_eq!(chat_view(&a.events_of(&g1.0)).unwrap().phase, ChatPhase::Idle);
        assert!(a.online.send(&g1.0, chat("not here")).await.is_err());
    })
    .await;
}

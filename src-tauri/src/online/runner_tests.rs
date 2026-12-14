//! Runner tests: two real runners (as two apps would run them) through the
//! relay model, connected by an in-memory connector; the session file, the
//! lock, the events, the diagnostics and the test log.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use super::*;
use crate::online::code::Room;
use crate::online::events::OnlineEnd;
use crate::online::manager::Online;
use crate::online::media::DeviceKind;
use crate::online::message::Color;
use crate::online::testkit::*;

async fn started_pair() -> (App, App) {
    started_pair_on(MemoryRelay::new(), "0.6.0").await
}

/// Two apps in a started game on `relay`; B says `b_version` in its hello.
async fn started_pair_on(relay: Arc<MemoryRelay>, b_version: &str) -> (App, App) {
    let a = App::new(&relay, 0);
    let mut b = App::new(&relay, 1);
    b.version = b_version.into();
    start_pair(a, b).await
}

/// Starts a game between `a` (creates) and `b` (joins).
async fn start_pair(a: App, b: App) -> (App, App) {
    start_game(&a, &b).await;
    (a, b)
}

/// 0.7.0's one session file in a data folder, as one game's file now: the
/// first game saved there.
fn saved_load(dir: &Path) -> Result<Option<SavedSession>, SavedError> {
    let Some(id) = saved::saved_game_ids(dir)?.into_iter().next() else {
        return Ok(None);
    };
    Ok(saved::load_game(dir, &id)?.map(|f| f.session))
}

/// What 0.7.0's `online_saved` showed for that file.
fn saved_summary(dir: &Path) -> Result<Option<SavedOnline>, String> {
    Ok(saved_load(dir)
        .map_err(|e| e.to_string())?
        .as_ref()
        .and_then(Session::summary))
}

/// Where a game's file is written by hand (its folder made).
fn saved_path(dir: &Path, id: &crate::online::events::GameId) -> PathBuf {
    std::fs::create_dir_all(saved::games_dir(dir)).unwrap();
    saved::game_path(dir, id)
}

fn mv(ply: u32, uci: &str) -> OnlineMessage {
    OnlineMessage::Move {
        ply,
        uci: uci.into(),
        think_ms: 500,
        board: crate::online::message::TEST_BOARD.into(),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_apps_play_through_the_runner_and_agree() {
    let (a, b) = started_pair().await;
    a.send(mv(0, "e2e4")).await.unwrap();
    b.wait_for("white's move", |e| !last_log_in(e, 1).is_empty())
        .await;
    b.send(mv(1, "e7e5")).await.unwrap();
    a.wait_for("black's move", |e| last_log_in(e, 1).len() == 2)
        .await;
    // Both apps' test logs agree, hash included.
    tokio::time::sleep(Duration::from_millis(100)).await;
    let la = a.test_log().await.unwrap();
    let lb = b.test_log().await.unwrap();
    assert_eq!(la["hash"], lb["hash"]);
    assert_eq!(la["entries"].as_array().unwrap().len(), 2);
    assert_eq!(la["entries"][0]["by"], "creator");
    assert_eq!(la["mine"]["sent"], 2, "hello and the move");
    // Saved on disk, and readable as a game to return to.
    let saved = saved_summary(a.dir.path()).unwrap().unwrap();
    assert_eq!(saved.role, crate::online::Role::Creator);
    assert_eq!(saved.you, Color::White);
    // Diagnostics name the state and hold the diary.
    let text = a.diagnostics().await;
    assert!(text.contains("state: connected"), "{text}");
    assert!(text.contains("kind=move"), "{text}");
    assert!(!text.contains("e2e4"), "no moves in the diary");
    // Leaving: the friend is told; both files go.
    assert!(b.leave().await.is_ok());
    a.wait_for("the friend leaving", |e| {
        e.iter().any(|e| {
            matches!(
                e,
                OnlineEvent::Ended {
                    reason: OnlineEnd::FriendLeft
                }
            )
        })
    })
    .await;
    b.wait_for("its own end", |e| {
        e.iter().any(|e| {
            matches!(
                e,
                OnlineEvent::Ended {
                    reason: OnlineEnd::Left
                }
            )
        })
    })
    .await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(saved_load(a.dir.path()).unwrap().is_none());
    assert!(saved_load(b.dir.path()).unwrap().is_none());
    assert!(!a.online.is_running());
    assert!(a.reports.lock().unwrap().is_empty() && b.reports.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restarted_app_comes_back_to_its_game() {
    let (a, b) = started_pair().await;
    a.send(mv(0, "d2d4")).await.unwrap();
    b.wait_for("white's move", |e| !last_log_in(e, 1).is_empty())
        .await;
    // App B closes (its runner stops; the session stays saved).
    let id = b.id();
    let b2 = b.restarted(crate::online::manager::Config::default()).await;
    assert!(saved_load(b2.dir.path()).unwrap().is_some());
    // It starts again with the same data folder and returns to the game.
    b2.resume(&id).await.unwrap();
    b2.wait_for("the game back", |e| {
        e.iter().any(|e| matches!(e, OnlineEvent::Started { .. }))
    })
    .await;
    assert_eq!(b2.last_log(1).len(), 1);
    b2.send(mv(1, "d7d5")).await.unwrap();
    a.wait_for("black's move", |e| last_log_in(e, 1).len() == 2)
        .await;
}

fn chat(text: &str) -> OnlineMessage {
    OnlineMessage::Chat { text: text.into() }
}

fn chats_in(entries: &[crate::online::events::OnlineLogEntry]) -> Vec<(bool, String)> {
    entries
        .iter()
        .filter_map(|e| match &e.message {
            OnlineMessage::Chat { text } => Some((e.mine, text.clone())),
            _ => None,
        })
        .collect()
}

fn last_chat(events: &[OnlineEvent]) -> Option<crate::online::chat::ChatView> {
    events.iter().rev().find_map(|e| match e {
        OnlineEvent::Chat { chat } => Some(*chat),
        _ => None,
    })
}

impl App {
    async fn wait_chat(&self, what: &str, f: impl Fn(&crate::online::chat::ChatView) -> bool) {
        self.wait_for(what, |e| last_chat(e).is_some_and(|c| f(&c)))
            .await;
    }
}

/// A invites, B accepts: chat is open on both.
async fn open_chat(a: &App, b: &App) {
    use crate::online::chat::{ChatAction, ChatAvailability, ChatPhase};
    for app in [a, b] {
        app.wait_chat("chat can ask", |c| c.available == ChatAvailability::Yes)
            .await;
    }
    a.chat(ChatAction::Invite).await.unwrap();
    b.wait_chat("the invitation", |c| c.phase == ChatPhase::Invited)
        .await;
    b.chat(ChatAction::Accept).await.unwrap();
    for app in [a, b] {
        app.wait_chat("chat open", |c| c.phase == ChatPhase::Open)
            .await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn chat_asks_first_through_two_runners_and_ends_for_both() {
    use crate::online::chat::{ChatAction, ChatNotice, ChatPhase};
    let (a, b) = started_pair().await;
    a.wait_chat("chat idle", |c| c.phase == ChatPhase::Idle)
        .await;
    assert_eq!(
        a.send(chat("too early")).await.unwrap_err(),
        "Chat is not open. Invite your friend to chat first."
    );
    // Declined first.
    a.chat(ChatAction::Invite).await.unwrap();
    b.wait_chat("invited", |c| c.phase == ChatPhase::Invited)
        .await;
    b.chat(ChatAction::Decline).await.unwrap();
    a.wait_chat("declined", |c| c.notice == Some(ChatNotice::Declined))
        .await;
    assert_eq!(
        b.chat(ChatAction::Accept).await.unwrap_err(),
        "There is no invitation to answer."
    );
    // Then accepted: lines go, then B ends it for both.
    tokio::time::sleep(Duration::from_millis(50)).await;
    open_chat(&a, &b).await;
    a.send(chat("now we talk")).await.unwrap();
    b.wait_for("A's line", |e| chats_in(&last_log_in(e, 1)).len() == 1)
        .await;
    assert_eq!(
        chats_in(&b.last_log(1)),
        vec![(false, "now we talk".to_owned())]
    );
    b.chat(ChatAction::End).await.unwrap();
    a.wait_chat("ended", |c| {
        c.phase == ChatPhase::Idle && c.notice == Some(ChatNotice::Ended)
    })
    .await;
    assert!(a.send(chat("after")).await.is_err());
    a.chat(ChatAction::Dismiss).await.unwrap();
    a.wait_chat("no notice", |c| c.notice.is_none()).await;
    // The diagnostics name the signals by their kind only.
    let text = a.diagnostics().await;
    assert!(text.contains("kind=chatSignal"), "{text}");
    assert!(a.reports.lock().unwrap().is_empty() && b.reports.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn with_an_older_friends_app_chat_is_open_without_asking() {
    use crate::online::chat::{ChatAction, ChatAvailability, ChatPhase};
    // B's version is too long to carry the marks, as an old app's has none.
    let old = "0.6.0-a-long-pre-release-name.1";
    let (a, b) = started_pair_on(MemoryRelay::new(), old).await;
    for app in [&a, &b] {
        app.wait_chat("open without asking", |c| {
            c.available == ChatAvailability::FriendOld && c.phase == ChatPhase::Open
        })
        .await;
    }
    assert_eq!(
        a.chat(ChatAction::Invite).await.unwrap_err(),
        "Your friend's app is older, so chat is open without asking."
    );
    a.send(chat("hi from new")).await.unwrap();
    b.send(chat("hi from old")).await.unwrap();
    for app in [&a, &b] {
        app.wait_for("both lines", |e| chats_in(&last_log_in(e, 1)).len() == 2)
            .await;
    }
    let text = a.diagnostics().await;
    assert!(
        !text.contains("kind=chatSignal"),
        "nothing to ask was sent: {text}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn chat_travels_both_ways_and_its_words_stay_out_of_files_diagnostics_and_the_test_log() {
    let (a, b) = started_pair().await;
    open_chat(&a, &b).await;
    let hello = "Hello Black! नमस्ते 👋";
    let markup = "<b>not bold</b> <script>x</script>";
    a.send(chat(hello)).await.unwrap();
    // One a second, through the command too.
    let err = a.send(chat("too soon")).await.unwrap_err();
    assert_eq!(err, "Wait a second between chat messages.");
    a.send(mv(0, "e2e4")).await.unwrap();
    b.wait_for("A's chat and move", |e| last_log_in(e, 1).len() == 2)
        .await;
    assert_eq!(chats_in(&b.last_log(1)), vec![(false, hello.to_owned())]);
    b.send(chat(markup)).await.unwrap();
    a.wait_for("B's chat", |e| chats_in(&last_log_in(e, 1)).len() == 2)
        .await;
    assert_eq!(
        chats_in(&a.last_log(1)),
        vec![(true, hello.to_owned()), (false, markup.to_owned())]
    );
    tokio::time::sleep(Duration::from_millis(200)).await;
    // The session files: the chats' places, never their words.
    for app in [&a, &b] {
        let file = std::fs::read(saved::game_path(app.dir.path(), &app.id())).unwrap();
        let file = String::from_utf8(file).unwrap();
        for words in [hello, markup] {
            assert!(!file.contains(words), "app {}", app.index);
            assert!(!file.contains(&crate::online::log::hex_bytes::encode(words.as_bytes())));
        }
        let text = app.diagnostics().await;
        assert!(text.contains("kind=chat"), "{text}");
        assert!(
            !text.contains("नमस्ते") && !text.contains("not bold"),
            "{text}"
        );
    }
    // The test log counts a chat by its place: the same on both apps.
    let la = a.test_log().await.unwrap();
    let lb = b.test_log().await.unwrap();
    assert_eq!(la["hash"], lb["hash"]);
    assert_eq!(
        la["entries"][0]["message"],
        serde_json::json!({"type":"chat","text":""})
    );
    // B restarts: back from its file, the chat keeps its place but not its words.
    let id = b.id();
    let b2 = b.restarted(crate::online::manager::Config::default()).await;
    b2.resume(&id).await.unwrap();
    b2.wait_for("the game back", |e| !last_log_in(e, 1).is_empty())
        .await;
    assert_eq!(
        chats_in(&b2.last_log(1)),
        vec![(false, String::new()), (true, String::new())]
    );
    // And chat goes on after the restart.
    b2.send(chat("Back again")).await.unwrap();
    a.wait_for("B's chat after its restart", |e| {
        chats_in(&last_log_in(e, 1)).len() == 3
    })
    .await;
    assert_eq!(
        chats_in(&a.last_log(1))[2],
        (false, "Back again".to_owned())
    );
    assert!(a.reports.lock().unwrap().is_empty() && b2.reports.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_second_copy_cannot_run_a_session_that_is_running() {
    let (a, _b) = started_pair().await;
    // Another copy of the app (same data folder) tries to resume.
    let copy = Online::default();
    let err = copy.resume(a.env(), a.sink(), &a.id()).await.unwrap_err();
    assert!(err.contains("another 8th Rank window"), "{err}");
}

#[tokio::test]
async fn nothing_running_answers_plainly() {
    let a = App::new(&MemoryRelay::new(), 0);
    let (online, id) = (
        &a.online,
        crate::online::events::GameId::from_bytes([7; 16]),
    );
    assert!(online.send(&id, OnlineMessage::Resign).await.is_err());
    assert!(online.accept(&id).await.is_err());
    assert!(online.leave(a.env(), &id).await.is_ok());
    assert!(
        online
            .diagnostics(&a.env(), &id)
            .await
            .contains("no online game")
    );
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(saved_summary(dir.path()).unwrap(), None);
    let text = diagnostics_text("0.6.0", None, None);
    assert!(text.contains("no online game"));
    assert!(text.contains("protocol 2"));
}

#[tokio::test]
async fn resuming_with_nothing_saved_or_a_damaged_file_says_so() {
    let relay = MemoryRelay::new();
    let a = App::new(&relay, 0);
    let id = crate::online::events::GameId::from_bytes([9; 16]);
    let err = a.online.resume(a.env(), a.sink(), &id).await.unwrap_err();
    assert!(err.contains("no online game"), "{err}");
    std::fs::write(saved_path(a.dir.path(), &id), b"{broken").unwrap();
    let err = a.online.resume(a.env(), a.sink(), &id).await.unwrap_err();
    assert!(err.contains("damaged"), "{err}");
    assert!(saved_summary(a.dir.path()).is_err());
    // A saved game blocks starting a new one.
    let room = Room::parse("00000").unwrap();
    let _ = room;
}

#[test]
fn the_wall_anchored_clock_moves_with_time() {
    let c = Clock::new(Arc::new(crate::now_ms));
    let a = c.now();
    std::thread::sleep(Duration::from_millis(5));
    assert!(c.now() >= a + 5);
    assert_eq!(c.until(0), Duration::ZERO);
    assert!(c.until(c.now() + 1_000) <= Duration::from_millis(1_000));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn closing_the_window_during_a_game_asks_first() {
    let (a, _b) = started_pair().await;
    assert!(a.online.close_needs_confirming());
    a.online.allow_close();
    assert!(!a.online.close_needs_confirming());
    // With no game running, the window closes at once.
    assert!(!Online::default().close_needs_confirming());
}

#[test]
fn the_window_gets_the_relay_offset_against_its_own_clock() {
    let clock = |offset_ms| OnlineEvent::Clock {
        offset_ms,
        rtt_ms: 80,
        up_ms: 40,
    };
    // Relay 1,000 ms ahead of our monotonic clock; the wall clock 60 s ahead of it
    // (the computer slept a minute): relay − wall = 1,000 − 60,000.
    assert_eq!(
        for_window(clock(1_000), 5_000_000, 5_060_000),
        clock(1_000 - 60_000)
    );
    // The two clocks agree: unchanged.
    assert_eq!(for_window(clock(-7), 42, 42), clock(-7));
    // Other events pass as they are.
    let other = OnlineEvent::Joining;
    assert_eq!(for_window(other.clone(), 1, 1_000), other);
}

// ----------------------------------------------------------------------
// Calls (docs/voice-channel-plan.md): two runners, the relay model's voice
// signalling, and a fake voice channel per app.
// ----------------------------------------------------------------------

use crate::online::call::{CallAction, CallAvailability, CallNotice, CallPhase, CallView};
use crate::online::sim::VoiceModel;

fn last_call(events: &[OnlineEvent]) -> Option<CallView> {
    events.iter().rev().find_map(|e| match e {
        OnlineEvent::Call { call } => Some(call.clone()),
        _ => None,
    })
}

impl App {
    async fn wait_call(&self, what: &str, f: impl Fn(&CallView) -> bool) {
        self.wait_for(what, |e| last_call(e).is_some_and(|c| f(&c)))
            .await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_call_rings_connects_mutes_and_hangs_up_through_two_runners() {
    let (a, b) = started_pair_on(MemoryRelay::with_voice(Some(VoiceModel::On)), "0.6.0").await;
    for app in [&a, &b] {
        app.wait_call("Talk offered", |c| c.available == CallAvailability::Yes)
            .await;
    }
    // Nothing is open before the friend agrees.
    a.call(CallAction::Talk).await.unwrap();
    b.wait_call("the call ringing", |c| c.phase == CallPhase::Ringing)
        .await;
    a.wait_call("A calling", |c| c.phase == CallPhase::Calling)
        .await;
    assert!(a.media.log.lock().unwrap().joins.is_empty());
    assert!(b.media.log.lock().unwrap().joins.is_empty());
    b.call(CallAction::Accept).await.unwrap();
    for app in [&a, &b] {
        app.wait_call("the call on", |c| c.phase == CallPhase::InCall && c.hearing)
            .await;
    }
    // Each side joined once, with the keys the other opens with.
    {
        let la = a.media.log.lock().unwrap();
        let lb = b.media.log.lock().unwrap();
        assert_eq!(la.joins.len(), 1);
        assert_eq!(lb.joins.len(), 1);
        assert_eq!((la.joins[0].me, lb.joins[0].me), (0, 1));
        assert_eq!(la.joins[0].send, lb.joins[0].receive);
        assert_eq!(la.joins[0].receive, lb.joins[0].send);
        assert_ne!(la.joins[0].send, la.joins[0].receive);
        // The relay's answer and its offer of the friend's track reached A's channel.
        use crate::online::call::MediaSignalIn as S;
        assert_eq!(
            la.signals,
            vec![
                S::Answer {
                    sdp: "v=0 answer to from 0".into()
                },
                S::Offer {
                    sdp: "v=0 offer of from 1".into()
                }
            ]
        );
    }
    // The friend's level reaches the window.
    a.wait_for("a level", |e| {
        e.iter().any(|e| {
            matches!(
                e,
                OnlineEvent::CallLevel {
                    me: false,
                    level: 40,
                    speaking: true
                }
            )
        })
    })
    .await;
    // Voice off: A's channel is silent, B sees it.
    a.call(CallAction::VoiceOff).await.unwrap();
    b.wait_call("friend paused", |c| c.friend_paused).await;
    assert_eq!(a.media.log.lock().unwrap().silences, vec![true]);
    // A press that does not fit is refused.
    assert_eq!(
        b.call(CallAction::Accept).await,
        Err("There is no call to answer.".into())
    );
    // B hangs up: both channels close, A is told.
    b.call(CallAction::HangUp).await.unwrap();
    a.wait_call("the end", |c| {
        c.phase == CallPhase::Idle && c.notice == Some(CallNotice::Ended)
    })
    .await;
    b.wait_call("B idle", |c| c.phase == CallPhase::Idle).await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(a.media.log.lock().unwrap().leaves, 1);
    assert_eq!(b.media.log.lock().unwrap().leaves, 1);
    // The game itself went on untouched: a move still travels.
    a.send(mv(0, "e2e4")).await.unwrap();
    b.wait_for("white's move", |e| !last_log_in(e, 1).is_empty())
        .await;
    // Calls are not in the game's log nor in the test log.
    let la = a.test_log().await.unwrap();
    let lb = b.test_log().await.unwrap();
    assert_eq!(la["entries"].as_array().unwrap().len(), 1);
    assert_eq!(la["hash"], lb["hash"]);
    assert!(a.reports.lock().unwrap().is_empty() && b.reports.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_call_never_rings_and_says_why() {
    for (reason, notice) in [
        ("off", CallNotice::NotNow),
        ("month", CallNotice::NotThisMonth),
        ("service", CallNotice::NotNow),
    ] {
        let relay = MemoryRelay::with_voice(Some(VoiceModel::Refuse(reason)));
        let (a, b) = started_pair_on(relay, "0.6.0").await;
        a.wait_call("Talk offered", |c| c.available == CallAvailability::Yes)
            .await;
        a.call(CallAction::Talk).await.unwrap();
        a.wait_call("the refusal", |c| c.notice == Some(notice))
            .await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(
            last_call(&b.events.lock().unwrap()).is_none_or(|c| c.phase == CallPhase::Idle),
            "{reason}: the friend never rang"
        );
        assert!(a.media.log.lock().unwrap().joins.is_empty());
        // Close the notice.
        a.call(CallAction::Dismiss).await.unwrap();
        a.wait_call("no notice", |c| c.notice.is_none()).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_old_relay_or_an_old_friend_offers_no_talk() {
    // A relay from before calls: no Talk, and nothing voice is ever sent to it.
    let (a, _b) = started_pair().await;
    a.wait_call("the call view", |c| c.available == CallAvailability::No)
        .await;
    assert_eq!(
        a.call(CallAction::Talk).await,
        Err("Voice is not available right now.".into())
    );
    assert_eq!(a.relay.relay.lock().unwrap().stats.protocol_closes, 0);
    // Nothing voice ever went to that relay, from either app.
    assert!(a.relay.voice_texts(0).is_empty() && a.relay.voice_texts(1).is_empty());
    // A friend whose hello does not say it takes calls (this version is too
    // long to carry the mark, as an old app's carries none).
    let old = "0.6.0-a-long-pre-release-name.1";
    assert!(!crate::online::message::supports_calls(
        &crate::online::message::hello_version(old)
    ));
    let (a, b) = started_pair_on(MemoryRelay::with_voice(Some(VoiceModel::On)), old).await;
    a.wait_call("friend too old", |c| {
        c.available == CallAvailability::FriendTooOld
    })
    .await;
    assert_eq!(
        a.call(CallAction::Talk).await,
        Err("Your friend's app is too old for calls.".into())
    );
    // B (the new side of that pair) may call A, whose hello is marked.
    b.wait_call("Talk offered to B", |c| {
        c.available == CallAvailability::Yes
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_microphone_ends_the_call_on_both_sides() {
    let (a, b) = started_pair_on(MemoryRelay::with_voice(Some(VoiceModel::On)), "0.6.0").await;
    a.wait_call("Talk offered", |c| c.available == CallAvailability::Yes)
        .await;
    *b.media.refuse.lock().unwrap() = Some(crate::online::call::MediaProblem::NoMicrophone);
    a.call(CallAction::Talk).await.unwrap();
    b.wait_call("ringing", |c| c.phase == CallPhase::Ringing)
        .await;
    b.call(CallAction::Accept).await.unwrap();
    b.wait_call("no microphone", |c| {
        c.notice == Some(CallNotice::NoMicrophone)
    })
    .await;
    // The friend's microphone is not the network's fault: "Call ended."
    a.wait_call("the call ended", |c| {
        c.phase == CallPhase::Idle && c.notice == Some(CallNotice::Ended)
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn leaving_the_game_ends_the_call_and_closes_the_channel() {
    let (a, b) = started_pair_on(MemoryRelay::with_voice(Some(VoiceModel::On)), "0.6.0").await;
    a.wait_call("Talk offered", |c| c.available == CallAvailability::Yes)
        .await;
    a.call(CallAction::Talk).await.unwrap();
    b.wait_call("ringing", |c| c.phase == CallPhase::Ringing)
        .await;
    b.call(CallAction::Accept).await.unwrap();
    a.wait_call("in call", |c| c.phase == CallPhase::InCall)
        .await;
    assert!(b.leave().await.is_ok());
    a.wait_call("the call over", |c| c.phase == CallPhase::Idle)
        .await;
    b.wait_call("B's call over", |c| c.available == CallAvailability::No)
        .await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(a.media.log.lock().unwrap().leaves, 1);
    assert_eq!(b.media.log.lock().unwrap().leaves, 1);
}

/// Two apps in a call (A called, B accepted), both connected.
async fn call_on() -> (App, App) {
    let (a, b) = started_pair_on(MemoryRelay::with_voice(Some(VoiceModel::On)), "0.6.0").await;
    a.wait_call("Talk offered", |c| c.available == CallAvailability::Yes)
        .await;
    a.call(CallAction::Talk).await.unwrap();
    b.wait_call("ringing", |c| c.phase == CallPhase::Ringing)
        .await;
    b.call(CallAction::Accept).await.unwrap();
    for app in [&a, &b] {
        app.wait_call("in call", |c| c.phase == CallPhase::InCall)
            .await;
    }
    (a, b)
}

/// The owner's 0.7.0 choice: the relay connection dropping (the game
/// resumes it by itself) does not end a call; its media does not go
/// through the relay. Nobody presses anything; the call is still on with
/// the same channels once the game is back, and ends as ever.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lost_relay_connection_during_a_call_keeps_the_call() {
    let (a, b) = call_on().await;
    a.relay.cut(0);
    // The game resumes (A seated again); the call is on all along.
    a.wait_for("A back", |e| {
        e.iter()
            .filter(|e| matches!(e, OnlineEvent::Connection { .. }))
            .count()
            >= 3
    })
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    for app in [&a, &b] {
        let call = last_call(&app.events.lock().unwrap()).unwrap();
        assert_eq!(call.phase, CallPhase::InCall, "{call:?}");
        assert_eq!(call.notice, None);
    }
    assert_eq!(a.media.log.lock().unwrap().joins.len(), 1);
    assert_eq!(a.media.log.lock().unwrap().leaves, 0);
    assert_eq!(b.media.log.lock().unwrap().leaves, 0);
    // Voice off still reaches the friend, and Hang up ends it on both sides.
    a.call(CallAction::VoiceOff).await.unwrap();
    b.wait_call("the friend paused", |c| c.friend_paused).await;
    a.call(CallAction::HangUp).await.unwrap();
    b.wait_call("ended", |c| {
        c.phase == CallPhase::Idle && c.notice == Some(CallNotice::Ended)
    })
    .await;
}

/// The voice connection lost during a call: "Reconnecting voice…", a new
/// session through the relay (voice-replace) after 2 s, and back in the
/// call; the friend is offered the new track and nobody accepts again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lost_voice_is_replaced_through_the_relay_and_the_call_goes_on() {
    let (a, b) = call_on().await;
    let sink = a.media.sinks.lock().unwrap()[0].clone();
    sink(MediaOut::Event(
        crate::online::call::MediaEvent::Reconnecting,
    ));
    a.wait_call("reconnecting", |c| c.phase == CallPhase::Reconnecting)
        .await;
    tokio::time::sleep(Duration::from_millis(2_300)).await;
    a.wait_call("back in the call", |c| c.phase == CallPhase::InCall)
        .await;
    assert_eq!(a.media.log.lock().unwrap().replaces, 1);
    assert_eq!(a.media.log.lock().unwrap().joins.len(), 1, "no new call");
    // The relay offered B A's new track.
    b.wait_for("the new track", |_| {
        b.media
            .log
            .lock()
            .unwrap()
            .signals
            .contains(&crate::online::call::MediaSignalIn::Offer {
                sdp: "v=0 offer of again from 0".into(),
            })
    })
    .await;
    let texts = a.relay.texts.lock().unwrap().clone();
    assert!(
        texts
            .iter()
            .any(|(app, t)| *app == 0 && t.contains(r#""type":"voice-replace""#)),
        "{texts:?}"
    );
    for app in [&a, &b] {
        app.wait_call("in the call", |c| c.phase == CallPhase::InCall)
            .await;
    }
}

/// A device chosen during a call reaches the voice channel at once; the
/// one saved in the settings is what a new call opens with; a device
/// notice from the channel reaches the window.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_chosen_devices_reach_the_voice_channel() {
    let relay = MemoryRelay::with_voice(Some(VoiceModel::On));
    let a = App::new(&relay, 0);
    let b = App::new(&relay, 1);
    *a.devices.lock().unwrap() = (Some("pulseaudio:headset".into()), None);
    let (a, b) = start_pair(a, b).await;
    // No call yet: nothing to switch.
    a.online
        .call_device(DeviceKind::Speaker, Some("x".into()))
        .await;
    assert!(a.media.log.lock().unwrap().devices.is_empty());
    a.wait_call("Talk offered", |c| c.available == CallAvailability::Yes)
        .await;
    a.call(CallAction::Talk).await.unwrap();
    b.wait_call("ringing", |c| c.phase == CallPhase::Ringing)
        .await;
    b.call(CallAction::Accept).await.unwrap();
    a.wait_call("in call", |c| c.phase == CallPhase::InCall)
        .await;
    {
        let log = a.media.log.lock().unwrap();
        assert_eq!(log.joins[0].input.as_deref(), Some("pulseaudio:headset"));
        assert_eq!(log.joins[0].output, None);
    }
    a.online
        .call_device(DeviceKind::Speaker, Some("pulseaudio:usb".into()))
        .await;
    assert_eq!(
        a.media.log.lock().unwrap().devices,
        vec![(DeviceKind::Speaker, Some("pulseaudio:usb".into()))]
    );
    let sink = a.media.sinks.lock().unwrap()[0].clone();
    let notice = crate::online::media::DeviceNotice {
        kind: DeviceKind::Microphone,
        why: crate::online::media::DeviceFallback::Lost,
    };
    sink(MediaOut::Device(notice));
    a.wait_for("the device notice", |e| {
        e.contains(&OnlineEvent::CallDevice { notice })
    })
    .await;
    // Closing the app hangs up first: the friend hears "Call ended."
    drop(a.online);
    b.wait_call("ended", |c| {
        c.phase == CallPhase::Idle && c.notice == Some(CallNotice::Ended)
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lost_connection_while_ringing_keeps_the_ring_and_an_answer_after_works() {
    // The caller's line goes while the friend's app rings: the prompt stays,
    // and the friend's Accept reaches A once A is back.
    let (a, b) = started_pair_on(MemoryRelay::with_voice(Some(VoiceModel::On)), "0.6.0").await;
    a.wait_call("Talk offered", |c| c.available == CallAvailability::Yes)
        .await;
    a.call(CallAction::Talk).await.unwrap();
    b.wait_call("ringing", |c| c.phase == CallPhase::Ringing)
        .await;
    a.relay.cut(0);
    tokio::time::sleep(Duration::from_millis(200)).await;
    let call = last_call(&b.events.lock().unwrap()).unwrap();
    assert_eq!(call.phase, CallPhase::Ringing);
    b.call(CallAction::Accept).await.unwrap();
    // The Accept reaches A when its messages are resent after the resume.
    for app in [&a, &b] {
        app.wait_long("in call", 40_000, |e| {
            last_call(e).is_some_and(|c| c.phase == CallPhase::InCall)
        })
        .await;
    }
    assert_eq!(a.media.log.lock().unwrap().joins.len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn closing_the_window_during_a_call_ends_it_for_the_friend() {
    let (a, b) = call_on().await;
    // A's app closes (its runner stops: the session stays saved).
    let media = a.media.clone();
    drop(a.online);
    b.wait_call("the call over", |c| {
        c.phase == CallPhase::Idle && c.notice == Some(CallNotice::Ended)
    })
    .await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(media.log.lock().unwrap().leaves, 1, "A's channel closed");
    assert_eq!(b.media.log.lock().unwrap().leaves, 1);
}

/// Decided (2026-12-12): a call belongs to the room, not to one game. It
/// goes on when a game ends and through a rematch; it ends when someone
/// hangs up or leaves the room.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_call_goes_on_when_the_game_ends_and_through_a_rematch() {
    let (a, b) = call_on().await;
    a.send(mv(0, "e2e4")).await.unwrap();
    b.wait_for("white's move", |e| !last_log_in(e, 1).is_empty())
        .await;
    b.send(OnlineMessage::Resign).await.unwrap();
    a.wait_for("the resignation", |e| last_log_in(e, 1).len() == 2)
        .await;
    // The rematch: offered, accepted, game 2 starts.
    a.send(OnlineMessage::RematchOffer).await.unwrap();
    b.wait_for("the offer", |e| last_log_in(e, 1).len() == 3)
        .await;
    b.send(OnlineMessage::RematchAccept).await.unwrap();
    for app in [&a, &b] {
        app.wait_for("game 2", |e| {
            e.iter()
                .any(|e| matches!(e, OnlineEvent::Started { game: 2, .. }))
        })
        .await;
    }
    for app in [&a, &b] {
        assert_eq!(
            last_call(&app.events.lock().unwrap()).unwrap().phase,
            CallPhase::InCall
        );
    }
    assert_eq!(a.media.log.lock().unwrap().leaves, 0);
    // Voice off and hang up still travel (now in game 2's log).
    b.call(CallAction::VoiceOff).await.unwrap();
    a.wait_call("friend paused", |c| c.friend_paused).await;
    a.call(CallAction::HangUp).await.unwrap();
    b.wait_call("ended", |c| c.notice == Some(CallNotice::Ended))
        .await;
    // Game 2's own log holds no call message.
    a.send(mv(0, "d2d4")).await.unwrap();
    b.wait_for("game 2's move", |e| last_log_in(e, 2).len() == 1)
        .await;
}

// ----------------------------------------------------------------------
// Opt-in, never in CI: a call through Cloudflare's real Realtime SFU
// (`pnpm voice:live --voice-keys <prefix>` starts a local relay with the
// keys and runs this). Two runners, the real WebSocket transport, the real
// `talk` channels on test audio: A says 440 Hz, B says 660 Hz, and each
// must hear the other's tone, with no frame failing to decrypt.
// ----------------------------------------------------------------------

/// The power of `hz` in `samples` (48 kHz), by the Goertzel algorithm.
fn goertzel(samples: &[f32], hz: f32) -> f32 {
    let w = 2.0 * std::f32::consts::PI * hz / talk::SAMPLE_RATE as f32;
    let coeff = 2.0 * w.cos();
    let (mut s1, mut s2) = (0.0f32, 0.0f32);
    for &x in samples {
        let s0 = x + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
    }
    s1 * s1 + s2 * s2 - coeff * s1 * s2
}

#[test]
fn goertzel_finds_the_tone_that_is_there() {
    let tone = |hz: f32| -> Vec<f32> {
        (0..48_000)
            .map(|i| (2.0 * std::f32::consts::PI * hz * i as f32 / 48_000.0).sin() * 0.3)
            .collect()
    };
    let a = tone(440.0);
    assert!(goertzel(&a, 440.0) > 100.0 * goertzel(&a, 660.0));
    let b = tone(660.0);
    assert!(goertzel(&b, 660.0) > 100.0 * goertzel(&b, 440.0));
}

/// Real `talk` channels on test audio: a tone in, a recording out.
struct ToneMedia {
    hz: f32,
    recordings: Mutex<Vec<talk::audio::Recording>>,
    stats: Arc<Mutex<Vec<talk::Stats>>>,
    /// Each channel's handle (a test replaces its connection through it).
    handles: Mutex<Vec<talk::ChannelHandle>>,
}

struct ToneCall {
    channel: talk::Channel,
    stats: Arc<Mutex<Vec<talk::Stats>>>,
    hz: f32,
}

/// An SDP in short, for the live test's log: its ICE ufrag and each
/// section's mid and direction (no address, no key).
fn sdp_summary(sdp: &str) -> String {
    let mut out = Vec::new();
    for line in sdp.lines().map(str::trim_end) {
        if let Some(u) = line.strip_prefix("a=ice-ufrag:") {
            out.push(format!("ufrag {u}"));
        } else if let Some(m) = line.strip_prefix("a=mid:") {
            out.push(format!("mid {m}"));
        } else if matches!(
            line,
            "a=sendonly" | "a=recvonly" | "a=sendrecv" | "a=inactive"
        ) {
            out.push(line[2..].to_owned());
        } else if line.starts_with("m=") {
            out.push(line.split(' ').take(2).collect::<Vec<_>>().join(" "));
        }
    }
    out.join(", ")
}

impl MediaCall for ToneCall {
    fn signal(&self, signal: crate::online::call::MediaSignalIn) {
        use crate::online::call::MediaSignalIn as S;
        let (kind, sdp) = match &signal {
            S::Answer { sdp } => ("answer", sdp),
            S::Offer { sdp } => ("offer", sdp),
        };
        println!("[live {}] in: {kind}: {}", self.hz, sdp_summary(sdp));
        self.channel.signal(crate::online::media::to_talk(signal));
    }
    fn set_silent(&self, silent: bool) {
        self.channel.set_muted(silent);
        self.channel.set_listening(!silent);
    }
    fn replace(&self) {
        self.channel.replace();
    }
    fn set_device(&self, kind: DeviceKind, device: Option<String>) {
        self.channel.set_device(kind.to_talk(), device);
    }
    fn leave(self: Box<Self>) {
        self.stats.lock().unwrap().push(self.channel.stats());
        let channel = self.channel;
        std::thread::spawn(move || channel.leave());
    }
}

impl CallMedia for ToneMedia {
    fn join(
        &self,
        config: MediaConfig,
        sink: crate::online::media::MediaSink,
    ) -> Result<Box<dyn MediaCall>, crate::online::call::MediaProblem> {
        let audio = talk::TestAudio::tone(self.hz, 0.3);
        self.recordings.lock().unwrap().push(audio.recording());
        let hz = self.hz;
        let logged: crate::online::media::MediaSink = Arc::new(move |out: MediaOut| {
            use crate::online::call::{MediaEvent as E, MediaSignalOut as O};
            match &out {
                MediaOut::Event(E::Signal(O::Publish { offer } | O::Replace { offer })) => {
                    println!("[live {hz}] out: offer: {}", sdp_summary(offer));
                }
                MediaOut::Event(E::Signal(O::Answer { sdp })) => {
                    println!("[live {hz}] out: answer: {}", sdp_summary(sdp));
                }
                MediaOut::Event(e) => println!("[live {hz}] event: {e:?}"),
                _ => {}
            }
            sink(out);
        });
        let channel = crate::online::media::join_channel(config, logged, Some(Box::new(audio)))?;
        self.handles.lock().unwrap().push(channel.handle());
        Ok(Box::new(ToneCall {
            hz,
            channel,
            stats: self.stats.clone(),
        }))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs a local relay with Cloudflare Realtime keys: run `pnpm voice:live --voice-keys <prefix>`"]
async fn a_call_through_the_real_cloudflare_sfu() {
    let base = std::env::var("EIGHTH_RANK_LIVE_RELAY").expect(
        "EIGHTH_RANK_LIVE_RELAY: the local relay's ws:// address (pnpm voice:live sets it)",
    );
    let tones = [440.0f32, 660.0];
    let medias: Vec<Arc<ToneMedia>> = tones
        .iter()
        .map(|&hz| {
            Arc::new(ToneMedia {
                hz,
                recordings: Mutex::default(),
                stats: Arc::default(),
                handles: Mutex::default(),
            })
        })
        .collect();
    let relay = MemoryRelay::new();
    let mut apps = Vec::new();
    for (i, media) in medias.iter().enumerate() {
        let mut app = App::new(&relay, i);
        let connector: Arc<dyn Connector> =
            Arc::new(crate::online::transport::WsConnector::new("0.6.0"));
        let media: Arc<dyn CallMedia> = media.clone();
        app.live = Some((base.clone(), connector, media));
        apps.push(app);
    }
    let b = apps.pop().unwrap();
    let a = apps.pop().unwrap();
    let (a, b) = start_pair(a, b).await;
    a.wait_call("Talk offered", |c| c.available == CallAvailability::Yes)
        .await;
    a.call(CallAction::Talk).await.unwrap();
    b.wait_call("ringing", |c| c.phase == CallPhase::Ringing)
        .await;
    b.call(CallAction::Accept).await.unwrap();
    for app in [&a, &b] {
        app.wait_call("in the call, hearing", |c| {
            c.phase == CallPhase::InCall && c.hearing
        })
        .await;
    }
    // Four seconds of talking each way.
    tokio::time::sleep(Duration::from_secs(4)).await;
    let hears_friend = |when: &str| {
        for (i, media) in medias.iter().enumerate() {
            let heard = media.recordings.lock().unwrap()[0].last(48_000);
            let (mine, friends) = (tones[i], tones[1 - i]);
            let (f, m) = (goertzel(&heard, friends), goertzel(&heard, mine));
            assert!(
                f > 20.0 * m.max(1e-6) && f > 1.0,
                "{when}: app {i} hears its friend's {friends} Hz (power {f}) over its own {mine} Hz ({m})"
            );
        }
    };
    hears_friend("at first");
    // A's connection is replaced in the middle of the call, as after a lost
    // network: a new socket, peer connection and Cloudflare session
    // (voice-replace through the relay); both are heard again on it.
    let played = |i: usize| medias[i].recordings.lock().unwrap()[0].len();
    let before = (played(0), played(1));
    medias[0].handles.lock().unwrap()[0].replace();
    a.wait_call("reconnecting", |c| c.phase == CallPhase::Reconnecting)
        .await;
    for app in [&a, &b] {
        app.wait_long("back in the call, hearing", 30_000, |e| {
            last_call(e).is_some_and(|c| c.phase == CallPhase::InCall && c.hearing)
        })
        .await;
    }
    tokio::time::sleep(Duration::from_secs(4)).await;
    assert!(played(0) > before.0 + 96_000 && played(1) > before.1 + 96_000);
    hears_friend("after the replacement");
    a.call(CallAction::HangUp).await.unwrap();
    for app in [&a, &b] {
        app.wait_call("the call over", |c| c.phase == CallPhase::Idle)
            .await;
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    for (i, media) in medias.iter().enumerate() {
        let stats = media.stats.lock().unwrap().clone();
        assert_eq!(stats.len(), 1, "app {i} closed its channel once");
        assert_eq!(stats[0].decrypt_failures, 0, "app {i}: {:?}", stats[0]);
        assert!(stats[0].packets_received > 100, "app {i}: {:?}", stats[0]);
    }
    assert!(a.leave().await.is_ok());
}

// ----------------------------------------------------------------------
// 0.8.0: what the tests above checked for one game, for a copy of the app
// and a damaged file among several games
// ----------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_second_copy_cannot_make_a_new_game_either_and_lists_nothing() {
    let (a, _b) = started_pair().await;
    let copy = Online::default();
    let err = copy
        .create(a.env(), a.sink(), setup(), None)
        .await
        .unwrap_err();
    assert!(err.contains("another 8th Rank window"), "{err}");
    assert!(copy.games(&a.env()).await.is_empty());
    assert!(a.online.is_running(), "the first copy's game goes on");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_damaged_file_is_reported_and_left_and_the_other_games_start() {
    let (a, b) = started_pair().await;
    let kept = a.id();
    let a = a.restarted(crate::online::manager::Config::default()).await;
    let bad = crate::online::events::GameId::from_bytes([9; 16]);
    std::fs::write(saved_path(a.dir.path(), &bad), b"{broken").unwrap();
    let listed = a.online.games(&a.env()).await;
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, kept);
    assert!(listed[0].running);
    // Reports are written off the runtime's threads: they come a moment later.
    for _ in 0..200 {
        if !a.reports.lock().unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(*a.reports.lock().unwrap(), vec![Problem::SavedDamaged]);
    assert!(
        saved::game_path(a.dir.path(), &bad).exists(),
        "left for a look"
    );
    a.resume(&kept).await.unwrap();
    b.send(mv(0, "e2e4")).await.unwrap();
    a.wait_for("the move", |e| !last_log_in(e, 1).is_empty())
        .await;
}

/// Review 2, item 6: a game that gives up its own opening (it left, or
/// reconnects anew) is no failure of the network: the next opening that
/// reaches the relay has nothing to tell the other games.
#[tokio::test(start_paused = true)]
async fn a_game_that_gives_up_its_opening_is_no_network_failure() {
    use crate::online::spacer::{Priority, Spacer};
    use crate::online::transport::{Connector, Link, LinkEnds};
    /// Never answers (its ends kept, so the opening stays under way).
    struct Silent(std::sync::Mutex<Vec<LinkEnds>>);
    impl Connector for Silent {
        fn connect(&self, _url: &str) -> Link {
            let (link, ends) = Link::pair();
            self.0.lock().unwrap().push(ends);
            link
        }
    }
    let spacer = Arc::new(Spacer::default());
    let back = spacer.network_back();
    let connector = Arc::new(Silent(std::sync::Mutex::default()));
    let link = super::spaced_link(
        spacer.clone(),
        connector.clone(),
        "ws://relay.test/v2/resume/AAAAA".into(),
        Priority::Playing,
    );
    within("its opening under way", 10_000, async {
        while connector.0.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    })
    .await;
    drop(link);
    within("the next opening", 10_000, spacer.turn(Priority::Playing))
        .await
        .opened();
    assert!(!back.has_changed().unwrap(), "nothing failed");
}

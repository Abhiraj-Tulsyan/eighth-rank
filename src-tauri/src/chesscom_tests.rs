//! The Chess.com client against a stand-in server on this computer
//! (chesscom_stand.rs); nothing here reaches Chess.com, except the one test
//! run by hand at the end.
use super::stand::*;
use super::*;

const VERSION: &str = "1.2.3";

/// "Now" for every sync here: 2026-12-19 12:00 UTC. A sync reaches back to
/// 2026-10-19 00:00 UTC ([`reach`]).
const NOW: i64 = 1_797_681_600_000;
const REACH: i64 = 1_792_368_000_000;

/// What a sync brings, read as the window reads it: the plan, then each month,
/// oldest first (`after` stays the newest kept game: each month's games all
/// come after the months before it).
#[derive(Debug)]
struct Synced {
    account_id: String,
    games: Vec<Game>,
    left_out: Vec<LeftOut>,
    renamed_to: Option<String>,
}

fn new_games(
    base: &str,
    version: &str,
    username: &str,
    account_id: &str,
    after: Option<(i64, &str)>,
) -> AppResult<Synced> {
    let plan = sync_plan(base, version, username, account_id, after.map(|a| a.0), NOW)?;
    assert_eq!(plan.from_time, REACH);
    let mut synced = Synced {
        account_id: plan.account_id.clone(),
        games: Vec::new(),
        left_out: Vec::new(),
        renamed_to: plan.renamed_to.clone(),
    };
    for month in plan.months {
        let found = month_games(base, version, &plan.username, month, plan.from_time, after)?;
        synced.games.extend(found.games);
        synced.left_out.extend(found.left_out);
    }
    Ok(synced)
}

/// 2026-11-20 and 2026-11-25, 12:00 UTC (s).
const NOV_20: i64 = 1_795_176_000;
const NOV_25: i64 = 1_795_608_000;
/// 2026-10-10 12:00 UTC (s).
const OCT_10: i64 = 1_791_633_600;

/// The player "erik" (player id 41474230), his ratings and picture, and `extra` routes.
fn erik(extra: Vec<Route>) -> Stand {
    let mut routes = vec![
        (
            "/pub/player/erik",
            200,
            JSON,
            profile(41_474_230, "erik", "Erik"),
        ),
        ("/pub/player/erik/stats", 200, JSON, STATS.to_owned()),
        ("/avatar.png", 200, "image/png", "PNGDATA".to_owned()),
    ];
    routes.extend(extra);
    stand(routes)
}

#[test]
fn a_lookup_finds_the_player_their_ratings_and_their_latest_game() {
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/10", "2026/11"]),
        ),
        (
            "/pub/player/erik/games/2026/10",
            200,
            JSON,
            month(&[game(149_000_000, OCT_10, "chess")]),
        ),
        (
            "/pub/player/erik/games/2026/11",
            200,
            JSON,
            month(&[
                game(150_000_002, NOV_25, "chess"),
                game(150_000_001, NOV_20, "chess"),
            ]),
        ),
    ]);
    let found = lookup(&s.base, VERSION, " Erik ").unwrap();
    let p = &found.player;
    assert_eq!(p.account_id, "41474230");
    assert_eq!(p.username, "Erik", "as the profile page shows it");
    assert_eq!(p.name.as_deref(), Some("Erik Allebest"));
    assert_eq!(p.country.as_deref(), Some("IN"));
    assert_eq!(p.joined, Some(1_178_556_600_000));
    assert_eq!(p.last_online, Some(1_766_000_000_000));
    assert_eq!(
        p.ratings,
        Ratings {
            rapid: Some(1492),
            blitz: Some(1301),
            bullet: None,
            daily: Some(1028)
        }
    );
    assert_eq!(
        p.avatar.as_deref(),
        Some("data:image/png;base64,UE5HREFUQQ==")
    );
    let latest = found.latest.unwrap();
    assert_eq!(
        latest.source_id, "live/150000002",
        "the game that ended last"
    );
    assert_eq!(latest.end_time, NOV_25 * 1000);
    assert_eq!(
        latest.white,
        Side {
            username: "Erik".into(),
            rating: Some(1301),
            result: "win".into()
        }
    );
    assert_eq!(latest.black.result, "checkmated");
    assert_eq!(
        latest.accuracies,
        Some(Accuracies {
            white: Some(91.5),
            black: Some(40.25)
        })
    );
    // Only the newest month was asked for.
    assert!(
        !s.paths().iter().any(|p| p.ends_with("2026/10")),
        "{:?}",
        s.paths()
    );
    // Every request says who made the program and how to reach them (Chess.com's
    // rule for its API), and nothing about the person.
    for (path, agent) in s.requests() {
        assert_eq!(
            agent, "8th-Rank/1.2.3 (+https://github.com/Abhiraj-Tulsyan/eighth-rank)",
            "{path}"
        );
    }
}

#[test]
fn a_lookup_never_reads_a_month_before_the_newest() {
    // The newest month has no game (a month of bot games, say): the older one
    // is not asked for, and there is no latest game.
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/10", "2026/11"]),
        ),
        ("/pub/player/erik/games/2026/11", 200, JSON, month(&[])),
        (
            "/pub/player/erik/games/2026/10",
            200,
            JSON,
            month(&[game(149_000_000, OCT_10, "chess")]),
        ),
    ]);
    let found = lookup(&s.base, VERSION, "erik").unwrap();
    assert_eq!((found.latest, found.recent), (None, vec![]));
    assert!(
        !s.paths().iter().any(|p| p.ends_with("2026/10")),
        "{:?}",
        s.paths()
    );
}

#[test]
fn the_game_lists_come_from_chess_com_itself_each_time() {
    // Cloudflare's copy of a list was served over a minute old: the lists that
    // change as games end carry a mark no copy has seen, a new one each time.
    // The profile and ratings, which a game does not change, are asked as they are.
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/11"]),
        ),
        (
            "/pub/player/erik/games/2026/11",
            200,
            JSON,
            month(&[game(150_000_001, NOV_20, "chess")]),
        ),
    ]);
    lookup(&s.base, VERSION, "erik").unwrap();
    new_games(&s.base, VERSION, "erik", "41474230", None).unwrap();
    let lists: Vec<String> = s
        .targets()
        .into_iter()
        .filter(|t| t.contains("/games/"))
        .collect();
    assert_eq!(lists.len(), 4, "{lists:?}");
    for target in &lists {
        let (_, mark) = target.split_once("?fresh=").expect(target);
        assert!(mark.parse::<u128>().is_ok_and(|m| m > 0), "{target}");
    }
    let mut marks: Vec<&str> = lists.iter().map(|t| t.split_once('?').unwrap().1).collect();
    marks.sort_unstable();
    marks.dedup();
    assert_eq!(marks.len(), lists.len(), "a new mark each time: {lists:?}");
    for target in s.targets().iter().filter(|t| !t.contains("/games/")) {
        assert!(!target.contains('?'), "{target}");
    }
}

#[test]
fn a_player_with_no_games_has_no_latest_game() {
    let s = erik(vec![(
        "/pub/player/erik/games/archives",
        200,
        JSON,
        archives("erik", &[]),
    )]);
    assert_eq!(lookup(&s.base, VERSION, "erik").unwrap().latest, None);
}

#[test]
fn an_unknown_or_closed_account_is_named_and_a_bad_username_is_never_sent() {
    let s = stand(vec![("/pub/player/closed", 410, JSON, "{}".into())]);
    for name in ["nobody_here", "closed"] {
        let err = lookup(&s.base, VERSION, name).unwrap_err();
        assert_eq!(
            err.to_string(),
            format!("No Chess.com player called {name}, or the account was closed.")
        );
    }
    let long = "x".repeat(26);
    for bad in ["", "   ", "a b", "erik/../x", "ab?c", long.as_str()] {
        let err = lookup(&s.base, VERSION, bad).unwrap_err();
        assert!(
            err.to_string()
                .starts_with("That is not a Chess.com username"),
            "{bad:?}"
        );
    }
    assert_eq!(s.paths(), ["/pub/player/nobody_here", "/pub/player/closed"]);
}

#[test]
fn busy_refused_and_broken_answers_say_what_to_do() {
    for (status, kind, body, says) in [
        (
            429,
            JSON,
            "{}",
            "Chess.com is busy right now. Try again in a minute.",
        ),
        (
            403,
            "text/html",
            "<html>challenge</html>",
            "Chess.com refused the request from this network",
        ),
        (
            500,
            JSON,
            "{}",
            "Chess.com is having trouble right now. Try again later.",
        ),
        (
            200,
            "text/html",
            "<html>not json</html>",
            "Chess.com answered something 8th Rank does not understand.",
        ),
    ] {
        let s = stand(vec![("/pub/player/erik", status, kind, body.to_owned())]);
        let err = lookup(&s.base, VERSION, "erik").unwrap_err();
        assert!(err.to_string().starts_with(says), "{status}: {err}");
        assert!(matches!(err, AppError::Import(_)));
    }
}

#[test]
fn chess_com_out_of_reach_says_so() {
    // Port 1 (tcpmux): nothing listens there, and nothing else can take it
    // between the test choosing it and connecting.
    let err = lookup("http://127.0.0.1:1", VERSION, "erik").unwrap_err();
    assert!(
        err.to_string()
            .starts_with("Chess.com could not be reached"),
        "{err}"
    );
}

#[test]
fn new_games_are_those_that_ended_after_the_newest_one_kept_oldest_first() {
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/09", "2026/10", "2026/11"]),
        ),
        (
            "/pub/player/erik/games/2026/10",
            200,
            JSON,
            month(&[game(149_000_000, OCT_10, "chess")]),
        ),
        (
            "/pub/player/erik/games/2026/11",
            200,
            JSON,
            month(&[
                game(150_000_002, NOV_25, "chess"),
                game(150_000_001, NOV_20, "chess"),
            ]),
        ),
    ]);
    let found = new_games(
        &s.base,
        VERSION,
        "erik",
        "41474230",
        Some((OCT_10 * 1000, "live/149000000")),
    )
    .unwrap();
    let ids: Vec<&str> = found.games.iter().map(|g| g.source_id.as_str()).collect();
    assert_eq!(
        ids,
        ["live/150000001", "live/150000002"],
        "the kept game itself is not new"
    );
    assert_eq!(found.account_id, "41474230", "the account they are for");
    assert_eq!((found.renamed_to, found.left_out), (None, vec![]));
    assert!(
        !s.paths().iter().any(|p| p.ends_with("2026/09")),
        "a month before the newest kept game is never asked for: {:?}",
        s.paths()
    );
}

#[test]
fn a_daily_game_filed_in_a_later_month_still_comes_in() {
    // Kept: a game that ended Nov 20. A daily game that started in October and
    // ended Nov 25 is filed under November (the month it ended).
    let daily = game(160_000_000, NOV_25, "chess")
        .replace("game/live/", "game/daily/")
        .replace(
            r#""time_class":"blitz""#,
            r#""time_class":"daily","start_time":1791536000"#,
        );
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/11"]),
        ),
        (
            "/pub/player/erik/games/2026/11",
            200,
            JSON,
            month(&[game(150_000_001, NOV_20, "chess"), daily]),
        ),
    ]);
    let found = new_games(
        &s.base,
        VERSION,
        "erik",
        "41474230",
        Some((NOV_20 * 1000, "live/150000001")),
    )
    .unwrap();
    assert_eq!(found.games.len(), 1);
    assert_eq!(found.games[0].source_id, "daily/160000000");
    assert_eq!(found.games[0].start_time, Some(1_791_536_000_000));
}

#[test]
fn a_username_that_now_belongs_to_someone_else_syncs_nothing() {
    let s = stand(vec![(
        "/pub/player/erik",
        200,
        JSON,
        profile(99, "erik", "Erik"),
    )]);
    let err = new_games(&s.base, VERSION, "erik", "41474230", None).unwrap_err();
    assert_eq!(
        err.to_string(),
        "The username erik now belongs to a different Chess.com account, so nothing was synced. \
         If you renamed your account, look up your new name in Settings → Accounts: your games stay, \
         and Sync goes on from where it was."
    );
    assert_eq!(s.paths(), ["/pub/player/erik"], "no game was asked for");
}

#[test]
fn a_renamed_account_is_followed_and_asked_for_under_its_new_name() {
    // The old name answers with the account's profile, now called erik_the_red.
    let s = stand(vec![
        (
            "/pub/player/erik",
            200,
            JSON,
            profile(41_474_230, "erik_the_red", "Erik_The_Red"),
        ),
        (
            "/pub/player/erik_the_red/games/archives",
            200,
            JSON,
            archives("erik_the_red", &["2026/11"]),
        ),
        (
            "/pub/player/erik_the_red/games/2026/11",
            200,
            JSON,
            month(&[game(150_000_001, NOV_20, "chess")]),
        ),
    ]);
    let found = new_games(&s.base, VERSION, "erik", "41474230", None).unwrap();
    assert_eq!(found.renamed_to.as_deref(), Some("Erik_The_Red"));
    assert_eq!(found.games[0].source_id, "live/150000001");
}

#[test]
fn an_account_chess_com_moved_to_its_new_name_is_followed() {
    // Chess.com's documented answer for a moved address: 301 to the new one.
    let s = stand(vec![
        (
            "/pub/player/erik",
            301,
            "{base}/pub/player/erik_the_red",
            String::new(),
        ),
        (
            "/pub/player/erik_the_red",
            200,
            JSON,
            profile(41_474_230, "erik_the_red", "Erik_The_Red"),
        ),
        (
            "/pub/player/erik_the_red/games/archives",
            200,
            JSON,
            archives("erik_the_red", &["2026/11"]),
        ),
        (
            "/pub/player/erik_the_red/games/2026/11",
            200,
            JSON,
            month(&[game(150_000_001, NOV_20, "chess")]),
        ),
    ]);
    let found = new_games(&s.base, VERSION, "erik", "41474230", None).unwrap();
    assert_eq!(found.renamed_to.as_deref(), Some("Erik_The_Red"));
    assert_eq!(found.games.len(), 1);
    assert_eq!(
        s.paths()[..2],
        ["/pub/player/erik", "/pub/player/erik_the_red"]
    );
    assert!(
        s.requests()
            .iter()
            .all(|(_, agent)| agent.starts_with("8th-Rank/1.2.3 (+")),
        "the redirected request says who we are too"
    );
}

#[test]
fn a_gone_account_says_how_to_find_it_again() {
    let s = stand(vec![]);
    let err = new_games(&s.base, VERSION, "erik", "41474230", None).unwrap_err();
    assert!(
        err.to_string().starts_with(
            "No Chess.com player called erik now, so nothing was synced. If you renamed your account, look up your new name in Settings → Accounts"
        ),
        "{err}"
    );
}

#[test]
fn a_game_without_moves_is_counted_and_one_without_an_id_is_left_out() {
    let no_pgn = game(1, NOV_20, "chess").replace(r#""pgn":"#, r#""was_pgn":"#);
    let odd = game(2, NOV_20, "chess").replace(
        "https://www.chess.com/game/live/2",
        "https://www.chess.com/somewhere",
    );
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/11"]),
        ),
        (
            "/pub/player/erik/games/2026/11",
            200,
            JSON,
            month(&[
                no_pgn,
                odd,
                r#"{"not":"a game"}"#.to_owned(),
                game(3, NOV_25, "chess960"),
            ]),
        ),
    ]);
    let found = new_games(&s.base, VERSION, "erik", "41474230", None).unwrap();
    // The chess960 game comes through: the window skips variants and counts them.
    let ids: Vec<&str> = found.games.iter().map(|g| g.source_id.as_str()).collect();
    assert_eq!(ids, ["live/3"]);
    assert_eq!(found.games[0].rules, "chess960");
    // The game with no moves is counted (the next sync starts after it); the
    // others have no id or end time to name them by.
    assert_eq!(
        found.left_out,
        [LeftOut {
            source_id: "live/1".into(),
            end_time: NOV_20 * 1000
        }]
    );
}

#[test]
fn a_month_chess_com_cannot_give_now_stops_the_sync_instead_of_counting_as_empty() {
    // November is listed but not there now (404); December is.
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/11", "2026/12"]),
        ),
        (
            "/pub/player/erik/games/2026/12",
            200,
            JSON,
            month(&[game(150_000_009, NOV_25 + 10 * 86_400, "chess")]),
        ),
    ]);
    let err = new_games(
        &s.base,
        VERSION,
        "erik",
        "41474230",
        Some((NOV_20 * 1000, "live/150000001")),
    )
    .unwrap_err();
    assert_eq!(
        err.to_string(),
        "Chess.com could not give your games of November 2026 right now. Try again later."
    );
    // Nor does a lookup pass over a newest month that is not there now: the
    // latest game it shows could be an older one.
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/11", "2026/12"]),
        ),
        (
            "/pub/player/erik/games/2026/11",
            200,
            JSON,
            month(&[game(150_000_001, NOV_20, "chess")]),
        ),
    ]);
    let err = lookup(&s.base, VERSION, "erik").unwrap_err();
    assert_eq!(
        err.to_string(),
        "Chess.com could not give your games of December 2026 right now. Try again later."
    );
}

#[test]
fn a_month_gone_for_good_has_no_games_and_the_sync_goes_on() {
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/10", "2026/11"]),
        ),
        ("/pub/player/erik/games/2026/10", 410, JSON, "{}".into()),
        (
            "/pub/player/erik/games/2026/11",
            200,
            JSON,
            month(&[game(150_000_001, NOV_20, "chess")]),
        ),
    ]);
    let found = new_games(&s.base, VERSION, "erik", "41474230", None).unwrap();
    assert_eq!(found.games.len(), 1);
}

#[test]
fn a_games_list_chess_com_cannot_give_now_is_not_no_games() {
    // The profile is there; the list of months is not (404).
    let s = erik(vec![]);
    for err in [
        lookup(&s.base, VERSION, "erik").unwrap_err(),
        new_games(&s.base, VERSION, "erik", "41474230", None).unwrap_err(),
    ] {
        assert_eq!(
            err.to_string(),
            "Chess.com could not give the list of your games right now. Try again later."
        );
    }
    // Gone for good (410): no games.
    let s = erik(vec![(
        "/pub/player/erik/games/archives",
        410,
        JSON,
        "{}".into(),
    )]);
    assert_eq!(lookup(&s.base, VERSION, "erik").unwrap().latest, None);
}

#[test]
fn requests_go_one_at_a_time_whoever_asks() {
    // Lookups in Settings and syncs in Games at the same moment.
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/11"]),
        ),
        (
            "/pub/player/erik/games/2026/11",
            200,
            JSON,
            month(&[game(150_000_001, NOV_20, "chess")]),
        ),
    ]);
    let start = std::sync::Barrier::new(4);
    std::thread::scope(|scope| {
        for i in 0..4 {
            let (base, start) = (&s.base, &start);
            scope.spawn(move || {
                // All four ask at the same moment.
                start.wait();
                if i % 2 == 0 {
                    lookup(base, VERSION, "erik").unwrap();
                } else {
                    new_games(base, VERSION, "erik", "41474230", None).unwrap();
                }
            });
        }
    });
    assert_eq!(s.paths().len(), 16, "{:?}", s.paths());
    assert_eq!(
        s.most_at_once(),
        1,
        "Chess.com asks for one request at a time"
    );
}

#[test]
fn a_picture_that_cannot_be_had_never_stops_a_lookup() {
    let big = "x".repeat(1024 * 1024 + 1);
    for (status, kind, body) in [
        (404, JSON, String::new()),
        (200, "text/html", "<script>alert(1)</script>".to_owned()),
        (200, "image/png", big),
    ] {
        let s = stand(vec![
            (
                "/pub/player/erik",
                200,
                JSON,
                profile(41_474_230, "erik", "Erik"),
            ),
            (
                "/pub/player/erik/games/archives",
                200,
                JSON,
                archives("erik", &[]),
            ),
            ("/avatar.png", status, kind, body),
        ]);
        let found = lookup(&s.base, VERSION, "erik").unwrap();
        assert_eq!(found.player.avatar, None, "{status} {kind}");
        assert_eq!(found.player.account_id, "41474230");
    }
}

#[test]
fn months_are_read_in_utc() {
    // 2026-11-30 23:59:59.999 UTC and 2026-12-01 00:00 UTC.
    assert_eq!(month_at(1_796_083_199_999), (2026, 11));
    assert_eq!(month_at(1_796_083_200_000), (2026, 12));
    // 2024-02-29 12:00 UTC (a leap day) and 1970-01-01.
    assert_eq!(month_at(1_709_208_000_000), (2024, 2));
    assert_eq!(month_at(0), (1970, 1));
    assert_eq!(
        month_of("https://api.chess.com/pub/player/erik/games/2026/03"),
        Some((2026, 3))
    );
    assert_eq!(
        month_of("https://api.chess.com/pub/player/erik/games/2026/13"),
        None
    );
    assert_eq!(month_of("https://api.chess.com/pub/player/erik"), None);
}

/// Asks the real Chess.com (by hand only: `cargo test --lib -- --ignored chesscom_live`):
/// the answers still have the shapes this file reads.
#[test]
#[ignore = "asks the real Chess.com: run by hand"]
fn chesscom_live_lookup_and_sync() {
    let version = env!("CARGO_PKG_VERSION");
    let found = lookup(API_URL, version, "erik").unwrap();
    assert!(found.player.username.eq_ignore_ascii_case("erik"));
    assert!(!found.player.account_id.is_empty());
    let latest = found.latest.expect("erik has finished games");
    // Its id as its address on Chess.com gives it: "live/<n>" or "daily/<n>".
    let (kind, number) = latest.source_id.split_once('/').unwrap();
    assert!(matches!(kind, "live" | "daily"), "{}", latest.source_id);
    assert!(
        latest.url.ends_with(&format!("/game/{kind}/{number}")),
        "{}",
        latest.url
    );
    assert!(number.parse::<u64>().is_ok(), "{}", latest.source_id);
    // A sync from just before the latest game brings that game.
    let now = crate::now_ms();
    let plan = sync_plan(
        API_URL,
        version,
        "erik",
        &found.player.account_id,
        Some(latest.end_time - 1),
        now,
    )
    .unwrap();
    let mut after = Synced {
        account_id: plan.account_id.clone(),
        games: Vec::new(),
        left_out: Vec::new(),
        renamed_to: None,
    };
    for month in plan.months {
        let got = month_games(
            API_URL,
            version,
            &plan.username,
            month,
            plan.from_time.min(latest.end_time),
            Some((latest.end_time - 1, "")),
        )
        .unwrap();
        after.games.extend(got.games);
        after.left_out.extend(got.left_out);
    }
    assert!(
        after.games.iter().any(|g| g.source_id == latest.source_id),
        "{:?}",
        after.games.iter().map(|g| &g.source_id).collect::<Vec<_>>()
    );
    // Someone else's id: nothing comes.
    assert!(sync_plan(API_URL, version, "erik", "1", None, now).is_err());
    println!(
        "erik: id {}, latest {} ({} vs {}, {}), {} game(s) and {} left out from just before it",
        found.player.account_id,
        latest.source_id,
        latest.white.username,
        latest.black.username,
        latest.time_class,
        after.games.len(),
        after.left_out.len()
    );
}

#[test]
fn a_sync_across_the_new_year_asks_for_december_and_january_only() {
    // Kept: a game that ended 2026-12-30 12:00 UTC. Months are (year, month):
    // January 2027 comes after December 2026, and November 2026 before it.
    let dec_30 = 1_798_632_000; // 2026-12-30 12:00 UTC (s)
    let jan_2 = 1_798_891_200; // 2027-01-02 12:00 UTC (s)
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/11", "2026/12", "2027/01"]),
        ),
        (
            "/pub/player/erik/games/2026/12",
            200,
            JSON,
            month(&[game(150_000_001, dec_30, "chess")]),
        ),
        (
            "/pub/player/erik/games/2027/01",
            200,
            JSON,
            month(&[game(150_000_002, jan_2, "chess")]),
        ),
    ]);
    let found = new_games(
        &s.base,
        VERSION,
        "erik",
        "41474230",
        Some((dec_30 * 1000, "live/150000001")),
    )
    .unwrap();
    let ids: Vec<&str> = found.games.iter().map(|g| g.source_id.as_str()).collect();
    assert_eq!(ids, ["live/150000002"]);
    let months: Vec<String> = s
        .paths()
        .into_iter()
        .filter(|p| p.contains("/games/20"))
        .collect();
    assert_eq!(
        months,
        [
            "/pub/player/erik/games/2026/12",
            "/pub/player/erik/games/2027/01"
        ]
    );
}

#[test]
fn games_ending_in_the_same_second_come_in_order_of_their_ids() {
    // Games are ordered by when they ended, then by id (a daily and a live game
    // can end in the same second). Kept: (Nov 20, "live/150000001").
    let same_second = |id: &str| {
        game(150_000_001, NOV_20, "chess").replace("game/live/150000001", &format!("game/{id}"))
    };
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/11"]),
        ),
        (
            "/pub/player/erik/games/2026/11",
            200,
            JSON,
            month(&[
                same_second("live/150000001"),
                same_second("live/150000002"),
                same_second("daily/150000003"),
                game(150_000_000, NOV_20 - 1, "chess"),
            ]),
        ),
    ]);
    let found = new_games(
        &s.base,
        VERSION,
        "erik",
        "41474230",
        Some((NOV_20 * 1000, "live/150000001")),
    )
    .unwrap();
    // "live/150000002" sorts after the kept game; "daily/150000003" before it
    // (it came with the sync that kept "live/150000001").
    let ids: Vec<&str> = found.games.iter().map(|g| g.source_id.as_str()).collect();
    assert_eq!(ids, ["live/150000002"]);
    // The next sync starts after the newest in that order: nothing comes again,
    // not even a game deleted since.
    let again = new_games(
        &s.base,
        VERSION,
        "erik",
        "41474230",
        Some((NOV_20 * 1000, "live/150000002")),
    )
    .unwrap();
    assert_eq!(again.games, []);
}

#[test]
fn games_left_out_before_the_kept_one_are_not_counted_again() {
    // In the kept game's month: one left out before it, the kept game itself
    // without moves, and one left out after it.
    let no_pgn = |id: u64, end: i64| game(id, end, "chess").replace(r#""pgn":"#, r#""was_pgn":"#);
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/11"]),
        ),
        (
            "/pub/player/erik/games/2026/11",
            200,
            JSON,
            month(&[
                no_pgn(150_000_000, NOV_20 - 60),
                no_pgn(150_000_001, NOV_20),
                no_pgn(150_000_002, NOV_25),
            ]),
        ),
    ]);
    let found = new_games(
        &s.base,
        VERSION,
        "erik",
        "41474230",
        Some((NOV_20 * 1000, "live/150000001")),
    )
    .unwrap();
    assert_eq!(
        found.left_out,
        [LeftOut {
            source_id: "live/150000002".into(),
            end_time: NOV_25 * 1000
        }]
    );
}

#[test]
fn a_game_has_one_id_however_its_address_is_written() {
    for (url, id) in [
        ("https://www.chess.com/game/live/123", "live/123"),
        ("https://www.chess.com/game/live/123/", "live/123"),
        ("https://www.chess.com/game/live/00123", "live/123"),
        (
            "https://www.chess.com/game/live/123?tab=analysis",
            "live/123",
        ),
        ("https://www.chess.com/game/live/123/analysis", "live/123"),
        ("https://www.chess.com/game/live/123#move=4", "live/123"),
        ("https://www.chess.com/game/daily/123", "daily/123"),
    ] {
        assert_eq!(source_id_of(url).as_deref(), Some(id), "{url}");
    }
    for url in [
        "https://www.chess.com/game/live/",
        "https://www.chess.com/game/live/abc",
        "https://www.chess.com/game/",
        "https://www.chess.com/member/erik",
    ] {
        assert_eq!(source_id_of(url), None, "{url}");
    }
}

#[test]
fn a_game_with_odd_optional_details_still_comes_in() {
    let one_sided = game(150_000_001, NOV_20, "chess").replace(
        r#""accuracies":{"white":91.5,"black":40.25}"#,
        r#""accuracies":{"white":91.5}"#,
    );
    let no_kind = game(150_000_002, NOV_25, "chess")
        .replace(r#""time_class":"blitz","#, "")
        .replace(r#""time_control":"180+2","#, "")
        .replace(
            r#""accuracies":{"white":91.5,"black":40.25}"#,
            r#""accuracies":"later""#,
        );
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/11"]),
        ),
        (
            "/pub/player/erik/games/2026/11",
            200,
            JSON,
            month(&[one_sided, no_kind]),
        ),
    ]);
    let found = new_games(&s.base, VERSION, "erik", "41474230", None).unwrap();
    assert_eq!(found.left_out, []);
    assert_eq!(
        found.games[0].accuracies,
        Some(Accuracies {
            white: Some(91.5),
            black: None
        })
    );
    assert_eq!(
        (
            found.games[1].time_class.as_str(),
            found.games[1].time_control.as_str(),
            &found.games[1].accuracies
        ),
        ("", "", &None)
    );
}

#[test]
fn a_closed_account_says_so() {
    let s = stand(vec![
        (
            "/pub/player/erik",
            200,
            JSON,
            profile(41_474_230, "erik", "Erik").replace(
                r#""status":"premium""#,
                r#""status":"closed:fair_play_violations""#,
            ),
        ),
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &[]),
        ),
    ]);
    let found = lookup(&s.base, VERSION, "erik").unwrap();
    assert_eq!(
        found.player.status.as_deref(),
        Some("closed:fair_play_violations")
    );
}

#[test]
fn chess_com_busy_halfway_through_a_sync_gives_nothing_to_save() {
    // November answers; December is refused (429): nothing comes back, so the
    // next sync still starts before December's games.
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/11", "2026/12"]),
        ),
        (
            "/pub/player/erik/games/2026/11",
            200,
            JSON,
            month(&[game(150_000_002, NOV_25, "chess")]),
        ),
        ("/pub/player/erik/games/2026/12", 429, JSON, "{}".into()),
    ]);
    let err = new_games(
        &s.base,
        VERSION,
        "erik",
        "41474230",
        Some((NOV_20 * 1000, "live/150000001")),
    )
    .unwrap_err();
    assert_eq!(
        err.to_string(),
        "Chess.com is busy right now. Try again in a minute."
    );
}

#[test]
fn a_sync_reaches_back_two_calendar_months_from_the_day_it_runs() {
    // (now, the start of the same day two months before), UTC; a shorter month
    // takes its last day.
    for (now, from) in [
        (1_797_681_600_000, 1_792_368_000_000), // 2026-12-19 12:00 -> 2026-10-19
        (1_798_758_000_000, 1_793_404_800_000), // 2026-12-31 23:00 -> 2026-10-31
        (1_777_525_200_000, 1_772_236_800_000), // 2026-04-30 05:00 -> 2026-02-28
        (1_714_453_200_000, 1_709_164_800_000), // 2024-04-30 05:00 -> 2024-02-29 (leap year)
        (1_799_971_200_000, 1_794_700_800_000), // 2027-01-15 00:00 -> 2026-11-15
        (1_802_242_800_000, 1_796_860_800_000), // 2027-02-10 07:00 -> 2026-12-10
        (1_774_918_800_000, 1_769_817_600_000), // 2026-03-31 01:00 -> 2026-01-31
    ] {
        assert_eq!(reach(now), from, "{now}");
    }
}

#[test]
fn a_sync_never_reads_a_month_older_than_two_months_and_says_what_it_passed_over() {
    // Last kept game: 2026-08-05. Now: 2026-12-19, so the sync reaches back to
    // 2026-10-19: August and September are never asked for, and October only
    // from the 19th.
    let aug_5 = 1_785_931_200; // 2026-08-05 12:00 UTC (s)
    let oct_10 = 1_791_633_600; // 2026-10-10 12:00 UTC (s)
    let oct_25 = 1_792_929_600; // 2026-10-25 12:00 UTC (s)
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/08", "2026/09", "2026/10", "2026/12"]),
        ),
        (
            "/pub/player/erik/games/2026/10",
            200,
            JSON,
            month(&[
                game(150_000_010, oct_10, "chess"),
                game(150_000_025, oct_25, "chess"),
            ]),
        ),
        (
            "/pub/player/erik/games/2026/12",
            200,
            JSON,
            month(&[game(150_000_099, NOV_25 + 20 * 86_400, "chess")]),
        ),
    ]);
    let plan = sync_plan(
        &s.base,
        VERSION,
        "erik",
        "41474230",
        Some(aug_5 * 1000),
        NOW,
    )
    .unwrap();
    assert_eq!(
        plan.months,
        [
            Month {
                year: 2026,
                month: 10
            },
            Month {
                year: 2026,
                month: 12
            }
        ]
    );
    assert_eq!((plan.from_time, plan.gap_from), (REACH, Some(aug_5 * 1000)));
    let october = month_games(
        &s.base,
        VERSION,
        &plan.username,
        plan.months[0],
        plan.from_time,
        Some((aug_5 * 1000, "live/150000000")),
    )
    .unwrap();
    let ids: Vec<&str> = october.games.iter().map(|g| g.source_id.as_str()).collect();
    assert_eq!(ids, ["live/150000025"], "October 10 is before the reach");
    assert!(
        !s.paths()
            .iter()
            .any(|p| p.ends_with("2026/08") || p.ends_with("2026/09")),
        "{:?}",
        s.paths()
    );
}

#[test]
fn a_sync_never_goes_before_the_newest_kept_game_even_within_two_months() {
    // Kept: Nov 20 (within the two months): October is not asked for, and no
    // gap is reported.
    let s = erik(vec![(
        "/pub/player/erik/games/archives",
        200,
        JSON,
        archives("erik", &["2026/10", "2026/11", "2026/12"]),
    )]);
    let plan = sync_plan(
        &s.base,
        VERSION,
        "erik",
        "41474230",
        Some(NOV_20 * 1000),
        NOW,
    )
    .unwrap();
    assert_eq!(
        plan.months,
        [
            Month {
                year: 2026,
                month: 11
            },
            Month {
                year: 2026,
                month: 12
            }
        ]
    );
    assert_eq!(plan.gap_from, None);
}

#[test]
fn a_month_that_is_not_one_is_refused() {
    let s = stand(vec![]);
    let err = month_games(
        &s.base,
        VERSION,
        "erik",
        Month {
            year: 2026,
            month: 13,
        },
        0,
        None,
    )
    .unwrap_err();
    assert!(matches!(err, AppError::InvalidInput(_)), "{err}");
    assert_eq!(s.paths(), Vec::<String>::new());
}

#[test]
fn a_game_chess_com_filed_in_the_month_before_still_comes_in() {
    // Seen in Chess.com's archives (hikaru, June 2025): games that ended on
    // 1 July 2025 between 00:09 and 00:56 UTC are in the June archive, none in
    // July's. Kept: the one that ended at 00:09:03; the next ended at 00:11:18.
    let (kept, next) = (1_751_328_543, 1_751_328_678); // 2025-07-01 00:09:03 and 00:11:18 UTC (s)
    let now = 1_751_976_000_000; // 2025-07-08 12:00 UTC
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2025/05", "2025/06", "2025/07"]),
        ),
        (
            "/pub/player/erik/games/2025/06",
            200,
            JSON,
            month(&[
                game(145_642_162_667, kept, "chess"),
                game(145_642_167_493, next, "chess"),
            ]),
        ),
        ("/pub/player/erik/games/2025/07", 200, JSON, month(&[])),
    ]);
    let plan = sync_plan(&s.base, VERSION, "erik", "41474230", Some(kept * 1000), now).unwrap();
    assert_eq!(
        plan.months,
        [
            Month {
                year: 2025,
                month: 6
            },
            Month {
                year: 2025,
                month: 7
            }
        ],
        "June is read too: the kept game ended on the first day of July"
    );
    let june = month_games(
        &s.base,
        VERSION,
        &plan.username,
        plan.months[0],
        plan.from_time,
        Some((kept * 1000, "live/145642162667")),
    )
    .unwrap();
    let ids: Vec<&str> = june.games.iter().map(|g| g.source_id.as_str()).collect();
    assert_eq!(ids, ["live/145642167493"]);
    // From the second day of a month on, the month before is not read.
    let later = 1_751_457_600; // 2025-07-02 12:00 UTC (s)
    let plan = sync_plan(
        &s.base,
        VERSION,
        "erik",
        "41474230",
        Some(later * 1000),
        now,
    )
    .unwrap();
    assert_eq!(
        plan.months,
        [Month {
            year: 2025,
            month: 7
        }]
    );
}

#[test]
fn from_the_first_day_of_a_month_the_month_before_is_read_too() {
    for (ms, month) in [
        (1_798_763_400_000, (2026, 12)), // 2027-01-01 00:30 UTC: December 2026 too
        (1_798_848_000_000, (2027, 1)),  // 2027-01-02 00:00 UTC: January only
        (1_751_328_543_000, (2025, 6)),  // 2025-07-01 00:09:03 UTC: June too
        (1_751_414_399_000, (2025, 6)),  // 2025-07-01 23:59:59 UTC: still the first day
        (1_751_414_400_000, (2025, 7)),  // 2025-07-02 00:00 UTC
    ] {
        assert_eq!(filed_from(ms), month, "{ms}");
    }
}

#[test]
fn a_lookup_brings_the_last_30_games_of_the_newest_month() {
    // November holds 35 games: its 30 newest come; October is never asked for.
    let november: Vec<String> = (0..35)
        .map(|i| game(150_000_100 + i, NOV_20 + i as i64 * 60, "chess"))
        .collect();
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/10", "2026/11"]),
        ),
        (
            "/pub/player/erik/games/2026/11",
            200,
            JSON,
            month(&november),
        ),
    ]);
    let found = lookup(&s.base, VERSION, "erik").unwrap();
    assert_eq!(found.recent.len(), CONNECT_GAMES);
    assert_eq!(
        found.recent[0].source_id, "live/150000105",
        "the oldest of the 30 newest"
    );
    assert_eq!(found.recent[29].source_id, "live/150000134");
    assert_eq!(found.latest.as_ref(), found.recent.last());
    assert!(
        !s.paths().iter().any(|p| p.ends_with("2026/10")),
        "{:?}",
        s.paths()
    );
}

#[test]
fn a_newest_month_with_15_games_brings_15() {
    let november: Vec<String> = (0..15)
        .map(|i| game(150_000_100 + i, NOV_20 + i as i64 * 60, "chess"))
        .collect();
    let s = erik(vec![
        (
            "/pub/player/erik/games/archives",
            200,
            JSON,
            archives("erik", &["2026/10", "2026/11"]),
        ),
        (
            "/pub/player/erik/games/2026/11",
            200,
            JSON,
            month(&november),
        ),
    ]);
    let found = lookup(&s.base, VERSION, "erik").unwrap();
    assert_eq!(found.recent.len(), 15);
    assert!(
        !s.paths().iter().any(|p| p.ends_with("2026/10")),
        "{:?}",
        s.paths()
    );
}

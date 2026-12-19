use super::*;
use crate::db::games::{GameOpponent, list};
use crate::db::test_support::{NOW, migrated_memory_db};

const ERIK: &str = "41474230";
const MIRA: &str = "99000001";

/// A Chess.com game as the window hands it over: finished, for analysis.
fn game(id: &str, end_time: i64) -> ImportedGame {
    ImportedGame {
        input: GameInput {
            id: None,
            status: "finished".into(),
            mode: "analysis".into(),
            white: "Erik".into(),
            black: "Mira".into(),
            engine_setup_json: Some(r#"{"source":"chesscom","timeClass":"blitz"}"#.into()),
            start_fen: None,
            pgn: "1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0".into(),
            result: "1-0".into(),
            termination: Some("White wins by checkmate".into()),
            ply_count: 7,
        },
        source_id: id.into(),
        start_time: end_time - 600_000,
        end_time,
    }
}

fn marker(g: &ImportedGame) -> Marker {
    Marker {
        end_time: g.end_time,
        game_id: g.source_id.clone(),
    }
}

/// A game played in 8th Rank.
fn played_here(conn: &Connection) -> String {
    let mut g = game("x", NOW).input;
    g.mode = "vs_engine".into();
    g.engine_setup_json = None;
    games::save(conn, &g, NOW).unwrap()
}

fn ids(conn: &Connection, opponent: Option<GameOpponent>) -> Vec<String> {
    list(conn, 500, 0, opponent, None)
        .unwrap()
        .into_iter()
        .map(|g| g.source_id.unwrap_or(g.id))
        .collect()
}

#[test]
fn connecting_keeps_the_account_its_latest_game_and_where_a_sync_starts() {
    let mut conn = migrated_memory_db();
    assert_eq!(account(&conn, CHESSCOM).unwrap(), None);
    let latest = game("live/2", NOW - 1000);
    let counts = connect(
        &mut conn,
        CHESSCOM,
        ERIK,
        "Erik",
        std::slice::from_ref(&latest),
        Some(&marker(&latest)),
        NOW,
    )
    .unwrap();
    assert_eq!(
        counts,
        ImportCounts {
            added: 1,
            already: 0
        }
    );
    assert_eq!(
        account(&conn, CHESSCOM).unwrap(),
        Some(Account {
            source: CHESSCOM.into(),
            account_id: ERIK.into(),
            username: "Erik".into(),
            last_end_time: Some(NOW - 1000),
            last_game_id: Some("live/2".into()),
            connected_at: NOW,
            synced_at: Some(NOW),
        })
    );
    let row = &list(&conn, 10, 0, Some(GameOpponent::Chesscom), None).unwrap()[0];
    assert_eq!(row.source.as_deref(), Some("chesscom"));
    assert_eq!(row.source_id.as_deref(), Some("live/2"));
    assert_eq!(row.source_details_json, latest.input.engine_setup_json);
    assert_eq!(
        (row.created_at, row.updated_at),
        (latest.start_time, latest.end_time)
    );
    assert_eq!(
        (row.mode.as_str(), row.status.as_str(), row.online),
        ("analysis", "finished", false)
    );
}

#[test]
fn an_account_with_no_game_yet_syncs_from_its_first_game() {
    let mut conn = migrated_memory_db();
    connect(&mut conn, CHESSCOM, ERIK, "Erik", &[], None, NOW).unwrap();
    let a = account(&conn, CHESSCOM).unwrap().unwrap();
    assert_eq!((a.last_end_time, a.last_game_id), (None, None));
    assert_eq!(
        ids(&conn, Some(GameOpponent::Chesscom)),
        Vec::<String>::new()
    );
}

#[test]
fn a_sync_adds_new_games_once_and_moves_its_start_forward_only() {
    let mut conn = migrated_memory_db();
    let first = game("live/1", NOW - 3000);
    connect(
        &mut conn,
        CHESSCOM,
        ERIK,
        "erik",
        std::slice::from_ref(&first),
        Some(&marker(&first)),
        NOW,
    )
    .unwrap();

    // The same game again (a sync that overlaps) and a new one.
    let next = game("daily/7", NOW - 1000);
    let counts = save(
        &mut conn,
        CHESSCOM,
        ERIK,
        &[first.clone(), next.clone()],
        Some(&marker(&next)),
        NOW + 5,
    )
    .unwrap();
    assert_eq!(
        counts,
        ImportCounts {
            added: 1,
            already: 1
        }
    );
    assert_eq!(
        ids(&conn, Some(GameOpponent::Chesscom)),
        ["daily/7", "live/1"]
    );
    let a = account(&conn, CHESSCOM).unwrap().unwrap();
    assert_eq!(
        (a.last_end_time, a.last_game_id.as_deref(), a.synced_at),
        (Some(NOW - 1000), Some("daily/7"), Some(NOW + 5))
    );

    // A marker older than the one kept never moves it back; the sync time still moves.
    save(
        &mut conn,
        CHESSCOM,
        ERIK,
        &[],
        Some(&marker(&first)),
        NOW + 9,
    )
    .unwrap();
    let a = account(&conn, CHESSCOM).unwrap().unwrap();
    assert_eq!(
        (a.last_end_time, a.synced_at),
        (Some(NOW - 1000), Some(NOW + 9))
    );
}

#[test]
fn games_are_saved_only_for_the_account_they_were_fetched_for() {
    let mut conn = migrated_memory_db();
    let g = game("live/1", NOW);
    let try_save = |conn: &mut Connection, account_id: &str| {
        save(
            conn,
            CHESSCOM,
            account_id,
            std::slice::from_ref(&g),
            Some(&marker(&g)),
            NOW,
        )
    };
    // Nothing connected (disconnected while the games were fetched).
    let err = try_save(&mut conn, ERIK).unwrap_err();
    assert!(matches!(err, AppError::Import(_)), "{err}");
    assert_eq!(
        err.to_string(),
        "Your Chess.com account was disconnected during the sync, so nothing was saved."
    );
    // Another account connected meanwhile: Erik's games never go into Mira's.
    connect(&mut conn, CHESSCOM, MIRA, "Mira", &[], None, NOW).unwrap();
    let err = try_save(&mut conn, ERIK).unwrap_err();
    assert_eq!(
        err.to_string(),
        "Another Chess.com account was connected during the sync, so nothing was saved. Sync again."
    );
    assert_eq!(ids(&conn, None), Vec::<String>::new());
    let mira = account(&conn, CHESSCOM).unwrap().unwrap();
    assert_eq!((mira.last_end_time, mira.synced_at), (None, Some(NOW)));
    // For the account connected, they are saved.
    assert_eq!(try_save(&mut conn, MIRA).unwrap().added, 1);
}

#[test]
fn one_bad_game_saves_nothing_of_its_batch() {
    let mut conn = migrated_memory_db();
    connect(&mut conn, CHESSCOM, ERIK, "Erik", &[], None, NOW).unwrap();
    let good = game("live/1", NOW - 10);
    let bad_cases: Vec<(&str, ImportedGame)> = vec![
        (
            "an id",
            ImportedGame {
                input: GameInput {
                    id: Some(uuid::Uuid::now_v7().to_string()),
                    ..good.input.clone()
                },
                ..good.clone()
            },
        ),
        (
            "not for analysis",
            ImportedGame {
                input: GameInput {
                    mode: "vs_engine".into(),
                    ..good.input.clone()
                },
                ..good.clone()
            },
        ),
        (
            "not finished",
            ImportedGame {
                input: GameInput {
                    status: "in_progress".into(),
                    result: "*".into(),
                    ..good.input.clone()
                },
                ..good.clone()
            },
        ),
        (
            "no result",
            ImportedGame {
                input: GameInput {
                    result: "*".into(),
                    ..good.input.clone()
                },
                ..good.clone()
            },
        ),
        (
            "a blank player",
            ImportedGame {
                input: GameInput {
                    black: " ".into(),
                    ..good.input.clone()
                },
                ..good.clone()
            },
        ),
        (
            "setup not JSON",
            ImportedGame {
                input: GameInput {
                    engine_setup_json: Some("{".into()),
                    ..good.input.clone()
                },
                ..good.clone()
            },
        ),
        (
            "an empty id",
            ImportedGame {
                source_id: String::new(),
                ..good.clone()
            },
        ),
        (
            "an odd id",
            ImportedGame {
                source_id: "live/1'; --".into(),
                ..good.clone()
            },
        ),
        (
            "a long id",
            ImportedGame {
                source_id: "1".repeat(101),
                ..good.clone()
            },
        ),
        (
            "ends before it starts",
            ImportedGame {
                start_time: NOW,
                end_time: NOW - 1,
                ..good.clone()
            },
        ),
        (
            "no time",
            ImportedGame {
                start_time: 0,
                ..good.clone()
            },
        ),
    ];
    for (what, bad) in bad_cases {
        let next = game("live/9", NOW);
        let err = save(
            &mut conn,
            CHESSCOM,
            ERIK,
            &[good.clone(), bad, next.clone()],
            Some(&marker(&next)),
            NOW + 1,
        )
        .expect_err(what);
        assert!(matches!(err, AppError::InvalidInput(_)), "{what}: {err}");
        assert_eq!(ids(&conn, None), Vec::<String>::new(), "{what}");
        let a = account(&conn, CHESSCOM).unwrap().unwrap();
        assert_eq!(
            (a.last_end_time, a.synced_at),
            (None, Some(NOW)),
            "{what}: nothing moved"
        );
    }
    let err = save(
        &mut conn,
        CHESSCOM,
        ERIK,
        &[],
        Some(&Marker {
            end_time: NOW,
            game_id: "a b".into(),
        }),
        NOW,
    )
    .unwrap_err();
    assert!(matches!(err, AppError::InvalidInput(_)));
    let many = vec![good; MAX_GAMES_PER_SAVE + 1];
    assert!(save(&mut conn, CHESSCOM, ERIK, &many, None, NOW).is_err());
    assert!(connect(&mut conn, CHESSCOM, ERIK, "Erik", &many, None, NOW).is_err());
}

#[test]
fn only_known_sites_and_sound_accounts_connect() {
    let mut conn = migrated_memory_db();
    for (source, id, name) in [
        ("lichess.org", ERIK, "Erik"),
        ("", ERIK, "Erik"),
        (CHESSCOM, "", "Erik"),
        (CHESSCOM, "4147 4230", "Erik"),
        (CHESSCOM, ERIK, " "),
        (CHESSCOM, ERIK, &"e".repeat(101)),
    ] {
        let err = connect(&mut conn, source, id, name, &[], None, NOW).unwrap_err();
        assert!(
            matches!(err, AppError::InvalidInput(_)),
            "{source:?} {id:?} {name:?}: {err}"
        );
    }
    assert_eq!(account(&conn, CHESSCOM).unwrap(), None);
    assert!(account(&conn, "lichess.org").is_err());
}

#[test]
fn connecting_another_account_starts_it_from_its_own_latest_game() {
    let mut conn = migrated_memory_db();
    let eriks = game("live/1", NOW - 3000);
    connect(
        &mut conn,
        CHESSCOM,
        ERIK,
        "Erik",
        std::slice::from_ref(&eriks),
        Some(&marker(&eriks)),
        NOW,
    )
    .unwrap();
    let miras = game("live/2", NOW - 5000);
    connect(
        &mut conn,
        CHESSCOM,
        MIRA,
        "Mira",
        std::slice::from_ref(&miras),
        Some(&marker(&miras)),
        NOW + 1,
    )
    .unwrap();
    let a = account(&conn, CHESSCOM).unwrap().unwrap();
    assert_eq!(
        (
            a.account_id.as_str(),
            a.username.as_str(),
            a.last_game_id.as_deref(),
            a.connected_at
        ),
        (MIRA, "Mira", Some("live/2"), NOW + 1),
        "the new account's marker, even though it is older than the old one's"
    );
    // Erik's game stays, and stays Erik's: removing Mira's games leaves it.
    assert_eq!(disconnect(&mut conn, CHESSCOM, true).unwrap(), 1);
    assert_eq!(ids(&conn, Some(GameOpponent::Chesscom)), ["live/1"]);
}

#[test]
fn disconnecting_keeps_or_removes_that_accounts_games_and_nothing_else() {
    for remove in [false, true] {
        let mut conn = migrated_memory_db();
        let here = played_here(&conn);
        let (a, b) = (game("live/1", NOW - 2000), game("live/2", NOW - 1000));
        connect(&mut conn, CHESSCOM, ERIK, "Erik", &[a], None, NOW).unwrap();
        save(&mut conn, CHESSCOM, ERIK, &[b], None, NOW).unwrap();
        let removed = disconnect(&mut conn, CHESSCOM, remove).unwrap();
        assert_eq!(account(&conn, CHESSCOM).unwrap(), None);
        assert_eq!(
            ids(&conn, Some(GameOpponent::Here)),
            std::slice::from_ref(&here),
            "remove {remove}"
        );
        if remove {
            assert_eq!(removed, 2);
            assert_eq!(
                ids(&conn, Some(GameOpponent::Chesscom)),
                Vec::<String>::new()
            );
        } else {
            assert_eq!(removed, 0);
            assert_eq!(
                ids(&conn, Some(GameOpponent::Chesscom)),
                ["live/2", "live/1"]
            );
        }
        // Nothing connected: disconnecting again does nothing.
        assert_eq!(disconnect(&mut conn, CHESSCOM, true).unwrap(), 0);
    }
}

#[test]
fn a_renamed_account_keeps_its_id_and_its_games() {
    let mut conn = migrated_memory_db();
    let g = game("live/1", NOW - 10);
    connect(
        &mut conn,
        CHESSCOM,
        ERIK,
        "erik",
        std::slice::from_ref(&g),
        Some(&marker(&g)),
        NOW,
    )
    .unwrap();
    rename(&conn, CHESSCOM, ERIK, "Erik_The_Red").unwrap();
    let a = account(&conn, CHESSCOM).unwrap().unwrap();
    assert_eq!(
        (
            a.account_id.as_str(),
            a.username.as_str(),
            a.last_game_id.as_deref()
        ),
        (ERIK, "Erik_The_Red", Some("live/1"))
    );
    assert_eq!(ids(&conn, Some(GameOpponent::Chesscom)), ["live/1"]);
    assert!(rename(&conn, CHESSCOM, ERIK, "").is_err());
    // A rename for an account no longer connected changes nothing.
    rename(&conn, CHESSCOM, MIRA, "Mira").unwrap();
    assert_eq!(
        account(&conn, CHESSCOM).unwrap().unwrap().username,
        "Erik_The_Red"
    );
}

#[test]
fn the_games_list_tells_games_played_here_from_games_brought_in() {
    let mut conn = migrated_memory_db();
    let here = played_here(&conn);
    let g = game("live/150000001", NOW - 10);
    connect(&mut conn, CHESSCOM, ERIK, "Erik", &[g], None, NOW).unwrap();
    assert_eq!(
        ids(&conn, Some(GameOpponent::Here)),
        std::slice::from_ref(&here)
    );
    assert_eq!(ids(&conn, Some(GameOpponent::Chesscom)), ["live/150000001"]);
    for opponent in [
        GameOpponent::Computer,
        GameOpponent::Friend,
        GameOpponent::Online,
    ] {
        assert!(
            !ids(&conn, Some(opponent)).contains(&"live/150000001".to_owned()),
            "{opponent:?}"
        );
    }
    let found = list(&conn, 10, 0, None, Some("150000001")).unwrap();
    assert_eq!(found.len(), 1, "found by its Chess.com id");
    // A game played here says nothing about a site.
    let row = list(&conn, 10, 0, Some(GameOpponent::Here), None)
        .unwrap()
        .remove(0);
    assert_eq!(
        (row.source, row.source_id, row.source_details_json),
        (None, None, None)
    );
    let json =
        serde_json::to_value(&list(&conn, 10, 0, Some(GameOpponent::Here), None).unwrap()[0])
            .unwrap();
    assert!(json.get("source").is_none(), "{json}");
    // A game brought in is never offered to continue.
    assert_eq!(
        games::latest_unfinished(&conn, Some(GameOpponent::Chesscom)).unwrap(),
        None
    );
}

#[test]
fn the_database_keeps_where_a_game_came_from() {
    let mut conn = migrated_memory_db();
    let g = game("live/1", NOW - 10);
    connect(&mut conn, CHESSCOM, ERIK, "Erik", &[g], None, NOW).unwrap();
    let insert = |source: &str,
                  source_id: Option<&str>,
                  account: Option<&str>,
                  online: Option<&str>| {
        conn.execute(
            "INSERT INTO games (id, status, mode, white, black, pgn, result, ply_count, created_at, updated_at,
                                source, source_id, source_account, online_game_id)
             VALUES (?1, 'finished', 'analysis', 'A', 'B', '', '1-0', 0, 1, 1, ?2, ?3, ?4, ?5)",
            params![uuid::Uuid::now_v7().to_string(), source, source_id, account, online],
        )
    };
    for (what, result) in [
        ("no id there", insert(CHESSCOM, None, Some(ERIK), None)),
        ("no account", insert(CHESSCOM, Some("live/5"), None, None)),
        (
            "an unknown site",
            insert("elsewhere", Some("live/5"), Some(ERIK), None),
        ),
        (
            "the same game twice",
            insert(CHESSCOM, Some("live/1"), Some(MIRA), None),
        ),
    ] {
        assert!(result.is_err(), "{what} was saved");
    }
    // An online game (as migration 6 lets one be saved) never comes from a site.
    let online = |source: Option<&str>, source_id: Option<&str>, account: Option<&str>| {
        conn.execute(
            "INSERT INTO games (id, status, mode, white, black, engine_setup, pgn, result, ply_count, created_at, updated_at,
                                source, source_id, source_account, online_game_id)
             VALUES (?1, 'finished', 'two_player', 'You', 'Friend', '{\"opponent\":\"online\"}', '', '1-0', 0, 1, 1,
                     ?2, ?3, ?4, ?5)",
            params![uuid::Uuid::now_v7().to_string(), source, source_id, account, format!("{:032x}", uuid::Uuid::now_v7().as_u128())],
        )
    };
    let err = online(Some(CHESSCOM), Some("live/5"), Some(ERIK)).unwrap_err();
    assert!(
        err.to_string()
            .contains("a game from another site has its site, its id there and its account (and an online game none of them)"),
        "{err}"
    );
    online(None, None, None).expect("the same online game without a site is saved");
    for change in [
        "UPDATE games SET source = NULL WHERE source IS NOT NULL",
        "UPDATE games SET source_id = 'live/9' WHERE source IS NOT NULL",
        "UPDATE games SET source_account = '1' WHERE source IS NOT NULL",
    ] {
        let err = conn.execute(change, []).unwrap_err();
        assert!(
            err.to_string().contains("a game keeps where it came from"),
            "{change}: {err}"
        );
    }
    // A game played here never becomes one from a site.
    let here = played_here(&conn);
    let err = conn
        .execute(
            "UPDATE games SET source = 'chesscom', source_id = 'live/8', source_account = ?1 WHERE id = ?2",
            params![ERIK, here],
        )
        .unwrap_err();
    assert!(
        err.to_string().contains("a game keeps where it came from"),
        "{err}"
    );
}

#[test]
fn connecting_brings_in_at_most_the_30_most_recent_games() {
    let mut conn = migrated_memory_db();
    let many: Vec<ImportedGame> = (0..31)
        .map(|i| game(&format!("live/{i}"), NOW - 1000 + i))
        .collect();
    let err = connect(&mut conn, CHESSCOM, ERIK, "Erik", &many, None, NOW).unwrap_err();
    assert!(matches!(err, AppError::InvalidInput(_)), "{err}");
    assert_eq!(account(&conn, CHESSCOM).unwrap(), None);
    assert_eq!(ids(&conn, None), Vec::<String>::new());
    let counts = connect(&mut conn, CHESSCOM, ERIK, "Erik", &many[1..], None, NOW).unwrap();
    assert_eq!(counts.added, 30);
}

#[test]
fn the_same_account_connected_again_under_a_new_name_goes_on_where_it_was() {
    let mut conn = migrated_memory_db();
    let first = game("live/1", NOW - 5000);
    connect(
        &mut conn,
        CHESSCOM,
        ERIK,
        "erik",
        std::slice::from_ref(&first),
        Some(&marker(&first)),
        NOW,
    )
    .unwrap();
    let synced = game("live/2", NOW - 3000);
    save(
        &mut conn,
        CHESSCOM,
        ERIK,
        std::slice::from_ref(&synced),
        Some(&marker(&synced)),
        NOW + 1,
    )
    .unwrap();
    // Renamed on Chess.com and looked up again: its latest game is newer than
    // the last sync, but the games between must still come with the next sync.
    let latest = game("live/9", NOW - 1000);
    let counts = connect(
        &mut conn,
        CHESSCOM,
        ERIK,
        "Erik_The_Red",
        std::slice::from_ref(&latest),
        Some(&marker(&latest)),
        NOW + 2,
    )
    .unwrap();
    assert_eq!(counts, ImportCounts::default(), "only the new name");
    let a = account(&conn, CHESSCOM).unwrap().unwrap();
    assert_eq!(
        (
            a.username.as_str(),
            a.last_end_time,
            a.last_game_id.as_deref(),
            a.connected_at
        ),
        ("Erik_The_Red", Some(NOW - 3000), Some("live/2"), NOW),
        "where the sync was, and when it was first connected"
    );
    // Its latest game is not saved now (deleted before the next sync, it would
    // come back): it comes with that sync, once.
    assert_eq!(
        ids(&conn, Some(GameOpponent::Chesscom)),
        ["live/2", "live/1"]
    );
    let between = game("live/5", NOW - 2000);
    let counts = save(
        &mut conn,
        CHESSCOM,
        ERIK,
        &[between, latest.clone()],
        Some(&marker(&latest)),
        NOW + 3,
    )
    .unwrap();
    assert_eq!(counts.added, 2);
    assert_eq!(
        ids(&conn, Some(GameOpponent::Chesscom)),
        ["live/9", "live/5", "live/2", "live/1"]
    );
}

#[test]
fn keeping_games_for_some_years_never_removes_games_from_a_site() {
    let mut conn = migrated_memory_db();
    let year = 365 * 86_400_000;
    let mut old_here = game("x", NOW).input;
    old_here.mode = "vs_engine".into();
    old_here.engine_setup_json = None;
    let here = games::save(&conn, &old_here, NOW - 3 * year).unwrap();
    // The latest Chess.com game, played three years ago.
    let old = game("live/1", NOW - 3 * year);
    connect(
        &mut conn,
        CHESSCOM,
        ERIK,
        "Erik",
        std::slice::from_ref(&old),
        Some(&marker(&old)),
        NOW,
    )
    .unwrap();
    assert_eq!(games::count_finished_older_than(&conn, 1, NOW).unwrap(), 1);
    assert_eq!(games::purge_finished_older_than(&conn, 1, NOW).unwrap(), 1);
    assert_eq!(
        ids(&conn, None),
        ["live/1"],
        "{here} went, the Chess.com game stayed"
    );
}

#[test]
fn one_game_listed_twice_in_one_save_is_saved_once() {
    let mut conn = migrated_memory_db();
    connect(&mut conn, CHESSCOM, ERIK, "Erik", &[], None, NOW).unwrap();
    let g = game("live/1", NOW - 10);
    let counts = save(&mut conn, CHESSCOM, ERIK, &[g.clone(), g], None, NOW).unwrap();
    assert_eq!(
        counts,
        ImportCounts {
            added: 1,
            already: 1
        }
    );
    assert_eq!(ids(&conn, None), ["live/1"]);
}

#[test]
fn a_game_between_two_connected_accounts_is_kept_once_with_the_first() {
    // Erik and Mira played each other: the game is in both their archives.
    let mut conn = migrated_memory_db();
    let theirs = game("live/7", NOW - 10);
    connect(&mut conn, CHESSCOM, ERIK, "Erik", &[], None, NOW).unwrap();
    save(
        &mut conn,
        CHESSCOM,
        ERIK,
        std::slice::from_ref(&theirs),
        None,
        NOW,
    )
    .unwrap();
    connect(&mut conn, CHESSCOM, MIRA, "Mira", &[], None, NOW).unwrap();
    let counts = save(
        &mut conn,
        CHESSCOM,
        MIRA,
        std::slice::from_ref(&theirs),
        None,
        NOW,
    )
    .unwrap();
    assert_eq!(
        counts,
        ImportCounts {
            added: 0,
            already: 1
        }
    );
    assert_eq!(ids(&conn, None), ["live/7"]);
    // It stays Erik's: removing Mira's games leaves it.
    assert_eq!(disconnect(&mut conn, CHESSCOM, true).unwrap(), 0);
    assert_eq!(ids(&conn, None), ["live/7"]);
}

#[test]
fn connecting_again_after_keeping_the_games_brings_no_second_copy() {
    let mut conn = migrated_memory_db();
    let latest = game("daily/1086871272", NOW - 10);
    for _ in 0..2 {
        connect(
            &mut conn,
            CHESSCOM,
            ERIK,
            "Erik",
            std::slice::from_ref(&latest),
            Some(&marker(&latest)),
            NOW,
        )
        .unwrap();
        disconnect(&mut conn, CHESSCOM, false).unwrap();
    }
    assert_eq!(ids(&conn, None), ["daily/1086871272"]);
}

#[test]
fn a_live_game_and_a_daily_game_with_the_same_number_are_two_games() {
    // Chess.com numbers live and daily games separately; the id keeps which
    // ("https://www.chess.com/game/live/5" and ".../game/daily/5", as its
    // archives write every game's address, 2007 to 2026).
    let mut conn = migrated_memory_db();
    connect(&mut conn, CHESSCOM, ERIK, "Erik", &[], None, NOW).unwrap();
    let both = [game("live/5", NOW - 20), game("daily/5", NOW - 10)];
    let counts = save(&mut conn, CHESSCOM, ERIK, &both, None, NOW).unwrap();
    assert_eq!(counts.added, 2);
    assert_eq!(ids(&conn, None), ["daily/5", "live/5"]);
}

#[test]
fn the_next_sync_starts_after_the_newest_game_in_the_order_of_end_time_then_id() {
    let mut conn = migrated_memory_db();
    connect(&mut conn, CHESSCOM, ERIK, "Erik", &[], None, NOW).unwrap();
    let marker_at = |id: &str| Marker {
        end_time: NOW - 10,
        game_id: id.into(),
    };
    let kept = |conn: &Connection| account(conn, CHESSCOM).unwrap().unwrap().last_game_id;
    save(
        &mut conn,
        CHESSCOM,
        ERIK,
        &[],
        Some(&marker_at("live/5")),
        NOW,
    )
    .unwrap();
    // The same second: a later id moves it on, an earlier one never moves it back.
    save(
        &mut conn,
        CHESSCOM,
        ERIK,
        &[],
        Some(&marker_at("live/6")),
        NOW,
    )
    .unwrap();
    assert_eq!(kept(&conn).as_deref(), Some("live/6"));
    save(
        &mut conn,
        CHESSCOM,
        ERIK,
        &[],
        Some(&marker_at("daily/9")),
        NOW,
    )
    .unwrap();
    assert_eq!(kept(&conn).as_deref(), Some("live/6"));
}

#[test]
fn looking_up_the_same_account_again_leaves_when_it_was_last_synced() {
    let mut conn = migrated_memory_db();
    connect(&mut conn, CHESSCOM, ERIK, "erik", &[], None, NOW).unwrap();
    save(&mut conn, CHESSCOM, ERIK, &[], None, NOW + 5).unwrap();
    // Renamed and looked up again later: nothing was synced then.
    connect(
        &mut conn,
        CHESSCOM,
        ERIK,
        "Erik_The_Red",
        &[],
        None,
        NOW + 99,
    )
    .unwrap();
    let a = account(&conn, CHESSCOM).unwrap().unwrap();
    assert_eq!(
        (a.username.as_str(), a.synced_at),
        ("Erik_The_Red", Some(NOW + 5))
    );
}

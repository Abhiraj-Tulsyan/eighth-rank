//! "Report an issue" and "Request a feature": the report holds the person's
//! words and only the version, system and processor type; it reaches the
//! relay's `/issue` as shown; every answer of the relay (docs/error-reports.md)
//! has its outcome.

use super::*;

use std::io::Write as _;
use std::net::TcpListener;
use std::time::Instant;

use crate::error_reports::tests::read_request;

fn app() -> UserReportApp {
    UserReportApp {
        version: "0.6.0".into(),
        os: "windows".into(),
        arch: "x86_64".into(),
    }
}

/// Answers one request at `/issue` with `status` and `body`; returns what it received.
fn relay_once(status: u16, body: &'static str) -> (String, std::thread::JoinHandle<String>) {
    crate::error_reports::tests::relay_at("/issue", status, body)
}

fn report() -> UserReport {
    prepare(
        app(),
        UserReportKind::Issue,
        "The clock does not stop",
        "After the mate\r\nthe clock ran on.",
        false,
    )
    .unwrap()
}

#[test]
fn a_report_holds_the_words_and_only_the_version_system_and_processor() {
    let report = prepare(
        app(),
        UserReportKind::Issue,
        "  Clock\tkeeps\nrunning  ",
        "\n\nAfter the mate\r\nthe clock ran on.\rStill.\n\n",
        true,
    )
    .unwrap();
    assert_eq!(report.title, "Clock keeps running");
    assert_eq!(
        report.description,
        "After the mate\nthe clock ran on.\nStill."
    );
    assert!(report.test);
    // The documented shape, field by field: nothing else is in it (and no kind: 0.6.0's shape).
    assert_eq!(
        serde_json::to_value(&report).unwrap(),
        serde_json::json!({
            "schema": 1,
            "app": { "version": "0.6.0", "os": "windows", "arch": "x86_64" },
            "title": "Clock keeps running",
            "description": "After the mate\nthe clock ran on.\nStill.",
            "test": true
        })
    );

    let here = about("0.6.0");
    assert_eq!(here.version, "0.6.0");
    assert!(["windows", "macos", "linux"].contains(&here.os.as_str()));
    assert!(["x86_64", "aarch64"].contains(&here.arch.as_str()));
}

#[test]
fn a_feature_request_says_so_and_a_report_without_a_kind_is_an_issue() {
    let feature = prepare(
        app(),
        UserReportKind::Feature,
        " Endgames on the clock ",
        "I lose won endgames\r\nwhen time runs low.",
        false,
    )
    .unwrap();
    assert_eq!(
        serde_json::to_value(&feature).unwrap(),
        serde_json::json!({
            "schema": 1,
            "kind": "feature",
            "app": { "version": "0.6.0", "os": "windows", "arch": "x86_64" },
            "title": "Endgames on the clock",
            "description": "I lose won endgames\nwhen time runs low.",
            "test": false
        })
    );
    // Read back as sent; a body without a kind (0.6.0's) is an issue.
    let sent: UserReport = serde_json::from_value(serde_json::to_value(&feature).unwrap()).unwrap();
    assert_eq!(sent, feature);
    let old: UserReport = serde_json::from_value(serde_json::json!({
        "schema": 1,
        "app": { "version": "0.6.0", "os": "windows", "arch": "x86_64" },
        "title": "t",
        "description": "d",
        "test": false
    }))
    .unwrap();
    assert_eq!(old.kind, UserReportKind::Issue);
    assert_eq!(UserReportKind::default(), UserReportKind::Issue);
    // The window's names for the kinds.
    assert_eq!(
        serde_json::to_value(UserReportKind::Issue).unwrap(),
        "issue"
    );
    assert_eq!(
        serde_json::from_value::<UserReportKind>(serde_json::json!("feature")).unwrap(),
        UserReportKind::Feature
    );
    assert!(serde_json::from_value::<UserReportKind>(serde_json::json!("bug")).is_err());
}

#[test]
fn a_feature_request_reaches_the_relay_as_shown() {
    let feature = prepare(
        app(),
        UserReportKind::Feature,
        "Endgames on the clock",
        "Practise them.",
        true,
    )
    .unwrap();
    let (url, relay) = relay_once(
        201,
        r#"{"issue":322,"url":"https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/322"}"#,
    );
    assert_eq!(
        send_to(&url, &feature, Duration::from_secs(10)),
        UserReportOutcome::Sent {
            issue: 322,
            url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/322".into()
        }
    );
    let request = relay.join().unwrap();
    let (head, body) = request.split_once("\r\n\r\n").unwrap();
    assert!(head.starts_with("POST /issue HTTP/1.1"), "{head}");
    let received: serde_json::Value = serde_json::from_str(body).unwrap();
    assert_eq!(received["kind"], "feature");
    assert_eq!(
        serde_json::from_value::<UserReport>(received).unwrap(),
        feature
    );
}

#[test]
fn hidden_characters_are_removed_and_tabs_and_line_breaks_kept_in_the_description() {
    let hidden = "a\u{0}b\u{1b}[31mc\u{7f}d\u{85}e\u{202e}f\u{2066}g\u{2069}h";
    assert_eq!(clean_title(hidden), "ab[31mcdefgh");
    assert_eq!(clean_description(hidden), "ab[31mcdefgh");
    assert_eq!(clean_description("one\ttwo\nthree"), "one\ttwo\nthree");
    // Not hidden: other languages, emoji, joiners inside emoji, no-break spaces.
    let words = "शतरंज ♞ 👩\u{200d}👧 é non\u{a0}breaking";
    assert_eq!(clean_title(words), words);
    assert_eq!(clean_description(words), words);
}

#[test]
fn the_limits_are_counted_in_characters_not_bytes() {
    let title = "🙂".repeat(MAX_TITLE);
    let description = "♞".repeat(MAX_DESCRIPTION);
    let ok = prepare(app(), UserReportKind::Feature, &title, &description, false).unwrap();
    assert_eq!(ok.title.chars().count(), MAX_TITLE);
    assert_eq!(ok.description.chars().count(), MAX_DESCRIPTION);

    for (title, description) in [
        (format!("{title}🙂"), "x".to_owned()),
        ("x".to_owned(), format!("{description}♞")),
        ("".to_owned(), "x".to_owned()),
        (" \t\n ".to_owned(), "x".to_owned()),
        ("x".to_owned(), "".to_owned()),
        ("x".to_owned(), "\n \r\n\t".to_owned()),
        ("\u{202e}".to_owned(), "x".to_owned()),
    ] {
        for kind in [UserReportKind::Issue, UserReportKind::Feature] {
            let err = prepare(app(), kind, &title, &description, false).unwrap_err();
            assert!(
                matches!(err, AppError::InvalidInput(_)),
                "{kind:?} {title:?} {description:?}"
            );
        }
    }
}

#[test]
fn the_relays_issue_address_is_next_to_its_report_address() {
    assert_eq!(
        issue_url(super::super::RELAY_URL),
        "https://error-reports.eighth-rank-1.workers.dev/issue"
    );
    assert_eq!(
        issue_url("http://127.0.0.1:9/report"),
        "http://127.0.0.1:9/issue"
    );
    assert_eq!(issue_url("http://127.0.0.1:9/"), "http://127.0.0.1:9/issue");
    assert_eq!(issue_url("http://127.0.0.1:9"), "http://127.0.0.1:9/issue");
}

#[test]
fn a_report_reaches_the_relay_as_shown_and_the_issue_comes_back() {
    let report = report();
    let (url, relay) = relay_once(
        201,
        r#"{"issue":321,"url":"https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/321"}"#,
    );
    assert_eq!(
        send_to(&url, &report, Duration::from_secs(10)),
        UserReportOutcome::Sent {
            issue: 321,
            url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/321".into()
        }
    );
    let request = relay.join().unwrap();
    let (head, body) = request.split_once("\r\n\r\n").unwrap();
    assert!(head.starts_with("POST /issue HTTP/1.1"), "{head}");
    let received: UserReport = serde_json::from_str(body).unwrap();
    assert_eq!(received, report, "exactly the report shown");
    // Nothing else about the computer goes with it.
    for header in head.lines().skip(1) {
        let name = header.split(':').next().unwrap().to_ascii_lowercase();
        assert!(
            [
                "host",
                "user-agent",
                "content-type",
                "content-length",
                "accept",
                "accept-encoding"
            ]
            .contains(&name.as_str()),
            "unexpected header {header}"
        );
    }
    assert!(
        head.to_lowercase().contains("user-agent: 8th-rank/0.6.0"),
        "{head}"
    );
}

#[test]
fn every_answer_of_the_relay_has_its_outcome() {
    let cases: [(u16, &'static str, UserReportOutcome); 9] = [
        (
            429,
            r#"{"error":"too many reports","limit":"minute"}"#,
            UserReportOutcome::TooMany {
                limit: ReportLimit::Now,
            },
        ),
        (
            429,
            r#"{"error":"too many reports from you today","limit":"sender"}"#,
            UserReportOutcome::TooMany {
                limit: ReportLimit::You,
            },
        ),
        (
            429,
            r#"{"error":"too many reports today","limit":"day"}"#,
            UserReportOutcome::TooMany {
                limit: ReportLimit::Today,
            },
        ),
        (
            429,
            "not json",
            UserReportOutcome::TooMany {
                limit: ReportLimit::Now,
            },
        ),
        (
            400,
            r#"{"error":"title is not valid"}"#,
            UserReportOutcome::Refused {
                reason: "title is not valid".into(),
            },
        ),
        (
            413,
            "<html>too large</html>",
            UserReportOutcome::Refused {
                reason: "status 413".into(),
            },
        ),
        (
            503,
            r#"{"error":"new issue: GitHub answered 502"}"#,
            UserReportOutcome::Unavailable,
        ),
        (
            201,
            r#"{"issue":"not a number"}"#,
            UserReportOutcome::Unavailable,
        ),
        (500, "", UserReportOutcome::Unavailable),
    ];
    for (status, body, expected) in cases {
        let (url, relay) = relay_once(status, body);
        assert_eq!(
            send_to(&url, &report(), Duration::from_secs(10)),
            expected,
            "{status} {body}"
        );
        relay.join().unwrap();
    }
}

#[test]
fn no_relay_is_offline_and_a_silent_one_is_left_after_the_timeout() {
    // Nothing listening: offline, or the relay is down.
    // Port 1: nothing listens there and only root may open it, so it is refused, and no other test
    // thread can take it (a port freed by this test could be handed to another test's server).
    let url = "http://127.0.0.1:1/issue".to_string();
    assert_eq!(
        send_to(&url, &report(), Duration::from_secs(10)),
        UserReportOutcome::Offline
    );

    // A relay that takes the report and never answers.
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/issue", listener.local_addr().unwrap());
    let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();
    let silent = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        read_request(&mut stream);
        let _ = done_rx.recv(); // holds the connection open until the test is done
    });
    let started = Instant::now();
    assert_eq!(
        send_to(&url, &report(), Duration::from_millis(500)),
        UserReportOutcome::Offline
    );
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "{:?}",
        started.elapsed()
    );
    done_tx.send(()).unwrap();
    silent.join().unwrap();
}

#[test]
fn an_answer_cut_off_before_its_end_is_unavailable() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/issue", listener.local_addr().unwrap());
    let relay = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        read_request(&mut stream);
        // Says 100 bytes, sends 9, and closes.
        write!(
            stream,
            "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{{\"issue\":"
        )
        .unwrap();
    });
    assert_eq!(
        send_to(&url, &report(), Duration::from_secs(10)),
        UserReportOutcome::Unavailable
    );
    relay.join().unwrap();
}

#[test]
fn the_outcome_reaches_the_window_in_the_shape_of_the_bindings() {
    let json = |o: UserReportOutcome| serde_json::to_value(o).unwrap();
    assert_eq!(
        json(UserReportOutcome::Sent {
            issue: 7,
            url: "u".into()
        }),
        serde_json::json!({ "kind": "sent", "issue": 7, "url": "u" })
    );
    assert_eq!(
        json(UserReportOutcome::Offline),
        serde_json::json!({ "kind": "offline" })
    );
    assert_eq!(
        json(UserReportOutcome::TooMany {
            limit: ReportLimit::You
        }),
        serde_json::json!({ "kind": "tooMany", "limit": "you" })
    );
    assert_eq!(
        json(UserReportOutcome::Refused { reason: "r".into() }),
        serde_json::json!({ "kind": "refused", "reason": "r" })
    );
    assert_eq!(
        json(UserReportOutcome::Unavailable),
        serde_json::json!({ "kind": "unavailable" })
    );
}

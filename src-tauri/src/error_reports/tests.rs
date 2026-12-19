//! Error reports: nothing personal leaves the computer, the same error has the
//! same fingerprint everywhere, the limits of docs/error-reports.md hold, and
//! the report reaches the relay exactly as shown.

use super::*;

use std::io::{Read, Write as _};
use std::net::TcpListener;

fn app() -> ReportApp {
    ReportApp {
        version: "0.3.1".into(),
        os: "linux".into(),
        os_version: "ubuntu 24.04".into(),
        arch: "x86_64".into(),
        install_kind: InstallKind::AppImage,
    }
}

fn someone() -> Personal {
    Personal {
        // path-ok: text the scrubber removes from reports, never joined
        home: Some("/home/asha".into()),
        user: Some("asha".into()),
    }
}

fn someone_on_windows() -> Personal {
    Personal {
        home: Some(r"C:\Users\Asha Rao".into()),
        user: Some("Asha Rao".into()),
    }
}

// ---------------------------------------------------------------------------
// Nothing personal
// ---------------------------------------------------------------------------

#[test]
fn the_home_folder_and_user_name_are_removed() {
    let cases = [
        (
            someone(),
            "could not open /home/asha/Documents/games.pgn for asha",
            "could not open ~/Documents/games.pgn for <user>",
        ),
        (
            someone_on_windows(),
            r"could not open C:\Users\Asha Rao\Documents\games.pgn (Asha Rao)",
            "could not open ~/Documents/games.pgn (<user>)",
        ),
        // The name inside a longer word stays (it is not the name).
        (someone(), "ashaphalt", "ashaphalt"),
    ];
    for (personal, text, expected) in cases {
        let scrubbed = scrub(text, &personal);
        assert_eq!(scrubbed.replace('\\', "/"), expected, "{text}");
    }
}

#[test]
fn other_paths_addresses_and_tokens_are_removed_and_the_apps_own_files_kept() {
    let nobody = Personal::default();
    let cases = [
        // Somebody else's home, any system.
        ("open /home/bob/x.pgn", "open <path>"),
        ("open /Users/bob/x.pgn", "open <path>"),
        (r"open C:\Users\bob\x.pgn", "open <path>"),
        ("open /root/x", "open <path>"),
        // E-mail addresses and tokens.
        ("mail asha.rao@example.com now", "mail <e-mail> now"),
        (
            "key ghp_0123456789abcdefghijklmnopqrstuvwxyzAB used",
            "key <token> used",
        ),
        // The app's own sources and bundled files keep their place in the app.
        (
            "at EvalBar (/build/eighth-rank/src/features/analysis/EvalBar.tsx:42:13)",
            "at EvalBar (src/features/analysis/EvalBar.tsx:42:13)",
        ),
        (
            "at f (tauri://localhost/assets/index-D3x9.js:1:2345)",
            "at f (assets/index-D3x9.js:1:2345)",
        ),
        (
            r"at D:\a\eighth-rank\src-tauri\src\updates.rs:12:5",
            "at src-tauri/src/updates.rs:12:5",
        ),
        // A library's file: its name and place in the library, not the folder.
        // path-ok: a stack-trace line, scrubbed as text
        (
            "/home/runner/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/ureq-3.6.0/src/lib.rs:7",
            "<cargo>/ureq-3.6.0/src/lib.rs:7",
        ),
        // Ordinary words stay.
        (
            "Cannot read properties of undefined (reading 'score')",
            "Cannot read properties of undefined (reading 'score')",
        ),
    ];
    for (text, expected) in cases {
        assert_eq!(scrub(text, &nobody), expected, "{text}");
    }
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

#[test]
fn a_report_keeps_to_the_limits_of_the_format() {
    // Words, not one long run (a long run of letters is taken for a token).
    let message = format!("line one\nline two {}", "word ".repeat(400));
    let stack: String = (0..100)
        .map(|i| format!("at f{i} (src/a.ts:{i}:1)   \n\n"))
        .collect();
    let report = prepare(
        app(),
        ReportKind::Js,
        "Analysis Board!",
        &message,
        &stack,
        &someone(),
        false,
    );
    assert_eq!(report.schema, 1);
    assert_eq!(report.error.module, "analysis-board");
    assert!(!report.error.message.contains('\n'), "one line");
    assert_eq!(report.error.message.chars().count(), MAX_MESSAGE);
    assert!(report.error.message.ends_with('…'));
    assert_eq!(report.error.stack.lines().count(), MAX_STACK_LINES);
    assert!(report.error.stack.len() <= MAX_STACK);
    assert!(
        report.error.stack.lines().all(|l| l == l.trim_end()),
        "no trailing spaces"
    );
    assert_eq!(report.error.fingerprint.len(), 16);
    assert!(
        report
            .error
            .fingerprint
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    );
    assert!(!report.test);
    // An empty module name still names something.
    let unnamed = prepare(app(), ReportKind::Js, "!!", "m", "", &someone(), true);
    assert_eq!(unnamed.error.module, "app");
    assert!(unnamed.test);
}

#[test]
fn the_report_is_written_in_the_documented_shape() {
    let report = prepare(
        app(),
        ReportKind::Render,
        "analysis",
        "boom",
        "at A (src/a.tsx:1:2)",
        &someone(),
        false,
    );
    let json = serde_json::to_value(&report).unwrap();
    let keys = |v: &serde_json::Value| {
        let mut k: Vec<String> = v.as_object().unwrap().keys().cloned().collect();
        k.sort();
        k
    };
    assert_eq!(keys(&json), ["app", "error", "schema", "test"]);
    assert_eq!(
        keys(&json["app"]),
        ["arch", "installKind", "os", "osVersion", "version"]
    );
    assert_eq!(
        keys(&json["error"]),
        ["fingerprint", "kind", "message", "module", "stack"]
    );
    assert_eq!(json["error"]["kind"], "render");
    assert_eq!(json["app"]["installKind"], "appImage");
    // And read back exactly (a report kept for later is the one shown).
    let back: Report = serde_json::from_value(json).unwrap();
    assert_eq!(back, report);
}

#[test]
fn the_same_error_has_the_same_fingerprint_on_any_computer_and_version() {
    let at = |line: u32| {
        format!(
            "at EvalBar (src/features/analysis/EvalBar.tsx:{line}:13)\nat Board (src/b.tsx:{line}:1)"
        )
    };
    let one = prepare(
        app(),
        ReportKind::Js,
        "analysis",
        "index 3 out of range for length 2",
        &at(42),
        &someone(),
        false,
    );
    let mut other_app = app();
    other_app.version = "0.4.0".into();
    other_app.os = "windows".into();
    let two = prepare(
        other_app,
        ReportKind::Js,
        "analysis",
        "index 7 out of range for length 5",
        &at(57),
        &someone_on_windows(),
        false,
    );
    assert_eq!(
        one.error.fingerprint, two.error.fingerprint,
        "numbers and line numbers do not count"
    );

    let fp =
        |kind, module: &str, message: &str, stack: &str| fingerprint(kind, module, message, stack);
    let base = fp(ReportKind::Js, "analysis", "boom", "at A (src/a.ts:1:1)");
    assert_eq!(
        base,
        fp(ReportKind::Js, "analysis", "boom", "at A (src/a.ts:9:9)")
    );
    assert_eq!(
        fp(ReportKind::Js, "analysis", "no 'x' here", ""),
        fp(ReportKind::Js, "analysis", "no 'y' here", ""),
        "quoted text does not count"
    );
    for different in [
        fp(
            ReportKind::Render,
            "analysis",
            "boom",
            "at A (src/a.ts:1:1)",
        ),
        fp(ReportKind::Js, "play", "boom", "at A (src/a.ts:1:1)"),
        fp(ReportKind::Js, "analysis", "bang", "at A (src/a.ts:1:1)"),
        fp(ReportKind::Js, "analysis", "boom", "at B (src/a.ts:1:1)"),
    ] {
        assert_ne!(base, different);
    }
}

#[test]
fn a_panic_report_names_the_module_and_keeps_only_the_apps_own_frames() {
    let backtrace = "   0: std::backtrace::Backtrace::force_capture\n   \
                     1: eighth_rank_lib::updates::run_install::{{closure}}\n             \
                     at ./src/updates.rs:520:9\n   \
                     2: tokio::runtime::task::harness::poll\n   \
                     3: eighth_rank_lib::commands::update_install\n";
    let report = panic_report(
        app(),
        "called `Option::unwrap()` on a `None` value",
        Some(("src/updates.rs", 512, 30)),
        backtrace,
        &someone(),
        false,
    );
    assert_eq!(report.error.kind, ReportKind::Panic);
    assert_eq!(report.error.module, "updates");
    assert_eq!(
        report.error.stack,
        "at src/updates.rs:512:30\n\
         at eighth_rank_lib::updates::run_install::{{closure}}\n\
         at eighth_rank_lib::commands::update_install"
    );
    let engine = panic_report(
        app(),
        "x",
        Some(("src/engine/mod.rs", 1, 1)),
        "",
        &someone(),
        false,
    );
    assert_eq!(engine.error.module, "engine");
    let nowhere = panic_report(app(), "x", None, "", &someone(), false);
    assert_eq!(nowhere.error.module, "rust");
}

// ---------------------------------------------------------------------------
// Waiting reports and what was sent
// ---------------------------------------------------------------------------

#[test]
fn a_panic_is_kept_until_the_person_decides_and_each_error_is_offered_once_per_version() {
    let dir = tempfile::tempdir().unwrap();
    let first = prepare(
        app(),
        ReportKind::Panic,
        "updates",
        "one",
        "",
        &someone(),
        false,
    );
    let second = prepare(
        app(),
        ReportKind::Panic,
        "engine",
        "two",
        "",
        &someone(),
        false,
    );
    assert!(
        pending(dir.path()).is_empty(),
        "no folder yet: nothing waiting"
    );

    keep_pending(dir.path(), &first).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));
    keep_pending(dir.path(), &second).unwrap();
    assert_eq!(
        pending(dir.path()),
        [first.clone(), second.clone()],
        "oldest first"
    );

    // A file that is not a report is skipped, not an error.
    std::fs::write(
        dir.path()
            .join(PENDING_DIR)
            .join("pending")
            .join("junk.json"),
        b"{",
    )
    .unwrap();
    assert_eq!(pending(dir.path()).len(), 2);

    forget(dir.path(), &first.error.fingerprint).unwrap();
    forget(dir.path(), &first.error.fingerprint).unwrap(); // already gone: fine
    assert_eq!(pending(dir.path()), std::slice::from_ref(&second));

    // A fingerprint is a file name only after it is checked.
    for bad in ["../../etc/passwd", "ABCDEF0123456789", "short"] {
        assert!(forget(dir.path(), bad).is_err(), "{bad}");
    }

    assert!(!was_sent(dir.path(), &second));
    mark_sent(dir.path(), &second).unwrap();
    assert!(was_sent(dir.path(), &second));
    let mut newer = second.clone();
    newer.app.version = "0.4.0".into();
    assert!(
        !was_sent(dir.path(), &newer),
        "again in a newer version: offered again"
    );
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

/// Reads one HTTP request (head and body) from `stream`.
pub(crate) fn read_request(stream: &mut std::net::TcpStream) -> String {
    let mut request = Vec::new();
    let mut buf = [0u8; 4096];
    loop {
        let n = stream.read(&mut buf).unwrap();
        request.extend_from_slice(&buf[..n]);
        let text = String::from_utf8_lossy(&request);
        if let Some((head, rest)) = text.split_once("\r\n\r\n") {
            let length: usize = head
                .lines()
                .find_map(|l| {
                    l.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .map(|v| v.trim().parse().unwrap())
                })
                .unwrap_or(0);
            if rest.len() >= length {
                break;
            }
        }
        if n == 0 {
            break;
        }
    }
    String::from_utf8(request).unwrap()
}

/// A stand-in relay at `path` on this computer: answers one request with
/// `status` and `body`; returns its address and, once joined, what it received.
pub(crate) fn relay_at(
    path: &str,
    status: u16,
    body: &'static str,
) -> (String, std::thread::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}{path}", listener.local_addr().unwrap());
    let thread = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let request = read_request(&mut stream);
        write!(
            stream,
            "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        request
    });
    (url, thread)
}

/// Answers one request at `/report` with `status` and `body`; returns what it received.
fn relay_once(status: u16, body: &'static str) -> (String, std::thread::JoinHandle<String>) {
    relay_at("/report", status, body)
}

#[test]
fn a_report_reaches_the_relay_exactly_as_shown_and_the_issue_comes_back() {
    let report = prepare(
        app(),
        ReportKind::Js,
        "analysis",
        "boom",
        "at A (src/a.ts:1:2)",
        &someone(),
        true,
    );
    let (url, relay) = relay_once(
        201,
        r#"{"issue":123,"url":"https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/123","repeat":false}"#,
    );
    let sent = send_to(&url, &report).unwrap();
    assert_eq!(
        sent,
        ReportSent {
            issue: 123,
            url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/123".into(),
            repeat: false,
        }
    );
    let request = relay.join().unwrap();
    let (head, body) = request.split_once("\r\n\r\n").unwrap();
    assert!(head.starts_with("POST /report HTTP/1.1"), "{head}");
    let received: Report = serde_json::from_str(body).unwrap();
    assert_eq!(received, report, "exactly the report shown");
    // Nothing else about the computer goes with it.
    let headers: Vec<String> = head
        .lines()
        .skip(1)
        .map(|l| l.split(':').next().unwrap().to_ascii_lowercase())
        .collect();
    for header in &headers {
        assert!(
            [
                "host",
                "user-agent",
                "content-type",
                "content-length",
                "accept",
                "accept-encoding"
            ]
            .contains(&header.as_str()),
            "unexpected header {header}"
        );
    }
    assert!(
        head.to_lowercase().contains("user-agent: 8th-rank/0.3.1"),
        "{head}"
    );
}

#[test]
fn a_repeat_and_the_relays_refusals_are_told_apart() {
    let report = prepare(
        app(),
        ReportKind::Js,
        "analysis",
        "boom",
        "",
        &someone(),
        false,
    );

    let (url, relay) = relay_once(
        200,
        r#"{"issue":7,"url":"https://github.com/x/y/issues/7","repeat":true}"#,
    );
    assert!(send_to(&url, &report).unwrap().repeat);
    relay.join().unwrap();

    let (url, relay) = relay_once(429, r#"{"error":"too many reports"}"#);
    let err = send_to(&url, &report).unwrap_err().to_string();
    assert!(err.contains("too many reports were sent just now"), "{err}");
    relay.join().unwrap();

    let (url, relay) = relay_once(400, r#"{"error":"error.module: bad"}"#);
    let err = send_to(&url, &report).unwrap_err().to_string();
    assert!(
        err.contains("refused the report (error.module: bad)"),
        "{err}"
    );
    relay.join().unwrap();

    let (url, relay) = relay_once(503, "not json");
    let err = send_to(&url, &report).unwrap_err().to_string();
    assert!(err.contains("status 503"), "{err}");
    relay.join().unwrap();

    // Nothing listening: offline, or the relay is down.
    // Port 1: nothing listens there and only root may open it, so it is refused, and no other test
    // thread can take it (a port freed by this test could be handed to another test's server).
    let url = "http://127.0.0.1:1/report".to_string();
    let err = send_to(&url, &report).unwrap_err().to_string();
    assert!(err.contains("could not be sent"), "{err}");
}

#[test]
fn the_app_has_a_relay_address_and_this_computer_a_system_description() {
    assert!(RELAY_URL.starts_with("https://"));
    assert!(RELAY_URL.ends_with("/report"));
    // The tests' own address when they set one, otherwise the relay's.
    match std::env::var(RELAY_URL_ENV) {
        Ok(set) if !set.is_empty() => assert_eq!(relay_url(), set),
        _ => assert_eq!(relay_url(), RELAY_URL),
    }
    let info = app_info("0.3.1", InstallKind::Other);
    assert!(["windows", "macos", "linux"].contains(&info.os.as_str()));
    assert!(["x86_64", "aarch64"].contains(&info.arch.as_str()));
    assert!(!info.os_version.is_empty() && info.os_version.len() <= 40);
    assert!(
        info.os_version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || " ._-".contains(c)),
        "{}",
        info.os_version
    );
}

#[test]
fn a_panic_inside_a_context_carries_its_lines_after_the_frames() {
    let app = ReportApp {
        version: "0.6.0".into(),
        os: "linux".into(),
        os_version: "24.04".into(),
        arch: "x86_64".into(),
        install_kind: crate::updates::InstallKind::AppImage,
    };
    let lines = std::sync::Arc::new(vec![
        "+1.000s sent game=1 kind=move seq=3".to_owned(),
        "+1.100s receipt game=1 here=true latencyMs=100 seq=3".to_owned(),
    ]);
    let inside = with_panic_context(lines, || {
        panic_report(
            app.clone(),
            "boom",
            Some(("src/online/session.rs", 10, 5)),
            "",
            &Personal::default(),
            false,
        )
    });
    assert_eq!(inside.error.module, "online");
    assert!(
        inside.error.stack.ends_with("seq=3"),
        "{}",
        inside.error.stack
    );
    assert!(inside.error.stack.contains("context (newest last):"));
    // Outside, nothing is added; the fingerprint is the same panic's.
    let outside = panic_report(
        app,
        "boom",
        Some(("src/online/session.rs", 10, 5)),
        "",
        &Personal::default(),
        false,
    );
    assert!(!outside.error.stack.contains("context"));
    assert_eq!(inside.error.fingerprint, outside.error.fingerprint);
}

/// Release builds unwind (an online game's panic stops only that game), and
/// the worker thread goes on to run other games: the panicked game's diary
/// must not stay attached to that thread's later reports.
#[test]
fn a_panic_inside_a_context_takes_its_lines_off_the_thread() {
    let app = ReportApp {
        version: "0.8.0".into(),
        os: "linux".into(),
        os_version: "24.04".into(),
        arch: "x86_64".into(),
        install_kind: crate::updates::InstallKind::AppImage,
    };
    let lines = std::sync::Arc::new(vec!["+1.000s sent game=1 kind=move seq=9".to_owned()]);
    let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        with_panic_context(lines, || panic!("one game's bug"))
    }));
    assert!(caught.is_err());
    // The same thread, later, another game's (or anything's) report.
    let later = panic_report(
        app,
        "another problem",
        Some(("src/online/session.rs", 20, 1)),
        "",
        &Personal::default(),
        false,
    );
    assert!(
        !later.error.stack.contains("seq=9"),
        "{}",
        later.error.stack
    );
    assert!(!later.error.stack.contains("context"));
}

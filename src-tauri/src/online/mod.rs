//! Online play with a friend (docs/online-play.md; the relay contract is
//! docs/online-relay-protocol.md; the window's commands and events are
//! docs/online-bindings.md).
//!
//! - [`code`]: game codes (room, secret, check symbol).
//! - [`pake`]: the key exchange behind our own interface (SPAKE2).
//! - [`keys`]: HKDF keys and key confirmation.
//! - [`frame`]: handshake, sealed and stamped frames; sealing and opening.
//! - [`message`]: what a sealed frame says.
//! - [`events`]: what the window gets and gives (docs/online-bindings.md).
//! - [`relay`]: the relay's addresses and control messages.
//! - [`log`]: one game's ordered log: acknowledgements, stamps, order.
//! - [`relay_clock`]: the relay's time, estimated from round trips.
//! - [`session`]: the protocol as a state machine without input or output.
//! - [`runner`]: one game's task: its session, connection, file and events.
//! - [`manager`]: every online game by id (up to 10): starts, routes,
//!   supervises; the app-wide lock (docs/online-multi-game-plan.md §5).
//! - [`spacer`]: one opening connection at a time for the whole app.
//! - [`saved`]: one file per game, written atomically before frames are sent.
//! - [`gate`]: the version gate.
//! - [`call`]: voice calls: consent and signalling, as a state machine
//!   without input or output (docs/voice-channel-plan.md).
//! - [`media`]: a call's voice channel (the `talk` crate) behind a trait.
//!
//! The map's and the spacer's locks are plain `std::sync::Mutex`es held for
//! a few lines only, never across an `.await` (denied below, and checked by
//! clippy in `pnpm check`).
//!
//! All networking and cryptography is here, in Rust; the window only gets
//! events (the same "one way in" rule as the updater). The rules of chess
//! stay in the window: Rust carries moves without reading them.

#![deny(clippy::await_holding_lock, clippy::await_holding_refcell_ref)]

#[cfg(any(all(target_os = "android", not(feature = "online-test")), test))]
pub(crate) mod android_release;
pub mod call;
pub mod chat;
pub mod classroom;
pub mod code;
pub mod diary;
pub mod events;
pub mod frame;
#[cfg(not(target_os = "android"))]
pub mod gate;
pub mod keys;
pub mod log;
pub mod manager;
pub mod media;
pub mod message;
pub mod pake;
pub mod relay;
pub mod relay_clock;
pub mod runner;
pub mod saved;
pub mod session;
#[cfg(test)]
pub mod sim;
pub mod spacer;
#[cfg(test)]
pub mod testkit;
pub mod transport;

use serde::{Deserialize, Serialize};

/// The protocol version: in the relay's URL (`/v1/`), in every frame and in `hello`.
pub const PROTOCOL_VERSION: u8 = 2;
/// Sequence numbers stay below 2⁵³ (they travel as JSON numbers in receipts).
pub const MAX_SEQ: u64 = 1 << 53;

/// Which seat: the one who made the code, or the one who typed it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    Creator,
    Joiner,
}

impl Role {
    pub fn other(self) -> Role {
        match self {
            Role::Creator => Role::Joiner,
            Role::Joiner => Role::Creator,
        }
    }

    /// As the key labels write it.
    pub fn word(self) -> &'static str {
        match self {
            Role::Creator => "creator",
            Role::Joiner => "joiner",
        }
    }

    /// Order in the log when two stamps are equal: creator first.
    pub fn rank(self) -> u8 {
        match self {
            Role::Creator => 0,
            Role::Joiner => 1,
        }
    }
}

/// The error report for an online failure (docs/error-reports.md): kind
/// `online`, module `online`; the message names the failure; the stack is
/// five fixed lines per failure (so the same failure groups as one issue)
/// and then the connection diary's newest lines (labels and numbers only).
pub fn report(
    app: crate::error_reports::ReportApp,
    problem: diary::Problem,
    diary: &[String],
    test: bool,
) -> crate::error_reports::Report {
    let label = problem.label();
    let mut stack = vec![
        format!("online failure: {label}"),
        format!("protocol: {PROTOCOL_VERSION}"),
        format!("rules: {}", message::RULES_VERSION),
        "module: online/session".to_owned(),
        "diary (newest last):".to_owned(),
    ];
    stack.extend(diary.iter().rev().take(35).rev().cloned());
    crate::error_reports::prepare(
        app,
        crate::error_reports::ReportKind::Online,
        "online",
        &format!("online {label}"),
        &stack.join("\n"),
        &crate::error_reports::Personal::default(),
        test,
    )
}

/// Queue a connection failure for local review. Never send from a game task.
pub(crate) fn keep_failure(
    data_dir: &std::path::Path,
    app: crate::error_reports::ReportApp,
    problem: diary::Problem,
    diary: &[String],
    test: bool,
) -> Option<String> {
    use crate::error_reports as reports;
    let report = report(app, problem, diary, test);
    if reports::was_sent(data_dir, &report) {
        return None;
    }
    reports::keep_pending(data_dir, &report).ok()?;
    Some(report.error.fingerprint)
}

#[cfg(test)]
mod report_tests {
    use super::*;
    use crate::error_reports::{ReportApp, ReportKind};

    fn app() -> ReportApp {
        ReportApp {
            version: "0.6.0".into(),
            os: "linux".into(),
            os_version: "24.04".into(),
            arch: "x86_64".into(),
            install_kind: crate::install::InstallKind::AppImage,
        }
    }

    #[test]
    fn android_failure_waits_for_review_and_respects_sent_reports() {
        let dir = tempfile::tempdir().unwrap();
        let app = ReportApp {
            os: "android".into(),
            arch: "aarch64".into(),
            install_kind: crate::install::InstallKind::Other,
            ..app()
        };
        let keep = || {
            keep_failure(
                dir.path(),
                app.clone(),
                diary::Problem::BoardMismatch,
                &[],
                true,
            )
        };
        let id = keep().expect("offer the report for review");
        let pending = crate::error_reports::pending(dir.path());
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].app.os, "android");
        assert_eq!(pending[0].error.fingerprint, id);
        assert!(!crate::error_reports::was_sent(dir.path(), &pending[0]));
        crate::error_reports::mark_sent(dir.path(), &pending[0]).unwrap();
        crate::error_reports::forget(dir.path(), &id).unwrap();
        assert_eq!(keep(), None);
        assert!(crate::error_reports::pending(dir.path()).is_empty());
    }

    #[test]
    fn an_online_report_holds_facts_and_the_diary_and_groups_by_failure() {
        let diary: Vec<String> = (0..50)
            .map(|i| format!("+{i}.000s sent game=1 kind=move seq={i}"))
            .collect();
        let r = report(app(), diary::Problem::DecryptFailed, &diary, false);
        assert_eq!(r.error.kind, ReportKind::Online);
        assert_eq!(r.error.module, "online");
        assert_eq!(r.error.message, "online decrypt-failed");
        let lines: Vec<&str> = r.error.stack.lines().collect();
        assert_eq!(
            lines.len(),
            40,
            "five fixed lines and the newest 35 diary lines"
        );
        assert_eq!(lines[0], "online failure: decrypt-failed");
        assert!(lines[39].ends_with("seq=49"));
        // Another diary, the same failure: the same fingerprint (one issue).
        let other = report(app(), diary::Problem::DecryptFailed, &diary[..10], false);
        assert_eq!(other.error.fingerprint, r.error.fingerprint);
        let different = report(app(), diary::Problem::LogMismatch, &diary, false);
        assert_ne!(different.error.fingerprint, r.error.fingerprint);
        assert_eq!(
            serde_json::to_value(&r).unwrap()["error"]["kind"],
            serde_json::json!("online")
        );
        // Boards that differ (protocol 2) are a failure of their own.
        let boards = report(app(), diary::Problem::BoardMismatch, &diary, false);
        assert_eq!(boards.error.message, "online board-mismatch");
        assert!(
            boards
                .error
                .stack
                .starts_with("online failure: board-mismatch\nprotocol: 2\n")
        );
        assert_ne!(boards.error.fingerprint, r.error.fingerprint);
    }

    /// The test-only switch that makes a move claim a wrong board exists only
    /// in the online-test build: without the feature the session has no such
    /// field and the app no such command (release_tests checks the names).
    #[test]
    #[cfg(not(feature = "online-test"))]
    fn the_wrong_board_switch_is_not_in_this_build() {
        let lib = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/online/session.rs"),
        )
        .unwrap();
        for (i, line) in lib.lines().enumerate() {
            if line.contains("test_corrupt") {
                let before: Vec<&str> = lib.lines().take(i).collect();
                assert!(
                    before
                        .iter()
                        .rev()
                        .take(25)
                        .any(|l| l.contains("cfg(feature = \"online-test\")")),
                    "session.rs:{} is not behind the online-test feature",
                    i + 1
                );
            }
        }
    }
}

#[cfg(test)]
mod release_tests {
    use std::path::Path;

    fn read(rel: &str) -> String {
        std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join(rel)).unwrap()
    }

    /// The online-test switches exist only with the feature, and the release
    /// workflow checks its programs for every one of their names.
    #[test]
    fn release_programs_are_checked_for_the_online_test_switches() {
        let workflow = read("../.github/workflows/release.yml");
        assert!(workflow.contains("node scripts/check-no-test-hooks.mjs src-tauri/target"));
        assert!(!workflow.contains("online-test"));
        let script = read("../scripts/check-no-test-hooks.mjs");
        let commands = read("src/commands.rs");
        let lib = read("src/lib.rs");
        for name in [
            "EIGHTH_RANK_ONLINE_RELAY",
            "EIGHTH_RANK_ONLINE_SKIP_GATE",
            "EIGHTH_RANK_WINDOW_LABEL",
            "EIGHTH_RANK_WINDOW_GEOMETRY",
            "online_test_log",
            "online_test_corrupt_board",
        ] {
            assert!(script.contains(&format!("\"{name}\"")), "{name} is checked");
            assert!(
                commands.contains(name) || lib.contains(name),
                "{name} is still the name the code uses"
            );
        }
        // Every use sits behind the feature.
        for (file, text) in [("commands.rs", &commands), ("lib.rs", &lib)] {
            for (i, line) in text.lines().enumerate() {
                if line.contains("EIGHTH_RANK_ONLINE_") || line.contains("EIGHTH_RANK_WINDOW_") {
                    let before: Vec<&str> = text.lines().take(i).collect();
                    let gated = before
                        .iter()
                        .rev()
                        .take(25)
                        .any(|l| l.contains("cfg(feature = \"online-test\")"));
                    assert!(
                        gated,
                        "{file}:{} is not behind the online-test feature",
                        i + 1
                    );
                }
            }
        }
    }
}

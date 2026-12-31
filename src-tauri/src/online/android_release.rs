//! The mobile app uses the desktop release manifest to decide if it can go online.
//! The store or GitHub delivers updates to its own installations.

use crate::error::{CommandError, ErrorKind};
use semver::Version;
use std::time::Duration;

/// Where the releases are. The local test build (never a release: android.rs) has them on this computer.
const RELEASES: &str = if cfg!(feature = "online-test") {
    "http://127.0.0.1:18428"
} else {
    "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases"
};
const PLAY: &str = "https://play.google.com/store/apps/details?id=org.eighthrank.chess";

pub(crate) const UNAVAILABLE: &str =
    "Could not check the latest 8th Rank release. Check your connection and try again.";

/// The manifest of the newest release, which desktop copies ask too.
pub(crate) fn manifest_url() -> String {
    format!("{RELEASES}/latest/download/latest.json")
}

pub(crate) fn latest_version(version: &str, url: &str) -> Result<Version, String> {
    let agent = crate::error_reports::relay_agent(version, Duration::from_secs(15));
    let mut response = agent.get(url).call().map_err(|_| UNAVAILABLE)?;
    if !response.status().is_success() {
        return Err(UNAVAILABLE.into());
    }
    let body = response
        .body_mut()
        .with_config()
        .limit(128 * 1024)
        .read_to_vec()
        .map_err(|_| UNAVAILABLE)?;
    let manifest: serde_json::Value = serde_json::from_slice(&body).map_err(|_| UNAVAILABLE)?;
    let latest = manifest["version"].as_str().ok_or(UNAVAILABLE)?;
    let latest = latest.strip_prefix('v').unwrap_or(latest);
    Version::parse(latest).map_err(|_| UNAVAILABLE.into())
}

// Settings and Online use the same release ordering. Build labels do not change precedence.
pub(crate) fn update_available(installed: &Version, latest: &Version) -> bool {
    latest.cmp_precedence(installed).is_gt()
}

/// What the window gets when it asks to go online: `OnlineGate` (src/lib/bindings.ts), as
/// much of it as a phone needs. Too old and not checked are two answers: Update and Retry.
pub(crate) fn gate(installed: &Version, latest: Result<Version, String>) -> serde_json::Value {
    match latest {
        Err(reason) => serde_json::json!({"kind": "checkFailed", "reason": reason}),
        Ok(latest) if update_available(installed, &latest) => serde_json::json!({
            "kind": "updateNeeded",
            "update": {"version": latest.to_string(), "currentVersion": installed.to_string()},
        }),
        Ok(_) => serde_json::json!({"kind": "ok", "version": installed.to_string()}),
    }
}

/// The same for a command about to go online. The kind says if an update helps.
pub(crate) fn require_current(
    installed: &Version,
    latest: Result<Version, String>,
) -> Result<(), CommandError> {
    let refused = |kind, message| Err(CommandError { kind, message });
    match latest {
        Err(reason) => refused(ErrorKind::Online, reason),
        Ok(latest) if update_available(installed, &latest) => refused(
            ErrorKind::Update,
            format!("Going online needs the newest 8th Rank ({latest}). You have {installed}."),
        ),
        Ok(_) => Ok(()),
    }
}

/// How this copy gets the new version. No address comes from the release manifest or the webview.
#[derive(Debug, PartialEq)]
pub(crate) enum Update {
    /// The store that distributes this build handles its updates.
    Page(&'static str),
    /// Android installs this file over the app.
    Apk(String),
}

pub(crate) fn update_from(installer: &str, latest: &Version) -> Update {
    if installer == "distribution:fdroid" {
        Update::Page("https://f-droid.org/packages/org.eighthrank.chess/")
    } else if installer == "com.android.vending" {
        Update::Page(PLAY)
    } else {
        Update::Apk(format!(
            "{RELEASES}/download/v{latest}/8th.Rank_{latest}_android.apk"
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    fn fetch(response: &str, body: &str) -> Result<Version, String> {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/latest.json", server.local_addr().unwrap());
        let reply = format!(
            "HTTP/1.1 {response}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let worker = std::thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            let mut request = BufReader::new(&stream).lines().map(Result::unwrap);
            assert_eq!(request.next().unwrap(), "GET /latest.json HTTP/1.1");
            request.take_while(|line| !line.is_empty()).for_each(drop);
            stream.write_all(reply.as_bytes()).unwrap();
        });
        let result = latest_version("0.9.1", &url);
        worker.join().unwrap();
        result
    }

    fn check(response: &str, body: &str) -> Result<(), CommandError> {
        require_current(&Version::new(0, 9, 1), fetch(response, body))
    }

    #[test]
    fn settings_offers_only_a_newer_github_version_and_never_a_downgrade() {
        for (tag, expected) in [
            ("v0.9.10", true),
            ("0.9.2", false),
            ("0.9.1", false),
            ("1.0.0", true),
            ("0.9.2+build.1", false),
        ] {
            let latest = fetch("200 OK", &format!(r#"{{"version":"{tag}"}}"#)).unwrap();
            assert_eq!(update_available(&Version::new(0, 9, 2), &latest), expected);
        }
    }

    #[test]
    fn fdroid_builds_open_the_package_instead_of_installing_the_github_apk() {
        assert_eq!(
            update_from("distribution:fdroid", &Version::new(1, 0, 2)),
            Update::Page("https://f-droid.org/packages/org.eighthrank.chess/")
        );
    }

    #[test]
    fn only_the_install_source_selects_the_update_destination() {
        let latest = Version::new(0, 9, 10);
        assert_eq!(
            update_from("com.android.vending", &latest),
            Update::Page("https://play.google.com/store/apps/details?id=org.eighthrank.chess")
        );
        for installer in [
            "",
            "com.google.android.packageinstaller",
            "com.android.vending.example",
            "com.android.shell",
        ] {
            assert_eq!(
                update_from(installer, &latest),
                Update::Apk("https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/download/v0.9.10/8th.Rank_0.9.10_android.apk".into())
            );
        }
    }

    #[test]
    fn online_and_sessions_accept_current_or_newer_installs() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        assert_eq!(config["plugins"]["updater"]["endpoints"][0], manifest_url());
        for version in ["0.9.1", "v0.9.1", "0.9.0", "0.9.1-beta.1", "0.9.1+build.1"] {
            assert!(check("200 OK", &format!(r#"{{"version":"{version}"}}"#)).is_ok());
        }
        for version in ["0.9.2", "0.9.10", "0.10.0"] {
            let error = check("200 OK", &format!(r#"{{"version":"{version}"}}"#)).unwrap_err();
            assert_eq!(error.kind, ErrorKind::Update);
            assert!(error.message.contains(version) && error.message.contains("0.9.1"));
        }
    }

    #[test]
    fn failure_does_not_grant_online_access() {
        for (response, body) in [
            ("200 OK", "{}"),
            ("200 OK", "invalid"),
            ("200 OK", r#"{"version":"malformed"}"#),
            ("503 Unavailable", r#"{"version":"0.9.2"}"#),
        ] {
            let error = check(response, body).unwrap_err();
            assert_eq!(error.kind, ErrorKind::Online, "an update would not help");
            assert_eq!(error.message, UNAVAILABLE);
        }
    }

    /// Update is offered only when it helps, and Retry only when it can.
    #[test]
    fn the_window_is_told_apart_too_old_and_not_checked() {
        let installed = Version::new(0, 9, 8);
        let ask = |latest: Result<&str, &str>| {
            gate(
                &installed,
                latest
                    .map(|v| Version::parse(v).unwrap())
                    .map_err(String::from),
            )
        };
        assert_eq!(
            ask(Ok("0.9.9")),
            serde_json::json!({"kind": "updateNeeded", "update": {"version": "0.9.9", "currentVersion": "0.9.8"}})
        );
        for current in ["0.9.8", "0.9.7"] {
            assert_eq!(
                ask(Ok(current)),
                serde_json::json!({"kind": "ok", "version": "0.9.8"})
            );
        }
        assert_eq!(
            ask(Err(UNAVAILABLE)),
            serde_json::json!({"kind": "checkFailed", "reason": UNAVAILABLE})
        );
    }
}

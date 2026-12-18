//! The mobile app uses the desktop release manifest to decide if it can go online.
//! Google Play only controls delivery, which may be staged or absent on APK installs.

use semver::Version;
use std::time::Duration;

pub(crate) const UNAVAILABLE: &str =
    "Could not check the latest 8th Rank release. Check your connection and try again.";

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

pub(crate) fn require_current(version: &Version, latest: &Version) -> Result<(), String> {
    if update_available(version, latest) {
        return Err(format!(
            "Online play needs 8th Rank {latest}. You have {version}. Check for updates in Settings."
        ));
    }
    Ok(())
}

// No URL comes from the release manifest or the webview.
pub(crate) fn update_page(installer: &str) -> &'static str {
    if installer == "com.android.vending" {
        "https://play.google.com/store/apps/details?id=org.eighthrank.chess"
    } else {
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/latest"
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

    fn check(response: &str, body: &str) -> Result<(), String> {
        require_current(&Version::new(0, 9, 1), &fetch(response, body)?)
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
    fn only_the_install_source_selects_the_update_destination() {
        assert_eq!(
            update_page("com.android.vending"),
            "https://play.google.com/store/apps/details?id=org.eighthrank.chess"
        );
        for installer in [
            "",
            "com.google.android.packageinstaller",
            "com.android.vending.example",
            "com.android.shell",
        ] {
            assert_eq!(
                update_page(installer),
                "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/latest"
            );
        }
    }

    #[test]
    fn online_and_sessions_accept_current_or_newer_installs() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        assert_eq!(
            config["plugins"]["updater"]["endpoints"][0],
            "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/latest/download/latest.json"
        );
        for version in ["0.9.1", "v0.9.1", "0.9.0", "0.9.1-beta.1", "0.9.1+build.1"] {
            assert!(check("200 OK", &format!(r#"{{"version":"{version}"}}"#)).is_ok());
        }
        for version in ["0.9.2", "0.9.10", "0.10.0"] {
            let error = check("200 OK", &format!(r#"{{"version":"{version}"}}"#)).unwrap_err();
            assert!(error.contains(version) && error.contains("0.9.1"));
        }
    }

    #[test]
    fn failure_does_not_grant_online_access() {
        for body in ["{}", "invalid", r#"{"version":"malformed"}"#] {
            assert!(check("200 OK", body).is_err());
        }
        assert!(check("503 Unavailable", r#"{"version":"0.9.1"}"#).is_err());
    }
}

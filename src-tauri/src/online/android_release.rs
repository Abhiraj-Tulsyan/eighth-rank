//! The mobile app uses the desktop release manifest to decide if it can go online.
//! Google Play only controls delivery, which may be staged or absent on APK installs.

use std::time::Duration;

pub(crate) const UNAVAILABLE: &str =
    "Could not check the latest 8th Rank release. Check your connection and try again.";

pub(crate) fn require_current(version: &str, url: &str) -> Result<(), String> {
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
    if !crate::links::is_version(latest) {
        return Err(UNAVAILABLE.into());
    }
    if latest != version {
        return Err(format!(
            "Online play needs 8th Rank {latest}. You have {version}. Update through Google Play or install the latest APK from the official GitHub release."
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    fn check(response: &str, body: &str) -> Result<(), String> {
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
        let result = require_current("0.9.1", &url);
        worker.join().unwrap();
        result
    }

    #[test]
    fn online_requires_the_same_github_version_for_apk_and_play() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        assert!(
            config["plugins"]["updater"]["endpoints"][0]
                .as_str()
                .unwrap()
                .ends_with("/releases/latest/download/latest.json")
        );
        for version in ["0.9.1", "v0.9.1"] {
            assert!(check("200 OK", &format!(r#"{{"version":"{version}"}}"#)).is_ok());
        }
        for version in ["0.9.2", "0.9.10", "0.9.0"] {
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

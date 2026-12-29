//! Opening one of 8th Rank's web pages in the person's browser.
//!
//! path-ok-file: every Unix path here is environment text of a Linux AppImage
//! (inputs and expected values alike), never a path joined on this system.
//!
//! The pages are the same few as in src/lib/links.ts and the opener's scope
//! in capabilities/default.json; anything else is refused here too. Some
//! pages are only here and in links.ts, not in the opener's scope (which the
//! window never uses directly): GitHub's new-issue forms, filled in with what
//! the person wrote in "Report an issue" or "Request a feature"
//! (`is_new_issue_page`), and the Credits page's sources and licences
//! (`CREDIT_PAGES`).
//!
//! Inside an AppImage, the AppImage's start-up script points many variables
//! (LD_LIBRARY_PATH, GTK_PATH, GIO_MODULE_DIR, XDG_DATA_DIRS, PATH…) at the
//! libraries it carries. A browser started with them loads those libraries
//! instead of its own and can fail to open at all; the opener plugin passes
//! them on and still reports success. So from an AppImage the page is opened
//! with `xdg-open` and an environment cleaned of everything inside the
//! AppImage (the system's own entries are kept), and a failure is reported.

use crate::error::AppError;

const REPO: &str = "https://github.com/Abhiraj-Tulsyan/eighth-rank";
const SUPPORT_URL: &str = "https://buymeacoffee.com/abhiraj_tulsyan";

/// The pages the Credits page links to (its sources and licences), exactly:
/// the same list as CREDIT_PAGES in src/lib/links.ts (a test there compares
/// them). Not in the opener's scope: the window opens them through
/// `open_link` only.
pub const CREDIT_PAGES: [&str; 35] = [
    "https://creativecommons.org/licenses/by-sa/4.0/",
    "https://creativecommons.org/publicdomain/zero/1.0/",
    "https://database.lichess.org/#puzzles",
    "https://developers.cloudflare.com/realtime/",
    "https://github.com/Abhiraj-Tulsyan/eighth-rank/blob/main/src/assets/sounds/CREDITS.md",
    "https://github.com/CSSLab/maia3",
    "https://github.com/RustAudio/cpal",
    "https://github.com/TobTheRock/sframe-rs",
    "https://github.com/algesten/str0m",
    "https://github.com/colinmarc/pulseaudio-rs",
    "https://github.com/dignifiedquire/sonora",
    "https://github.com/eugenehp/espeak-ng-rs",
    "https://github.com/lichess-org/chess-openings",
    "https://github.com/lichess-org/chessground",
    "https://github.com/lichess-org/lila/blob/master/COPYING.md",
    "https://github.com/niklasf/chessops",
    "https://huggingface.co/Masterx/cohere-transcribe-2.0-nano-ONNX",
    "https://huggingface.co/hexgrad/Kokoro-82M",
    "https://lichess.org/broadcast",
    "https://mantine.dev",
    "https://onnxruntime.ai",
    "https://opensource.org/license/bsd-3-clause",
    "https://opensource.org/license/mit",
    "https://opus-codec.org",
    "https://react.dev",
    "https://sqlite.org",
    "https://sqlite.org/copyright.html",
    "https://stockfishchess.org",
    "https://tabler.io/icons",
    "https://tauri.app",
    "https://www.apache.org/licenses/LICENSE-2.0",
    "https://www.gnu.org/licenses/agpl-3.0.html",
    "https://www.gnu.org/licenses/gpl-3.0.html",
    "https://www.gnu.org/licenses/old-licenses/gpl-2.0.html",
    "https://www.pgnmentor.com/files.html",
];

fn is_digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

/// "0.4.1" or "0.5.0-rc.1": a version as the release tags carry it.
pub(crate) fn is_version(s: &str) -> bool {
    let (core, pre) = match s.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (s, None),
    };
    let parts: Vec<&str> = core.split('.').collect();
    parts.len() == 3
        && parts.iter().all(|p| is_digits(p))
        && pre.is_none_or(|p| {
            !p.is_empty()
                && p.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        })
}

/// The longest new-issue address 8th Rank opens: GitHub answers a longer
/// one with "414 URI Too Long" (its limit is not published; this stays well
/// under the 8 KB many servers allow). The window shortens the text to fit.
pub const MAX_NEW_ISSUE_URL: usize = 6_000;

/// Text as a query value carries it: only letters, digits, `-._~` and `%XX`.
fn is_encoded(value: &str) -> bool {
    let bytes = value.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => i += 1,
            b'%' if bytes.get(i + 1).is_some_and(u8::is_ascii_hexdigit)
                && bytes.get(i + 2).is_some_and(u8::is_ascii_hexdigit) =>
            {
                i += 3
            }
            _ => return false,
        }
    }
    true
}

/// The new-issue forms (.github/ISSUE_TEMPLATE/) the app fills in, and their
/// fields in the order it writes them (src/features/report/newIssueUrl.ts):
/// "Report an issue" fills the bug-report form with a title, what happened,
/// the version and the system; "Request a feature" fills the feature-request
/// form with the idea as the title, what it would help to do, and the idea.
const NEW_ISSUE_FORMS: [(&str, &[&str]); 2] = [
    ("bug_report.yml", &["title", "what", "version", "os"]),
    ("feature_request.yml", &["title", "problem", "idea"]),
];

/// One of `NEW_ISSUE_FORMS` filled in with exactly its fields, in their order.
fn is_new_issue_page(url: &str) -> bool {
    url.len() <= MAX_NEW_ISSUE_URL
        && NEW_ISSUE_FORMS.iter().any(|(template, names)| {
            let Some(query) = url.strip_prefix(&format!("{REPO}/issues/new?template={template}&"))
            else {
                return false;
            };
            let fields: Vec<&str> = query.split('&').collect();
            fields.len() == names.len()
                && fields.iter().zip(names.iter()).all(|(field, name)| {
                    field
                        .strip_prefix(name)
                        .and_then(|f| f.strip_prefix('='))
                        .is_some_and(is_encoded)
                })
        })
}

/// One of the pages 8th Rank opens: the Releases page (and a version's own
/// page), the Support page, what an error report holds, an issue, the
/// new-issue forms filled in by "Report an issue" and "Request a feature",
/// and the Credits page's sources and licences.
pub fn is_allowed_link(url: &str) -> bool {
    if is_new_issue_page(url) || CREDIT_PAGES.contains(&url) {
        return true;
    }
    let releases = format!("{REPO}/releases");
    if url == releases
        || url == format!("{releases}/latest")
        || url == SUPPORT_URL
        || url == "https://8thrank.app/privacy/"
        || url == format!("{REPO}/blob/main/docs/error-reports.md")
    {
        return true;
    }
    if let Some(n) = url.strip_prefix(&format!("{REPO}/issues/")) {
        return is_digits(n);
    }
    if let Some(v) = url.strip_prefix(&format!("{releases}/tag/v")) {
        return !url.contains("..") && is_version(v);
    }
    false
}

/// The environment without what an AppImage mounted at `appdir` put in it:
/// list variables lose their entries inside the AppImage (and go when none
/// is left), other variables go when they point inside it, and APPDIR and
/// APPIMAGE go.
pub fn without_appimage(
    vars: impl IntoIterator<Item = (String, String)>,
    appdir: &str,
) -> Vec<(String, String)> {
    let root = appdir.trim_end_matches('/');
    let inside =
        |entry: &str| !root.is_empty() && (entry == root || entry.starts_with(&format!("{root}/")));
    vars.into_iter()
        .filter(|(key, _)| key != "APPDIR" && key != "APPIMAGE")
        .filter_map(|(key, value)| {
            if !value.contains(root) || root.is_empty() {
                return Some((key, value));
            }
            let kept: Vec<&str> = value
                .split(':')
                .filter(|e| !e.is_empty() && !inside(e))
                .collect();
            if kept.is_empty() {
                None
            } else {
                Some((key, kept.join(":")))
            }
        })
        .collect()
}

/// Opens `url` in the browser, if it is one of 8th Rank's pages.
pub fn open(url: &str) -> Result<(), AppError> {
    if !is_allowed_link(url) {
        return Err(AppError::InvalidInput(format!(
            "8th Rank does not open {url}"
        )));
    }
    match (cfg!(target_os = "linux"), std::env::var("APPDIR")) {
        (true, Ok(appdir)) if std::env::var_os("APPIMAGE").is_some() => {
            open_with("xdg-open", url, without_appimage(std::env::vars(), &appdir))
        }
        _ => tauri_plugin_opener::open_url(url, None::<&str>)
            .map_err(|e| AppError::InvalidInput(e.to_string())),
    }
}

/// Runs `program url` with exactly `env`, and reports a failure (xdg-open
/// exits with 3 when no browser tool is found, 4 when opening failed).
pub fn open_with(program: &str, url: &str, env: Vec<(String, String)>) -> Result<(), AppError> {
    let status = std::process::Command::new(program)
        .arg(url)
        .env_clear()
        .envs(env)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()?;
    if status.success() {
        Ok(())
    } else {
        Err(AppError::InvalidInput(format!(
            "{program} ended with {status}"
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_exactly_the_apps_pages() {
        for url in [
            "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases",
            "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/latest",
            "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.4.1",
            "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.5.0-rc.1",
            "https://buymeacoffee.com/abhiraj_tulsyan",
            "https://8thrank.app/privacy/",
            "https://github.com/Abhiraj-Tulsyan/eighth-rank/blob/main/docs/error-reports.md",
            "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/12",
        ] {
            assert!(is_allowed_link(url), "{url}");
        }
        for url in [
            "https://8thrank.app/privacy/untrusted",
            "https://github.com/Abhiraj-Tulsyan/eighth-rank",
            "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.4",
            "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.4.1/../../x",
            "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.4.1-",
            "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/12/edit",
            "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/",
            "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/1?x=2",
            "https://buymeacoffee.com/someone-else",
            "file:///etc/passwd",
            "http://github.com/Abhiraj-Tulsyan/eighth-rank/releases",
        ] {
            assert!(!is_allowed_link(url), "{url}");
        }
        assert!(matches!(
            open("file:///etc/passwd"),
            Err(AppError::InvalidInput(_))
        ));
    }

    #[test]
    fn opens_the_credit_pages_exactly_as_listed() {
        for url in CREDIT_PAGES {
            assert!(is_allowed_link(url), "{url}");
            assert!(url.starts_with("https://"), "{url}");
        }
        // Only those exact pages: nothing added before or after, no other page of the same site.
        for url in [
            "https://creativecommons.org/licenses/by-sa/4.0/legalcode",
            "https://creativecommons.org/licenses/by-sa/4.0",
            "https://creativecommons.org/",
            "https://lichess.org/broadcast/x",
            "https://lichess.org/broadcast?x=1",
            "https://lichess.org",
            "http://lichess.org/broadcast",
            "https://stockfishchess.org/../x",
            "https://stockfishchess.org.evil.example",
            "https://database.lichess.org/#broadcasts",
            "https://github.com/lichess-org/chessground/blob/master/x",
            "https://www.pgnmentor.com/files.html?x",
        ] {
            assert!(!is_allowed_link(url), "{url}");
        }
    }

    #[test]
    fn opens_the_new_issue_form_only_filled_in_as_report_an_issue_fills_it() {
        let form = format!("{REPO}/issues/new?template=bug_report.yml&");
        let filled = |title: &str, what: &str| {
            format!("{form}title={title}&what={what}&version=0.6.0&os=Windows")
        };
        // As src/features/report/newIssueUrl.ts writes it: `encodeURIComponent`, and `!'()*` too.
        let ok = filled(
            "Clock%20runs%20on",
            "%E0%A4%B6%E0%A4%A4%20%F0%9F%99%82%0A%28x%29%21-._~%E2%80%A6",
        );
        assert!(is_allowed_link(&ok), "{ok}");
        let longest = filled("t", &"a".repeat(MAX_NEW_ISSUE_URL - filled("t", "").len()));
        assert_eq!(longest.len(), MAX_NEW_ISSUE_URL);
        assert!(is_allowed_link(&longest));

        for url in [
            format!("{longest}a"),                              // too long for GitHub
            filled("a b", "x"),                                 // not encoded
            filled("a", "x&labels=bug"),                        // another field
            filled("a", "x#top"),                               // a fragment
            filled("a", "%2"),                                  // a broken escape
            filled("a", "%zz"),
            filled("a", "(x)"),                                 // characters encoded by the app
            filled("a", "x/../../settings"),
            format!("{form}title=a&what=x&version=0.6.0"),      // a field missing
            format!("{form}what=x&title=a&version=0.6.0&os=Windows"), // another order
            format!("{REPO}/issues/new?title=a&what=x&version=0.6.0&os=Windows"),
            format!("{REPO}/issues/new?template=other.yml&title=a&what=x&version=0.6.0&os=Windows"),
            format!("{REPO}/issues/new"),
            "https://github.com/someone/else/issues/new?template=bug_report.yml&title=a&what=x&version=0.6.0&os=Windows".to_owned(),
        ] {
            assert!(!is_allowed_link(&url), "{url}");
        }
    }

    #[test]
    fn opens_the_feature_request_form_only_filled_in_as_request_a_feature_fills_it() {
        let form = format!("{REPO}/issues/new?template=feature_request.yml&");
        let filled = |title: &str, problem: &str| {
            format!("{form}title={title}&problem={problem}&idea={title}")
        };
        let ok = filled(
            "Endgames%20on%20the%20clock",
            "%E0%A4%B6%E0%A4%A4%20%F0%9F%99%82%0A%0A8th%20Rank%200.7.0%20%C2%B7%20Linux%20%C2%B7%20x86_64",
        );
        assert!(is_allowed_link(&ok), "{ok}");
        let longest = filled("t", &"a".repeat(MAX_NEW_ISSUE_URL - filled("t", "").len()));
        assert_eq!(longest.len(), MAX_NEW_ISSUE_URL);
        assert!(is_allowed_link(&longest));

        for url in [
            format!("{longest}a"),                                  // too long for GitHub
            filled("a b", "x"),                                     // not encoded
            filled("a", "x&labels=bug"),                            // another field
            filled("a", "x#top"),                                   // a fragment
            filled("a", "(x)"),                                     // characters encoded by the app
            format!("{form}title=a&problem=x"),                     // a field missing
            format!("{form}title=a&idea=a&problem=x"),              // another order
            format!("{form}title=a&what=x&version=0.6.0&os=Linux"), // the bug form's fields
            format!("{form}title=a&problem=x&idea=a&alternatives=b"), // a field the app never fills
            format!("{REPO}/issues/new?template=bug_report.yml&title=a&problem=x&idea=a"),
            format!("{REPO}/issues/new?template=feature_request.yml"),
            "https://github.com/someone/else/issues/new?template=feature_request.yml&title=a&problem=x&idea=a".to_owned(),
        ] {
            assert!(!is_allowed_link(&url), "{url}");
        }
    }

    /// What the 0.4.0 AppImage's start-up script hands to xdg-open (recorded).
    fn appimage_env(appdir: &str) -> Vec<(String, String)> {
        [
            ("APPDIR", appdir.to_string()),
            (
                "APPIMAGE",
                "/home/learner/Apps/8th Rank.AppImage".to_string(),
            ),
            ("GIO_MODULE_DIR", format!("{appdir}//usr/lib/gio/modules")),
            ("GTK_PATH", format!("{appdir}//usr/lib/gtk-3.0")),
            ("GTK_EXE_PREFIX", format!("{appdir}//usr")),
            (
                "LD_LIBRARY_PATH",
                format!("{appdir}/usr/lib/:{appdir}/usr/lib/x86_64-linux-gnu/:{appdir}/lib/"),
            ),
            (
                "PATH",
                format!("{appdir}/usr/bin/:{appdir}/usr/sbin/:/usr/local/bin:/usr/bin:/bin"),
            ),
            (
                "XDG_DATA_DIRS",
                format!("{appdir}/usr/share/:/usr/share:/usr/local/share/"),
            ),
            ("HOME", "/home/learner".to_string()),
            ("DISPLAY", ":0".to_string()),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect()
    }

    #[test]
    fn the_browser_gets_none_of_the_appimages_own_paths() {
        let appdir = "/tmp/.mount_8th.RakHKNml";
        let clean = without_appimage(appimage_env(appdir), appdir);
        let get = |k: &str| {
            clean
                .iter()
                .find(|(key, _)| key == k)
                .map(|(_, v)| v.as_str())
        };
        for (key, value) in &clean {
            assert!(!value.contains(appdir), "{key}={value}");
        }
        for gone in [
            "APPDIR",
            "APPIMAGE",
            "GIO_MODULE_DIR",
            "GTK_PATH",
            "GTK_EXE_PREFIX",
            "LD_LIBRARY_PATH",
        ] {
            assert_eq!(get(gone), None, "{gone}");
        }
        // The system's own entries stay, in their order.
        assert_eq!(get("PATH"), Some("/usr/local/bin:/usr/bin:/bin"));
        assert_eq!(get("XDG_DATA_DIRS"), Some("/usr/share:/usr/local/share/"));
        assert_eq!(get("HOME"), Some("/home/learner"));
        assert_eq!(get("DISPLAY"), Some(":0"));
    }

    #[test]
    fn a_folder_that_only_starts_like_the_appimages_is_kept() {
        let clean = without_appimage(
            [(
                "PATH".to_string(),
                "/tmp/.mount_ab:/tmp/.mount_abc/bin:/usr/bin".to_string(),
            )],
            "/tmp/.mount_ab",
        );
        assert_eq!(
            clean,
            [(
                "PATH".to_string(),
                "/tmp/.mount_abc/bin:/usr/bin".to_string()
            )]
        );
    }

    #[cfg(unix)]
    #[test]
    fn the_page_is_opened_with_the_clean_environment_and_a_failure_is_reported() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("opened.txt");
        let script = dir.path().join("fake-xdg-open");
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\n[ -n \"$FAKE_PROBE\" ] && exit 0\n{{ echo \"$1\"; env; }} > '{}'\n",
                log.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        // A file just written can be "busy" while another test thread starts a process.
        crate::test_scripts::wait_until_runnable(&script);
        let appdir = "/tmp/.mount_8th.RakHKNml";
        open_with(
            script.to_str().unwrap(),
            SUPPORT_URL,
            without_appimage(appimage_env(appdir), appdir),
        )
        .unwrap();
        let seen = std::fs::read_to_string(&log).unwrap();
        assert!(seen.starts_with(&format!("{SUPPORT_URL}\n")));
        assert!(!seen.contains(appdir), "{seen}");
        assert!(seen.contains("HOME=/home/learner"));

        // xdg-open's "opening failed" (exit 4) is an error, not a silent success.
        std::fs::write(&script, "#!/bin/sh\nexit 4\n").unwrap();
        crate::test_scripts::wait_until_runnable(&script);
        assert!(matches!(
            open_with(script.to_str().unwrap(), SUPPORT_URL, Vec::new()),
            Err(AppError::InvalidInput(_))
        ));
    }
}

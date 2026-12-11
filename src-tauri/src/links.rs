//! Opening one of 8th Rank's web pages in the person's browser.
//!
//! path-ok-file: every Unix path here is environment text of a Linux AppImage
//! (inputs and expected values alike), never a path joined on this system.
//!
//! The pages are the same few as in src/lib/links.ts and the opener's scope
//! in capabilities/default.json; anything else is refused here too.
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

fn is_digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

/// "0.4.1" or "0.5.0-rc.1": a version as the release tags carry it.
fn is_version(s: &str) -> bool {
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

/// One of the pages 8th Rank opens: the Releases page (and a version's own
/// page), the Support page, what an error report holds, and an issue.
pub fn is_allowed_link(url: &str) -> bool {
    let releases = format!("{REPO}/releases");
    if url == releases
        || url == format!("{releases}/latest")
        || url == SUPPORT_URL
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
            "https://github.com/Abhiraj-Tulsyan/eighth-rank/blob/main/docs/error-reports.md",
            "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/12",
        ] {
            assert!(is_allowed_link(url), "{url}");
        }
        for url in [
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
            format!("#!/bin/sh\n{{ echo \"$1\"; env; }} > '{}'\n", log.display()),
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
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
        assert!(matches!(
            open_with(script.to_str().unwrap(), SUPPORT_URL, Vec::new()),
            Err(AppError::InvalidInput(_))
        ));
    }
}

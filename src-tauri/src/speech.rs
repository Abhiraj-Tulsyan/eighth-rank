//! Speaking for blindfold play on Linux. WebKitGTK (the Linux webview) has no
//! speechSynthesis, so the app says moves through the system speech service,
//! speech-dispatcher, with its `spd-say` command. Windows and macOS speak from
//! the webview itself, which uses the system's own voices.

use std::process::{Command, Stdio};

use crate::error::{AppError, AppResult};

/// Announcements are a few words; anything longer is refused.
pub const MAX_CHARS: usize = 300;

/// The program that speaks on Linux.
pub const SPD_SAY: &str = "spd-say";

pub(crate) fn check_text(text: &str) -> AppResult<&str> {
    let text = text.trim();
    if text.is_empty() {
        return Err(AppError::InvalidInput("nothing to say".into()));
    }
    if text.chars().count() > MAX_CHARS {
        return Err(AppError::InvalidInput(format!(
            "text to say is longer than {MAX_CHARS} characters"
        )));
    }
    if text.chars().any(char::is_control) {
        return Err(AppError::InvalidInput(
            "text to say has control characters".into(),
        ));
    }
    Ok(text)
}

/// Says `text` with `program` (spd-say), first cutting off anything still
/// being said. Returns once the text is queued, not when it has been said.
pub fn say_with(program: &str, text: &str) -> AppResult<()> {
    let text = check_text(text)?;
    let run = |args: &[&str]| {
        Command::new(program)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| {
                AppError::Speech(format!(
                    "the system speech service ({program}) could not be started: {e}"
                ))
            })
    };
    run(&["--cancel"])?;
    // "--": the text is never read as an option, whatever it starts with.
    let status = run(&["--", text])?;
    if !status.success() {
        return Err(AppError::Speech(format!(
            "the system speech service ({program}) failed: {status}"
        )));
    }
    Ok(())
}

/// Stops whatever the speech service is saying (before listening, so the
/// microphone does not hear the app's own voice).
pub fn stop_with(program: &str) -> AppResult<()> {
    Command::new(program)
        .arg("--cancel")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|_| ())
        .map_err(|e| {
            AppError::Speech(format!(
                "the system speech service ({program}) could not be started: {e}"
            ))
        })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;

    /// A stand-in for spd-say that writes down each call's arguments.
    fn fake_spd_say(dir: &Path, exit_code: i32) -> (String, std::path::PathBuf) {
        let log = dir.join("calls.txt");
        let program = dir.join("spd-say");
        fs::write(
            &program,
            format!(
                "#!/bin/sh\n[ -n \"$FAKE_PROBE\" ] && exit 0\nfor a in \"$@\"; do printf '%s|' \"$a\" >> '{}'; done\necho >> '{}'\nexit {exit_code}\n",
                log.display(),
                log.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        // Running a file just written can fail with "Text file busy" (ETXTBSY)
        // while another test thread is starting a process: its child holds our
        // write handle until it execs. Wait (a probe run, not logged) until the
        // script runs, so the test itself never meets that race.
        for _ in 0..200 {
            match Command::new(&program).env("FAKE_PROBE", "1").status() {
                Err(e) if e.raw_os_error() == Some(26) => {
                    std::thread::sleep(std::time::Duration::from_millis(5))
                }
                _ => break,
            }
        }
        (program.display().to_string(), log)
    }

    #[test]
    fn cancels_what_is_being_said_then_says_the_text_as_text() {
        let dir = tempfile::tempdir().unwrap();
        let (program, log) = fake_spd_say(dir.path(), 0);
        say_with(&program, "  knight f3, check ").unwrap();
        say_with(&program, "-e takes d5").unwrap();
        assert_eq!(
            fs::read_to_string(log).unwrap(),
            "--cancel|\n--|knight f3, check|\n--cancel|\n--|-e takes d5|\n"
        );
    }

    #[test]
    fn stopping_cancels_what_is_being_said() {
        let dir = tempfile::tempdir().unwrap();
        let (program, log) = fake_spd_say(dir.path(), 0);
        stop_with(&program).unwrap();
        assert_eq!(fs::read_to_string(log).unwrap(), "--cancel|\n");
        assert!(stop_with("/nonexistent/spd-say").is_err());
    }

    #[test]
    fn refuses_empty_long_or_control_text_without_running_anything() {
        let dir = tempfile::tempdir().unwrap();
        let (program, log) = fake_spd_say(dir.path(), 0);
        for text in ["", "   ", "e4\nrm -rf", &"a".repeat(MAX_CHARS + 1)] {
            assert!(matches!(
                say_with(&program, text),
                Err(AppError::InvalidInput(_))
            ));
        }
        assert!(say_with(&program, &"a".repeat(MAX_CHARS)).is_ok());
        assert_eq!(fs::read_to_string(log).unwrap().lines().count(), 2);
    }

    #[test]
    fn a_missing_or_failing_speech_service_is_a_speech_error() {
        let missing = say_with("/nonexistent/spd-say", "e4");
        assert!(
            matches!(&missing, Err(AppError::Speech(m)) if m.contains("could not be started")),
            "{missing:?}"
        );
        let dir = tempfile::tempdir().unwrap();
        let (program, _) = fake_spd_say(dir.path(), 3);
        assert!(
            matches!(say_with(&program, "e4"), Err(AppError::Speech(m)) if m.contains("failed"))
        );
    }
}

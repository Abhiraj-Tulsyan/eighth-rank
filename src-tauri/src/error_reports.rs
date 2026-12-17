//! Error reports (docs/error-reports.md).
//!
//! When something goes wrong, the window asks Rust to [`prepare`] a report: the
//! error with every personal detail removed ([`scrub`]), the app's version,
//! system and install kind, and a fingerprint that is the same for the same
//! error on any computer. The person sees exactly that report and chooses to
//! send it; [`send_to`] posts it, unchanged, to the relay, which files it as an
//! issue in the repository. A Rust panic is written to the `pending` folder by
//! the panic hook ([`install_panic_hook`]) and offered the same way, also on
//! the next start if the panic ended the app.
//!
//! Nothing is sent without the person's choice (each time, or the setting
//! "Send error reports automatically"), and nothing identifies them: no
//! names, paths outside the app, games, device names or address.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::{AppError, AppResult};
use crate::install::InstallKind;

pub mod user_reports;

/// Where reports go: the relay (workers/error-reports/), a Cloudflare Worker.
/// Public on purpose: the only secret, the GitHub App's key, is in the relay.
pub const RELAY_URL: &str = "https://error-reports.eighth-rank-1.workers.dev/report";
/// Overrides [`RELAY_URL`] (tests: a local server; the live test: the relay).
pub const RELAY_URL_ENV: &str = "EIGHTH_RANK_ERROR_REPORTS_URL";
/// Set (to anything) to mark every report as a test (the relay labels it
/// `test`) and to let the window cause errors on purpose for the tests.
pub const TEST_ENV: &str = "EIGHTH_RANK_TEST_ERRORS";
/// The relay must answer within this.
pub const SEND_TIMEOUT: Duration = Duration::from_secs(20);
/// Sent to the window when a panic's report is waiting (its fingerprint).
pub const PENDING_EVENT: &str = "error-report-pending";
/// Folder (in the data folder) for reports waiting for the person's choice.
pub const PENDING_DIR: &str = "error-reports";

pub const MAX_MESSAGE: usize = 500;
pub const MAX_STACK: usize = 8_000;
pub const MAX_STACK_LINES: usize = 40;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportApp {
    pub version: String,
    pub os: String,
    pub os_version: String,
    pub arch: String,
    pub install_kind: InstallKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum ReportKind {
    /// A script error in the window.
    Js,
    /// A screen that could not be drawn.
    Render,
    /// A Rust panic.
    Panic,
    /// A failure in online play (docs/online-bindings.md, "Error reports"):
    /// the message names it, the stack is the connection diary.
    Online,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportError {
    pub kind: ReportKind,
    pub module: String,
    pub message: String,
    pub stack: String,
    pub fingerprint: String,
}

/// A report, exactly as it is shown and sent (docs/error-reports.md, version 1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Report {
    pub schema: u32,
    pub app: ReportApp,
    pub error: ReportError,
    #[serde(default)]
    pub test: bool,
}

/// What the relay answered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ReportSent {
    /// The issue number in the repository.
    pub issue: u32,
    /// The issue's page.
    pub url: String,
    /// The error was already reported (its count went up).
    pub repeat: bool,
}

// ---------------------------------------------------------------------------
// Removing personal details
// ---------------------------------------------------------------------------

/// The person's home folder and user name, to remove from reports.
#[derive(Debug, Clone, Default)]
pub struct Personal {
    pub home: Option<String>,
    pub user: Option<String>,
}

impl Personal {
    /// This computer's home folder and user name.
    pub fn here() -> Personal {
        let home = std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .ok()
            .filter(|h| h.len() > 1);
        let user = std::env::var("USER")
            .or_else(|_| std::env::var("USERNAME"))
            .ok()
            .filter(|u| u.len() > 1);
        Personal { home, user }
    }
}

/// Removes personal details from `text`: the home folder and user name, any
/// other user's home path, e-mail addresses and long tokens; a path into the
/// app's own sources keeps only its part from `src/` or `src-tauri/` on.
pub fn scrub(text: &str, personal: &Personal) -> String {
    let mut out = text.to_owned();
    if let Some(home) = &personal.home {
        out = replace_ignoring_slash_kind(&out, home, "~");
    }
    out = out
        .split_inclusive(['\n'])
        .map(scrub_line)
        .collect::<String>();
    if let Some(user) = &personal.user {
        out = replace_word(&out, user, "<user>");
    }
    out
}

/// Replaces `needle` in `text`, also when written with the other kind of slash.
fn replace_ignoring_slash_kind(text: &str, needle: &str, with: &str) -> String {
    let forward = needle.replace('\\', "/");
    let back = needle.replace('/', "\\");
    text.replace(needle, with)
        .replace(&forward, with)
        .replace(&back, with)
}

/// Replaces `word` where it is not part of a longer word.
fn replace_word(text: &str, word: &str, with: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(word) {
        let before = rest[..at].chars().next_back();
        let after = rest[at + word.len()..].chars().next();
        let inside = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '_');
        out.push_str(&rest[..at]);
        out.push_str(if inside(before) || inside(after) {
            word
        } else {
            with
        });
        rest = &rest[at + word.len()..];
    }
    out.push_str(rest);
    out
}

fn scrub_line(line: &str) -> String {
    line.split_inclusive([' ', '(', ')', '"', '\'', '<', '>', ','])
        .map(scrub_token)
        .collect()
}

/// One space-separated piece of a line.
fn scrub_token(token: &str) -> String {
    // Keep the separator the piece ends with.
    let (word, tail) = match token.char_indices().last() {
        Some((i, c)) if " ()\"'<>,".contains(c) => (&token[..i], &token[i..]),
        _ => (token, ""),
    };
    format!("{}{tail}", scrub_word(word))
}

fn scrub_word(word: &str) -> String {
    if word.contains('@') && word.contains('.') && !word.starts_with('@') {
        return "<e-mail>".into();
    }
    let unified = word.replace('\\', "/");
    // A library's file first (its path also has a /src/ in it).
    if let Some(at) = unified.find("/.cargo/registry/src/") {
        let rest = &unified[at + "/.cargo/registry/src/".len()..];
        let crate_path = rest.split_once('/').map_or(rest, |(_, p)| p);
        return format!("<cargo>/{crate_path}");
    }
    for marker in ["/src-tauri/", "/src/", "/assets/"] {
        if let Some(at) = unified.find(marker) {
            let prefix = &unified[..at];
            // An address in the app (tauri://localhost/assets/…) or a path into its sources.
            if prefix.contains('/') || prefix.contains(':') {
                return unified[at + 1..].to_owned();
            }
        }
    }
    let lower = unified.to_lowercase();
    // path-ok: text patterns searched in a report (Windows paths were turned into "/" above)
    for home in ["/home/", "/users/", "/root/", "c:/users/"] {
        if lower.contains(home) {
            return "<path>".into();
        }
    }
    let tokenish = word.len() >= 32
        && word
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "+/=_-".contains(c));
    if tokenish {
        return "<token>".into();
    }
    word.to_owned()
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

/// The same error on any computer, in any version, has the same fingerprint:
/// numbers and quoted text in the message, and line and column numbers in the
/// stack, do not count; the first five stack lines do.
pub fn fingerprint(kind: ReportKind, module: &str, message: &str, stack: &str) -> String {
    let normalise = |text: &str| {
        let mut out = String::new();
        let mut quoted = None;
        for c in text.chars() {
            match quoted {
                Some(q) if c == q => {
                    quoted = None;
                    out.push('…');
                }
                Some(_) => {}
                None if c == '"' || c == '\'' || c == '`' => quoted = Some(c),
                None if c.is_ascii_digit() => {
                    if !out.ends_with('#') {
                        out.push('#');
                    }
                }
                None => out.push(c),
            }
        }
        out
    };
    let mut hash = Sha256::new();
    hash.update(format!("{kind:?}\n{module}\n{}\n", normalise(message)));
    for line in stack.lines().filter(|l| !l.trim().is_empty()).take(5) {
        hash.update(normalise(line.trim()));
        hash.update("\n");
    }
    hash.finalize()[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// A module name as the report allows it: lowercase letters, digits and `-`.
fn module_name(module: &str) -> String {
    let name: String = module
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let name = name.trim_matches('-').chars().take(40).collect::<String>();
    if name.is_empty() { "app".into() } else { name }
}

fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut out: String = text.chars().take(max - 1).collect();
    out.push('…');
    out
}

/// Builds the report for an error: scrubbed, cut to the limits, fingerprinted.
pub fn prepare(
    app: ReportApp,
    kind: ReportKind,
    module: &str,
    message: &str,
    stack: &str,
    personal: &Personal,
    test: bool,
) -> Report {
    let module = module_name(module);
    let message = cut(
        &scrub(message, personal).replace(['\r', '\n'], " "),
        MAX_MESSAGE,
    );
    let stack_lines: Vec<String> = scrub(stack, personal)
        .lines()
        .map(str::trim_end)
        .filter(|l| !l.trim().is_empty())
        .take(MAX_STACK_LINES)
        .map(str::to_owned)
        .collect();
    let stack = cut(&stack_lines.join("\n"), MAX_STACK);
    let fingerprint = fingerprint(kind, &module, &message, &stack);
    Report {
        schema: 1,
        app,
        error: ReportError {
            kind,
            module,
            message,
            stack,
            fingerprint,
        },
        test,
    }
}

/// This computer's system as a report names it: `windows`, `macos` or `linux`.
pub fn os_name() -> &'static str {
    match std::env::consts::OS {
        "android" => "android",
        "macos" => "macos",
        "windows" => "windows",
        _ => "linux",
    }
}

/// This computer's processor type as a report names it: `x86_64` or `aarch64`.
pub fn arch_name() -> &'static str {
    match std::env::consts::ARCH {
        "aarch64" => "aarch64",
        _ => "x86_64",
    }
}

/// This computer's system as a report gives it.
pub fn app_info(version: &str, install_kind: InstallKind) -> ReportApp {
    ReportApp {
        version: version.to_owned(),
        os: os_name().into(),
        os_version: os_version(),
        arch: arch_name().into(),
        install_kind,
    }
}

/// The system's version, as plain as the report allows ("10.0.22631",
/// "14.5", "ubuntu 24.04"); "unknown" when it cannot be read.
fn os_version() -> String {
    let raw = os_version_raw().unwrap_or_default();
    let clean: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || " ._-".contains(*c))
        .take(40)
        .collect();
    let clean = clean.trim().to_owned();
    if clean.is_empty() {
        "unknown".into()
    } else {
        clean
    }
}

#[cfg(target_os = "android")]
fn os_version_raw() -> Option<String> {
    std::env::var("EIGHTH_RANK_ANDROID_VERSION").ok()
}

#[cfg(target_os = "linux")]
fn os_version_raw() -> Option<String> {
    // path-ok: Linux only (cfg target_os = "linux")
    let release = std::fs::read_to_string("/etc/os-release").ok()?;
    let field = |key: &str| {
        release.lines().find_map(|l| {
            l.strip_prefix(key)
                .and_then(|v| v.strip_prefix('='))
                .map(|v| v.trim_matches('"').to_owned())
        })
    };
    Some(format!(
        "{} {}",
        field("ID").unwrap_or_default(),
        field("VERSION_ID").unwrap_or_default()
    ))
}

#[cfg(target_os = "macos")]
fn os_version_raw() -> Option<String> {
    let out = std::process::Command::new("sw_vers")
        .arg("-productVersion")
        .output()
        .ok()?;
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

#[cfg(windows)]
fn os_version_raw() -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = std::process::Command::new("cmd")
        .args(["/c", "ver"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    // "Microsoft Windows [Version 10.0.22631.4602]" → "10.0.22631.4602"
    text.split("Version ")
        .nth(1)
        .map(|v| v.trim_end_matches([']', '\r', '\n', ' ']).to_owned())
}

#[cfg(not(any(
    target_os = "linux",
    target_os = "macos",
    target_os = "android",
    windows
)))]
fn os_version_raw() -> Option<String> {
    None
}

/// Whether reports are marked as tests (and the window may cause errors on purpose).
pub fn test_mode() -> bool {
    std::env::var_os(TEST_ENV).is_some_and(|v| !v.is_empty())
}

/// The relay's `/report`: RELAY_URL, or EIGHTH_RANK_ERROR_REPORTS_URL when set.
pub fn relay_url() -> String {
    std::env::var(RELAY_URL_ENV)
        .ok()
        .filter(|u| !u.is_empty())
        .unwrap_or_else(|| RELAY_URL.to_owned())
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

fn to_json(value: &impl Serialize) -> AppResult<Vec<u8>> {
    serde_json::to_vec(value).map_err(|e| AppError::ErrorReport(e.to_string()))
}

#[derive(Deserialize)]
struct RelayError {
    error: String,
}

/// The HTTP client for the relay: the whole answer within `timeout`, every
/// status as an answer, and `User-Agent: 8th-Rank/<version>` as the only
/// header that says anything.
pub(crate) fn relay_agent(version: &str, timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        // Split across the relay's addresses: one that does not answer from
        // this network is left for the next (as for updates: CONNECT_TIMEOUT).
        .timeout_connect(Some(crate::install::CONNECT_TIMEOUT))
        .http_status_as_error(false)
        .user_agent(format!("8th-Rank/{version}"))
        .build()
        .into()
}

/// Posts `report` to the relay at `url` (AppState's `report_relay`), exactly
/// as it is (nothing is added: the only header that says anything is
/// `User-Agent: 8th-Rank/<version>`).
pub fn send_to(url: &str, report: &Report) -> AppResult<ReportSent> {
    let mut response = relay_agent(&report.app.version, SEND_TIMEOUT)
        .post(url)
        .header("Content-Type", "application/json")
        .send(to_json(report)?)
        .map_err(|e| AppError::ErrorReport(format!("the report could not be sent ({e})")))?;
    let status = response.status().as_u16();
    let body = response.body_mut().read_to_string().map_err(|e| {
        AppError::ErrorReport(format!("the relay's answer could not be read ({e})"))
    })?;
    match status {
        200 | 201 => serde_json::from_str::<ReportSent>(&body).map_err(|e| {
            AppError::ErrorReport(format!("the relay's answer was not understood ({e})"))
        }),
        429 => Err(AppError::ErrorReport(
            "too many reports were sent just now; it was kept and can be sent later".into(),
        )),
        _ => {
            let why = serde_json::from_str::<RelayError>(&body)
                .map(|e| e.error)
                .unwrap_or_else(|_| format!("status {status}"));
            Err(AppError::ErrorReport(format!(
                "the relay refused the report ({why})"
            )))
        }
    }
}

// ---------------------------------------------------------------------------
// Reports waiting for the person's choice (Rust panics), and what was sent
// ---------------------------------------------------------------------------

fn pending_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(PENDING_DIR).join("pending")
}

fn sent_file(data_dir: &Path) -> PathBuf {
    data_dir.join(PENDING_DIR).join("sent.json")
}

fn valid_fingerprint(fingerprint: &str) -> bool {
    fingerprint.len() == 16
        && fingerprint
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

/// Keeps `report` until the person decides (a panic, possibly the app's last).
pub fn keep_pending(data_dir: &Path, report: &Report) -> AppResult<()> {
    if !valid_fingerprint(&report.error.fingerprint) {
        return Err(AppError::InvalidInput("bad fingerprint".into()));
    }
    let dir = pending_dir(data_dir);
    std::fs::create_dir_all(&dir)?;
    let file = dir.join(format!("{}.json", report.error.fingerprint));
    let temp = dir.join(format!("{}.json.part", report.error.fingerprint));
    std::fs::write(&temp, to_json(report)?)?;
    std::fs::rename(temp, file)?;
    Ok(())
}

/// The reports waiting for the person's choice, oldest first; unreadable files are skipped.
pub fn pending(data_dir: &Path) -> Vec<Report> {
    let Ok(entries) = std::fs::read_dir(pending_dir(data_dir)) else {
        return Vec::new();
    };
    let mut found: Vec<(std::time::SystemTime, Report)> = entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| {
            let when = e.metadata().and_then(|m| m.modified()).ok()?;
            let report = serde_json::from_slice(&std::fs::read(e.path()).ok()?).ok()?;
            Some((when, report))
        })
        .collect();
    found.sort_by_key(|(when, _)| *when);
    found.into_iter().map(|(_, r)| r).collect()
}

/// Removes a waiting report (sent, or the person chose not to).
pub fn forget(data_dir: &Path, fingerprint: &str) -> AppResult<()> {
    if !valid_fingerprint(fingerprint) {
        return Err(AppError::InvalidInput("bad fingerprint".into()));
    }
    match std::fs::remove_file(pending_dir(data_dir).join(format!("{fingerprint}.json"))) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

/// "<fingerprint> <version>" of every report sent from this computer: the same
/// error in the same version is offered only once.
fn sent_list(data_dir: &Path) -> Vec<String> {
    std::fs::read(sent_file(data_dir))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn was_sent(data_dir: &Path, report: &Report) -> bool {
    let key = format!("{} {}", report.error.fingerprint, report.app.version);
    sent_list(data_dir).contains(&key)
}

pub fn mark_sent(data_dir: &Path, report: &Report) -> AppResult<()> {
    let key = format!("{} {}", report.error.fingerprint, report.app.version);
    let mut list = sent_list(data_dir);
    if !list.contains(&key) {
        list.push(key);
    }
    // The newest 200 are plenty to stop repeats.
    let skip = list.len().saturating_sub(200);
    let list: Vec<String> = list.into_iter().skip(skip).collect();
    std::fs::create_dir_all(data_dir.join(PENDING_DIR))?;
    std::fs::write(sent_file(data_dir), to_json(&list)?)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Rust panics
// ---------------------------------------------------------------------------

/// After the default hook (which still prints the panic), writes a report of
/// the panic to the pending folder, so the window can offer it now, or at the
/// next start if the panic ended the app. `on_report` is told the fingerprint.
pub fn install_panic_hook(
    data_dir: PathBuf,
    app: ReportApp,
    on_report: impl Fn(&str) + Send + Sync + 'static,
) {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        default(info);
        let message = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| (*s).to_owned())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "a panic with no message".into());
        let location = info.location().map(|l| (l.file(), l.line(), l.column()));
        let backtrace = std::backtrace::Backtrace::force_capture().to_string();
        let report = panic_report(
            app.clone(),
            &message,
            location,
            &backtrace,
            &Personal::here(),
            test_mode(),
        );
        if was_sent(&data_dir, &report) {
            return;
        }
        if keep_pending(&data_dir, &report).is_ok() {
            on_report(&report.error.fingerprint);
        }
    }));
}

thread_local! {
    /// Lines a part of the app adds to a panic's report while it runs on this
    /// thread (online play's connection diary: labels and numbers only).
    static PANIC_CONTEXT: std::cell::RefCell<Option<std::sync::Arc<Vec<String>>>> =
        const { std::cell::RefCell::new(None) };
}

/// Runs `f` with `lines` added to the report of a panic inside it.
///
/// The lines are taken off again however `f` ends, a panic included: release
/// builds unwind (one online game's panic stops only that game), and the
/// thread then runs other games' tasks, whose reports must never carry this
/// game's diary.
pub fn with_panic_context<T>(lines: std::sync::Arc<Vec<String>>, f: impl FnOnce() -> T) -> T {
    struct Restore(Option<std::sync::Arc<Vec<String>>>);
    impl Drop for Restore {
        fn drop(&mut self) {
            let before = self.0.take();
            let _ = PANIC_CONTEXT.try_with(|c| {
                if let Ok(mut c) = c.try_borrow_mut() {
                    *c = before;
                }
            });
        }
    }
    let _restore = Restore(PANIC_CONTEXT.with(|c| c.replace(Some(lines))));
    f()
}

fn panic_context() -> Option<std::sync::Arc<Vec<String>>> {
    PANIC_CONTEXT
        .try_with(|c| c.try_borrow().ok().and_then(|c| c.clone()))
        .ok()
        .flatten()
}

/// The report of a panic: its message, where it happened, and the frames of
/// the backtrace that are this app's own functions.
pub fn panic_report(
    app: ReportApp,
    message: &str,
    location: Option<(&str, u32, u32)>,
    backtrace: &str,
    personal: &Personal,
    test: bool,
) -> Report {
    let module = location.map_or_else(|| "rust".into(), |(file, _, _)| module_from_rust_file(file));
    let at = location
        .map(|(file, line, column)| format!("at {file}:{line}:{column}"))
        .unwrap_or_default();
    let stack = format!("{at}\n{}", rust_frames(backtrace));
    let mut report = prepare(
        app,
        ReportKind::Panic,
        &module,
        message,
        &stack,
        personal,
        test,
    );
    // After the frames, and after the fingerprint was taken, so the same
    // panic still groups as one issue.
    if let Some(lines) = panic_context() {
        let used = report.error.stack.lines().count();
        let room = MAX_STACK_LINES.saturating_sub(used + 1);
        if room > 0 {
            let mut extra = String::from("\ncontext (newest last):");
            for line in lines.iter().rev().take(room).rev() {
                extra.push('\n');
                extra.push_str(line);
            }
            if report.error.stack.len() + extra.len() <= MAX_STACK {
                report.error.stack.push_str(&extra);
            }
        }
    }
    report
}

/// "src/updates.rs" → "updates"; "src/engine/mod.rs" → "engine".
fn module_from_rust_file(file: &str) -> String {
    let file = file.replace('\\', "/");
    let inside = file.split("src/").last().unwrap_or(&file);
    let first = inside.split('/').next().unwrap_or(inside);
    module_name(first.trim_end_matches(".rs"))
}

/// The backtrace's frames from this app's own code (function names only).
fn rust_frames(backtrace: &str) -> String {
    backtrace
        .lines()
        .map(str::trim)
        .filter_map(|l| l.split_once(": ").map(|(_, name)| name))
        .filter(|name| name.starts_with("eighth_rank") || name.starts_with("eighth_rank_lib"))
        .map(|name| format!("at {name}"))
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
pub(crate) mod tests;

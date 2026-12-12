//! "Report an issue" and "Request a feature" (docs/error-reports.md, "Report
//! an issue" and "Request a feature").
//!
//! A person writes a title and what happened (or an idea and what it would
//! help them do); [`prepare`] adds only the app's version, the system and the
//! processor type, and [`send_to`] posts it to the error-report relay's
//! `/issue`, which files it as a public issue. The answer becomes a
//! [`UserReportOutcome`] the window can put in plain words.

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// The longest title and description, in characters (Unicode code points),
/// as the window counts them and the relay checks them.
pub const MAX_TITLE: usize = 100;
pub const MAX_DESCRIPTION: usize = 2_000;

/// What the app adds to the person's words: nothing else about the computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UserReportApp {
    pub version: String,
    /// `windows`, `macos` or `linux`.
    pub os: String,
    /// `x86_64` or `aarch64`.
    pub arch: String,
}

/// Which button a report was sent from.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum UserReportKind {
    /// "Report an issue".
    #[default]
    Issue,
    /// "Request a feature".
    Feature,
}

impl UserReportKind {
    fn is_issue(&self) -> bool {
        *self == Self::Issue
    }
}

/// A report as it is sent (docs/error-reports.md, "Report an issue").
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UserReport {
    pub schema: u32,
    /// Left out for "Report an issue", which the relay takes as the kind
    /// when none is given: a report of the kind 0.6.0 sends reaches any relay.
    #[serde(default, skip_serializing_if = "UserReportKind::is_issue")]
    pub kind: UserReportKind,
    pub app: UserReportApp,
    pub title: String,
    pub description: String,
    pub test: bool,
}

/// Which limit a report met.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum ReportLimit {
    /// Several reports from this computer in the last minute.
    Now,
    /// This computer's reports for today (UTC).
    You,
    /// Everyone's reports for today (UTC).
    Today,
}

/// How sending went.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum UserReportOutcome {
    /// It became this issue.
    Sent { issue: u32, url: String },
    /// The relay could not be reached (no internet, or it did not answer).
    Offline,
    /// Too many reports: try later.
    TooMany { limit: ReportLimit },
    /// The relay did not accept it (it says why).
    Refused { reason: String },
    /// The relay answered, but could not file it just now (GitHub, say).
    Unavailable,
}

/// What this app adds to a report.
pub fn about(version: &str) -> UserReportApp {
    UserReportApp {
        version: version.to_owned(),
        os: super::os_name().into(),
        arch: super::arch_name().into(),
    }
}

/// A character that hides or changes how the text around it looks: control
/// characters and the direction overrides and isolates. The relay refuses them.
fn hidden(c: char) -> bool {
    c.is_control()
        || ('\u{202A}'..='\u{202E}').contains(&c)
        || ('\u{2066}'..='\u{2069}').contains(&c)
}

/// The title on one line, without hidden characters or outer spaces.
pub fn clean_title(title: &str) -> String {
    title
        .chars()
        .filter_map(|c| match c {
            '\t' | '\n' | '\r' => Some(' '),
            c if hidden(c) => None,
            c => Some(c),
        })
        .collect::<String>()
        .trim()
        .to_owned()
}

/// The description with `\n` line breaks, without hidden characters or outer blank lines.
pub fn clean_description(description: &str) -> String {
    description
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .chars()
        .filter(|&c| c == '\n' || c == '\t' || !hidden(c))
        .collect::<String>()
        .trim()
        .to_owned()
}

/// The report of `title` and `description`, cleaned and checked against the limits.
pub fn prepare(
    app: UserReportApp,
    kind: UserReportKind,
    title: &str,
    description: &str,
    test: bool,
) -> AppResult<UserReport> {
    let title = clean_title(title);
    let description = clean_description(description);
    let fits = |text: &str, max: usize| !text.is_empty() && text.chars().count() <= max;
    if !fits(&title, MAX_TITLE) {
        return Err(AppError::InvalidInput(format!(
            "the title must have 1 to {MAX_TITLE} characters"
        )));
    }
    if !fits(&description, MAX_DESCRIPTION) {
        return Err(AppError::InvalidInput(format!(
            "the description must have 1 to {MAX_DESCRIPTION} characters"
        )));
    }
    Ok(UserReport {
        schema: 1,
        kind,
        app,
        title,
        description,
        test,
    })
}

/// The relay's `/issue`, next to its `/report`.
pub fn issue_url(report_url: &str) -> String {
    let base = report_url
        .strip_suffix("/report")
        .unwrap_or_else(|| report_url.trim_end_matches('/'));
    format!("{base}/issue")
}

#[derive(Deserialize)]
struct Filed {
    issue: u32,
    url: String,
}

#[derive(Deserialize)]
struct Refusal {
    error: Option<String>,
    limit: Option<String>,
}

/// Posts `report` to `url`, waiting at most `timeout` for the whole answer.
pub fn send_to(url: &str, report: &UserReport, timeout: Duration) -> UserReportOutcome {
    // Only strings, numbers and true/false: it always serialises.
    let body = serde_json::to_vec(report).unwrap_or_default();
    let mut response = match super::relay_agent(&report.app.version, timeout)
        .post(url)
        .header("Content-Type", "application/json")
        .send(body)
    {
        Ok(response) => response,
        Err(e) => {
            log::warn!("the report could not be sent: {e}");
            return UserReportOutcome::Offline;
        }
    };
    let status = response.status().as_u16();
    let Ok(text) = response.body_mut().read_to_string() else {
        return UserReportOutcome::Unavailable;
    };
    match status {
        200 | 201 => {
            serde_json::from_str::<Filed>(&text).map_or(UserReportOutcome::Unavailable, |filed| {
                UserReportOutcome::Sent {
                    issue: filed.issue,
                    url: filed.url,
                }
            })
        }
        429 => {
            let limit = serde_json::from_str::<Refusal>(&text)
                .ok()
                .and_then(|r| r.limit);
            UserReportOutcome::TooMany {
                limit: match limit.as_deref() {
                    Some("sender") => ReportLimit::You,
                    Some("day") => ReportLimit::Today,
                    _ => ReportLimit::Now,
                },
            }
        }
        400..=499 => UserReportOutcome::Refused {
            reason: serde_json::from_str::<Refusal>(&text)
                .ok()
                .and_then(|r| r.error)
                .unwrap_or_else(|| format!("status {status}")),
        },
        _ => UserReportOutcome::Unavailable,
    }
}

#[cfg(test)]
mod tests;

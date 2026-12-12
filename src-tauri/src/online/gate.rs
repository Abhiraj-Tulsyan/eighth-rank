//! The version gate (docs/online-play.md, §11): online play only with the
//! newest version, found by the app's own update check (GitHub's
//! `latest.json`, `updates.rs`). The owner's decision 3: when GitHub cannot be
//! reached, online play is refused until the check succeeds.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::updates::{AvailableUpdate, UpdateCheck};

/// How long a passed check is reused by `online_create` / `online_join`.
pub const REUSE: Duration = Duration::from_secs(10 * 60);

/// What the gate says.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OnlineGate {
    /// This is the newest version: online play is open.
    Ok { version: String },
    /// A newer version is published: update first.
    UpdateNeeded { update: AvailableUpdate },
    /// GitHub could not be reached: refused until a check succeeds.
    Unreachable { reason: String },
    /// The check failed otherwise: refused.
    CheckFailed { reason: String },
}

impl OnlineGate {
    pub fn is_ok(&self) -> bool {
        matches!(self, OnlineGate::Ok { .. })
    }

    /// Why online play is refused, in words for the person.
    pub fn refusal(&self) -> Option<String> {
        match self {
            OnlineGate::Ok { .. } => None,
            OnlineGate::UpdateNeeded { update } => Some(format!(
                "Online play needs the newest 8th Rank ({}). You have {}.",
                update.version, update.current_version
            )),
            OnlineGate::Unreachable { .. } => Some(
                "Online play needs to check for the newest version first. Check your connection and try again."
                    .into(),
            ),
            OnlineGate::CheckFailed { reason } => Some(format!(
                "Online play needs to check for the newest version first, and the check failed: {reason}"
            )),
        }
    }
}

/// The gate's answer to an update check's result.
pub fn decide(found: AppResult<UpdateCheck>) -> OnlineGate {
    match found {
        Ok(UpdateCheck::UpToDate { current }) => OnlineGate::Ok { version: current },
        Ok(UpdateCheck::Available(update)) => OnlineGate::UpdateNeeded { update },
        Ok(UpdateCheck::Unreachable { reason }) => OnlineGate::Unreachable { reason },
        Err(err) => OnlineGate::CheckFailed {
            reason: err.to_string(),
        },
    }
}

/// When the gate last passed, so creating right after the check does not
/// ask GitHub twice.
#[derive(Default)]
pub struct GateMemory {
    passed_at: Mutex<Option<Instant>>,
}

impl GateMemory {
    pub fn remember(&self, gate: &OnlineGate, at: Instant) {
        *self.passed_at.lock().unwrap_or_else(|e| e.into_inner()) = gate.is_ok().then_some(at);
    }

    pub fn fresh(&self, now: Instant) -> bool {
        self.passed_at
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some_and(|at| now.saturating_duration_since(at) < REUSE)
    }
}

/// Refuses with the gate's words unless it passed.
pub fn require(gate: &OnlineGate) -> AppResult<()> {
    match gate.refusal() {
        None => Ok(()),
        Some(words) => Err(AppError::Online(words)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::updates::{InstallKind, InstallSupport};

    fn available() -> AvailableUpdate {
        AvailableUpdate {
            current_version: "0.5.2".into(),
            version: "0.6.0".into(),
            notes: None,
            date: None,
            release_url: crate::updates::release_page("0.6.0"),
            install: InstallSupport {
                kind: InstallKind::Deb,
                can_install: false,
                reason: Some("deb".into()),
            },
            critical: false,
            required: false,
        }
    }

    #[test]
    fn only_the_newest_version_passes() {
        let ok = decide(Ok(UpdateCheck::UpToDate {
            current: "0.6.0".into(),
        }));
        assert_eq!(
            ok,
            OnlineGate::Ok {
                version: "0.6.0".into()
            }
        );
        assert!(require(&ok).is_ok());
        assert_eq!(ok.refusal(), None);

        let newer = decide(Ok(UpdateCheck::Available(available())));
        assert!(!newer.is_ok());
        assert_eq!(
            newer.refusal().unwrap(),
            "Online play needs the newest 8th Rank (0.6.0). You have 0.5.2."
        );
        assert!(matches!(require(&newer), Err(AppError::Online(_))));
    }

    #[test]
    fn unreachable_github_is_refused() {
        // Owner's decision 3.
        let gate = decide(Ok(UpdateCheck::Unreachable {
            reason: "offline".into(),
        }));
        assert_eq!(
            gate,
            OnlineGate::Unreachable {
                reason: "offline".into()
            }
        );
        assert!(gate.refusal().unwrap().contains("Check your connection"));
        assert!(require(&gate).is_err());
    }

    #[test]
    fn a_failed_check_is_refused_with_its_reason() {
        let gate = decide(Err(AppError::Update(
            "not for this kind of computer".into(),
        )));
        assert!(
            matches!(&gate, OnlineGate::CheckFailed { reason } if reason.contains("kind of computer"))
        );
        assert!(gate.refusal().unwrap().contains("kind of computer"));
    }

    #[test]
    fn a_passed_gate_is_reused_for_ten_minutes_only() {
        let memory = GateMemory::default();
        let t0 = Instant::now();
        assert!(!memory.fresh(t0));
        memory.remember(
            &OnlineGate::Ok {
                version: "1".into(),
            },
            t0,
        );
        assert!(memory.fresh(t0 + Duration::from_secs(599)));
        assert!(!memory.fresh(t0 + REUSE));
        // A refused gate forgets the pass.
        memory.remember(&OnlineGate::Unreachable { reason: "x".into() }, t0);
        assert!(!memory.fresh(t0));
    }

    #[test]
    fn the_gate_is_json_for_the_window() {
        assert_eq!(
            serde_json::to_value(OnlineGate::Unreachable { reason: "r".into() }).unwrap(),
            serde_json::json!({"kind":"unreachable","reason":"r"})
        );
        let v = serde_json::to_value(OnlineGate::UpdateNeeded {
            update: available(),
        })
        .unwrap();
        assert_eq!(v["kind"], "updateNeeded");
        assert_eq!(v["update"]["version"], "0.6.0");
    }
}

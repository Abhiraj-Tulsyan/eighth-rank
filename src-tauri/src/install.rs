//! Installation metadata shared by the updater and error reports.
use serde::Serialize;
use std::time::Duration;

/// How long connecting may take, split evenly across a name's addresses.
/// GitHub's download servers have several, and from some networks one does
/// not answer: without this, a check waited on it for its whole 20 s and said
/// "unreachable" (about one check in four on such a network), and a download
/// waited minutes before trying the next address.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// How this copy of the app was installed, which decides whether it can
/// update itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum InstallKind {
    /// Windows, the `…-setup.exe` (NSIS, per user).
    WindowsSetup,
    /// Windows, the `.msi`.
    WindowsMsi,
    /// macOS, the `.app` (from the `.dmg`).
    MacApp,
    /// Linux, the `.AppImage`.
    AppImage,
    /// Linux, installed and refreshed by snapd.
    Snap,
    /// Linux, the `.deb` package.
    Deb,
    /// Linux, the `.rpm` package.
    Rpm,
    /// Not installed from one of the app's installers (a development build).
    Other,
}

#[cfg(target_os = "android")]
impl InstallKind {
    pub fn current() -> Self {
        Self::Other
    }
}

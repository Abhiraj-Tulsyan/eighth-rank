//! In-app updates (docs/architecture.md, "Updates").
//!
//! 1. **Check:** Tauri's updater fetches `latest.json` from the newest GitHub
//!    release. That one small file is the only thing the app ever fetches on
//!    its own, and only while "Check for updates when 8th Rank starts" is on or
//!    when the person presses "Check for updates".
//! 2. **Download and verify:** the new version is downloaded and checked
//!    against its minisign signature with the public key built into the app
//!    (`plugins.updater.pubkey` in tauri.conf.json). A file that does not match
//!    is refused before anything else happens.
//! 3. **Back up:** a verified copy of the database is written to
//!    `backups/pre-update-<from>-to-<to>-<time>.db` (the last few are kept). If
//!    the backup fails, nothing is installed and the person is told why; they
//!    may then choose to install without it (`without_backup`). The
//!    new version still backs up the database before it changes how it is
//!    stored (docs/database.md, "Backup before migrating").
//! 4. **Install:** Windows runs the new installer (per-user NSIS, passive: a
//!    progress bar, no questions) and the app closes and reopens by itself;
//!    macOS replaces the `.app` in place and Linux replaces the AppImage file,
//!    and the app restarts when the person chooses.
//!
//! Steps 2 to 4 are calls of their own ([`download`], [`back_up`], [`install`]): the window looks
//! between them at what an app that closes would cut short, and last of all right before the
//! install, which has nothing slow left to do. Each names the version the window shows, and is
//! refused ([`AppError::Superseded`]) once a check has found another one.
//!
//! The window cannot call the updater plugin directly: capabilities/default.json
//! grants none of its permissions, so every install goes through [`install`]
//! and is backed up first.
//!
//! **Required updates** (docs/signing.md, "Required updates"): `latest.json`
//! can mark a release required, but that file is not signed, so the window
//! blocks only after [`prepare`] has confirmed the update is genuine: the
//! file downloaded and its signature checked (kept, so the install does not
//! download it again), or, for a copy that cannot install it itself (.deb,
//! .rpm), the signature in `latest.json` checked as the release key's for
//! that version and the file found on the server. Anything else (offline, a
//! failed download, a bad signature) leaves the app usable.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use base64::Engine as _;
use serde::Serialize;
use tauri::utils::config::BundleType;
use tauri::{AppHandle, Runtime};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::commands::AppState;
use crate::db::{self, Db, backup};
use crate::error::{AppError, AppResult};

/// Where every published version is listed.
pub const RELEASES_URL: &str = "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases";
/// How long a check may take before it counts as "GitHub could not be reached".
pub const CHECK_TIMEOUT: Duration = Duration::from_secs(20);
/// How long a download may go without receiving anything before it is given
/// up (per read, so a slow download still finishes). Without it a connection
/// that stays open but stops sending would leave "Downloading" forever.
pub const STALL_TIMEOUT: Duration = Duration::from_secs(60);
pub use crate::install::{CONNECT_TIMEOUT, InstallKind};
/// Name of the backups taken before an update (`pre-update-<from>-to-<to>-<time>.db`).
pub const BACKUP_KIND: &str = "pre-update";
/// How many pre-update backups are kept (the newest); older ones are deleted.
pub const BACKUPS_KEPT: usize = 3;
/// How long engines get to exit before the Windows installer replaces them.
#[cfg_attr(not(windows), allow(dead_code))]
const ENGINE_EXIT_WAIT: Duration = Duration::from_secs(5);

/// A version's own page on GitHub, where its installers stay available.
pub fn release_page(version: &str) -> String {
    format!("{RELEASES_URL}/tag/v{version}")
}

#[cfg(target_os = "linux")]
fn is_our_snap(name: &str, root: &Path, exe: &Path) -> bool {
    name == "eighth-rank" && root.is_absolute() && exe == root.join("usr/bin/eighth-rank")
}

impl InstallKind {
    /// From the bundle type the bundler wrote into this program.
    pub fn from_bundle(bundle: Option<BundleType>) -> InstallKind {
        match bundle {
            Some(BundleType::Nsis) => InstallKind::WindowsSetup,
            Some(BundleType::Msi) => InstallKind::WindowsMsi,
            Some(BundleType::App | BundleType::Dmg) => InstallKind::MacApp,
            Some(BundleType::AppImage) => InstallKind::AppImage,
            Some(BundleType::Deb) => InstallKind::Deb,
            Some(BundleType::Rpm) => InstallKind::Rpm,
            _ => InstallKind::Other,
        }
    }

    /// How the running program was installed.
    pub fn current() -> InstallKind {
        // The Snap contains our published Debian executable. Its embedded
        // bundle type therefore describes the original file, not its updater.
        #[cfg(target_os = "linux")]
        if let (Ok(name), Some(root), Ok(exe)) = (
            std::env::var("SNAP_NAME"),
            std::env::var_os("SNAP"),
            std::env::current_exe(),
        ) && is_our_snap(&name, Path::new(&root), &exe)
        {
            return InstallKind::Snap;
        }
        InstallKind::from_bundle(tauri::utils::platform::bundle_type())
    }
}

/// Whether this copy can install a new version itself, and if not, why not.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InstallSupport {
    pub kind: InstallKind,
    pub can_install: bool,
    /// Why it cannot, in words for the person; `None` when it can.
    pub reason: Option<String>,
}

/// What the folder the app would be replaced in allows, found by trying.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    /// On a disk that cannot be written at all (a disk image, a read-only mount).
    pub read_only: bool,
    /// This user can create files in the folder.
    pub writable: bool,
}

impl Place {
    pub const WRITABLE: Place = Place {
        read_only: false,
        writable: true,
    };

    /// Tries to create (and removes) a small file in `dir`.
    pub fn probe(dir: &Path) -> Place {
        let probe = dir.join(format!(".8th-rank-write-check-{}", std::process::id()));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&probe)
        {
            Ok(file) => {
                drop(file);
                let _ = std::fs::remove_file(&probe);
                Place::WRITABLE
            }
            Err(err) if err.kind() == std::io::ErrorKind::ReadOnlyFilesystem => Place {
                read_only: true,
                writable: false,
            },
            Err(_) => Place {
                read_only: false,
                writable: false,
            },
        }
    }
}

const OTHER_REASON: &str = "This copy of 8th Rank was not installed from one of its installers (it may have been built from source), so it cannot update itself. Download the new version from its release page.";

/// Decides from how the app was installed and where it runs. `exe` is the
/// running program, `appimage` the AppImage file it runs from (Linux, set by
/// the AppImage runtime), `place` what the folder holding the app (the .app
/// bundle or the AppImage file) allows.
pub fn install_support(
    kind: InstallKind,
    exe: &Path,
    appimage: Option<&Path>,
    place: Place,
) -> InstallSupport {
    let manual = |reason: &str| InstallSupport {
        kind,
        can_install: false,
        reason: Some(reason.to_owned()),
    };
    let exe_text = exe.to_string_lossy();
    match kind {
        InstallKind::WindowsSetup | InstallKind::WindowsMsi => InstallSupport {
            kind,
            can_install: true,
            reason: None,
        },
        InstallKind::MacApp => {
            if !exe_text.contains(".app/Contents/MacOS/") {
                manual(OTHER_REASON)
            } else if exe_text.contains("/AppTranslocation/") {
                manual(
                    "macOS is running 8th Rank from a temporary read-only copy, because it was opened where it was downloaded. Move 8th Rank to Applications and open it from there; then it can update itself.",
                )
            } else if place.read_only {
                // A disk image is read-only; an app on any other disk (an
                // external one too) updates, with the administrator password
                // when its folder is not the user's (the updater asks for it).
                manual(
                    "8th Rank is running from its disk image (or another disk that cannot be written to). Drag it to Applications and open it from there; then it can update itself.",
                )
            } else {
                InstallSupport {
                    kind,
                    can_install: true,
                    reason: None,
                }
            }
        }
        InstallKind::AppImage => match appimage {
            // The new version replaces the file in its folder, which must be writable.
            Some(file) if file.is_absolute() && !place.writable => manual(
                "The folder 8th Rank's AppImage is in cannot be written to, so it cannot replace itself. Move the AppImage to a folder of your own (your home folder, for example), or download the new version from its release page.",
            ),
            Some(file) if file.is_absolute() => InstallSupport {
                kind,
                can_install: true,
                reason: None,
            },
            _ => manual(
                "This copy is not running from its AppImage file, so it cannot replace itself. Download the new version from its release page.",
            ),
        },
        // tauri-plugin-updater 2.14 can install these too, but only through
        // the system's package tools with the administrator password (pkexec,
        // else a password box piped to sudo, else sudo in a terminal). 8th
        // Rank never asks for that password: the person installs the package.
        InstallKind::Snap => manual(
            "The Snap Store updates this copy automatically. To update now, quit 8th Rank and use Ubuntu App Center or run sudo snap refresh eighth-rank in a terminal. If the update is still awaiting release, try again later.",
        ),
        InstallKind::Deb => manual(
            "8th Rank was installed from its .deb package, which only your system's package manager can update (it asks for your administrator password). Download the new .deb from the release page and open it.",
        ),
        InstallKind::Rpm => manual(
            "8th Rank was installed from its .rpm package, which only your system's package manager can update (it asks for your administrator password). Download the new .rpm from the release page and open it.",
        ),
        InstallKind::Other => manual(OTHER_REASON),
    }
}

/// [`install_support`] for the running app.
pub fn install_support_here<R: Runtime>(app: &AppHandle<R>) -> InstallSupport {
    let exe = tauri::utils::platform::current_exe().unwrap_or_default();
    #[cfg(target_os = "linux")]
    let appimage = tauri::Manager::env(app).appimage.map(PathBuf::from);
    #[cfg(not(target_os = "linux"))]
    let appimage: Option<PathBuf> = {
        let _ = app;
        None
    };
    let kind = InstallKind::current();
    // The folder the app is replaced in: the AppImage's, or the .app bundle's.
    let folder = match kind {
        InstallKind::AppImage => appimage.as_deref().and_then(Path::parent),
        InstallKind::MacApp => exe.ancestors().nth(3).and_then(Path::parent),
        _ => None,
    };
    let place = folder.map_or(Place::WRITABLE, Place::probe);
    install_support(kind, &exe, appimage.as_deref(), place)
}

/// A newer version, as published in `latest.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AvailableUpdate {
    pub current_version: String,
    pub version: String,
    /// The release notes (Markdown, shown as plain text).
    pub notes: Option<String>,
    /// When it was published (RFC 3339), if given.
    pub date: Option<String>,
    /// The new version's page on GitHub.
    pub release_url: String,
    pub install: InstallSupport,
    /// The release is marked critical (see [`marked_critical`]), or required:
    /// the window then says so and offers it at every start until it is
    /// installed.
    pub critical: bool,
    /// The release is marked required (see [`marked_required`]): once
    /// [`prepare`] has confirmed it is genuine, the window cannot be used until
    /// it is installed.
    pub required: bool,
}

/// Whether `latest.json` marks the release critical (`"critical": true`,
/// written by the release workflow when the version's CHANGELOG section has a
/// `### Critical` heading). Anything else, or no field (releases before
/// 0.5.0), is not critical. latest.json itself is not signed, only the files
/// it names are: this changes only the window's wording and how often it
/// offers the update, never what is installed or how it is checked.
pub fn marked_critical(manifest: &serde_json::Value) -> bool {
    manifest
        .get("critical")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

/// Whether `latest.json` marks the release required (`"required": true`,
/// written by the release workflow when the version's CHANGELOG section has a
/// `### Required` heading). Anything else, or no field (releases before
/// 0.7.0), is not required. latest.json is not signed: the window blocks only
/// after [`prepare`] has confirmed the update itself is genuine.
pub fn marked_required(manifest: &serde_json::Value) -> bool {
    manifest
        .get("required")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

/// What a check found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum UpdateCheck {
    /// This is the newest version.
    UpToDate { current: String },
    /// A newer version is published.
    Available(AvailableUpdate),
    /// GitHub could not be reached (no internet, or it did not answer), so
    /// nothing was checked. Not an error: the app works the same offline.
    Unreachable { reason: String },
}

/// How a download is going, streamed to the window: `percent` is `None` while the size is unknown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub percent: Option<u32>,
}

/// A finished install (macOS and Linux; on Windows the app closes instead).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InstalledUpdate {
    pub version: String,
    pub previous_version: String,
    /// The verified database backup taken just before installing; `None` when
    /// it could not be made and the person chose to install without it.
    pub backup_path: Option<String>,
    /// The page of the version that was replaced, to go back to it.
    pub previous_release_url: String,
}

/// How a required update was confirmed genuine by [`prepare`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum Confirmed {
    /// Downloaded and its signature checked against the release key; the
    /// download is kept for the install.
    Downloaded,
    /// This copy cannot install it itself (a .deb or .rpm package, say): the
    /// signature for this platform in `latest.json` was made by the release
    /// key for exactly this version, and the file is on the server.
    Published,
}

/// A required update [`prepare`] confirmed: the window may now block until it
/// is installed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PreparedUpdate {
    pub version: String,
    pub confirmed: Confirmed,
}

/// The update found by the last check, ready to install, and whether an
/// install is running.
pub struct UpdateState {
    pending: Mutex<Option<Update>>,
    /// A verified download ([`download`], or [`prepare`] of a required
    /// update), by version: what [`install`] puts in place.
    prepared: Mutex<Option<(String, Vec<u8>)>>,
    /// The backup made for it ([`back_up`]), by version.
    backed_up: Mutex<Option<(String, PathBuf)>>,
    installing: AtomicBool,
    /// The new version is being put in place (after the download and the
    /// backup): no engine may start then, or on Windows its program would be
    /// in use and the installer could not replace it.
    replacing: AtomicBool,
    /// [`STALL_TIMEOUT`] in milliseconds (tests shorten it).
    stall_timeout_ms: AtomicU64,
    /// Tests: the addresses a name resolves to.
    #[cfg(test)]
    test_resolve: Mutex<Option<(String, Vec<std::net::SocketAddr>)>>,
}

impl Default for UpdateState {
    fn default() -> Self {
        UpdateState {
            pending: Mutex::default(),
            prepared: Mutex::default(),
            backed_up: Mutex::default(),
            installing: AtomicBool::new(false),
            replacing: AtomicBool::new(false),
            stall_timeout_ms: AtomicU64::new(STALL_TIMEOUT.as_millis() as u64),
            #[cfg(test)]
            test_resolve: Mutex::default(),
        }
    }
}

impl UpdateState {
    /// Whether the new version is being put in place now (no engine may start).
    pub fn is_replacing(&self) -> bool {
        self.replacing.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub(crate) fn set_replacing(&self, replacing: bool) {
        self.replacing.store(replacing, Ordering::SeqCst);
    }

    fn stall_timeout(&self) -> Duration {
        Duration::from_millis(self.stall_timeout_ms.load(Ordering::SeqCst))
    }

    /// Tests: `host` resolves to `addrs`, in this order.
    #[cfg(test)]
    pub(crate) fn resolve_for_tests(&self, host: &str, addrs: Vec<std::net::SocketAddr>) {
        *self.test_resolve.lock().unwrap() = Some((host.to_owned(), addrs));
    }

    #[cfg(test)]
    pub(crate) fn set_stall_timeout(&self, timeout: Duration) {
        self.stall_timeout_ms
            .store(timeout.as_millis() as u64, Ordering::SeqCst);
    }

    fn set_pending(&self, update: Option<Update>) {
        *self.pending.lock().unwrap_or_else(|e| e.into_inner()) = update;
    }

    fn pending(&self) -> Option<Update> {
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// The update the window shows as `version`. Only that one is ever put in place: refused when a
    /// check has found another since, or that it was taken back.
    fn offered(&self, version: &str) -> AppResult<Update> {
        match self.pending() {
            Some(update) if update.version == version => Ok(update),
            Some(other) => Err(AppError::Superseded(format!(
                "Version {} was published meanwhile. Check for updates again.",
                other.version
            ))),
            None => Err(AppError::Superseded(
                "There is no update to install: check for updates first.".into(),
            )),
        }
    }

    /// One step at a time; `installing` is false again after it.
    fn begin_install(&self) -> AppResult<()> {
        if self.installing.swap(true, Ordering::SeqCst) {
            return Err(AppError::Update(
                "an update is already being installed".into(),
            ));
        }
        Ok(())
    }

    /// Keeps a verified download, while its version is still the one on offer.
    fn set_prepared(&self, version: &str, bytes: Vec<u8>) -> AppResult<()> {
        self.offered(version)?;
        *self.prepared.lock().unwrap_or_else(|e| e.into_inner()) =
            Some((version.to_owned(), bytes));
        Ok(())
    }

    fn set_backed_up(&self, backup: Option<(String, PathBuf)>) {
        *self.backed_up.lock().unwrap_or_else(|e| e.into_inner()) = backup;
    }

    /// The backup made for `version`, once.
    fn take_backed_up(&self, version: &str) -> Option<PathBuf> {
        let made = self
            .backed_up
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        made.and_then(|(v, path)| (v == version).then_some(path))
    }

    /// Whether a verified download of `version` is kept.
    pub fn is_prepared(&self, version: &str) -> bool {
        self.prepared
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .is_some_and(|(v, _)| v == version)
    }

    /// The kept download of `version`, if any (taken: an install that fails
    /// downloads again, as any install does).
    fn take_prepared(&self, version: &str) -> Option<Vec<u8>> {
        let mut prepared = self.prepared.lock().unwrap_or_else(|e| e.into_inner());
        match prepared.take() {
            Some((v, bytes)) if v == version => Some(bytes),
            other => {
                *prepared = other;
                None
            }
        }
    }

    /// Drops a kept download unless it is of `version` (what a check found now).
    fn keep_prepared_only_for(&self, version: Option<&str>) {
        let mut prepared = self.prepared.lock().unwrap_or_else(|e| e.into_inner());
        if prepared
            .as_ref()
            .is_some_and(|(v, _)| Some(v.as_str()) != version)
        {
            *prepared = None;
        }
    }
}

/// A failed check: network trouble is "unreachable" (said calmly, and the
/// start-up check stays silent); anything else is an error worth showing.
fn classify(err: tauri_plugin_updater::Error) -> AppResult<UpdateCheck> {
    use tauri_plugin_updater::Error as E;
    match err {
        // Not a reply we could read at all (offline, DNS, refused, timed out).
        E::Reqwest(e) if !e.is_decode() => Ok(UpdateCheck::Unreachable {
            reason: e.to_string(),
        }),
        // GitHub answered, but not with the file (an error page, or no release yet).
        E::ReleaseNotFound => Ok(UpdateCheck::Unreachable {
            reason: "GitHub did not answer with the update information.".into(),
        }),
        E::Network(message) => Ok(UpdateCheck::Unreachable { reason: message }),
        // A newer version exists, but no build for this kind of computer (an
        // ARM64 Linux built from source, say): said plainly, not as a fault.
        E::TargetNotFound(_) | E::TargetsNotFound(_) => Err(AppError::Update(format!(
            "a newer version is published, but not for this kind of computer ({}); see the release page",
            other_system()
        ))),
        other => Err(AppError::Update(other.to_string())),
    }
}

/// This computer's system and processor, as people say them ("Linux, aarch64").
fn other_system() -> String {
    let os = match std::env::consts::OS {
        "macos" => "macOS",
        "windows" => "Windows",
        "linux" => "Linux",
        other => other,
    };
    format!("{os}, {}", std::env::consts::ARCH)
}

/// Set (to anything) by the real-app tests and the smoke test: the app then
/// never asks GitHub, and a check answers "unreachable" (said calmly, silent
/// at start-up). Tests stay off the network and their screenshots never show
/// an update notice.
pub const NO_CHECK_ENV: &str = "EIGHTH_RANK_NO_UPDATE_CHECK";

/// Asks GitHub whether a newer version is published, and remembers it for [`install`].
pub async fn check<R: Runtime>(app: &AppHandle<R>, state: &UpdateState) -> AppResult<UpdateCheck> {
    let switched_off = std::env::var_os(NO_CHECK_ENV).is_some_and(|v| !v.is_empty());
    check_unless(app, state, switched_off).await
}

/// [`check`], or no request at all when `switched_off`.
pub(crate) async fn check_unless<R: Runtime>(
    app: &AppHandle<R>,
    state: &UpdateState,
    switched_off: bool,
) -> AppResult<UpdateCheck> {
    if switched_off {
        state.set_pending(None);
        return Ok(UpdateCheck::Unreachable {
            reason: format!("update checks are switched off ({NO_CHECK_ENV})"),
        });
    }
    let current = app.package_info().version.to_string();
    let updater = app
        .updater_builder()
        .timeout(CHECK_TIMEOUT)
        // The download inherits this client; the check has its own timeout.
        .configure_client({
            let stall = state.stall_timeout();
            #[cfg(test)]
            let resolve = state.test_resolve.lock().unwrap().clone();
            move |client| {
                let client = client.read_timeout(stall).connect_timeout(CONNECT_TIMEOUT);
                #[cfg(test)]
                let client = match &resolve {
                    Some((host, addrs)) => client.resolve_to_addrs(host, addrs),
                    None => client,
                };
                client
            }
        })
        .build()
        .map_err(|e| AppError::Update(e.to_string()))?;
    let found = updater.check().await;
    // A check that got no answer changes nothing: what an earlier one found can still be installed.
    // Any other decides, also one that comes while an update is under way (online play checks too):
    // the next step for another version is then refused (`offered`).
    if let Ok(found) = &found {
        state.set_pending(found.clone());
        state.keep_prepared_only_for(found.as_ref().map(|update| update.version.as_str()));
    }
    match found {
        Ok(Some(update)) => {
            let required = marked_required(&update.raw_json);
            let available = AvailableUpdate {
                current_version: update.current_version.clone(),
                version: update.version.clone(),
                notes: update.body.clone().filter(|n| !n.trim().is_empty()),
                date: update
                    .raw_json
                    .get("pub_date")
                    .and_then(|d| d.as_str())
                    .map(str::to_owned),
                release_url: release_page(&update.version),
                install: install_support_here(app),
                // A required release is critical too.
                critical: marked_critical(&update.raw_json) || required,
                required,
            };
            log::info!(
                "update check: {} is available{}",
                update.version,
                if available.required {
                    " (required)"
                } else if available.critical {
                    " (critical)"
                } else {
                    ""
                }
            );
            Ok(UpdateCheck::Available(available))
        }
        Ok(None) => {
            log::info!("update check: {current} is the newest version");
            Ok(UpdateCheck::UpToDate { current })
        }
        Err(err) => {
            log::info!("update check failed: {err}");
            classify(err)
        }
    }
}

/// A failed download in words: a stalled one says how long nothing came.
fn download_error(e: tauri_plugin_updater::Error, stall: Duration) -> AppError {
    match &e {
        tauri_plugin_updater::Error::Reqwest(r) if r.is_timeout() => AppError::Update(format!(
            "the download stopped: nothing arrived for {} seconds ({e})",
            stall.as_secs()
        )),
        _ => AppError::Update(e.to_string()),
    }
}

/// The release key the app trusts (`plugins.updater.pubkey` in tauri.conf.json).
fn updater_pubkey<R: Runtime>(app: &AppHandle<R>) -> AppResult<String> {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| AppError::Update("no update key in the app's configuration".into()))
}

/// Base64 text (a `.sig` file or the public key) decoded to its lines.
fn minisign_lines(base64_text: &str, what: &str) -> AppResult<Vec<String>> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_text.trim())
        .map_err(|_| AppError::Update(format!("the {what} is not base64")))?;
    let text = String::from_utf8(bytes)
        .map_err(|_| AppError::Update(format!("the {what} is not text")))?;
    Ok(text.lines().map(str::to_owned).collect())
}

fn base64_bytes(line: Option<&String>, len: usize, what: &str) -> AppResult<Vec<u8>> {
    base64::engine::general_purpose::STANDARD
        .decode(line.map(|l| l.trim()).unwrap_or_default())
        .ok()
        .filter(|b| b.len() == len)
        .ok_or_else(|| AppError::Update(format!("the {what} is not a minisign {what}")))
}

/// Checks, without the file, that `signature` (latest.json's entry for this
/// platform, a minisign `.sig` file in base64) was made by `pubkey` (the
/// release key, as tauri.conf.json holds it) for exactly `version`.
///
/// minisign signs a file's hash, then signs that signature together with its
/// trusted comment (which `tauri build` writes as `…\tversion:0.7.1`) with a
/// second, "global" signature, and only that one is checked here: it proves
/// the holder of the release key signed a file for that version. latest.json
/// is not signed, but it cannot make this up. Used for copies that cannot
/// install the file themselves (.deb, .rpm): they are blocked only when the
/// version is genuine, without downloading a package they cannot use.
pub fn signed_for_version(signature: &str, pubkey: &str, version: &str) -> AppResult<()> {
    let key_lines = minisign_lines(pubkey, "public key")?;
    let key = base64_bytes(key_lines.get(1), 42, "public key")?;
    if &key[..2] != b"Ed" {
        return Err(AppError::Update(
            "the public key is not an Ed25519 key".into(),
        ));
    }
    let sig_lines = minisign_lines(signature, "signature")?;
    let sig = base64_bytes(sig_lines.get(1), 74, "signature")?;
    let trusted = sig_lines
        .get(2)
        .and_then(|l| l.strip_prefix("trusted comment: "))
        .ok_or_else(|| AppError::Update("the signature has no trusted comment".into()))?;
    let global = base64_bytes(sig_lines.get(3), 64, "signature")?;
    if sig[2..10] != key[2..10] {
        return Err(AppError::Update(
            "the update was signed by another key than the one 8th Rank trusts".into(),
        ));
    }
    let mut signed = sig[10..].to_vec();
    signed.extend_from_slice(trusted.as_bytes());
    ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, &key[10..])
        .verify(&signed, &global)
        .map_err(|_| AppError::Update("the update's signature does not verify".into()))?;
    let signed_version = trusted
        .split('\t')
        .find_map(|field| field.strip_prefix("version:"))
        .ok_or_else(|| AppError::Update("the signature names no version".into()))?;
    if signed_version.trim_start_matches('v') != version.trim_start_matches('v') {
        return Err(AppError::Update(format!(
            "the update was signed for version {signed_version}, not {version}"
        )));
    }
    Ok(())
}

/// Asks the server whether `url` is there (a HEAD request, following
/// redirects as a download does), with the check's time limits.
async fn file_is_there(url: &str, state: &UpdateState) -> AppResult<()> {
    let client = reqwest::Client::builder()
        .user_agent(concat!("eighth-rank/", env!("CARGO_PKG_VERSION")))
        .timeout(CHECK_TIMEOUT)
        .connect_timeout(CONNECT_TIMEOUT);
    #[cfg(test)]
    let client = match state.test_resolve.lock().unwrap().clone() {
        Some((host, addrs)) => client.resolve_to_addrs(&host, &addrs),
        None => client,
    };
    #[cfg(not(test))]
    let _ = state;
    let response = client
        .build()
        .map_err(|e| AppError::Update(e.to_string()))?
        .head(url)
        .send()
        .await
        .map_err(|e| {
            AppError::Update(format!("the new version's file could not be reached ({e})"))
        })?;
    if !response.status().is_success() {
        return Err(AppError::Update(format!(
            "the new version's file is not on the server (HTTP {})",
            response.status().as_u16()
        )));
    }
    Ok(())
}

/// Confirms the required update found by the last [`check`] is genuine
/// before the window blocks (the module comment, "Required updates").
pub async fn prepare<R: Runtime>(
    app: &AppHandle<R>,
    state: &UpdateState,
) -> AppResult<PreparedUpdate> {
    prepare_for(state, &install_support_here(app), &updater_pubkey(app)?).await
}

/// [`prepare`] for a copy installed as `support` says, trusting `pubkey`.
/// Copies that install updates themselves download the file and check its
/// signature (kept for the install); others ([`InstallKind::Deb`],
/// [`InstallKind::Rpm`], or an install that cannot replace itself) check the
/// signature in latest.json ([`signed_for_version`]) and that the file is
/// there. A build from source ([`InstallKind::Other`]) is never stopped.
pub(crate) async fn prepare_for(
    state: &UpdateState,
    support: &InstallSupport,
    pubkey: &str,
) -> AppResult<PreparedUpdate> {
    let update = state
        .pending()
        .ok_or_else(|| AppError::Update("no update to prepare: check for updates first".into()))?;
    let version = update.version.clone();
    if !marked_required(&update.raw_json) {
        return Err(AppError::Update(format!(
            "{version} is not marked required: it is not prepared ahead"
        )));
    }
    if support.kind == InstallKind::Other {
        return Err(AppError::Update(
            "this copy of 8th Rank was not installed from one of its installers: a required update does not stop it".into(),
        ));
    }
    let confirmed = if support.can_install {
        if !state.is_prepared(&version) {
            let bytes = update
                .download(|_, _| {}, || {})
                .await
                .map_err(|e| download_error(e, state.stall_timeout()))?;
            state.set_prepared(&version, bytes)?;
        }
        Confirmed::Downloaded
    } else {
        signed_for_version(&update.signature, pubkey, &version)?;
        file_is_there(update.download_url.as_str(), state).await?;
        Confirmed::Published
    };
    log::info!("required update {version} confirmed ({confirmed:?})");
    Ok(PreparedUpdate { version, confirmed })
}

/// A version written into a backup's name: letters, digits, `.` and `-` only.
fn name_safe(version: &str) -> String {
    let safe: String = version
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' {
                c
            } else {
                '-'
            }
        })
        .collect();
    safe.replace("..", ".")
}

/// Writes the verified pre-update backup and keeps only the newest
/// [`BACKUPS_KEPT`] of them. Returns the new backup's path.
pub fn pre_update_backup(
    db: &Db,
    backups_dir: &Path,
    from: &str,
    to: &str,
    now_ms: i64,
) -> AppResult<PathBuf> {
    let prefix = format!("{BACKUP_KIND}-{}-to-{}", name_safe(from), name_safe(to));
    let dest = {
        let conn = db.lock();
        let dest = backup::backup_path(&conn, backups_dir, &prefix, now_ms)?;
        backup::backup_verified(&conn, &dest)?;
        dest
    };
    log::info!("pre-update backup written and verified: {}", dest.display());
    // Old backups going is housekeeping: it never stops the update.
    match backup::prune(backups_dir, BACKUP_KIND, BACKUPS_KEPT, Some(&dest)) {
        Ok(removed) => {
            for path in removed {
                log::info!("removed an older pre-update backup: {}", path.display());
            }
        }
        Err(err) => log::warn!("could not remove older pre-update backups: {err}"),
    }
    Ok(dest)
}

/// Downloads `update` with progress and checks its signature.
async fn fetch(
    state: &UpdateState,
    update: &Update,
    progress: &(dyn Fn(DownloadProgress) + Send + Sync),
) -> AppResult<Vec<u8>> {
    let mut downloaded: u64 = 0;
    let mut last_sent: Option<(Option<u32>, u64)> = None;
    update
        .download(
            |chunk, total| {
                downloaded += chunk as u64;
                let percent = total
                    .filter(|t| *t > 0)
                    .map(|t| u32::try_from((downloaded * 100 / t).min(100)).unwrap_or(100));
                let megabytes = downloaded >> 20;
                // At most one message per percent (or per MB while the size is unknown).
                let changed = match last_sent {
                    None => true,
                    Some((p, mb)) => p != percent || (percent.is_none() && mb != megabytes),
                };
                if changed {
                    last_sent = Some((percent, megabytes));
                    progress(DownloadProgress { percent });
                }
            },
            || {},
        )
        .await
        .map_err(|e| download_error(e, state.stall_timeout()))
}

/// Downloads `version`, checks its signature and keeps it for [`install`] (at once when it is kept
/// already, by an earlier call or by [`prepare`]).
pub async fn download<R: Runtime>(
    app: &AppHandle<R>,
    state: &UpdateState,
    version: &str,
    progress: impl Fn(DownloadProgress) + Send + Sync + 'static,
) -> AppResult<()> {
    self_updating(app)?;
    keep_download(state, version, &progress).await
}

/// [`download`] without the install-kind check. Refused while an install runs.
pub(crate) async fn keep_download(
    state: &UpdateState,
    version: &str,
    progress: &(dyn Fn(DownloadProgress) + Send + Sync),
) -> AppResult<()> {
    let update = state.offered(version)?;
    state.begin_install()?;
    let result = async {
        if state.is_prepared(version) {
            progress(DownloadProgress { percent: Some(100) });
            return Ok(());
        }
        let bytes = fetch(state, &update, progress).await?;
        state.set_prepared(version, bytes)
    }
    .await;
    state.installing.store(false, Ordering::SeqCst);
    result
}

/// Refuses for a copy that cannot install an update itself, with the reason.
fn self_updating<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    let support = install_support_here(app);
    if support.can_install {
        return Ok(());
    }
    Err(AppError::Update(support.reason.unwrap_or_else(|| {
        "this copy of 8th Rank cannot update itself".into()
    })))
}

/// Backs up the database for the update to `version`, once it is downloaded. Nothing is installed
/// without this, unless the person chose so after it failed ([`install`]).
pub fn back_up(state: &AppState, version: &str) -> AppResult<PathBuf> {
    let updates = &state.updates;
    let update = updates.offered(version)?;
    if !updates.is_prepared(version) {
        return Err(not_downloaded(version));
    }
    updates.begin_install()?;
    updates.set_backed_up(None);
    let made = state
        .db
        .as_ref()
        .map_err(|e| AppError::Backup(format!("the database could not be opened: {}", e.message)))
        .and_then(|db| {
            let backups_dir = state.data_dir.join(db::BACKUPS_DIR_NAME);
            pre_update_backup(
                db,
                &backups_dir,
                &update.current_version,
                version,
                crate::now_ms(),
            )
        });
    updates.installing.store(false, Ordering::SeqCst);
    let path = made.map_err(|err| {
        log::warn!("no backup before the update: {err}");
        AppError::Backup(format!(
            "the update was not installed, because a backup of your data could not be made first: {err}"
        ))
    })?;
    updates.set_backed_up(Some((version.to_owned(), path.clone())));
    Ok(path)
}

fn not_downloaded(version: &str) -> AppError {
    AppError::Update(format!("version {version} is not downloaded yet"))
}

/// Puts `version` in place: downloaded and verified ([`download`]) and backed up ([`back_up`])
/// before, or refused. `without_backup`: the person's choice, after being told that the backup
/// failed. `before_install` runs just before the new version is put in place. On Windows a
/// successful install closes the app (the installer reopens it), so this only returns on failure
/// there.
pub async fn install<R: Runtime>(
    app: &AppHandle<R>,
    state: &AppState,
    version: &str,
    without_backup: bool,
    before_install: impl FnOnce() + Send,
) -> AppResult<InstalledUpdate> {
    self_updating(app)?;
    run_install(state, version, without_backup, |update, bytes| async move {
        before_install();
        #[cfg(windows)]
        {
            // The installer must replace Stockfish too, which Windows refuses
            // while it runs (no new engine starts now: see `replacing`).
            let left = state
                .sessions
                .stop_all_and_wait_async(ENGINE_EXIT_WAIT)
                .await;
            if left > 0 {
                log::warn!("{left} engine(s) still running before the installer starts");
            }
        }
        tauri::async_runtime::spawn_blocking(move || update.install(bytes))
            .await
            .map_err(|e| AppError::Update(e.to_string()))?
            .map_err(|e| AppError::Update(e.to_string()))
    })
    .await
}

/// [`install`] without the install-kind check, with the last step given (tests
/// pass a fake). Refuses a second install while one runs.
pub(crate) async fn run_install<I, F>(
    state: &AppState,
    version: &str,
    without_backup: bool,
    put_in_place: I,
) -> AppResult<InstalledUpdate>
where
    I: FnOnce(Update, Vec<u8>) -> F,
    F: Future<Output = AppResult<()>>,
{
    let updates = &state.updates;
    let update = updates.offered(version)?;
    updates.begin_install()?;
    let result = async {
        let from = update.current_version.clone();
        let backup_path = updates.take_backed_up(version);
        if backup_path.is_none() {
            if !without_backup {
                return Err(AppError::Backup(
                    "the update was not installed, because your data was not backed up first"
                        .into(),
                ));
            }
            log::warn!("no backup before the update; installing anyway, as chosen");
        }
        let bytes = updates
            .take_prepared(version)
            .ok_or_else(|| not_downloaded(version))?;
        updates.replacing.store(true, Ordering::SeqCst);
        put_in_place(update, bytes).await?;
        log::info!("update {from} -> {version} installed");
        Ok(InstalledUpdate {
            version: version.to_owned(),
            previous_release_url: release_page(&from),
            previous_version: from,
            backup_path: backup_path.map(|path| path.display().to_string()),
        })
    }
    .await;
    updates.replacing.store(false, Ordering::SeqCst);
    updates.installing.store(false, Ordering::SeqCst);
    if let Err(err) = &result {
        log::warn!("update not installed: {err}");
    }
    result
}

#[cfg(test)]
mod tests;

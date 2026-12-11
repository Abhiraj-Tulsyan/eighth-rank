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
//!    may then choose to install without it (`install_if_backup_fails`). The
//!    new version still backs up the database before it changes how it is
//!    stored (docs/database.md, "Backup before migrating").
//! 4. **Install:** Windows runs the new installer (per-user NSIS, passive: a
//!    progress bar, no questions) and the app closes and reopens by itself;
//!    macOS replaces the `.app` in place and Linux replaces the AppImage file,
//!    and the app restarts when the person chooses.
//!
//! The window cannot call the updater plugin directly: capabilities/default.json
//! grants none of its permissions, so every install goes through [`install`]
//! and is backed up first.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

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
/// How long connecting may take, split evenly across a name's addresses.
/// GitHub's download servers have several, and from some networks one does
/// not answer: without this, a check waited on it for its whole 20 s and said
/// "unreachable" (about one check in four on such a network), and a download
/// waited minutes before trying the next address.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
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
    /// Linux, the `.deb` package.
    Deb,
    /// Linux, the `.rpm` package.
    Rpm,
    /// Not installed from one of the app's installers (a development build).
    Other,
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
    /// The release is marked critical (see [`marked_critical`]): the window
    /// then says so and offers it at every start until it is installed.
    pub critical: bool,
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

/// How an install is going, streamed to the window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(tag = "step", rename_all = "camelCase")]
pub enum InstallProgress {
    /// Downloading; `percent` is `None` while the size is unknown.
    Downloading { percent: Option<u32> },
    /// The download is verified; the database is being backed up.
    BackingUp,
    /// The new version is being put in place.
    Installing,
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

/// The update found by the last check, ready to install, and whether an
/// install is running.
pub struct UpdateState {
    pending: Mutex<Option<Update>>,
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
    state.set_pending(None);
    match found {
        Ok(Some(update)) => {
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
                critical: marked_critical(&update.raw_json),
            };
            log::info!(
                "update check: {} is available{}",
                update.version,
                if available.critical {
                    " (critical)"
                } else {
                    ""
                }
            );
            state.set_pending(Some(update));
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
    match backup::prune(backups_dir, BACKUP_KIND, BACKUPS_KEPT) {
        Ok(removed) => {
            for path in removed {
                log::info!("removed an older pre-update backup: {}", path.display());
            }
        }
        Err(err) => log::warn!("could not remove older pre-update backups: {err}"),
    }
    Ok(dest)
}

/// The order that keeps data safe: download (and verify), then back up, then
/// install. A failed download or verification takes no backup and installs
/// nothing. A failed backup installs nothing, unless the person chose to
/// install anyway (`install_if_backup_fails`, offered after a backup failed):
/// then the backup is still tried, and the update goes in without one only if
/// it fails again. Returns the backup made, if any.
pub(crate) async fn download_backup_install<D, B, I, F>(
    download: D,
    backup: B,
    install_if_backup_fails: bool,
    install: I,
    progress: &(dyn Fn(InstallProgress) + Send + Sync),
) -> AppResult<Option<PathBuf>>
where
    D: Future<Output = AppResult<Vec<u8>>>,
    B: FnOnce() -> AppResult<PathBuf>,
    I: FnOnce(Vec<u8>) -> F,
    F: Future<Output = AppResult<()>>,
{
    let bytes = download.await?;
    progress(InstallProgress::BackingUp);
    let backup_path = match backup() {
        Ok(path) => Some(path),
        Err(err) if install_if_backup_fails => {
            log::warn!("no backup before the update ({err}); installing anyway, as chosen");
            None
        }
        Err(err) => {
            return Err(AppError::Backup(format!(
                "the update was not installed, because a backup of your data could not be made first: {err}"
            )));
        }
    };
    progress(InstallProgress::Installing);
    install(bytes).await?;
    Ok(backup_path)
}

/// Downloads the update found by the last [`check`], checks its signature,
/// backs up the database and installs it (without the backup only when it
/// fails and `install_if_backup_fails`). `before_install` runs just before
/// the new version is put in place. On Windows a successful install closes
/// the app (the installer reopens it), so this only returns on failure there.
pub async fn install<R: Runtime>(
    app: &AppHandle<R>,
    state: &AppState,
    install_if_backup_fails: bool,
    progress: impl Fn(InstallProgress) + Send + Sync + 'static,
    before_install: impl FnOnce() + Send,
) -> AppResult<InstalledUpdate> {
    let support = install_support_here(app);
    if !support.can_install {
        return Err(AppError::Update(support.reason.unwrap_or_else(|| {
            "this copy of 8th Rank cannot update itself".into()
        })));
    }
    run_install(
        state,
        install_if_backup_fails,
        progress,
        |update, bytes| async move {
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
        },
    )
    .await
}

/// [`install`] without the install-kind check, with the last step given (tests
/// pass a fake). Refuses a second install while one runs.
pub(crate) async fn run_install<P, I, F>(
    state: &AppState,
    install_if_backup_fails: bool,
    progress: P,
    put_in_place: I,
) -> AppResult<InstalledUpdate>
where
    P: Fn(InstallProgress) + Send + Sync + 'static,
    I: FnOnce(Update, Vec<u8>) -> F,
    F: Future<Output = AppResult<()>>,
{
    let update = state
        .updates
        .pending()
        .ok_or_else(|| AppError::Update("no update to install: check for updates first".into()))?;
    if state.updates.installing.swap(true, Ordering::SeqCst) {
        return Err(AppError::Update(
            "an update is already being installed".into(),
        ));
    }
    let result = async {
        let backups_dir = state.data_dir.join(db::BACKUPS_DIR_NAME);
        let (from, to) = (update.current_version.clone(), update.version.clone());

        let mut downloaded: u64 = 0;
        let mut last_sent: Option<(Option<u32>, u64)> = None;
        let download = async {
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
                            progress(InstallProgress::Downloading { percent });
                        }
                    },
                    || {},
                )
                .await
                .map_err(|e| match &e {
                    tauri_plugin_updater::Error::Reqwest(r) if r.is_timeout() => {
                        AppError::Update(format!(
                            "the download stopped: nothing arrived for {} seconds ({e})",
                            state.updates.stall_timeout().as_secs()
                        ))
                    }
                    _ => AppError::Update(e.to_string()),
                })
        };
        let backup_path = download_backup_install(
            download,
            || {
                let db = state.db.as_ref().map_err(|e| {
                    AppError::Backup(format!("the database could not be opened: {}", e.message))
                })?;
                pre_update_backup(db, &backups_dir, &from, &to, crate::now_ms())
            },
            install_if_backup_fails,
            |bytes| {
                state.updates.replacing.store(true, Ordering::SeqCst);
                put_in_place(update.clone(), bytes)
            },
            &progress,
        )
        .await?;
        log::info!("update {from} -> {to} installed");
        Ok(InstalledUpdate {
            version: to,
            previous_release_url: release_page(&from),
            previous_version: from,
            backup_path: backup_path.map(|path| path.display().to_string()),
        })
    }
    .await;
    state.updates.replacing.store(false, Ordering::SeqCst);
    state.updates.installing.store(false, Ordering::SeqCst);
    if let Err(err) = &result {
        log::warn!("update not installed: {err}");
    }
    result
}

#[cfg(test)]
mod tests;

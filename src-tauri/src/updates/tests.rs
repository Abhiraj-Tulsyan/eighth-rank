//! Update tests: the install-kind rules, the pre-update backup, the order
//! download → backup → install, and real checks and downloads through Tauri's
//! updater against a local web server standing in for GitHub, with updates
//! signed by a throwaway key made for each test.

use super::*;

use std::collections::HashMap;
use std::io::{Read, Write as _};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::thread::JoinHandle;

use serde_json::{Value, json};
use tauri::Manager;
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{
    INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets,
};
use tauri::webview::InvokeRequest;

const NOW: i64 = 1_765_372_500_042;

// ---------------------------------------------------------------------------
// Which installs can update themselves
// ---------------------------------------------------------------------------

#[test]
fn installers_and_packages_map_to_install_kinds() {
    let cases = [
        (Some(BundleType::Nsis), InstallKind::WindowsSetup),
        (Some(BundleType::Msi), InstallKind::WindowsMsi),
        (Some(BundleType::App), InstallKind::MacApp),
        (Some(BundleType::Dmg), InstallKind::MacApp),
        (Some(BundleType::AppImage), InstallKind::AppImage),
        (Some(BundleType::Deb), InstallKind::Deb),
        (Some(BundleType::Rpm), InstallKind::Rpm),
        (Some(BundleType::Pacman), InstallKind::Other),
        (None, InstallKind::Other),
    ];
    for (bundle, kind) in cases {
        let name = format!("{bundle:?}");
        assert_eq!(InstallKind::from_bundle(bundle), kind, "{name}");
    }
}

#[cfg(target_os = "linux")]
#[test]
fn a_snap_uses_the_store_even_when_the_original_package_was_a_deb() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("eighth-rank").join("2");
    let exe = root.join("usr/bin/eighth-rank");
    assert!(is_our_snap("eighth-rank", &root, &exe));
    assert!(!is_our_snap("other", &root, &exe));
    assert!(!is_our_snap(
        "eighth-rank",
        &root,
        &dir.path().join("eighth-rank")
    ));
    let support = install_support(InstallKind::Snap, &exe, None, Place::WRITABLE);
    assert!(!support.can_install);
    let reason = support.reason.unwrap();
    assert!(reason.contains("snap refresh eighth-rank"));
    assert!(!reason.contains(".deb"));
}

#[test]
fn windows_installs_update_themselves() {
    for kind in [InstallKind::WindowsSetup, InstallKind::WindowsMsi] {
        let support = install_support(
            kind,
            Path::new(r"C:\Users\someone\AppData\Local\8th Rank\eighth-rank.exe"),
            None,
            Place::WRITABLE,
        );
        assert!(support.can_install, "{kind:?}");
        assert_eq!(support.reason, None);
    }
}

#[test]
fn a_mac_app_updates_itself_except_from_a_read_only_disk() {
    let at =
        |exe: &str, place: Place| install_support(InstallKind::MacApp, Path::new(exe), None, place);
    let can = |exe: &str| at(exe, Place::WRITABLE);
    // path-ok: macOS paths as input; install_support reads them as text on every system
    assert!(can("/Applications/8th Rank.app/Contents/MacOS/eighth-rank").can_install);
    assert!(can("/Users/someone/Apps/8th Rank.app/Contents/MacOS/eighth-rank").can_install);
    // An external disk is fine: only a read-only one (the disk image) is not.
    // path-ok: as above
    assert!(can("/Volumes/My Disk/Apps/8th Rank.app/Contents/MacOS/eighth-rank").can_install);
    // A folder that is not the user's: the updater asks for the administrator password.
    let not_mine = Place {
        read_only: false,
        writable: false,
    };
    // path-ok: as above
    assert!(
        at(
            "/Applications/8th Rank.app/Contents/MacOS/eighth-rank",
            not_mine
        )
        .can_install
    );

    let read_only = Place {
        read_only: true,
        writable: false,
    };
    // path-ok: as above
    let from_dmg = at(
        "/Volumes/8th Rank/8th Rank.app/Contents/MacOS/eighth-rank",
        read_only,
    );
    assert!(!from_dmg.can_install);
    assert!(from_dmg.reason.unwrap().contains("Drag it to Applications"));

    // path-ok: as above
    let translocated = can(
        "/private/var/folders/x/T/AppTranslocation/1234/d/8th Rank.app/Contents/MacOS/eighth-rank",
    );
    assert!(!translocated.can_install);
    assert!(
        translocated
            .reason
            .unwrap()
            .contains("Move 8th Rank to Applications")
    );

    // A development build is not inside an app bundle.
    let dev = can("/src/eighth-rank/src-tauri/target/debug/eighth-rank");
    assert!(!dev.can_install);
    assert!(
        dev.reason
            .unwrap()
            .contains("not installed from one of its installers")
    );
}

#[test]
fn an_appimage_updates_itself_only_when_it_runs_from_its_file() {
    // path-ok: an input (the AppImage's own binary), never compared as text
    let exe = Path::new("/tmp/.mount_8thRanXYZ/usr/bin/eighth-rank");
    // The AppImage runtime gives an absolute path (a path that is absolute
    // wherever the test runs: "/home/…" has no drive letter on Windows).
    let file = std::env::temp_dir().join("8th Rank.AppImage");
    let running = install_support(InstallKind::AppImage, exe, Some(&file), Place::WRITABLE);
    assert!(running.can_install);
    assert_eq!(running.reason, None);

    for appimage in [None, Some(Path::new("relative.AppImage"))] {
        let support = install_support(InstallKind::AppImage, exe, appimage, Place::WRITABLE);
        assert!(!support.can_install, "{appimage:?}");
        assert!(support.reason.unwrap().contains("AppImage file"));
    }

    // Its folder cannot be written (another user's, or a read-only disk): it
    // could not replace itself, so it says so before downloading anything.
    for place in [
        Place {
            read_only: false,
            writable: false,
        },
        Place {
            read_only: true,
            writable: false,
        },
    ] {
        let support = install_support(InstallKind::AppImage, exe, Some(&file), place);
        assert!(!support.can_install, "{place:?}");
        assert!(support.reason.unwrap().contains("cannot be written to"));
    }
}

#[test]
fn a_folder_is_probed_by_writing_in_it() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(Place::probe(dir.path()), Place::WRITABLE);
    assert_eq!(
        std::fs::read_dir(dir.path()).unwrap().count(),
        0,
        "the probe file is removed"
    );
    // A folder that does not exist cannot be written.
    assert!(!Place::probe(&dir.path().join("missing")).writable);

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let locked = dir.path().join("locked");
        std::fs::create_dir(&locked).unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o555)).unwrap();
        let place = Place::probe(&locked);
        // root can write anywhere: the check means nothing there.
        let root = std::fs::write(locked.join("root-check"), b"").is_ok();
        if !root {
            assert_eq!(
                place,
                Place {
                    read_only: false,
                    writable: false
                }
            );
        }
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
}

#[test]
fn deb_and_rpm_installs_are_sent_to_the_download_page_with_the_reason() {
    for (kind, file) in [(InstallKind::Deb, ".deb"), (InstallKind::Rpm, ".rpm")] {
        // path-ok: an input, never compared as text
        let support = install_support(
            kind,
            Path::new("/usr/bin/eighth-rank"),
            None,
            Place::WRITABLE,
        );
        assert!(!support.can_install);
        let reason = support.reason.unwrap();
        assert!(reason.contains(file), "{reason}");
        assert!(reason.contains("administrator password"), "{reason}");
        assert!(reason.contains("release page"), "{reason}");
    }
}

#[test]
fn other_builds_cannot_update_themselves() {
    let support = install_support(
        InstallKind::Other,
        Path::new("/x/eighth-rank"),
        None,
        Place::WRITABLE,
    );
    assert!(!support.can_install);
    assert!(support.reason.unwrap().contains("release page"));
}

#[test]
fn release_pages_are_tagged_with_v() {
    assert_eq!(
        release_page("0.3.0"),
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.0"
    );
}

#[test]
fn versions_are_made_safe_for_backup_names() {
    assert_eq!(name_safe("0.3.0"), "0.3.0");
    assert_eq!(name_safe("1.0.0-beta.2"), "1.0.0-beta.2");
    assert_eq!(name_safe("1.0.0+build/7"), "1.0.0-build-7");
    assert_eq!(name_safe("1..2"), "1.2");
}

// ---------------------------------------------------------------------------
// The pre-update backup
// ---------------------------------------------------------------------------

/// An app state on a real database file in a temporary folder, with a marker.
fn state_with_marker(dir: &Path) -> AppState {
    let state = AppState::open(dir.join("data"), dir.join("bin"), NOW);
    crate::db::settings::set(
        &state.db.as_ref().unwrap().lock(),
        "test.marker",
        "\"kept\"",
        NOW,
    )
    .unwrap();
    state
}

fn marker_in(path: &Path) -> String {
    let copy =
        rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .unwrap();
    copy.query_row(
        "SELECT value FROM settings WHERE key = 'test.marker'",
        [],
        |r| r.get(0),
    )
    .unwrap()
}

fn file_names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .map(|e| e.unwrap().file_name().into_string().unwrap())
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

#[test]
fn the_pre_update_backup_is_verified_named_by_versions_and_only_the_last_three_are_kept() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_with_marker(dir.path());
    let backups = state.data_dir.join(crate::db::BACKUPS_DIR_NAME);
    std::fs::create_dir_all(&backups).unwrap();
    // A pre-migration backup is another kind: never removed by this rotation.
    std::fs::write(
        backups.join("pre-migration-v2-to-v3-20250101-000000-000.db"),
        b"x",
    )
    .unwrap();

    let db = state.db.as_ref().unwrap();
    let first = pre_update_backup(db, &backups, "0.3.0", "0.3.1", NOW).unwrap();
    assert_eq!(
        first.file_name().unwrap().to_str().unwrap(),
        "pre-update-0.3.0-to-0.3.1-20251210-131500-042.db"
    );
    assert_eq!(marker_in(&first), "\"kept\"");
    backup::verify_backup(&first, crate::db::migrations::LATEST_VERSION).unwrap();

    for day in 1..=4 {
        pre_update_backup(db, &backups, "0.3.1", "0.4.0", NOW + day * 86_400_000).unwrap();
    }
    assert_eq!(
        file_names(&backups),
        [
            "pre-migration-v2-to-v3-20250101-000000-000.db",
            "pre-update-0.3.1-to-0.4.0-20251212-131500-042.db",
            "pre-update-0.3.1-to-0.4.0-20251213-131500-042.db",
            "pre-update-0.3.1-to-0.4.0-20251214-131500-042.db",
        ]
    );
}

#[test]
fn the_pre_update_backup_just_made_is_kept_when_the_clock_went_back() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_with_marker(dir.path());
    let backups = state.data_dir.join(crate::db::BACKUPS_DIR_NAME);
    let db = state.db.as_ref().unwrap();
    // Three made while the computer's clock was ahead, then one after it was put right.
    for day in 400..403 {
        pre_update_backup(db, &backups, "0.3.0", "0.3.1", NOW + day * 86_400_000).unwrap();
    }
    let made = pre_update_backup(db, &backups, "0.3.1", "0.4.0", NOW).unwrap();
    assert!(made.exists(), "{} is gone", made.display());
    assert_eq!(file_names(&backups).len(), 3);
}

// ---------------------------------------------------------------------------
// Real checks and downloads, against a local server standing in for GitHub
// ---------------------------------------------------------------------------

/// Each path's status and body.
type Routes = Arc<std::sync::Mutex<HashMap<String, (u16, Vec<u8>)>>>;

/// A minimal web server: each path answers with a fixed status and body.
struct Server {
    base: String,
    addr: SocketAddr,
    routes: Routes,
    /// Paths that send their headers and half the body, then nothing.
    stalls: Arc<std::sync::Mutex<Vec<String>>>,
    /// Every path asked for, in order (`HEAD /path` for a HEAD request).
    requests: Arc<std::sync::Mutex<Vec<String>>>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Server {
    fn start() -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let routes: Routes = Arc::default();
        let stalls: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
        let stop = Arc::new(AtomicBool::new(false));
        let requests: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
        let thread = {
            let (routes, stalls, stop, requests) = (
                routes.clone(),
                stalls.clone(),
                stop.clone(),
                requests.clone(),
            );
            std::thread::spawn(move || {
                for stream in listener.incoming() {
                    if stop.load(Ordering::SeqCst) {
                        break;
                    }
                    if let Ok(stream) = stream {
                        // One thread per connection: a stalled answer must not
                        // hold up the next request.
                        let (routes, stalls, requests) =
                            (routes.clone(), stalls.clone(), requests.clone());
                        std::thread::spawn(move || answer(stream, &routes, &stalls, &requests));
                    }
                }
            })
        };
        Server {
            base: format!("http://{addr}"),
            addr,
            routes,
            stalls,
            requests,
            stop,
            thread: Some(thread),
        }
    }

    fn route(&self, path: &str, status: u16, body: impl Into<Vec<u8>>) {
        self.routes
            .lock()
            .unwrap()
            .insert(path.to_owned(), (status, body.into()));
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base)
    }

    /// From now on `path` sends its headers and half its body, then stops
    /// sending (the connection stays open for a few seconds).
    fn stall(&self, path: &str) {
        self.stalls.lock().unwrap().push(path.to_owned());
    }

    fn unstall(&self, path: &str) {
        self.stalls.lock().unwrap().retain(|p| p != path);
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(self.addr); // wakes the accept loop
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn answer(
    mut stream: TcpStream,
    routes: &std::sync::Mutex<HashMap<String, (u16, Vec<u8>)>>,
    stalls: &std::sync::Mutex<Vec<String>>,
    requests: &std::sync::Mutex<Vec<String>>,
) {
    let mut request = Vec::new();
    let mut buf = [0u8; 1024];
    while !request.windows(4).any(|w| w == b"\r\n\r\n") {
        match stream.read(&mut buf) {
            Ok(0) | Err(_) => return,
            Ok(n) => request.extend_from_slice(&buf[..n]),
        }
    }
    let head = String::from_utf8_lossy(&request);
    let method = head.split_whitespace().next().unwrap_or("GET").to_owned();
    let path = head.split_whitespace().nth(1).unwrap_or("/").to_owned();
    requests.lock().unwrap().push(if method == "HEAD" {
        format!("HEAD {path}")
    } else {
        path.clone()
    });
    let (status, body) = routes
        .lock()
        .unwrap()
        .get(&path)
        .cloned()
        .unwrap_or((404, b"not found".to_vec()));
    let _ = write!(
        stream,
        "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n",
        body.len()
    );
    if method == "HEAD" {
        return;
    }
    if stalls.lock().unwrap().contains(&path) {
        let _ = stream.write_all(&body[..body.len() / 2]);
        let _ = stream.flush();
        // The other half comes once it is unstalled; the connection ends after 5 s without that.
        let end = std::time::Instant::now() + Duration::from_secs(5);
        while stalls.lock().unwrap().contains(&path) {
            if std::time::Instant::now() > end {
                return;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        let _ = stream.write_all(&body[body.len() / 2..]);
        return;
    }
    let _ = stream.write_all(&body);
}

/// A throwaway signing key, like the one the release workflow signs with.
struct Key(minisign::KeyPair);

fn b64(text: &str) -> String {
    base64::engine::general_purpose::STANDARD.encode(text)
}

impl Key {
    fn new() -> Key {
        Key(minisign::KeyPair::generate_unencrypted_keypair().unwrap())
    }

    /// As `plugins.updater.pubkey` holds it.
    fn public(&self) -> String {
        b64(&self.0.pk.to_box().unwrap().to_string())
    }

    /// As a `.sig` file written by `tauri build` holds it (bound to `version`).
    fn sign(&self, data: &[u8], version: &str) -> String {
        let signature = minisign::sign(
            Some(&self.0.pk),
            &self.0.sk,
            std::io::Cursor::new(data),
            Some(&format!(
                "timestamp:1765372500\tfile:update.bin\tversion:{version}"
            )),
            Some("signature from tauri secret key"),
        )
        .unwrap();
        b64(&signature.to_string())
    }
}

/// `latest.json` for this computer's platform.
fn manifest(version: &str, url: &str, signature: &str) -> String {
    let platform = tauri_plugin_updater::target().unwrap();
    json!({
        "version": version,
        "notes": "New things.",
        "pub_date": "2026-12-20T10:00:00Z",
        "platforms": { platform: { "url": url, "signature": signature } }
    })
    .to_string()
}

struct TestApp {
    _dir: tempfile::TempDir,
    app: tauri::App<MockRuntime>,
    window: tauri::WebviewWindow<MockRuntime>,
}

impl TestApp {
    fn state(&self) -> tauri::State<'_, AppState> {
        self.app.state::<AppState>()
    }

    fn check(&self) -> AppResult<UpdateCheck> {
        tauri::async_runtime::block_on(check(self.app.handle(), &self.state().updates))
    }

    fn backups(&self) -> Vec<String> {
        file_names(&self.state().data_dir.join(crate::db::BACKUPS_DIR_NAME))
    }

    /// The version the window would show: what the last check left.
    fn offered(&self) -> String {
        let pending = self.state().updates.pending();
        pending.map_or("0.2.0".into(), |update| update.version)
    }

    /// Installs as the window does ([`TestApp::install_choosing`]).
    fn install(
        &self,
    ) -> (
        AppResult<InstalledUpdate>,
        Option<Vec<u8>>,
        Vec<&'static str>,
    ) {
        self.install_choosing(false)
    }

    /// The window's three steps, with the person's choice to install if the backup fails: the real
    /// download, verification and backup. Returns what was put in place, and the steps begun.
    fn install_choosing(
        &self,
        install_if_backup_fails: bool,
    ) -> (
        AppResult<InstalledUpdate>,
        Option<Vec<u8>>,
        Vec<&'static str>,
    ) {
        let version = self.offered();
        let mut steps = vec!["download"];
        if let Err(err) = self.download().0 {
            return (Err(err), None, steps);
        }
        steps.push("back up");
        let backed_up = back_up(&self.state(), &version);
        if let Err(err) = backed_up
            && !install_if_backup_fails
        {
            return (Err(err), None, steps);
        }
        steps.push("install");
        let (result, installed) = self.put_in_place(&version, install_if_backup_fails);
        (result, installed, steps)
    }

    /// The last step alone: it only records the bytes it was given.
    fn put_in_place(
        &self,
        version: &str,
        without_backup: bool,
    ) -> (AppResult<InstalledUpdate>, Option<Vec<u8>>) {
        let installed: Arc<std::sync::Mutex<Option<Vec<u8>>>> = Arc::default();
        let into = installed.clone();
        let state = self.state();
        let replacing_seen = Arc::new(AtomicBool::new(false));
        let seen = replacing_seen.clone();
        let updates = &state.updates;
        let result = tauri::async_runtime::block_on(run_install(
            &state,
            version,
            without_backup,
            |update, bytes| {
                assert_eq!(update.version, version);
                // While the new version is put in place, no engine may start.
                seen.store(updates.is_replacing(), Ordering::SeqCst);
                async move {
                    *into.lock().unwrap() = Some(bytes);
                    Ok(())
                }
            },
        ));
        let bytes = installed.lock().unwrap().take();
        if bytes.is_some() {
            assert!(
                replacing_seen.load(Ordering::SeqCst),
                "engines were not held off"
            );
        }
        assert!(
            !state.updates.is_replacing(),
            "engines may start again afterwards"
        );
        (result, bytes)
    }

    /// The first step, without the check of how this copy was installed. Returns each percentage.
    fn download(&self) -> (AppResult<()>, Vec<Option<u32>>) {
        let steps = std::sync::Mutex::new(Vec::new());
        let state = self.state();
        let result = tauri::async_runtime::block_on(keep_download(
            &state.updates,
            &self.offered(),
            &|DownloadProgress { percent }| steps.lock().unwrap().push(percent),
        ));
        (result, steps.into_inner().unwrap())
    }

    fn invoke(&self, cmd: &str, args: Value) -> Result<Value, Value> {
        let url = if cfg!(windows) {
            "http://tauri.localhost"
        } else {
            "tauri://localhost"
        };
        get_ipc_response(
            &self.window,
            InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: url.parse().unwrap(),
                body: InvokeBody::Json(args),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
        .map(|body| body.deserialize::<Value>().unwrap())
    }
}

/// The app (version 0.1.0, Tauri's mock runtime) with the real updater plugin,
/// checking `endpoint` and trusting `key`.
fn app_checking(endpoint: &str, key: &Key) -> TestApp {
    let dir = tempfile::tempdir().unwrap();
    let state = state_with_marker(dir.path());
    app_with(dir, state, endpoint, key)
}

/// An app with the given state (in `dir`), checking `endpoint` and trusting `key`.
fn app_with(dir: tempfile::TempDir, state: AppState, endpoint: &str, key: &Key) -> TestApp {
    let mut context = mock_context(noop_assets());
    context.config_mut().plugins.0.insert(
        "updater".into(),
        json!({
            "pubkey": key.public(),
            "endpoints": [endpoint],
            "dangerousInsecureTransportProtocol": true,
            "requireSignedVersion": true,
        }),
    );
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(crate::specta_builder::<MockRuntime>().invoke_handler())
        .manage(state)
        .build(context)
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    TestApp {
        _dir: dir,
        app,
        window,
    }
}

/// A server offering `0.2.0` (the payload `bytes`, signed by `key`).
fn offering(bytes: &[u8], signed_by: &Key, signed_for: &str) -> Server {
    let server = Server::start();
    let signature = signed_by.sign(bytes, signed_for);
    server.route(
        "/latest.json",
        200,
        manifest("0.2.0", &server.url("/update.bin"), &signature),
    );
    server.route("/update.bin", 200, bytes);
    server
}

#[test]
fn a_newer_version_is_found_with_its_notes_date_and_release_page() {
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);

    let UpdateCheck::Available(found) = app.check().unwrap() else {
        panic!("expected an update");
    };
    assert_eq!(found.current_version, "0.1.0");
    assert_eq!(found.version, "0.2.0");
    assert_eq!(found.notes.as_deref(), Some("New things."));
    assert_eq!(found.date.as_deref(), Some("2026-12-20T10:00:00Z"));
    assert_eq!(
        found.release_url,
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.2.0"
    );
    // A test program is not an installed app.
    assert!(!found.install.can_install);
    // Not marked critical.
    assert!(!found.critical);
}

/// [`offering`]'s `latest.json` with `critical` set to `value` (left out when `None`).
fn offering_marked(server: &Server, key: &Key, value: Option<Value>) {
    let mut manifest: Value = serde_json::from_str(&manifest(
        "0.2.0",
        &server.url("/update.bin"),
        &key.sign(b"new version", "0.2.0"),
    ))
    .unwrap();
    if let Some(value) = value {
        manifest["critical"] = value;
    }
    server.route("/latest.json", 200, manifest.to_string());
}

#[test]
fn a_release_marked_critical_is_found_critical_and_nothing_else_is() {
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    for (value, expected) in [
        (Some(json!(true)), true),
        (Some(json!(false)), false),
        // Not true or false (the published update check refuses these): not critical.
        (Some(json!("true")), false),
        (Some(json!(1)), false),
        (Some(Value::Null), false),
        // Every latest.json before 0.5.0: no field.
        (None, false),
    ] {
        offering_marked(&server, &key, value.clone());
        let UpdateCheck::Available(found) = app.check().unwrap() else {
            panic!("expected an update for {value:?}");
        };
        assert_eq!(found.critical, expected, "{value:?}");
        // The rest is read as for any release.
        assert_eq!(found.version, "0.2.0");
        assert_eq!(found.notes.as_deref(), Some("New things."));
    }
}

#[test]
fn critical_is_read_from_the_manifest_alone() {
    assert!(marked_critical(
        &json!({ "version": "0.2.0", "critical": true })
    ));
    for manifest in [
        json!({ "version": "0.2.0" }),
        json!({ "version": "0.2.0", "critical": false }),
        json!({ "version": "0.2.0", "critical": "yes" }),
        json!({ "version": "0.2.0", "critical": { "value": true } }),
        json!({ "version": "0.2.0", "platforms": { "x": { "critical": true } } }),
        json!("critical"),
    ] {
        assert!(!marked_critical(&manifest), "{manifest}");
    }
}

#[test]
fn a_critical_release_is_installed_only_as_verified_as_any_other() {
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    offering_marked(&server, &key, Some(json!(true)));
    // One byte changed on the way: refused, critical or not, and nothing backed up.
    server.route("/update.bin", 200, b"new versioN".to_vec());
    let app = app_checking(&server.url("/latest.json"), &key);
    assert!(matches!(app.check().unwrap(), UpdateCheck::Available(u) if u.critical));
    let (result, installed, _) = app.install();
    assert!(matches!(result, Err(AppError::Update(_))), "{result:?}");
    assert_eq!(installed, None, "nothing may be installed");
    assert!(app.backups().is_empty());

    // The genuine file: backed up, then installed, as for any update.
    server.route("/update.bin", 200, b"new version".to_vec());
    let (result, installed, _) = app.install();
    assert_eq!(result.unwrap().version, "0.2.0");
    assert_eq!(installed.as_deref(), Some(&b"new version"[..]));
    assert_eq!(app.backups().len(), 1);
}

#[test]
fn switched_off_for_tests_no_request_is_made() {
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    let result =
        tauri::async_runtime::block_on(check_unless(app.app.handle(), &app.state().updates, true))
            .unwrap();
    assert!(matches!(result, UpdateCheck::Unreachable { reason } if reason.contains(NO_CHECK_ENV)));
    assert!(server.requests.lock().unwrap().is_empty());
    // Without the switch, the same app asks.
    assert!(matches!(app.check().unwrap(), UpdateCheck::Available(_)));
    assert_eq!(*server.requests.lock().unwrap(), ["/latest.json"]);
}

#[test]
fn the_same_or_an_older_version_is_up_to_date() {
    let key = Key::new();
    for version in ["0.1.0", "0.0.9"] {
        let server = Server::start();
        server.route(
            "/latest.json",
            200,
            manifest(version, &server.url("/x"), &key.sign(b"x", version)),
        );
        let app = app_checking(&server.url("/latest.json"), &key);
        assert_eq!(
            app.check().unwrap(),
            UpdateCheck::UpToDate {
                current: "0.1.0".into()
            },
            "{version}"
        );
    }
}

#[test]
fn no_internet_is_unreachable_not_an_error() {
    // A port where nothing listens: the connection is refused, as when offline.
    // Port 1: nothing listens there and only root may open it, so it is refused, and no other test
    // thread can take it (a port freed by this test could be handed to another test's server).
    let port = 1;
    let app = app_checking(&format!("http://127.0.0.1:{port}/latest.json"), &Key::new());
    assert!(matches!(
        app.check().unwrap(),
        UpdateCheck::Unreachable { .. }
    ));
}

#[test]
fn an_error_page_instead_of_the_file_is_unreachable_not_an_error() {
    for status in [404, 500, 503] {
        let server = Server::start();
        server.route("/latest.json", status, "nope");
        let app = app_checking(&server.url("/latest.json"), &Key::new());
        assert!(
            matches!(app.check().unwrap(), UpdateCheck::Unreachable { .. }),
            "{status}"
        );
    }
}

#[test]
fn a_broken_or_incomplete_file_is_an_error() {
    let key = Key::new();
    let server = Server::start();
    let app = app_checking(&server.url("/latest.json"), &key);

    server.route("/latest.json", 200, "this is not JSON");
    assert!(matches!(app.check(), Err(AppError::Update(_))));

    // A newer version, but nothing for this platform.
    server.route(
        "/latest.json",
        200,
        json!({ "version": "0.2.0", "platforms": { "beos-m68k": { "url": "http://x/y", "signature": "z" } } })
            .to_string(),
    );
    let err = app.check().unwrap_err().to_string();
    assert!(err.contains("not for this kind of computer"), "{err}");
    assert!(err.contains(std::env::consts::ARCH), "{err}");
}

#[test]
fn a_verified_update_is_backed_up_and_then_installed() {
    let key = Key::new();
    let payload = vec![7u8; 300_000];
    let server = offering(&payload, &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    assert!(matches!(app.check().unwrap(), UpdateCheck::Available(_)));

    let (result, installed, steps) = app.install();
    let done = result.unwrap();
    assert_eq!(installed.as_deref(), Some(payload.as_slice()));
    assert_eq!(done.version, "0.2.0");
    assert_eq!(done.previous_version, "0.1.0");
    assert_eq!(
        done.previous_release_url,
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.1.0"
    );
    let backup = PathBuf::from(done.backup_path.as_deref().expect("a backup was made"));
    assert!(
        backup
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("pre-update-0.1.0-to-0.2.0-"),
        "{}",
        backup.display()
    );
    assert_eq!(marker_in(&backup), "\"kept\"");
    assert_eq!(app.backups().len(), 1);

    assert_eq!(steps, ["download", "back up", "install"]);
    // The download was used up, so this one fetches the file again.
    let (result, percents) = app.download();
    result.unwrap();
    assert!(percents.len() > 2, "{percents:?}");
    assert_eq!(percents.last(), Some(&Some(100)));
    assert!(
        percents.windows(2).all(|w| w[0] < w[1]),
        "one message per percent, rising: {percents:?}"
    );
}

#[test]
fn a_tampered_download_is_refused_before_any_backup() {
    let key = Key::new();
    let server = offering(b"genuine new version", &key, "0.2.0");
    // The same signature, but one byte changed on the way.
    server.route("/update.bin", 200, b"genuine new versioN".to_vec());
    let app = app_checking(&server.url("/latest.json"), &key);
    assert!(matches!(app.check().unwrap(), UpdateCheck::Available(_)));

    let (result, installed, _) = app.install();
    assert!(matches!(result, Err(AppError::Update(_))), "{result:?}");
    assert_eq!(installed, None, "nothing may be installed");
    assert!(app.backups().is_empty(), "no backup for a refused update");
}

#[test]
fn an_update_signed_by_another_key_is_refused() {
    let trusted = Key::new();
    let server = offering(b"new version", &Key::new(), "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &trusted);
    assert!(matches!(app.check().unwrap(), UpdateCheck::Available(_)));

    let (result, installed, _) = app.install();
    assert!(matches!(result, Err(AppError::Update(_))), "{result:?}");
    assert_eq!(installed, None);
    assert!(app.backups().is_empty());
}

#[test]
fn an_older_release_announced_as_a_newer_version_is_refused() {
    // Genuinely signed, but for 0.0.5: a changed latest.json cannot pass an
    // old release off as 0.2.0 (`requireSignedVersion`).
    let key = Key::new();
    let server = offering(b"old release", &key, "0.0.5");
    let app = app_checking(&server.url("/latest.json"), &key);
    assert!(matches!(app.check().unwrap(), UpdateCheck::Available(_)));

    let (result, installed, _) = app.install();
    let err = result.unwrap_err();
    assert!(
        err.to_string().contains("signed for version 0.0.5"),
        "{err}"
    );
    assert_eq!(installed, None);
}

#[test]
fn nothing_is_installed_without_a_backup() {
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    assert!(matches!(app.check().unwrap(), UpdateCheck::Available(_)));
    // The backups folder cannot be created: a file is in its place.
    std::fs::write(
        app.state().data_dir.join(crate::db::BACKUPS_DIR_NAME),
        b"not a folder",
    )
    .unwrap();

    let (result, installed, steps) = app.install();
    let err = result.unwrap_err();
    assert!(matches!(err, AppError::Backup(_)), "{err}");
    assert!(err.to_string().contains("was not installed"), "{err}");
    assert_eq!(installed, None);
    assert_eq!(steps, ["download", "back up"]);
}

#[test]
fn chosen_after_a_failed_backup_the_real_update_installs_without_one() {
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    assert!(matches!(app.check().unwrap(), UpdateCheck::Available(_)));
    let backups = app.state().data_dir.join(crate::db::BACKUPS_DIR_NAME);
    std::fs::write(&backups, b"not a folder").unwrap();

    // First the person is told; then they choose to install anyway.
    let (refused, _, _) = app.install();
    assert!(matches!(refused, Err(AppError::Backup(_))), "{refused:?}");
    let (result, installed, steps) = app.install_choosing(true);
    let done = result.unwrap();
    assert_eq!(done.backup_path, None);
    assert_eq!(done.version, "0.2.0");
    assert_eq!(installed.as_deref(), Some(b"new version".as_slice()));
    // The backup is still tried first.
    assert_eq!(steps, ["download", "back up", "install"]);
    // Still a file, not a folder: nothing was written there.
    assert!(backups.is_file());
}

#[test]
fn chosen_after_a_failed_backup_a_working_backup_is_still_made() {
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    assert!(matches!(app.check().unwrap(), UpdateCheck::Available(_)));

    let (result, _, _) = app.install_choosing(true);
    let done = result.unwrap();
    let backup = PathBuf::from(done.backup_path.as_deref().expect("a backup was made"));
    assert_eq!(marker_in(&backup), "\"kept\"");
    assert_eq!(app.backups().len(), 1);
}

#[test]
fn a_database_that_could_not_be_opened_counts_as_a_failed_backup() {
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let dir = tempfile::tempdir().unwrap();
    // Not a database: the app opens without one.
    let data = dir.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(
        data.join(crate::db::DB_FILE_NAME),
        b"this is not a database file",
    )
    .unwrap();
    let state = AppState::open(data, dir.path().join("bin"), NOW);
    assert!(state.db.is_err(), "the app runs without its database");
    let app = app_with(dir, state, &server.url("/latest.json"), &key);
    assert!(matches!(app.check().unwrap(), UpdateCheck::Available(_)));

    let (refused, installed, _) = app.install();
    let err = refused.unwrap_err();
    assert!(matches!(err, AppError::Backup(_)), "{err}");
    assert!(err.to_string().contains("could not be opened"), "{err}");
    assert_eq!(installed, None);

    // A new version may be what fixes it: the person can install anyway.
    let (result, installed, _) = app.install_choosing(true);
    assert_eq!(result.unwrap().backup_path, None);
    assert_eq!(installed.as_deref(), Some(b"new version".as_slice()));
}

#[test]
fn a_download_that_stops_coming_is_given_up_and_can_be_tried_again() {
    let key = Key::new();
    let payload = vec![7u8; 256 * 1024];
    let server = offering(&payload, &key, "0.2.0");
    server.stall("/update.bin");
    let app = app_checking(&server.url("/latest.json"), &key);
    app.state()
        .updates
        .set_stall_timeout(Duration::from_secs(1));
    assert!(matches!(app.check().unwrap(), UpdateCheck::Available(_)));

    let started = std::time::Instant::now();
    let (result, installed, _) = app.install();
    let err = result.unwrap_err();
    assert!(err.to_string().contains("the download stopped"), "{err}");
    assert!(
        started.elapsed() < Duration::from_secs(4),
        "given up after about 1 s"
    );
    assert_eq!(installed, None);
    assert!(app.backups().is_empty(), "no backup for a failed download");

    // Not stuck "installing": the next try downloads and installs.
    server.unstall("/update.bin");
    let (result, installed, _) = app.install();
    result.unwrap();
    assert_eq!(installed.as_deref(), Some(payload.as_slice()));
}

#[test]
fn an_address_that_does_not_answer_is_left_for_the_next_one() {
    // GitHub's download servers have several addresses, and from some
    // networks one does not answer. Here the name's first address never does
    // (192.0.2.1, kept for documentation, RFC 5737) and its second is the
    // server: the check must move on, not wait out its 20 s.
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let port = server.addr.port();
    let app = app_checking(&format!("http://updates.example:{port}/latest.json"), &key);
    let dead: std::net::SocketAddr = format!("192.0.2.1:{port}").parse().unwrap();
    app.state()
        .updates
        .resolve_for_tests("updates.example", vec![dead, server.addr]);
    let started = std::time::Instant::now();
    let found = app.check().unwrap();
    let took = started.elapsed();
    assert!(matches!(found, UpdateCheck::Available(_)), "{found:?}");
    assert!(took < Duration::from_secs(12), "took {took:?}");
}

#[test]
fn installing_needs_a_check_first_and_runs_once_at_a_time() {
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);

    let (result, _, _) = app.install();
    assert!(
        result
            .unwrap_err()
            .to_string()
            .contains("check for updates first"),
        "no check yet"
    );

    assert!(matches!(app.check().unwrap(), UpdateCheck::Available(_)));
    app.state().updates.installing.store(true, Ordering::SeqCst);
    let (result, installed, _) = app.install();
    assert!(
        result
            .unwrap_err()
            .to_string()
            .contains("already being installed")
    );
    assert_eq!(installed, None);
}

#[test]
fn a_check_that_finds_nothing_forgets_the_earlier_update() {
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    assert!(matches!(app.check().unwrap(), UpdateCheck::Available(_)));
    let (url, signature) = (server.url("/update.bin"), key.sign(b"new version", "0.1.0"));
    server.route("/latest.json", 200, manifest("0.1.0", &url, &signature));
    assert!(matches!(app.check().unwrap(), UpdateCheck::UpToDate { .. }));
    let (result, installed, _) = app.install();
    assert!(
        result
            .unwrap_err()
            .to_string()
            .contains("check for updates first")
    );
    assert_eq!(installed, None);
}

#[test]
fn the_update_commands_speak_camel_case_through_ipc() {
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);

    let found = app.invoke("update_check", json!({})).unwrap();
    assert_eq!(found["kind"], "available");
    assert_eq!(found["currentVersion"], "0.1.0");
    assert_eq!(found["version"], "0.2.0");
    assert_eq!(found["notes"], "New things.");
    assert_eq!(found["date"], "2026-12-20T10:00:00Z");
    assert_eq!(
        found["releaseUrl"],
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.2.0"
    );
    assert_eq!(found["install"]["canInstall"], false);
    assert!(found["install"]["reason"].is_string());
    assert_eq!(found["critical"], false);
    assert_eq!(found["required"], false);

    // Not marked required: nothing is prepared ahead.
    let err = app.invoke("update_prepare", json!({})).unwrap_err();
    assert_eq!(err["kind"], "update");

    // This test program cannot update itself: refused with the reason, nothing installed.
    let err = app
        .invoke(
            "update_install",
            json!({ "version": "0.2.0", "withoutBackup": true }),
        )
        .unwrap_err();
    assert_eq!(err["kind"], "update");
    let err = app
        .invoke("update_back_up", json!({ "version": "0.2.0" }))
        .unwrap_err();
    assert_eq!(err["kind"], "update", "nothing is downloaded: {err}");
    assert!(app.backups().is_empty());
    // Another version than the one the last check found.
    let err = app
        .invoke("update_back_up", json!({ "version": "0.3.0" }))
        .unwrap_err();
    assert_eq!(err["kind"], "superseded");

    let err = app
        .invoke(
            "update_download",
            json!({ "version": "0.2.0", "onProgress": "__CHANNEL__:1" }),
        )
        .unwrap_err();
    assert_eq!(err["kind"], "update");
    assert_eq!(downloads(&server, "/update.bin"), 0);

    server.route("/latest.json", 404, "gone");
    let unreachable = app.invoke("update_check", json!({})).unwrap();
    assert_eq!(unreachable["kind"], "unreachable");
    assert!(unreachable["reason"].is_string());
}

/// The window downloads first, looks again at what goes on (an online game may have begun), and
/// only then installs: from that download, not another one.
#[test]
fn an_update_is_downloaded_and_verified_first_then_installed_from_that_download() {
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    let (result, _) = app.download();
    let err = result.unwrap_err().to_string();
    assert!(err.contains("check for updates first"), "{err}");

    app.check().unwrap();
    let (result, steps) = app.download();
    result.unwrap();
    assert_eq!(steps, [Some(100)]);
    // It can take minutes until the window goes on, and it may ask again meanwhile.
    app.download().0.unwrap();
    assert!(app.backups().is_empty(), "nothing is touched yet");
    let (result, installed, _) = app.install();
    assert_eq!(result.unwrap().version, "0.2.0");
    assert_eq!(installed.as_deref(), Some(&b"new version"[..]));
    assert_eq!(downloads(&server, "/update.bin"), 1);
}

#[test]
fn a_download_that_does_not_verify_is_not_kept_and_none_begins_during_an_install() {
    let key = Key::new();
    let server = offering(b"new version", &Key::new(), "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    app.check().unwrap();
    app.download().0.unwrap_err();
    assert!(!app.state().updates.is_prepared("0.2.0"));
    // It can be tried again.
    app.download().0.unwrap_err();
    assert_eq!(downloads(&server, "/update.bin"), 2);

    app.state().updates.installing.store(true, Ordering::SeqCst);
    let err = app.download().0.unwrap_err().to_string();
    assert!(err.contains("already being installed"), "{err}");
    assert_eq!(downloads(&server, "/update.bin"), 2);
}

// ---------------------------------------------------------------------------
// Required updates: confirmed genuine before the window blocks
// ---------------------------------------------------------------------------

/// [`offering`], with `latest.json` marked required (and critical, as the
/// release workflow writes it).
fn offering_required(bytes: &[u8], signed_by: &Key, signed_for: &str) -> Server {
    let server = offering(bytes, signed_by, signed_for);
    let mut manifest: Value = serde_json::from_str(&manifest(
        "0.2.0",
        &server.url("/update.bin"),
        &signed_by.sign(bytes, signed_for),
    ))
    .unwrap();
    manifest["critical"] = json!(true);
    manifest["required"] = json!(true);
    server.route("/latest.json", 200, manifest.to_string());
    server
}

/// How a copy was installed, for [`prepare_for`] (a test program is not installed).
fn installed_as(kind: InstallKind) -> InstallSupport {
    let can_install = matches!(
        kind,
        InstallKind::AppImage
            | InstallKind::MacApp
            | InstallKind::WindowsSetup
            | InstallKind::WindowsMsi
    );
    InstallSupport {
        kind,
        can_install,
        reason: (!can_install).then(|| "the package manager".to_owned()),
    }
}

impl TestApp {
    fn prepare(&self, kind: InstallKind, key: &Key) -> AppResult<PreparedUpdate> {
        tauri::async_runtime::block_on(prepare_for(
            &self.state().updates,
            &installed_as(kind),
            &key.public(),
        ))
    }
}

fn downloads(server: &Server, path: &str) -> usize {
    server
        .requests
        .lock()
        .unwrap()
        .iter()
        .filter(|r| *r == path)
        .count()
}

#[test]
fn a_release_marked_required_is_found_required_and_critical_and_nothing_else_is() {
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    for (critical, required, expected_critical, expected_required) in [
        (Some(json!(true)), Some(json!(true)), true, true),
        // Required is critical too, even when latest.json forgot to say so.
        (Some(json!(false)), Some(json!(true)), true, true),
        (None, Some(json!(true)), true, true),
        (Some(json!(true)), Some(json!(false)), true, false),
        (Some(json!(false)), Some(json!(false)), false, false),
        // Not true or false (the published update check refuses these): not required.
        (None, Some(json!("true")), false, false),
        (None, Some(json!(1)), false, false),
        (None, Some(Value::Null), false, false),
        // Every latest.json before 0.7.0: no field.
        (None, None, false, false),
    ] {
        let mut manifest: Value = serde_json::from_str(&manifest(
            "0.2.0",
            &server.url("/update.bin"),
            &key.sign(b"new version", "0.2.0"),
        ))
        .unwrap();
        if let Some(value) = critical.clone() {
            manifest["critical"] = value;
        }
        if let Some(value) = required.clone() {
            manifest["required"] = value;
        }
        server.route("/latest.json", 200, manifest.to_string());
        let UpdateCheck::Available(found) = app.check().unwrap() else {
            panic!("expected an update for {critical:?} {required:?}");
        };
        assert_eq!(
            found.required, expected_required,
            "{critical:?} {required:?}"
        );
        assert_eq!(
            found.critical, expected_critical,
            "{critical:?} {required:?}"
        );
        assert_eq!(found.version, "0.2.0");
    }
}

#[test]
fn required_is_read_from_the_manifest_alone() {
    assert!(marked_required(
        &json!({ "version": "0.2.0", "required": true })
    ));
    for manifest in [
        json!({ "version": "0.2.0" }),
        json!({ "version": "0.2.0", "required": false }),
        json!({ "version": "0.2.0", "required": "yes" }),
        json!({ "version": "0.2.0", "critical": true }),
        json!({ "version": "0.2.0", "platforms": { "x": { "required": true } } }),
        json!("required"),
    ] {
        assert!(!marked_required(&manifest), "{manifest}");
    }
}

#[test]
fn a_required_update_is_downloaded_and_verified_first_then_installed_from_that_download() {
    let key = Key::new();
    let payload = vec![9u8; 200_000];
    let server = offering_required(&payload, &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    assert!(matches!(app.check().unwrap(), UpdateCheck::Available(u) if u.required));

    let prepared = app.prepare(InstallKind::AppImage, &key).unwrap();
    assert_eq!(
        prepared,
        PreparedUpdate {
            version: "0.2.0".into(),
            confirmed: Confirmed::Downloaded
        }
    );
    assert_eq!(downloads(&server, "/update.bin"), 1);
    assert!(app.state().updates.is_prepared("0.2.0"));
    // Confirming again (another start-up path) does not download again.
    app.prepare(InstallKind::AppImage, &key).unwrap();
    assert_eq!(downloads(&server, "/update.bin"), 1);
    // Nothing installed and nothing backed up yet: the window decides when.
    assert!(app.backups().is_empty());

    // "Update now": the verified download is backed up and installed, not fetched again.
    let (result, installed, steps) = app.install();
    assert_eq!(result.unwrap().version, "0.2.0");
    assert_eq!(installed.as_deref(), Some(payload.as_slice()));
    assert_eq!(downloads(&server, "/update.bin"), 1);
    assert_eq!(steps, ["download", "back up", "install"]);
    assert_eq!(app.backups().len(), 1);
    // The download was used up: a later install would fetch the file again.
    assert!(!app.state().updates.is_prepared("0.2.0"));
}

#[test]
fn a_required_update_that_does_not_verify_is_not_confirmed_and_never_installed() {
    let key = Key::new();
    // One byte changed on the way.
    let server = offering_required(b"genuine new version", &key, "0.2.0");
    server.route("/update.bin", 200, b"genuine new versioN".to_vec());
    let app = app_checking(&server.url("/latest.json"), &key);
    assert!(matches!(app.check().unwrap(), UpdateCheck::Available(u) if u.required));
    let err = app.prepare(InstallKind::AppImage, &key).unwrap_err();
    assert!(matches!(err, AppError::Update(_)), "{err}");
    assert!(!app.state().updates.is_prepared("0.2.0"));
    // Installing downloads it again and refuses it, as any update.
    let (result, installed, _) = app.install();
    assert!(matches!(result, Err(AppError::Update(_))), "{result:?}");
    assert_eq!(installed, None);
    assert!(app.backups().is_empty());

    // Signed by another key, or signed for another version (an older release passed off).
    for (signer, version) in [(Key::new(), "0.2.0"), (Key::new(), "0.0.5")] {
        let server = offering_required(b"new version", &signer, version);
        let app = app_checking(&server.url("/latest.json"), &key);
        assert!(matches!(app.check().unwrap(), UpdateCheck::Available(u) if u.required));
        let err = app.prepare(InstallKind::MacApp, &key).unwrap_err();
        assert!(matches!(err, AppError::Update(_)), "{err}");
        assert!(!app.state().updates.is_prepared("0.2.0"));
    }
    let server = offering_required(b"old release", &key, "0.0.5");
    let app = app_checking(&server.url("/latest.json"), &key);
    app.check().unwrap();
    let err = app.prepare(InstallKind::WindowsSetup, &key).unwrap_err();
    assert!(
        err.to_string().contains("signed for version 0.0.5"),
        "{err}"
    );
}

#[test]
fn a_required_update_that_cannot_be_downloaded_is_not_confirmed() {
    let key = Key::new();
    // The file is missing.
    let server = offering_required(b"new version", &key, "0.2.0");
    server.route("/update.bin", 404, "not found");
    let app = app_checking(&server.url("/latest.json"), &key);
    app.check().unwrap();
    assert!(app.prepare(InstallKind::AppImage, &key).is_err());

    // The connection drops (offline after the check): the server is gone.
    let server = offering_required(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    app.check().unwrap();
    drop(server);
    assert!(app.prepare(InstallKind::AppImage, &key).is_err());
    assert!(!app.state().updates.is_prepared("0.2.0"));

    // A download that stops coming is given up.
    let server = offering_required(&vec![1u8; 256 * 1024], &key, "0.2.0");
    server.stall("/update.bin");
    let app = app_checking(&server.url("/latest.json"), &key);
    app.state()
        .updates
        .set_stall_timeout(Duration::from_secs(1));
    app.check().unwrap();
    let err = app.prepare(InstallKind::AppImage, &key).unwrap_err();
    assert!(err.to_string().contains("the download stopped"), "{err}");
}

#[test]
fn only_a_required_update_found_by_a_check_is_prepared_and_never_for_a_build_from_source() {
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    let err = app.prepare(InstallKind::AppImage, &key).unwrap_err();
    assert!(err.to_string().contains("check for updates first"), "{err}");
    // Found, but not required: no download ahead.
    app.check().unwrap();
    let err = app.prepare(InstallKind::AppImage, &key).unwrap_err();
    assert!(err.to_string().contains("not marked required"), "{err}");
    assert_eq!(downloads(&server, "/update.bin"), 0);

    // A build from source is never stopped.
    let server = offering_required(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    app.check().unwrap();
    let err = app.prepare(InstallKind::Other, &key).unwrap_err();
    assert!(err.to_string().contains("does not stop it"), "{err}");
    assert_eq!(downloads(&server, "/update.bin"), 0);
}

#[test]
fn a_new_check_keeps_the_verified_download_only_for_the_same_version() {
    let key = Key::new();
    let server = offering_required(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    app.check().unwrap();
    app.prepare(InstallKind::AppImage, &key).unwrap();
    // The same version again (online play's gate checks too): kept.
    app.check().unwrap();
    assert!(app.state().updates.is_prepared("0.2.0"));
    // GitHub does not answer: the update that blocks the app must stay installable.
    server.route("/latest.json", 404, "gone");
    assert!(matches!(
        app.check().unwrap(),
        UpdateCheck::Unreachable { .. }
    ));
    assert!(app.state().updates.is_prepared("0.2.0"));
    let (result, _, _) = app.install();
    assert_eq!(result.unwrap().version, "0.2.0");
    assert_eq!(downloads(&server, "/update.bin"), 1);

    // A newer one, or nothing newer than this copy (0.2.0 was taken back): the download is dropped.
    let published = |version: &str| {
        let signature = key.sign(b"new version", version);
        let manifest = manifest(version, &server.url("/update.bin"), &signature);
        server.route("/latest.json", 200, manifest);
        app.check().unwrap()
    };
    for (next, newer) in [("0.3.0", true), ("0.1.0", false)] {
        published("0.2.0");
        app.download().0.unwrap();
        assert!(app.state().updates.is_prepared("0.2.0"));
        assert_eq!(
            matches!(published(next), UpdateCheck::Available(_)),
            newer,
            "{next}"
        );
        assert!(!app.state().updates.is_prepared("0.2.0"), "{next}");
        assert_eq!(app.state().updates.pending().is_some(), newer, "{next}");
    }
}

/// From now on the server offers `version`, another file, signed by `key`.
fn publish(server: &Server, key: &Key, version: &str) {
    let signature = key.sign(b"another version", version);
    let manifest = manifest(version, &server.url("/another.bin"), &signature);
    server.route("/latest.json", 200, manifest);
    server.route("/another.bin", 200, b"another version".to_vec());
}

#[test]
fn a_check_while_an_update_downloads_decides_what_can_be_installed() {
    // Online play's check, during the minutes of a download: it finds a newer version, or none any more.
    for next in ["0.3.0", "0.1.0"] {
        let key = Key::new();
        let server = offering(b"new version", &key, "0.2.0");
        let app = app_checking(&server.url("/latest.json"), &key);
        app.check().unwrap();
        publish(&server, &key, next);
        // From inside the download, as it reports its progress.
        let checked = Arc::new(AtomicBool::new(false));
        let (handle, mark) = (app.app.handle().clone(), checked.clone());
        let progress = move |_| {
            if mark.swap(true, Ordering::SeqCst) {
                return;
            }
            let app = handle.clone();
            let check = move || {
                let state = app.state::<AppState>();
                tauri::async_runtime::block_on(check(&app, &state.updates)).unwrap()
            };
            let found = std::thread::spawn(check).join().unwrap();
            assert_eq!(matches!(found, UpdateCheck::Available(_)), next == "0.3.0");
        };
        let state = app.state();
        let download = keep_download(&state.updates, "0.2.0", &progress);
        let err = tauri::async_runtime::block_on(download).unwrap_err();
        assert!(checked.load(Ordering::SeqCst));
        assert!(matches!(err, AppError::Superseded(_)), "{next}: {err}");
        assert!(!state.updates.is_prepared("0.2.0"), "{next}");
        assert_eq!(downloads(&server, "/another.bin"), 0, "{next}");

        // The newer version can be installed at once; one that was taken back cannot.
        if next == "0.3.0" {
            let (result, installed, _) = app.install();
            assert_eq!(result.unwrap().version, "0.3.0");
            assert_eq!(installed.as_deref(), Some(b"another version".as_slice()));
        } else {
            assert!(app.state().updates.pending().is_none());
        }
    }
}

/// Between two steps the window waits for a save, or for a game: a check may answer then. What it
/// found is never put in place under the name of the version the window shows.
#[test]
fn a_check_between_two_steps_stops_the_update_the_window_shows() {
    for next in ["0.3.0", "0.1.0"] {
        for steps_done in 0..=2 {
            let key = Key::new();
            let server = offering(b"new version", &key, "0.2.0");
            let app = app_checking(&server.url("/latest.json"), &key);
            app.check().unwrap();
            if steps_done > 0 {
                app.download().0.unwrap();
            }
            if steps_done > 1 {
                back_up(&app.state(), "0.2.0").unwrap();
            }
            publish(&server, &key, next);
            app.check().unwrap();

            let state = app.state();
            let refused = match steps_done {
                0 => {
                    tauri::async_runtime::block_on(keep_download(&state.updates, "0.2.0", &|_| {}))
                }
                1 => back_up(&state, "0.2.0").map(|_| ()),
                _ => {
                    // Not with "Install without a backup" either.
                    let (result, installed) = app.put_in_place("0.2.0", true);
                    assert_eq!(installed, None);
                    result.map(|_| ())
                }
            };
            let err = refused.unwrap_err();
            assert!(matches!(err, AppError::Superseded(_)), "{err}");
            assert_eq!(err.to_string().contains(next), next == "0.3.0", "{err}");
            assert_eq!(downloads(&server, "/another.bin"), 0);

            // What is on offer now can be installed, with a download and a backup of its own.
            if next == "0.3.0" {
                let (result, installed) = app.put_in_place("0.3.0", false);
                assert!(result.is_err());
                assert_eq!(installed, None, "neither was made for it");
                let (result, installed, _) = app.install();
                let done = result.unwrap();
                assert_eq!(done.version, "0.3.0");
                assert!(done.backup_path.unwrap().contains("to-0.3.0"));
                assert_eq!(installed.as_deref(), Some(b"another version".as_slice()));
            }
        }
    }
}

/// The order that keeps the data safe is Rust's, not only the window's.
#[test]
fn nothing_is_installed_before_its_download_and_its_backup() {
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    app.check().unwrap();
    let err = back_up(&app.state(), "0.2.0").unwrap_err().to_string();
    assert!(err.contains("not downloaded"), "{err}");
    assert!(app.backups().is_empty());
    let (result, installed) = app.put_in_place("0.2.0", true);
    let err = result.unwrap_err().to_string();
    assert!(err.contains("not downloaded"), "{err}");
    assert_eq!(installed, None);

    app.download().0.unwrap();
    let (result, installed) = app.put_in_place("0.2.0", false);
    let err = result.unwrap_err();
    assert!(matches!(err, AppError::Backup(_)), "{err}");
    assert_eq!(installed, None);
    // Refused, nothing is lost: the download is still there.
    back_up(&app.state(), "0.2.0").unwrap();
    let (result, installed) = app.put_in_place("0.2.0", false);
    assert!(result.unwrap().backup_path.is_some());
    assert_eq!(installed.as_deref(), Some(b"new version".as_slice()));
    assert_eq!(downloads(&server, "/update.bin"), 1);
}

#[test]
fn an_installer_that_fails_leaves_the_backup_and_the_next_try_makes_its_own() {
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    app.check().unwrap();
    app.download().0.unwrap();
    back_up(&app.state(), "0.2.0").unwrap();
    let state = app.state();
    let failed =
        tauri::async_runtime::block_on(run_install(&state, "0.2.0", false, |_, _| async {
            Err(AppError::Update("disk full".into()))
        }));
    assert!(matches!(failed, Err(AppError::Update(reason)) if reason == "disk full"));
    assert_eq!(app.backups().len(), 1);
    assert!(!app.state().updates.is_replacing(), "engines may start");

    // Neither the download nor the backup of that try is used again.
    let (result, _) = app.put_in_place("0.2.0", false);
    assert!(matches!(result, Err(AppError::Backup(_))), "{result:?}");
    let (result, installed, _) = app.install();
    result.unwrap();
    assert_eq!(installed.as_deref(), Some(b"new version".as_slice()));
    assert_eq!(app.backups().len(), 2);
    assert_eq!(downloads(&server, "/update.bin"), 2);
}

#[test]
fn a_required_update_replaced_while_it_was_confirmed_is_not_confirmed() {
    let key = Key::new();
    let server = offering_required(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    app.check().unwrap();
    server.stall("/update.bin");
    let handle = app.app.handle().clone();
    let public = key.public();
    let confirming = std::thread::spawn(move || {
        let state = handle.state::<AppState>();
        let support = installed_as(InstallKind::AppImage);
        tauri::async_runtime::block_on(prepare_for(&state.updates, &support, &public))
    });
    while downloads(&server, "/update.bin") == 0 {
        std::thread::sleep(Duration::from_millis(5));
    }
    publish(&server, &key, "0.3.0");
    app.check().unwrap();
    server.unstall("/update.bin");
    let err = confirming.join().unwrap().unwrap_err();
    assert!(matches!(err, AppError::Superseded(_)), "{err}");
    assert!(!app.state().updates.is_prepared("0.2.0"));
}

#[test]
fn a_deb_or_rpm_copy_is_confirmed_by_the_signed_version_and_a_head_request_without_downloading() {
    for kind in [InstallKind::Deb, InstallKind::Rpm] {
        let key = Key::new();
        let server = offering_required(b"the new package", &key, "0.2.0");
        let app = app_checking(&server.url("/latest.json"), &key);
        app.check().unwrap();
        let prepared = app.prepare(kind, &key).unwrap();
        assert_eq!(
            prepared,
            PreparedUpdate {
                version: "0.2.0".into(),
                confirmed: Confirmed::Published
            },
            "{kind:?}"
        );
        // Asked whether the package is there; never downloaded (the person downloads it).
        assert_eq!(downloads(&server, "HEAD /update.bin"), 1, "{kind:?}");
        assert_eq!(downloads(&server, "/update.bin"), 0, "{kind:?}");
        assert!(!app.state().updates.is_prepared("0.2.0"));
    }
}

#[test]
fn a_deb_copy_is_not_stopped_by_a_forged_entry_or_a_package_that_is_not_there() {
    let key = Key::new();
    // latest.json's signature is another key's: a forged latest.json cannot make it.
    let server = offering_required(b"the new package", &Key::new(), "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    app.check().unwrap();
    let err = app.prepare(InstallKind::Deb, &key).unwrap_err();
    assert!(err.to_string().contains("another key"), "{err}");

    // Genuinely signed, but for an older version: no newer release exists.
    let server = offering_required(b"an old package", &key, "0.0.5");
    let app = app_checking(&server.url("/latest.json"), &key);
    app.check().unwrap();
    let err = app.prepare(InstallKind::Deb, &key).unwrap_err();
    assert!(
        err.to_string()
            .contains("signed for version 0.0.5, not 0.2.0"),
        "{err}"
    );

    // The signature's text changed (its version edited): the release key's
    // signature of it no longer verifies.
    let genuine = key.sign(b"the new package", "0.2.0");
    let text = String::from_utf8(
        base64::engine::general_purpose::STANDARD
            .decode(&genuine)
            .unwrap(),
    )
    .unwrap()
    .replace("version:0.2.0", "version:0.9.0");
    let edited = b64(&text);
    let server = Server::start();
    server.route(
        "/latest.json",
        200,
        json!({
            "version": "0.9.0",
            "required": true,
            "platforms": { tauri_plugin_updater::target().unwrap(): { "url": server.url("/update.bin"), "signature": edited } }
        })
        .to_string(),
    );
    server.route("/update.bin", 200, b"the new package".to_vec());
    let app = app_checking(&server.url("/latest.json"), &key);
    app.check().unwrap();
    let err = app.prepare(InstallKind::Deb, &key).unwrap_err();
    assert!(err.to_string().contains("does not verify"), "{err}");

    // Genuine, but the package is not on the server (or the server cannot be reached).
    let server = offering_required(b"the new package", &key, "0.2.0");
    server.route("/update.bin", 404, "not found");
    let app = app_checking(&server.url("/latest.json"), &key);
    app.check().unwrap();
    let err = app.prepare(InstallKind::Rpm, &key).unwrap_err();
    assert!(err.to_string().contains("HTTP 404"), "{err}");
    drop(server);
    let err = app.prepare(InstallKind::Rpm, &key).unwrap_err();
    assert!(err.to_string().contains("could not be reached"), "{err}");
}

#[test]
fn the_signed_version_is_read_only_from_a_whole_minisign_signature() {
    let key = Key::new();
    let genuine = key.sign(b"x", "0.7.1");
    signed_for_version(&genuine, &key.public(), "0.7.1").unwrap();
    signed_for_version(&genuine, &key.public(), "v0.7.1").unwrap();
    for (signature, pubkey, expected) in [
        ("not base64!".to_owned(), key.public(), "not base64"),
        (
            b64("only one line"),
            key.public(),
            "not a minisign signature",
        ),
        (
            genuine.clone(),
            b64("no key here"),
            "not a minisign public key",
        ),
        (genuine.clone(), "%%%".to_owned(), "not base64"),
        (
            b64("untrusted comment: x\nRUQAAAAAAAAAAA==\ntrusted comment: version:0.7.1\nAAAA"),
            key.public(),
            "not a minisign signature",
        ),
    ] {
        let err = signed_for_version(&signature, &pubkey, "0.7.1").unwrap_err();
        assert!(err.to_string().contains(expected), "{expected}: {err}");
    }
    // No trusted comment, or one without a version.
    let text = String::from_utf8(
        base64::engine::general_purpose::STANDARD
            .decode(&genuine)
            .unwrap(),
    )
    .unwrap();
    let lines: Vec<&str> = text.lines().collect();
    let without = b64(&format!(
        "{}\n{}\nnot a comment\n{}",
        lines[0], lines[1], lines[3]
    ));
    assert!(
        signed_for_version(&without, &key.public(), "0.7.1")
            .unwrap_err()
            .to_string()
            .contains("no trusted comment")
    );
    let unversioned = minisign::sign(
        Some(&key.0.pk),
        &key.0.sk,
        std::io::Cursor::new(b"x"),
        Some("timestamp:1765372500\tfile:update.bin"),
        None,
    )
    .unwrap();
    assert!(
        signed_for_version(&b64(&unversioned.to_string()), &key.public(), "0.7.1")
            .unwrap_err()
            .to_string()
            .contains("names no version")
    );
}

// ---------------------------------------------------------------------------
// Configuration: what ships in tauri.conf.json, the window's permissions, and
// the release workflow
// ---------------------------------------------------------------------------

fn read_json(relative: &str) -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(relative);
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn the_app_checks_github_over_https_and_trusts_only_the_release_key() {
    let conf = read_json("tauri.conf.json");
    let updater = &conf["plugins"]["updater"];
    assert_eq!(
        updater["endpoints"],
        json!([
            "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/latest/download/latest.json"
        ])
    );
    // The public half of the release signing key (key id 09E7079A1A4ADDA3).
    let pubkey = base64::engine::general_purpose::STANDARD
        .decode(updater["pubkey"].as_str().unwrap())
        .unwrap();
    let pubkey = String::from_utf8(pubkey).unwrap();
    assert!(
        pubkey.starts_with("untrusted comment: minisign public key: 09E7079A1A4ADDA3\n"),
        "{pubkey}"
    );
    minisign::PublicKeyBox::from_string(&pubkey)
        .unwrap()
        .into_public_key()
        .unwrap();
    // A changed latest.json cannot pass an older release off as a newer one.
    assert_eq!(updater["requireSignedVersion"], true);
    for dangerous in [
        "dangerousInsecureTransportProtocol",
        "dangerousAcceptInvalidCerts",
        "dangerousAcceptInvalidHostnames",
        "allowDowngrades",
    ] {
        assert!(
            updater.get(dangerous).is_none(),
            "{dangerous} must stay off"
        );
    }
    // Windows: the per-user setup runs with a progress bar and no questions.
    assert_eq!(updater["windows"]["installMode"], "passive");
    assert_eq!(
        conf["bundle"]["windows"]["nsis"]["installMode"],
        "currentUser"
    );
    // Signing happens only in the release workflow, so anyone can build an
    // installer without the private key.
    assert!(conf["bundle"].get("createUpdaterArtifacts").is_none());
}

/// The opener plugin's URL check (tauri-plugin-opener 2.7.3, src/scope.rs):
/// a URL is allowed when no `deny` pattern matches it and an `allow` one does.
/// Checked both as here and as on Windows, where the glob library counts `\`
/// and `/` as the same character (glob 0.3, `chars_eq`); both must agree.
fn opener_allows(capability: &Value, url: &str) -> bool {
    let here = opener_allows_with(capability, url, |s| s.to_owned());
    let on_windows = opener_allows_with(capability, url, |s| s.replace('\\', "/"));
    assert_eq!(
        here, on_windows,
        "{url}: allowed here {here}, on Windows {on_windows}"
    );
    here
}

fn opener_allows_with(capability: &Value, url: &str, separators: impl Fn(&str) -> String) -> bool {
    let url = &separators(url);
    let opener = capability["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["identifier"] == "opener:allow-open-url")
        .expect("the opener permission is scoped");
    let matches = |list: &str| {
        opener[list].as_array().is_some_and(|entries| {
            entries.iter().any(|e| {
                glob::Pattern::new(&separators(e["url"].as_str().unwrap()))
                    .unwrap()
                    .matches(url)
            })
        })
    };
    !matches("deny") && matches("allow")
}

#[test]
fn the_window_may_open_only_the_releases_and_support_pages() {
    let capability = read_json("capabilities/default.json");
    for allowed in [
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/latest",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.0",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.10.12",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v1.0.0-beta.2",
        "https://buymeacoffee.com/abhiraj_tulsyan",
        // What an error report holds, and the issue a report became.
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/blob/main/docs/error-reports.md",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/123",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/7",
    ] {
        assert!(opener_allows(&capability, allowed), "{allowed} must open");
    }
    for denied in [
        "https://github.com/Abhiraj-Tulsyan/eighth-rank",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases?q=1",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases#x",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/download/v0.3.0/setup.exe",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.0/../../../settings",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.0/x",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/vx",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v1%2F..%2Fx",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v1 x",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v1\\..\\..\\x",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/new",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/12x",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/12/edit",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/12\\..\\..\\settings",
        "https://github.com/Abhiraj-Tulsyan/eighth-rank/blob/main/README.md",
        "https://github.com/Abhiraj-Tulsyan/other/releases",
        "https://github.com@evil.example/Abhiraj-Tulsyan/eighth-rank/releases",
        "http://github.com/Abhiraj-Tulsyan/eighth-rank/releases",
        "https://buymeacoffee.com/abhiraj_tulsyan/extra",
        "https://buymeacoffee.com/someone_else",
        "https://evil.example/",
        "file:///etc/passwd",
        "mailto:someone@example.com",
    ] {
        assert!(
            !opener_allows(&capability, denied),
            "{denied} must not open"
        );
    }
}

#[test]
fn no_denied_link_pattern_has_a_backslash() {
    // On Windows the glob library the opener plugin matches with treats `\`
    // and `/` as the same character, so a `\` in a deny pattern refuses every
    // address with a `/` in it: no link would open on Windows (CI caught
    // this). Backslash tricks such as `\..\` are refused by the `..` rule.
    let capability = read_json("capabilities/default.json");
    let opener = capability["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["identifier"] == "opener:allow-open-url")
        .unwrap();
    for list in ["allow", "deny"] {
        for entry in opener[list].as_array().unwrap() {
            let url = entry["url"].as_str().unwrap();
            assert!(
                !url.contains('\\'),
                "{list} pattern {url:?} has a backslash"
            );
        }
    }
}

#[test]
fn the_window_gets_no_updater_permission_and_only_restart_from_process() {
    let capability = read_json("capabilities/default.json");
    let names: Vec<String> = capability["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| {
            p.as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| p["identifier"].as_str().unwrap().to_owned())
        })
        .collect();
    assert_eq!(
        names,
        [
            "core:default",
            "log:default",
            "process:allow-restart",
            "opener:allow-open-url"
        ]
    );
}

#[test]
fn release_builds_never_enable_the_update_test_feature() {
    let workflow = std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../.github/workflows/release.yml"),
    )
    .unwrap();
    assert!(!workflow.contains("update-test"));
    assert!(!workflow.contains("--features"));
}

#[test]
fn test_tags_are_always_pre_releases_so_installed_copies_never_get_them() {
    // GitHub's /releases/latest skips pre-releases; a tag such as v0.4.0-rc.1
    // must never become the version every installed copy is offered.
    let workflow = std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../.github/workflows/release.yml"),
    )
    .unwrap();
    let prerelease: Vec<&str> = workflow
        .lines()
        .map(str::trim)
        .filter(|l| l.starts_with("prerelease:"))
        .collect();
    assert_eq!(
        prerelease,
        ["prerelease: ${{ contains(github.ref_name, '-') }}"]
    );
}

// ---------------------------------------------------------------------------
// The online play version gate (docs/online-play.md §11), through real checks
// ---------------------------------------------------------------------------

#[test]
fn sessions_check_the_latest_version_before_both_create_and_join() {
    // Deliberately invalid board and code. A passed gate reaches room
    // validation, so even a broken gate cannot reach the public relay here.
    let refusal = |app: &TestApp, code: Option<&str>| {
        let error = app
            .invoke(
                "classroom_open",
                json!({
                    "start": {
                        "id": 1, "code": code,
                        "position": {
                            "fen": "", "fingerprint": "", "last": "", "line": "",
                            "flipped": false, "proper": false, "fivefold": false, "bar": false
                        }
                    },
                    "onEvent": "__CHANNEL__:1"
                }),
            )
            .unwrap_err();
        assert_eq!(error["kind"], "online", "{error}");
        error["message"].as_str().unwrap().to_owned()
    };
    let key = Key::new();
    let server = offering(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    for code in [None, Some("invalid")] {
        let message = refusal(&app, code);
        assert!(message.contains("newest 8th Rank (0.2.0)"), "{message}");
    }
    server.route("/latest.json", 503, b"unavailable");
    for code in [None, Some("invalid")] {
        let message = refusal(&app, code);
        assert!(
            message.contains("check for the newest version"),
            "{message}"
        );
    }
    server.route(
        "/latest.json",
        200,
        manifest("0.1.0", &server.url("/x"), &key.sign(b"x", "0.1.0")),
    );
    assert!(refusal(&app, None).contains("invalid update"));
    assert!(refusal(&app, Some("invalid")).contains("session code is incorrect"));
}

#[test]
fn online_play_needs_the_newest_version_and_github_to_answer() {
    use crate::online::gate::{OnlineGate, decide};
    let key = Key::new();
    // A newer version is published: refused, with the update to offer.
    let server = offering(b"new version", &key, "0.2.0");
    let app = app_checking(&server.url("/latest.json"), &key);
    match decide(app.check()) {
        OnlineGate::UpdateNeeded { update } => {
            assert_eq!(update.version, "0.2.0");
            assert_eq!(update.current_version, "0.1.0");
        }
        other => panic!("{other:?}"),
    }
    // Through the command, as the window calls it.
    let answer = app.invoke("online_gate", json!({})).unwrap();
    assert_eq!(answer["kind"], "updateNeeded");
    assert_eq!(answer["update"]["version"], "0.2.0");
    // The same version: allowed.
    let same = Server::start();
    same.route(
        "/latest.json",
        200,
        manifest("0.1.0", &same.url("/x"), &key.sign(b"x", "0.1.0")),
    );
    let app = app_checking(&same.url("/latest.json"), &key);
    assert_eq!(
        decide(app.check()),
        OnlineGate::Ok {
            version: "0.1.0".into()
        }
    );
    assert_eq!(app.invoke("online_gate", json!({})).unwrap()["kind"], "ok");
    // GitHub cannot be reached: refused (the owner's decision 3).
    // Port 1: nothing listens there and only root may open it, so it is refused, and no other test
    // thread can take it (a port freed by this test could be handed to another test's server).
    let port = 1;
    let app = app_checking(&format!("http://127.0.0.1:{port}/latest.json"), &Key::new());
    let gate = decide(app.check());
    assert!(matches!(gate, OnlineGate::Unreachable { .. }), "{gate:?}");
    assert!(crate::online::gate::require(&gate).is_err());
    assert_eq!(
        app.invoke("online_gate", json!({})).unwrap()["kind"],
        "unreachable"
    );
    // Create refuses before connecting anywhere.
    let refused = app
        .invoke(
            "online_create",
            json!({
                "setup": {"timeControl": {"minutes": 5, "increment": 3}, "color": "white"},
                "onEvent": "__CHANNEL__:1"
            }),
        )
        .unwrap_err();
    assert_eq!(refused["kind"], "online");
    assert!(
        refused["message"]
            .as_str()
            .unwrap()
            .contains("check for the newest version"),
        "{refused}"
    );
}

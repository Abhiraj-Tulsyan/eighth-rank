//! One copy of 8th Rank at a time on a data folder (issue #115). Two copies on
//! one database wrote over each other's games.
//!
//! - The app holds an OS lock on `app.lock` in its data folder from before the
//!   database is opened until it closes. The system lets go of the lock when
//!   the app ends in any way (a crash, a power cut): the file that stays behind
//!   means nothing.
//! - A copy that finds the lock held waits `WAIT` first: after an update, or
//!   when 8th Rank is closed and opened again at once, the old copy may still
//!   be closing. Then it only says that 8th Rank is already open: no database,
//!   no engine, no error reports.
//! - A lock that fails for any other reason (a folder that cannot be written, a
//!   network drive without locks) never keeps 8th Rank from opening.
//! - The lock is per folder, not per computer: a copy with another
//!   EIGHTH_RANK_DATA_DIR is none of its business.
//!
//! Online play's own lock (online/saved.rs) stays: 0.9.9 and older hold only that one.

use std::fs::{File, OpenOptions, TryLockError};
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

pub const LOCK_NAME: &str = "app.lock";

/// How long a copy waits for one that may still be closing.
pub const WAIT: Duration = Duration::from_secs(5);

/// This copy's hold on its data folder (nothing where the folder cannot be locked).
pub struct OneCopy(Mutex<Option<File>>);

impl OneCopy {
    /// Takes the folder, or `None` when another copy still holds it after `wait`.
    pub fn take(data_dir: &Path, wait: Duration) -> Option<OneCopy> {
        let locked = open(data_dir).and_then(|file| {
            let mut free = lock_within(Duration::ZERO, || file.try_lock())?;
            if !free {
                log::info!("another copy holds the data folder: waiting for it to close");
                free = lock_within(wait, || file.try_lock())?;
            }
            Ok(free.then_some(file))
        });
        match locked {
            Ok(None) => None,
            Ok(file) => Some(OneCopy(Mutex::new(file))),
            Err(err) => {
                log::warn!("the data folder cannot be locked, opening without: {err}");
                Some(OneCopy(Mutex::new(None)))
            }
        }
    }

    /// Lets go of the folder. Called when the app exits, before it starts itself
    /// again: on macOS the closing copy waits for `open`, which starts the new
    /// one, so the new one must not wait for the closing one to be gone.
    pub fn release(&self) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).take();
    }
}

fn open(data_dir: &Path) -> std::io::Result<File> {
    std::fs::create_dir_all(data_dir)?;
    OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(data_dir.join(LOCK_NAME))
}

/// Tries until the lock is ours (true) or `wait` is over (false). Only "another
/// copy holds it" is waited for; any other failure is returned at once.
fn lock_within(
    wait: Duration,
    mut try_lock: impl FnMut() -> Result<(), TryLockError>,
) -> std::io::Result<bool> {
    let start = Instant::now();
    loop {
        match try_lock() {
            Ok(()) => return Ok(true),
            Err(TryLockError::Error(err)) => return Err(err),
            Err(TryLockError::WouldBlock) if start.elapsed() >= wait => return Ok(false),
            Err(TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(50)),
        }
    }
}

/// The one window of a copy that does not open: public/already-open.html, a page
/// without any script, as nothing it could ask the app for is there. Its button
/// leads to "close", which closes this copy.
pub fn say_already_open<R: Runtime, M: Manager<R>>(app: &M) -> tauri::Result<()> {
    let handle = app.app_handle().clone();
    WebviewWindowBuilder::new(
        app,
        "already-open",
        WebviewUrl::App("already-open.html".into()),
    )
    .title("8th Rank")
    .inner_size(440.0, 240.0)
    .center()
    .always_on_top(true) // the open copy's window may be as big as the screen
    .on_navigation(move |url| {
        let close = url.path().ends_with("close");
        if close {
            handle.exit(0);
        }
        !close
    })
    .build()?;
    log::warn!("8th Rank is already open on this data folder");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const NO_WAIT: Duration = Duration::ZERO;

    #[test]
    fn a_folder_has_one_copy_and_is_free_again_when_it_closes() {
        let dir = tempfile::tempdir().unwrap();
        // The folder of a first start does not exist yet.
        let data = dir.path().join("data");
        let first = OneCopy::take(&data, NO_WAIT).expect("the first copy opens");
        assert!(OneCopy::take(&data, NO_WAIT).is_none(), "a second copy");
        assert!(OneCopy::take(&data, Duration::from_millis(120)).is_none());
        // Another folder is another copy's.
        assert!(OneCopy::take(&dir.path().join("other"), NO_WAIT).is_some());
        drop(first);
        assert!(data.join(LOCK_NAME).exists(), "the file stays behind");
        assert!(OneCopy::take(&data, NO_WAIT).is_some(), "and means nothing");
    }

    #[test]
    fn a_copy_that_is_closing_is_waited_for() {
        let dir = tempfile::tempdir().unwrap();
        let closing = OneCopy::take(dir.path(), NO_WAIT).unwrap();
        let next = std::thread::scope(|s| {
            let next = s.spawn(|| OneCopy::take(dir.path(), Duration::from_secs(60)));
            std::thread::sleep(Duration::from_millis(200));
            assert!(!next.is_finished(), "opened while the other copy was open");
            closing.release();
            next.join().unwrap()
        });
        assert!(next.is_some());
        // Not a hold on nothing: the folder is taken again.
        assert!(OneCopy::take(dir.path(), NO_WAIT).is_none());
    }

    /// Whatever stops the lock from being taken, 8th Rank opens as it always did.
    #[test]
    fn a_folder_that_cannot_be_locked_never_keeps_the_app_from_opening() {
        let dir = tempfile::tempdir().unwrap();
        // A file where the data folder should be.
        let file = dir.path().join("file");
        std::fs::write(&file, b"").unwrap();
        assert!(OneCopy::take(&file, WAIT).is_some());
        // A lock file that cannot be opened (as with no rights to it).
        std::fs::create_dir(dir.path().join(LOCK_NAME)).unwrap();
        assert!(OneCopy::take(dir.path(), WAIT).is_some());
        // A drive without locks (what a network drive answers): not waited for.
        let mut asked = 0;
        let answer = lock_within(WAIT, || {
            asked += 1;
            Err(TryLockError::Error(std::io::ErrorKind::Unsupported.into()))
        });
        assert_eq!(answer.unwrap_err().kind(), std::io::ErrorKind::Unsupported);
        assert_eq!(asked, 1);
    }
}

//! The live session's file (docs/online-play.md §12): everything needed to
//! come back to a game after a crash or a restart.
//!
//! - It lives in the app data folder as `online-session.json`, outside the
//!   database, so it is never in a backup, and it is never sent to the window.
//! - It holds the keys and the seat ticket, so it is readable by this user
//!   only (mode 0600 on Linux and macOS; the data folder is the user's own on
//!   Windows), and nothing in it is logged.
//! - **Written atomically, before any frame leaves:** a temporary file is
//!   written and flushed to disk, the folder too, then renamed over the old
//!   file, and the folder flushed again. A crash at any point leaves either
//!   the old file or the new one, never half of one.
//! - **One app at a time:** a running session holds `online-session.lock`
//!   (an OS file lock, released when the app exits or crashes). The session
//!   file itself is not locked, because on Windows a locked file cannot be
//!   replaced by a rename.

use std::fs::{File, OpenOptions};
use std::io::Write as _;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::Role;
use super::diary::Diary;
use super::log::{SavedLog, hex_bytes};
use super::message::GameSetup;

pub const FILE_NAME: &str = "online-session.json";
pub const TEMP_NAME: &str = "online-session.json.tmp";
pub const LOCK_NAME: &str = "online-session.lock";
pub const FORMAT: u32 = 1;

/// Where the session stood when saved.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SavedPhase {
    /// Confirmed; waiting for the relay's seat tickets.
    Starting,
    /// Joiner: waiting for the creator's `hello`.
    AwaitHello,
    /// Joiner: the invitation is shown.
    Invited,
    /// Creator: waiting for the joiner's `ready`.
    AwaitReady,
    Playing,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedSession {
    pub format: u32,
    pub role: Role,
    pub room: String,
    #[serde(with = "hex_bytes")]
    pub shared_key: Vec<u8>,
    pub setup: Option<GameSetup>,
    pub code_ticket: Option<String>,
    pub seat_ticket: Option<String>,
    pub started_at: Option<u64>,
    pub game: u32,
    pub phase: SavedPhase,
    /// This computer's time (ms) when the session began: diary times count from it.
    pub origin: u64,
    pub logs: Vec<SavedLog>,
    pub diary: Diary,
    /// Where chat's consent stands (chat.rs): never any words. Left out
    /// while idle, so a file from 0.6.0 reads the same.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat: Option<super::chat::ChatState>,
}

/// Never shows the keys or tickets.
impl std::fmt::Debug for SavedSession {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SavedSession")
            .field("role", &self.role)
            .field("game", &self.game)
            .field("phase", &self.phase)
            .field("logs", &self.logs.len())
            .finish_non_exhaustive()
    }
}

#[derive(Debug, thiserror::Error)]
pub enum SavedError {
    #[error("the online game could not be saved: {0}")]
    Io(#[from] std::io::Error),
    #[error("the saved online game is damaged: {0}")]
    Damaged(String),
    #[error("the saved online game was written by a newer version of 8th Rank")]
    TooNew,
}

pub fn path(data_dir: &Path) -> PathBuf {
    data_dir.join(FILE_NAME)
}

fn temp_path(data_dir: &Path) -> PathBuf {
    data_dir.join(TEMP_NAME)
}

fn open_private(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

/// Flushes a folder's entries to disk (Linux and macOS; Windows has no way
/// to open a folder for that, and its renames are journalled).
fn sync_dir(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        File::open(dir)?.sync_all()?;
    }
    #[cfg(not(unix))]
    {
        let _ = dir;
    }
    Ok(())
}

/// The steps of a save, so tests can stop between them.
pub(crate) fn write_temp(data_dir: &Path, session: &SavedSession) -> Result<(), SavedError> {
    std::fs::create_dir_all(data_dir)?;
    let json = serde_json::to_vec(session).map_err(|e| SavedError::Damaged(e.to_string()))?;
    let temp = temp_path(data_dir);
    let mut file = open_private(&temp)?;
    file.write_all(&json)?;
    file.sync_all()?;
    drop(file);
    sync_dir(data_dir)?;
    Ok(())
}

pub(crate) fn commit_temp(data_dir: &Path) -> Result<(), SavedError> {
    std::fs::rename(temp_path(data_dir), path(data_dir))?;
    sync_dir(data_dir)?;
    Ok(())
}

/// Saves the session atomically, on disk before this returns.
pub fn save(data_dir: &Path, session: &SavedSession) -> Result<(), SavedError> {
    write_temp(data_dir, session)?;
    commit_temp(data_dir)
}

/// The saved session, if there is one. A leftover temporary file (a crash
/// during a save) is ignored: the last complete save is the one that counts.
pub fn load(data_dir: &Path) -> Result<Option<SavedSession>, SavedError> {
    let bytes = match std::fs::read(path(data_dir)) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let value: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|e| SavedError::Damaged(e.to_string()))?;
    if value
        .get("format")
        .and_then(serde_json::Value::as_u64)
        .is_some_and(|f| f > u64::from(FORMAT))
    {
        return Err(SavedError::TooNew);
    }
    let session: SavedSession =
        serde_json::from_value(value).map_err(|e| SavedError::Damaged(e.to_string()))?;
    Ok(Some(session))
}

/// Removes the session file (and any leftover temporary file).
pub fn delete(data_dir: &Path) -> Result<(), SavedError> {
    for p in [path(data_dir), temp_path(data_dir)] {
        match std::fs::remove_file(&p) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    sync_dir(data_dir).ok();
    Ok(())
}

/// The lock that lets only one copy of the app run the session.
#[derive(Debug)]
pub struct SessionLock {
    _file: File,
}

/// Takes the lock, or `None` when another copy of the app holds it.
pub fn lock(data_dir: &Path) -> Result<Option<SessionLock>, SavedError> {
    std::fs::create_dir_all(data_dir)?;
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(data_dir.join(LOCK_NAME))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(SessionLock { _file: file })),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(e)) => Err(e.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::online::message::{Color, TimeControl};

    fn session(game: u32) -> SavedSession {
        SavedSession {
            format: FORMAT,
            role: Role::Creator,
            room: "7KQ2M".into(),
            shared_key: vec![0xAB; 32],
            setup: Some(GameSetup {
                time_control: TimeControl {
                    minutes: 5,
                    increment: 3,
                },
                creator_color: Color::White,
            }),
            code_ticket: Some("CODE-TICKET".into()),
            seat_ticket: Some("SEAT-TICKET".into()),
            started_at: Some(1_765_400_000_000),
            game,
            phase: SavedPhase::Playing,
            origin: 1_765_399_999_000,
            logs: Vec::new(),
            diary: Diary::default(),
            chat: None,
        }
    }

    #[test]
    fn chats_consent_is_kept_without_words_and_a_file_without_it_reads_as_idle() {
        use crate::online::chat::ChatState;
        let dir = tempfile::tempdir().unwrap();
        // Idle: not written at all, so the file is as 0.6.0 wrote it.
        save(dir.path(), &session(1)).unwrap();
        let text = std::fs::read_to_string(path(dir.path())).unwrap();
        assert!(!text.contains("chat"), "{text}");
        assert_eq!(load(dir.path()).unwrap().unwrap().chat, None);
        for state in [
            ChatState::Open { chat: [0x11; 16] },
            ChatState::Inviting {
                chat: [0x22; 16],
                since: 1234,
            },
            ChatState::Invited {
                chat: [0x33; 16],
                since: 5678,
            },
        ] {
            let mut s = session(1);
            s.chat = Some(state);
            save(dir.path(), &s).unwrap();
            assert_eq!(load(dir.path()).unwrap().unwrap().chat, Some(state));
        }
        let text = std::fs::read_to_string(path(dir.path())).unwrap();
        assert!(
            text.contains(r#""chat":{"state":"invited","chat":"33333333333333333333333333333333","since":5678}"#),
            "{text}"
        );
        // A chat id that is not 16 bytes: damaged.
        let mut v = serde_json::to_value(session(1)).unwrap();
        v["chat"] = serde_json::json!({"state":"open","chat":"3333"});
        std::fs::write(path(dir.path()), v.to_string()).unwrap();
        assert!(matches!(load(dir.path()), Err(SavedError::Damaged(_))));
    }

    #[test]
    fn a_saved_session_loads_back_exactly() {
        let dir = tempfile::tempdir().unwrap();
        assert!(load(dir.path()).unwrap().is_none());
        save(dir.path(), &session(1)).unwrap();
        assert_eq!(load(dir.path()).unwrap(), Some(session(1)));
        save(dir.path(), &session(2)).unwrap();
        assert_eq!(load(dir.path()).unwrap().unwrap().game, 2);
        assert!(!temp_path(dir.path()).exists());
        delete(dir.path()).unwrap();
        assert!(load(dir.path()).unwrap().is_none());
        delete(dir.path()).unwrap();
    }

    #[test]
    fn a_crash_before_the_rename_keeps_the_last_complete_save() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), &session(1)).unwrap();
        // The new save's temporary file is complete, but the rename never ran.
        write_temp(dir.path(), &session(2)).unwrap();
        assert_eq!(load(dir.path()).unwrap().unwrap().game, 1);
        // A torn temporary file is ignored too.
        std::fs::write(temp_path(dir.path()), b"{\"format\":1,\"ro").unwrap();
        assert_eq!(load(dir.path()).unwrap().unwrap().game, 1);
        // The next save replaces it.
        save(dir.path(), &session(3)).unwrap();
        assert_eq!(load(dir.path()).unwrap().unwrap().game, 3);
        // Deleting removes a leftover too.
        write_temp(dir.path(), &session(4)).unwrap();
        delete(dir.path()).unwrap();
        assert!(!temp_path(dir.path()).exists());
        assert!(!path(dir.path()).exists());
    }

    #[test]
    fn a_damaged_or_newer_file_is_named_so() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(path(dir.path()), b"not json").unwrap();
        assert!(matches!(load(dir.path()), Err(SavedError::Damaged(_))));
        std::fs::write(path(dir.path()), br#"{"format":1}"#).unwrap();
        assert!(matches!(load(dir.path()), Err(SavedError::Damaged(_))));
        std::fs::write(path(dir.path()), br#"{"format":2,"anything":true}"#).unwrap();
        assert!(matches!(load(dir.path()), Err(SavedError::TooNew)));
        let mut extra = serde_json::to_value(session(1)).unwrap();
        extra["surprise"] = 1.into();
        std::fs::write(path(dir.path()), extra.to_string()).unwrap();
        assert!(matches!(load(dir.path()), Err(SavedError::Damaged(_))));
    }

    #[cfg(unix)]
    #[test]
    fn only_this_user_can_read_it() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), &session(1)).unwrap();
        let mode = std::fs::metadata(path(dir.path()))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn it_lives_in_the_data_folder_outside_the_database_and_backups() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(path(dir.path()), dir.path().join("online-session.json"));
        assert_ne!(FILE_NAME, crate::db::DB_FILE_NAME);
        assert!(!path(dir.path()).starts_with(dir.path().join(crate::db::BACKUPS_DIR_NAME)));
    }

    #[test]
    fn debug_output_hides_keys_and_tickets() {
        let shown = format!("{:?}", session(1));
        assert!(!shown.contains("TICKET"));
        assert!(!shown.to_lowercase().contains("abab"));
        assert!(!shown.contains("7KQ2M"));
    }

    #[test]
    fn only_one_copy_of_the_app_holds_the_session() {
        let dir = tempfile::tempdir().unwrap();
        let first = lock(dir.path()).unwrap();
        assert!(first.is_some());
        assert!(lock(dir.path()).unwrap().is_none(), "a second holder");
        drop(first);
        assert!(lock(dir.path()).unwrap().is_some(), "free again");
        // The lock is a file of its own: the session file can still be replaced.
        let _held = lock(dir.path()).unwrap().unwrap();
        save(dir.path(), &session(1)).unwrap();
        save(dir.path(), &session(2)).unwrap();
        assert_eq!(load(dir.path()).unwrap().unwrap().game, 2);
    }
}

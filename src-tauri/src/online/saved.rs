//! The saved games (docs/online-play.md §12, docs/online-multi-game-plan.md
//! §5.4): everything needed to come back to each online game after a crash
//! or a restart.
//!
//! - **One file per game**, `online-games/<id>.json` in the app data folder,
//!   outside the database, so it is never in a backup, and never sent to the
//!   window. The file holds its own id: a file whose id is not its name is
//!   refused as damaged (a copied file must not become a second game on the
//!   same seat).
//! - It holds the keys and the seat ticket, so it is readable by this user
//!   only (mode 0600 on Linux and macOS; the data folder is the user's own on
//!   Windows), and nothing in it is logged. The game's name is in it too
//!   (names stay on this computer).
//! - **Written atomically, before any frame leaves:** a temporary file is
//!   written and flushed to disk, the folder too, then renamed over the old
//!   file, and the folder flushed again. A crash at any point leaves either
//!   the old file or the new one, never half of one.
//! - **One app at a time:** while any game runs, the app holds
//!   `online-session.lock` (an OS file lock, released when the app exits or
//!   crashes), the same lock 0.7.0 held for its one game, so an older and a
//!   newer copy on one data folder keep out of each other's games too. The
//!   game files are not locked, because on Windows a locked file cannot be
//!   replaced by a rename.
//! - **A game half played in 0.7.0** is not opened again: 0.7.0's one file,
//!   `online-session.json`, is never read, and the game stays in Games,
//!   unfinished, with its moves.

use std::fs::{File, OpenOptions};
use std::io::Write as _;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::Role;
use super::diary::Diary;
use super::events::GameId;
use super::log::{SavedLog, hex_bytes};
use super::message::GameSetup;

/// The app-wide lock: held while any online game runs.
pub const LOCK_NAME: &str = "online-session.lock";
/// The session snapshot's format (as 0.7.0 wrote it).
pub const FORMAT: u32 = 1;
/// The folder of the games' files, one `<id>.json` each.
pub const GAMES_DIR: &str = "online-games";
/// The game file's own format (its id, name and the session snapshot).
pub const GAME_FORMAT: u32 = 1;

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

/// One game's file: its id (the file's name), the name only this computer
/// knows, when it was made, and the session as it last saved itself.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameFile {
    pub format: u32,
    pub id: GameId,
    /// The name the person gave it; none: the code's first group.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// This computer's time (ms) when the game was made: the list keeps this order.
    pub created: u64,
    pub session: SavedSession,
}

/// Never shows the keys, tickets or the name.
impl std::fmt::Debug for GameFile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GameFile")
            .field("id", &self.id)
            .field("session", &self.session)
            .finish_non_exhaustive()
    }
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

/// The first step of an atomic save: the temporary file, flushed to disk.
fn write_temp_at(dir: &Path, temp: &Path, bytes: &[u8]) -> Result<(), SavedError> {
    let mut file = open_private(temp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    sync_dir(dir)?;
    Ok(())
}

/// The second step: renamed over the old file, and the folder flushed.
fn commit_at(dir: &Path, temp: &Path, path: &Path) -> Result<(), SavedError> {
    std::fs::rename(temp, path)?;
    sync_dir(dir)?;
    Ok(())
}

fn remove_if_there(p: &Path) -> Result<(), SavedError> {
    match std::fs::remove_file(p) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

/// Reads a JSON file that may not be there; a format newer than `format` is
/// [`SavedError::TooNew`].
fn read_json(path: &Path, format: u32) -> Result<Option<serde_json::Value>, SavedError> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let value: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|e| SavedError::Damaged(e.to_string()))?;
    if value
        .get("format")
        .and_then(serde_json::Value::as_u64)
        .is_some_and(|f| f > u64::from(format))
    {
        return Err(SavedError::TooNew);
    }
    Ok(Some(value))
}

// ---------------------------------------------------------------------------
// One file per game
// ---------------------------------------------------------------------------

pub fn games_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(GAMES_DIR)
}

pub fn game_path(data_dir: &Path, id: &GameId) -> PathBuf {
    games_dir(data_dir).join(format!("{id}.json"))
}

fn game_temp_path(data_dir: &Path, id: &GameId) -> PathBuf {
    games_dir(data_dir).join(format!("{id}.json.tmp"))
}

/// The games' folder, made (and its making flushed to disk) if needed.
fn ensure_games_dir(data_dir: &Path) -> Result<PathBuf, SavedError> {
    let dir = games_dir(data_dir);
    if !dir.is_dir() {
        std::fs::create_dir_all(&dir)?;
        sync_dir(data_dir)?;
    }
    Ok(dir)
}

/// The steps of a game's save, so tests can stop between them.
pub(crate) fn write_game_temp(data_dir: &Path, file: &GameFile) -> Result<(), SavedError> {
    let dir = ensure_games_dir(data_dir)?;
    let json = serde_json::to_vec(file).map_err(|e| SavedError::Damaged(e.to_string()))?;
    write_temp_at(&dir, &game_temp_path(data_dir, &file.id), &json)
}

pub(crate) fn commit_game_temp(data_dir: &Path, id: &GameId) -> Result<(), SavedError> {
    commit_at(
        &games_dir(data_dir),
        &game_temp_path(data_dir, id),
        &game_path(data_dir, id),
    )
}

/// Saves one game atomically, on disk before this returns.
pub fn save_game(data_dir: &Path, file: &GameFile) -> Result<(), SavedError> {
    write_game_temp(data_dir, file)?;
    commit_game_temp(data_dir, &file.id)
}

/// The game saved under `id`, if there is one. A leftover temporary file (a
/// crash during a save) is ignored: the last complete save is the one that
/// counts. A file whose id is not its name is damaged.
pub fn load_game(data_dir: &Path, id: &GameId) -> Result<Option<GameFile>, SavedError> {
    let Some(value) = read_json(&game_path(data_dir, id), GAME_FORMAT)? else {
        return Ok(None);
    };
    let file: GameFile =
        serde_json::from_value(value).map_err(|e| SavedError::Damaged(e.to_string()))?;
    if &file.id != id {
        return Err(SavedError::Damaged("the file's id is not its name".into()));
    }
    Ok(Some(file))
}

/// Removes a game's file (and any leftover temporary file).
pub fn delete_game(data_dir: &Path, id: &GameId) -> Result<(), SavedError> {
    remove_if_there(&game_path(data_dir, id))?;
    remove_if_there(&game_temp_path(data_dir, id))?;
    sync_dir(&games_dir(data_dir)).ok();
    Ok(())
}

/// The ids of the games saved on this computer (files named `<id>.json`;
/// anything else in the folder is left alone), in order.
pub fn saved_game_ids(data_dir: &Path) -> Result<Vec<GameId>, SavedError> {
    let entries = match std::fs::read_dir(games_dir(data_dir)) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };
    let mut ids: Vec<GameId> = entries
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name();
            let name = name.to_str()?;
            GameId::parse(name.strip_suffix(".json")?)
        })
        .collect();
    ids.sort();
    Ok(ids)
}

/// The lock that lets only one copy of the app run online games on a data folder.
#[derive(Debug)]
pub struct AppLock {
    _file: File,
}

/// Takes the lock, or `None` when another copy of the app holds it.
pub fn lock(data_dir: &Path) -> Result<Option<AppLock>, SavedError> {
    std::fs::create_dir_all(data_dir)?;
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(data_dir.join(LOCK_NAME))?;
    #[cfg(target_os = "android")]
    return android_lock(file);

    #[cfg(not(target_os = "android"))]
    match file.try_lock() {
        Ok(()) => Ok(Some(AppLock { _file: file })),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(e)) => Err(e.into()),
    }
}

// File::try_lock returns Unsupported on Android. Keep the same lifetime
// and contention semantics, including releasing the lock on process exit.
#[cfg(any(target_os = "android", all(test, target_os = "linux")))]
fn android_lock(file: File) -> Result<Option<AppLock>, SavedError> {
    use rustix::fs::{FlockOperation, flock};
    match flock(&file, FlockOperation::NonBlockingLockExclusive) {
        Ok(()) => Ok(Some(AppLock { _file: file })),
        Err(rustix::io::Errno::WOULDBLOCK) => Ok(None),
        Err(e) => Err(std::io::Error::from(e).into()),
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

    /// The one game these tests save: 0.7.0 had one session file, 0.8.0 has
    /// one file per game, so the old calls map to that game's.
    fn id() -> GameId {
        GameId::from_bytes([0x5A; 16])
    }

    fn game(session: SavedSession) -> GameFile {
        GameFile {
            format: GAME_FORMAT,
            id: id(),
            name: None,
            created: 1,
            session,
        }
    }

    fn save(dir: &Path, session: &SavedSession) -> Result<(), SavedError> {
        save_game(dir, &game(session.clone()))
    }

    fn load(dir: &Path) -> Result<Option<SavedSession>, SavedError> {
        Ok(load_game(dir, &id())?.map(|f| f.session))
    }

    fn delete(dir: &Path) -> Result<(), SavedError> {
        delete_game(dir, &id())
    }

    /// The game's file (its folder made, as the data folder was for the one file).
    fn path(dir: &Path) -> PathBuf {
        ensure_games_dir(dir).unwrap();
        game_path(dir, &id())
    }

    fn temp_path(dir: &Path) -> PathBuf {
        game_temp_path(dir, &id())
    }

    fn write_temp(dir: &Path, session: &SavedSession) -> Result<(), SavedError> {
        write_game_temp(dir, &game(session.clone()))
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
        let mut v = serde_json::to_value(game(session(1))).unwrap();
        v["session"]["chat"] = serde_json::json!({"state":"open","chat":"3333"});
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
        let mut extra = serde_json::to_value(game(session(1))).unwrap();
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
        assert_eq!(
            path(dir.path()),
            dir.path()
                .join("online-games")
                .join(format!("{}.json", id()))
        );
        assert_ne!(path(dir.path()), dir.path().join(crate::db::DB_FILE_NAME));
        assert!(!path(dir.path()).starts_with(dir.path().join(crate::db::BACKUPS_DIR_NAME)));
    }

    #[test]
    fn debug_output_hides_keys_and_tickets() {
        let shown = format!("{:?}", session(1));
        assert!(!shown.contains("TICKET"));
        assert!(!shown.to_lowercase().contains("abab"));
        assert!(!shown.contains("7KQ2M"));
    }

    #[cfg(any(target_os = "android", target_os = "linux"))]
    #[test]
    fn android_and_standard_locks_exclude_each_other_and_release_on_close() {
        let dir = tempfile::tempdir().unwrap();
        let native = || {
            android_lock(
                OpenOptions::new()
                    .read(true)
                    .write(true)
                    .open(dir.path().join(LOCK_NAME))
                    .unwrap(),
            )
            .unwrap()
        };
        let first = lock(dir.path()).unwrap().unwrap();
        assert!(native().is_none());
        drop(first);
        let held = native().unwrap();
        assert!(lock(dir.path()).unwrap().is_none());
        assert!(native().is_none());
        drop(held);
        assert!(lock(dir.path()).unwrap().is_some());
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

    // ------------------------------------------------------------------
    // One file per game (0.8.0)
    // ------------------------------------------------------------------

    fn other(n: u8, game: u32) -> GameFile {
        GameFile {
            format: GAME_FORMAT,
            id: GameId::from_bytes([n; 16]),
            name: None,
            created: u64::from(n),
            session: session(game),
        }
    }

    #[test]
    fn each_game_has_its_own_file_and_a_leftover_temporary_file_is_no_game() {
        let dir = tempfile::tempdir().unwrap();
        assert!(saved_game_ids(dir.path()).unwrap().is_empty());
        save(dir.path(), &session(2)).unwrap();
        let mut second = other(1, 5);
        second.name = Some("Tuesday blitz".into());
        save_game(dir.path(), &second).unwrap();
        assert_eq!(
            load_game(dir.path(), &second.id).unwrap(),
            Some(second.clone())
        );
        assert_eq!(
            load(dir.path()).unwrap().unwrap().game,
            2,
            "the first is untouched"
        );
        std::fs::write(
            game_temp_path(dir.path(), &second.id),
            b"{\"format\":1,\"ro",
        )
        .unwrap();
        assert_eq!(
            saved_game_ids(dir.path()).unwrap(),
            vec![second.id.clone(), id()]
        );
        delete_game(dir.path(), &second.id).unwrap();
        assert_eq!(saved_game_ids(dir.path()).unwrap(), vec![id()]);
    }

    #[test]
    fn a_copied_file_or_a_file_not_named_as_a_game_is_not_a_game() {
        let dir = tempfile::tempdir().unwrap();
        save_game(dir.path(), &other(2, 1)).unwrap();
        // Game 2's file copied under game 3's name: not a second game on that seat.
        let three = GameId::from_bytes([3; 16]);
        std::fs::copy(
            game_path(dir.path(), &other(2, 1).id),
            game_path(dir.path(), &three),
        )
        .unwrap();
        let err = load_game(dir.path(), &three).unwrap_err();
        assert!(err.to_string().contains("id is not its name"), "{err}");
        std::fs::write(games_dir(dir.path()).join("notes.json"), b"{}").unwrap();
        std::fs::write(games_dir(dir.path()).join("ABCDEF.json"), b"{}").unwrap();
        assert_eq!(
            saved_game_ids(dir.path()).unwrap(),
            vec![other(2, 1).id, three]
        );
    }

    #[test]
    fn the_debug_output_of_a_game_file_hides_its_name_too() {
        let mut f = game(session(1));
        f.name = Some("Rahul 2".into());
        let shown = format!("{f:?}");
        assert!(!shown.contains("Rahul") && !shown.contains("TICKET") && !shown.contains("7KQ2M"));
    }
}

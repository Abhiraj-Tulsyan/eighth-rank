//! Where engine programs live.

use std::path::{Path, PathBuf};

use crate::db::engines::EngineRecord;
use crate::error::{AppError, AppResult};

const BUNDLED_PREFIX: &str = "bundled:";

/// Tauri places `externalBin` programs next to the app executable, without
/// the target-triple suffix (`stockfish` / `stockfish.exe`).
pub fn bundled_program(exe_dir: &Path, name: &str) -> PathBuf {
    exe_dir.join(format!("{name}{}", std::env::consts::EXE_SUFFIX))
}

/// Resolves the program for a registered engine.
pub fn program_for(engine: &EngineRecord, exe_dir: &Path) -> AppResult<PathBuf> {
    if let Some(name) = engine.path.strip_prefix(BUNDLED_PREFIX) {
        if name.is_empty()
            || !name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err(AppError::InvalidInput(format!(
                "bad bundled engine name: {name:?}"
            )));
        }
        return Ok(bundled_program(exe_dir, name));
    }
    let path = PathBuf::from(&engine.path);
    if !path.is_absolute() {
        return Err(AppError::InvalidInput(format!(
            "engine path must be absolute: {}",
            engine.path
        )));
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(path: &str) -> EngineRecord {
        EngineRecord {
            id: 1,
            name: "E".into(),
            path: path.into(),
            is_bundled: path.starts_with(BUNDLED_PREFIX),
            options_json: "{}".into(),
        }
    }

    #[test]
    fn bundled_engines_resolve_next_to_the_executable() {
        let exe_dir = Path::new("/apps/eighth-rank");
        let p = program_for(&record("bundled:stockfish"), exe_dir).unwrap();
        assert_eq!(
            p,
            exe_dir.join(format!("stockfish{}", std::env::consts::EXE_SUFFIX))
        );
    }

    #[test]
    fn bundled_names_cannot_escape_the_app_folder() {
        for bad in ["bundled:", "bundled:../evil", "bundled:a/b", "bundled:a b"] {
            assert!(
                matches!(
                    program_for(&record(bad), Path::new("/x")),
                    Err(AppError::InvalidInput(_))
                ),
                "{bad} should be rejected"
            );
        }
    }

    #[test]
    fn user_engines_must_have_absolute_paths() {
        assert!(matches!(
            program_for(&record("relative/engine"), Path::new("/x")),
            Err(AppError::InvalidInput(_))
        ));
        let abs = if cfg!(windows) {
            r"C:\engines\lc0.exe"
        } else {
            // path-ok: the Unix case only (Windows takes the C:\ path above)
            "/opt/engines/lc0"
        };
        assert_eq!(
            program_for(&record(abs), Path::new("/x")).unwrap(),
            PathBuf::from(abs)
        );
    }
}

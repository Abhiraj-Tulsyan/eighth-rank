//! Errors. `AppError` is used inside Rust; `CommandError` is what the frontend
//! receives (a stable `kind` it can branch on, plus a readable message).

use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("database error: {0}")]
    Database(#[from] rusqlite::Error),

    #[error("migration failed: {0}")]
    Migration(#[from] rusqlite_migration::Error),

    #[error(
        "this data was saved by a newer version of the app (database schema {found}; this version understands up to {supported}). It was left untouched — please install the newer version again."
    )]
    DatabaseTooNew { found: usize, supported: usize },

    #[error("the database failed its integrity check: {0}")]
    DatabaseCorrupt(String),

    #[error("backup failed: {0}")]
    Backup(String),

    #[error("file error: {0}")]
    Io(#[from] std::io::Error),

    #[error("invalid input: {0}")]
    InvalidInput(String),

    #[error("not found: {0}")]
    NotFound(String),

    #[error("engine error: {0}")]
    Engine(String),

    /// Maia could not answer; the text is for the person.
    #[error("{0}")]
    Maia(String),

    #[error("speech error: {0}")]
    Speech(String),

    #[error("update error: {0}")]
    Update(String),

    /// The version the window shows is not the one on offer any more; the text is for the person.
    #[error("{0}")]
    Superseded(String),

    #[error("error report: {0}")]
    ErrorReport(String),

    /// Online play refused or failed; the text is for the person.
    #[error("{0}")]
    Online(String),

    /// Bringing games in from another site failed; the text is for the person.
    #[error("{0}")]
    Import(String),
}

pub type AppResult<T> = Result<T, AppError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum ErrorKind {
    Database,
    DatabaseTooNew,
    DatabaseCorrupt,
    Backup,
    Io,
    InvalidInput,
    NotFound,
    Engine,
    Speech,
    Update,
    Superseded,
    ErrorReport,
    Online,
    Import,
}

/// The error shape every command returns to the frontend.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CommandError {
    pub kind: ErrorKind,
    pub message: String,
}

impl From<AppError> for CommandError {
    fn from(err: AppError) -> Self {
        let kind = match &err {
            AppError::Database(_) | AppError::Migration(_) => ErrorKind::Database,
            AppError::DatabaseTooNew { .. } => ErrorKind::DatabaseTooNew,
            AppError::DatabaseCorrupt(_) => ErrorKind::DatabaseCorrupt,
            AppError::Backup(_) => ErrorKind::Backup,
            AppError::Io(_) => ErrorKind::Io,
            AppError::InvalidInput(_) => ErrorKind::InvalidInput,
            AppError::NotFound(_) => ErrorKind::NotFound,
            AppError::Engine(_) | AppError::Maia(_) => ErrorKind::Engine,
            AppError::Speech(_) => ErrorKind::Speech,
            AppError::Update(_) => ErrorKind::Update,
            AppError::Superseded(_) => ErrorKind::Superseded,
            AppError::ErrorReport(_) => ErrorKind::ErrorReport,
            AppError::Online(_) => ErrorKind::Online,
            AppError::Import(_) => ErrorKind::Import,
        };
        CommandError {
            kind,
            message: err.to_string(),
        }
    }
}

impl std::fmt::Display for CommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_app_error_maps_to_a_stable_kind() {
        let cases = [
            (
                AppError::Database(rusqlite::Error::InvalidQuery),
                ErrorKind::Database,
            ),
            (
                AppError::DatabaseTooNew {
                    found: 3,
                    supported: 1,
                },
                ErrorKind::DatabaseTooNew,
            ),
            (
                AppError::DatabaseCorrupt("x".into()),
                ErrorKind::DatabaseCorrupt,
            ),
            (AppError::Backup("x".into()), ErrorKind::Backup),
            (AppError::Io(std::io::Error::other("x")), ErrorKind::Io),
            (AppError::InvalidInput("x".into()), ErrorKind::InvalidInput),
            (AppError::NotFound("x".into()), ErrorKind::NotFound),
            (AppError::Engine("x".into()), ErrorKind::Engine),
            (AppError::Speech("x".into()), ErrorKind::Speech),
            (AppError::Update("x".into()), ErrorKind::Update),
            (AppError::ErrorReport("x".into()), ErrorKind::ErrorReport),
            (AppError::Online("x".into()), ErrorKind::Online),
        ];
        for (err, kind) in cases {
            let message = err.to_string();
            let cmd = CommandError::from(err);
            assert_eq!(cmd.kind, kind);
            assert_eq!(cmd.message, message);
            assert_eq!(cmd.to_string(), message);
        }
    }

    #[test]
    fn too_new_message_explains_that_data_was_left_untouched() {
        let msg = AppError::DatabaseTooNew {
            found: 5,
            supported: 2,
        }
        .to_string();
        assert!(msg.contains("schema 5"));
        assert!(msg.contains("up to 2"));
        assert!(msg.contains("left untouched"));
    }

    #[test]
    fn command_error_serializes_in_camel_case() {
        let json = serde_json::to_string(&CommandError {
            kind: ErrorKind::DatabaseTooNew,
            message: "m".into(),
        })
        .unwrap();
        assert_eq!(json, r#"{"kind":"databaseTooNew","message":"m"}"#);
    }
}

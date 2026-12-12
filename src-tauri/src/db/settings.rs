//! Key/value settings. Values are JSON. Defaults live in the frontend, so a
//! missing key simply means "use the default" and upgrades never need to
//! rewrite stored settings.

use rusqlite::{Connection, params};
use serde::Serialize;

use crate::error::{AppError, AppResult};

pub const MAX_VALUE_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SettingEntry {
    pub key: String,
    /// The value as JSON text.
    pub value_json: String,
}

fn validate_key(key: &str) -> AppResult<()> {
    let ok = !key.is_empty()
        && key.len() <= 64
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if ok {
        Ok(())
    } else {
        Err(AppError::InvalidInput(format!(
            "setting key must be 1-64 characters of letters, digits, '.', '_' or '-': {key:?}"
        )))
    }
}

fn validate_value(value_json: &str) -> AppResult<()> {
    if value_json.len() > MAX_VALUE_BYTES {
        return Err(AppError::InvalidInput(format!(
            "setting value is larger than {MAX_VALUE_BYTES} bytes"
        )));
    }
    serde_json::from_str::<serde_json::Value>(value_json)
        .map(|_| ())
        .map_err(|e| AppError::InvalidInput(format!("setting value is not valid JSON: {e}")))
}

pub fn get_all(conn: &Connection) -> AppResult<Vec<SettingEntry>> {
    let mut stmt = conn.prepare("SELECT key, value FROM settings ORDER BY key")?;
    let rows = stmt.query_map([], |r| {
        Ok(SettingEntry {
            key: r.get(0)?,
            value_json: r.get(1)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// One stored setting's JSON text (None: never stored).
pub fn get(conn: &Connection, key: &str) -> AppResult<Option<String>> {
    use rusqlite::OptionalExtension;
    Ok(conn
        .query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| {
            r.get(0)
        })
        .optional()?)
}

/// A setting that holds a string or null (anything else: None).
pub fn get_string(conn: &Connection, key: &str) -> Option<String> {
    get(conn, key)
        .ok()
        .flatten()
        .and_then(|json| serde_json::from_str::<Option<String>>(&json).ok().flatten())
}

pub fn set(conn: &Connection, key: &str, value_json: &str, now_ms: i64) -> AppResult<()> {
    validate_key(key)?;
    validate_value(value_json)?;
    conn.execute(
        "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value_json, now_ms],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::{NOW, migrated_memory_db};

    #[test]
    fn empty_database_has_no_settings() {
        assert!(get_all(&migrated_memory_db()).unwrap().is_empty());
    }

    #[test]
    fn one_setting_and_a_string_one() {
        let conn = migrated_memory_db();
        assert_eq!(get(&conn, "call.microphone").unwrap(), None);
        assert_eq!(get_string(&conn, "call.microphone"), None);
        set(&conn, "call.microphone", r#""pulseaudio:usb-mic""#, NOW).unwrap();
        assert_eq!(
            get_string(&conn, "call.microphone").as_deref(),
            Some("pulseaudio:usb-mic")
        );
        set(&conn, "call.microphone", "null", NOW).unwrap();
        assert_eq!(get_string(&conn, "call.microphone"), None);
        set(&conn, "call.speaker", "7", NOW).unwrap();
        assert_eq!(get(&conn, "call.speaker").unwrap().as_deref(), Some("7"));
        assert_eq!(get_string(&conn, "call.speaker"), None, "not a string");
    }

    #[test]
    fn set_inserts_then_updates() {
        let conn = migrated_memory_db();
        set(&conn, "appearance.colorScheme", r#""dark""#, NOW).unwrap();
        set(&conn, "board.coordinates", "true", NOW).unwrap();
        set(&conn, "appearance.colorScheme", r#""light""#, NOW + 1).unwrap();

        assert_eq!(
            get_all(&conn).unwrap(),
            vec![
                SettingEntry {
                    key: "appearance.colorScheme".into(),
                    value_json: r#""light""#.into()
                },
                SettingEntry {
                    key: "board.coordinates".into(),
                    value_json: "true".into()
                },
            ]
        );
        let updated: i64 = conn
            .query_row(
                "SELECT updated_at FROM settings WHERE key = 'appearance.colorScheme'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(updated, NOW + 1);
    }

    #[test]
    fn rejects_bad_keys() {
        let conn = migrated_memory_db();
        let long = "k".repeat(65);
        for key in ["", "has space", "semi;colon", "quote'", long.as_str()] {
            assert!(
                matches!(set(&conn, key, "1", NOW), Err(AppError::InvalidInput(_))),
                "{key:?} should be rejected"
            );
        }
        assert!(set(&conn, &"k".repeat(64), "1", NOW).is_ok());
    }

    #[test]
    fn rejects_invalid_or_oversized_json() {
        let conn = migrated_memory_db();
        for value in ["", "{", "dark", "'single'"] {
            assert!(
                matches!(set(&conn, "k", value, NOW), Err(AppError::InvalidInput(_))),
                "{value:?} should be rejected"
            );
        }
        let big = format!("\"{}\"", "x".repeat(MAX_VALUE_BYTES));
        assert!(matches!(
            set(&conn, "k", &big, NOW),
            Err(AppError::InvalidInput(_))
        ));
        assert!(get_all(&conn).unwrap().is_empty(), "nothing may be stored");
    }

    #[test]
    fn values_are_stored_exactly_as_given() {
        let conn = migrated_memory_db();
        let value = r#"{"nested":[1,2,{"a":null}],"emoji":"♞"}"#;
        set(&conn, "k", value, NOW).unwrap();
        assert_eq!(get_all(&conn).unwrap()[0].value_json, value);
    }
}

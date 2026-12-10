//! The voice pack: everything blindfold voice needs, downloaded once when the
//! player sets voice up (Settings → Blindfold), each file checked against its
//! published size and SHA-256. After that it works offline.

use std::path::Path;
use std::sync::atomic::AtomicBool;

use serde::Serialize;

use super::model::{self, ModelFile};
use crate::error::AppResult;

/// Listening: Cohere Transcribe 2.0 Nano (Apache-2.0). Not on Intel macOS,
/// where ONNX Runtime has no build: listening is not offered there yet.
pub fn listening_files() -> Vec<&'static ModelFile> {
    #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
    {
        super::cohere::FILES.iter().collect()
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        Vec::new()
    }
}

/// Speaking: Kokoro-82M int8 with its "Heart" voice (Apache-2.0). None where
/// the voice engine is not built (Intel macOS: the system voice is used).
pub fn speaking_files() -> Option<Vec<&'static ModelFile>> {
    #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
    {
        Some(
            super::tts::Voice::Kokoro(&super::tts::KOKORO_AF_HEART)
                .files()
                .to_vec(),
        )
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        None
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PartStatus {
    pub installed: bool,
    /// What is still to download, in megabytes (0 when installed).
    pub download_mb: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStatus {
    pub listening: PartStatus,
    /// None where the app has no voice of its own (the system voice speaks).
    pub speaking: Option<PartStatus>,
}

fn part(data_dir: &Path, files: &[&ModelFile]) -> PartStatus {
    let missing: u64 = files
        .iter()
        .filter(|f| !model::is_installed(data_dir, f))
        .map(|f| f.size)
        .sum();
    PartStatus {
        installed: missing == 0,
        download_mb: u32::try_from(missing.div_ceil(1_000_000)).unwrap_or(u32::MAX),
    }
}

pub fn status(data_dir: &Path) -> VoiceStatus {
    VoiceStatus {
        listening: part(data_dir, &listening_files()),
        speaking: speaking_files().map(|files| part(data_dir, &files)),
    }
}

/// Downloads every missing file of the pack, one after another, reporting the
/// overall percentage. `fetch` downloads one file (tests pass a fake).
pub fn download_missing(
    data_dir: &Path,
    files: &[&ModelFile],
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(u32),
    fetch: impl Fn(&Path, &ModelFile, &AtomicBool, &mut dyn FnMut(u64)) -> AppResult<()>,
) -> AppResult<()> {
    let missing: Vec<&ModelFile> = files
        .iter()
        .copied()
        .filter(|f| !model::is_installed(data_dir, f))
        .collect();
    let total: u64 = missing.iter().map(|f| f.size).sum::<u64>().max(1);
    let mut done_before = 0u64;
    let mut last = u32::MAX;
    for file in missing {
        let mut report = |bytes: u64| {
            let percent = u32::try_from((done_before + bytes) * 100 / total).unwrap_or(100);
            if percent != last {
                last = percent;
                on_progress(percent);
            }
        };
        fetch(data_dir, file, cancel, &mut report)?;
        done_before += file.size;
    }
    if last != 100 {
        on_progress(100); // nothing was missing, or the sizes did not add up exactly
    }
    Ok(())
}

/// The real download (HTTPS, checked; see model.rs).
pub fn fetch_https(
    data_dir: &Path,
    file: &ModelFile,
    cancel: &AtomicBool,
    on_bytes: &mut dyn FnMut(u64),
) -> AppResult<()> {
    model::download(data_dir, file, cancel, on_bytes).map(|_| ())
}

/// Every file of the pack: listening, then speaking.
pub fn all_files() -> Vec<&'static ModelFile> {
    let mut files = listening_files();
    files.extend(speaking_files().unwrap_or_default());
    files
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::Mutex;

    fn file(name: &'static str, size: u64) -> ModelFile {
        ModelFile {
            name,
            url: "https://example.invalid/",
            sha256: "",
            size,
        }
    }

    #[test]
    fn status_counts_only_what_is_missing() {
        let dir = tempfile::tempdir().unwrap();
        let a = file("a.bin", 3_000_000);
        let b = file("b.bin", 1_500_001);
        assert_eq!(
            part(dir.path(), &[&a, &b]),
            PartStatus {
                installed: false,
                download_mb: 5
            }
        );
        fs::create_dir_all(model::models_dir(dir.path())).unwrap();
        fs::write(model::model_path(dir.path(), &a), vec![0u8; 3_000_000]).unwrap();
        assert_eq!(
            part(dir.path(), &[&a, &b]),
            PartStatus {
                installed: false,
                download_mb: 2
            }
        );
        fs::write(model::model_path(dir.path(), &b), vec![0u8; 1_500_001]).unwrap();
        assert_eq!(
            part(dir.path(), &[&a, &b]),
            PartStatus {
                installed: true,
                download_mb: 0
            }
        );
        // A file of the wrong size (a broken download) counts as missing.
        fs::write(model::model_path(dir.path(), &b), b"short").unwrap();
        assert!(!part(dir.path(), &[&a, &b]).installed);
    }

    #[test]
    fn downloads_only_missing_files_with_one_overall_percentage() {
        let dir = tempfile::tempdir().unwrap();
        let a = file("a.bin", 300);
        let b = file("b.bin", 100);
        fs::create_dir_all(model::models_dir(dir.path())).unwrap();
        fs::write(model::model_path(dir.path(), &b), vec![0u8; 100]).unwrap(); // already here
        let fetched = Mutex::new(Vec::new());
        let mut seen = Vec::new();
        download_missing(
            dir.path(),
            &[&a, &b],
            &AtomicBool::new(false),
            |p| seen.push(p),
            |_, f, _, on| {
                fetched.lock().unwrap().push(f.name);
                on(150);
                on(300);
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(*fetched.lock().unwrap(), vec!["a.bin"]);
        assert_eq!(seen, vec![50, 100]);
    }

    #[test]
    fn a_failed_file_stops_the_download() {
        let dir = tempfile::tempdir().unwrap();
        let a = file("a.bin", 10);
        let b = file("b.bin", 10);
        let fetched = Mutex::new(Vec::new());
        let err = download_missing(
            dir.path(),
            &[&a, &b],
            &AtomicBool::new(false),
            |_| {},
            |_, f, _, _| {
                fetched.lock().unwrap().push(f.name);
                Err(crate::error::AppError::Speech("offline".into()))
            },
        )
        .unwrap_err();
        assert!(err.to_string().contains("offline"));
        assert_eq!(*fetched.lock().unwrap(), vec!["a.bin"]);
    }

    #[test]
    fn the_pack_is_cohere_nano_then_kokoro() {
        let names: Vec<_> = all_files().iter().map(|f| f.name).collect();
        #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
        {
            assert_eq!(names.len(), 8);
            assert!(
                names[..6]
                    .iter()
                    .all(|n| n.starts_with("cohere-transcribe-2.0-nano/"))
            );
            assert_eq!(
                names[6..],
                ["kokoro-v1.0-int8.onnx", "kokoro-v1.0-af_heart.bin"]
            );
        }
        let _ = names;
    }
}

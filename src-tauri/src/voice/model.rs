//! The speech model: downloaded once, when the player first turns listening
//! on, into the app's data folder, and checked against its published SHA-256
//! before use. After that, listening works without a network.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use sha2::{Digest, Sha256};

use crate::error::{AppError, AppResult};

pub struct ModelFile {
    pub name: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    pub size: u64,
}

/// Whisper base, English only (MIT licence), from the whisper.cpp project.
pub const WHISPER_BASE_EN: ModelFile = ModelFile {
    name: "ggml-base.en.bin",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin",
    sha256: "a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002",
    size: 147_964_211,
};

pub fn models_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("models")
}

pub fn model_path(data_dir: &Path, model: &ModelFile) -> PathBuf {
    models_dir(data_dir).join(model.name)
}

/// Present and the right size (the full check is done when it is downloaded).
pub fn is_installed(data_dir: &Path, model: &ModelFile) -> bool {
    fs::metadata(model_path(data_dir, model)).is_ok_and(|m| m.len() == model.size)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Copies `body` to the model's place, checking its size and SHA-256 on the
/// way. Writes to a ".part" file first, so a failed or cancelled download
/// never leaves a broken model behind. `on_progress(bytes_so_far)`.
pub fn install_from(
    data_dir: &Path,
    model: &ModelFile,
    mut body: impl Read,
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(u64),
) -> AppResult<PathBuf> {
    let dir = models_dir(data_dir);
    fs::create_dir_all(&dir)?;
    let target = model_path(data_dir, model);
    let part = dir.join(format!("{}.part", model.name));
    let result = (|| {
        let mut file = File::create(&part)?;
        let mut hasher = Sha256::new();
        let mut buf = vec![0u8; 256 * 1024];
        let mut done: u64 = 0;
        loop {
            if cancel.load(Ordering::Relaxed) {
                return Err(AppError::Speech("the download was cancelled".into()));
            }
            let n = body.read(&mut buf)?;
            if n == 0 {
                break;
            }
            done += n as u64;
            if done > model.size {
                return Err(AppError::Speech(format!(
                    "the download is larger than the {} bytes expected",
                    model.size
                )));
            }
            hasher.update(&buf[..n]);
            file.write_all(&buf[..n])?;
            on_progress(done);
        }
        file.sync_all()?;
        if done != model.size {
            return Err(AppError::Speech(format!(
                "the download stopped early ({done} of {} bytes)",
                model.size
            )));
        }
        let got = hex(&hasher.finalize());
        if got != model.sha256 {
            return Err(AppError::Speech(format!(
                "the downloaded model is not the published one (SHA-256 {got})"
            )));
        }
        Ok(())
    })();
    match result {
        Ok(()) => {
            fs::rename(&part, &target)?;
            Ok(target)
        }
        Err(e) => {
            let _ = fs::remove_file(&part);
            Err(e)
        }
    }
}

/// Downloads the model over HTTPS (see `install_from`).
pub fn download(
    data_dir: &Path,
    model: &ModelFile,
    cancel: &AtomicBool,
    on_progress: impl FnMut(u64),
) -> AppResult<PathBuf> {
    let response = ureq::get(model.url)
        .call()
        .map_err(|e| AppError::Speech(format!("the speech model could not be downloaded: {e}")))?;
    let body = response.into_body().into_reader();
    install_from(data_dir, model, body, cancel, on_progress)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TINY: ModelFile = ModelFile {
        name: "tiny.bin",
        url: "https://example.invalid/tiny.bin",
        sha256: "", // each test sets the hash of its own body
        size: 11,
    };

    fn sha(bytes: &[u8]) -> String {
        hex(&Sha256::digest(bytes))
    }

    #[test]
    fn a_correct_download_is_installed_and_reported_as_it_goes() {
        let dir = tempfile::tempdir().unwrap();
        let body = b"hello model";
        let model = ModelFile {
            sha256: Box::leak(sha(body).into_boxed_str()),
            ..TINY
        };
        assert!(!is_installed(dir.path(), &model));
        let mut seen = Vec::new();
        let path = install_from(
            dir.path(),
            &model,
            &body[..],
            &AtomicBool::new(false),
            |n| seen.push(n),
        )
        .unwrap();
        assert_eq!(fs::read(&path).unwrap(), body);
        assert_eq!(seen.last(), Some(&11));
        assert!(is_installed(dir.path(), &model));
        assert!(!models_dir(dir.path()).join("tiny.bin.part").exists());
    }

    #[test]
    fn a_wrong_short_long_or_cancelled_download_leaves_nothing_behind() {
        let dir = tempfile::tempdir().unwrap();
        let good = b"hello model";
        let model = ModelFile {
            sha256: Box::leak(sha(good).into_boxed_str()),
            ..TINY
        };
        let no = AtomicBool::new(false);
        let cases: [(&[u8], &AtomicBool, &str); 4] = [
            (b"hello modem", &no, "not the published one"),
            (b"hello", &no, "stopped early"),
            (b"hello model and more", &no, "larger than"),
            (good, &AtomicBool::new(true), "cancelled"),
        ];
        for (body, cancel, why) in cases {
            let err = install_from(dir.path(), &model, body, cancel, |_| {}).unwrap_err();
            assert!(err.to_string().contains(why), "{err}");
            assert!(!is_installed(dir.path(), &model));
            assert!(
                fs::read_dir(models_dir(dir.path()))
                    .unwrap()
                    .next()
                    .is_none(),
                "left a file"
            );
        }
    }

    #[test]
    fn the_whisper_model_is_pinned_to_its_published_size_and_hash() {
        assert_eq!(WHISPER_BASE_EN.size, 147_964_211);
        assert_eq!(WHISPER_BASE_EN.sha256.len(), 64);
        assert!(
            WHISPER_BASE_EN
                .url
                .starts_with("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/")
        );
        assert!(WHISPER_BASE_EN.url.ends_with(WHISPER_BASE_EN.name));
    }
}

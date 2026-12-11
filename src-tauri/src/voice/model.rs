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
    let target = model_path(data_dir, model);
    // A model's files may sit in their own folder ("cohere-transcribe-2.0-nano/…").
    let dir = target
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| models_dir(data_dir));
    fs::create_dir_all(&dir)?;
    let part = target.with_file_name(format!(
        "{}.part",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("model")
    ));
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
pub(crate) mod tests {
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

    /// A one-request web server on this computer: serves `status` and `body` once.
    pub(crate) fn serve_once(status: &'static str, body: Vec<u8>) -> String {
        use std::io::{BufRead, BufReader};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            while reader.read_line(&mut line).is_ok_and(|n| n > 0) && line != "\r\n" {
                line.clear();
            }
            let mut stream = stream;
            let head = format!(
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            stream.write_all(head.as_bytes()).unwrap();
            stream.write_all(&body).unwrap();
        });
        format!("http://{address}/model.bin")
    }

    pub(crate) fn served_model(url: String, body: &[u8], sha256: Option<&str>) -> ModelFile {
        ModelFile {
            name: "served/model.bin",
            url: Box::leak(url.into_boxed_str()),
            sha256: Box::leak(
                sha256
                    .map(str::to_string)
                    .unwrap_or_else(|| hex(&Sha256::digest(body)))
                    .into_boxed_str(),
            ),
            size: body.len() as u64,
        }
    }

    #[test]
    fn downloads_over_http_into_its_folder_and_checks_the_fingerprint() {
        let body = b"weights of a very small model".to_vec();
        let model = served_model(serve_once("200 OK", body.clone()), &body, None);
        let dir = tempfile::tempdir().unwrap();
        let mut seen = 0;
        let path = download(dir.path(), &model, &AtomicBool::new(false), |b| seen = b).unwrap();
        assert_eq!(fs::read(&path).unwrap(), body);
        assert!(path.ends_with("models/served/model.bin"));
        assert_eq!(seen, body.len() as u64);
        assert!(is_installed(dir.path(), &model));
    }

    #[test]
    fn a_download_with_the_wrong_fingerprint_or_a_server_error_installs_nothing() {
        let body = b"not the published weights".to_vec();
        let wrong = served_model(
            serve_once("200 OK", body.clone()),
            &body,
            Some("0000000000000000000000000000000000000000000000000000000000000000"),
        );
        let dir = tempfile::tempdir().unwrap();
        assert!(download(dir.path(), &wrong, &AtomicBool::new(false), |_| {}).is_err());
        assert!(!is_installed(dir.path(), &wrong));

        let missing = served_model(serve_once("404 Not Found", Vec::new()), b"x", None);
        let err = download(dir.path(), &missing, &AtomicBool::new(false), |_| {}).unwrap_err();
        assert!(err.to_string().contains("could not be downloaded"), "{err}");
        assert!(!is_installed(dir.path(), &missing));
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
}

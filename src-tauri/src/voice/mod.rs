//! Listening for blindfold play: the microphone, end-of-speech detection and
//! Cohere Transcribe 2.0 Nano. The frontend turns the words into a move (spokenMoves.ts), so the
//! same matching serves typed and spoken moves.

pub mod audio;
#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
pub mod cohere;
pub mod devices;
pub mod mic;
pub mod model;
pub mod pack;
pub mod playback;
#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
pub mod sounds;
#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
pub mod speaker;
#[cfg(test)]
pub mod testing;
// Speaking with a natural voice (a prototype, not used by the app yet). It
// needs a prebuilt ONNX Runtime, which `ort` has for every target the app
// ships except Intel macOS.
#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
pub mod tts;

#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
use crate::error::AppResult;

/// What the listening commands share: the loaded speech model (loaded on
/// first use, kept for the next phrase) and a flag that stops a recording or
/// a download.
#[derive(Default)]
pub struct VoiceState {
    #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
    listener: Mutex<Option<Arc<Mutex<cohere::Cohere>>>>,
    pub cancel: Arc<AtomicBool>,
    pub busy: AtomicBool,
    /// Kept between phrases: it learns the room's noise over a few seconds.
    pub denoiser: Arc<Mutex<audio::Denoiser>>,
    /// The app's own voice (not on Intel macOS: the system voice speaks there).
    #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
    pub speaker: Arc<speaker::Speaker>,
    /// Speech sounds of phrases, loaded on first use.
    #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
    pub sounds: Mutex<Option<Arc<sounds::Sounds>>>,
}

/// Threads for listening and speaking: measured faster up to about 8.
pub fn threads() -> usize {
    std::thread::available_parallelism().map_or(4, |n| n.get().min(8))
}

impl VoiceState {
    /// The speech model, loaded the first time (it must be downloaded).
    #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
    pub fn listener(&self, data_dir: &Path) -> AppResult<Arc<Mutex<cohere::Cohere>>> {
        let mut loaded = self.listener.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(l) = loaded.as_ref() {
            return Ok(Arc::clone(l));
        }
        let l = Arc::new(Mutex::new(cohere::Cohere::load(data_dir, threads())?));
        *loaded = Some(Arc::clone(&l));
        Ok(l)
    }
}

#[cfg(all(test, not(all(target_os = "macos", target_arch = "x86_64"))))]
mod tests {
    use super::*;
    use crate::error::AppError;

    #[test]
    fn the_speech_model_is_loaded_once_and_kept() {
        let state = VoiceState::default();
        let empty = tempfile::tempdir().unwrap();
        assert!(matches!(
            state.listener(empty.path()),
            Err(AppError::NotFound(_))
        ));
        let Some(models) = testing::listening_models() else {
            return; // needs the downloaded model (EIGHTH_RANK_COHERE_DATA)
        };
        let data = models.data();
        let first = state.listener(data.path()).unwrap();
        let again = state.listener(data.path()).unwrap();
        assert!(Arc::ptr_eq(&first, &again));
    }
}

//! Listening for blindfold play: the microphone, end-of-speech detection and
//! Whisper. The frontend turns the words into a move (spokenMoves.ts), so the
//! same matching serves typed and spoken moves.

pub mod audio;
pub mod devices;
pub mod mic;
pub mod model;
pub mod recognizer;

use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use crate::error::{AppError, AppResult};
use recognizer::Recognizer;

/// What the listening commands share: the loaded model (loaded on first use,
/// kept for the next phrase) and a flag that stops a recording or a download.
#[derive(Default)]
pub struct VoiceState {
    recognizer: Mutex<Option<Arc<Recognizer>>>,
    pub cancel: Arc<AtomicBool>,
    pub busy: AtomicBool,
    /// Kept between phrases: it learns the room's noise over a few seconds.
    pub denoiser: Arc<Mutex<audio::Denoiser>>,
}

impl VoiceState {
    /// The recognizer, loading the model the first time.
    pub fn recognizer(&self, data_dir: &Path) -> AppResult<Arc<Recognizer>> {
        let mut loaded = self.recognizer.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(r) = loaded.as_ref() {
            return Ok(Arc::clone(r));
        }
        let model = &model::WHISPER_BASE_EN;
        if !model::is_installed(data_dir, model) {
            return Err(AppError::NotFound(
                "the speech model is not downloaded yet".into(),
            ));
        }
        let r = Arc::new(Recognizer::load(&model::model_path(data_dir, model))?);
        *loaded = Some(Arc::clone(&r));
        Ok(r)
    }
}

//! The app's own voice (Kokoro, downloaded with the voice pack): made in Rust,
//! remembered for repeated phrases, and played through the default speaker.
//! Where it is not downloaded, the caller falls back to the system voice.

use std::path::Path;
use std::sync::{Arc, Mutex};

use super::playback::{PhraseCache, Player};
use super::tts::{KOKORO_AF_HEART, Speech, Synthesizer, Voice};
use crate::error::AppResult;

/// The voice the app speaks with (one option for now).
pub const VOICE: Voice = Voice::Kokoro(&KOKORO_AF_HEART);

pub struct Speaker {
    synth: Mutex<Option<Synthesizer>>,
    phrases: Mutex<PhraseCache<Speech>>,
    pub player: Player,
}

impl Default for Speaker {
    fn default() -> Self {
        Speaker {
            synth: Mutex::new(None),
            phrases: Mutex::new(PhraseCache::new(64)),
            player: Player::default(),
        }
    }
}

impl Speaker {
    /// Says `text` in the app's own voice. Ok(false) when that voice is not
    /// downloaded (the caller uses the system voice instead).
    pub fn say(&self, data_dir: &Path, text: &str) -> AppResult<bool> {
        if !VOICE.is_installed(data_dir) {
            return Ok(false);
        }
        let speech = self.speech(data_dir, text)?;
        self.player
            .play(Arc::new(speech.samples.clone()), speech.sample_rate);
        Ok(true)
    }

    /// The speech for `text`, made once and remembered.
    pub fn speech(&self, data_dir: &Path, text: &str) -> AppResult<Arc<Speech>> {
        let mut phrases = self.phrases.lock().unwrap_or_else(|e| e.into_inner());
        phrases.get_or_make(text, || {
            let mut synth = self.synth.lock().unwrap_or_else(|e| e.into_inner());
            if synth.is_none() {
                *synth = Some(Synthesizer::load(data_dir, VOICE)?);
            }
            match synth.as_ref() {
                Some(s) => s.synthesize(text),
                None => unreachable!("loaded just above"),
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_the_voice_downloaded_it_says_nothing_and_says_so() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!Speaker::default().say(dir.path(), "e 4").unwrap());
    }

    /// With the voice at hand (the developer's scratch data), a phrase is made
    /// once: the second time it comes from memory.
    #[test]
    fn a_repeated_phrase_is_made_once() {
        let Some(data) = std::env::var_os("EIGHTH_RANK_TTS_DATA").map(std::path::PathBuf::from)
        else {
            return; // needs the downloaded voice
        };
        if !VOICE.is_installed(&data) {
            return;
        }
        let speaker = Speaker::default();
        let first = speaker.speech(&data, "short castle").unwrap();
        let again = speaker.speech(&data, "short castle").unwrap();
        assert!(Arc::ptr_eq(&first, &again));
        assert!(first.seconds() > 0.3);
    }
}

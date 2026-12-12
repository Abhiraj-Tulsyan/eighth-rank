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

    /// With the voice downloaded (EIGHTH_RANK_TTS_DATA), a phrase is made
    /// once: the second time it comes from memory, the very same sound.
    #[test]
    fn a_repeated_phrase_is_made_once() {
        let Some(models) = crate::voice::testing::speaking_models() else {
            return; // needs the downloaded voice
        };
        let data = models.data();
        let speaker = Speaker::default();
        let first = speaker.speech(data.path(), "short castle").unwrap();
        let again = speaker.speech(data.path(), "short castle").unwrap();
        assert!(Arc::ptr_eq(&first, &again));
        assert!(first.seconds() > 0.3);
        let other = speaker.speech(data.path(), "long castle").unwrap();
        assert!(!Arc::ptr_eq(&first, &other));
    }

    /// The app says a move in its own voice through the (virtual) speaker:
    /// all of it comes out, and the speech model hears the move in what came
    /// out.
    #[cfg(target_os = "linux")]
    #[test]
    fn says_a_move_out_loud_in_the_apps_voice() {
        use crate::voice::testing::{self, RECORDING_RATE, virtual_audio};
        let Some(audio) = virtual_audio() else {
            return; // needs the virtual speaker
        };
        let Some(models) = testing::speaking_models() else {
            return;
        };
        let data = models.data();
        let speaker = Speaker::default();
        let recording = audio.record_speaker();
        assert!(speaker.say(data.path(), "knight f 3").unwrap());
        let said = speaker.speech(data.path(), "knight f 3").unwrap();
        // Timed from its first sound (the speaker may open late): over within its length.
        recording.wait_until_heard(0.01, 0.1, std::time::Duration::from_secs(10));
        let recorded = recording.stop(std::time::Duration::from_secs_f32(said.seconds() + 0.8));
        let (start, end) = testing::loud_span(&recorded, RECORDING_RATE, 0.01).expect("speech");
        let (s_start, s_end) = testing::loud_span(&said.samples, said.sample_rate, 0.01).unwrap();
        let heard = (end - start) as f32 / RECORDING_RATE as f32;
        let spoken = (s_end - s_start) as f32 / said.sample_rate as f32;
        assert!(
            (heard - spoken).abs() < 0.07,
            "{heard} s heard of {spoken} s"
        );
        if let Some(listening) = testing::listening_models() {
            let data = listening.data();
            let mut cohere = crate::voice::cohere::Cohere::load(data.path(), 4).unwrap();
            let audio = crate::voice::audio::resample(
                &recorded,
                RECORDING_RATE,
                crate::voice::audio::SAMPLE_RATE,
            );
            let text = cohere.transcribe(&audio).unwrap();
            assert!(testing::names_knight_f3(&text), "heard {text:?}");
        }
    }
}

//! The speech sounds of short phrases (IPA phonemes, from eSpeak NG's
//! English rules — the same library the voice uses). The frontend compares
//! what the speech model heard with the legal moves BY SOUND, so "rook
//! etched" is still rook h8 ("aitch eight"): see src/features/blindfold/soundMatch.ts.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use espeak_ng::Translator;

use super::tts::espeak_data_dir;
use crate::error::{AppError, AppResult};

pub struct Sounds {
    translator: Mutex<Translator>,
    /// The move vocabulary repeats from move to move: remember each phrase.
    known: Mutex<HashMap<String, String>>,
}

impl Sounds {
    pub fn load(data_dir: &Path) -> AppResult<Sounds> {
        let dir = espeak_data_dir(data_dir);
        espeak_ng::install_bundled_language(&dir, "en")?;
        let translator = Translator::new("en-us", Some(&dir))
            .map_err(|e| AppError::Speech(format!("text to sounds: {e}")))?;
        Ok(Sounds {
            translator: Mutex::new(translator),
            known: Mutex::new(HashMap::new()),
        })
    }

    /// The sounds of `text`, without stress, length marks or spaces:
    /// "rook h 8" → "ɹʊkeɪtʃeɪt".
    pub fn of(&self, text: &str) -> AppResult<String> {
        if let Some(found) = self
            .known
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(text)
        {
            return Ok(found.clone());
        }
        let clean: String = text
            .chars()
            .map(|c| {
                if c.is_alphanumeric() || c == '\'' {
                    c
                } else {
                    ' '
                }
            })
            .collect();
        let clean = clean.split_whitespace().collect::<Vec<_>>().join(" ");
        let ipa = if clean.is_empty() {
            String::new()
        } else {
            self.translator
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .text_to_ipa(&clean)
                .map_err(|e| AppError::Speech(format!("text to sounds: {e}")))?
        };
        let sounds = simplify(&ipa);
        self.known
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(text.to_string(), sounds.clone());
        Ok(sounds)
    }
}

/// Drops what does not change which word it is: stress and length marks,
/// spaces, word joins and eSpeak's language flags like "(en)".
pub fn simplify(ipa: &str) -> String {
    let mut out = String::with_capacity(ipa.len());
    let mut depth = 0usize;
    for c in ipa.chars() {
        match c {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            _ if depth > 0 => {}
            'ˈ' | 'ˌ' | 'ː' | '_' | '-' | '\'' | '^' => {}
            c if c.is_whitespace() => {}
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simplify_keeps_only_the_sounds() {
        assert_eq!(simplify("ɹˈʊk ˈeɪtʃ ˈeɪt"), "ɹʊkeɪtʃeɪt");
        assert_eq!(simplify("(en)nˈaɪt(fr) ɛf θɹˈiː"), "naɪtɛfθɹi");
        assert_eq!(simplify(""), "");
    }

    /// Checked against dictionary pronunciations (US English): rook /ɹʊk/,
    /// the letter h /eɪtʃ/, eight /eɪt/, knight /naɪt/, e /i/, four /fɔɹ/.
    #[test]
    fn english_words_sound_as_a_dictionary_says() {
        let dir = tempfile::tempdir().unwrap();
        let sounds = Sounds::load(dir.path()).unwrap();
        let rook_h8 = sounds.of("rook h 8").unwrap();
        assert!(rook_h8.starts_with("ɹʊk"), "{rook_h8}");
        assert!(rook_h8.contains("eɪtʃ"), "{rook_h8}");
        assert!(rook_h8.ends_with("eɪt"), "{rook_h8}");
        assert!(sounds.of("knight").unwrap().starts_with("naɪt"));
        let e4 = sounds.of("e 4").unwrap();
        assert!(e4.starts_with('i') && e4.contains("fɔ"), "{e4}");
        // Punctuation and case do not matter; repeated phrases come from memory.
        assert_eq!(sounds.of("Rook H 8!").unwrap(), rook_h8);
        assert_eq!(sounds.of("rook h 8").unwrap(), rook_h8);
        assert_eq!(sounds.of("  ").unwrap(), "");
    }
}

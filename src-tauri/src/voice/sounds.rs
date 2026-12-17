//! The speech sounds of short phrases (IPA phonemes, from eSpeak NG's
//! English rules — the same library the voice uses). The frontend compares
//! what the speech model heard with the legal moves BY SOUND, so "rook
//! etched" is still rook h8 ("aitch eight"): see src/features/blindfold/soundMatch.ts.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use espeak_ng::Translator;

#[cfg(not(target_os = "android"))]
use super::tts::espeak_data_dir;
#[cfg(target_os = "android")]
fn espeak_data_dir(path: &Path) -> std::path::PathBuf {
    path.join("espeak-ng-data")
}
/// eSpeak reads a lone "a" as the article ("uh"); before a rank ("a 1",
/// "A one") it is the file, said like the letter. "eh" is what eSpeak reads
/// as /eɪ/.
pub(crate) fn say_file_a(text: &str) -> String {
    let words: Vec<&str> = text.split(' ').collect();
    const RANKS: [&str; 8] = [
        "one", "two", "three", "four", "five", "six", "seven", "eight",
    ];
    let is_rank = |w: &&str| {
        w.starts_with(|c: char| ('1'..='8').contains(&c))
            || RANKS.contains(&w.to_lowercase().as_str())
    };
    words
        .iter()
        .enumerate()
        .map(|(i, w)| {
            if (*w == "a" || *w == "A") && words.get(i + 1).is_some_and(is_rank) {
                "eh"
            } else {
                w
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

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
        let clean = say_file_a(&clean.split_whitespace().collect::<Vec<_>>().join(" "));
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
        // A lone "a" before a rank is the file, said like the letter /eɪ/, not "uh".
        assert!(
            sounds.of("rook a 1").unwrap().starts_with("ɹʊkeɪw"),
            "{}",
            sounds.of("rook a 1").unwrap()
        );
        assert!(sounds.of("Group A one").unwrap().contains("eɪwʌn"));
        assert!(sounds.of("a pawn").unwrap().starts_with('ɐ')); // the article stays the article
    }
}

/// Hand-run tools (the `dev-tools` feature), not tests.
#[cfg(all(test, feature = "dev-tools"))]
mod tools {
    use super::*;

    /// Writes the sounds of every phrase in EIGHTH_RANK_SOUND_PHRASES (a JSON
    /// list) to EIGHTH_RANK_SOUND_FIXTURE as a JSON object — the fixture the
    /// frontend's sound-matching tests use, so they test with the app's own
    /// eSpeak NG.
    ///
    ///     EIGHTH_RANK_SOUND_PHRASES=phrases.json EIGHTH_RANK_SOUND_FIXTURE=out.json \
    ///       cargo test --manifest-path src-tauri/Cargo.toml --features dev-tools -- --ignored write_sound_fixture
    #[test]
    #[ignore]
    fn write_sound_fixture() {
        let phrases: Vec<String> = serde_json::from_str(
            &std::fs::read_to_string(
                std::env::var("EIGHTH_RANK_SOUND_PHRASES").expect("EIGHTH_RANK_SOUND_PHRASES"),
            )
            .unwrap(),
        )
        .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let sounds = Sounds::load(dir.path()).unwrap();
        let map: std::collections::BTreeMap<String, String> = phrases
            .into_iter()
            .map(|p| {
                let s = sounds.of(&p).unwrap();
                (p, s)
            })
            .collect();
        std::fs::write(
            std::env::var("EIGHTH_RANK_SOUND_FIXTURE").expect("EIGHTH_RANK_SOUND_FIXTURE"),
            serde_json::to_string_pretty(&map).unwrap() + "\n",
        )
        .unwrap();
    }
}

//! Game codes (docs/online-play.md, §3): `7KQ2-M9XA-3FD8`.
//!
//! Twelve symbols of Crockford's base32 (<https://www.crockford.com/base32.html>),
//! shown in three groups of four:
//!
//! | Symbols | Bits | What it is |
//! |---|---|---|
//! | 1–5 | 25 | the room: the relay sees it (it picks the room by it) |
//! | 6–11 | 30 | the secret: the SPAKE2 password, never sent anywhere |
//! | 12 | – | the check symbol: catches every single wrong symbol |
//!
//! **The alphabet** is Crockford's: `0123456789ABCDEFGHJKMNPQRSTVWXYZ`, the
//! symbol's value being its position (0–31). Reading a code is forgiving, as
//! Crockford's rules say: lower case is upper case, `I` and `L` read as `1`,
//! `O` as `0`, and hyphens and spaces are ignored. `U` is not a symbol.
//!
//! **Numbers to symbols:** the room (0 ≤ room < 2²⁵) is written as 5 symbols
//! and the secret (0 ≤ secret < 2³⁰) as 6, most significant first, so room
//! `1` is `00001`.
//!
//! **The check symbol is Luhn mod 32**, not Crockford's mod-37 check (its
//! symbols `* ~ $ = U` are awkward to type). It is computed over the first 11
//! symbols' values exactly as the Luhn mod N algorithm does it, with N = 32
//! (<https://en.wikipedia.org/wiki/Luhn_mod_N_algorithm>):
//!
//! 1. Walk the 11 values from the **right**; the rightmost is multiplied by 2,
//!    the next by 1, then 2, 1, … alternately.
//! 2. Each product `p` (0–62) adds `p / 32 + p % 32` (the sum of its two
//!    base-32 digits) to the sum.
//! 3. The check value is `(32 - sum % 32) % 32`, written as its symbol.
//!
//! A whole code is valid when the same walk over all 12 values, starting with
//! factor 1 at the check symbol, gives a sum divisible by 32. Because doubling
//! with digit summing is a permutation of 0–31, every single wrong symbol
//! changes the sum and is caught (the tests try all 12 × 31 of them). The
//! TypeScript Join box checks typing mistakes with exactly this algorithm.

use std::fmt;

/// Crockford's base32 symbols; a symbol's value is its index.
pub const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/// Symbols in the room part.
pub const ROOM_SYMBOLS: usize = 5;
/// Symbols in the secret part.
pub const SECRET_SYMBOLS: usize = 6;
/// Symbols in a whole code (room, secret, check).
pub const CODE_SYMBOLS: usize = ROOM_SYMBOLS + SECRET_SYMBOLS + 1;
/// Rooms are numbers below this (25 bits).
pub const ROOM_LIMIT: u32 = 1 << 25;
/// Secrets are numbers below this (30 bits).
pub const SECRET_LIMIT: u32 = 1 << 30;

/// The value (0–31) of one typed symbol, after Crockford's aliases; `None`
/// when it is not a symbol (`U`, punctuation, other letters).
pub fn symbol_value(c: char) -> Option<u8> {
    let upper = match c.to_ascii_uppercase() {
        'I' | 'L' => '1',
        'O' => '0',
        other => other,
    };
    ALPHABET
        .iter()
        .position(|&s| char::from(s) == upper)
        .map(|i| i as u8)
}

/// The check value of `values` (each below `n`, `n` even) by Luhn mod N.
pub fn luhn_check_value(values: &[u8], n: u32) -> u8 {
    let mut factor = 2;
    let mut sum = 0u32;
    for &value in values.iter().rev() {
        let product = factor * u32::from(value);
        sum += product / n + product % n;
        factor = if factor == 2 { 1 } else { 2 };
    }
    ((n - sum % n) % n) as u8
}

/// Whether `values` end with their correct Luhn mod N check value.
pub fn luhn_valid(values: &[u8], n: u32) -> bool {
    let mut factor = 1;
    let mut sum = 0u32;
    for &value in values.iter().rev() {
        let product = factor * u32::from(value);
        sum += product / n + product % n;
        factor = if factor == 2 { 1 } else { 2 };
    }
    sum.is_multiple_of(n)
}

/// The room part of a code: five symbols, the only part the relay sees.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct Room([u8; ROOM_SYMBOLS]);

impl Room {
    /// From a room number (below [`ROOM_LIMIT`]).
    pub fn from_number(number: u32) -> Option<Room> {
        (number < ROOM_LIMIT).then(|| {
            let mut symbols = [0u8; ROOM_SYMBOLS];
            write_symbols(number, &mut symbols);
            Room(symbols)
        })
    }

    /// From its five symbols as written (`"7KQ2M"`), aliases allowed.
    pub fn parse(text: &str) -> Option<Room> {
        let values: Vec<u8> = text.chars().map(symbol_value).collect::<Option<_>>()?;
        if values.len() != ROOM_SYMBOLS {
            return None;
        }
        let mut symbols = [0u8; ROOM_SYMBOLS];
        for (s, v) in symbols.iter_mut().zip(values) {
            *s = ALPHABET[usize::from(v)];
        }
        Some(Room(symbols))
    }

    /// The five symbols (ASCII): the relay's room name, and part of the keys'
    /// salt and every frame's associated data.
    pub fn as_bytes(&self) -> &[u8; ROOM_SYMBOLS] {
        &self.0
    }

    pub fn as_str(&self) -> &str {
        // Only ASCII symbols are ever stored.
        std::str::from_utf8(&self.0).unwrap_or("")
    }
}

impl fmt::Debug for Room {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Room({})", self.as_str())
    }
}

impl fmt::Display for Room {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Writes `number` into `out` as base-32 symbols, most significant first.
fn write_symbols(mut number: u32, out: &mut [u8]) {
    for slot in out.iter_mut().rev() {
        *slot = ALPHABET[(number % 32) as usize];
        number /= 32;
    }
}

/// A game code: a room and a secret.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct GameCode {
    room: u32,
    secret: u32,
}

/// Why typed text is not a game code. The window shows its own words.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum CodeError {
    #[error("a game code has 12 characters; this has {found}")]
    WrongLength { found: usize },
    #[error("'{symbol}' (character {position}) is not used in game codes")]
    NotASymbol { position: usize, symbol: char },
    #[error("this code has a typing mistake")]
    Mistyped,
}

impl GameCode {
    /// A code from its two numbers; `None` when either is out of range.
    pub fn new(room: u32, secret: u32) -> Option<GameCode> {
        (room < ROOM_LIMIT && secret < SECRET_LIMIT).then_some(GameCode { room, secret })
    }

    /// A new code with a random room and secret from the operating system.
    pub fn random() -> Result<GameCode, getrandom::Error> {
        let mut bytes = [0u8; 8];
        getrandom::fill(&mut bytes)?;
        let room = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) % ROOM_LIMIT;
        let secret = u32::from_be_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) % SECRET_LIMIT;
        Ok(GameCode { room, secret })
    }

    pub fn room_number(&self) -> u32 {
        self.room
    }

    pub fn room(&self) -> Room {
        Room::from_number(self.room).unwrap_or(Room([b'0'; ROOM_SYMBOLS]))
    }

    /// The SPAKE2 password: the six secret symbols (ASCII).
    pub fn password(&self) -> [u8; SECRET_SYMBOLS] {
        let mut symbols = [0u8; SECRET_SYMBOLS];
        write_symbols(self.secret, &mut symbols);
        symbols
    }

    /// The 12 symbols without hyphens.
    pub fn symbols(&self) -> [u8; CODE_SYMBOLS] {
        let mut out = [0u8; CODE_SYMBOLS];
        write_symbols(self.room, &mut out[..ROOM_SYMBOLS]);
        write_symbols(self.secret, &mut out[ROOM_SYMBOLS..CODE_SYMBOLS - 1]);
        let values: Vec<u8> = out[..CODE_SYMBOLS - 1]
            .iter()
            .map(|&s| symbol_value(char::from(s)).unwrap_or(0))
            .collect();
        out[CODE_SYMBOLS - 1] = ALPHABET[usize::from(luhn_check_value(&values, 32))];
        out
    }

    /// As shown: `7KQ2-M9XA-3FD8`.
    pub fn display(&self) -> String {
        let s = self.symbols();
        let text = |r: std::ops::Range<usize>| String::from_utf8_lossy(&s[r]).into_owned();
        format!("{}-{}-{}", text(0..4), text(4..8), text(8..12))
    }

    /// Reads a typed code: case, `I`/`L`/`O`, hyphens and spaces as
    /// Crockford's rules say; a wrong symbol is caught by the check symbol.
    pub fn parse(text: &str) -> Result<GameCode, CodeError> {
        let kept: Vec<char> = text
            .chars()
            .filter(|c| *c != '-' && !c.is_whitespace())
            .collect();
        if kept.len() != CODE_SYMBOLS {
            return Err(CodeError::WrongLength { found: kept.len() });
        }
        let mut values = [0u8; CODE_SYMBOLS];
        for (i, c) in kept.iter().enumerate() {
            values[i] = symbol_value(*c).ok_or(CodeError::NotASymbol {
                position: i + 1,
                symbol: *c,
            })?;
        }
        if !luhn_valid(&values, 32) {
            return Err(CodeError::Mistyped);
        }
        let number = |vs: &[u8]| vs.iter().fold(0u32, |n, &v| n * 32 + u32::from(v));
        let room = number(&values[..ROOM_SYMBOLS]);
        let secret = number(&values[ROOM_SYMBOLS..CODE_SYMBOLS - 1]);
        Ok(GameCode { room, secret })
    }
}

/// Never shows the secret: codes must not reach logs or error reports.
impl fmt::Debug for GameCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "GameCode(room {}, secret hidden)", self.room())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    #[test]
    fn the_alphabet_is_crockfords_without_i_l_o_u() {
        // Crockford's table: 0-9 then the letters without I L O U, valued 10–31.
        assert_eq!(ALPHABET.len(), 32);
        for (value, &symbol) in ALPHABET.iter().enumerate() {
            assert_eq!(symbol_value(char::from(symbol)), Some(value as u8));
        }
        assert_eq!(symbol_value('A'), Some(10));
        assert_eq!(symbol_value('H'), Some(17));
        assert_eq!(symbol_value('J'), Some(18));
        assert_eq!(symbol_value('K'), Some(19));
        assert_eq!(symbol_value('M'), Some(20));
        assert_eq!(symbol_value('P'), Some(22));
        assert_eq!(symbol_value('V'), Some(27));
        assert_eq!(symbol_value('Z'), Some(31));
    }

    #[test]
    fn decoding_follows_crockfords_aliases_and_case() {
        // "When decoding, upper and lower case letters are accepted, and i and
        // l will be treated as 1 and o will be treated as 0."
        for (c, v) in [('i', 1), ('I', 1), ('l', 1), ('L', 1), ('o', 0), ('O', 0)] {
            assert_eq!(symbol_value(c), Some(v), "{c}");
        }
        for c in "abcdefghjkmnpqrstvwxyz".chars() {
            assert_eq!(symbol_value(c), symbol_value(c.to_ascii_uppercase()));
        }
        // U is Crockford's check symbol 36, and nothing in our codes.
        for c in ['U', 'u', '*', '~', '$', '=', '-', ' ', 'é', '.'] {
            assert_eq!(symbol_value(c), None, "{c}");
        }
    }

    #[test]
    fn luhn_mod_10_gives_the_published_check_digits() {
        // The Luhn algorithm is Luhn mod N with N = 10. Wikipedia's worked
        // example: the check digit of 7992739871 is 3; 79927398713 is valid.
        let digits: Vec<u8> = "7992739871".bytes().map(|b| b - b'0').collect();
        assert_eq!(luhn_check_value(&digits, 10), 3);
        let whole: Vec<u8> = "79927398713".bytes().map(|b| b - b'0').collect();
        assert!(luhn_valid(&whole, 10));
        for wrong in 0..10 {
            if wrong != 3 {
                let mut w = whole.clone();
                w[10] = wrong;
                assert!(!luhn_valid(&w, 10));
            }
        }
    }

    #[test]
    fn luhn_mod_32_by_hand() {
        // [1, 2] from the right: 2 × 2 = 4, then 1 × 1 = 1: sum 5, check 27 (V).
        assert_eq!(luhn_check_value(&[1, 2], 32), 27);
        assert!(luhn_valid(&[1, 2, 27], 32));
        // 31 doubled is 62 = "1U" in base 32: 1 + 30 = 31; check (32 - 31) = 1.
        assert_eq!(luhn_check_value(&[31], 32), 1);
        assert!(luhn_valid(&[31, 1], 32));
        // All zeros check to zero.
        assert_eq!(luhn_check_value(&[0; 11], 32), 0);
    }

    #[test]
    fn rooms_and_secrets_are_written_most_significant_first() {
        let code = GameCode::new(1, 1).unwrap();
        let s = code.symbols();
        assert_eq!(&s[..11], b"00001000001");
        // Room 1 is "00001"; the largest room is "ZZZZZ".
        assert_eq!(Room::from_number(1).unwrap().as_str(), "00001");
        assert_eq!(Room::from_number(ROOM_LIMIT - 1).unwrap().as_str(), "ZZZZZ");
        assert_eq!(Room::from_number(32).unwrap().as_str(), "00010");
        assert!(Room::from_number(ROOM_LIMIT).is_none());
        let biggest = GameCode::new(ROOM_LIMIT - 1, SECRET_LIMIT - 1).unwrap();
        assert_eq!(&biggest.symbols()[..11], b"ZZZZZZZZZZZ");
        assert_eq!(&biggest.password(), b"ZZZZZZ");
        assert!(GameCode::new(ROOM_LIMIT, 0).is_none());
        assert!(GameCode::new(0, SECRET_LIMIT).is_none());
    }

    #[test]
    fn a_code_is_shown_in_three_groups_and_read_back() {
        let code = GameCode::new(0x0123_4567 % ROOM_LIMIT, 0x2345_6789 % SECRET_LIMIT).unwrap();
        let shown = code.display();
        assert_eq!(shown.len(), 14);
        assert_eq!(shown.as_bytes()[4], b'-');
        assert_eq!(shown.as_bytes()[9], b'-');
        assert_eq!(GameCode::parse(&shown), Ok(code));
        assert_eq!(&shown.replace('-', "")[..5], code.room().as_str());
    }

    #[test]
    fn typing_is_forgiving_as_crockford_says() {
        let code = GameCode::new(123_456, 987_654_321).unwrap();
        let plain = String::from_utf8(code.symbols().to_vec()).unwrap();
        let spaced = format!(" {} {} - {} ", &plain[..4], &plain[4..8], &plain[8..]);
        assert_eq!(GameCode::parse(&spaced), Ok(code));
        assert_eq!(GameCode::parse(&plain.to_lowercase()), Ok(code));
        // Ones and zeros typed as letters.
        let aliased: String = plain
            .chars()
            .map(|c| match c {
                '1' => 'l',
                '0' => 'O',
                other => other,
            })
            .collect();
        assert_eq!(GameCode::parse(&aliased), Ok(code));
    }

    #[test]
    fn the_designs_example_code_with_its_right_check_symbol() {
        // docs/online-play.md shows 7KQ2-M9XA-3FDR; by Luhn mod 32 its check
        // symbol is 8.
        assert!(GameCode::parse("7KQ2-M9XA-3FD8").is_ok());
        assert_eq!(GameCode::parse("7KQ2-M9XA-3FDR"), Err(CodeError::Mistyped));
    }

    #[test]
    fn wrong_lengths_and_symbols_are_named() {
        assert_eq!(
            GameCode::parse(""),
            Err(CodeError::WrongLength { found: 0 })
        );
        assert_eq!(
            GameCode::parse("7KQ2-M9XA-3FD"),
            Err(CodeError::WrongLength { found: 11 })
        );
        assert_eq!(
            GameCode::parse("7KQ2-M9XA-3FD88"),
            Err(CodeError::WrongLength { found: 13 })
        );
        assert_eq!(
            GameCode::parse("7KQ2-M9UA-3FDR"),
            Err(CodeError::NotASymbol {
                position: 7,
                symbol: 'U'
            })
        );
        assert!(CodeError::Mistyped.to_string().contains("typing mistake"));
    }

    /// Every single wrong symbol (12 positions × the 31 other symbols) is
    /// caught, on many codes.
    #[test]
    fn every_single_wrong_symbol_is_caught() {
        let mut state = 0x9E37_79B9_7F4A_7C15u64;
        let mut next = || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        let mut codes = vec![
            GameCode::new(0, 0).unwrap(),
            GameCode::new(ROOM_LIMIT - 1, SECRET_LIMIT - 1).unwrap(),
        ];
        for _ in 0..200 {
            let n = next();
            codes.push(
                GameCode::new((n >> 32) as u32 % ROOM_LIMIT, n as u32 % SECRET_LIMIT).unwrap(),
            );
        }
        for code in codes {
            let symbols = code.symbols();
            assert_eq!(
                GameCode::parse(std::str::from_utf8(&symbols).unwrap()),
                Ok(code)
            );
            for position in 0..CODE_SYMBOLS {
                for &other in ALPHABET.iter() {
                    if other == symbols[position] {
                        continue;
                    }
                    let mut typo = symbols;
                    typo[position] = other;
                    assert_eq!(
                        GameCode::parse(std::str::from_utf8(&typo).unwrap()),
                        Err(CodeError::Mistyped),
                        "{} with {} at {}",
                        code.display(),
                        char::from(other),
                        position + 1
                    );
                }
            }
        }
    }

    #[test]
    fn most_swapped_neighbours_are_caught_too() {
        // Luhn catches every adjacent swap except of the values 0 and 31
        // (as 09 ↔ 90 in base 10).
        let code = GameCode::new(0x01AB_CDEF % ROOM_LIMIT, 0x1234_5678).unwrap();
        let symbols = code.symbols();
        for i in 0..CODE_SYMBOLS - 1 {
            if symbols[i] == symbols[i + 1] {
                continue;
            }
            let pair = [symbols[i], symbols[i + 1]];
            let mut swapped = symbols;
            swapped.swap(i, i + 1);
            let result = GameCode::parse(std::str::from_utf8(&swapped).unwrap());
            if pair == *b"0Z" || pair == *b"Z0" {
                continue;
            }
            assert_eq!(result, Err(CodeError::Mistyped), "swap at {}", i + 1);
        }
    }

    #[test]
    fn random_codes_differ_and_stay_in_range() {
        let a = GameCode::random().unwrap();
        let b = GameCode::random().unwrap();
        assert_ne!(a, b, "two random 55-bit codes should differ");
        for code in [a, b] {
            assert!(code.room_number() < ROOM_LIMIT);
            assert_eq!(GameCode::parse(&code.display()), Ok(code));
        }
    }

    #[test]
    fn rooms_parse_from_their_symbols() {
        let room = Room::parse("7kq2m").unwrap();
        assert_eq!(room.as_str(), "7KQ2M");
        assert_eq!(room.as_bytes(), b"7KQ2M");
        assert_eq!(room.to_string(), "7KQ2M");
        assert_eq!(format!("{room:?}"), "Room(7KQ2M)");
        assert!(Room::parse("7KQ2").is_none());
        assert!(Room::parse("7KQ2U").is_none());
    }

    /// The fixtures in docs/online-bindings.md, which the window's tests use.
    #[test]
    fn the_bindings_docs_fixture_codes() {
        let doc = include_str!("../../../docs/online-bindings.md");
        let valid = [
            ("0000-0000-0000", 0, 0),
            ("ZZZZ-ZZZZ-ZZZB", ROOM_LIMIT - 1, SECRET_LIMIT - 1),
            ("0000-1000-001W", 1, 1),
            ("03RJ-0XDW-T5HA", 123_456, 987_654_321),
            ("o3rj 0xdw t5ha", 123_456, 987_654_321),
        ];
        for (text, room, secret) in valid {
            assert!(
                doc.contains(&format!("`{text}` | yes")),
                "{text} in the doc"
            );
            assert_eq!(
                GameCode::parse(text),
                Ok(GameCode::new(room, secret).unwrap())
            );
        }
        for text in ["0000-1000-001V", "03RJ-0XDW-T5HB", "03RJ-0XEW-T5HA"] {
            assert!(doc.contains(&format!("`{text}` | no")), "{text} in the doc");
            assert_eq!(GameCode::parse(text), Err(CodeError::Mistyped));
        }
    }

    #[test]
    fn debug_output_never_shows_the_secret() {
        let code = GameCode::new(5, 0x2AAA_AAAA).unwrap();
        let shown = format!("{code:?}");
        let secret = String::from_utf8(code.password().to_vec()).unwrap();
        assert!(!shown.contains(&secret), "{shown}");
        assert!(!shown.contains(&code.display()));
        assert!(shown.contains("00005"));
    }

    proptest! {
        #[test]
        fn parse_never_panics(text in ".{0,40}") {
            let _ = GameCode::parse(&text);
            let _ = Room::parse(&text);
        }

        #[test]
        fn every_code_round_trips(room in 0..ROOM_LIMIT, secret in 0..SECRET_LIMIT) {
            let code = GameCode::new(room, secret).unwrap();
            prop_assert_eq!(GameCode::parse(&code.display()), Ok(code));
            let plain = code.display().replace('-', "");
            let room = code.room();
            prop_assert_eq!(room.as_str(), &plain[..5]);
        }
    }
}

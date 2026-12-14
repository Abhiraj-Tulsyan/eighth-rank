//! Keys from the exchange, and key confirmation (docs/online-play.md, §4).
//!
//! - **HKDF-SHA256** (RFC 5869): salt `"8th Rank online 1" ‖ room` (the room's
//!   five ASCII symbols), input the 32-byte SPAKE2 key. Each key is a 32-byte
//!   expansion under its own label: `confirm creator`, `confirm joiner`, and
//!   per game `game <n> creator to joiner` / `game <n> joiner to creator`
//!   (`n` in decimal, from 1; a rematch is the next game, with new keys).
//! - **The game's id**, the same on both computers and never sent: 16 bytes
//!   expanded under `game <n> id`, in lowercase hex. Each app's Games row of
//!   the game is found by it (docs/database.md, schema 6).
//! - **Key confirmation**, as RFC 9382 does it: each side sends
//!   HMAC-SHA256(its confirmation key, transcript); the transcript is
//!   `"8th Rank online 1" ‖ protocol version ‖ room ‖ creator's SPAKE2 message ‖
//!   joiner's SPAKE2 message`. The joiner sends first; the creator checks it and
//!   only then sends its own. A wrong code is found here, never by decryption.

use hkdf::Hkdf;
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;

use super::code::Room;
use super::{PROTOCOL_VERSION, Role};

/// The start of the HKDF salt and of the confirmation transcript.
pub const LABEL: &[u8] = b"8th Rank online 1";
/// Length of every derived key and of a confirmation MAC.
pub const KEY_LEN: usize = 32;
pub const MAC_LEN: usize = 32;

/// Everything derived from one exchange in one room. Kept (with the room) so
/// a rematch can derive its game's keys.
#[derive(Clone)]
pub struct RoomKeys {
    hkdf: Hkdf<Sha256>,
}

impl RoomKeys {
    /// From the exchange's shared key and the room.
    pub fn derive(shared: &[u8; 32], room: &Room) -> RoomKeys {
        let mut salt = LABEL.to_vec();
        salt.extend_from_slice(room.as_bytes());
        RoomKeys {
            hkdf: Hkdf::<Sha256>::new(Some(&salt), shared),
        }
    }

    fn expand(&self, label: &[u8]) -> [u8; KEY_LEN] {
        let mut out = [0u8; KEY_LEN];
        // 32 bytes is far below HKDF-SHA256's limit of 255 × 32.
        self.hkdf
            .expand(label, &mut out)
            .expect("32 bytes is a valid HKDF-SHA256 length");
        out
    }

    /// The key `role` confirms with.
    pub fn confirm_key(&self, role: Role) -> [u8; KEY_LEN] {
        self.expand(confirm_label(role).as_bytes())
    }

    /// The key frames from `from` are sealed with in game `game`.
    pub fn game_key(&self, game: u32, from: Role) -> [u8; KEY_LEN] {
        self.expand(game_label(game, from).as_bytes())
    }

    /// The SFrame base key of `from`'s audio in call `call`
    /// (docs/voice-channel-plan.md, §4.3). A new call has a new id, so a new
    /// key: SFrame's counter never repeats under one key.
    pub fn voice_key(&self, call: &[u8; 16], from: Role) -> [u8; KEY_LEN] {
        self.expand(voice_label(call, from).as_bytes())
    }

    /// Game `game`'s own id: the same for both seats (only the room and the
    /// shared secret go in, never a role), another for every game, a rematch
    /// included; it tells nothing about any key.
    pub fn online_game_id(&self, game: u32) -> String {
        self.expand(game_id_label(game).as_bytes())[..16]
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }
}

impl std::fmt::Debug for RoomKeys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RoomKeys(..)")
    }
}

pub fn confirm_label(role: Role) -> String {
    format!("confirm {}", role.word())
}

pub fn game_label(game: u32, from: Role) -> String {
    format!("game {game} {} to {}", from.word(), from.other().word())
}

pub fn game_id_label(game: u32) -> String {
    format!("game {game} id")
}

pub fn voice_label(call: &[u8; 16], from: Role) -> String {
    let hex: String = call.iter().map(|b| format!("{b:02x}")).collect();
    format!("voice {hex} {} to {}", from.word(), from.other().word())
}

/// What the relay knows a call by: base64url of the first 16 bytes of
/// SHA-256("8th Rank voice call 1" ‖ call), 22 characters. The relay never
/// sees the call's id (docs/online-relay-protocol.md §11.1).
pub fn call_tag(call: &[u8; 16]) -> String {
    use base64::Engine as _;
    use sha2::Digest as _;
    let mut h = Sha256::new();
    h.update(b"8th Rank voice call 1");
    h.update(call);
    let digest = h.finalize();
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&digest[..16])
}

/// The confirmation transcript: label, protocol version, room, both messages.
pub fn transcript(room: &Room, creator_message: &[u8], joiner_message: &[u8]) -> Vec<u8> {
    let mut t = LABEL.to_vec();
    t.push(PROTOCOL_VERSION);
    t.extend_from_slice(room.as_bytes());
    t.extend_from_slice(creator_message);
    t.extend_from_slice(joiner_message);
    t
}

/// HMAC-SHA256(key, transcript).
pub fn confirmation(key: &[u8; KEY_LEN], transcript: &[u8]) -> [u8; MAC_LEN] {
    let mut mac =
        <Hmac<Sha256> as KeyInit>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(transcript);
    mac.finalize().into_bytes().into()
}

/// Checks a confirmation in constant time.
pub fn confirmation_ok(key: &[u8; KEY_LEN], transcript: &[u8], received: &[u8]) -> bool {
    let mut mac =
        <Hmac<Sha256> as KeyInit>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(transcript);
    mac.verify_slice(received).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unhex(s: &str) -> Vec<u8> {
        hex::decode(s.split_whitespace().collect::<String>()).unwrap()
    }

    /// RFC 5869, Appendix A: the three SHA-256 test cases, through the same
    /// `hkdf` crate and calls the keys use.
    #[test]
    fn hkdf_sha256_matches_rfc_5869() {
        let cases = [
            (
                "0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b",
                "000102030405060708090a0b0c",
                "f0f1f2f3f4f5f6f7f8f9",
                "077709362c2e32df0ddc3f0dc47bba63 90b6c73bb50f9c3122ec844ad7c2b3e5",
                "3cb25f25faacd57a90434f64d0362f2a 2d2d0a90cf1a5a4c5db02d56ecc4c5bf 34007208d5b887185865",
            ),
            (
                "000102030405060708090a0b0c0d0e0f 101112131415161718191a1b1c1d1e1f 202122232425262728292a2b2c2d2e2f 303132333435363738393a3b3c3d3e3f 404142434445464748494a4b4c4d4e4f",
                "606162636465666768696a6b6c6d6e6f 707172737475767778797a7b7c7d7e7f 808182838485868788898a8b8c8d8e8f 909192939495969798999a9b9c9d9e9f a0a1a2a3a4a5a6a7a8a9aaabacadaeaf",
                "b0b1b2b3b4b5b6b7b8b9babbbcbdbebf c0c1c2c3c4c5c6c7c8c9cacbcccdcecf d0d1d2d3d4d5d6d7d8d9dadbdcdddedf e0e1e2e3e4e5e6e7e8e9eaebecedeeef f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff",
                "06a6b88c5853361a06104c9ceb35b45c ef760014904671014a193f40c15fc244",
                "b11e398dc80327a1c8e7f78c596a4934 4f012eda2d4efad8a050cc4c19afa97c 59045a99cac7827271cb41c65e590e09 da3275600c2f09b8367793a9aca3db71 cc30c58179ec3e87c14c01d5c1f3434f 1d87",
            ),
            (
                "0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b",
                "",
                "",
                "19ef24a32c717b167f33a91d6f648bdf 96596776afdb6377ac434c1c293ccb04",
                "8da4e775a563c18f715f802a063c5a31 b8a11f5c5ee1879ec3454e5f3c738d2d 9d201395faa4b61a96c8",
            ),
        ];
        for (ikm, salt, info, prk, okm) in cases {
            let (ikm, salt, info, prk, okm) =
                (unhex(ikm), unhex(salt), unhex(info), unhex(prk), unhex(okm));
            let (got_prk, hkdf) = Hkdf::<Sha256>::extract(Some(&salt), &ikm);
            assert_eq!(got_prk.as_slice(), prk.as_slice());
            let mut got = vec![0u8; okm.len()];
            hkdf.expand(&info, &mut got).unwrap();
            assert_eq!(got, okm);
        }
    }

    /// RFC 4231 test case 2 (HMAC-SHA256, key "Jefe").
    #[test]
    fn hmac_sha256_matches_rfc_4231() {
        let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(b"Jefe").unwrap();
        mac.update(b"what do ya want for nothing?");
        assert_eq!(
            mac.finalize().into_bytes().as_slice(),
            unhex("5bdcc146bf60754e6a042426089575c7 5a003f089d2739839dec58b964ec3843")
        );
    }

    fn keys() -> RoomKeys {
        RoomKeys::derive(&[7u8; 32], &Room::parse("7KQ2M").unwrap())
    }

    #[test]
    fn labels_are_the_designs() {
        assert_eq!(confirm_label(Role::Creator), "confirm creator");
        assert_eq!(confirm_label(Role::Joiner), "confirm joiner");
        assert_eq!(game_label(1, Role::Creator), "game 1 creator to joiner");
        assert_eq!(game_label(12, Role::Joiner), "game 12 joiner to creator");
    }

    #[test]
    fn keys_are_hkdf_expansions_under_their_labels() {
        // Derived by hand with the RFC's two steps: extract with the salt,
        // then expand under the label.
        let room = Room::parse("7KQ2M").unwrap();
        let mut salt = b"8th Rank online 1".to_vec();
        salt.extend_from_slice(b"7KQ2M");
        let hk = Hkdf::<Sha256>::new(Some(&salt), &[7u8; 32]);
        let mut want = [0u8; 32];
        hk.expand(b"game 3 joiner to creator", &mut want).unwrap();
        assert_eq!(
            RoomKeys::derive(&[7u8; 32], &room).game_key(3, Role::Joiner),
            want
        );
        hk.expand(b"confirm creator", &mut want).unwrap();
        assert_eq!(keys().confirm_key(Role::Creator), want);
    }

    #[test]
    fn a_calls_keys_are_hkdf_expansions_under_the_voice_label() {
        let call: [u8; 16] = core::array::from_fn(|i| i as u8);
        assert_eq!(
            voice_label(&call, Role::Creator),
            "voice 000102030405060708090a0b0c0d0e0f creator to joiner"
        );
        assert_eq!(
            voice_label(&call, Role::Joiner),
            "voice 000102030405060708090a0b0c0d0e0f joiner to creator"
        );
        let mut salt = b"8th Rank online 1".to_vec();
        salt.extend_from_slice(b"7KQ2M");
        let hk = Hkdf::<Sha256>::new(Some(&salt), &[7u8; 32]);
        let mut want = [0u8; 32];
        hk.expand(
            b"voice 000102030405060708090a0b0c0d0e0f joiner to creator",
            &mut want,
        )
        .unwrap();
        assert_eq!(keys().voice_key(&call, Role::Joiner), want);
        // Each direction and each call has its own key, and none is a game's.
        let k = keys();
        let other: [u8; 16] = [9; 16];
        let all = [
            k.voice_key(&call, Role::Creator),
            k.voice_key(&call, Role::Joiner),
            k.voice_key(&other, Role::Creator),
            k.game_key(1, Role::Creator),
        ];
        for (i, a) in all.iter().enumerate() {
            for b in &all[i + 1..] {
                assert_ne!(a, b);
            }
        }
    }

    #[test]
    fn a_calls_tag_is_the_start_of_its_hash_in_base64url() {
        use base64::Engine as _;
        use sha2::Digest as _;
        let call = [0xA5u8; 16];
        let mut input = b"8th Rank voice call 1".to_vec();
        input.extend_from_slice(&call);
        let digest = Sha256::digest(&input);
        let tag = call_tag(&call);
        assert_eq!(
            base64::engine::general_purpose::URL_SAFE_NO_PAD
                .decode(&tag)
                .unwrap(),
            digest[..16].to_vec()
        );
        assert_eq!(tag.len(), 22);
        assert!(
            tag.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        );
        assert_ne!(call_tag(&[0u8; 16]), tag);
    }

    #[test]
    fn every_key_differs_by_label_game_direction_room_and_secret() {
        let k = keys();
        let mut all = vec![k.confirm_key(Role::Creator), k.confirm_key(Role::Joiner)];
        for game in 1..=4 {
            all.push(k.game_key(game, Role::Creator));
            all.push(k.game_key(game, Role::Joiner));
        }
        all.push(
            RoomKeys::derive(&[7u8; 32], &Room::parse("7KQ2N").unwrap()).game_key(1, Role::Creator),
        );
        all.push(
            RoomKeys::derive(&[8u8; 32], &Room::parse("7KQ2M").unwrap()).game_key(1, Role::Creator),
        );
        for (i, a) in all.iter().enumerate() {
            for b in &all[i + 1..] {
                assert_ne!(a, b);
            }
        }
    }

    #[test]
    fn a_games_id_is_16_bytes_of_the_hkdf_expansion_under_its_label_in_hex() {
        assert_eq!(game_id_label(1), "game 1 id");
        assert_eq!(game_id_label(12), "game 12 id");
        let mut salt = b"8th Rank online 1".to_vec();
        salt.extend_from_slice(b"7KQ2M");
        let hk = Hkdf::<Sha256>::new(Some(&salt), &[7u8; 32]);
        let mut want = [0u8; 16];
        hk.expand(b"game 3 id", &mut want).unwrap();
        let id = keys().online_game_id(3);
        assert_eq!(unhex(&id), want.to_vec());
        assert_eq!(id.len(), 32);
        assert!(crate::db::games::is_online_game_id(&id), "{id}");
    }

    #[test]
    fn a_games_id_is_the_same_for_both_seats_and_another_for_every_game_room_and_secret() {
        // Each seat derives its keys on its own computer from the same secret
        // and room: the id is the same (no role goes into it).
        let room = Room::parse("7KQ2M").unwrap();
        let creator = RoomKeys::derive(&[7u8; 32], &room);
        let joiner = RoomKeys::derive(&[7u8; 32], &room);
        for game in [1, 2, 9, u32::MAX] {
            assert_eq!(creator.online_game_id(game), joiner.online_game_id(game));
        }
        let mut ids = vec![];
        for game in 1..=50 {
            ids.push(creator.online_game_id(game));
        }
        ids.push(RoomKeys::derive(&[7u8; 32], &Room::parse("7KQ2N").unwrap()).online_game_id(1));
        ids.push(RoomKeys::derive(&[8u8; 32], &room).online_game_id(1));
        let distinct: std::collections::HashSet<_> = ids.iter().collect();
        assert_eq!(
            distinct.len(),
            ids.len(),
            "every game, room and secret its own id"
        );
        // Not a piece of any key either.
        for game in 1..=3 {
            let id = unhex(&creator.online_game_id(game));
            for key in [
                creator.game_key(game, Role::Creator),
                creator.game_key(game, Role::Joiner),
                creator.confirm_key(Role::Creator),
                creator.confirm_key(Role::Joiner),
            ] {
                assert!(!key.windows(16).any(|w| w == id.as_slice()));
            }
        }
    }

    #[test]
    fn the_transcript_binds_version_room_and_both_messages_in_order() {
        let room = Room::parse("7KQ2M").unwrap();
        let t = transcript(&room, &[1; 33], &[2; 33]);
        let mut want = b"8th Rank online 1".to_vec();
        // The protocol version (2: boards in every move and sync).
        want.push(2);
        want.extend_from_slice(b"7KQ2M");
        want.extend([1; 33]);
        want.extend([2; 33]);
        assert_eq!(t, want);
        assert_ne!(t, transcript(&room, &[2; 33], &[1; 33]));
    }

    #[test]
    fn a_confirmation_checks_only_with_its_key_and_transcript() {
        let k = keys();
        let room = Room::parse("7KQ2M").unwrap();
        let t = transcript(&room, &[1; 33], &[2; 33]);
        let key = k.confirm_key(Role::Joiner);
        let mac = confirmation(&key, &t);
        assert!(confirmation_ok(&key, &t, &mac));
        assert!(!confirmation_ok(&k.confirm_key(Role::Creator), &t, &mac));
        assert!(!confirmation_ok(
            &key,
            &transcript(&room, &[1; 33], &[3; 33]),
            &mac
        ));
        for i in 0..MAC_LEN {
            let mut bad = mac;
            bad[i] ^= 1;
            assert!(!confirmation_ok(&key, &t, &bad));
        }
        assert!(!confirmation_ok(&key, &t, &mac[..31]));
        assert!(!confirmation_ok(&key, &t, &[]));
    }

    #[test]
    fn two_apps_with_the_same_code_confirm_each_other() {
        use super::super::pake::{DefaultPake, Pake};
        let room = Room::parse("ABCDE").unwrap();
        let (c, msg_c) = DefaultPake::start(Role::Creator, b"SECRET");
        let (j, msg_j) = DefaultPake::start(Role::Joiner, b"SECRET");
        let kc = RoomKeys::derive(&c.finish(&msg_j).unwrap(), &room);
        let kj = RoomKeys::derive(&j.finish(&msg_c).unwrap(), &room);
        let t = transcript(&room, &msg_c, &msg_j);
        let from_joiner = confirmation(&kj.confirm_key(Role::Joiner), &t);
        assert!(confirmation_ok(
            &kc.confirm_key(Role::Joiner),
            &t,
            &from_joiner
        ));
        let from_creator = confirmation(&kc.confirm_key(Role::Creator), &t);
        assert!(confirmation_ok(
            &kj.confirm_key(Role::Creator),
            &t,
            &from_creator
        ));
        assert_eq!(kc.game_key(1, Role::Creator), kj.game_key(1, Role::Creator));
    }

    #[test]
    fn a_wrong_code_fails_confirmation() {
        use super::super::pake::{DefaultPake, Pake};
        let room = Room::parse("ABCDE").unwrap();
        let (c, msg_c) = DefaultPake::start(Role::Creator, b"SECRET");
        let (j, msg_j) = DefaultPake::start(Role::Joiner, b"SECREX");
        let kc = RoomKeys::derive(&c.finish(&msg_j).unwrap(), &room);
        let kj = RoomKeys::derive(&j.finish(&msg_c).unwrap(), &room);
        let t = transcript(&room, &msg_c, &msg_j);
        let from_joiner = confirmation(&kj.confirm_key(Role::Joiner), &t);
        assert!(!confirmation_ok(
            &kc.confirm_key(Role::Joiner),
            &t,
            &from_joiner
        ));
    }

    #[test]
    fn debug_hides_the_keys() {
        assert_eq!(format!("{:?}", keys()), "RoomKeys(..)");
    }
}

//! Frames on the wire (docs/online-play.md §7; docs/online-relay-protocol.md §3).
//! All integers big-endian.
//!
//! **Handshake frame** (5–64 bytes, forwarded unchanged during a join):
//! version `2`, kind `1`, sender (`0` creator, `1` joiner), the join attempt
//! (`1`–`3`, from `joined` / `peer joining`), then the payload: a step byte
//! (`1` SPAKE2 message, `2` confirmation) and its bytes (33 or 32).
//!
//! **Sealed frame** (exactly 588 bytes):
//!
//! | Bytes | Field |
//! |---|---|
//! | 0 | version `2` |
//! | 1 | kind `2` |
//! | 2 | sender |
//! | 3 | reserved `0` |
//! | 4–7 | game number in the room (`u32`, from 1) |
//! | 8–15 | sequence number (`u64`, per direction and game, from 1; `0` for a `sync`, which is not logged; below 2⁵³) |
//! | 16–39 | nonce (24 random bytes) |
//! | 40–587 | XChaCha20-Poly1305 ciphertext of the 532-byte plaintext, then the 16-byte tag |
//!
//! The associated data is the 40-byte header followed by the room's five
//! symbols, so a frame from another room, game, direction or position does
//! not open. The key is the game's key for the sender's direction (`keys.rs`).
//!
//! **Plaintext** (532 bytes): type, flags, the highest sequence number received
//! in order from the other side (`u64`: every frame acknowledges), the number of
//! moves in the log (`u16`), the first 8 bytes of the log hash, and the
//! 512-byte body (`message.rs`).
//!
//! **Stamped frame** (relay → app, 612 bytes): the frame's receipt (the
//! relay's stamp, `u64` ms, and a 16-byte MAC), then the 588-byte frame.
//! **Resend** (app → relay, 612 bytes): the frame, then its 24-byte receipt.

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};

use super::code::Room;
use super::message::{BODY_LEN, Message, MessageError};
use super::{MAX_SEQ, PROTOCOL_VERSION, Role};

pub const HEADER_LEN: usize = 40;
pub const NONCE_LEN: usize = 24;
pub const TAG_LEN: usize = 16;
pub const PLAINTEXT_LEN: usize = 20 + BODY_LEN;
pub const FRAME_LEN: usize = HEADER_LEN + PLAINTEXT_LEN + TAG_LEN;
pub const STAMP_LEN: usize = 8;
pub const RECEIPT_LEN: usize = 24;
pub const STAMPED_LEN: usize = RECEIPT_LEN + FRAME_LEN;
pub const RESEND_LEN: usize = FRAME_LEN + RECEIPT_LEN;
pub const HANDSHAKE_MIN: usize = 5;
pub const HANDSHAKE_MAX: usize = 64;

pub const KIND_HANDSHAKE: u8 = 1;
pub const KIND_SEALED: u8 = 2;

/// Plaintext flag: "I have frames from you after a gap: send what follows my
/// acknowledgement again now."
pub const FLAG_GAP: u8 = 0x01;
/// Plaintext flag: "answer with a sync now" (after a reconnect).
pub const FLAG_ASK: u8 = 0x02;

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum FrameError {
    #[error("a frame of {0} bytes is neither a handshake nor a sealed frame")]
    WrongSize(usize),
    #[error("unknown protocol version {0}")]
    Version(u8),
    #[error("unknown frame kind {0}")]
    Kind(u8),
    #[error("unknown sender {0}")]
    Sender(u8),
    #[error("reserved byte is not zero")]
    Reserved,
    #[error("sequence number out of range")]
    Seq,
    #[error("game number out of range")]
    Game,
    #[error("the frame did not open (another key, room, game or direction, or changed)")]
    Open,
    #[error("unknown handshake step {0}")]
    Step(u8),
    #[error("join attempt {0} is not 1 to 3")]
    Attempt(u8),
    #[error("malformed plaintext")]
    Plaintext,
}

fn sender_byte(role: Role) -> u8 {
    match role {
        Role::Creator => 0,
        Role::Joiner => 1,
    }
}

fn sender_from(byte: u8) -> Result<Role, FrameError> {
    match byte {
        0 => Ok(Role::Creator),
        1 => Ok(Role::Joiner),
        other => Err(FrameError::Sender(other)),
    }
}

/// A handshake step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Handshake {
    /// The sender's SPAKE2 message.
    Pake(Vec<u8>),
    /// The sender's key confirmation (HMAC, 32 bytes).
    Confirm(Vec<u8>),
}

pub const STEP_PAKE: u8 = 1;
pub const STEP_CONFIRM: u8 = 2;

/// Writes a handshake frame of join attempt `attempt`.
pub fn handshake(sender: Role, attempt: u8, step: &Handshake) -> Vec<u8> {
    let (code, bytes) = match step {
        Handshake::Pake(b) => (STEP_PAKE, b),
        Handshake::Confirm(b) => (STEP_CONFIRM, b),
    };
    let mut f = vec![
        PROTOCOL_VERSION,
        KIND_HANDSHAKE,
        sender_byte(sender),
        attempt,
        code,
    ];
    f.extend_from_slice(bytes);
    f
}

/// Reads a handshake frame: its sender, join attempt and step.
pub fn read_handshake(frame: &[u8]) -> Result<(Role, u8, Handshake), FrameError> {
    if !(HANDSHAKE_MIN..=HANDSHAKE_MAX).contains(&frame.len()) {
        return Err(FrameError::WrongSize(frame.len()));
    }
    if frame[0] != PROTOCOL_VERSION {
        return Err(FrameError::Version(frame[0]));
    }
    if frame[1] != KIND_HANDSHAKE {
        return Err(FrameError::Kind(frame[1]));
    }
    let attempt = frame[3];
    if !(1..=3).contains(&attempt) {
        return Err(FrameError::Attempt(attempt));
    }
    let sender = sender_from(frame[2])?;
    let bytes = frame[5..].to_vec();
    let step = match frame[4] {
        STEP_PAKE => Handshake::Pake(bytes),
        STEP_CONFIRM => Handshake::Confirm(bytes),
        other => return Err(FrameError::Step(other)),
    };
    Ok((sender, attempt, step))
}

fn check_start(frame: &[u8], kind: u8) -> Result<(), FrameError> {
    if frame[0] != PROTOCOL_VERSION {
        return Err(FrameError::Version(frame[0]));
    }
    if frame[1] != kind {
        return Err(FrameError::Kind(frame[1]));
    }
    if frame[3] != 0 {
        return Err(FrameError::Reserved);
    }
    Ok(())
}

/// A sealed frame's header (readable before opening).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Header {
    pub sender: Role,
    pub game: u32,
    pub seq: u64,
    pub nonce: [u8; NONCE_LEN],
}

impl Header {
    pub fn write(&self) -> [u8; HEADER_LEN] {
        let mut h = [0u8; HEADER_LEN];
        h[0] = PROTOCOL_VERSION;
        h[1] = KIND_SEALED;
        h[2] = sender_byte(self.sender);
        h[4..8].copy_from_slice(&self.game.to_be_bytes());
        h[8..16].copy_from_slice(&self.seq.to_be_bytes());
        h[16..40].copy_from_slice(&self.nonce);
        h
    }

    /// Reads the header of a 588-byte frame.
    pub fn read(frame: &[u8]) -> Result<Header, FrameError> {
        if frame.len() != FRAME_LEN {
            return Err(FrameError::WrongSize(frame.len()));
        }
        check_start(frame, KIND_SEALED)?;
        let sender = sender_from(frame[2])?;
        let game = u32::from_be_bytes([frame[4], frame[5], frame[6], frame[7]]);
        let mut seq = [0u8; 8];
        seq.copy_from_slice(&frame[8..16]);
        let seq = u64::from_be_bytes(seq);
        if seq >= MAX_SEQ {
            return Err(FrameError::Seq);
        }
        if game == 0 {
            return Err(FrameError::Game);
        }
        let mut nonce = [0u8; NONCE_LEN];
        nonce.copy_from_slice(&frame[16..40]);
        Ok(Header {
            sender,
            game,
            seq,
            nonce,
        })
    }
}

/// The opened content of a sealed frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plaintext {
    pub kind: u8,
    pub flags: u8,
    /// Highest sequence number received in order from the other side.
    pub ack: u64,
    /// Moves in the log the hash covers.
    pub plies: u16,
    /// The first 8 bytes of the log hash.
    pub log_hash: [u8; 8],
    pub body: [u8; BODY_LEN],
}

impl Plaintext {
    pub fn new(
        message: &Message,
        flags: u8,
        ack: u64,
        plies: u16,
        log_hash: [u8; 8],
    ) -> Result<Plaintext, MessageError> {
        Ok(Plaintext {
            kind: message.kind(),
            flags,
            ack,
            plies,
            log_hash,
            body: message.encode_body()?,
        })
    }

    pub fn write(&self) -> [u8; PLAINTEXT_LEN] {
        let mut p = [0u8; PLAINTEXT_LEN];
        p[0] = self.kind;
        p[1] = self.flags;
        p[2..10].copy_from_slice(&self.ack.to_be_bytes());
        p[10..12].copy_from_slice(&self.plies.to_be_bytes());
        p[12..20].copy_from_slice(&self.log_hash);
        p[20..].copy_from_slice(&self.body);
        p
    }

    pub fn read(p: &[u8]) -> Result<Plaintext, FrameError> {
        if p.len() != PLAINTEXT_LEN {
            return Err(FrameError::Plaintext);
        }
        let mut ack = [0u8; 8];
        ack.copy_from_slice(&p[2..10]);
        let mut log_hash = [0u8; 8];
        log_hash.copy_from_slice(&p[12..20]);
        let mut body = [0u8; BODY_LEN];
        body.copy_from_slice(&p[20..]);
        Ok(Plaintext {
            kind: p[0],
            flags: p[1],
            ack: u64::from_be_bytes(ack),
            plies: u16::from_be_bytes([p[10], p[11]]),
            log_hash,
            body,
        })
    }

    /// The message it carries.
    pub fn message(&self) -> Result<Message, MessageError> {
        Message::decode(self.kind, &self.body)
    }
}

fn aad(header: &[u8; HEADER_LEN], room: &Room) -> Vec<u8> {
    let mut a = header.to_vec();
    a.extend_from_slice(room.as_bytes());
    a
}

/// Seals a frame with a given nonce (tests, and [`seal`]).
pub fn seal_with_nonce(
    key: &[u8; 32],
    room: &Room,
    header: Header,
    plaintext: &Plaintext,
) -> [u8; FRAME_LEN] {
    let h = header.write();
    let cipher = XChaCha20Poly1305::new(&(*key).into());
    let nonce = XNonce::from(header.nonce);
    let sealed = cipher
        .encrypt(
            &nonce,
            Payload {
                msg: &plaintext.write(),
                aad: &aad(&h, room),
            },
        )
        .expect("a 532-byte plaintext always seals");
    let mut f = [0u8; FRAME_LEN];
    f[..HEADER_LEN].copy_from_slice(&h);
    f[HEADER_LEN..].copy_from_slice(&sealed);
    f
}

/// A fresh random nonce from the operating system: never reused, even by an
/// app that crashed and restarted.
pub fn random_nonce() -> [u8; NONCE_LEN] {
    let mut n = [0u8; NONCE_LEN];
    getrandom::fill(&mut n).expect("the operating system's random numbers");
    n
}

/// Seals a frame with a fresh random nonce.
pub fn seal(
    key: &[u8; 32],
    room: &Room,
    sender: Role,
    game: u32,
    seq: u64,
    plaintext: &Plaintext,
) -> [u8; FRAME_LEN] {
    seal_with_nonce(
        key,
        room,
        Header {
            sender,
            game,
            seq,
            nonce: random_nonce(),
        },
        plaintext,
    )
}

/// Opens a 588-byte frame whose header was read with [`Header::read`].
pub fn open(key: &[u8; 32], room: &Room, frame: &[u8]) -> Result<(Header, Plaintext), FrameError> {
    let header = Header::read(frame)?;
    let mut h = [0u8; HEADER_LEN];
    h.copy_from_slice(&frame[..HEADER_LEN]);
    let cipher = XChaCha20Poly1305::new(&(*key).into());
    let nonce = XNonce::from(header.nonce);
    let plain = cipher
        .decrypt(
            &nonce,
            Payload {
                msg: &frame[HEADER_LEN..],
                aad: &aad(&h, room),
            },
        )
        .map_err(|_| FrameError::Open)?;
    Ok((header, Plaintext::read(&plain)?))
}

/// A frame from the relay: a stamped sealed frame or a handshake frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Incoming {
    Handshake(Role, u8, Handshake),
    Sealed {
        stamp: u64,
        /// The stamp and its MAC: a checkable stamp (a floor for `resume`).
        receipt: [u8; RECEIPT_LEN],
        frame: Vec<u8>,
    },
}

/// Tells the relay's two binary kinds apart by size (contract §3.3).
pub fn read_incoming(bytes: &[u8]) -> Result<Incoming, FrameError> {
    if bytes.len() == STAMPED_LEN {
        let mut receipt = [0u8; RECEIPT_LEN];
        receipt.copy_from_slice(&bytes[..RECEIPT_LEN]);
        let mut stamp = [0u8; 8];
        stamp.copy_from_slice(&bytes[..STAMP_LEN]);
        let frame = bytes[RECEIPT_LEN..].to_vec();
        Header::read(&frame)?;
        return Ok(Incoming::Sealed {
            stamp: u64::from_be_bytes(stamp),
            receipt,
            frame,
        });
    }
    let (role, attempt, step) = read_handshake(bytes)?;
    Ok(Incoming::Handshake(role, attempt, step))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::online::message::OnlineMessage;
    use proptest::prelude::*;

    fn unhex(s: &str) -> Vec<u8> {
        hex::decode(s.split_whitespace().collect::<String>()).unwrap()
    }

    /// draft-irtf-cfrg-xchacha-03, Appendix A.3.1: AEAD_XChaCha20_Poly1305.
    #[test]
    fn xchacha20_poly1305_matches_the_drafts_vector() {
        let plaintext = unhex(
            "4c616469657320616e642047656e746c656d656e206f662074686520636c6173
             73206f66202739393a204966204920636f756c64206f6666657220796f75206f
             6e6c79206f6e652074697020666f7220746865206675747572652c2073756e73
             637265656e20776f756c642062652069742e",
        );
        let aad = unhex("50515253c0c1c2c3c4c5c6c7");
        let key: [u8; 32] =
            unhex("808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f")
                .try_into()
                .unwrap();
        let iv: [u8; 24] = unhex("404142434445464748494a4b4c4d4e4f5051525354555657")
            .try_into()
            .unwrap();
        let mut want = unhex(
            "bd6d179d3e83d43b9576579493c0e939572a1700252bfaccbed2902c21396cbb
             731c7f1b0b4aa6440bf3a82f4eda7e39ae64c6708c54c216cb96b72e1213b452
             2f8c9ba40db5d945b11b69b982c1bb9e3f3fac2bc369488f76b2383565d3fff9
             21f9664c97637da9768812f615c68b13b52e",
        );
        want.extend(unhex("c0875924c1c7987947deafd8780acf49"));
        let cipher = XChaCha20Poly1305::new(&key.into());
        let got = cipher
            .encrypt(
                &XNonce::from(iv),
                Payload {
                    msg: &plaintext,
                    aad: &aad,
                },
            )
            .unwrap();
        assert_eq!(got, want);
        let back = cipher
            .decrypt(
                &XNonce::from(iv),
                Payload {
                    msg: &want,
                    aad: &aad,
                },
            )
            .unwrap();
        assert_eq!(back, plaintext);
        // Any changed byte of ciphertext, tag or associated data is refused.
        for i in 0..want.len() {
            let mut bad = want.clone();
            bad[i] ^= 0x80;
            assert!(
                cipher
                    .decrypt(
                        &XNonce::from(iv),
                        Payload {
                            msg: &bad,
                            aad: &aad
                        }
                    )
                    .is_err()
            );
        }
        let mut bad_aad = aad.clone();
        bad_aad[0] ^= 1;
        assert!(
            cipher
                .decrypt(
                    &XNonce::from(iv),
                    Payload {
                        msg: &want,
                        aad: &bad_aad
                    }
                )
                .is_err()
        );
    }

    fn room() -> Room {
        Room::parse("7KQ2M").unwrap()
    }

    fn plaintext(m: &Message) -> Plaintext {
        Plaintext::new(m, 0, 3, 2, [9; 8]).unwrap()
    }

    fn mv() -> Message {
        Message::Game(OnlineMessage::Move {
            ply: 4,
            uci: "g1f3".into(),
            think_ms: 2500,
            board: crate::online::message::TEST_BOARD.into(),
        })
    }

    #[test]
    fn a_sealed_frame_is_588_bytes_with_the_designs_header() {
        let header = Header {
            sender: Role::Joiner,
            game: 0x0102_0304,
            seq: 0x0A0B_0C0D_0E0F_1011,
            nonce: [0x55; 24],
        };
        let f = seal_with_nonce(&[1; 32], &room(), header, &plaintext(&mv()));
        assert_eq!(f.len(), 588);
        // Protocol 2: every move and sync carries the board's fingerprint.
        assert_eq!(&f[..4], &[2, 2, 1, 0]);
        assert_eq!(&f[4..8], &[1, 2, 3, 4]);
        assert_eq!(&f[8..16], &[0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F, 0x10, 0x11]);
        assert_eq!(&f[16..40], &[0x55; 24]);
        // The rest is ciphertext: the plaintext's bytes do not show.
        let p = plaintext(&mv()).write();
        assert_ne!(&f[40..FRAME_LEN - TAG_LEN], &p[..]);
    }

    #[test]
    fn every_message_seals_to_the_same_size_and_opens_back() {
        let messages = vec![
            Message::Ready,
            mv(),
            Message::Game(OnlineMessage::Resign),
            Message::Sync(crate::online::message::Sync {
                stamps: vec![5; 16],
                ..Default::default()
            }),
        ];
        for m in messages {
            let p = plaintext(&m);
            let f = seal(&[1; 32], &room(), Role::Creator, 2, 7, &p);
            assert_eq!(f.len(), FRAME_LEN);
            let (h, back) = open(&[1; 32], &room(), &f).unwrap();
            assert_eq!(h.sender, Role::Creator);
            assert_eq!((h.game, h.seq), (2, 7));
            assert_eq!(back, p);
            assert_eq!(back.message().unwrap(), m);
        }
    }

    #[test]
    fn the_plaintext_layout_is_the_designs() {
        let p = Plaintext::new(&mv(), FLAG_GAP, 0x0102030405060708, 0x0A0B, [7; 8]).unwrap();
        let w = p.write();
        assert_eq!(w.len(), 532);
        assert_eq!(w[0], 0x10);
        assert_eq!(w[1], FLAG_GAP);
        assert_eq!(&w[2..10], &[1, 2, 3, 4, 5, 6, 7, 8]);
        assert_eq!(&w[10..12], &[0x0A, 0x0B]);
        assert_eq!(&w[12..20], &[7; 8]);
        assert_eq!(Plaintext::read(&w).unwrap(), p);
        assert_eq!(
            Plaintext::read(&w[..w.len() - 1]),
            Err(FrameError::Plaintext)
        );
    }

    #[test]
    fn nonces_are_fresh_every_time() {
        let p = plaintext(&mv());
        let a = seal(&[1; 32], &room(), Role::Creator, 1, 1, &p);
        let b = seal(&[1; 32], &room(), Role::Creator, 1, 1, &p);
        assert_ne!(&a[16..40], &b[16..40]);
        assert_ne!(a, b);
    }

    #[test]
    fn a_frame_from_another_key_room_game_or_direction_does_not_open() {
        let p = plaintext(&mv());
        let f = seal(&[1; 32], &room(), Role::Creator, 1, 5, &p);
        assert_eq!(open(&[2; 32], &room(), &f), Err(FrameError::Open));
        assert_eq!(
            open(&[1; 32], &Room::parse("7KQ2N").unwrap(), &f),
            Err(FrameError::Open)
        );
        // The header is authenticated: moving the frame to another game,
        // position or direction breaks it.
        for (at, value) in [(2usize, 1u8), (7, 2), (15, 6)] {
            let mut moved = f;
            moved[at] = value;
            assert_eq!(
                open(&[1; 32], &room(), &moved),
                Err(FrameError::Open),
                "byte {at}"
            );
        }
    }

    #[test]
    fn header_checks_name_what_is_wrong() {
        let p = plaintext(&mv());
        let f = seal(&[1; 32], &room(), Role::Creator, 1, 5, &p);
        let with = |at: usize, v: u8| {
            let mut g = f;
            g[at] = v;
            Header::read(&g)
        };
        assert_eq!(with(0, 1), Err(FrameError::Version(1)));
        assert_eq!(with(0, 3), Err(FrameError::Version(3)));
        assert_eq!(with(1, 1), Err(FrameError::Kind(1)));
        assert_eq!(with(2, 2), Err(FrameError::Sender(2)));
        assert_eq!(with(3, 1), Err(FrameError::Reserved));
        assert_eq!(
            Header::read(&f[..f.len() - 1]),
            Err(FrameError::WrongSize(587))
        );
        let mut big_seq = f;
        big_seq[8] = 0x00;
        big_seq[9] = 0x20; // 2^53
        big_seq[10..16].copy_from_slice(&[0; 6]);
        assert_eq!(Header::read(&big_seq), Err(FrameError::Seq));
        let mut game0 = f;
        game0[4..8].copy_from_slice(&[0; 4]);
        assert_eq!(Header::read(&game0), Err(FrameError::Game));
    }

    #[test]
    fn handshake_frames_round_trip_within_64_bytes() {
        let pake = Handshake::Pake(vec![b'A'; 33]);
        let f = handshake(Role::Creator, 2, &pake);
        assert_eq!(f.len(), 38);
        // Byte 3 is the join attempt (contract §3.1, item 16).
        assert_eq!(&f[..5], &[2, 1, 0, 2, 1]);
        assert_eq!(read_handshake(&f).unwrap(), (Role::Creator, 2, pake));
        let confirm = Handshake::Confirm(vec![7; 32]);
        let f = handshake(Role::Joiner, 1, &confirm);
        assert_eq!(f.len(), 37);
        assert_eq!(
            read_handshake(&f).unwrap(),
            (Role::Joiner, 1, confirm.clone())
        );
        assert_eq!(
            read_incoming(&f).unwrap(),
            Incoming::Handshake(Role::Joiner, 1, confirm)
        );
        assert_eq!(read_handshake(&[1, 1, 0, 1]), Err(FrameError::WrongSize(4)));
        assert_eq!(read_handshake(&[1; 65]), Err(FrameError::WrongSize(65)));
        assert_eq!(
            read_handshake(&[2, 1, 0, 1, 9, 1]),
            Err(FrameError::Step(9))
        );
        assert_eq!(
            read_handshake(&[2, 2, 0, 1, 1, 1]),
            Err(FrameError::Kind(2))
        );
        // A protocol 1 handshake (0.6.0) is not read.
        assert_eq!(
            read_handshake(&[1, 1, 0, 1, 1, 1]),
            Err(FrameError::Version(1))
        );
        assert_eq!(
            read_handshake(&[3, 1, 0, 1, 1, 1]),
            Err(FrameError::Version(3))
        );
        assert_eq!(
            read_handshake(&[2, 1, 3, 1, 1, 1]),
            Err(FrameError::Sender(3))
        );
        assert_eq!(
            read_handshake(&[2, 1, 0, 0, 1, 1]),
            Err(FrameError::Attempt(0))
        );
        assert_eq!(
            read_handshake(&[2, 1, 0, 4, 1, 1]),
            Err(FrameError::Attempt(4))
        );
    }

    #[test]
    fn stamped_frames_carry_their_receipt_first() {
        // Contract §3.3: stamp (8), MAC (16), then the 588-byte frame.
        let p = plaintext(&mv());
        let f = seal(&[1; 32], &room(), Role::Joiner, 1, 2, &p);
        let mut stamped = 1_765_400_012_345u64.to_be_bytes().to_vec();
        stamped.extend([0xAB; 16]);
        stamped.extend_from_slice(&f);
        assert_eq!(stamped.len(), 612);
        let mut receipt = [0xAB; 24];
        receipt[..8].copy_from_slice(&1_765_400_012_345u64.to_be_bytes());
        assert_eq!(
            read_incoming(&stamped).unwrap(),
            Incoming::Sealed {
                stamp: 1_765_400_012_345,
                receipt,
                frame: f.to_vec()
            }
        );
        assert!(read_incoming(&stamped[..304]).is_err(), "the old 304 bytes");
        assert!(read_incoming(&[0u8; 100]).is_err());
        assert!(read_incoming(&[]).is_err());
        let mut bad = stamped.clone();
        bad[24] = 9;
        assert_eq!(read_incoming(&bad), Err(FrameError::Version(9)));
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(300))]

        #[test]
        fn reading_any_bytes_never_panics(bytes in proptest::collection::vec(any::<u8>(), 0..STAMPED_LEN + 32)) {
            let _ = read_incoming(&bytes);
            let _ = Header::read(&bytes);
            let _ = open(&[3; 32], &room(), &bytes);
            let _ = read_handshake(&bytes);
            let _ = Plaintext::read(&bytes);
        }

        #[test]
        fn seal_and_open_round_trip(
            key in any::<[u8; 32]>(),
            game in 1u32..,
            seq in 0u64..MAX_SEQ,
            ack in any::<u64>(),
            plies in any::<u16>(),
            hash in any::<[u8; 8]>(),
            ply in 0u32..65536,
            think in any::<u32>(),
            joiner in any::<bool>(),
        ) {
            let role = if joiner { Role::Joiner } else { Role::Creator };
            let m = Message::Game(OnlineMessage::Move { ply, uci: "e7e8q".into(), think_ms: think, board: crate::online::message::TEST_BOARD.into() });
            let p = Plaintext::new(&m, 0, ack, plies, hash).unwrap();
            let f = seal(&key, &room(), role, game, seq, &p);
            let (h, back) = open(&key, &room(), &f).unwrap();
            prop_assert_eq!((h.sender, h.game, h.seq), (role, game, seq));
            prop_assert_eq!(back.message().unwrap(), m);
        }

        #[test]
        fn any_bit_flip_is_rejected(bit in 0usize..FRAME_LEN * 8, key in any::<[u8; 32]>()) {
            let p = plaintext(&mv());
            let f = seal(&key, &room(), Role::Creator, 3, 11, &p);
            let mut bad = f;
            bad[bit / 8] ^= 1 << (bit % 8);
            prop_assert!(open(&key, &room(), &bad).is_err());
        }
    }
}

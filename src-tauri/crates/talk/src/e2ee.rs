//! SFrame (RFC 9605), `AES_128_GCM_SHA256_128`, one Opus frame per SFrame.
//!
//! The key id is the member (0 or 1), so it fits in the config byte. Each call
//! has fresh base keys (the owner derives them from a fresh call id), so the
//! frame counter, which starts at 0, never repeats under a key.

use sframe::CipherSuite;
use sframe::frame::{EncryptedFrameView, MediaFrameView, MonotonicCounter};
use sframe::key::{DecryptionKey, EncryptionKey};

pub const SUITE: CipherSuite = CipherSuite::AesGcm128Sha256;

/// Seals our frames.
pub struct Sealer {
    key: EncryptionKey,
    counter: MonotonicCounter,
}

impl Sealer {
    pub fn new(kid: u8, base: &[u8; 32]) -> Sealer {
        Sealer::starting_at(kid, base, 0)
    }

    fn starting_at(kid: u8, base: &[u8; 32], counter: u64) -> Sealer {
        Sealer {
            // Derivation only fails for an unknown suite or an empty key.
            key: EncryptionKey::derive_from(SUITE, u64::from(kid), base)
                .expect("a 32-byte key derives"),
            counter: MonotonicCounter::with_start_value(counter, u64::MAX),
        }
    }

    pub fn seal(&mut self, payload: &[u8]) -> Option<Vec<u8>> {
        let view = MediaFrameView::try_new(&mut self.counter, payload).ok()?;
        Some(view.encrypt(&self.key).ok()?.as_ref().to_vec())
    }
}

/// What became of a frame from the friend.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Opened {
    Frame(Vec<u8>),
    /// Not an SFrame, another key id, a wrong key or modified bytes.
    Bad,
    /// A counter already opened (or too old to tell): the network, or the
    /// SFU, sent it again. Played at most once.
    Replayed,
}

/// How far behind the newest counter a frame may still come (2.5 s of 20 ms
/// frames; the jitter buffer holds at most 200 ms).
const WINDOW: u64 = 128;

/// Opens the friend's frames, each counter at most once.
pub struct Opener {
    key: DecryptionKey,
    /// The highest counter opened, and which of the `WINDOW` below it were
    /// (bit i: highest − i).
    highest: Option<u64>,
    seen: u128,
}

impl Opener {
    pub fn new(kid: u8, base: &[u8; 32]) -> Opener {
        Opener {
            key: DecryptionKey::derive_from(SUITE, u64::from(kid), base)
                .expect("a 32-byte key derives"),
            highest: None,
            seen: 0,
        }
    }

    fn replayed(&self, ctr: u64) -> bool {
        match self.highest {
            Some(h) if ctr <= h => {
                let d = h - ctr;
                d >= WINDOW || (self.seen >> d) & 1 == 1
            }
            _ => false,
        }
    }

    fn mark(&mut self, ctr: u64) {
        match self.highest {
            Some(h) if ctr <= h => self.seen |= 1 << (h - ctr),
            Some(h) => {
                let shift = ctr - h;
                self.seen = if shift >= WINDOW {
                    0
                } else {
                    self.seen << shift
                };
                self.seen |= 1;
                self.highest = Some(ctr);
            }
            None => {
                self.highest = Some(ctr);
                self.seen = 1;
            }
        }
    }

    /// The frame's payload; a frame that does not open, or opened before, is
    /// never played. Only an authentic frame counts as a replay or moves the
    /// window.
    pub fn open(&mut self, data: &[u8]) -> Opened {
        let Ok(view) = EncryptedFrameView::try_new(data) else {
            return Opened::Bad;
        };
        let ctr = view.header().counter();
        let Ok(frame) = view.decrypt(&self.key) else {
            return Opened::Bad;
        };
        if self.replayed(ctr) {
            return Opened::Replayed;
        }
        self.mark(ctr);
        Opened::Frame(frame.payload().to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unhex(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    /// RFC 9605, Appendix C.5 (cipher suite 0x0004, AES_128_GCM_SHA256_128):
    /// the published ciphertext through the same crate, suite and calls.
    #[test]
    fn rfc_9605_vector_for_aes_128_gcm_sha256_128() {
        let base = unhex("000102030405060708090a0b0c0d0e0f");
        let metadata = unhex("4945544620534672616d65205747");
        let pt = unhex("64726166742d696574662d736672616d652d656e63");
        let ct = unhex(
            "9901234567b7412c2513a1b66dbb48841bbaf17f598751176ad847681a69c6d0b091c07018ce4adb34eb",
        );
        let key = EncryptionKey::derive_from(SUITE, 291u64, &base).unwrap();
        let mut counter = MonotonicCounter::with_start_value(17767, u64::MAX);
        let frame = MediaFrameView::try_with_meta_data(&mut counter, &pt, &metadata).unwrap();
        // The crate lays a frame out as metadata, then the SFrame (header and
        // ciphertext with its tag): the SFrame is the RFC's `ct`, byte for byte.
        let sealed = frame.encrypt(&key).unwrap();
        assert_eq!(sealed.as_ref(), [&metadata[..], &ct[..]].concat());
        let dkey = DecryptionKey::derive_from(SUITE, 291u64, &base).unwrap();
        let view = EncryptedFrameView::try_with_meta_data(&ct, &metadata).unwrap();
        assert_eq!(view.header().key_id(), 291);
        assert_eq!(view.header().counter(), 17767);
        assert_eq!(view.decrypt(&dkey).unwrap().payload(), &pt[..]);
    }

    /// RFC 9605, Appendix C.1: the header for key id 0 and 1 and counters at
    /// the byte boundaries (the published encodings).
    #[test]
    fn headers_match_rfc_9605() {
        let base = [5u8; 32];
        for (kid, ctr, encoded) in [
            (0, 0, "00"),
            (0, 255, "08ff"),
            (0, 256, "090100"),
            (0, 65535, "09ffff"),
            (0, 65536, "0a010000"),
            (1, 0, "10"),
            (1, 255, "18ff"),
            (1, 256, "190100"),
            (1, 65536, "1a010000"),
        ] {
            let mut s = Sealer::starting_at(kid, &base, ctr);
            let sealed = s.seal(b"opus").unwrap();
            let header = unhex(encoded);
            assert_eq!(&sealed[..header.len()], &header[..], "kid {kid} ctr {ctr}");
            // Header, 4 payload bytes, 16-byte tag.
            assert_eq!(sealed.len(), header.len() + 4 + 16);
            assert_eq!(
                Opener::new(kid, &base).open(&sealed),
                Opened::Frame(b"opus".to_vec())
            );
        }
    }

    fn frame(b: &[u8]) -> Opened {
        Opened::Frame(b.to_vec())
    }

    #[test]
    fn a_wrong_key_another_member_or_a_flipped_bit_never_opens() {
        let (k, other) = ([7u8; 32], [8u8; 32]);
        let mut s = Sealer::new(0, &k);
        let sealed = s.seal(b"opus frame").unwrap();
        assert_eq!(Opener::new(0, &k).open(&sealed), frame(b"opus frame"));
        assert_eq!(Opener::new(0, &other).open(&sealed), Opened::Bad);
        assert_eq!(Opener::new(1, &k).open(&sealed), Opened::Bad);
        for i in 0..sealed.len() {
            let mut bad = sealed.clone();
            bad[i] ^= 0x01;
            assert_eq!(Opener::new(0, &k).open(&bad), Opened::Bad, "byte {i}");
        }
        assert_eq!(Opener::new(0, &k).open(&[]), Opened::Bad);
        // Counters rise: the same payload never seals the same twice.
        assert_ne!(s.seal(b"opus frame").unwrap(), sealed);
    }

    /// Both members derive the same two keys (each sends under its own and
    /// opens the other's), so each opens what the other seals; keys of
    /// another call (another call id, so other base keys) open nothing.
    #[test]
    fn both_sides_open_each_other_and_another_calls_keys_open_nothing() {
        // As the app derives them: one base key per direction, per call.
        let key = |call: u8, from: u8| -> [u8; 32] {
            let mut k = [0u8; 32];
            k[0] = call;
            k[1] = from;
            k
        };
        let (call, other_call) = (1, 2);
        let mut creator = Sealer::new(0, &key(call, 0));
        let mut joiner = Sealer::new(1, &key(call, 1));
        let mut at_joiner = Opener::new(0, &key(call, 0));
        let mut at_creator = Opener::new(1, &key(call, 1));
        for i in 0..20u8 {
            assert_eq!(
                at_joiner.open(&creator.seal(&[i; 30]).unwrap()),
                frame(&[i; 30])
            );
            assert_eq!(
                at_creator.open(&joiner.seal(&[i; 31]).unwrap()),
                frame(&[i; 31])
            );
        }
        let mut stranger = Opener::new(0, &key(other_call, 0));
        assert_eq!(stranger.open(&creator.seal(b"x").unwrap()), Opened::Bad);
        // A frame sealed under another call's key never opens here.
        let mut old = Sealer::new(0, &key(other_call, 0));
        assert_eq!(at_joiner.open(&old.seal(b"x").unwrap()), Opened::Bad);
    }

    /// A frame sent again (the same counter) opens once; frames out of order
    /// within the window open once each; one far too old is refused; a
    /// forged frame does not move the window.
    #[test]
    fn each_counter_opens_at_most_once() {
        let k = [9u8; 32];
        let mut s = Sealer::new(1, &k);
        let mut o = Opener::new(1, &k);
        let frames: Vec<Vec<u8>> = (0..300u32)
            .map(|i| s.seal(&i.to_be_bytes()).unwrap())
            .collect();
        assert_eq!(o.open(&frames[5]), frame(&5u32.to_be_bytes()));
        assert_eq!(o.open(&frames[5]), Opened::Replayed);
        assert_eq!(
            o.open(&frames[3]),
            frame(&3u32.to_be_bytes()),
            "late but new"
        );
        assert_eq!(o.open(&frames[3]), Opened::Replayed);
        assert_eq!(o.open(&frames[4]), frame(&4u32.to_be_bytes()));
        assert_eq!(o.open(&frames[200]), frame(&200u32.to_be_bytes()));
        assert_eq!(
            o.open(&frames[5]),
            Opened::Replayed,
            "far behind: too old to tell"
        );
        assert_eq!(
            o.open(&frames[100]),
            frame(&100u32.to_be_bytes()),
            "within the window"
        );
        assert_eq!(o.open(&frames[100]), Opened::Replayed);
        assert_eq!(o.open(&frames[200]), Opened::Replayed);
        // A forged frame with a high counter: refused, and the window stays.
        let mut forged = frames[299].clone();
        let n = forged.len();
        forged[n - 1] ^= 1;
        assert_eq!(o.open(&forged), Opened::Bad);
        assert_eq!(o.open(&frames[150]), frame(&150u32.to_be_bytes()));
        assert_eq!(o.open(&frames[299]), frame(&299u32.to_be_bytes()));
    }
}

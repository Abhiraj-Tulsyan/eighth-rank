//! The key exchange behind our own interface (docs/online-play.md, §4).
//!
//! [`Pake`] is all the rest of online play knows of the password-authenticated
//! key exchange. Today it is SPAKE2 from RustCrypto's `spake2` crate
//! ([`Spake2Pake`], Ed25519 group); CPace (`pake-cpace`) is the fallback the
//! owner chose, and switching is a change to this file only.
//!
//! What to know about `spake2` 0.4.0 (docs/online-play.md, §4): it follows the
//! older SPAKE2 draft (compatible with python-spake2 and magic-wormhole), not
//! RFC 9382 byte for byte; it was never independently audited and is probably
//! not constant-time (our passwords are random and used once); and it leaves
//! key confirmation to the application, which `keys.rs` adds as RFC 9382 does.

use spake2::{Ed25519Group, Identity, Password, Spake2};

use super::Role;

/// The creator's identity in the exchange (SPAKE2 side A).
pub const ID_CREATOR: &[u8] = b"8th Rank online 1 creator";
/// The joiner's identity in the exchange (SPAKE2 side B).
pub const ID_JOINER: &[u8] = b"8th Rank online 1 joiner";
/// Length of each side's message (a side byte and a 32-byte point).
pub const MESSAGE_LEN: usize = 33;
/// Length of the shared key.
pub const KEY_LEN: usize = 32;

/// Why an exchange could not finish. Either way the code is spent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum PakeError {
    #[error("the other side's key exchange message has the wrong length")]
    WrongLength,
    #[error("the other side's key exchange message is not from the other role")]
    WrongSide,
    #[error("the other side's key exchange message is not a valid point")]
    Corrupt,
}

/// A password-authenticated key exchange: each side starts with the password
/// and its role, sends its message, and finishes with the other side's. Both
/// get the same key if (and only if) they used the same password; whether they
/// did is found out by key confirmation (`keys.rs`), not here.
pub trait Pake: Sized + Send {
    /// Starts the exchange; returns the state and the message to send.
    fn start(role: Role, password: &[u8]) -> (Self, Vec<u8>);
    /// Finishes with the other side's message.
    fn finish(self, peer_message: &[u8]) -> Result<[u8; KEY_LEN], PakeError>;
}

/// SPAKE2 over Ed25519 (`spake2` 0.4.0): the creator is side A, the joiner B.
pub struct Spake2Pake(Spake2<Ed25519Group>);

impl Pake for Spake2Pake {
    fn start(role: Role, password: &[u8]) -> (Self, Vec<u8>) {
        let (password, a, b) = (
            Password::new(password),
            Identity::new(ID_CREATOR),
            Identity::new(ID_JOINER),
        );
        let (state, message) = match role {
            Role::Creator => Spake2::<Ed25519Group>::start_a(&password, &a, &b),
            Role::Joiner => Spake2::<Ed25519Group>::start_b(&password, &a, &b),
        };
        (Spake2Pake(state), message)
    }

    fn finish(self, peer_message: &[u8]) -> Result<[u8; KEY_LEN], PakeError> {
        let key = self.0.finish(peer_message).map_err(|e| match e {
            spake2::Error::WrongLength => PakeError::WrongLength,
            spake2::Error::BadSide => PakeError::WrongSide,
            spake2::Error::CorruptMessage => PakeError::Corrupt,
        })?;
        key.try_into().map_err(|_| PakeError::Corrupt)
    }
}

/// The exchange online play uses.
pub type DefaultPake = Spake2Pake;

impl std::fmt::Debug for Spake2Pake {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Spake2Pake(..)")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(password_a: &[u8], password_b: &[u8]) -> ([u8; 32], [u8; 32]) {
        let (a, msg_a) = DefaultPake::start(Role::Creator, password_a);
        let (b, msg_b) = DefaultPake::start(Role::Joiner, password_b);
        assert_eq!(msg_a.len(), MESSAGE_LEN);
        assert_eq!(msg_b.len(), MESSAGE_LEN);
        (a.finish(&msg_b).unwrap(), b.finish(&msg_a).unwrap())
    }

    #[test]
    fn the_same_code_gives_the_same_key() {
        let (a, b) = run(b"M9XA3F", b"M9XA3F");
        assert_eq!(a, b);
        assert_ne!(a, [0u8; 32]);
    }

    #[test]
    fn a_different_code_gives_different_keys() {
        let (a, b) = run(b"M9XA3F", b"M9XA3G");
        assert_ne!(a, b);
    }

    #[test]
    fn each_run_gives_a_new_key() {
        let (a1, _) = run(b"M9XA3F", b"M9XA3F");
        let (a2, _) = run(b"M9XA3F", b"M9XA3F");
        assert_ne!(a1, a2, "fresh random scalars every run");
    }

    #[test]
    fn messages_name_their_side() {
        // spake2 puts 'A' (0x41) or 'B' (0x42) first.
        let (_, msg_a) = DefaultPake::start(Role::Creator, b"x");
        let (_, msg_b) = DefaultPake::start(Role::Joiner, b"x");
        assert_eq!(msg_a[0], b'A');
        assert_eq!(msg_b[0], b'B');
    }

    #[test]
    fn a_message_from_the_same_side_or_of_the_wrong_length_is_refused() {
        let (a, _) = DefaultPake::start(Role::Creator, b"x");
        let (_, other_a) = DefaultPake::start(Role::Creator, b"x");
        assert_eq!(a.finish(&other_a), Err(PakeError::WrongSide));
        let (a, _) = DefaultPake::start(Role::Creator, b"x");
        assert_eq!(a.finish(&[b'B'; 10]), Err(PakeError::WrongLength));
        let (a, _) = DefaultPake::start(Role::Creator, b"x");
        assert_eq!(a.finish(&[]), Err(PakeError::WrongLength));
    }

    #[test]
    fn a_corrupt_point_is_refused() {
        // About half of all 32-byte strings are not the encoding of a point on
        // the curve (no x for that y): such a message is refused, not used.
        let refused = (2u8..40)
            .filter(|&y| {
                let (a, _) = DefaultPake::start(Role::Creator, b"x");
                let mut msg = vec![b'B', y];
                msg.extend([0u8; 31]);
                a.finish(&msg) == Err(PakeError::Corrupt)
            })
            .count();
        assert!(refused > 5, "{refused}");
    }

    #[test]
    fn a_man_in_the_middle_with_one_guess_gets_no_key_in_common() {
        // Mallory sits between creator and joiner and runs a separate exchange
        // with each, using one guessed code. With a wrong guess neither side
        // shares a key with Mallory, so key confirmation fails on both.
        let real = b"M9XA3F";
        let guess = b"000000";
        let (creator, msg_creator) = DefaultPake::start(Role::Creator, real);
        let (joiner, msg_joiner) = DefaultPake::start(Role::Joiner, real);
        let (mallory_as_joiner, m_to_creator) = DefaultPake::start(Role::Joiner, guess);
        let (mallory_as_creator, m_to_joiner) = DefaultPake::start(Role::Creator, guess);
        let creator_key = creator.finish(&m_to_creator).unwrap();
        let joiner_key = joiner.finish(&m_to_joiner).unwrap();
        let mallory_with_creator = mallory_as_joiner.finish(&msg_creator).unwrap();
        let mallory_with_joiner = mallory_as_creator.finish(&msg_joiner).unwrap();
        assert_ne!(creator_key, mallory_with_creator);
        assert_ne!(joiner_key, mallory_with_joiner);
        assert_ne!(creator_key, joiner_key);
    }

    #[test]
    fn identities_are_bound_into_the_key() {
        // The same password with swapped identities gives other keys: a key
        // made for "creator to joiner" is never the key of another pairing.
        let (a, msg_a) = Spake2::<Ed25519Group>::start_a(
            &Password::new(b"pw"),
            &Identity::new(ID_JOINER),
            &Identity::new(ID_CREATOR),
        );
        let (b, msg_b) = DefaultPake::start(Role::Joiner, b"pw");
        let a_key = a.finish(&msg_b).unwrap();
        let b_key = b.finish(&msg_a).unwrap();
        assert_ne!(a_key, b_key.to_vec());
    }

    #[test]
    fn debug_shows_nothing_secret() {
        let (a, _) = DefaultPake::start(Role::Creator, b"secret");
        assert_eq!(format!("{a:?}"), "Spake2Pake(..)");
    }
}

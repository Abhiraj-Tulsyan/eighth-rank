//! Each voice building block, exercised once: Opus compression, SFrame encryption,
//! a str0m WebRTC offer (its DTLS certificate comes from the chosen crypto backend)
//! and the audio-device host (cpal). If this builds and its tests pass on a system,
//! the voice feature's libraries work there.

use hkdf::Hkdf;
use sframe::frame::{EncryptedFrameView, MediaFrameView, MonotonicCounter};
use sframe::key::{DecryptionKey, EncryptionKey};
use sframe::CipherSuite;
use sha2::Sha256;

const SUITE: CipherSuite = CipherSuite::AesGcm128Sha256;

/// 20 ms of a 440 Hz tone at 48 kHz, mono.
pub fn tone() -> Vec<i16> {
    (0..960)
        .map(|i| ((i as f32 * 440.0 * std::f32::consts::TAU / 48_000.0).sin() * 8_000.0) as i16)
        .collect()
}

/// A 32-byte key from a test secret (not a credential).
pub fn key(info: &str) -> [u8; 32] {
    let hk = Hkdf::<Sha256>::new(Some(b"voice build check"), b"test secret, not a key");
    let mut okm = [0u8; 32];
    hk.expand(info.as_bytes(), &mut okm).expect("32 bytes");
    okm
}

/// Compresses `pcm` with Opus (24 kbit/s voice), then decompresses it.
pub fn opus_roundtrip(pcm: &[i16]) -> Result<(Vec<u8>, Vec<i16>), String> {
    let mut enc = opus::Encoder::new(48_000, opus::Channels::Mono, opus::Application::Voip).map_err(|e| e.to_string())?;
    enc.set_bitrate(opus::Bitrate::Bits(24_000)).map_err(|e| e.to_string())?;
    let packet = enc.encode_vec(pcm, 4_000).map_err(|e| e.to_string())?;
    let mut dec = opus::Decoder::new(48_000, opus::Channels::Mono).map_err(|e| e.to_string())?;
    let mut out = vec![0i16; 960];
    let n = dec.decode(&packet, &mut out, false).map_err(|e| e.to_string())?;
    out.truncate(n);
    Ok((packet, out))
}

/// Seals `payload` with SFrame under `seal_key`, then opens it with `open_key`.
pub fn sframe_roundtrip(payload: &[u8], seal_key: &[u8; 32], open_key: &[u8; 32]) -> Result<Vec<u8>, String> {
    let enc_key = EncryptionKey::derive_from(SUITE, 1u64, seal_key).map_err(|e| e.to_string())?;
    let dec_key = DecryptionKey::derive_from(SUITE, 1u64, open_key).map_err(|e| e.to_string())?;
    let mut counter = MonotonicCounter::default();
    let sealed = MediaFrameView::try_new(&mut counter, payload)
        .map_err(|e| e.to_string())?
        .encrypt(&enc_key)
        .map_err(|e| e.to_string())?;
    let bytes = sealed.as_ref().to_vec();
    let view = EncryptedFrameView::try_new(&bytes).map_err(|e| e.to_string())?;
    let opened = view.decrypt(&dec_key).map_err(|e| e.to_string())?;
    Ok(opened.payload().to_vec())
}

/// A WebRTC offer for one sending Opus track, as the voice feature makes for Cloudflare.
pub fn webrtc_offer() -> Result<String, String> {
    use str0m::media::{Direction, MediaKind};
    use str0m::{Candidate, Rtc};
    let mut rtc = Rtc::builder().clear_codecs().enable_opus(true, false).build(std::time::Instant::now());
    let local = "127.0.0.1:50000".parse().map_err(|e: std::net::AddrParseError| e.to_string())?;
    rtc.add_local_candidate(Candidate::host(local, "udp").map_err(|e| e.to_string())?);
    let mut change = rtc.sdp_api();
    change.add_media(MediaKind::Audio, Direction::SendOnly, None, None, None);
    let (offer, _pending) = change.apply().ok_or("no offer")?;
    Ok(offer.to_sdp_string())
}

/// The audio host's name, and how many input and output devices it lists (0 is fine on CI).
pub fn audio_host() -> (String, usize, usize) {
    use cpal::traits::HostTrait;
    let host = cpal::default_host();
    let inputs = host.input_devices().map(|d| d.count()).unwrap_or(0);
    let outputs = host.output_devices().map(|d| d.count()).unwrap_or(0);
    (format!("{:?}", host.id()), inputs, outputs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opus_compresses_20_ms_of_voice_and_decompresses_it() {
        let pcm = tone();
        let (packet, out) = opus_roundtrip(&pcm).expect("opus");
        assert!(packet.len() > 10 && packet.len() < 200, "packet {} bytes", packet.len());
        assert_eq!(out.len(), 960);
        assert!(out.iter().any(|s| s.unsigned_abs() > 1_000), "the tone survives");
    }

    #[test]
    fn sframe_opens_with_the_right_key_and_refuses_a_wrong_one() {
        let (packet, _) = opus_roundtrip(&tone()).expect("opus");
        let a = key("call 1, A to B");
        assert_eq!(sframe_roundtrip(&packet, &a, &a).expect("open"), packet);
        assert!(sframe_roundtrip(&packet, &a, &key("call 2, A to B")).is_err());
    }

    #[test]
    fn str0m_makes_an_opus_offer_with_a_dtls_fingerprint() {
        let sdp = webrtc_offer().expect("offer");
        assert!(sdp.contains("opus/48000"), "{sdp}");
        assert!(sdp.contains("a=fingerprint:sha-256"), "{sdp}");
    }

    #[test]
    fn the_audio_host_answers() {
        let (name, inputs, outputs) = audio_host();
        eprintln!("audio host {name}: {inputs} inputs, {outputs} outputs");
        assert!(!name.is_empty());
    }
}

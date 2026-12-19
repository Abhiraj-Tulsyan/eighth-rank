//! One side of a call without input or output: the caller feeds datagrams,
//! microphone frames, signals and the time, and takes what to send, play,
//! signal and tell (as `online/session.rs` does for the game).
//!
//! One `str0m::Rtc` per channel: the first offer publishes our Opus track
//! (send only); the SFU later offers the friend's track (receive only) on the
//! same peer connection. Each Opus frame is sealed with SFrame before it is
//! written, and opened before the jitter buffer: a frame that does not open
//! is counted and never played.
//!
//! A connection that was up and hears nothing from the server for
//! [`Limits::lost`] (a healthy one answers our ICE checks every second), or
//! that ICE or DTLS gives up on, is `Reconnecting`. It comes back by itself
//! if the server is heard again before [`Core::replace`]; a replacement is a
//! new `Rtc` (new ICE and DTLS) on the address given, with a new publish
//! offer. The SFrame contexts, the encoder and the frame count go on, so no
//! counter is used twice under a key and the friend's buffer sees time go on.

use std::collections::VecDeque;
use std::net::SocketAddr;
use std::time::{Duration, Instant};

use str0m::change::{SdpAnswer, SdpOffer, SdpPendingOffer};
use str0m::media::{Direction, Frequency, MediaKind, MediaTime, Mid, Pt};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, IceConnectionState, Input, Rtc};

use crate::codec::{DTX_MAX, Decoder, Encoder};
use crate::e2ee::{Opened, Opener, Sealer};
use crate::jitter::{Jitter, Play};
use crate::level::Meter;
use crate::{
    ChannelError, ChannelKeys, ChannelState, Event, FRAME, SignalIn, SignalOut, Stats, Who, sdp,
};

const FRAME_TIME: Duration = Duration::from_millis(20);
/// No frame from the friend for this long: their audio is not arriving.
pub const HEARING_GAP: Duration = Duration::from_secs(3);
/// The deadlines of a connection.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// ICE and DTLS must be up this long after the server's answer (the
    /// first connection only: [`ChannelError::CannotConnect`]).
    pub connect: Duration,
    /// Nothing from the server for this long after it was up: the
    /// connection is lost ([`ChannelState::Reconnecting`]).
    pub lost: Duration,
}

/// Our ICE checks on a connection that is up go out this often (str0m's
/// default is 3 s): the server's answers are what tells a live connection
/// from a lost one, so [`Limits::lost`] can be a few seconds.
const ICE_CHECK_EVERY: Duration = Duration::from_secs(1);

/// What a core did, for the simulations' checks (tests only).
#[cfg(test)]
#[derive(Default)]
pub struct Trace {
    /// Our frames as written: (frame index, when, Opus bytes before SFrame).
    pub sent: Vec<(u64, Instant, Vec<u8>)>,
    /// Every 20 ms played: when, what, and the jitter buffer's depth then (frames).
    pub played: Vec<(Instant, Played, u64)>,
}

#[cfg(test)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Played {
    /// The friend's frame for that moment: its RTP time and Opus bytes.
    Packet {
        ts: u64,
        opus: Vec<u8>,
    },
    /// Rebuilt from the next frame's FEC.
    Recover,
    Conceal,
}

/// What the core asks for.
#[derive(Debug, Clone, PartialEq)]
pub enum Output {
    Transmit { to: SocketAddr, data: Vec<u8> },
    Signal(SignalOut),
    Play(Vec<f32>),
    Event(Event),
}

pub struct Core {
    rtc: Rtc,
    local: SocketAddr,
    state: ChannelState,
    /// Our publish offer, until the server answers it.
    pending: Option<SdpPendingOffer>,
    /// An offer from the server that came before the answer to ours.
    early_offer: Option<String>,
    /// The ICE ufrag of the server's session we are on (from its answer):
    /// an offer from another one (the session we replaced) is old news.
    server_ufrag: Option<String>,
    send_mid: Mid,
    send_pt: Option<Pt>,
    recv_mid: Option<Mid>,
    sealer: Sealer,
    opener: Opener,
    encoder: Encoder,
    decoder: Decoder,
    muted: bool,
    /// Off: the friend's voice is still decoded (so it comes back smoothly)
    /// but played as silence (the call is paused).
    listening: bool,
    /// 20 ms frames since we connected (the RTP time of the next one, in frames).
    frame_index: u64,
    jitter: Jitter,
    /// When the next 20 ms is due to play.
    play_at: Option<Instant>,
    me: Meter,
    friend: Meter,
    last_heard: Option<Instant>,
    hearing: bool,
    answered_at: Option<Instant>,
    limits: Limits,
    /// CannotConnect was said (once).
    failed: bool,
    /// It was connected once (a loss after that is Reconnecting, never CannotConnect).
    was_connected: bool,
    /// The last datagram the peer connection took (any: ICE, DTLS, RTP, RTCP).
    last_rx: Option<Instant>,
    /// ICE says the connection is up.
    ice_up: bool,
    /// A replacement was made since the connection was lost (no coming back
    /// by itself then: the old session's tracks are gone).
    replaced: bool,
    stats: Stats,
    rtc_wake: Instant,
    out: VecDeque<Output>,
    #[cfg(test)]
    pub trace: Trace,
}

impl Core {
    /// A channel bound to `local`: its publish offer goes out at once.
    pub fn new(
        me: u8,
        keys: &ChannelKeys,
        local: SocketAddr,
        now: Instant,
        limits: Limits,
    ) -> Result<Core, ChannelError> {
        let internal = |e: String| ChannelError::Internal(e);
        let (rtc, send_mid, offer, pending) = Core::peer(local, now)?;
        let mut core = Core {
            rtc,
            local,
            state: ChannelState::Connecting,
            pending: Some(pending),
            early_offer: None,
            server_ufrag: None,
            send_mid,
            send_pt: None,
            recv_mid: None,
            sealer: Sealer::new(me, &keys.send),
            opener: Opener::new(1 - me.min(1), &keys.receive),
            encoder: Encoder::new().map_err(internal)?,
            decoder: Decoder::new().map_err(internal)?,
            muted: false,
            listening: true,
            frame_index: 0,
            jitter: Jitter::new(),
            play_at: None,
            me: Meter::default(),
            friend: Meter::default(),
            last_heard: None,
            hearing: false,
            answered_at: None,
            limits,
            failed: false,
            was_connected: false,
            last_rx: None,
            ice_up: false,
            replaced: false,
            stats: Stats::default(),
            rtc_wake: now,
            out: VecDeque::new(),
            #[cfg(test)]
            trace: Trace::default(),
        };
        core.out
            .push_back(Output::Event(Event::State(ChannelState::Connecting)));
        core.out.push_back(Output::Signal(SignalOut::Publish {
            offer: sdp::strip_candidates(&offer),
        }));
        core.drain(now);
        Ok(core)
    }

    /// A new peer connection on `local` with our track to publish: the
    /// connection, the track's mid, the offer and what waits for its answer.
    fn peer(
        local: SocketAddr,
        now: Instant,
    ) -> Result<(Rtc, Mid, String, SdpPendingOffer), ChannelError> {
        let internal = |e: String| ChannelError::Internal(e);
        let mut builder = Rtc::builder()
            .clear_codecs()
            .enable_opus(true, false)
            // Every frame at once, in any order: the jitter buffer orders them.
            // str0m's default holds up to 15 frames (300 ms) behind a lost one,
            // up to a second, which the simulations showed as a buffer of 41
            // frames after burst loss.
            .set_reordering_size_audio(0)
            .set_reordering_timeout_audio(None);
        builder.set_max_stun_rto(ICE_CHECK_EVERY);
        // PROBE (#36) only: with PROBE_NO_AWS_LC set, aws-lc never runs on a
        // channel thread: dimpl's pure-Rust provider is the default, and one
        // certificate, made once, serves every connection.
        if std::env::var_os("PROBE_NO_AWS_LC").is_some() {
            static INSTALL: std::sync::Once = std::sync::Once::new();
            INSTALL.call_once(|| {
                dimpl::crypto::CryptoProvider::install_default(dimpl::crypto::rust_crypto::default_provider())
            });
            static CERT: std::sync::OnceLock<str0m::config::DtlsCert> = std::sync::OnceLock::new();
            let cert = CERT
                .get_or_init(|| {
                    str0m::crypto::from_feature_flags()
                        .dtls_provider
                        .generate_certificate()
                        .expect("a certificate")
                })
                .clone();
            builder = builder.set_dtls_cert(cert);
        }
        let mut rtc = builder.build(now);
        // The ICE agent sends its checks from this host candidate; the SDP
        // we send carries no candidate at all (privacy, see sdp.rs).
        let candidate = Candidate::host(local, "udp").map_err(|e| internal(e.to_string()))?;
        rtc.add_local_candidate(candidate);
        let mut change = rtc.sdp_api();
        let send_mid = change.add_media(MediaKind::Audio, Direction::SendOnly, None, None, None);
        let (offer, pending) = change
            .apply()
            .ok_or_else(|| internal("no offer was made".into()))?;
        Ok((rtc, send_mid, offer.to_sdp_string(), pending))
    }

    /// The connection was lost: a new one on `local` (this computer's
    /// address now), with a new publish offer ([`SignalOut::Replace`]) for a
    /// new session. Our sealing and frame count go on; what we were hearing
    /// starts again when the server offers the friend's track anew.
    pub fn replace(&mut self, now: Instant, local: SocketAddr) -> Result<(), ChannelError> {
        if self.state == ChannelState::Closed {
            return Ok(());
        }
        let (rtc, send_mid, offer, pending) = Core::peer(local, now)?;
        self.rtc.disconnect();
        self.rtc = rtc;
        self.local = local;
        self.send_mid = send_mid;
        self.send_pt = None;
        self.recv_mid = None;
        self.pending = Some(pending);
        self.early_offer = None;
        self.server_ufrag = None;
        self.jitter = Jitter::new();
        self.play_at = None;
        self.ice_up = false;
        self.last_rx = None;
        self.answered_at = None;
        self.rtc_wake = now;
        // The friend's first frame on the new connection is said as heard
        // (the owner counted the replacement as not hearing).
        self.hearing = false;
        self.last_heard = None;
        if self.was_connected {
            self.replaced = true;
            self.set_state(ChannelState::Reconnecting);
        }
        self.out.push_back(Output::Signal(SignalOut::Replace {
            offer: sdp::strip_candidates(&offer),
        }));
        self.drain(now);
        Ok(())
    }

    /// Where the connection is.
    #[cfg(test)]
    pub fn state(&self) -> ChannelState {
        self.state
    }
    pub fn poll(&mut self) -> Option<Output> {
        self.out.pop_front()
    }

    pub fn stats(&self) -> Stats {
        Stats {
            delay_ms: (self.jitter.depth() * 20) as u32,
            ..self.stats
        }
    }

    /// When `timeout` should be called next.
    pub fn next_wake(&self) -> Instant {
        let mut at = self.rtc_wake;
        if let Some(p) = self.play_at {
            at = at.min(p);
        }
        if let (Some(a), false, false, ChannelState::Connecting) = (
            self.answered_at,
            self.failed,
            self.was_connected,
            self.state,
        ) {
            at = at.min(a + self.limits.connect);
        }
        if let (Some(r), ChannelState::Connected) = (self.last_rx, self.state) {
            at = at.min(r + self.limits.lost);
        }
        if let (Some(h), true) = (self.last_heard, self.hearing) {
            at = at.min(h + HEARING_GAP);
        }
        at
    }

    pub fn receive(&mut self, now: Instant, source: SocketAddr, data: &[u8]) {
        if self.state == ChannelState::Closed {
            return;
        }
        let Ok(contents) = data.try_into() else {
            return;
        };
        let input = Input::Receive(
            now,
            Receive {
                proto: Protocol::Udp,
                source,
                destination: self.local,
                contents,
            },
        );
        if self.rtc.accepts(&input) {
            // A datagram str0m cannot use is dropped; the call goes on.
            let _ = self.rtc.handle_input(input);
            self.last_rx = Some(now);
            self.drain(now);
            // Lost for a while, then heard again before a replacement: back.
            if self.state == ChannelState::Reconnecting
                && !self.replaced
                && self.ice_up
                && self.rtc.is_connected()
            {
                self.set_state(ChannelState::Connected);
            }
        }
    }

    pub fn timeout(&mut self, now: Instant) {
        if self.state == ChannelState::Closed {
            return;
        }
        if now >= self.rtc_wake {
            let _ = self.rtc.handle_input(Input::Timeout(now));
            self.drain(now);
        }
        while let Some(at) = self.play_at.filter(|&at| at <= now) {
            self.play_at = Some(at + FRAME_TIME);
            self.play_one(at);
        }
        let late =
            |since: Option<Instant>, limit: Duration| since.is_some_and(|s| now >= s + limit);
        if !self.failed
            && !self.was_connected
            && self.state == ChannelState::Connecting
            && late(self.answered_at, self.limits.connect)
        {
            self.failed = true;
            self.event(Event::Error(ChannelError::CannotConnect));
        }
        if self.state == ChannelState::Connected && late(self.last_rx, self.limits.lost) {
            self.lose();
        }
        if self.hearing && late(self.last_heard, HEARING_GAP) {
            self.hearing = false;
            self.event(Event::Hearing { ok: false });
        }
    }

    pub fn signal(&mut self, now: Instant, msg: SignalIn) {
        if self.state == ChannelState::Closed {
            return;
        }
        match msg {
            SignalIn::Answer { sdp } => {
                if self.pending.is_none() {
                    return self.bad("an answer nothing asked for");
                }
                let answer = match SdpAnswer::from_sdp_string(&sdp::fix_candidate_order(&sdp)) {
                    Ok(a) => a,
                    Err(e) => return self.bad(&format!("answer: {e}")),
                };
                let pending = self.pending.take().expect("checked above");
                if let Err(e) = self.rtc.sdp_api().accept_answer(pending, answer) {
                    return self.bad(&format!("answer: {e}"));
                }
                self.answered_at = Some(now);
                self.server_ufrag = sdp::ice_ufrag(&sdp).map(str::to_owned);
                self.drain(now);
                if let Some(offer) = self.early_offer.take() {
                    self.offer(now, &offer);
                }
            }
            SignalIn::Offer { sdp } => {
                if self.pending.is_some() {
                    // The answer to our own offer is still to come.
                    self.early_offer = Some(sdp);
                } else {
                    self.offer(now, &sdp);
                }
            }
        }
    }

    fn offer(&mut self, now: Instant, text: &str) {
        // An offer from the session we replaced (it crossed our replacement
        // on the way): that session is gone, and the server offers the
        // friend's track on the new one.
        if let (Some(ours), Some(theirs)) = (self.server_ufrag.as_deref(), sdp::ice_ufrag(text))
            && ours != theirs
        {
            return;
        }
        let offer = match SdpOffer::from_sdp_string(&sdp::fix_candidate_order(text)) {
            Ok(o) => o,
            Err(e) => return self.bad(&format!("offer: {e}")),
        };
        match self.rtc.sdp_api().accept_offer(offer) {
            Ok(answer) => {
                self.out.push_back(Output::Signal(SignalOut::Answer {
                    sdp: sdp::strip_candidates(&answer.to_sdp_string()),
                }));
                self.drain(now);
            }
            Err(e) => self.bad(&format!("offer: {e}")),
        }
    }

    /// The connection that was up is gone: wait for [`Core::replace`].
    /// Hearing starts again from nothing: the owner takes a loss as "not
    /// hearing", so the friend's next frame is said as heard again.
    fn lose(&mut self) {
        if self.state == ChannelState::Connected {
            self.replaced = false;
            self.hearing = false;
            self.set_state(ChannelState::Reconnecting);
        }
    }

    fn bad(&mut self, what: &str) {
        self.event(Event::Error(ChannelError::BadSignal(what.to_owned())));
    }

    pub fn set_muted(&mut self, muted: bool) {
        self.muted = muted;
    }

    /// Off, nothing of the friend reaches the speaker (silence is played).
    pub fn set_listening(&mut self, on: bool) {
        self.listening = on;
    }

    /// 20 ms from the microphone.
    pub fn mic(&mut self, now: Instant, frame: &[f32]) {
        if self.state == ChannelState::Closed || frame.len() != FRAME {
            return;
        }
        let silent = [0.0f32; FRAME];
        let pcm: &[f32] = if self.muted { &silent } else { frame };
        if let Some((level, speaking)) = self.me.frame(pcm) {
            self.event(Event::Level {
                who: Who::Me,
                level,
                speaking,
            });
        }
        if self.state != ChannelState::Connected {
            return;
        }
        let index = self.frame_index;
        self.frame_index += 1;
        // Muted: digital silence, which DTX turns into a small update every
        // ~400 ms, so the SFU keeps the track (the trial: 5 minutes).
        let Some(opus) = self.encoder.encode(pcm) else {
            return;
        };
        if opus.len() <= DTX_MAX {
            return;
        }
        let Some(sealed) = self.sealer.seal(&opus) else {
            return;
        };
        let mid = self.send_mid;
        let pt = match self.send_pt {
            Some(pt) => pt,
            None => {
                let Some(pt) = self
                    .rtc
                    .writer(mid)
                    .and_then(|w| w.payload_params().next().map(|p| p.pt()))
                else {
                    return;
                };
                self.send_pt = Some(pt);
                pt
            }
        };
        let Some(writer) = self.rtc.writer(mid) else {
            return;
        };
        let len = sealed.len() as u64;
        let time = MediaTime::new(index * FRAME as u64, Frequency::FORTY_EIGHT_KHZ);
        if writer.write(pt, now, time, sealed).is_ok() {
            self.stats.packets_sent += 1;
            self.stats.bytes_sent += len;
            #[cfg(test)]
            self.trace.sent.push((index, now, opus));
        }
        self.drain(now);
    }

    /// Ends the call: nothing more is sent or played.
    pub fn leave(&mut self, now: Instant) {
        if self.state == ChannelState::Closed {
            return;
        }
        self.rtc.disconnect();
        self.drain(now);
        self.play_at = None;
        self.set_state(ChannelState::Closed);
    }

    fn play_one(&mut self, now: Instant) {
        #[cfg(test)]
        let depth = self.jitter.depth();
        let pcm = match self.jitter.pop() {
            Play::Packet(p) => {
                #[cfg(test)]
                {
                    let ts = self.jitter.popped().unwrap_or(0);
                    let played = Played::Packet {
                        ts,
                        opus: p.clone(),
                    };
                    self.trace.played.push((now, played, depth));
                }
                self.decoder.decode(&p)
            }
            Play::Recover(next) => {
                #[cfg(test)]
                self.trace.played.push((now, Played::Recover, depth));
                self.stats.frames_concealed += 1;
                self.decoder.recover(&next)
            }
            Play::Conceal => {
                #[cfg(test)]
                self.trace.played.push((now, Played::Conceal, depth));
                self.stats.frames_concealed += 1;
                self.decoder.conceal()
            }
        };
        let _ = now;
        self.stats.frames_played += 1;
        let pcm = if self.listening {
            pcm
        } else {
            vec![0.0; pcm.len()]
        };
        if let Some((level, speaking)) = self.friend.frame(&pcm) {
            self.event(Event::Level {
                who: Who::Friend,
                level,
                speaking,
            });
        }
        self.out.push_back(Output::Play(pcm));
    }

    fn event(&mut self, e: Event) {
        self.out.push_back(Output::Event(e));
    }

    fn set_state(&mut self, s: ChannelState) {
        if self.state != s {
            self.state = s;
            self.event(Event::State(s));
        }
    }

    fn drain(&mut self, now: Instant) {
        loop {
            match self.rtc.poll_output() {
                Ok(str0m::Output::Timeout(t)) => {
                    self.rtc_wake = t;
                    return;
                }
                Ok(str0m::Output::Transmit(t)) => self.out.push_back(Output::Transmit {
                    to: t.destination,
                    data: t.contents.to_vec(),
                }),
                Ok(str0m::Output::Event(e)) => self.on_event(now, e),
                Err(_) => {
                    // str0m failed for good (DTLS…): a connection that was up
                    // is lost; otherwise the deadlines decide.
                    self.rtc_wake = now + Duration::from_millis(100);
                    self.lose();
                    return;
                }
            }
        }
    }

    fn on_event(&mut self, now: Instant, e: str0m::Event) {
        match e {
            str0m::Event::Connected => {
                if matches!(
                    self.state,
                    ChannelState::Connecting | ChannelState::Reconnecting
                ) {
                    self.was_connected = true;
                    self.last_rx = Some(now);
                    self.set_state(ChannelState::Connected);
                }
            }
            str0m::Event::IceConnectionStateChange(s) => match s {
                IceConnectionState::Disconnected => {
                    self.ice_up = false;
                    self.lose();
                }
                IceConnectionState::Connected | IceConnectionState::Completed => {
                    self.ice_up = true;
                }
                _ => {}
            },
            // The friend's track (again, after either side replaced its
            // session): the newest is the one to hear, from its first frame.
            str0m::Event::MediaAdded(m) if m.direction == Direction::RecvOnly => {
                if self.recv_mid.is_some_and(|old| old != m.mid) {
                    self.jitter = Jitter::new();
                    self.play_at = None;
                }
                self.recv_mid = Some(m.mid);
            }
            str0m::Event::MediaData(md) if Some(md.mid) == self.recv_mid => {
                self.stats.packets_received += 1;
                self.stats.bytes_received += md.data.len() as u64;
                let opus = match self.opener.open(&md.data) {
                    Opened::Frame(opus) => opus,
                    Opened::Bad => {
                        self.stats.decrypt_failures += 1;
                        return;
                    }
                    Opened::Replayed => {
                        self.stats.replayed += 1;
                        return;
                    }
                };
                if !self.jitter.started() {
                    self.play_at = Some(now + FRAME_TIME * self.jitter.target() as u32);
                }
                if self.jitter.push(md.time.numer(), opus) == crate::jitter::Push::Late {
                    self.stats.late += 1;
                }
                self.last_heard = Some(now);
                if !self.hearing {
                    self.hearing = true;
                    self.event(Event::Hearing { ok: true });
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codec::tests::sine;

    fn keys() -> ChannelKeys {
        ChannelKeys {
            send: [1; 32],
            receive: [2; 32],
        }
    }

    fn limits() -> Limits {
        Limits {
            connect: Duration::from_secs(1),
            lost: Duration::from_secs(1),
        }
    }

    fn all(c: &mut Core) -> Vec<Output> {
        std::iter::from_fn(|| c.poll()).collect()
    }

    fn bad_signals(out: &[Output]) -> usize {
        out.iter()
            .filter(|o| matches!(o, Output::Event(Event::Error(ChannelError::BadSignal(_)))))
            .count()
    }

    /// With no server at all: it offers (with no candidate and no address),
    /// measures the microphone but sends no media, refuses signals that make
    /// no sense, and after leaving does nothing at all.
    #[test]
    fn a_core_alone() {
        let now = Instant::now();
        let local: SocketAddr = "127.0.0.1:40000".parse().unwrap();
        let mut c = Core::new(1, &keys(), local, now, limits()).unwrap();
        let out = all(&mut c);
        assert_eq!(
            out[0],
            Output::Event(Event::State(ChannelState::Connecting))
        );
        let Output::Signal(SignalOut::Publish { offer }) = &out[1] else {
            panic!("{out:?}");
        };
        assert!(offer.starts_with("v=0"));
        assert!(
            !offer.contains("a=candidate") && !offer.contains("40000"),
            "{offer}"
        );
        assert!(c.next_wake() >= now);

        for i in 0..5 {
            c.mic(now, &sine(300.0, 0.5, i * FRAME, FRAME));
        }
        let out = all(&mut c);
        assert!(out.iter().any(|o| matches!(
            o,
            Output::Event(Event::Level {
                who: Who::Me,
                speaking: true,
                ..
            })
        )));
        assert!(!out.iter().any(|o| matches!(o, Output::Transmit { .. })));
        assert_eq!(c.stats().packets_sent, 0);
        c.set_muted(true);
        for i in 0..5 {
            c.mic(now, &sine(300.0, 0.5, i * FRAME, FRAME));
        }
        assert!(all(&mut c).iter().any(|o| matches!(
            o,
            Output::Event(Event::Level { who: Who::Me, level, .. }) if *level == 0.0
        )));
        c.mic(now, &[0.0; 10]);
        assert!(
            all(&mut c).is_empty(),
            "a frame of the wrong length is ignored"
        );

        c.signal(now, SignalIn::Answer { sdp: "x".into() });
        c.signal(now, SignalIn::Offer { sdp: "y".into() });
        c.timeout(now + Duration::from_millis(10));
        let out = all(&mut c);
        assert_eq!(
            bad_signals(&out),
            1,
            "the offer waits for the answer: {out:?}"
        );
        // Our own offer as the answer does not fit it.
        c.signal(now, SignalIn::Answer { sdp: offer.clone() });
        let out = all(&mut c);
        assert!(bad_signals(&out) >= 1, "{out:?}");

        c.leave(now);
        assert!(all(&mut c).contains(&Output::Event(Event::State(ChannelState::Closed))));
        c.leave(now);
        c.receive(now, local, b"anything");
        c.timeout(now + Duration::from_secs(60));
        c.signal(now, SignalIn::Offer { sdp: offer.clone() });
        c.mic(now, &[0.0; FRAME]);
        assert!(all(&mut c).is_empty(), "nothing after leaving");
    }
}

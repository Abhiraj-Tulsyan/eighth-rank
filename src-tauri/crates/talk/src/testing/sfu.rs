//! An SFU shaped like Cloudflare Realtime SFU, without input or output
//! ([`SfuCore`]: the simulations drive it with their own clock and network)
//! and on a real UDP socket ([`StandInSfu`]: a thread).
//!
//! One `str0m::Rtc` per session, in ICE-lite mode, as Cloudflare's SFU is.
//! Publishing is the client's offer and the SFU's answer; hearing someone is
//! the SFU's offer and the client's answer on the same session. Opus frames
//! are forwarded untouched (SFrame stays sealed: the SFU has no key). Its
//! candidate lines are written as Cloudflare writes them (`ufrag` before
//! `generation`), so the str0m fix in sdp.rs is exercised on every call.

use std::collections::{BTreeMap, VecDeque};
use std::io::ErrorKind;
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use str0m::change::{SdpAnswer, SdpOffer, SdpPendingOffer};
use str0m::media::{Direction, MediaKind, Mid};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Input, Rtc};

/// An error as Cloudflare's API gives it: an HTTP status and an `errorCode`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApiError {
    pub status: u16,
    pub code: &'static str,
    pub description: String,
}

impl ApiError {
    fn new(status: u16, code: &'static str, description: impl Into<String>) -> ApiError {
        ApiError {
            status,
            code,
            description: description.into(),
        }
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} {}: {}", self.status, self.code, self.description)
    }
}

fn no_session() -> ApiError {
    ApiError::new(404, "not_found_session_error", "no such session")
}

struct Session {
    rtc: Rtc,
    pending: Option<SdpPendingOffer>,
    /// Receive mids and the track each carries.
    published: BTreeMap<Mid, String>,
    /// Send mids: (mid, the publishing session, its track).
    sending: Vec<(Mid, String, String)>,
    wake: Instant,
}

/// The SFU without input or output.
pub struct SfuCore {
    addr: SocketAddr,
    sessions: BTreeMap<String, Session>,
    next: u64,
    forwarded: u64,
    /// Frames forwarded, by the session that published them.
    forwarded_from: BTreeMap<String, u64>,
    out: VecDeque<(SocketAddr, Vec<u8>)>,
    /// A faulty (or hostile) SFU: every frame forwarded twice, in new packets.
    replay: bool,
}

/// The SFU's SDP with its candidates written as Cloudflare writes them.
fn as_cloudflare(text: &str) -> String {
    let ufrag = text
        .lines()
        .find_map(|l| l.trim_end().strip_prefix("a=ice-ufrag:"))
        .unwrap_or("")
        .to_owned();
    text.split("\r\n")
        .map(|line| {
            if line.starts_with("a=candidate:") {
                let core: Vec<&str> = line.split(' ').take(8).collect();
                format!("{} ufrag {ufrag} generation 0", core.join(" "))
            } else {
                line.to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join("\r\n")
}

/// The `a=mid:` values of the audio sections of an SDP.
fn audio_mids(sdp: &str) -> Vec<&str> {
    let mut audio = false;
    let mut mids = Vec::new();
    for line in sdp.lines().map(str::trim_end) {
        if let Some(m) = line.strip_prefix("m=") {
            audio = m.starts_with("audio ");
        } else if audio && let Some(mid) = line.strip_prefix("a=mid:") {
            mids.push(mid);
        }
    }
    mids
}

impl SfuCore {
    /// An SFU whose sessions all answer at `addr`.
    pub fn new(addr: SocketAddr) -> SfuCore {
        SfuCore {
            addr,
            sessions: BTreeMap::new(),
            next: 1,
            forwarded: 0,
            forwarded_from: BTreeMap::new(),
            out: VecDeque::new(),
            replay: false,
        }
    }

    /// Forwards every frame twice from now on (each copy in a packet of its
    /// own): the receiver must play each frame at most once.
    pub fn set_replay(&mut self, on: bool) {
        self.replay = on;
    }

    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    /// Opus frames forwarded from a publisher to a listener so far.
    pub fn forwarded(&self) -> u64 {
        self.forwarded
    }

    /// Of those, the frames session `id` published.
    pub fn forwarded_from(&self, id: &str) -> u64 {
        self.forwarded_from.get(id).copied().unwrap_or(0)
    }

    pub fn has_session(&self, id: &str) -> bool {
        self.sessions.contains_key(id)
    }

    /// `POST sessions/new`: a session id (32 hex digits, like Cloudflare's).
    pub fn new_session(&mut self, now: Instant) -> String {
        let id = format!(
            "{:032x}",
            0x5e55_0000_0000_0000_0000_0000_0000_0000u128 + u128::from(self.next)
        );
        self.next += 1;
        let mut rtc = Rtc::builder()
            .set_ice_lite(true)
            .clear_codecs()
            .enable_opus(true, false)
            // Forwarded as they come, as Cloudflare forwards RTP.
            .set_reordering_size_audio(0)
            .set_reordering_timeout_audio(None)
            .build(now);
        if let Ok(c) = Candidate::host(self.addr, "udp") {
            rtc.add_local_candidate(c);
        }
        self.sessions.insert(
            id.clone(),
            Session {
                rtc,
                pending: None,
                published: BTreeMap::new(),
                sending: Vec::new(),
                wake: now,
            },
        );
        id
    }

    /// `POST sessions/<id>/tracks/new` with a local track: the client's offer
    /// publishes its section `mid` (None: the first audio section) as `track`.
    /// Answers the SFU's answer.
    pub fn publish(
        &mut self,
        now: Instant,
        id: &str,
        offer: &str,
        mid: Option<&str>,
        track: &str,
    ) -> Result<String, ApiError> {
        if !self.sessions.contains_key(id) {
            return Err(no_session());
        }
        let mids = audio_mids(offer);
        let mid = match mid {
            Some(m) if mids.contains(&m) => m.to_owned(),
            Some(_) => {
                return Err(ApiError::new(
                    400,
                    "invalid_params",
                    "no such mid in the offer",
                ));
            }
            None => mids
                .first()
                .ok_or_else(|| ApiError::new(400, "invalid_params", "no audio section"))?
                .to_string(),
        };
        let s = self.sessions.get_mut(id).ok_or_else(no_session)?;
        let parsed = SdpOffer::from_sdp_string(offer)
            .map_err(|e| ApiError::new(400, "invalid_session_description", e.to_string()))?;
        let answer = s
            .rtc
            .sdp_api()
            .accept_offer(parsed)
            .map_err(|e| ApiError::new(400, "invalid_session_description", e.to_string()))?;
        s.published
            .insert(Mid::from(mid.as_str()), track.to_owned());
        let text = answer.to_sdp_string();
        self.drain(id, now);
        Ok(as_cloudflare(&text))
    }

    /// `POST sessions/<id>/tracks/new` with a remote track: the SFU's offer
    /// (to answer through [`SfuCore::renegotiate`]) and the mid it gave the track.
    pub fn subscribe(
        &mut self,
        now: Instant,
        id: &str,
        remote: &str,
        track: &str,
    ) -> Result<(String, String), ApiError> {
        if !self.sessions.contains_key(id) {
            return Err(no_session());
        }
        let published = self
            .sessions
            .get(remote)
            .is_some_and(|r| r.published.values().any(|t| t == track));
        if !published {
            return Err(ApiError::new(404, "not_found_track_error", "no such track"));
        }
        let s = self.sessions.get_mut(id).ok_or_else(no_session)?;
        let mut change = s.rtc.sdp_api();
        let mid = change.add_media(MediaKind::Audio, Direction::SendOnly, None, None, None);
        let (offer, pending) = change
            .apply()
            .ok_or_else(|| ApiError::new(500, "internal_error", "no offer"))?;
        s.pending = Some(pending);
        s.sending.push((mid, remote.to_owned(), track.to_owned()));
        let text = offer.to_sdp_string();
        self.drain(id, now);
        Ok((as_cloudflare(&text), mid.to_string()))
    }

    /// `PUT sessions/<id>/renegotiate`: the client's answer to the SFU's offer.
    pub fn renegotiate(&mut self, now: Instant, id: &str, answer: &str) -> Result<(), ApiError> {
        let s = self.sessions.get_mut(id).ok_or_else(no_session)?;
        let parsed = SdpAnswer::from_sdp_string(answer)
            .map_err(|e| ApiError::new(400, "invalid_session_description", e.to_string()))?;
        let pending = s
            .pending
            .take()
            .ok_or_else(|| ApiError::new(400, "invalid_params", "nothing to renegotiate"))?;
        s.rtc
            .sdp_api()
            .accept_answer(pending, parsed)
            .map_err(|e| ApiError::new(400, "invalid_session_description", e.to_string()))?;
        self.drain(id, now);
        Ok(())
    }

    /// `PUT sessions/<id>/tracks/close` with `force: true`: these tracks stop
    /// at once (no SDP). For each mid: None, or the track's error.
    pub fn close_tracks(
        &mut self,
        id: &str,
        mids: &[String],
    ) -> Result<Vec<Option<ApiError>>, ApiError> {
        let s = self.sessions.get_mut(id).ok_or_else(no_session)?;
        Ok(mids
            .iter()
            .map(|m| {
                let mid = Mid::from(m.as_str());
                let published = s.published.remove(&mid).is_some();
                let before = s.sending.len();
                s.sending.retain(|(x, _, _)| *x != mid);
                (published || s.sending.len() != before)
                    .then_some(())
                    .map_or_else(
                        || Some(ApiError::new(200, "close_track_error", "no such track")),
                        |()| None,
                    )
            })
            .collect())
    }

    /// Every session, gone (as when it lapses).
    pub fn close_session(&mut self, id: &str) -> Result<(), ApiError> {
        self.sessions.remove(id).ok_or_else(no_session)?;
        for s in self.sessions.values_mut() {
            s.sending.retain(|(_, from, _)| from != id);
        }
        Ok(())
    }

    /// A datagram that came to the SFU's address.
    pub fn receive(&mut self, now: Instant, source: SocketAddr, data: &[u8]) {
        let Ok(contents) = data.try_into() else {
            return;
        };
        let input = Input::Receive(
            now,
            Receive {
                proto: Protocol::Udp,
                source,
                destination: self.addr,
                contents,
            },
        );
        let Some(id) = self
            .sessions
            .iter()
            .find(|(_, s)| s.rtc.accepts(&input))
            .map(|(id, _)| id.clone())
        else {
            return;
        };
        let s = self.sessions.get_mut(&id).expect("found");
        let _ = s.rtc.handle_input(input);
        self.drain(&id, now);
    }

    /// Time passed.
    pub fn timeout(&mut self, now: Instant) {
        let ids: Vec<String> = self.sessions.keys().cloned().collect();
        for id in &ids {
            let s = self.sessions.get_mut(id).expect("listed");
            if now >= s.wake {
                let _ = s.rtc.handle_input(Input::Timeout(now));
            }
            self.drain(id, now);
        }
    }

    /// When `timeout` is due next (None: no session).
    pub fn next_wake(&self) -> Option<Instant> {
        self.sessions.values().map(|s| s.wake).min()
    }

    /// The next datagram to send: (to, bytes).
    pub fn poll_transmit(&mut self) -> Option<(SocketAddr, Vec<u8>)> {
        self.out.pop_front()
    }

    /// Sends what session `id` has to send, and forwards its media.
    fn drain(&mut self, id: &str, now: Instant) {
        let mut frames = Vec::new();
        {
            let Some(s) = self.sessions.get_mut(id) else {
                return;
            };
            loop {
                match s.rtc.poll_output() {
                    Ok(str0m::Output::Timeout(t)) => {
                        s.wake = t;
                        break;
                    }
                    Ok(str0m::Output::Transmit(t)) => {
                        self.out.push_back((t.destination, t.contents.to_vec()));
                    }
                    Ok(str0m::Output::Event(str0m::Event::MediaData(md))) => {
                        if let Some(track) = s.published.get(&md.mid) {
                            frames.push((track.clone(), md));
                        }
                    }
                    Ok(str0m::Output::Event(_)) => {}
                    Err(_) => {
                        s.wake = now + Duration::from_millis(50);
                        break;
                    }
                }
            }
        }
        for (track, md) in frames {
            let listeners: Vec<(String, Mid)> = self
                .sessions
                .iter()
                .flat_map(|(lid, l)| {
                    l.sending
                        .iter()
                        .filter(|(_, from, t)| from == id && *t == track)
                        .map(|(mid, _, _)| (lid.clone(), *mid))
                        .collect::<Vec<_>>()
                })
                .collect();
            for (lid, mid) in listeners {
                let l = self.sessions.get_mut(&lid).expect("listed");
                let Some(pt) = l
                    .rtc
                    .writer(mid)
                    .and_then(|w| w.payload_params().next().map(|p| p.pt()))
                else {
                    continue;
                };
                for _ in 0..if self.replay { 2 } else { 1 } {
                    if let Some(w) = l.rtc.writer(mid)
                        && w.write(pt, md.network_time, md.time, md.data.clone())
                            .is_ok()
                    {
                        self.forwarded += 1;
                        *self.forwarded_from.entry(id.to_owned()).or_default() += 1;
                    }
                }
                self.drain(&lid, now);
            }
        }
    }
}

/// [`SfuCore`] on a real UDP socket, run by a thread of its own.
pub struct StandInSfu {
    core: Arc<Mutex<SfuCore>>,
    socket: UdpSocket,
    blackhole: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl StandInSfu {
    /// An SFU on `ip` (a free port).
    pub fn start(ip: IpAddr) -> std::io::Result<StandInSfu> {
        let socket = UdpSocket::bind(SocketAddr::new(ip, 0))?;
        let core = Arc::new(Mutex::new(SfuCore::new(socket.local_addr()?)));
        let blackhole = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let (c, s, b, x) = (
            core.clone(),
            socket.try_clone()?,
            blackhole.clone(),
            stop.clone(),
        );
        let thread = std::thread::Builder::new()
            .name("stand-in-sfu".into())
            .spawn(move || run(&c, &s, &b, &x))?;
        Ok(StandInSfu {
            core,
            socket,
            blackhole,
            stop,
            thread: Some(thread),
        })
    }

    pub fn addr(&self) -> SocketAddr {
        self.lock().addr()
    }

    pub fn forwarded(&self) -> u64 {
        self.lock().forwarded()
    }

    /// Frames forwarded that session `id` published.
    pub fn forwarded_from(&self, id: &str) -> u64 {
        self.lock().forwarded_from(id)
    }

    /// Drops every datagram both ways (a network where UDP is blocked).
    pub fn set_blackhole(&self, on: bool) {
        self.blackhole.store(on, Ordering::SeqCst);
    }

    fn lock(&self) -> MutexGuard<'_, SfuCore> {
        self.core.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Runs `f` on the core, then sends what it has to send.
    fn with<T>(&self, f: impl FnOnce(&mut SfuCore, Instant) -> T) -> T {
        let mut core = self.lock();
        let result = f(&mut core, Instant::now());
        flush(&mut core, &self.socket, &self.blackhole);
        result
    }

    pub fn new_session(&self) -> Result<String, String> {
        Ok(self.with(|c, now| c.new_session(now)))
    }

    /// Publishes the offer's first audio section as `track`: the SFU's answer.
    pub fn publish(&self, session: &str, offer: &str, track: &str) -> Result<String, String> {
        self.publish_mid(session, offer, None, track)
            .map_err(|e| e.to_string())
    }

    /// Publishes section `mid` (None: the first audio one) of the offer.
    pub fn publish_mid(
        &self,
        session: &str,
        offer: &str,
        mid: Option<&str>,
        track: &str,
    ) -> Result<String, ApiError> {
        self.with(|c, now| c.publish(now, session, offer, mid, track))
    }

    /// The SFU's offer of `remote`'s `track` to `session`, and its mid.
    pub fn subscribe(
        &self,
        session: &str,
        remote: &str,
        track: &str,
    ) -> Result<(String, String), String> {
        self.subscribe_api(session, remote, track)
            .map_err(|e| e.to_string())
    }

    pub fn subscribe_api(
        &self,
        session: &str,
        remote: &str,
        track: &str,
    ) -> Result<(String, String), ApiError> {
        self.with(|c, now| c.subscribe(now, session, remote, track))
    }

    pub fn renegotiate(&self, session: &str, answer: &str) -> Result<(), String> {
        self.renegotiate_api(session, answer)
            .map_err(|e| e.to_string())
    }

    pub fn renegotiate_api(&self, session: &str, answer: &str) -> Result<(), ApiError> {
        self.with(|c, now| c.renegotiate(now, session, answer))
    }

    pub fn close_tracks(
        &self,
        session: &str,
        mids: &[String],
    ) -> Result<Vec<Option<ApiError>>, ApiError> {
        self.with(|c, _| c.close_tracks(session, mids))
    }

    pub fn close(&self, session: &str) -> Result<(), String> {
        self.with(|c, _| c.close_session(session))
            .map_err(|e| e.to_string())
    }
}

impl Drop for StandInSfu {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

fn flush(core: &mut SfuCore, socket: &UdpSocket, blackhole: &AtomicBool) {
    while let Some((to, data)) = core.poll_transmit() {
        if !blackhole.load(Ordering::SeqCst) {
            let _ = socket.send_to(&data, to);
        }
    }
}

fn run(core: &Mutex<SfuCore>, socket: &UdpSocket, blackhole: &AtomicBool, stop: &AtomicBool) {
    let mut buf = vec![0u8; 2048];
    while !stop.load(Ordering::SeqCst) {
        let wake = core
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .next_wake()
            .unwrap_or_else(|| Instant::now() + Duration::from_millis(5));
        let wait = wake
            .saturating_duration_since(Instant::now())
            .clamp(Duration::from_millis(1), Duration::from_millis(5));
        let _ = socket.set_read_timeout(Some(wait));
        let got = match socket.recv_from(&mut buf) {
            Ok((n, source)) => Some((n, source)),
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => None,
            Err(_) => None,
        };
        let mut c = core.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        if let Some((n, source)) = got
            && !blackhole.load(Ordering::SeqCst)
        {
            c.receive(now, source, &buf[..n]);
        }
        c.timeout(now);
        flush(&mut c, socket, blackhole);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn api_errors_like_cloudflare() {
        let now = Instant::now();
        let mut sfu = SfuCore::new("127.0.0.1:3478".parse().unwrap());
        assert!(sfu.next_wake().is_none());
        assert_eq!(sfu.addr().port(), 3478);
        let a = sfu.new_session(now);
        assert_eq!(a.len(), 32);
        assert!(sfu.has_session(&a));
        assert_eq!(
            sfu.publish(now, "nope", "v=0", None, "s0")
                .unwrap_err()
                .code,
            "not_found_session_error"
        );
        assert_eq!(
            sfu.publish(now, &a, "v=0\r\n", None, "s0")
                .unwrap_err()
                .code,
            "invalid_params"
        );
        let offer = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\n";
        assert_eq!(
            sfu.publish(now, &a, offer, Some("9"), "s0")
                .unwrap_err()
                .code,
            "invalid_params"
        );
        assert_eq!(
            sfu.publish(now, &a, offer, Some("0"), "s0")
                .unwrap_err()
                .code,
            "invalid_session_description"
        );
        assert_eq!(
            sfu.subscribe(now, "nope", &a, "s0").unwrap_err().code,
            "not_found_session_error"
        );
        assert_eq!(
            sfu.subscribe(now, &a, &a, "s9").unwrap_err().code,
            "not_found_track_error"
        );
        assert_eq!(
            sfu.renegotiate(now, "nope", "v=0").unwrap_err().code,
            "not_found_session_error"
        );
        assert_eq!(
            sfu.renegotiate(now, &a, "x").unwrap_err().code,
            "invalid_session_description"
        );
        let close = sfu.close_tracks(&a, &["7".into()]).unwrap();
        assert_eq!(close[0].as_ref().unwrap().code, "close_track_error");
        assert!(sfu.close_tracks("nope", &[]).is_err());
        sfu.receive(now, "127.0.0.1:9".parse().unwrap(), b"not for anyone");
        sfu.close_session(&a).unwrap();
        assert!(sfu.close_session(&a).is_err());
        assert_eq!(sfu.forwarded(), 0);
        assert_eq!(sfu.forwarded_from(&a), 0);
        assert!(sfu.poll_transmit().is_none());
        assert_eq!(
            ApiError::new(401, "unauthorized", "x").to_string(),
            "401 unauthorized: x"
        );
    }
}

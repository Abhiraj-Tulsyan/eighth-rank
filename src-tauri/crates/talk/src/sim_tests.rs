//! Deterministic simulations: two cores and the SFU (all without input or
//! output) on a simulated network with a seeded random source: loss, burst
//! loss, reordering, duplicates, jitter and a one-way blackhole. Time is
//! virtual (str0m, the cores and the SFU take it as input), so a 6-second
//! call runs in well under a second, and a failing seed replays exactly the
//! same network (`TALK_SIM_SEED=<n>` runs one; `TALK_SIM_SEEDS=<n>` runs
//! more seeds per scenario).
//!
//! What is checked on each side's playback of the other's tone:
//! - **continuity**: one 20 ms frame every 20 ms from the first frame on,
//!   never a gap; a frame that is not the friend's own decoded frame is a
//!   concealed one and is counted as such; a decoded frame is never silent;
//! - **the right frames in order**: each decoded frame is, byte for byte, the
//!   Opus frame the friend sent for that moment, in increasing order, never
//!   one twice (duplicates and replays are played at most once);
//! - **bounded delay**: the jitter buffer never holds more than 200 ms (plus
//!   the frame being added), and no frame plays later than the network's
//!   worst delay plus 220 ms after it was sent;
//! - nothing fails to decrypt, and no SDP sent holds an address.

use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};
use std::net::SocketAddr;
use std::time::{Duration, Instant};

use crate::core::{Core, Limits, Output, Played};
use crate::jitter::MAX_FRAMES;
use crate::testing::SfuCore;
use crate::{ChannelError, ChannelState};
use crate::{ChannelKeys, FRAME, SignalIn, SignalOut};

/// splitmix64.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    fn chance(&mut self, p: f64) -> bool {
        p > 0.0 && ((self.next() >> 11) as f64 / (1u64 << 53) as f64) < p
    }
    fn upto(&mut self, n: u64) -> u64 {
        if n == 0 { 0 } else { self.next() % (n + 1) }
    }
}

/// One direction of one link.
#[derive(Clone, Copy, Default, Debug)]
struct Link {
    /// Independent loss in the good state.
    loss: f64,
    /// Gilbert–Elliott bursts: from good to bad, and back (every packet in
    /// the bad state is lost).
    burst_enter: f64,
    burst_exit: f64,
    delay_ms: u64,
    /// A further 0..=jitter ms per packet (which also reorders them).
    jitter_ms: u64,
    duplicate: f64,
    /// Everything sent in [from, to) ms of the run is lost.
    blackhole: Option<(u64, u64)>,
}

#[derive(Clone, Copy, Debug)]
struct Scenario {
    name: &'static str,
    /// Client → SFU for A and B, and SFU → client.
    up: [Link; 2],
    down: [Link; 2],
    /// The network is clean (a fixed delay) until then (ms), so the call
    /// connects first; then the faults start.
    faults_from_ms: u64,
    /// And clean again from then on (ms; `u64::MAX`: never).
    faults_until_ms: u64,
    length_ms: u64,
}

const A_HZ: f32 = 440.0;
const B_HZ: f32 = 660.0;

fn addr(s: &str) -> SocketAddr {
    s.parse().unwrap()
}

struct Datagram {
    from: SocketAddr,
    to: SocketAddr,
    data: Vec<u8>,
}

struct Sim {
    seed: u64,
    scenario: Scenario,
    t0: Instant,
    now: Instant,
    rng: Rng,
    queue: BinaryHeap<Reverse<(Instant, u64)>>,
    packets: HashMap<u64, Datagram>,
    next_id: u64,
    bad: [[bool; 2]; 2],
    sfu: SfuCore,
    cores: [Core; 2],
    addrs: [SocketAddr; 2],
    sessions: [Option<String>; 2],
    /// Each member's published mid and subscription mid (on its session).
    mids: [Option<String>; 2],
    subs: [Option<String>; 2],
    replacements: u32,
    /// When (ms) to call `replace` on a member, as the app's call machine would.
    replace_at: Vec<(u64, usize)>,
    /// When (ms) a member's network goes away for good (Wi-Fi to a phone's
    /// hotspot): its address is dead both ways; its replacement gets a new one.
    switch_at: Vec<(u64, usize)>,
    dead: Vec<SocketAddr>,
    networks: u8,
    /// A member's microphone gives nothing in [from, to) ms and then goes on
    /// with its next frame: its frames fall behind (a microphone that took
    /// its time to open, a computer that stalled).
    mic_pause: Option<(usize, u64, u64)>,
    /// Every event each member told.
    events: [Vec<crate::Event>; 2],
    /// What each side played, in order: the samples of each 20 ms.
    heard: [Vec<Vec<f32>>; 2],
    signals_sent: Vec<String>,
    mic_frame: u64,
}

impl Sim {
    fn new(seed: u64, scenario: Scenario) -> Sim {
        let t0 = Instant::now();
        let limits = Limits {
            connect: Duration::from_secs(15),
            lost: Duration::from_secs(5),
        };
        let keys = |me: u8| ChannelKeys {
            send: [me + 1; 32],
            receive: [2 - me; 32],
        };
        let addrs = [addr("10.0.0.1:5000"), addr("10.0.0.2:5000")];
        let cores = [
            Core::new(0, &keys(0), addrs[0], t0, limits).unwrap(),
            Core::new(1, &keys(1), addrs[1], t0, limits).unwrap(),
        ];
        Sim {
            seed,
            scenario,
            t0,
            now: t0,
            rng: Rng(seed),
            queue: BinaryHeap::new(),
            packets: HashMap::new(),
            next_id: 0,
            bad: [[false; 2]; 2],
            sfu: SfuCore::new(addr("10.0.0.9:3478")),
            cores,
            addrs,
            sessions: [None, None],
            mids: [None, None],
            subs: [None, None],
            replacements: 0,
            replace_at: Vec::new(),
            switch_at: Vec::new(),
            dead: Vec::new(),
            networks: 0,
            mic_pause: None,
            events: [Vec::new(), Vec::new()],
            heard: [Vec::new(), Vec::new()],
            signals_sent: Vec::new(),
            mic_frame: 0,
        }
    }

    fn ms(&self) -> u64 {
        (self.now - self.t0).as_millis() as u64
    }

    /// Sends a datagram over link `link` (`up`: client → SFU) of member `m`.
    fn send(&mut self, m: usize, up: bool, from: SocketAddr, to: SocketAddr, data: Vec<u8>) {
        let l = if up {
            self.scenario.up[m]
        } else {
            self.scenario.down[m]
        };
        if self.dead.contains(&from) || self.dead.contains(&to) {
            // A network that is gone (`switch_at`).
            return;
        }
        let faulty =
            (self.scenario.faults_from_ms..self.scenario.faults_until_ms).contains(&self.ms());
        let mut copies = 1;
        if faulty {
            if l.blackhole
                .is_some_and(|(a, b)| (a..b).contains(&self.ms()))
            {
                return;
            }
            let bad = &mut self.bad[m][usize::from(up)];
            if *bad {
                if self.rng.chance(l.burst_exit) {
                    *bad = false;
                }
            } else if self.rng.chance(l.burst_enter) {
                *bad = true;
            }
            if self.bad[m][usize::from(up)] || self.rng.chance(l.loss) {
                return;
            }
            if self.rng.chance(l.duplicate) {
                copies = 2;
            }
        }
        for _ in 0..copies {
            let jitter = if faulty {
                self.rng.upto(l.jitter_ms)
            } else {
                0
            };
            let at = self.now + Duration::from_millis(l.delay_ms + jitter);
            let id = self.next_id;
            self.next_id += 1;
            self.packets.insert(
                id,
                Datagram {
                    from,
                    to,
                    data: data.clone(),
                },
            );
            self.queue.push(Reverse((at, id)));
        }
    }

    /// Carries out everything the nodes want, until they are quiet.
    fn pump(&mut self) {
        loop {
            let mut busy = false;
            while let Some((to, data)) = self.sfu.poll_transmit() {
                busy = true;
                if let Some(m) = self.addrs.iter().position(|a| *a == to) {
                    let from = self.sfu.addr();
                    self.send(m, false, from, to, data);
                }
            }
            for m in 0..2 {
                while let Some(out) = self.cores[m].poll() {
                    busy = true;
                    match out {
                        Output::Transmit { to, data } => {
                            let from = self.addrs[m];
                            self.send(m, true, from, to, data);
                        }
                        Output::Signal(s) => self.signal(m, s),
                        Output::Play(pcm) => self.heard[m].push(pcm),
                        Output::Event(e) => self.events[m].push(e),
                    }
                }
            }
            if !busy {
                return;
            }
        }
    }

    /// The relay's part, at once and without loss (it is not what is tested here).
    fn signal(&mut self, m: usize, s: SignalOut) {
        let now = self.now;
        match s {
            SignalOut::Publish { offer } | SignalOut::Replace { offer } => {
                self.signals_sent.push(offer.clone());
                // A replacement: the old session's tracks and the friend's
                // subscription to them close, as the relay closes them.
                if let Some(old) = self.sessions[m].take() {
                    let mids: Vec<String> = [self.mids[m].take(), self.subs[m].take()]
                        .into_iter()
                        .flatten()
                        .collect();
                    let _ = self.sfu.close_tracks(&old, &mids);
                    if let (Some(f), Some(sub)) =
                        (self.sessions[1 - m].clone(), self.subs[1 - m].take())
                    {
                        let _ = self.sfu.close_tracks(&f, &[sub]);
                    }
                    self.replacements += 1;
                }
                let session = self.sfu.new_session(now);
                let answer = self
                    .sfu
                    .publish(now, &session, &offer, None, &format!("s{m}"))
                    .unwrap();
                self.mids[m] = crate::sdp::first_audio_mid(&offer).map(str::to_owned);
                self.sessions[m] = Some(session);
                self.cores[m].signal(now, SignalIn::Answer { sdp: answer });
                if let [Some(a), Some(b)] = self.sessions.clone() {
                    for (who, mine, theirs, track) in [(0, &a, &b, "s1"), (1, &b, &a, "s0")] {
                        if self.subs[who].is_some() {
                            continue;
                        }
                        let (offer, mid) = self.sfu.subscribe(now, mine, theirs, track).unwrap();
                        self.subs[who] = Some(mid);
                        self.cores[who].signal(now, SignalIn::Offer { sdp: offer });
                    }
                }
            }
            SignalOut::Answer { sdp } => {
                self.signals_sent.push(sdp.clone());
                let session = self.sessions[m].clone().unwrap();
                self.sfu.renegotiate(now, &session, &sdp).unwrap();
            }
        }
    }

    fn tone(hz: f32, frame: u64) -> Vec<f32> {
        crate::codec::tests::sine(hz, 0.5, frame as usize * FRAME, FRAME)
    }

    fn run(&mut self) {
        let end = self.t0 + Duration::from_millis(self.scenario.length_ms);
        let mut mic_at = self.t0;
        let mut stuck = 0u32;
        self.pump();
        while self.now < end {
            let mut next = end.min(mic_at);
            for c in &self.cores {
                next = next.min(c.next_wake());
            }
            if let Some(w) = self.sfu.next_wake() {
                next = next.min(w);
            }
            if let Some(Reverse((at, _))) = self.queue.peek() {
                next = next.min(*at);
            }
            if next <= self.now {
                stuck += 1;
                assert!(
                    stuck < 100_000,
                    "seed {}: the simulation does not move on",
                    self.seed
                );
                if stuck.is_multiple_of(1000) {
                    next = self.now + Duration::from_millis(1);
                }
            } else {
                stuck = 0;
            }
            self.now = self.now.max(next);
            let now = self.now;
            while let Some(Reverse((at, id))) = self.queue.peek().copied() {
                if at > now {
                    break;
                }
                self.queue.pop();
                let d = self.packets.remove(&id).expect("queued");
                if d.to == self.sfu.addr() {
                    self.sfu.receive(now, d.from, &d.data);
                } else if let Some(m) = self.addrs.iter().position(|a| *a == d.to) {
                    self.cores[m].receive(now, d.from, &d.data);
                }
                self.pump();
            }
            if mic_at <= now {
                let ms = self.ms();
                let paused = |m: usize| {
                    self.mic_pause
                        .is_some_and(|(who, a, b)| who == m && (a..b).contains(&ms))
                };
                if !paused(0) {
                    self.cores[0].mic(now, &Sim::tone(A_HZ, self.mic_frame));
                }
                if !paused(1) {
                    self.cores[1].mic(now, &Sim::tone(B_HZ, self.mic_frame));
                }
                self.mic_frame += 1;
                mic_at += Duration::from_millis(20);
            }
            let ms = self.ms();
            let gone: Vec<usize> = self
                .switch_at
                .iter()
                .filter(|(at, _)| *at <= ms)
                .map(|(_, m)| *m)
                .collect();
            self.switch_at.retain(|(at, _)| *at > ms);
            for m in gone {
                self.dead.push(self.addrs[m]);
            }
            let due: Vec<usize> = self
                .replace_at
                .iter()
                .filter(|(at, _)| *at <= ms)
                .map(|(_, m)| *m)
                .collect();
            self.replace_at.retain(|(at, _)| *at > ms);
            for m in due {
                // A new socket: the same address, another port; or, after
                // the network went away, an address on the new one.
                let mut local = self.addrs[m];
                if self.dead.contains(&local) {
                    self.networks += 1;
                    local = SocketAddr::new(
                        std::net::Ipv4Addr::new(10, 1, self.networks, m as u8 + 1).into(),
                        5000,
                    );
                } else {
                    local.set_port(local.port() + 1);
                }
                self.addrs[m] = local;
                self.cores[m].replace(now, local).unwrap();
            }
            for c in &mut self.cores {
                c.timeout(now);
            }
            self.sfu.timeout(now);
            self.pump();
        }
    }

    /// The checks of the module's documentation, for member `m` hearing the other.
    fn check_hearing(&self, m: usize) -> Report {
        let seed = self.seed;
        let name = self.scenario.name;
        let ctx = format!("seed {seed}, {name}, member {m}");
        let rx = &self.cores[m];
        let tx = &self.cores[1 - m];
        let stats = rx.stats();
        assert_eq!(stats.decrypt_failures, 0, "{ctx}");
        let played = &rx.trace.played;
        let heard = &self.heard[m];
        assert_eq!(
            played.len(),
            heard.len(),
            "{ctx}: one sound per frame played"
        );
        assert!(
            played.len() > 100,
            "{ctx}: only {} frames played",
            played.len()
        );
        // Continuity: a frame every 20 ms, never a gap.
        for w in played.windows(2) {
            assert_eq!(
                w[1].0 - w[0].0,
                Duration::from_millis(20),
                "{ctx}: a gap in the playback"
            );
        }
        let concealed = played
            .iter()
            .filter(|p| !matches!(p.1, Played::Packet { .. }))
            .count() as u64;
        assert_eq!(
            concealed, stats.frames_concealed,
            "{ctx}: every concealed frame counted"
        );
        assert_eq!(played.len() as u64, stats.frames_played, "{ctx}");
        // The sender's frames: index → (when, Opus).
        let sent: HashMap<u64, (Instant, &Vec<u8>)> = tx
            .trace
            .sent
            .iter()
            .map(|(i, t, o)| (*i, (*t, o)))
            .collect();
        let mut by_bytes: HashMap<&Vec<u8>, Vec<u64>> = HashMap::new();
        for (i, (_, o)) in &sent {
            by_bytes.entry(o).or_default().push(*i);
        }
        // The first decoded frame whose bytes name one sent frame anchors RTP time to frame index.
        let anchor = played.iter().find_map(|(_, p, _)| match p {
            Played::Packet { ts, opus } => match by_bytes.get(opus).map(Vec::as_slice) {
                Some([i]) => Some((*ts, *i)),
                _ => None,
            },
            _ => None,
        });
        let (ts0, i0) =
            anchor.unwrap_or_else(|| panic!("{ctx}: no frame of the friend's was played"));
        let net = |l: &Link| l.delay_ms + l.jitter_ms;
        let worst = net(&self.scenario.up[1 - m]) + net(&self.scenario.down[m]);
        let mut last: Option<u64> = None;
        let mut decoded = 0;
        for (k, (at, p, depth)) in played.iter().enumerate() {
            assert!(
                *depth <= MAX_FRAMES + 1,
                "{ctx}: the buffer held {depth} frames"
            );
            let Played::Packet { ts, opus } = p else {
                continue;
            };
            decoded += 1;
            assert!(
                *ts >= ts0 && (ts - ts0) % FRAME as u64 == 0,
                "{ctx}: an RTP time off the frame grid"
            );
            let index = i0 + (ts - ts0) / FRAME as u64;
            let (sent_at, bytes) = sent
                .get(&index)
                .unwrap_or_else(|| panic!("{ctx}: frame {index} was played but never sent"));
            assert_eq!(*bytes, opus, "{ctx}: frame {index} is not what was sent");
            assert!(
                last.is_none_or(|l| index > l),
                "{ctx}: frame {index} after {last:?}"
            );
            last = Some(index);
            let delay = *at - *sent_at;
            assert!(
                delay <= Duration::from_millis(worst + 220),
                "{ctx}: frame {index} played {delay:?} after it was sent"
            );
            // A decoded frame of a steady tone is never silent (after the
            // codec's first frames).
            let rms = (heard[k].iter().map(|v| v * v).sum::<f32>() / FRAME as f32).sqrt();
            assert!(
                decoded < 5 || rms > 0.05,
                "{ctx}: decoded frame {index} is silent ({rms})"
            );
        }
        // Silence only where a frame was concealed.
        for (k, (_, p, _)) in played.iter().enumerate() {
            if heard[k].iter().all(|v| *v == 0.0) {
                assert!(
                    !matches!(p, Played::Packet { .. }) || k < 5,
                    "{ctx}: a silent frame that was not concealed"
                );
            }
        }
        Report {
            decoded,
            concealed,
            late: stats.late,
        }
    }

    /// What member `m` hears of the friend, 20 ms at a time: when (ms into
    /// the call), whether it is the friend's own frame (else concealed or
    /// rebuilt), how loud, and how long after the friend said it.
    fn listen(&self, m: usize) -> Vec<Heard> {
        let played = &self.cores[m].trace.played;
        let sent: HashMap<u64, (Instant, &Vec<u8>)> = self.cores[1 - m]
            .trace
            .sent
            .iter()
            .map(|(i, t, o)| (*i, (*t, o)))
            .collect();
        let mut by_bytes: HashMap<&Vec<u8>, Vec<u64>> = HashMap::new();
        for (i, (_, o)) in &sent {
            by_bytes.entry(o).or_default().push(*i);
        }
        let anchor = played.iter().find_map(|(_, p, _)| match p {
            Played::Packet { ts, opus } => match by_bytes.get(opus).map(Vec::as_slice) {
                Some([i]) => Some((*ts, *i)),
                _ => None,
            },
            _ => None,
        });
        played
            .iter()
            .zip(&self.heard[m])
            .map(|((at, p, _), pcm)| {
                let rms = (pcm.iter().map(|v| v * v).sum::<f32>() / FRAME as f32).sqrt();
                let delay_ms = match (p, anchor) {
                    (Played::Packet { ts, .. }, Some((ts0, i0))) if *ts >= ts0 => sent
                        .get(&(i0 + (ts - ts0) / FRAME as u64))
                        .map(|(t, _)| (*at - *t).as_millis() as u64),
                    _ => None,
                };
                Heard {
                    at_ms: (*at - self.t0).as_millis() as u64,
                    decoded: matches!(p, Played::Packet { .. }),
                    rms,
                    delay_ms,
                }
            })
            .collect()
    }

    fn check(&self) -> [Report; 2] {
        for sdp in &self.signals_sent {
            assert!(
                !sdp.contains("a=candidate"),
                "seed {}: a candidate was sent",
                self.seed
            );
            assert!(
                !sdp.contains("10.0.0."),
                "seed {}: an address was sent",
                self.seed
            );
        }
        [self.check_hearing(0), self.check_hearing(1)]
    }
}

/// 20 ms of what a member heard of the friend ([`Sim::listen`]).
#[derive(Debug, Clone, Copy)]
struct Heard {
    at_ms: u64,
    decoded: bool,
    rms: f32,
    delay_ms: Option<u64>,
}

fn within(h: &[Heard], from: u64, to: u64) -> Vec<Heard> {
    h.iter()
        .filter(|x| (from..to).contains(&x.at_ms))
        .copied()
        .collect()
}

/// The quietest half second heard in [from, to) ms (RMS; the friend's tone
/// is 0.35, concealment fades it).
fn quietest(h: &[Heard], from: u64, to: u64) -> f32 {
    within(h, from, to)
        .chunks_exact(25)
        .map(|c| (c.iter().map(|x| x.rms * x.rms).sum::<f32>() / 25.0).sqrt())
        .fold(f32::INFINITY, f32::min)
}

/// The longest time (ms) in [from, to) with none of the friend's own frames.
fn longest_gap(h: &[Heard], from: u64, to: u64) -> u64 {
    let (mut run, mut longest) = (0u64, 0u64);
    for x in within(h, from, to) {
        run = if x.decoded { 0 } else { run + 20 };
        longest = longest.max(run);
    }
    longest
}

/// How long (ms) after `t` ms the friend's own frames play again.
fn back_after(h: &[Heard], t: u64) -> Option<u64> {
    h.iter()
        .find(|x| x.at_ms >= t && x.decoded)
        .map(|x| x.at_ms - t)
}

/// How long after the friend said it what was heard in [from, to) ms
/// played (ms; the median of the friend's own frames).
fn delay(h: &[Heard], from: u64, to: u64) -> u64 {
    let mut d: Vec<u64> = within(h, from, to)
        .iter()
        .filter_map(|x| x.delay_ms)
        .collect();
    assert!(!d.is_empty(), "nothing of the friend's in {from}..{to} ms");
    d.sort_unstable();
    d[d.len() / 2]
}

#[derive(Debug, Clone, Copy)]
struct Report {
    decoded: u64,
    concealed: u64,
    late: u64,
}

fn seeds(base: u64, default: u64) -> Vec<u64> {
    if let Some(one) = std::env::var("TALK_SIM_SEED")
        .ok()
        .and_then(|s| s.parse().ok())
    {
        return vec![one];
    }
    let n = std::env::var("TALK_SIM_SEEDS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(default);
    (0..n).map(|i| base + i).collect()
}

/// Runs `scenario` for each seed; a failure names its seed.
fn run_seeds(scenario: Scenario, base: u64, default: u64) -> Vec<[Report; 2]> {
    seeds(base, default)
        .into_iter()
        .map(|seed| {
            let mut sim = Sim::new(seed, scenario);
            sim.run();
            sim.check()
        })
        .collect()
}

fn clean(delay_ms: u64) -> Link {
    Link {
        delay_ms,
        ..Link::default()
    }
}

#[test]
fn a_clean_network_plays_every_frame_in_order() {
    let s = Scenario {
        name: "clean",
        up: [clean(15); 2],
        down: [clean(15); 2],
        faults_from_ms: 0,
        faults_until_ms: u64::MAX,
        length_ms: 4_000,
    };
    for r in run_seeds(s, 1, 4) {
        for side in r {
            assert!(side.decoded > 150, "{side:?}");
            assert_eq!(side.concealed, 0, "{side:?}");
            assert_eq!(side.late, 0, "{side:?}");
        }
    }
}

#[test]
fn loss_jitter_reordering_and_duplicates_are_concealed_in_order() {
    let rough = Link {
        loss: 0.05,
        delay_ms: 20,
        jitter_ms: 50,
        duplicate: 0.05,
        ..Link::default()
    };
    let s = Scenario {
        name: "loss, jitter, reordering, duplicates",
        up: [rough; 2],
        down: [rough; 2],
        faults_from_ms: 1_500,
        faults_until_ms: u64::MAX,
        length_ms: 6_000,
    };
    let reports = run_seeds(s, 100, 16);
    // Across the seeds the faults did happen, and were concealed.
    let concealed: u64 = reports.iter().flatten().map(|r| r.concealed).sum();
    assert!(concealed > 0);
}

#[test]
fn burst_loss_is_concealed_and_the_call_goes_on() {
    let bursty = Link {
        loss: 0.01,
        burst_enter: 0.03,
        burst_exit: 0.25,
        delay_ms: 25,
        jitter_ms: 20,
        ..Link::default()
    };
    let s = Scenario {
        name: "burst loss",
        up: [bursty; 2],
        down: [bursty; 2],
        faults_from_ms: 1_500,
        faults_until_ms: u64::MAX,
        length_ms: 6_000,
    };
    let reports = run_seeds(s, 200, 16);
    let concealed: u64 = reports.iter().flatten().map(|r| r.concealed).sum();
    assert!(concealed > 0);
}

/// A's uplink goes dark for a second: B conceals, then hears A again
/// within a second of the end (A's ICE checks were lost too, so str0m first
/// gets a check through: about 0.4 s here); A hears B all along.
#[test]
fn a_one_way_blackhole_is_concealed_and_the_audio_comes_back() {
    let dark = Link {
        delay_ms: 20,
        jitter_ms: 10,
        blackhole: Some((3_000, 4_000)),
        ..Link::default()
    };
    let s = Scenario {
        name: "one-way blackhole",
        up: [dark, clean(20)],
        down: [clean(20); 2],
        faults_from_ms: 1_500,
        faults_until_ms: u64::MAX,
        length_ms: 6_000,
    };
    for seed in seeds(300, 8) {
        let mut sim = Sim::new(seed, s);
        sim.run();
        let [a, b] = sim.check();
        assert!(
            b.concealed >= 45,
            "seed {seed}: B concealed only {} frames",
            b.concealed
        );
        assert!(
            a.concealed <= 2,
            "seed {seed}: A should hear B throughout ({a:?})"
        );
        // B plays A's frames again soon after the blackhole ends.
        let back = sim.cores[1]
            .trace
            .played
            .iter()
            .filter(|(at, p, _)| {
                matches!(p, Played::Packet { .. }) && *at >= sim.t0 + Duration::from_millis(4_000)
            })
            .map(|(at, _, _)| *at)
            .next()
            .unwrap_or_else(|| panic!("seed {seed}: B never heard A again"));
        assert!(
            back - (sim.t0 + Duration::from_millis(4_000)) <= Duration::from_millis(1_000),
            "seed {seed}: A was back after {:?}",
            back - (sim.t0 + Duration::from_millis(4_000))
        );
    }
}

/// A's network goes away for 7 s (both directions): its core says
/// `Reconnecting` once the server has been quiet for 5 s, never
/// `CannotConnect`; a replacement made while still dark does not connect,
/// one made after does: a new session, B hears A again within a second and
/// a half of it, A hears B, and every frame still opens (the SFrame counter
/// went on across the sessions).
#[test]
fn a_long_outage_is_lost_then_replaced_and_the_audio_comes_back() {
    let dark = Link {
        delay_ms: 20,
        jitter_ms: 5,
        blackhole: Some((3_000, 10_000)),
        ..Link::default()
    };
    let s = Scenario {
        name: "outage then replacement",
        up: [dark, clean(20)],
        down: [dark, clean(20)],
        faults_from_ms: 1_500,
        faults_until_ms: u64::MAX,
        length_ms: 16_000,
    };
    for seed in seeds(400, 6) {
        let mut sim = Sim::new(seed, s);
        // As the call machine would: 2 s after the loss, then 4 s later.
        sim.replace_at = vec![(9_000, 0), (11_000, 0)];
        sim.run();
        let a = &sim.events[0];
        let lost = a
            .iter()
            .position(|e| *e == crate::Event::State(ChannelState::Reconnecting))
            .unwrap_or_else(|| panic!("seed {seed}: A never lost it: {a:?}"));
        assert!(
            a[lost..].contains(&crate::Event::State(ChannelState::Connected)),
            "seed {seed}: A never came back: {:?} {:?} {:?}",
            &a[lost..],
            sim.cores[0].stats(),
            sim.cores[1].stats()
        );
        assert!(
            !a.iter()
                .any(|e| matches!(e, crate::Event::Error(ChannelError::CannotConnect))),
            "seed {seed}"
        );
        assert_eq!(sim.cores[0].state(), ChannelState::Connected);
        assert_eq!(sim.replacements, 2, "seed {seed}");
        let back_at = sim.t0 + Duration::from_millis(11_000);
        let back = |m: usize| {
            sim.cores[m]
                .trace
                .played
                .iter()
                .filter(|(at, p, _)| matches!(p, Played::Packet { .. }) && *at >= back_at)
                .map(|(at, _, _)| *at - back_at)
                .next()
        };
        for m in 0..2 {
            let after = back(m).unwrap_or_else(|| panic!("seed {seed}: {m} never heard again"));
            assert!(
                after <= Duration::from_millis(1_500),
                "seed {seed}: {m} heard again after {after:?}"
            );
            let st = sim.cores[m].stats();
            assert_eq!(st.decrypt_failures, 0, "seed {seed}: {m} {st:?}");
            assert_eq!(st.replayed, 0, "seed {seed}: {m} {st:?}");
        }
        // B kept its session (it never lost the server): only A replaced.
        assert!(
            !sim.events[1].contains(&crate::Event::State(ChannelState::Reconnecting)),
            "seed {seed}"
        );
    }
}

/// The SFU (faulty, or hostile) sends every frame twice in packets of its
/// own: SRTP takes them as new packets, so SFrame's counter is what refuses
/// the copies; each frame is still played once, in order.
#[test]
fn frames_the_sfu_sends_twice_are_played_once() {
    let s = Scenario {
        name: "the SFU sends every frame twice",
        up: [clean(15); 2],
        down: [clean(15); 2],
        faults_from_ms: 0,
        faults_until_ms: u64::MAX,
        length_ms: 4_000,
    };
    for seed in seeds(400, 2) {
        let mut sim = Sim::new(seed, s);
        sim.sfu.set_replay(true);
        sim.run();
        let [a, b] = sim.check();
        for (m, side) in [a, b].into_iter().enumerate() {
            let stats = sim.cores[m].stats();
            assert!(stats.replayed > 150, "seed {seed}: {stats:?}");
            assert_eq!(side.concealed, 0, "seed {seed}: {side:?}");
        }
    }
}

#[test]
fn the_random_source_is_the_same_for_the_same_seed() {
    let (mut a, mut b) = (Rng(7), Rng(7));
    let xs: Vec<u64> = (0..5).map(|_| a.next()).collect();
    let ys: Vec<u64> = (0..5).map(|_| b.next()).collect();
    assert_eq!(xs, ys);
    assert!(!Rng(1).chance(0.0));
    assert_eq!(Rng(1).upto(0), 0);
    assert!(Rng(3).upto(5) <= 5);
}

// What a person would notice on a network that is bad in one way (after a
// clean start, so the call connects first): the friend is still heard
// (every half second at least so loud: the tone is 0.35, concealment fades
// it), the longest stretch with none of the friend's own sound, how soon
// the friend is back after a fault, and a delay that does not keep growing
// (compared with the clean start's). Seeded: `TALK_SIM_SEEDS` runs more.

/// One clean direction of `delay_ms`.
fn plain(delay_ms: u64) -> Link {
    Link {
        delay_ms,
        ..Link::default()
    }
}

fn scenario(name: &'static str, link: Link, faults: (u64, u64), length_ms: u64) -> Scenario {
    Scenario {
        name,
        up: [link; 2],
        down: [link; 2],
        faults_from_ms: faults.0,
        faults_until_ms: faults.1,
        length_ms,
    }
}

/// 5% and 20% of the packets lost at random, both ways: the friend is heard
/// all along, no stretch of silence longer than a moment, the delay as at
/// the start.
#[test]
fn random_loss_of_5_and_20_percent_keeps_the_friend_heard() {
    for (loss, bar, gap_ms) in [(0.05, 0.3, 60), (0.20, 0.2, 200)] {
        let link = Link { loss, ..plain(30) };
        for seed in seeds(500, 4) {
            let mut sim = Sim::new(
                seed,
                scenario("random loss", link, (1_500, u64::MAX), 10_000),
            );
            sim.run();
            sim.check();
            for m in 0..2 {
                let h = sim.listen(m);
                let ctx = format!("{loss} lost, seed {seed}, member {m}");
                let level = quietest(&h, 1_500, 10_000);
                assert!(level >= bar, "{ctx}: a half second at {level:.3}");
                let gap = longest_gap(&h, 1_500, 10_000);
                assert!(
                    gap <= gap_ms,
                    "{ctx}: {gap} ms with nothing of the friend's"
                );
                let (start, end) = (delay(&h, 500, 1_500), delay(&h, 8_000, 10_000));
                assert!(
                    end <= start + 20,
                    "{ctx}: the delay went from {start} to {end} ms"
                );
            }
        }
    }
}

/// A's uplink drops everything for 300 ms: B hears the gap, then A again at
/// once (as soon as A's next frame can arrive), at the delay of before; A
/// hears B all along.
#[test]
fn a_300_ms_burst_of_loss_and_the_friend_is_back_at_once() {
    for seed in seeds(600, 4) {
        let dark = Link {
            blackhole: Some((4_000, 4_300)),
            ..plain(30)
        };
        let mut sim = Sim::new(
            seed,
            Scenario {
                up: [dark, plain(30)],
                down: [plain(30); 2],
                ..scenario("300 ms burst", plain(30), (1_500, u64::MAX), 8_000)
            },
        );
        sim.run();
        sim.check();
        let (a, b) = (sim.listen(0), sim.listen(1));
        let ctx = format!("seed {seed}");
        let usual = delay(&b, 500, 1_500);
        let back = back_after(&b, 4_300).unwrap_or_else(|| panic!("{ctx}: B never heard A again"));
        assert!(
            back <= usual + 40,
            "{ctx}: A was back {back} ms after the burst (delay {usual})"
        );
        let gap = longest_gap(&b, 1_500, 8_000);
        assert!(gap <= 300 + 40, "{ctx}: B heard nothing of A for {gap} ms");
        assert!(
            delay(&b, 5_000, 8_000) <= usual + 20,
            "{ctx}: B's delay grew"
        );
        assert!(quietest(&b, 5_000, 8_000) >= 0.3, "{ctx}");
        assert_eq!(
            longest_gap(&a, 1_500, 8_000),
            0,
            "{ctx}: A heard B all along"
        );
    }
}

/// ±40 ms of jitter for 6 s (40 to 120 ms each way, so packets also come
/// out of order), then a calm network: the friend is heard all along, the
/// delay grows only as much as the jitter needs, and comes back down once
/// the network is calm. (Before, it kept the delay the jitter had needed for
/// the rest of the call: 240 ms instead of 140.)
#[test]
fn jitter_of_40_ms_then_a_calm_network_brings_the_delay_back_down() {
    let jittery = Link {
        jitter_ms: 80,
        ..plain(40)
    };
    for seed in seeds(700, 4) {
        let mut sim = Sim::new(
            seed,
            scenario("jitter then calm", jittery, (1_500, 7_500), 16_000),
        );
        sim.run();
        sim.check();
        for m in 0..2 {
            let h = sim.listen(m);
            let ctx = format!("seed {seed}, member {m}");
            let level = quietest(&h, 1_500, 16_000);
            assert!(level >= 0.2, "{ctx}: a half second at {level:.3}");
            // The buffer grows a frame for each late packet: the first big
            // delays cost a few frames in a row (at most 160 ms in 24 seeds).
            let gap = longest_gap(&h, 1_500, 16_000);
            assert!(gap <= 200, "{ctx}: {gap} ms with nothing of the friend's");
            let usual = delay(&h, 500, 1_500);
            let during = delay(&h, 4_500, 7_500);
            assert!(
                during <= usual + 140,
                "{ctx}: {during} ms with jitter (usually {usual})"
            );
            let calm = delay(&h, 12_000, 16_000);
            assert!(
                calm <= usual + 40,
                "{ctx}: {calm} ms once calm again (usually {usual})"
            );
        }
    }
}

/// Packets out of order (up to 30 ms apart, more than a frame) and one in
/// five twice, nothing lost: every frame is played, once, in order.
#[test]
fn reordered_and_duplicated_packets_are_all_played_once_in_order() {
    let shuffled = Link {
        jitter_ms: 30,
        duplicate: 0.2,
        ..plain(20)
    };
    for seed in seeds(800, 4) {
        let mut sim = Sim::new(
            seed,
            scenario("reordered and twice", shuffled, (1_500, u64::MAX), 8_000),
        );
        sim.run();
        let reports = sim.check();
        for (m, r) in reports.iter().enumerate() {
            let h = sim.listen(m);
            let ctx = format!("seed {seed}, member {m}: {r:?}");
            assert_eq!(
                longest_gap(&h, 1_500, 8_000),
                0,
                "{ctx}: a frame was missed"
            );
            assert!(quietest(&h, 1_500, 8_000) >= 0.3, "{ctx}");
            assert!(
                delay(&h, 6_000, 8_000) <= delay(&h, 500, 1_500) + 60,
                "{ctx}"
            );
        }
    }
}

/// A's network goes away mid-call (Wi-Fi to a phone's hotspot): its old
/// address is dead both ways. A says Reconnecting once the server has been
/// quiet for 5 s; the call machine's replacement 2 s later, from A's new
/// address, brings both back within a second and a half, at the usual delay,
/// every frame opening, and no address in what was sent. (Both hear nothing
/// for those 7 s or so.)
#[test]
fn a_network_switch_mid_call_and_both_are_heard_again_on_the_new_address() {
    for seed in seeds(900, 4) {
        let mut sim = Sim::new(
            seed,
            scenario("network switch", plain(30), (0, u64::MAX), 16_000),
        );
        sim.switch_at = vec![(4_000, 0)];
        sim.replace_at = vec![(11_000, 0)];
        sim.run();
        // (A replacement stops the playing until the friend's new track comes, so
        // `check`'s "a frame every 20 ms" does not hold across it.)
        for m in 0..2 {
            let st = sim.cores[m].stats();
            assert_eq!(
                (st.decrypt_failures, st.replayed),
                (0, 0),
                "seed {seed}: {st:?}"
            );
        }
        for sdp in &sim.signals_sent {
            assert!(
                !sdp.contains("a=candidate") && !sdp.contains("10."),
                "seed {seed}: {sdp}"
            );
        }
        let ctx = format!("seed {seed}");
        let lost = sim.events[0]
            .iter()
            .position(|e| *e == crate::Event::State(ChannelState::Reconnecting))
            .unwrap_or_else(|| panic!("{ctx}: A never said it lost the call"));
        assert!(
            sim.events[0][lost..].contains(&crate::Event::State(ChannelState::Connected)),
            "{ctx}: A never came back"
        );
        assert_eq!(sim.replacements, 1, "{ctx}");
        assert!(
            sim.addrs[0].ip() != addr("10.0.0.1:5000").ip(),
            "{ctx}: a new address"
        );
        for m in 0..2 {
            let h = sim.listen(m);
            let ctx = format!("{ctx}, member {m}");
            let back = back_after(&h, 11_000).unwrap_or_else(|| panic!("{ctx}: never heard again"));
            assert!(
                back <= 1_500,
                "{ctx}: heard again {back} ms after the replacement"
            );
            assert!(quietest(&h, 13_000, 16_000) >= 0.3, "{ctx}");
            assert!(
                delay(&h, 13_000, 16_000) <= delay(&h, 500, 1_500) + 40,
                "{ctx}"
            );
        }
    }
}

/// A's microphone gives nothing for 400 ms and goes on with its next frame
/// (a microphone that took its time to open): A's frames now run 400 ms
/// behind B's playing for good. B hears A again within half a second, and
/// then at the usual delay.
#[test]
fn a_friend_whose_sound_falls_behind_is_heard_again_soon() {
    for seed in seeds(1_000, 4) {
        let mut sim = Sim::new(
            seed,
            scenario("falls behind", plain(30), (0, u64::MAX), 10_000),
        );
        sim.mic_pause = Some((0, 4_000, 4_400));
        sim.run();
        sim.check();
        let b = sim.listen(1);
        let ctx = format!("seed {seed}");
        let back = back_after(&b, 4_400).unwrap_or_else(|| panic!("{ctx}: B never heard A again"));
        assert!(
            back <= 500,
            "{ctx}: A was back {back} ms after its microphone"
        );
        assert!(quietest(&b, 5_500, 10_000) >= 0.3, "{ctx}");
        assert!(
            delay(&b, 8_000, 10_000) <= delay(&b, 500, 1_500) + 40,
            "{ctx}"
        );
    }
}

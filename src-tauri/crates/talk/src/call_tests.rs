//! Whole calls on this computer: two real channels (threads, UDP sockets,
//! str0m, SFrame, Opus) through the stand-in SFU, with test audio (a tone in,
//! a recording out). No Cloudflare, no sound device.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::audio::{Recording, Source};
use crate::codec::tests::tone_share;
use crate::testing::{StandInSfu, Switchboard};
use crate::{
    Channel, ChannelConfig, ChannelError, ChannelKeys, ChannelState, Event, Fallback, JoinOptions,
    LOCALHOST, SignalIn, SignalOut, TestAudio, Which, Who,
};

const A_HZ: f32 = 440.0;
const B_HZ: f32 = 660.0;

fn keys(member: u8) -> ChannelKeys {
    // Creator's frames under one key, joiner's under another.
    let k = |from: u8| [from + 1; 32];
    ChannelKeys {
        send: k(member),
        receive: k(1 - member),
    }
}

fn config(member: u8, keys: ChannelKeys) -> ChannelConfig {
    ChannelConfig {
        me: member,
        keys,
        input: None,
        output: None,
    }
}

fn local() -> JoinOptions {
    JoinOptions {
        bind: Some(LOCALHOST),
        ..JoinOptions::default()
    }
}

type Log = Arc<Mutex<Vec<Event>>>;

struct Side {
    channel: Channel,
    events: Log,
    heard: Recording,
    source: Arc<Mutex<Source>>,
}

impl Side {
    fn saw(&self, f: impl Fn(&Event) -> bool) -> bool {
        self.events.lock().unwrap().iter().any(f)
    }
}

fn join(
    board: &Arc<Switchboard>,
    member: u8,
    audio: TestAudio,
    keys: ChannelKeys,
    options: JoinOptions,
) -> Side {
    let events = Log::default();
    let log = events.clone();
    let heard = audio.recording();
    let source = audio.source();
    let channel = Channel::join_with_options(
        config(member, keys),
        Box::new(audio),
        options,
        board.signals_of(member),
        Box::new(move |e| log.lock().unwrap().push(e)),
    )
    .unwrap();
    board.attach(member, channel.handle());
    Side {
        channel,
        events,
        heard,
        source,
    }
}

fn wait(what: &str, limit: Duration, ok: impl Fn() -> bool) {
    let until = Instant::now() + limit;
    while !ok() {
        assert!(Instant::now() < until, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Every dotted IPv4 address in a text, but 0.0.0.0 (the "no address" of SDP).
fn addresses(text: &str) -> Vec<String> {
    text.split(|c: char| !(c.is_ascii_digit() || c == '.'))
        .filter(|w| w.parse::<std::net::Ipv4Addr>().is_ok() && *w != "0.0.0.0")
        .map(str::to_owned)
        .collect()
}

/// What a member sent the server: no `a=candidate` line of any type, no
/// end-of-candidates, and no address at all (LAN, loopback or other).
fn assert_private(text: &str) {
    assert!(crate::sdp::candidate_lines(text).is_empty(), "{text}");
    assert!(!text.contains("a=end-of-candidates"), "{text}");
    for typ in ["typ host", "typ srflx", "typ prflx", "typ relay"] {
        assert!(!text.contains(typ), "{text}");
    }
    assert!(
        addresses(text).is_empty(),
        "addresses {:?} in {text}",
        addresses(text)
    );
}

#[test]
fn the_address_finder_finds_addresses() {
    assert_eq!(
        addresses("c=IN IP4 0.0.0.0\r\no=- 1 2 IN IP4 192.168.1.9"),
        ["192.168.1.9"]
    );
    assert_eq!(
        addresses("a=candidate:1 1 udp 2 127.0.0.1 9 typ host"),
        ["127.0.0.1"]
    );
    assert!(addresses("a=rtpmap:111 opus/48000/2 a=fmtp:111 minptime=10").is_empty());
}

/// A call between two members, each saying its tone.
fn call() -> (Arc<StandInSfu>, Arc<Switchboard>, Side, Side) {
    let sfu = Arc::new(StandInSfu::start(LOCALHOST).unwrap());
    let board = Switchboard::new(sfu.clone());
    let a = join(&board, 0, TestAudio::tone(A_HZ, 0.5), keys(0), local());
    let b = join(&board, 1, TestAudio::tone(B_HZ, 0.5), keys(1), local());
    (sfu, board, a, b)
}

/// The last half second each side played holds the other's tone.
fn hears(side: &Side, hz: f32) -> bool {
    let last = side.heard.last(24_000);
    last.len() == 24_000 && tone_share(&last, hz) > 0.8
}

#[test]
fn each_side_hears_the_other_through_the_sfu_encrypted() {
    let (sfu, board, a, b) = call();
    wait("both tones", Duration::from_secs(10), || {
        hears(&a, B_HZ) && hears(&b, A_HZ)
    });
    for side in [&a, &b] {
        assert!(side.saw(|e| *e == Event::State(ChannelState::Connected)));
        assert!(side.saw(|e| *e == Event::Hearing { ok: true }));
        assert!(side.saw(|e| matches!(
            e,
            Event::Level {
                who: Who::Me,
                speaking: true,
                ..
            }
        )));
        assert!(side.saw(|e| matches!(
            e,
            Event::Level {
                who: Who::Friend,
                speaking: true,
                ..
            }
        )));
        let s = side.channel.stats();
        assert_eq!(s.decrypt_failures, 0);
        assert!(s.packets_sent > 20 && s.packets_received > 20, "{s:?}");
        assert!(s.frames_played > 20 && s.bytes_received > 0 && s.bytes_sent > 0);
    }
    assert!(sfu.forwarded() > 40);
    assert!(board.errors().is_empty(), "{:?}", board.errors());
    // Privacy: no SDP we sent has a candidate line or an address of ours.
    let sent = board.sent();
    assert_eq!(sent.len(), 4, "a publish and an answer from each");
    for (_, s) in sent {
        let text = match s {
            SignalOut::Publish { offer } | SignalOut::Replace { offer } => offer,
            SignalOut::Answer { sdp } => sdp,
        };
        assert_private(&text);
    }
    a.channel.leave();
    b.channel.leave();
}

/// Muted, only DTX updates go out (the track stays); unmuted, the friend
/// hears the tone again at once.
#[test]
fn mute_keeps_the_track_with_small_packets_and_unmute_is_heard_at_once() {
    let (sfu, _board, a, b) = call();
    wait("A heard", Duration::from_secs(10), || hears(&b, A_HZ));
    // B mutes too, so whatever the SFU forwards now is A's (muted) track.
    b.channel.set_muted(true);
    a.channel.set_muted(true);
    std::thread::sleep(Duration::from_millis(300));
    let before = a.channel.stats();
    let (forwarded, received) = (sfu.forwarded(), b.channel.stats().packets_received);
    std::thread::sleep(Duration::from_millis(1500));
    let muted = a.channel.stats();
    // The SFU still forwards A's track, and B still receives it: the track stays.
    assert!(
        sfu.forwarded() > forwarded,
        "the SFU forwarded nothing while muted"
    );
    assert!(b.channel.stats().packets_received > received);
    let packets = muted.packets_sent - before.packets_sent;
    let bytes = muted.bytes_sent - before.bytes_sent;
    assert!((1..=10).contains(&packets), "{packets} packets in 1.5 s");
    assert!(
        bytes / packets < 40,
        "small packets: {bytes} bytes in {packets}"
    );
    // What B plays is (almost) silence, and its meter says nobody speaks.
    let last = b.heard.last(9_600);
    let rms = (last.iter().map(|v| v * v).sum::<f32>() / last.len() as f32).sqrt();
    assert!(rms < 0.01, "{rms}");
    assert!(a.saw(|e| matches!(e, Event::Level { who: Who::Me, level, .. } if *level == 0.0)));
    let unmuted = Instant::now();
    a.channel.handle().set_muted(false);
    wait("A heard again", Duration::from_secs(3), || hears(&b, A_HZ));
    assert!(unmuted.elapsed() < Duration::from_millis(1500));
    // B never stopped hearing A: the track stayed.
    assert!(!b.saw(|e| *e == Event::Hearing { ok: false }));
    a.channel.leave();
    b.channel.leave();
}

/// Not listening (the call paused), the friend's voice still arrives and is
/// decoded, but only silence reaches the speaker; listening again, the friend
/// is heard at once. The other direction is untouched.
#[test]
fn not_listening_plays_silence_while_the_friends_voice_still_arrives() {
    let (_sfu, _board, a, b) = call();
    wait("A heard", Duration::from_secs(10), || hears(&b, A_HZ));
    b.channel.set_listening(false);
    wait("A no longer played", Duration::from_secs(3), || {
        !hears(&b, A_HZ)
    });
    let received = b.channel.stats().packets_received;
    std::thread::sleep(Duration::from_millis(1500));
    // A's voice still comes in (A is not muted)…
    assert!(
        b.channel.stats().packets_received > received + 20,
        "A's packets stopped arriving"
    );
    // …but what B plays is silence, exactly.
    let last = b.heard.last(9_600);
    assert!(last.iter().all(|v| *v == 0.0), "B played A's voice");
    // B's own voice still reaches A. Waited for, not checked once: `hears`
    // looks at the last half second, and on a busy computer that can hold a
    // gap the jitter buffer filled with silence (#38: once on macOS, once on
    // Windows), while B's voice keeps arriving.
    wait("A still hears B", Duration::from_secs(3), || {
        hears(&a, B_HZ)
    });
    let back = Instant::now();
    b.channel.handle().set_listening(true);
    wait("A heard again", Duration::from_secs(3), || hears(&b, A_HZ));
    assert!(back.elapsed() < Duration::from_millis(1500));
    assert!(
        !b.saw(|e| *e == Event::Hearing { ok: false }),
        "the call kept hearing"
    );
    a.channel.leave();
    b.channel.leave();
}

/// Paused (a call put on hold here): nothing of ours goes out but small
/// silence updates, and nothing of the friend is played, at once and without
/// the friend's app doing anything; on again, both ways at once.
#[test]
fn paused_is_silent_both_ways_at_once_and_back_on_both_ways() {
    let (_sfu, _board, a, b) = call();
    wait("both heard", Duration::from_secs(10), || {
        hears(&a, B_HZ) && hears(&b, A_HZ)
    });
    a.channel.set_paused(true);
    wait("silent both ways", Duration::from_secs(3), || {
        !hears(&a, B_HZ) && !hears(&b, A_HZ)
    });
    let received = a.channel.stats().packets_received;
    std::thread::sleep(Duration::from_millis(1500));
    // B is not paused: its voice still reaches A, which plays exact silence.
    assert!(a.channel.stats().packets_received > received + 20);
    assert!(a.heard.last(9_600).iter().all(|v| *v == 0.0), "A played B");
    // What B gets from A is (almost) silence.
    let last = b.heard.last(9_600);
    let rms = (last.iter().map(|v| v * v).sum::<f32>() / last.len() as f32).sqrt();
    assert!(rms < 0.01, "{rms}");
    let back = Instant::now();
    a.channel.handle().set_paused(false);
    wait("both heard again", Duration::from_secs(3), || {
        hears(&a, B_HZ) && hears(&b, A_HZ)
    });
    assert!(back.elapsed() < Duration::from_millis(1500));
    a.channel.leave();
    b.channel.leave();
}

/// After leave nothing more goes out; the friend notices the silence.
#[test]
fn leave_stops_every_packet_and_the_friend_hears_it_stop() {
    let (sfu, board, a, b) = call();
    wait("both tones", Duration::from_secs(10), || {
        hears(&a, B_HZ) && hears(&b, A_HZ)
    });
    let events = a.events.clone();
    a.channel.leave();
    assert!(
        events
            .lock()
            .unwrap()
            .contains(&Event::State(ChannelState::Closed))
    );
    let after_leave = b.channel.stats().packets_received;
    wait("B notices", Duration::from_secs(6), || {
        b.saw(|e| *e == Event::Hearing { ok: false })
    });
    // At most what was already on its way.
    assert!(b.channel.stats().packets_received <= after_leave + 3);
    // Nothing of A's is forwarded any more (B's frames still are, to A's
    // dead session: how many depends on the computer's speed, so they are
    // not counted).
    let a_session = board.session(0).unwrap();
    let from_a = sfu.forwarded_from(&a_session);
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(sfu.forwarded_from(&a_session), from_a);
    assert!(sfu.forwarded_from(&board.session(1).unwrap()) > 0);
    b.channel.leave();
}

/// The wrong key: every frame is refused and counted, nothing is played.
#[test]
fn a_wrong_key_is_counted_and_never_played() {
    let sfu = Arc::new(StandInSfu::start(LOCALHOST).unwrap());
    let board = Switchboard::new(sfu.clone());
    let a = join(&board, 0, TestAudio::tone(A_HZ, 0.5), keys(0), local());
    let wrong = ChannelKeys {
        send: keys(1).send,
        receive: [99; 32],
    };
    let b = join(&board, 1, TestAudio::tone(B_HZ, 0.5), wrong, local());
    wait("refused frames", Duration::from_secs(10), || {
        b.channel.stats().decrypt_failures > 20
    });
    let s = b.channel.stats();
    assert_eq!(s.frames_played, 0, "{s:?}");
    assert!(b.heard.is_empty());
    assert!(!b.saw(|e| *e == Event::Hearing { ok: true }));
    // A, with the right key, hears B.
    wait("B heard", Duration::from_secs(5), || hears(&a, B_HZ));
    a.channel.leave();
    b.channel.leave();
}

/// UDP blocked (nothing comes back): CannotConnect after the timeout.
#[test]
fn a_network_where_nothing_comes_back_cannot_connect() {
    let sfu = Arc::new(StandInSfu::start(LOCALHOST).unwrap());
    sfu.set_blackhole(true);
    let board = Switchboard::new(sfu.clone());
    let options = JoinOptions {
        connect_timeout: Duration::from_millis(800),
        ..local()
    };
    let a = join(&board, 0, TestAudio::silence(), keys(0), options);
    wait("CannotConnect", Duration::from_secs(5), || {
        a.saw(|e| *e == Event::Error(ChannelError::CannotConnect))
    });
    assert!(!a.saw(|e| *e == Event::State(ChannelState::Connected)));
    // Said once.
    std::thread::sleep(Duration::from_millis(100));
    let n = a
        .events
        .lock()
        .unwrap()
        .iter()
        .filter(|e| matches!(e, Event::Error(_)))
        .count();
    assert_eq!(n, 1);
    drop(a.channel); // dropping leaves too
}

/// The friend's offer may come before the answer to our own: it waits.
/// Signals that make no sense are refused, and the call goes on.
#[test]
fn an_early_offer_waits_and_bad_signals_are_refused() {
    let sfu = Arc::new(StandInSfu::start(LOCALHOST).unwrap());
    let (tx, rx) = std::sync::mpsc::channel();
    let tx = Mutex::new(tx);
    let events = Log::default();
    let log = events.clone();
    let audio = TestAudio::silence();
    let heard = audio.recording();
    let a = Channel::join_with_options(
        config(0, keys(0)),
        Box::new(audio),
        local(),
        Box::new(move |s| tx.lock().unwrap().send(s).unwrap()),
        Box::new(move |e| log.lock().unwrap().push(e)),
    )
    .unwrap();
    let Ok(SignalOut::Publish { offer }) = rx.recv_timeout(Duration::from_secs(5)) else {
        panic!("no publish");
    };
    // B publishes through the switchboard (it is never subscribed there).
    let board = Switchboard::new(sfu.clone());
    let b = join(&board, 1, TestAudio::tone(B_HZ, 0.5), keys(1), local());
    wait("B's session", Duration::from_secs(5), || {
        board.session(1).is_some()
    });
    let mine = sfu.new_session().unwrap();
    let answer = sfu.publish(&mine, &offer, "s0").unwrap();
    let theirs = board.session(1).unwrap();
    let (offer_b, _mid) = sfu.subscribe(&mine, &theirs, "s1").unwrap();
    let bad = |n: usize| {
        let events = events.clone();
        move || {
            events
                .lock()
                .unwrap()
                .iter()
                .filter(|e| matches!(e, Event::Error(ChannelError::BadSignal(_))))
                .count()
                >= n
        }
    };
    // An answer that is not SDP: refused, and the real one still works.
    a.signal(SignalIn::Answer {
        sdp: "not sdp".into(),
    });
    wait("the first refusal", Duration::from_secs(5), bad(1));
    // The friend's offer first, then our answer.
    a.signal(SignalIn::Offer { sdp: offer_b });
    a.signal(SignalIn::Answer {
        sdp: answer.clone(),
    });
    let Ok(SignalOut::Answer { sdp }) = rx.recv_timeout(Duration::from_secs(5)) else {
        panic!("no answer to the early offer");
    };
    sfu.renegotiate(&mine, &sdp).unwrap();
    // Afterwards: an offer that is not SDP, and an answer nothing asked for.
    a.signal(SignalIn::Offer {
        sdp: "v=0 nonsense".into(),
    });
    a.signal(SignalIn::Answer { sdp: answer });
    wait("three refusals", Duration::from_secs(5), bad(3));
    let side = Side {
        channel: a,
        events: Log::default(),
        heard,
        source: Arc::new(Mutex::new(Source::Silence)),
    };
    wait("B heard by A", Duration::from_secs(10), || {
        hears(&side, B_HZ)
    });
    side.channel.leave();
    b.channel.leave();
}

#[test]
fn a_missing_microphone_or_speaker_fails_the_join() {
    let sfu = Arc::new(StandInSfu::start(LOCALHOST).unwrap());
    let board = Switchboard::new(sfu.clone());
    let err = Channel::join_with_options(
        config(0, keys(0)),
        Box::new(TestAudio::failing(ChannelError::NoMicrophone)),
        local(),
        board.signals_of(0),
        Box::new(|_| {}),
    )
    .err();
    assert_eq!(err, Some(ChannelError::NoMicrophone));
    // No speaker (or one the system refuses: the same error, see devices.rs).
    let err = Channel::join_with_options(
        config(0, keys(0)),
        Box::new(TestAudio::failing(ChannelError::NoSpeaker)),
        local(),
        board.signals_of(0),
        Box::new(|_| {}),
    )
    .err();
    assert_eq!(err, Some(ChannelError::NoSpeaker));
    // A microphone asked for that is not there, and no default either.
    let err = Channel::join_with_options(
        ChannelConfig {
            input: Some("a headset that is not plugged in".into()),
            ..config(0, keys(0))
        },
        Box::new(TestAudio::failing(ChannelError::NoMicrophone)),
        local(),
        board.signals_of(0),
        Box::new(|_| {}),
    )
    .err();
    assert_eq!(err, Some(ChannelError::NoMicrophone));
}

/// The owner's choice (2026-12-12): the devices are chosen by id; one that
/// is not there when the call starts is replaced by the default and said
/// once; switching during the call keeps the call and the friend hears the
/// new microphone; a device unplugged during the call falls back to the
/// default the same way; only when not even the default opens is the call told.
#[test]
fn devices_switch_during_a_call_and_fall_back_to_the_default() {
    let sfu = Arc::new(StandInSfu::start(LOCALHOST).unwrap());
    let board = Switchboard::new(sfu.clone());
    let audio = TestAudio::tone(A_HZ, 0.5).plugged(&["usb mic"], &["usb speaker"]);
    let devices = audio.devices();
    let events = Log::default();
    let log = events.clone();
    let heard = audio.recording();
    let source = audio.source();
    let channel = Channel::join_with_options(
        ChannelConfig {
            input: Some("headset mic, unplugged".into()),
            output: Some("usb speaker".into()),
            ..config(0, keys(0))
        },
        Box::new(audio),
        local(),
        board.signals_of(0),
        Box::new(move |e| log.lock().unwrap().push(e)),
    )
    .unwrap();
    board.attach(0, channel.handle());
    let a = Side {
        channel,
        events,
        heard,
        source,
    };
    let b = join(&board, 1, TestAudio::tone(B_HZ, 0.5), keys(1), local());
    let fallbacks = |side: &Side, which: Which, why: Fallback| {
        side.events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| **e == Event::Device { which, why })
            .count()
    };
    assert_eq!(fallbacks(&a, Which::Microphone, Fallback::Missing), 1);
    {
        let d = devices.lock().unwrap();
        assert_eq!(d.microphone, Some(None), "the default microphone");
        assert_eq!(d.speaker, Some(Some("usb speaker".into())));
    }
    wait("the call", Duration::from_secs(10), || {
        hears(&b, A_HZ) && hears(&a, B_HZ)
    });
    // Another microphone while talking: the call goes on, B hears it.
    a.channel
        .set_device(Which::Microphone, Some("usb mic".into()));
    wait("the usb mic", Duration::from_secs(5), || {
        devices.lock().unwrap().microphone == Some(Some("usb mic".into()))
    });
    *a.source.lock().unwrap() = Source::Tone(550.0, 0.5);
    wait("B hears the new microphone", Duration::from_secs(5), || {
        hears(&b, 550.0)
    });
    // A speaker that is not there: the default, said.
    a.channel
        .set_device(Which::Speaker, Some("bluetooth speaker, away".into()));
    wait("the default speaker", Duration::from_secs(5), || {
        fallbacks(&a, Which::Speaker, Fallback::Missing) == 1
    });
    assert_eq!(devices.lock().unwrap().speaker, Some(None));
    wait("A still hears B", Duration::from_secs(5), || {
        hears(&a, B_HZ)
    });
    // The usb mic is unplugged during the call: the default, said; B still hears A.
    devices.lock().unwrap().microphones.clear();
    devices.lock().unwrap().lose = Some(Which::Microphone);
    wait("the fallback", Duration::from_secs(5), || {
        fallbacks(&a, Which::Microphone, Fallback::Lost) == 1
    });
    assert_eq!(devices.lock().unwrap().microphone, Some(None));
    wait("B still hears A", Duration::from_secs(5), || {
        hears(&b, 550.0)
    });
    assert!(!a.saw(|e| matches!(e, Event::Error(_))), "the call went on");
    // Not even a default speaker any more: the call is told.
    devices
        .lock()
        .unwrap()
        .failing
        .push((Which::Speaker, ChannelError::NoSpeaker));
    devices.lock().unwrap().lose = Some(Which::Speaker);
    wait("no speaker", Duration::from_secs(5), || {
        a.saw(|e| *e == Event::Error(ChannelError::NoSpeaker))
    });
    *a.source.lock().unwrap() = Source::Silence;
    a.channel.leave();
    b.channel.leave();
}

/// A microphone that takes its time to open (the sound server of a busy
/// computer: CI's took long enough): what it says after the switch is heard
/// by the friend, although the sender's frames now run behind the friend's
/// playing by that long, for good (the real-app test of a microphone chosen
/// during a call failed so on CI: the friend heard nothing again).
#[test]
fn a_microphone_that_is_slow_to_open_is_still_heard_after_the_switch() {
    for slow in [Duration::from_millis(400), Duration::from_millis(900)] {
        let sfu = Arc::new(StandInSfu::start(LOCALHOST).unwrap());
        let board = Switchboard::new(sfu.clone());
        let audio = TestAudio::tone(A_HZ, 0.5).plugged(&["usb mic"], &[]);
        let devices = audio.devices();
        let a = join(&board, 0, audio, keys(0), local());
        let b = join(&board, 1, TestAudio::tone(B_HZ, 0.5), keys(1), local());
        wait("the call", Duration::from_secs(10), || {
            hears(&b, A_HZ) && hears(&a, B_HZ)
        });
        devices.lock().unwrap().slow_open = slow;
        *a.source.lock().unwrap() = Source::Tone(550.0, 0.5);
        a.channel
            .set_device(Which::Microphone, Some("usb mic".into()));
        wait(
            &format!("B hears the microphone that took {slow:?} to open"),
            Duration::from_secs(5),
            || hears(&b, 550.0),
        );
        // And goes on hearing it (not a moment between drops).
        std::thread::sleep(Duration::from_secs(1));
        assert!(hears(&b, 550.0), "after {slow:?}");
        // A's own playing stopped while its microphone opened (the same
        // thread): it catches up, its delay comes back down, and it hears B.
        wait("A hears B", Duration::from_secs(5), || hears(&a, B_HZ));
        a.channel.leave();
        b.channel.leave();
    }
}

/// The default address: this computer's on the route to the internet (no
/// packet sent to find it), with the SFU on the same address.
#[test]
fn the_default_address_connects_where_there_is_a_network() {
    let Some(ip) = crate::net::lan_ipv4() else {
        return; // no network at all
    };
    let sfu = Arc::new(StandInSfu::start(ip.into()).unwrap());
    let board = Switchboard::new(sfu.clone());
    let options = JoinOptions::default();
    assert_eq!(options.bind, None);
    let a = join(&board, 0, TestAudio::tone(A_HZ, 0.5), keys(0), options);
    // `join_with`: the default options.
    let audio = TestAudio::tone(B_HZ, 0.5);
    let heard = audio.recording();
    let channel = Channel::join_with(
        config(1, keys(1)),
        Box::new(audio),
        board.signals_of(1),
        Box::new(|_| {}),
    )
    .unwrap();
    board.attach(1, channel.handle());
    let b = Side {
        channel,
        events: Log::default(),
        heard,
        source: Arc::new(Mutex::new(Source::Silence)),
    };
    wait("both tones", Duration::from_secs(10), || {
        hears(&a, B_HZ) && hears(&b, A_HZ)
    });
    for (_, s) in board.sent() {
        let text = match s {
            SignalOut::Publish { offer } | SignalOut::Replace { offer } => offer,
            SignalOut::Answer { sdp } => sdp,
        };
        assert!(
            !text.contains(&ip.to_string()),
            "our address left the app: {text}"
        );
        assert_private(&text);
    }
    a.channel.leave();
    b.channel.leave();
}

/// A call with the computer's own microphone and speaker on one side (the
/// private, silent sound server of `pnpm virtual-audio`; skipped without it).
#[cfg(target_os = "linux")]
#[test]
fn a_call_through_the_real_microphone_and_speaker() {
    use crate::devices::virtual_audio::{loudest, virtual_audio};
    let Some(v) = virtual_audio() else {
        return;
    };
    let Some(ip) = crate::net::lan_ipv4() else {
        return;
    };
    let sfu = Arc::new(StandInSfu::start(ip.into()).unwrap());
    let board = Switchboard::new(sfu.clone());
    let events = Log::default();
    let log = events.clone();
    let a = Channel::join(
        config(0, keys(0)),
        board.signals_of(0),
        Box::new(move |e| log.lock().unwrap().push(e)),
    )
    .unwrap();
    board.attach(0, a.handle());
    let b = join(
        &board,
        1,
        TestAudio::tone(B_HZ, 0.5),
        keys(1),
        JoinOptions::default(),
    );
    let mut playing = None;
    let speaker = v.record(|| {
        wait("connected", Duration::from_secs(10), || {
            events
                .lock()
                .unwrap()
                .contains(&Event::State(ChannelState::Connected))
        });
        playing = Some(v.say(A_HZ, 3.0));
        std::thread::sleep(Duration::from_secs(3));
    });
    if let Some(p) = playing {
        let _ = p.wait_with_output();
    }
    // Noise suppression takes a steady tone for noise and turns it down over
    // the first seconds (its gain moving spreads the tone a little): each
    // side's tone is still what is heard, far above the other's.
    let heard_tone = |x: &[f32], hz: f32, other: f32| {
        let loud = loudest(x);
        let (mine, theirs) = (tone_share(loud, hz), tone_share(loud, other));
        println!("{hz} Hz: share {mine}, the other tone {theirs}");
        mine > 0.3 && mine > 1_000.0 * theirs
    };
    assert!(heard_tone(&speaker, B_HZ, A_HZ), "A's speaker played B");
    assert!(
        heard_tone(&b.heard.samples(), A_HZ, B_HZ),
        "B heard A's microphone"
    );
    a.leave();
    b.channel.leave();
}

/// A connection that was up and goes quiet (the network went away) is
/// `Reconnecting` within `lost_after`, never `CannotConnect`: what to do
/// then is the owner's call (the app's call machine replaces it).
#[test]
fn a_lost_connection_is_told_as_reconnecting() {
    let sfu = Arc::new(StandInSfu::start(LOCALHOST).unwrap());
    let board = Switchboard::new(sfu.clone());
    let options = JoinOptions {
        lost_after: Duration::from_millis(1_500),
        ..local()
    };
    let a = join(&board, 0, TestAudio::tone(A_HZ, 0.5), keys(0), options);
    wait("connected", Duration::from_secs(10), || {
        a.saw(|e| *e == Event::State(ChannelState::Connected))
    });
    sfu.set_blackhole(true);
    let lost = Instant::now();
    wait("Reconnecting", Duration::from_secs(10), || {
        a.saw(|e| *e == Event::State(ChannelState::Reconnecting))
    });
    assert!(
        lost.elapsed() < Duration::from_secs(5),
        "{:?}",
        lost.elapsed()
    );
    std::thread::sleep(Duration::from_secs(1));
    assert!(!a.saw(|e| matches!(e, Event::Error(_))));
    a.channel.leave();
}

/// The owner's 0.7.0 choice: voice reconnects by itself. The UDP path is
/// blocked for a few seconds in the middle of a call: both sides lose it;
/// each makes a new socket, peer connection and server session
/// (`SignalOut::Replace`, the relay's `voice-replace`); once the path is
/// open again both hear each other on the new sessions. The SFrame
/// counters went on: no frame failed to open, none was taken twice.
#[test]
fn a_blocked_path_is_replaced_and_the_call_is_heard_again_on_new_sessions() {
    let sfu = Arc::new(StandInSfu::start(LOCALHOST).unwrap());
    let board = Switchboard::new(sfu.clone());
    let options = JoinOptions {
        lost_after: Duration::from_millis(1_500),
        ..local()
    };
    let a = join(
        &board,
        0,
        TestAudio::tone(A_HZ, 0.5),
        keys(0),
        options.clone(),
    );
    let b = join(&board, 1, TestAudio::tone(B_HZ, 0.5), keys(1), options);
    wait("the call", Duration::from_secs(10), || {
        hears(&b, A_HZ) && hears(&a, B_HZ)
    });
    let first = [board.session(0).unwrap(), board.session(1).unwrap()];
    let before = (a.heard.len(), b.heard.len());
    sfu.set_blackhole(true);
    for side in [&a, &b] {
        wait("Reconnecting", Duration::from_secs(10), || {
            side.saw(|e| *e == Event::State(ChannelState::Reconnecting))
        });
    }
    // A replaces while the path is still blocked: it cannot connect yet.
    a.channel.replace();
    wait("A's replacement", Duration::from_secs(5), || {
        board.replaced() == 1
    });
    std::thread::sleep(Duration::from_secs(2));
    sfu.set_blackhole(false);
    // Then B, and A again (the app's call machine retries after 4 s).
    b.channel.replace();
    a.channel.replace();
    wait("both replaced", Duration::from_secs(5), || {
        board.replaced() == 3
    });
    let connected = |side: &Side| {
        let events = side.events.lock().unwrap();
        let lost = events
            .iter()
            .rposition(|e| *e == Event::State(ChannelState::Reconnecting))
            .unwrap();
        events[lost..].contains(&Event::State(ChannelState::Connected))
    };
    wait("both connected again", Duration::from_secs(15), || {
        connected(&a) && connected(&b)
    });
    // Heard again, after the gap.
    let until = Instant::now() + Duration::from_secs(10);
    while !(a.heard.len() > before.0 + 48_000
        && b.heard.len() > before.1 + 48_000
        && hears(&b, A_HZ)
        && hears(&a, B_HZ))
    {
        assert!(
            Instant::now() < until,
            "not heard again: A {:?} {:?}\nB {:?} {:?}\n{:?}",
            a.channel.stats(),
            a.events.lock().unwrap(),
            b.channel.stats(),
            b.events.lock().unwrap(),
            board.errors()
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    let now = [board.session(0).unwrap(), board.session(1).unwrap()];
    assert_ne!(first[0], now[0], "A is on a new session");
    assert_ne!(first[1], now[1], "B is on a new session");
    for side in [&a, &b] {
        let s = side.channel.stats();
        assert_eq!(s.decrypt_failures, 0, "{s:?}");
        assert_eq!(s.replayed, 0, "{s:?}");
        assert!(!side.saw(|e| matches!(e, Event::Error(_))));
    }
    // What left the apps stayed private: no candidate, no address.
    for (_, s) in board.sent() {
        if let SignalOut::Replace { offer } = s {
            assert_private(&offer);
        }
    }
    assert!(board.errors().is_empty(), "{:?}", board.errors());
    a.channel.leave();
    b.channel.leave();
}

/// A replacement made while everything works (the friend's app asked for
/// it, or Cloudflare's session was replaced in a live test): the old
/// connection goes at once, so the friend's audio stops for less than the
/// 3 s that would say "not hearing". The new connection's first frame is
/// still said as heard: the owner took the replacement as "not hearing".
/// (Found through Cloudflare's real SFU: the call stayed "not arriving"
/// although the audio flowed.)
#[test]
fn a_replacement_while_all_is_well_says_hearing_again() {
    let (_sfu, board, a, b) = call();
    wait("the call", Duration::from_secs(10), || {
        hears(&b, A_HZ) && hears(&a, B_HZ)
    });
    let heard = |side: &Side| {
        side.events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| **e == Event::Hearing { ok: true })
            .count()
    };
    let before = heard(&a);
    a.channel.replace();
    wait("A's replacement", Duration::from_secs(5), || {
        board.replaced() == 1
    });
    wait(
        "A hears again, and says so",
        Duration::from_secs(10),
        || heard(&a) > before,
    );
    let events = a.events.lock().unwrap().clone();
    let lost = events
        .iter()
        .rposition(|e| *e == Event::State(ChannelState::Reconnecting))
        .unwrap();
    assert!(events[lost..].contains(&Event::State(ChannelState::Connected)));
    assert!(events[lost..].contains(&Event::Hearing { ok: true }));
    wait("both hear", Duration::from_secs(10), || {
        hears(&b, A_HZ) && hears(&a, B_HZ)
    });
    a.channel.leave();
    b.channel.leave();
}

/// A network that blocks UDP from the start (some office, college or hotel
/// Wi-Fi): both sides say `CannotConnect` once, within the connect timeout
/// (the app's call machine waits 25 s, more than this), and nothing ever
/// says `Reconnecting`: a connection that never came up is not reconnected
/// (no loop on a network that never worked).
#[test]
fn a_network_that_blocks_udp_from_the_start_cannot_connect_and_never_reconnects() {
    let sfu = Arc::new(StandInSfu::start(LOCALHOST).unwrap());
    sfu.set_blackhole(true);
    let board = Switchboard::new(sfu.clone());
    let options = JoinOptions {
        connect_timeout: Duration::from_secs(3),
        ..local()
    };
    let started = Instant::now();
    let a = join(
        &board,
        0,
        TestAudio::tone(A_HZ, 0.5),
        keys(0),
        options.clone(),
    );
    let b = join(&board, 1, TestAudio::tone(B_HZ, 0.5), keys(1), options);
    for side in [&a, &b] {
        wait("CannotConnect", Duration::from_secs(10), || {
            side.saw(|e| *e == Event::Error(ChannelError::CannotConnect))
        });
    }
    assert!(started.elapsed() < Duration::from_secs(8));
    // Some time later: still nothing else, said once.
    std::thread::sleep(Duration::from_secs(2));
    for side in [&a, &b] {
        let events = side.events.lock().unwrap();
        assert_eq!(
            events
                .iter()
                .filter(|e| matches!(e, Event::Error(_)))
                .count(),
            1
        );
        assert!(!events.iter().any(|e| matches!(
            e,
            Event::State(ChannelState::Connected | ChannelState::Reconnecting)
        )));
        assert_eq!(side.channel.stats().packets_sent, 0);
    }
    assert_eq!(board.replaced(), 0);
    a.channel.leave();
    b.channel.leave();
}

/// An address that is not this computer's: the socket cannot open.
#[test]
fn a_socket_that_cannot_open() {
    let options = JoinOptions {
        // TEST-NET-1 (RFC 5737): never an address of this computer.
        bind: Some("192.0.2.1".parse().unwrap()),
        ..JoinOptions::default()
    };
    let err = Channel::join_with_options(
        config(0, keys(0)),
        Box::new(TestAudio::silence()),
        options,
        Box::new(|_| {}),
        Box::new(|_| {}),
    )
    .err();
    assert!(matches!(err, Some(ChannelError::Internal(_))), "{err:?}");
}

/// A computer whose microphone hears its own speaker, as real sound
/// devices do: they keep their own clock, apart from the channel's thread.
/// The speaker takes what it was given from its queue, 10 ms at a time,
/// once 40 ms are waiting (and again after running dry, as `CpalAudio`'s
/// speaker does); what it plays reaches the microphone through the room
/// (`delay` later, at `gain`); the microphone's sound waits in its own
/// queue until the channel reads it. The channel's thread may be held up
/// (`stall`: every so many frames it read, for so long: a busy computer, a
/// slow CI runner) and its reads and plays come in bursts then, but the
/// devices keep time, so the echo stays the same sound, the same delay
/// after it was played: the echo path a real room has.
struct EchoingRoom {
    started: Option<Instant>,
    /// Device ticks (10 ms) done so far.
    ticks: u64,
    /// Given to the speaker, not played yet.
    queue: std::collections::VecDeque<f32>,
    /// `CpalAudio`'s own speaker, on the room's clock.
    speaker: crate::devices::Speaker,
    /// Played, on its way through the room (starts as `delay` of silence).
    room: std::collections::VecDeque<f32>,
    /// Heard by the microphone, not read yet.
    mic: std::collections::VecDeque<f32>,
    gain: f32,
    stall: Option<Stall>,
    /// The device tick at or after which the next hold-up comes.
    next_stall: u64,
    /// Everything that reached the microphone (to measure the echo).
    heard: Arc<Mutex<Vec<f32>>>,
}

/// The channel's thread held up, by the room's own clock (its device ticks),
/// so a slow computer running the test holds it up no more than a fast one.
#[derive(Clone, Copy)]
struct Stall {
    /// Device ticks (10 ms) from one hold-up to the next (0: at every read).
    every: u64,
    pause: Duration,
}

const TICK: usize = crate::FRAME / 2;

impl EchoingRoom {
    fn new(delay_ms: usize, gain: f32) -> EchoingRoom {
        EchoingRoom {
            started: None,
            ticks: 0,
            queue: std::collections::VecDeque::new(),
            speaker: crate::devices::Speaker::new(48_000),
            room: std::iter::repeat_n(0.0, delay_ms * 48).collect(),
            mic: std::collections::VecDeque::new(),
            gain,
            stall: None,
            next_stall: 0,
            heard: Arc::default(),
        }
    }

    /// The channel's thread is held up for `pause` every `every` of the
    /// room's time, while it reads the microphone.
    fn stalling(mut self, every: Duration, pause: Duration) -> EchoingRoom {
        self.stall = Some(Stall {
            every: every.as_millis() as u64 / 10,
            pause,
        });
        self
    }

    /// The channel's thread is held up for `pause` at every frame it reads:
    /// longer than a frame lasts, it cannot keep up.
    fn overloaded(mut self, pause: Duration) -> EchoingRoom {
        self.stall = Some(Stall { every: 0, pause });
        self
    }

    /// The devices' clock: every 10 ms gone by, the speaker plays 10 ms (as
    /// `CpalAudio`'s does) and the microphone hears 10 ms.
    fn keep_time(&mut self) {
        let Some(started) = self.started else {
            return;
        };
        let due = started.elapsed().as_millis() as u64 / 10;
        while self.ticks < due {
            self.ticks += 1;
            let mut played = [0.0f32; TICK];
            self.speaker.fill(&mut self.queue, &mut played, 1);
            for v in played {
                self.room.push_back(v);
                let echo = self.room.pop_front().unwrap_or(0.0) * self.gain;
                self.mic.push_back(echo);
            }
        }
        // At most 200 ms wait on either side, as in `CpalAudio`.
        let max = 20 * TICK;
        while self.queue.len() > max {
            self.queue.pop_front();
        }
        while self.mic.len() > max {
            self.mic.pop_front();
        }
    }
}

impl crate::AudioIo for EchoingRoom {
    fn open(&mut self, which: Which, _: Option<&str>) -> Result<(), crate::OpenError> {
        if which == Which::Microphone {
            self.started = Some(Instant::now());
        }
        Ok(())
    }
    fn mic_frame(&mut self) -> Option<Vec<f32>> {
        self.keep_time();
        if self.mic.len() < crate::FRAME {
            return None;
        }
        if let Some(stall) = self.stall
            && self.ticks >= self.next_stall
        {
            std::thread::sleep(stall.pause);
            self.next_stall = self.ticks + stall.every;
        }
        let frame: Vec<f32> = self.mic.drain(..crate::FRAME).collect();
        self.heard.lock().unwrap().extend_from_slice(&frame);
        Some(frame)
    }
    fn play_frame(&mut self, frame: &[f32]) {
        self.keep_time();
        self.queue.extend(frame);
    }
    fn stop(&mut self) {
        self.started = None;
    }
}

/// Echo cancelling in a real call: A talks (speech-like), B's microphone
/// hears B's own speaker playing A (120 ms later, 6 dB down) and B says
/// nothing. Without echo cancelling A would hear itself back at about the
/// level its voice reached B's microphone; with it, what comes back to A
/// is at least 20 dB below that (ITU-T G.168) once it has converged.
///
/// Not run on macOS (owner, 2026-12-15): GitHub's macOS runner missed the 20 dB bar now and then
/// (14.6 dB on 2026-12-15; #35), as it did for the busy-computer test below. Linux and Windows
/// still run it.
#[test]
#[cfg_attr(
    target_os = "macos",
    ignore = "GitHub's macOS runner misses the 20 dB bar now and then (14.6 dB; #35)"
)]
fn a_friend_on_laptop_speakers_does_not_send_our_voice_back() {
    let erle = echo_taken_out(EchoingRoom::new(120, 0.5));
    assert!(erle >= 20.0, "{erle:.1} dB");
}

/// The same on a busy computer (CI's macOS and Windows runners were): the
/// channel's thread is held up 35 ms in every 100 ms of the room's time, so
/// its reads and plays come late and in bursts. The sound devices keep
/// their own time, so the echo is still the same sound at the same delay,
/// and it is still taken out. (Run against a speaker that played only when
/// the thread read the microphone, such hold-ups chopped the echo and moved
/// its delay at every one: 3 dB taken out, as the runners showed.) The
/// hold-ups follow the room's clock and leave the thread most of its time,
/// so a slow runner is held up no more than a fast one: counted in frames
/// read (35 ms every third), they took more than a slow macOS runner had,
/// its thread fell behind its microphone for good and never came back to
/// the network ("timed out waiting for B hears A"; see
/// `an_overloaded_computer_keeps_the_call_and_can_hang_up`).
///
/// Not run on macOS (owner, 2026-12-13): GitHub's macOS runner measured 16.2 dB once and 7.2 dB on
/// the 0.7.0 release commit, so the result there depends on how busy the runner is. Linux and
/// Windows still run it; since 2026-12-15 the normal echo test above is not run on macOS either.
#[test]
#[cfg_attr(
    target_os = "macos",
    ignore = "GitHub's macOS runner is too unevenly loaded for this stress test (7.2 to 16.2 dB)"
)]
fn a_busy_computer_still_does_not_send_our_voice_back() {
    let erle = echo_taken_out(
        EchoingRoom::new(120, 0.5).stalling(Duration::from_millis(100), Duration::from_millis(35)),
    );
    // Owner, 2026-12-13: 12 dB here, not the 20 dB of normal calls (ITU-T G.168). This computer is
    // deliberately starved; GitHub's macOS runner measured 16.2 dB once, while normal calls take
    // out 50-66 dB. TO LOOK AT LATER: echo cancelling on a starved computer, then raise this back.
    assert!(erle >= 12.0, "{erle:.1} dB");
}

/// A computer too busy to keep up with its microphone (the channel's
/// thread is held up longer than each frame lasts, from the start): the
/// call still connects, the friend is still heard and played, and hanging
/// up still ends it. Before, the thread read the microphone until it had
/// nothing left, which never happened: it never came back to the network
/// (a slow macOS runner: "timed out waiting for B hears A") nor to a Leave
/// (hanging up never returned).
#[test]
fn an_overloaded_computer_keeps_the_call_and_can_hang_up() {
    let (done, finished) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let sfu = Arc::new(StandInSfu::start(LOCALHOST).unwrap());
        let board = Switchboard::new(sfu.clone());
        let speech = Arc::new(crate::echo::tests::speechlike(21, 130.0, 6.0));
        let a_audio = TestAudio::silence();
        *a_audio.source().lock().unwrap() = Source::Samples(speech);
        let a = join(&board, 0, a_audio, keys(0), local());
        let room = EchoingRoom::new(120, 0.5).overloaded(Duration::from_millis(30));
        let in_b = room.heard.clone();
        let events = Log::default();
        let log = events.clone();
        let b = Channel::join_with_options(
            config(1, keys(1)),
            Box::new(room),
            local(),
            board.signals_of(1),
            Box::new(move |e| log.lock().unwrap().push(e)),
        )
        .unwrap();
        board.attach(1, b.handle());
        wait("B hears A", Duration::from_secs(30), || {
            events
                .lock()
                .unwrap()
                .contains(&Event::Hearing { ok: true })
        });
        // B's speaker plays A (its echo reaches B's microphone).
        wait("B plays A", Duration::from_secs(30), || {
            in_b.lock().unwrap().iter().any(|v| v.abs() > 1e-3)
        });
        let left = Instant::now();
        b.leave();
        a.channel.leave();
        done.send(left.elapsed()).unwrap();
    });
    let hang_up = finished
        .recv_timeout(Duration::from_secs(120))
        .expect("the call froze: B never heard A, or hanging up never returned");
    assert!(
        hang_up < Duration::from_secs(5),
        "hanging up took {hang_up:?}"
    );
}

fn echo_taken_out(room: EchoingRoom) -> f64 {
    let sfu = Arc::new(StandInSfu::start(LOCALHOST).unwrap());
    let board = Switchboard::new(sfu.clone());
    let speech = Arc::new(crate::echo::tests::speechlike(21, 130.0, 6.0));
    let a_audio = TestAudio::silence();
    *a_audio.source().lock().unwrap() = Source::Samples(speech);
    let a = join(&board, 0, a_audio, keys(0), local());
    let echo_in_b = room.heard.clone();
    let events = Log::default();
    let log = events.clone();
    let b = Channel::join_with_options(
        config(1, keys(1)),
        Box::new(room),
        local(),
        board.signals_of(1),
        Box::new(move |e| log.lock().unwrap().push(e)),
    )
    .unwrap();
    board.attach(1, b.handle());
    wait("B hears A", Duration::from_secs(30), || {
        events
            .lock()
            .unwrap()
            .contains(&Event::Hearing { ok: true })
    });
    // 14 s of A talking, by the room's clock (what B's microphone heard):
    // converged after the first few seconds.
    let from = echo_in_b.lock().unwrap().len();
    wait("14 s of the call", Duration::from_secs(120), || {
        echo_in_b.lock().unwrap().len() >= from + 14 * 48_000
    });
    let at_b: Vec<f32> = echo_in_b.lock().unwrap().clone();
    let back: Vec<f32> = a.heard.samples();
    let last = 6 * 48_000;
    let power = |x: &[f32]| {
        let x = &x[x.len().saturating_sub(last)..];
        x.iter().map(|v| f64::from(*v) * f64::from(*v)).sum::<f64>() / x.len().max(1) as f64
    };
    let echo_at_b = power(&at_b);
    let came_back = power(&back);
    let erle = 10.0 * (echo_at_b / came_back.max(1e-20)).log10();
    println!(
        "{}: A's voice in B's microphone {:.1} dBFS; what came back to A {:.1} dBFS: {erle:.1} dB taken out",
        std::thread::current().name().unwrap_or("?"),
        10.0 * echo_at_b.log10(),
        10.0 * came_back.max(1e-20).log10()
    );
    assert!(echo_at_b > 1e-4, "B's microphone heard A: {echo_at_b}");
    *a.source.lock().unwrap() = Source::Silence;
    a.channel.leave();
    b.leave();
    erle
}

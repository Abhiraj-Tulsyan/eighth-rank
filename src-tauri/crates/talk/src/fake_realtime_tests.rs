//! The fake Realtime API (testing::fake_realtime), from the outside: plain
//! HTTP, as the relay calls it, with two real channels hearing each other
//! through it.

use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::codec::tests::tone_share;
use crate::testing::fake_realtime::{Config, Server, default_media_ip};
use crate::{
    Channel, ChannelConfig, ChannelKeys, Event, JoinOptions, LOCALHOST, SignalIn, SignalOut,
    TestAudio,
};

const SECRET: &str = "fake-realtime-test-secret-0123456789abcdef";
const APP: &str = "fakeapp0123456789abcdef0123456789";

/// One request, `Connection: close`: the status and the JSON body (Null if none).
fn http(
    addr: SocketAddr,
    method: &str,
    path: &str,
    auth: Option<&str>,
    body: Option<&str>,
) -> (u16, Value) {
    let mut s = TcpStream::connect(addr).unwrap();
    let body = body.unwrap_or("");
    let auth = auth
        .map(|a| format!("Authorization: Bearer {a}\r\n"))
        .unwrap_or_default();
    write!(
        s,
        "{method} {path} HTTP/1.1\r\nHost: {addr}\r\n{auth}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut text = String::new();
    s.read_to_string(&mut text).unwrap();
    let status = text[9..12].parse().unwrap();
    let json = text
        .split_once("\r\n\r\n")
        .and_then(|(_, b)| serde_json::from_str(b).ok())
        .unwrap_or(Value::Null);
    (status, json)
}

fn api(addr: SocketAddr, method: &str, call: &str, body: Option<Value>) -> (u16, Value) {
    http(
        addr,
        method,
        &format!("/v1/apps/{APP}/{call}"),
        Some(SECRET),
        body.map(|b| b.to_string()).as_deref(),
    )
}

fn start(media_ip: IpAddr) -> Server {
    Server::start(
        "127.0.0.1:0".parse().unwrap(),
        Config {
            secret: SECRET.into(),
            app_id: Some(APP.into()),
            media_ip,
        },
    )
    .unwrap()
}

/// The relay's sequence of calls, against the fake, for two channels joined
/// as the app joins them (the default address when there is a network):
/// both hear each other's tone; closing one side's tracks (`force: true`)
/// silences it for the other.
#[test]
fn two_channels_call_through_the_fake_realtime_api_as_the_relay_drives_it() {
    let lan = crate::net::lan_ipv4().is_some();
    let server = start(default_media_ip());
    let addr = server.addr();
    assert_eq!(server.base(), format!("http://{addr}/v1"));
    let options = JoinOptions {
        bind: if lan { None } else { Some(LOCALHOST) },
        ..JoinOptions::default()
    };
    let (tx, rx) = mpsc::channel::<(usize, SignalOut)>();
    let mut channels = Vec::new();
    let mut heard = Vec::new();
    let events: Vec<Arc<Mutex<Vec<Event>>>> = vec![Arc::default(), Arc::default()];
    for (m, hz) in [(0usize, 440.0), (1, 660.0)] {
        let tx = Mutex::new(tx.clone());
        let log = events[m].clone();
        let audio = TestAudio::tone(hz, 0.5);
        heard.push(audio.recording());
        let k = |from: u8| [from + 1; 32];
        channels.push(
            Channel::join_with_options(
                ChannelConfig {
                    me: m as u8,
                    keys: ChannelKeys {
                        send: k(m as u8),
                        receive: k(1 - m as u8),
                    },
                    input: None,
                    output: None,
                },
                Box::new(audio),
                options.clone(),
                Box::new(move |s| tx.lock().unwrap().send((m, s)).unwrap()),
                Box::new(move |e| log.lock().unwrap().push(e)),
            )
            .unwrap(),
        );
    }
    // The relay: a session and a publish per member; once both have
    // published, each is subscribed to the other; each answer renegotiates.
    let mut sessions: [Option<String>; 2] = [None, None];
    let mut mids: [Vec<String>; 2] = [Vec::new(), Vec::new()];
    let hears = |m: usize, hz: f32| {
        let last = heard[m].last(24_000);
        last.len() == 24_000 && tone_share(&last, hz) > 0.8
    };
    let until = Instant::now() + Duration::from_secs(15);
    while !(hears(0, 660.0) && hears(1, 440.0)) {
        assert!(Instant::now() < until, "no call: {:?}", server.requests());
        let Ok((m, signal)) = rx.recv_timeout(Duration::from_millis(50)) else {
            continue;
        };
        match signal {
            SignalOut::Publish { offer } => {
                let (status, made) = api(addr, "POST", "sessions/new", None);
                assert_eq!(status, 201);
                let session = made["sessionId"].as_str().unwrap().to_owned();
                let mid = crate::sdp::first_audio_mid(&offer).unwrap().to_owned();
                let (status, answer) = api(
                    addr,
                    "POST",
                    &format!("sessions/{session}/tracks/new"),
                    Some(json!({
                        "sessionDescription": { "type": "offer", "sdp": offer },
                        "tracks": [{ "location": "local", "mid": mid, "trackName": format!("s{m}") }],
                    })),
                );
                assert_eq!(status, 200, "{answer}");
                assert_eq!(answer["sessionDescription"]["type"], "answer");
                assert_eq!(answer["requiresImmediateRenegotiation"], false);
                assert_eq!(answer["tracks"][0]["mid"], mid.as_str());
                let sdp = answer["sessionDescription"]["sdp"]
                    .as_str()
                    .unwrap()
                    .to_owned();
                channels[m].signal(SignalIn::Answer { sdp });
                mids[m].push(mid);
                sessions[m] = Some(session);
                if let [Some(a), Some(b)] = sessions.clone() {
                    for (x, mine, theirs) in [(0, &a, &b), (1, &b, &a)] {
                        let (status, sub) = api(
                            addr,
                            "POST",
                            &format!("sessions/{mine}/tracks/new"),
                            Some(json!({
                                "tracks": [{ "location": "remote", "sessionId": theirs, "trackName": format!("s{}", 1 - x) }],
                            })),
                        );
                        assert_eq!(status, 200, "{sub}");
                        assert_eq!(sub["requiresImmediateRenegotiation"], true);
                        assert_eq!(sub["sessionDescription"]["type"], "offer");
                        mids[x].push(sub["tracks"][0]["mid"].as_str().unwrap().to_owned());
                        let sdp = sub["sessionDescription"]["sdp"]
                            .as_str()
                            .unwrap()
                            .to_owned();
                        channels[x].signal(SignalIn::Offer { sdp });
                    }
                }
            }
            SignalOut::Replace { .. } => panic!("nothing was lost here"),
            SignalOut::Answer { sdp } => {
                let session = sessions[m].clone().unwrap();
                let (status, _) = api(
                    addr,
                    "PUT",
                    &format!("sessions/{session}/renegotiate"),
                    Some(json!({ "sessionDescription": { "type": "answer", "sdp": sdp } })),
                );
                assert_eq!(status, 200);
            }
        }
    }
    for c in &channels {
        assert_eq!(c.stats().decrypt_failures, 0);
    }
    let (_, stats) = http(addr, "GET", "/__fake/stats", None, None);
    assert!(stats["forwarded"].as_u64().unwrap() > 40, "{stats}");
    // The relay hangs up member 0: its tracks close at once, member 1 stops hearing it.
    let session = sessions[0].clone().unwrap();
    let tracks: Vec<Value> = mids[0].iter().map(|m| json!({ "mid": m })).collect();
    let (status, closed) = api(
        addr,
        "PUT",
        &format!("sessions/{session}/tracks/close"),
        Some(json!({ "tracks": tracks, "force": true })),
    );
    assert_eq!(status, 200, "{closed}");
    assert!(
        closed["tracks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t.get("errorCode").is_none())
    );
    let until = Instant::now() + Duration::from_secs(6);
    while !events[1]
        .lock()
        .unwrap()
        .contains(&Event::Hearing { ok: false })
    {
        assert!(Instant::now() < until, "member 1 still hears member 0");
        std::thread::sleep(Duration::from_millis(20));
    }
    // The calls were the relay's, in its order.
    let calls: Vec<String> = server
        .requests()
        .iter()
        .map(|r| {
            r.split('/')
                .map(|p| if p.len() == 32 { "{id}" } else { p })
                .collect::<Vec<_>>()
                .join("/")
        })
        .collect();
    assert_eq!(
        calls.iter().filter(|c| *c == "POST sessions/new").count(),
        2
    );
    assert_eq!(
        calls
            .iter()
            .filter(|c| *c == "POST sessions/{id}/tracks/new")
            .count(),
        4
    );
    assert_eq!(
        calls
            .iter()
            .filter(|c| *c == "PUT sessions/{id}/renegotiate")
            .count(),
        2
    );
    assert_eq!(calls.last().unwrap(), "PUT sessions/{id}/tracks/close");
    for c in channels {
        c.leave();
    }
}

/// Every refusal in Cloudflare's shape (status and `errorCode`), and never the secret.
#[test]
fn the_fake_realtime_api_refuses_like_cloudflare() {
    let server = start(LOCALHOST);
    let addr = server.addr();
    let new = format!("/v1/apps/{APP}/sessions/new");
    for auth in [None, Some("wrong"), Some("")] {
        let (status, body) = http(addr, "POST", &new, auth, None);
        assert_eq!(status, 401);
        assert_eq!(body["errorCode"], "unauthorized");
        assert!(!body.to_string().contains(SECRET));
    }
    let (status, body) = http(
        addr,
        "POST",
        "/v1/apps/another/sessions/new",
        Some(SECRET),
        None,
    );
    assert_eq!(
        (status, body["errorCode"].as_str()),
        (404, Some("not_found"))
    );
    let (status, _) = http(addr, "POST", "/v2/whatever", Some(SECRET), None);
    assert_eq!(status, 404);
    let (status, _) = http(addr, "POST", "/v1/apps/noslash", Some(SECRET), None);
    assert_eq!(status, 404);
    let (status, body) = http(addr, "POST", &new, Some(SECRET), Some("{not json"));
    assert_eq!(
        (status, body["errorCode"].as_str()),
        (400, Some("invalid_params"))
    );
    let (_, made) = api(addr, "POST", "sessions/new", None);
    let s = made["sessionId"].as_str().unwrap().to_owned();
    let tracks_new = format!("sessions/{s}/tracks/new");
    // A local track with no offer; a track that is neither local nor remote.
    let (status, _) = api(
        addr,
        "POST",
        &tracks_new,
        Some(json!({ "tracks": [{ "location": "local" }] })),
    );
    assert_eq!(status, 400);
    let (status, _) = api(
        addr,
        "POST",
        &tracks_new,
        Some(json!({ "tracks": [{ "location": "elsewhere" }] })),
    );
    assert_eq!(status, 400);
    let (status, _) = api(
        addr,
        "POST",
        &tracks_new,
        Some(json!({ "tracks": [{ "location": "remote" }] })),
    );
    assert_eq!(status, 400);
    // An offer that is not SDP.
    let (status, body) = api(
        addr,
        "POST",
        &tracks_new,
        Some(json!({
            "sessionDescription": { "type": "offer", "sdp": "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\n" },
            "tracks": [{ "location": "local", "mid": "0", "trackName": "s0" }],
        })),
    );
    assert_eq!(
        (status, body["errorCode"].as_str()),
        (400, Some("invalid_session_description"))
    );
    // A track nobody published: 200, with the error on the track.
    let (status, body) = api(
        addr,
        "POST",
        &tracks_new,
        Some(json!({ "tracks": [{ "location": "remote", "sessionId": s, "trackName": "s1" }] })),
    );
    assert_eq!(status, 200);
    assert_eq!(body["tracks"][0]["errorCode"], "not_found_track_error");
    // Sessions that do not exist.
    let (status, body) = api(
        addr,
        "POST",
        "sessions/0000/tracks/new",
        Some(json!({ "tracks": [{ "location": "remote", "sessionId": s, "trackName": "s1" }] })),
    );
    assert_eq!(
        (status, body["errorCode"].as_str()),
        (404, Some("not_found_session_error"))
    );
    let (status, _) = api(
        addr,
        "PUT",
        &format!("sessions/{s}/renegotiate"),
        Some(json!({})),
    );
    assert_eq!(status, 400, "renegotiate needs an answer");
    let (status, body) = api(
        addr,
        "PUT",
        "sessions/0000/renegotiate",
        Some(json!({ "sessionDescription": { "type": "answer", "sdp": "v=0" } })),
    );
    assert_eq!(
        (status, body["errorCode"].as_str()),
        (404, Some("not_found_session_error"))
    );
    // Closing: only `force: true`; an unknown mid is an error on that track; an unknown session a 404.
    let close = format!("sessions/{s}/tracks/close");
    let (status, _) = api(
        addr,
        "PUT",
        &close,
        Some(json!({ "tracks": [{ "mid": "0" }] })),
    );
    assert_eq!(status, 400);
    let (status, body) = api(
        addr,
        "PUT",
        &close,
        Some(json!({ "tracks": [{ "mid": "9" }], "force": true })),
    );
    assert_eq!(status, 200);
    assert_eq!(body["tracks"][0]["errorCode"], "close_track_error");
    let (status, _) = api(
        addr,
        "PUT",
        "sessions/0000/tracks/close",
        Some(json!({ "tracks": [], "force": true })),
    );
    assert_eq!(status, 404);
    let (status, _) = api(addr, "GET", &format!("sessions/{s}"), None);
    assert_eq!(status, 404, "not a call the relay makes");
    // The tests' own switches: no key needed, and nothing secret in them.
    let (status, body) = http(addr, "POST", "/__fake/blackhole?on=1", None, None);
    assert_eq!((status, body["blackhole"].as_bool()), (200, Some(true)));
    let (_, body) = http(addr, "POST", "/__fake/blackhole?on=0", None, None);
    assert_eq!(body["blackhole"], false);
    let (status, stats) = http(addr, "GET", "/__fake/stats", None, None);
    assert_eq!(status, 200);
    assert!(!stats.to_string().contains(SECRET));
    assert!(stats["requests"].as_array().unwrap().len() > 10);
    // A request that never finishes its head is dropped without an answer.
    let mut s = TcpStream::connect(addr).unwrap();
    s.write_all(b"GET / HTTP/1.1\r\n").unwrap();
    drop(s);
    // The configuration never shows the secret.
    let c = Config {
        secret: SECRET.into(),
        app_id: None,
        media_ip: LOCALHOST,
    };
    assert!(!format!("{c:?}").contains(SECRET));
    assert_eq!(server.sfu().addr().ip(), LOCALHOST);
}

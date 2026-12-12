//! Cloudflare Realtime's SFU API, the calls our relay makes, in front of a
//! [`StandInSfu`] on real UDP: for the real-app tests, which run the relay
//! (`wrangler dev`) with `REALTIME_API_BASE=http://127.0.0.1:<port>/v1`.
//!
//! ```text
//! POST /v1/apps/<appId>/sessions/new
//! POST /v1/apps/<appId>/sessions/<id>/tracks/new   local: offer → answer; remote: → offer + mid
//! PUT  /v1/apps/<appId>/sessions/<id>/renegotiate
//! PUT  /v1/apps/<appId>/sessions/<id>/tracks/close {tracks:[{mid}], force:true}
//! ```
//!
//! Every call needs `Authorization: Bearer <secret>` (401 `unauthorized`
//! otherwise, in Cloudflare's error shape) and, if one was given, the app id.
//! For the tests only, with no key: `GET /__fake/stats` (frames forwarded,
//! sessions, requests) and `POST /__fake/blackhole?on=1|0` (UDP blocked).
//!
//! The media is forwarded untouched (it never has the SFrame keys). Nothing
//! is logged; the secret is never written anywhere.

use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use serde_json::{Value, json};

use super::{ApiError, StandInSfu};

/// Largest request read (an audio offer is 1–2 KB).
const MAX_REQUEST: usize = 64 * 1024;

#[derive(Clone)]
pub struct Config {
    /// The App Secret callers must present.
    pub secret: String,
    /// The App ID callers must use (None: any).
    pub app_id: Option<String>,
    /// Where the SFU's UDP socket is (its candidate in every answer and offer).
    pub media_ip: IpAddr,
}

impl std::fmt::Debug for Config {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Config")
            .field("app_id", &self.app_id)
            .field("media_ip", &self.media_ip)
            .finish_non_exhaustive()
    }
}

/// Where the media should be by default: this computer's IPv4 address on the
/// route to the internet, the same address a [`crate::Channel`] binds to by
/// default (so it reaches it on every system); 127.0.0.1 without a network.
pub fn default_media_ip() -> IpAddr {
    crate::net::lan_ipv4().map_or(IpAddr::V4(Ipv4Addr::LOCALHOST), IpAddr::V4)
}

struct Shared {
    config: Config,
    sfu: StandInSfu,
    /// "METHOD path" of every API request, ids as they came.
    requests: Mutex<Vec<String>>,
}

/// The running fake (it stops when dropped).
pub struct Server {
    addr: SocketAddr,
    shared: Arc<Shared>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Server {
    /// Listens for HTTP on `listen` (port 0: a free one).
    pub fn start(listen: SocketAddr, config: Config) -> std::io::Result<Server> {
        let listener = TcpListener::bind(listen)?;
        listener.set_nonblocking(true)?;
        let addr = listener.local_addr()?;
        let shared = Arc::new(Shared {
            sfu: StandInSfu::start(config.media_ip)?,
            config,
            requests: Mutex::default(),
        });
        let stop = Arc::new(AtomicBool::new(false));
        let (s, x) = (shared.clone(), stop.clone());
        let thread = std::thread::Builder::new()
            .name("fake-realtime".into())
            .spawn(move || accept(&listener, &s, &x))?;
        Ok(Server {
            addr,
            shared,
            stop,
            thread: Some(thread),
        })
    }

    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    /// The API base to give the relay (`REALTIME_API_BASE`).
    pub fn base(&self) -> String {
        format!("http://{}/v1", self.addr)
    }

    pub fn sfu(&self) -> &StandInSfu {
        &self.shared.sfu
    }

    pub fn requests(&self) -> Vec<String> {
        self.shared
            .requests
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

fn accept(listener: &TcpListener, shared: &Arc<Shared>, stop: &AtomicBool) {
    while !stop.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, _)) => {
                let shared = shared.clone();
                std::thread::spawn(move || serve(stream, &shared));
            }
            Err(_) => std::thread::sleep(Duration::from_millis(5)),
        }
    }
}

/// One request: method, path, headers (lowercase names), body.
struct Request {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Request {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    }
}

fn read_request(stream: &mut TcpStream) -> Option<Request> {
    stream.set_nonblocking(false).ok()?;
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .ok()?;
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let head_end = loop {
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i;
        }
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 || buf.len() > MAX_REQUEST {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
    };
    let head = std::str::from_utf8(&buf[..head_end]).ok()?;
    let mut lines = head.split("\r\n");
    let mut first = lines.next()?.split(' ');
    let (method, path) = (first.next()?.to_owned(), first.next()?.to_owned());
    let headers: Vec<(String, String)> = lines
        .filter_map(|l| l.split_once(':'))
        .map(|(n, v)| (n.trim().to_ascii_lowercase(), v.trim().to_owned()))
        .collect();
    let length: usize = headers
        .iter()
        .find(|(n, _)| n == "content-length")
        .and_then(|(_, v)| v.parse().ok())
        .unwrap_or(0);
    if length > MAX_REQUEST {
        return None;
    }
    let mut body = buf[head_end + 4..].to_vec();
    while body.len() < length {
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 {
            return None;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(length);
    Some(Request {
        method,
        path,
        headers,
        body,
    })
}

fn serve(mut stream: TcpStream, shared: &Shared) {
    let Some(request) = read_request(&mut stream) else {
        return;
    };
    let (status, body) = answer(shared, &request);
    let text = body.to_string();
    let reason = match status {
        200 => "OK",
        201 => "Created",
        400 => "Bad Request",
        401 => "Unauthorized",
        _ => "Not Found",
    };
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
        text.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn error(e: &ApiError) -> (u16, Value) {
    (
        e.status,
        json!({ "errorCode": e.code, "errorDescription": e.description }),
    )
}

fn invalid(what: &str) -> (u16, Value) {
    error(&ApiError {
        status: 400,
        code: "invalid_params",
        description: what.to_owned(),
    })
}

fn answer(shared: &Shared, request: &Request) -> (u16, Value) {
    let (path, query) = request
        .path
        .split_once('?')
        .unwrap_or((request.path.as_str(), ""));
    match (request.method.as_str(), path) {
        ("GET", "/__fake/stats") => {
            let requests = shared.requests.lock().unwrap_or_else(|e| e.into_inner());
            return (
                200,
                json!({ "forwarded": shared.sfu.forwarded(), "requests": *requests }),
            );
        }
        ("POST", "/__fake/blackhole") => {
            shared.sfu.set_blackhole(query == "on=1");
            return (200, json!({ "blackhole": query == "on=1" }));
        }
        _ => {}
    }
    let Some(rest) = path.strip_prefix("/v1/apps/") else {
        return error(&not_found("not the Realtime API"));
    };
    let Some((app, call)) = rest.split_once('/') else {
        return error(&not_found("no app"));
    };
    shared
        .requests
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .push(format!("{} {call}", request.method));
    let bearer = request
        .header("authorization")
        .and_then(|v| v.strip_prefix("Bearer "));
    if bearer != Some(shared.config.secret.as_str()) {
        return error(&ApiError {
            status: 401,
            code: "unauthorized",
            description: "the bearer token is not this app's secret".into(),
        });
    }
    if shared.config.app_id.as_deref().is_some_and(|a| a != app) {
        return error(&not_found("no such app"));
    }
    let body: Value = if request.body.is_empty() {
        Value::Null
    } else {
        match serde_json::from_slice(&request.body) {
            Ok(v) => v,
            Err(_) => return invalid("the body is not JSON"),
        }
    };
    let sfu = &shared.sfu;
    if (request.method.as_str(), call) == ("POST", "sessions/new") {
        return match sfu.new_session() {
            Ok(id) => (201, json!({ "sessionId": id })),
            Err(e) => invalid(&e),
        };
    }
    let Some((session, what)) = call
        .strip_prefix("sessions/")
        .and_then(|r| r.split_once('/'))
    else {
        return error(&not_found("no such call"));
    };
    let description = |kind: &str| -> Option<String> {
        let d = &body["sessionDescription"];
        if d["type"] == kind {
            d["sdp"].as_str().map(str::to_owned)
        } else {
            None
        }
    };
    let first = &body["tracks"][0];
    match (request.method.as_str(), what) {
        ("POST", "tracks/new") if first["location"] == "local" => {
            let (Some(offer), Some(mid), Some(track)) = (
                description("offer"),
                first["mid"].as_str(),
                first["trackName"].as_str(),
            ) else {
                return invalid("a local track needs an offer, a mid and a trackName");
            };
            match sfu.publish_mid(session, &offer, Some(mid), track) {
                Ok(sdp) => (
                    200,
                    json!({
                        "requiresImmediateRenegotiation": false,
                        "sessionDescription": { "type": "answer", "sdp": sdp },
                        "tracks": [{ "mid": mid, "trackName": track }],
                    }),
                ),
                Err(e) => error(&e),
            }
        }
        ("POST", "tracks/new") if first["location"] == "remote" => {
            let (Some(remote), Some(track)) =
                (first["sessionId"].as_str(), first["trackName"].as_str())
            else {
                return invalid("a remote track needs a sessionId and a trackName");
            };
            match sfu.subscribe_api(session, remote, track) {
                Ok((sdp, mid)) => (
                    200,
                    json!({
                        "requiresImmediateRenegotiation": true,
                        "sessionDescription": { "type": "offer", "sdp": sdp },
                        "tracks": [{ "mid": mid, "sessionId": remote, "trackName": track }],
                    }),
                ),
                // Cloudflare answers 200 with the error on the track.
                Err(e) if e.code == "not_found_track_error" => (
                    200,
                    json!({ "tracks": [{ "trackName": track, "errorCode": e.code, "errorDescription": e.description }] }),
                ),
                Err(e) => error(&e),
            }
        }
        ("PUT", "renegotiate") => {
            let Some(sdp) = description("answer") else {
                return invalid("renegotiate needs an answer");
            };
            match sfu.renegotiate_api(session, &sdp) {
                Ok(()) => (200, json!({})),
                Err(e) => error(&e),
            }
        }
        ("PUT", "tracks/close") => {
            if body["force"] != true {
                return invalid("only force: true closes are supported here");
            }
            let mids: Vec<String> = body["tracks"]
                .as_array()
                .map(|ts| {
                    ts.iter()
                        .filter_map(|t| t["mid"].as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            match sfu.close_tracks(session, &mids) {
                Ok(results) => {
                    let tracks: Vec<Value> = mids
                        .iter()
                        .zip(results)
                        .map(|(mid, r)| match r {
                            None => json!({ "mid": mid }),
                            Some(e) => json!({ "mid": mid, "errorCode": e.code, "errorDescription": e.description }),
                        })
                        .collect();
                    (
                        200,
                        json!({ "requiresImmediateRenegotiation": false, "tracks": tracks }),
                    )
                }
                Err(e) => error(&e),
            }
        }
        ("POST", "tracks/new") => invalid("a track is local or remote"),
        _ => error(&not_found("no such call")),
    }
}

fn not_found(what: &str) -> ApiError {
    ApiError {
        status: 404,
        code: "not_found",
        description: what.to_owned(),
    }
}

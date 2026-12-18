//! The connection to the relay: a WebSocket (`tokio-tungstenite`) over TLS
//! (the rustls already in the build, Mozilla's root certificates), offering
//! the subprotocol `eighth-rank.1` (docs/online-relay-protocol.md §1, §8).
//!
//! - **Connecting:** the relay's name is looked up again for every attempt,
//!   and the connect timeout is split across its addresses, so one address
//!   that does not answer from this network is left for the next (as the
//!   update check does since 0.3.2).
//! - **Pings:** a WebSocket ping every 25 s, and at once when the session asks
//!   (a receipt is late) or when the computer's wall clock jumped against its
//!   monotonic clock (it slept). No pong within 10 s: the connection counts as
//!   lost (`no_pong`), even if TCP has not noticed (a half-open line).
//! - **Leaving for good** closes with 1000; any other close the app makes is
//!   4000, which the relay counts as a lost connection.
//!
//! The session never sees sockets: a [`Connector`] gives it a pair of channels
//! per connection, so tests plug in their own.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

use super::relay::SUBPROTOCOL;

/// What a connection tells the session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Incoming {
    Opened,
    Binary(Vec<u8>),
    Text(String),
    /// The connection ended: the relay's close code, or none; `no_pong`
    /// when a ping went unanswered.
    Closed {
        code: Option<u16>,
        no_pong: bool,
    },
}

/// What the session sends on a connection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outgoing {
    Binary(Vec<u8>),
    Text(String),
    /// Ping now (a late receipt).
    Ping,
    /// Close: with 1000 when leaving for good, else 4000.
    Close {
        for_good: bool,
    },
}

/// How many messages may wait to be written to one connection. A game sends
/// a handful at a time (a frame, its resends, a sync); a queue this full means
/// the line is not taking anything: the game drops it and reconnects
/// (docs/online-testing.md C5), and no other game is held up by it.
pub const WRITER_QUEUE: usize = 64;
/// How many messages from the relay may wait for the game's task. The
/// transport waits (and so stops reading the socket) while it is full: TCP
/// slows the relay down for this one connection only.
pub const READER_QUEUE: usize = 64;

/// One connection: send on `tx`, read from `rx` (`Opened` first, `Closed` last).
pub struct Link {
    pub tx: mpsc::Sender<Outgoing>,
    pub rx: mpsc::Receiver<Incoming>,
}

/// The far ends of a [`Link`]: what a connector reads from and writes to.
pub struct LinkEnds {
    pub out: mpsc::Receiver<Outgoing>,
    pub incoming: mpsc::Sender<Incoming>,
}

impl Link {
    /// A link and its far ends, with the bounded queues above.
    pub fn pair() -> (Link, LinkEnds) {
        let (out_tx, out_rx) = mpsc::channel(WRITER_QUEUE);
        let (in_tx, in_rx) = mpsc::channel(READER_QUEUE);
        (
            Link {
                tx: out_tx,
                rx: in_rx,
            },
            LinkEnds {
                out: out_rx,
                incoming: in_tx,
            },
        )
    }
}

/// Opens connections. The app's is [`WsConnector`]; tests plug in their own.
pub trait Connector: Send + Sync + 'static {
    fn connect(&self, url: &str) -> Link;
}

/// Timings (tests shorten them).
#[derive(Debug, Clone, Copy)]
pub struct Timings {
    pub connect: Duration,
    pub handshake: Duration,
    pub ping_every: Duration,
    pub pong_within: Duration,
    /// How often the clocks are compared for a jump (sleep).
    pub clock_check: Duration,
}

impl Default for Timings {
    fn default() -> Self {
        Timings {
            connect: Duration::from_secs(10),
            handshake: Duration::from_secs(10),
            ping_every: Duration::from_secs(25),
            pong_within: Duration::from_secs(10),
            clock_check: Duration::from_secs(1),
        }
    }
}

/// The real WebSocket connector.
#[derive(Clone)]
pub struct WsConnector {
    pub timings: Timings,
    /// Sent as the `User-Agent` (the app's name and version only).
    pub user_agent: String,
}

impl WsConnector {
    pub fn new(version: &str) -> WsConnector {
        WsConnector {
            timings: Timings::default(),
            user_agent: format!("8th Rank/{version}"),
        }
    }
}

impl Connector for WsConnector {
    fn connect(&self, url: &str) -> Link {
        let (link, ends) = Link::pair();
        let LinkEnds {
            out: out_rx,
            incoming: in_tx,
        } = ends;
        let url = url.to_owned();
        let me = self.clone();
        tokio::spawn(async move {
            let closed = match me.open(&url).await {
                Ok(ws) => {
                    let _ = in_tx.send(Incoming::Opened).await;
                    run(ws, out_rx, &in_tx, me.timings).await
                }
                Err(err) => {
                    log::info!("online: could not connect to the relay: {err}");
                    Incoming::Closed {
                        code: None,
                        no_pong: false,
                    }
                }
            };
            let _ = in_tx.send(closed).await;
        });
        link
    }
}

type Ws =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// TLS settings: Mozilla's roots, aws-lc-rs.
pub fn tls_config() -> Arc<rustls::ClientConfig> {
    let roots = rustls::RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    };
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::aws_lc_rs::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .expect("the default TLS versions")
    .with_root_certificates(roots)
    .with_no_client_auth();
    Arc::new(config)
}

/// Connects to each address in turn, each getting its share of `total`.
pub async fn connect_split(
    addrs: &[SocketAddr],
    total: Duration,
) -> std::io::Result<tokio::net::TcpStream> {
    if addrs.is_empty() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "the relay's name has no address",
        ));
    }
    let share = (total / addrs.len() as u32).max(Duration::from_millis(500));
    let mut last = std::io::Error::new(std::io::ErrorKind::TimedOut, "no address answered");
    for addr in addrs {
        match tokio::time::timeout(share, tokio::net::TcpStream::connect(addr)).await {
            Ok(Ok(stream)) => {
                let _ = stream.set_nodelay(true);
                return Ok(stream);
            }
            Ok(Err(err)) => last = err,
            Err(_) => {
                last = std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    format!("{addr} did not answer within {} ms", share.as_millis()),
                )
            }
        }
    }
    Err(last)
}

impl WsConnector {
    async fn open(&self, url: &str) -> Result<Ws, String> {
        let mut request = url.into_client_request().map_err(|e| e.to_string())?;
        let uri = request.uri().clone();
        let secure = uri.scheme_str() == Some("wss");
        let host = uri.host().ok_or("no host")?.to_owned();
        if !secure && !loopback(&host) {
            return Err("plain ws:// is only for this computer".into());
        }
        let port = uri.port_u16().unwrap_or(if secure { 443 } else { 80 });
        request.headers_mut().insert(
            "Sec-WebSocket-Protocol",
            HeaderValue::from_static(SUBPROTOCOL),
        );
        if let Ok(agent) = HeaderValue::from_str(&self.user_agent) {
            request.headers_mut().insert("User-Agent", agent);
        }
        // Looked up again on every attempt (addresses change), within the
        // connect time: a resolver that never answers fails this attempt
        // only, and never holds the next game's turn to connect.
        let addrs: Vec<SocketAddr> = tokio::time::timeout(
            self.timings.connect,
            tokio::net::lookup_host((host.as_str(), port)),
        )
        .await
        .map_err(|_| "the relay's name was not found in time".to_owned())?
        .map_err(|e| e.to_string())?
        .collect();
        let tcp = connect_split(&addrs, self.timings.connect)
            .await
            .map_err(|e| e.to_string())?;
        let connector = if secure {
            tokio_tungstenite::Connector::Rustls(tls_config())
        } else {
            tokio_tungstenite::Connector::Plain
        };
        let (ws, _) = tokio::time::timeout(
            self.timings.handshake,
            tokio_tungstenite::client_async_tls_with_config(request, tcp, None, Some(connector)),
        )
        .await
        .map_err(|_| "the relay did not answer in time".to_owned())?
        .map_err(|e| e.to_string())?;
        Ok(ws)
    }
}

fn loopback(host: &str) -> bool {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    host == "localhost"
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

fn wall_ms() -> i128 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i128)
}

/// Runs an open connection until it ends; returns how it ended.
async fn run(
    mut ws: Ws,
    mut out: mpsc::Receiver<Outgoing>,
    to_session: &mpsc::Sender<Incoming>,
    timings: Timings,
) -> Incoming {
    let mut pinger = tokio::time::interval(timings.ping_every);
    pinger.tick().await;
    let mut clocks = tokio::time::interval(timings.clock_check);
    clocks.tick().await;
    let mut pong_due: Option<tokio::time::Instant> = None;
    let mut last_wall = wall_ms();
    let mut last_mono = Instant::now();
    loop {
        let deadline =
            pong_due.unwrap_or_else(|| tokio::time::Instant::now() + Duration::from_secs(3600));
        tokio::select! {
            // What came is read first: a game slow to take its frames can
            // hold this socket past the pong's deadline, and the pong may
            // be waiting behind them.
            biased;
            incoming = ws.next() => match incoming {
                // A full queue waits here: this socket is read no further
                // until its game has taken what came (backpressure on this
                // connection only).
                Some(Ok(Message::Binary(bytes))) => {
                    let _ = to_session.send(Incoming::Binary(bytes.to_vec())).await;
                }
                Some(Ok(Message::Text(text))) => {
                    let _ = to_session.send(Incoming::Text(text.as_str().to_owned())).await;
                }
                Some(Ok(Message::Pong(_))) => pong_due = None,
                Some(Ok(Message::Ping(_) | Message::Frame(_))) => {}
                Some(Ok(Message::Close(frame))) => {
                    return Incoming::Closed {
                        code: frame.map(|f| u16::from(f.code)),
                        no_pong: false,
                    };
                }
                Some(Err(_)) | None => {
                    return Incoming::Closed { code: None, no_pong: false };
                }
            },
            next = out.recv() => {
                let message = match next {
                    Some(Outgoing::Binary(b)) => Message::Binary(b.into()),
                    Some(Outgoing::Text(t)) => Message::Text(t.into()),
                    Some(Outgoing::Ping) => {
                        if pong_due.is_none() {
                            pong_due = Some(tokio::time::Instant::now() + timings.pong_within);
                        }
                        Message::Ping(Vec::new().into())
                    }
                    Some(Outgoing::Close { for_good }) => {
                        let code = if for_good { 1000 } else { 4000 };
                        let _ = ws
                            .close(Some(CloseFrame {
                                code: CloseCode::from(code),
                                reason: if for_good { "bye".into() } else { "away".into() },
                            }))
                            .await;
                        return Incoming::Closed { code: Some(code), no_pong: false };
                    }
                    None => {
                        let _ = ws.close(None).await;
                        return Incoming::Closed { code: None, no_pong: false };
                    }
                };
                if ws.send(message).await.is_err() {
                    return Incoming::Closed { code: None, no_pong: false };
                }
            }
            _ = pinger.tick() => {
                if pong_due.is_none() {
                    pong_due = Some(tokio::time::Instant::now() + timings.pong_within);
                    if ws.send(Message::Ping(Vec::new().into())).await.is_err() {
                        return Incoming::Closed { code: None, no_pong: false };
                    }
                }
            }
            _ = clocks.tick() => {
                // The wall clock ran ahead of the monotonic one: the computer
                // slept. The line may be dead: ping now.
                let (wall, mono) = (wall_ms(), Instant::now());
                let wall_step = wall - last_wall;
                let mono_step = mono.duration_since(last_mono).as_millis() as i128;
                last_wall = wall;
                last_mono = mono;
                if (wall_step - mono_step).abs() > 2_000 && pong_due.is_none() {
                    pong_due = Some(tokio::time::Instant::now() + timings.pong_within);
                    if ws.send(Message::Ping(Vec::new().into())).await.is_err() {
                        return Incoming::Closed { code: None, no_pong: false };
                    }
                }
            }
            _ = tokio::time::sleep_until(deadline), if pong_due.is_some() => {
                return Incoming::Closed { code: None, no_pong: true };
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;
    use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};

    fn quick() -> Timings {
        Timings {
            connect: Duration::from_secs(2),
            handshake: Duration::from_secs(2),
            ping_every: Duration::from_millis(300),
            pong_within: Duration::from_millis(200),
            clock_check: Duration::from_secs(1),
        }
    }

    fn connector() -> WsConnector {
        WsConnector {
            timings: quick(),
            user_agent: "8th Rank/test".into(),
        }
    }

    /// A relay stand-in: accepts one WebSocket and hands it to `serve`; the
    /// subprotocol and user agent it was offered come back on the channel.
    async fn relay<F, Fut>(serve: F) -> (String, tokio::sync::oneshot::Receiver<(String, String)>)
    where
        F: FnOnce(tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>) -> Fut
            + Send
            + 'static,
        Fut: std::future::Future<Output = ()> + Send,
    {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (seen_tx, seen_rx) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut seen = None;
            let ws =
                tokio_tungstenite::accept_hdr_async(tcp, |req: &Request, mut res: Response| {
                    let get = |h: &str| {
                        req.headers()
                            .get(h)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_owned()
                    };
                    seen = Some((get("Sec-WebSocket-Protocol"), get("User-Agent")));
                    res.headers_mut().insert(
                        "Sec-WebSocket-Protocol",
                        HeaderValue::from_static(SUBPROTOCOL),
                    );
                    Ok(res)
                })
                .await
                .unwrap();
            let _ = seen_tx.send(seen.unwrap());
            serve(ws).await;
        });
        (format!("ws://{addr}/v1/create/7KQ2M"), seen_rx)
    }

    #[tokio::test]
    async fn frames_and_text_go_both_ways_and_the_relays_close_code_comes_back() {
        let (url, seen) = relay(|mut ws| async move {
            // Echo two messages, then close 4409 as the relay would.
            for _ in 0..2 {
                let m = ws.next().await.unwrap().unwrap();
                ws.send(m).await.unwrap();
            }
            ws.close(Some(CloseFrame {
                code: CloseCode::from(4409),
                reason: "in-use".into(),
            }))
            .await
            .unwrap();
        })
        .await;
        let mut link = connector().connect(&url);
        assert_eq!(link.rx.recv().await, Some(Incoming::Opened));
        assert_eq!(
            seen.await.unwrap(),
            (SUBPROTOCOL.to_owned(), "8th Rank/test".to_owned())
        );
        link.tx.send(Outgoing::Binary(vec![1, 2, 3])).await.unwrap();
        link.tx
            .send(Outgoing::Text("{\"type\":\"start\"}".into()))
            .await
            .unwrap();
        assert_eq!(link.rx.recv().await, Some(Incoming::Binary(vec![1, 2, 3])));
        assert_eq!(
            link.rx.recv().await,
            Some(Incoming::Text("{\"type\":\"start\"}".into()))
        );
        assert_eq!(
            link.rx.recv().await,
            Some(Incoming::Closed {
                code: Some(4409),
                no_pong: false
            })
        );
    }

    #[tokio::test]
    async fn a_relay_that_stops_answering_pings_is_given_up() {
        // The relay reads nothing after the handshake (a half-open line):
        // the ping goes unanswered and the connection counts as lost.
        let (url, _) = relay(|ws| async move {
            tokio::time::sleep(Duration::from_secs(5)).await;
            drop(ws);
        })
        .await;
        let mut link = connector().connect(&url);
        assert_eq!(link.rx.recv().await, Some(Incoming::Opened));
        let started = Instant::now();
        assert_eq!(
            link.rx.recv().await,
            Some(Incoming::Closed {
                code: None,
                no_pong: true
            })
        );
        // ping after 300 ms, no pong within 200 ms.
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[tokio::test]
    async fn a_ping_on_request_is_answered_and_keeps_the_line() {
        let (url, _) = relay(|mut ws| async move {
            // Reading answers pings (tungstenite queues the pong).
            while let Some(Ok(m)) = ws.next().await {
                if let Message::Text(t) = m {
                    ws.send(Message::Text(t)).await.unwrap();
                }
            }
        })
        .await;
        let mut link = connector().connect(&url);
        assert_eq!(link.rx.recv().await, Some(Incoming::Opened));
        link.tx.send(Outgoing::Ping).await.unwrap();
        tokio::time::sleep(Duration::from_millis(900)).await;
        link.tx
            .send(Outgoing::Text("still here".into()))
            .await
            .unwrap();
        assert_eq!(
            link.rx.recv().await,
            Some(Incoming::Text("still here".into()))
        );
    }

    /// Review 2, item 3: a game slow to take its frames holds this socket
    /// past the pong's deadline while the relay's pong waits behind them.
    /// Once the game takes them, the frames and the pong are read first: an
    /// expired deadline never closes a line whose pong has come.
    #[tokio::test]
    async fn a_pong_that_waited_behind_a_full_queue_still_counts() {
        const AFTER: u8 = 11;
        let (url, _) = relay(|mut ws| async move {
            use tokio::io::AsyncWriteExt;
            for n in 0..READER_QUEUE as u8 {
                ws.send(Message::Binary(vec![n].into())).await.unwrap();
            }
            // The app's ping, then (written by hand, so the pong comes after
            // them) more frames than the full queue takes, then the pong.
            while !matches!(ws.next().await, Some(Ok(Message::Ping(_)))) {}
            let mut raw = Vec::new();
            for n in 0..AFTER {
                raw.extend_from_slice(&[0x82, 0x01, 100 + n]);
            }
            raw.extend_from_slice(&[0x8A, 0x00]);
            ws.get_mut().write_all(&raw).await.unwrap();
            tokio::time::sleep(Duration::from_secs(10)).await;
        })
        .await;
        let mut link = connector().connect(&url);
        assert_eq!(link.rx.recv().await, Some(Incoming::Opened));
        // The game's queue is full, and the app pings.
        while link.rx.len() < READER_QUEUE {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        link.tx.send(Outgoing::Ping).await.unwrap();
        // The game takes nothing for three times the pong's deadline.
        tokio::time::sleep(quick().pong_within * 3).await;
        for _ in 0..READER_QUEUE + AFTER as usize {
            assert!(
                matches!(link.rx.recv().await, Some(Incoming::Binary(_))),
                "a frame, not a close for a pong that came"
            );
        }
    }

    #[tokio::test]
    async fn leaving_for_good_closes_with_1000_and_otherwise_4000() {
        for (for_good, want) in [(true, 1000u16), (false, 4000)] {
            let (code_tx, code_rx) = tokio::sync::oneshot::channel();
            let (url, _) = relay(move |mut ws| async move {
                let mut code = None;
                while let Some(Ok(m)) = ws.next().await {
                    if let Message::Close(f) = m {
                        code = f.map(|f| u16::from(f.code));
                        break;
                    }
                }
                let _ = code_tx.send(code);
            })
            .await;
            let mut link = connector().connect(&url);
            assert_eq!(link.rx.recv().await, Some(Incoming::Opened));
            link.tx.send(Outgoing::Close { for_good }).await.unwrap();
            assert_eq!(code_rx.await.unwrap(), Some(want));
            assert_eq!(
                link.rx.recv().await,
                Some(Incoming::Closed {
                    code: Some(want),
                    no_pong: false
                })
            );
        }
    }

    #[tokio::test]
    async fn nothing_listening_is_a_lost_connection() {
        // Port 1: nothing listens there and only root may open it, so it is refused, and no other test
        // thread can take it (a port freed by this test could be handed to another test's server).
        let port = 1;
        let mut link = connector().connect(&format!("ws://127.0.0.1:{port}/v1/join/00000"));
        assert_eq!(
            link.rx.recv().await,
            Some(Incoming::Closed {
                code: None,
                no_pong: false
            })
        );
    }

    #[tokio::test]
    async fn plain_ws_is_refused_except_to_this_computer() {
        let mut link = connector().connect("ws://example.com/v1/join/00000");
        assert_eq!(
            link.rx.recv().await,
            Some(Incoming::Closed {
                code: None,
                no_pong: false
            })
        );
        assert!(loopback("127.0.0.1") && loopback("localhost") && loopback("[::1]"));
        assert!(!loopback("10.0.0.1") && !loopback("relay.8thrank.app"));
    }

    #[tokio::test]
    async fn an_address_that_does_not_answer_is_left_for_the_next() {
        // 10.255.255.1 is unroutable here (it never answers); the second
        // address listens. The 2 s budget is split: 1 s each.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let good = listener.local_addr().unwrap();
        let dead: SocketAddr = "10.255.255.1:9".parse().unwrap();
        let started = Instant::now();
        let stream = connect_split(&[dead, good], Duration::from_secs(2)).await;
        assert!(stream.is_ok(), "{stream:?}");
        assert!(started.elapsed() < Duration::from_millis(1_900));
        assert!(connect_split(&[], Duration::from_secs(1)).await.is_err());
    }

    #[test]
    fn tls_uses_the_mozilla_roots() {
        let config = tls_config();
        assert!(config.alpn_protocols.is_empty());
        assert!(!webpki_roots::TLS_SERVER_ROOTS.is_empty());
    }
}

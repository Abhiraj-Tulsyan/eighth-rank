//! A channel's thread: it owns the UDP socket, the [`Core`] and the
//! [`AudioIo`], and runs them on the clock; the owner talks to it through
//! [`Channel`].

use std::io::ErrorKind;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::audio::AudioIo;
use crate::core::{Core, Output};
use crate::{ChannelConfig, ChannelError, Event, SignalIn, SignalOut, Stats};

/// The microphone is read at least this often.
const POLL: Duration = Duration::from_millis(4);

/// How to join, beyond the [`ChannelConfig`] (defaults for real calls).
#[derive(Clone, Debug)]
pub struct JoinOptions {
    /// The address the socket binds to; None: this computer's IPv4 address
    /// on the route to the internet (no packet is sent to find it).
    pub bind: Option<IpAddr>,
    /// ICE and DTLS must be up this long after the server's answer.
    pub connect_timeout: Duration,
    /// A connection that was up and has been lost this long is gone
    /// ([`ChannelError::CannotConnect`]).
    pub lost_after: Duration,
}

impl Default for JoinOptions {
    fn default() -> JoinOptions {
        JoinOptions {
            bind: None,
            connect_timeout: Duration::from_secs(15),
            lost_after: Duration::from_secs(5),
        }
    }
}

enum Command {
    Signal(SignalIn),
    Mute(bool),
    Leave,
}

type Signals = Box<dyn Fn(SignalOut) + Send + Sync>;
type Events = Box<dyn Fn(Event) + Send + Sync>;

/// One side of a call (see the crate's documentation).
pub struct Channel {
    tx: Sender<Command>,
    thread: Option<JoinHandle<()>>,
    stats: Arc<Mutex<Stats>>,
}

impl Channel {
    /// Joins with the computer's microphone and speaker ([`ChannelConfig`]'s
    /// devices); soon calls `signals` with [`SignalOut::Publish`].
    pub fn join(
        cfg: ChannelConfig,
        signals: Signals,
        events: Events,
    ) -> Result<Channel, ChannelError> {
        let audio = crate::devices::CpalAudio::new(cfg.input.clone(), cfg.output.clone());
        Channel::join_with(cfg, Box::new(audio), signals, events)
    }

    /// Joins with any [`AudioIo`] (tests: [`crate::TestAudio`]).
    pub fn join_with(
        cfg: ChannelConfig,
        audio: Box<dyn AudioIo>,
        signals: Signals,
        events: Events,
    ) -> Result<Channel, ChannelError> {
        Channel::join_with_options(cfg, audio, JoinOptions::default(), signals, events)
    }

    pub fn join_with_options(
        cfg: ChannelConfig,
        mut audio: Box<dyn AudioIo>,
        options: JoinOptions,
        signals: Signals,
        events: Events,
    ) -> Result<Channel, ChannelError> {
        let ip = match options.bind {
            Some(ip) => ip,
            None => IpAddr::V4(crate::net::lan_ipv4().ok_or(ChannelError::CannotConnect)?),
        };
        let socket = UdpSocket::bind(SocketAddr::new(ip, 0)).map_err(|e| {
            ChannelError::Internal(format!("the socket could not open: {}", e.kind()))
        })?;
        let local = socket.local_addr().map_err(|e| {
            ChannelError::Internal(format!("the socket has no address: {}", e.kind()))
        })?;
        let core = Core::new(
            cfg.me,
            &cfg.keys,
            local,
            Instant::now(),
            crate::core::Limits {
                connect: options.connect_timeout,
                lost: options.lost_after,
            },
        )?;
        audio.start()?;
        let (tx, rx) = mpsc::channel();
        let stats = Arc::new(Mutex::new(Stats::default()));
        let runner = Runner {
            core,
            socket,
            audio,
            signals,
            events,
            stats: stats.clone(),
        };
        let thread = std::thread::Builder::new()
            .name("talk-channel".into())
            .spawn(move || runner.run(rx))
            .map_err(|e| {
                ChannelError::Internal(format!("the voice thread could not start: {e}"))
            })?;
        Ok(Channel {
            tx,
            thread: Some(thread),
            stats,
        })
    }

    /// What the signalling server said.
    pub fn signal(&self, msg: SignalIn) {
        let _ = self.tx.send(Command::Signal(msg));
    }

    /// Muted, the track stays (DTX silence) and unmuting is instant.
    pub fn set_muted(&self, muted: bool) {
        let _ = self.tx.send(Command::Mute(muted));
    }

    /// A handle that passes signals and mute to this channel from any
    /// thread (it does nothing once the channel has left).
    pub fn handle(&self) -> ChannelHandle {
        ChannelHandle(self.tx.clone())
    }

    pub fn stats(&self) -> Stats {
        *self.stats.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Ends the call; returns once the channel's thread has stopped.
    pub fn leave(mut self) {
        self.stop();
    }

    fn stop(&mut self) {
        let _ = self.tx.send(Command::Leave);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

impl Drop for Channel {
    fn drop(&mut self) {
        self.stop();
    }
}

/// See [`Channel::handle`].
#[derive(Clone)]
pub struct ChannelHandle(Sender<Command>);

impl ChannelHandle {
    pub fn signal(&self, msg: SignalIn) {
        let _ = self.0.send(Command::Signal(msg));
    }

    pub fn set_muted(&self, muted: bool) {
        let _ = self.0.send(Command::Mute(muted));
    }
}

struct Runner {
    core: Core,
    socket: UdpSocket,
    audio: Box<dyn AudioIo>,
    signals: Signals,
    events: Events,
    stats: Arc<Mutex<Stats>>,
}

impl Runner {
    fn run(mut self, commands: Receiver<Command>) {
        let mut buf = vec![0u8; 2048];
        loop {
            let now = Instant::now();
            loop {
                match commands.try_recv() {
                    Ok(Command::Signal(s)) => self.core.signal(now, s),
                    Ok(Command::Mute(m)) => self.core.set_muted(m),
                    // Leave, or the owner is gone.
                    Ok(Command::Leave) | Err(TryRecvError::Disconnected) => {
                        self.core.leave(now);
                        self.flush();
                        self.audio.stop();
                        return;
                    }
                    Err(TryRecvError::Empty) => break,
                }
            }
            if let Some(e) = self.audio.error() {
                (self.events)(Event::Error(e));
            }
            while let Some(frame) = self.audio.mic_frame() {
                self.core.mic(Instant::now(), &frame);
            }
            let now = Instant::now();
            self.core.timeout(now);
            self.flush();
            let wait = self
                .core
                .next_wake()
                .saturating_duration_since(Instant::now())
                .clamp(Duration::from_millis(1), POLL);
            let _ = self.socket.set_read_timeout(Some(wait));
            match self.socket.recv_from(&mut buf) {
                Ok((n, source)) => {
                    self.core.receive(Instant::now(), source, &buf[..n]);
                    // Whatever else came meanwhile, without waiting.
                    let _ = self.socket.set_nonblocking(true);
                    while let Ok((n, source)) = self.socket.recv_from(&mut buf) {
                        self.core.receive(Instant::now(), source, &buf[..n]);
                    }
                    let _ = self.socket.set_nonblocking(false);
                }
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
                // An ICMP "port unreachable" from an earlier send, and the like: keep going.
                Err(_) => {}
            }
            self.flush();
        }
    }

    fn flush(&mut self) {
        while let Some(out) = self.core.poll() {
            match out {
                Output::Transmit { to, data } => {
                    let _ = self.socket.send_to(&data, to);
                }
                Output::Signal(s) => (self.signals)(s),
                Output::Play(pcm) => self.audio.play_frame(&pcm),
                Output::Event(e) => (self.events)(e),
            }
        }
        *self.stats.lock().unwrap_or_else(|e| e.into_inner()) = self.core.stats();
    }
}

/// Where a channel bound with `JoinOptions { bind: Some(LOCALHOST) }` lives:
/// tests on one computer, with no network.
pub const LOCALHOST: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);

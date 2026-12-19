//! A channel's thread: it owns the UDP socket, the [`Core`] and the
//! [`AudioIo`], and runs them on the clock; the owner talks to it through
//! [`Channel`].

use std::io::ErrorKind;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::audio::{AudioIo, OpenError, Which};
use crate::core::{Core, Output};
use crate::echo::Echo;
use crate::{ChannelConfig, ChannelError, Event, Fallback, SignalIn, SignalOut, Stats};

/// The microphone is read at least this often.
const POLL: Duration = Duration::from_millis(4);
/// At most this many microphone frames (100 ms) are taken in one turn of the
/// channel's thread, before it sees to the network, the timers and its owner.
const MIC_FRAMES_PER_TURN: usize = 5;

/// How to join, beyond the [`ChannelConfig`] (defaults for real calls).
#[derive(Clone, Debug)]
pub struct JoinOptions {
    /// The address the socket binds to; None: this computer's IPv4 address
    /// on the route to the internet (no packet is sent to find it).
    pub bind: Option<IpAddr>,
    /// ICE and DTLS must be up this long after the server's answer.
    pub connect_timeout: Duration,
    /// A connection that was up and has heard nothing from the server this
    /// long is lost ([`crate::ChannelState::Reconnecting`]).
    pub lost_after: Duration,
}

impl Default for JoinOptions {
    fn default() -> JoinOptions {
        JoinOptions {
            bind: None,
            connect_timeout: Duration::from_secs(15),
            lost_after: Duration::from_secs(4),
        }
    }
}

enum Command {
    Signal(SignalIn),
    Mute(bool),
    Listen(bool),
    Pause(bool),
    Replace,
    Device(Which, Option<String>),
    Leave,
}

/// Opens `which` on `wanted` (None: the default); a device that is not
/// there or will not open is replaced by the default, and that is said
/// (`why`). Only when not even the default opens is it an error.
fn open_or_default(
    audio: &mut dyn AudioIo,
    which: Which,
    wanted: Option<&str>,
    why: Fallback,
) -> Result<Option<Event>, ChannelError> {
    match (audio.open(which, wanted), wanted) {
        (Ok(()), _) => Ok(None),
        (Err(_), Some(_)) => match audio.open(which, None) {
            Ok(()) => Ok(Some(Event::Device { which, why })),
            Err(OpenError::NotThere) => Err(which.none_error()),
            Err(OpenError::Failed(e)) => Err(e),
        },
        (Err(OpenError::NotThere), None) => Err(which.none_error()),
        (Err(OpenError::Failed(e)), None) => Err(e),
    }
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
        Channel::join_with(
            cfg,
            Box::new(crate::devices::CpalAudio::new()),
            signals,
            events,
        )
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
        let (socket, local) = bind(options.bind)?;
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
        // The devices asked for, or the defaults (said once the thread runs).
        let mut first = Vec::new();
        first.extend(open_or_default(
            audio.as_mut(),
            Which::Microphone,
            cfg.input.as_deref(),
            Fallback::Missing,
        )?);
        first.extend(open_or_default(
            audio.as_mut(),
            Which::Speaker,
            cfg.output.as_deref(),
            Fallback::Missing,
        )?);
        let (tx, rx) = mpsc::channel();
        let stats = Arc::new(Mutex::new(Stats::default()));
        for e in first {
            events(e);
        }
        let runner = Runner {
            core,
            socket,
            echo: Echo::new(crate::echo::Settings::default()),
            bind: options.bind,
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

    /// Not listening, the friend's voice is played as silence (the call
    /// paused); the connection and the decoding go on.
    pub fn set_listening(&self, on: bool) {
        let _ = self.tx.send(Command::Listen(on));
    }

    /// Paused, silent both ways in one step: our microphone sends silence
    /// (the track stays) and the friend is played as silence, at once and
    /// whatever the friend's app does; false: both back.
    pub fn set_paused(&self, paused: bool) {
        let _ = self.tx.send(Command::Pause(paused));
    }

    /// The connection was lost ([`crate::ChannelState::Reconnecting`]): a
    /// new socket on this computer's address now and a new peer connection,
    /// whose offer goes out as [`SignalOut::Replace`]. Nothing happens when
    /// the computer has no network yet (ask again later).
    pub fn replace(&self) {
        let _ = self.tx.send(Command::Replace);
    }

    /// Switches the microphone or speaker while the call goes on (None:
    /// the system's default). One that is not there: the default, said as
    /// [`Event::Device`].
    pub fn set_device(&self, which: Which, device: Option<String>) {
        let _ = self.tx.send(Command::Device(which, device));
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

    pub fn set_listening(&self, on: bool) {
        let _ = self.0.send(Command::Listen(on));
    }

    pub fn set_paused(&self, paused: bool) {
        let _ = self.0.send(Command::Pause(paused));
    }

    pub fn replace(&self) {
        let _ = self.0.send(Command::Replace);
    }

    pub fn set_device(&self, which: Which, device: Option<String>) {
        let _ = self.0.send(Command::Device(which, device));
    }
}

/// A UDP socket on `ip`, or on this computer's address on the route to
/// the internet now.
fn bind(ip: Option<IpAddr>) -> Result<(UdpSocket, SocketAddr), ChannelError> {
    let ip = match ip {
        Some(ip) => ip,
        None => IpAddr::V4(crate::net::lan_ipv4().ok_or(ChannelError::CannotConnect)?),
    };
    let socket = UdpSocket::bind(SocketAddr::new(ip, 0))
        .map_err(|e| ChannelError::Internal(format!("the socket could not open: {}", e.kind())))?;
    let local = socket
        .local_addr()
        .map_err(|e| ChannelError::Internal(format!("the socket has no address: {}", e.kind())))?;
    Ok((socket, local))
}

struct Runner {
    core: Core,
    socket: UdpSocket,
    /// Echo cancelling on the microphone, with what is played as its
    /// reference (called only from this thread, which starts none).
    echo: Echo,
    /// The address to bind a replacement socket to (None: the computer's own, then).
    bind: Option<IpAddr>,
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
                    Ok(Command::Listen(on)) => self.core.set_listening(on),
                    Ok(Command::Pause(p)) => {
                        self.core.set_muted(p);
                        self.core.set_listening(!p);
                    }
                    Ok(Command::Replace) => self.replace(now),
                    Ok(Command::Device(which, device)) => {
                        self.device(which, device.as_deref(), Fallback::Missing);
                    }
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
            if let Some(which) = self.audio.lost() {
                self.device(which, None, Fallback::Lost);
            }
            // A computer too busy to keep up with its microphone loses some
            // of its sound (the device keeps the last 200 ms), never the call:
            // reading until the microphone had nothing left, the thread never
            // came back to the network, the timers or a Leave.
            for _ in 0..MIC_FRAMES_PER_TURN {
                let Some(mut frame) = self.audio.mic_frame() else {
                    break;
                };
                if std::env::var_os("PROBE_NO_ECHO").is_none() {
                    self.echo.capture(&mut frame);
                }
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

    fn replace(&mut self, now: Instant) {
        // No network now: nothing to bind to; the owner asks again later.
        let Ok((socket, local)) = bind(self.bind) else {
            return;
        };
        match self.core.replace(now, local) {
            Ok(()) => self.socket = socket,
            Err(e) => (self.events)(Event::Error(e)),
        }
        self.flush();
    }

    /// Opens `which` on `wanted` (or the default, said as `why`); when not
    /// even the default opens, the call cannot go on.
    fn device(&mut self, which: Which, wanted: Option<&str>, why: Fallback) {
        let opened = if wanted.is_none() && why == Fallback::Lost {
            // The one in use stopped: the default now, and say so.
            match self.audio.open(which, None) {
                Ok(()) => Ok(Some(Event::Device { which, why })),
                Err(OpenError::NotThere) => Err(which.none_error()),
                Err(OpenError::Failed(e)) => Err(e),
            }
        } else {
            open_or_default(self.audio.as_mut(), which, wanted, why)
        };
        match opened {
            Ok(Some(e)) => (self.events)(e),
            Ok(None) => {}
            Err(e) => (self.events)(Event::Error(e)),
        }
    }

    fn flush(&mut self) {
        while let Some(out) = self.core.poll() {
            match out {
                Output::Transmit { to, data } => {
                    let _ = self.socket.send_to(&data, to);
                }
                Output::Signal(s) => (self.signals)(s),
                Output::Play(pcm) => {
                    // The reference first: what goes to the speaker may come back.
                    if std::env::var_os("PROBE_NO_ECHO").is_none() {
                        self.echo.render(&pcm);
                    }
                    self.audio.play_frame(&pcm);
                }
                Output::Event(e) => (self.events)(e),
            }
        }
        *self.stats.lock().unwrap_or_else(|e| e.into_inner()) = self.core.stats();
    }
}

/// Where a channel bound with `JoinOptions { bind: Some(LOCALHOST) }` lives:
/// tests on one computer, with no network.
pub const LOCALHOST: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);

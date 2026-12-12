//! The signalling the relay does for a 1-to-1 call, against a [`StandInSfu`].

use std::sync::{Arc, Mutex};

use super::StandInSfu;
use crate::channel::ChannelHandle;
use crate::{SignalIn, SignalOut};

/// Signalling for a 1-to-1 call through a [`StandInSfu`], as the relay does
/// it: member `m` publishes track `s<m>`; once both have, each hears the other.
pub struct Switchboard {
    sfu: Arc<StandInSfu>,
    board: Mutex<Board>,
}

#[derive(Default)]
struct Board {
    sessions: [Option<String>; 2],
    handles: [Option<ChannelHandle>; 2],
    /// Signals for a member whose channel is not attached yet.
    waiting: [Vec<SignalIn>; 2],
    /// Everything the members sent, in order (to check what left the app).
    sent: Vec<(u8, SignalOut)>,
    errors: Vec<String>,
}

impl Switchboard {
    pub fn new(sfu: Arc<StandInSfu>) -> Arc<Switchboard> {
        Arc::new(Switchboard {
            sfu,
            board: Mutex::default(),
        })
    }

    /// The `signals` callback for member `m`'s [`crate::Channel::join`].
    pub fn signals_of(self: &Arc<Self>, m: u8) -> Box<dyn Fn(SignalOut) + Send + Sync> {
        let me = self.clone();
        Box::new(move |s| me.on_signal(m, s))
    }

    /// Member `m`'s channel, once joined: signals reach it from now on.
    pub fn attach(&self, m: u8, handle: ChannelHandle) {
        let mut b = self.lock();
        for s in std::mem::take(&mut b.waiting[usize::from(m)]) {
            handle.signal(s);
        }
        b.handles[usize::from(m)] = Some(handle);
    }

    /// Every signal the members sent.
    pub fn sent(&self) -> Vec<(u8, SignalOut)> {
        self.lock().sent.clone()
    }

    pub fn errors(&self) -> Vec<String> {
        self.lock().errors.clone()
    }

    /// Member `m`'s SFU session, once it published.
    pub fn session(&self, m: u8) -> Option<String> {
        self.lock().sessions[usize::from(m)].clone()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Board> {
        self.board.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn on_signal(&self, m: u8, signal: SignalOut) {
        let mut b = self.lock();
        b.sent.push((m, signal.clone()));
        let i = usize::from(m.min(1));
        let r = match signal {
            SignalOut::Publish { offer } => self.publish(&mut b, i, &offer),
            SignalOut::Answer { sdp } => match &b.sessions[i] {
                Some(session) => self.sfu.renegotiate(session, &sdp),
                None => Err("an answer before a session".into()),
            },
        };
        if let Err(e) = r {
            b.errors.push(e);
        }
    }

    fn publish(&self, b: &mut Board, i: usize, offer: &str) -> Result<(), String> {
        let session = self.sfu.new_session()?;
        let answer = self.sfu.publish(&session, offer, &format!("s{i}"))?;
        b.sessions[i] = Some(session);
        deliver(b, i, SignalIn::Answer { sdp: answer });
        if let [Some(a), Some(z)] = b.sessions.clone() {
            for (me, mine, theirs, track) in [(0, &a, &z, "s1"), (1, &z, &a, "s0")] {
                let (offer, _mid) = self.sfu.subscribe(mine, theirs, track)?;
                deliver(b, me, SignalIn::Offer { sdp: offer });
            }
        }
        Ok(())
    }
}

fn deliver(b: &mut Board, i: usize, s: SignalIn) {
    match &b.handles[i] {
        Some(h) => h.signal(s),
        None => b.waiting[i].push(s),
    }
}

//! The signalling the relay does for a 1-to-1 call, against a [`StandInSfu`].

use std::sync::{Arc, Mutex};

use super::StandInSfu;
use crate::channel::ChannelHandle;
use crate::{SignalIn, SignalOut};

/// Signalling for a 1-to-1 call through a [`StandInSfu`], as the relay does
/// it: member `m` publishes track `s<m>`; once both have, each hears the
/// other. A replacement ([`SignalOut::Replace`]) closes the member's old
/// tracks and the friend's subscription to them, publishes on a new session
/// and subscribes both again (contract §11.3). A member has at most one
/// offer waiting for its answer: a subscription that must be made again
/// while one waits is made once that answer came (the SFU takes one
/// renegotiation at a time).
pub struct Switchboard {
    sfu: Arc<StandInSfu>,
    board: Mutex<Board>,
}

#[derive(Default)]
struct Board {
    sessions: [Option<String>; 2],
    /// Each member's published mid and subscription mid, on its session.
    mids: [Option<String>; 2],
    subs: [Option<String>; 2],
    /// The member answered the offer of its subscription.
    listening: [bool; 2],
    /// Its subscription must be made again once it answered (the friend replaced).
    resub: [bool; 2],
    /// Replacements done.
    replaced: u32,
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

    /// How many replacements the members asked for.
    pub fn replaced(&self) -> u32 {
        self.lock().replaced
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
            SignalOut::Replace { offer } => {
                b.replaced += 1;
                let j = 1 - i;
                if let Some(old) = b.sessions[i].take() {
                    let mids: Vec<String> = [b.mids[i].take(), b.subs[i].take()]
                        .into_iter()
                        .flatten()
                        .collect();
                    let _ = self.sfu.close_tracks(&old, &mids);
                }
                b.listening[i] = false;
                b.resub[i] = false;
                // The friend heard our old track: that subscription goes
                // (now, or once its waiting offer is answered).
                match (b.sessions[j].clone(), b.subs[j].clone(), b.listening[j]) {
                    (Some(friend), Some(sub), true) => {
                        let _ = self.sfu.close_tracks(&friend, &[sub]);
                        b.subs[j] = None;
                    }
                    (Some(_), Some(_), false) => b.resub[j] = true,
                    _ => {}
                }
                self.publish(&mut b, i, &offer)
            }
            SignalOut::Answer { sdp } => match b.sessions[i].clone() {
                Some(session) => {
                    let done = self.sfu.renegotiate(&session, &sdp);
                    b.listening[i] = done.is_ok();
                    if done.is_ok() && b.resub[i] {
                        b.resub[i] = false;
                        if let Some(sub) = b.subs[i].take() {
                            let _ = self.sfu.close_tracks(&session, &[sub]);
                        }
                        self.subscribe_all(&mut b)
                    } else {
                        done
                    }
                }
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
        b.mids[i] = crate::sdp::first_audio_mid_of(offer).map(str::to_owned);
        b.sessions[i] = Some(session);
        deliver(b, i, SignalIn::Answer { sdp: answer });
        self.subscribe_all(b)
    }

    /// Once both published: each member without a subscription hears the other.
    fn subscribe_all(&self, b: &mut Board) -> Result<(), String> {
        if let [Some(a), Some(z)] = b.sessions.clone() {
            for (me, mine, theirs, track) in [(0, &a, &z, "s1"), (1, &z, &a, "s0")] {
                if b.subs[me].is_some() {
                    continue;
                }
                let (offer, mid) = self.sfu.subscribe(mine, theirs, track)?;
                b.subs[me] = Some(mid);
                b.listening[me] = false;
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

//! A small adaptive jitter buffer for 20 ms Opus frames, keyed by RTP time
//! (48 kHz units). Playing starts `target` frames after the first packet;
//! then one frame every 20 ms: the packet for that moment, else the next
//! packet's FEC, else concealment. A packet after its moment is late
//! (dropped, and the delay grows a frame); a buffer that stays deeper than
//! needed drops a frame. When nothing has come late for [`CALM_POPS`] frames
//! (2 s), the delay aimed for comes down a frame: a network that was jittery
//! for a while and is calm again does not keep the delay it needed then.
//!
//! The sender's time can fall behind ours for good: its computer stalled
//! and dropped some sound (a microphone that took its time to open, a busy
//! machine), or its sound card's clock runs a little slow. Then every packet
//! comes after its moment. Once the delay is at its most and packets keep
//! coming late ([`LATE_RUN`] in a row), the buffer starts again from the
//! newest, `target` frames behind it, instead of dropping every packet from
//! then on (the friend would hear nothing again).

use std::collections::BTreeMap;

use crate::FRAME;

const STEP: u64 = FRAME as u64;
/// 60 ms to start with.
pub const TARGET_FRAMES: u64 = 3;
/// At most 200 ms.
pub const MAX_FRAMES: u64 = 10;
/// A packet this far from where the buffer is (either way) means the sender
/// started again: the buffer starts again from it (1 s).
const RESYNC_FRAMES: u64 = 50;
/// Late packets in a row, with the delay at its most, that mean the sender's
/// time fell behind ours for good.
pub const LATE_RUN: u32 = 3;
/// Frames played with nothing late (2 s) after which the delay aimed for
/// comes down a frame.
pub const CALM_POPS: u32 = 100;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Play {
    Packet(Vec<u8>),
    /// The frame is missing; this is the next one, whose FEC rebuilds it.
    Recover(Vec<u8>),
    Conceal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Push {
    Accepted,
    Duplicate,
    Late,
    /// Late again and again: the buffer started again from it (kept, to play).
    Restarted,
}

#[derive(Default)]
pub struct Jitter {
    packets: BTreeMap<u64, Vec<u8>>,
    /// The RTP time of the next frame to play (None: not started).
    next: Option<u64>,
    /// The delay aimed for, in frames.
    target: u64,
    /// Pops in a row that found the buffer deeper than target + 2.
    deep: u32,
    /// The next pop repeats (conceals) instead of moving on: the delay grows.
    stretch: bool,
    /// The RTP time of the frame the last pop gave (None: it repeated).
    popped: Option<u64>,
    /// Late packets in a row with the delay at its most.
    late_run: u32,
    /// Frames played since the last late packet.
    calm: u32,
}

impl Jitter {
    pub fn new() -> Jitter {
        Jitter {
            target: TARGET_FRAMES,
            ..Jitter::default()
        }
    }

    /// Whether playing has begun (the first packet came).
    pub fn started(&self) -> bool {
        self.next.is_some()
    }

    /// The delay now, in frames: from the next frame to play to the newest held.
    pub fn depth(&self) -> u64 {
        match (self.next, self.packets.last_key_value()) {
            (Some(n), Some((&ts, _))) if ts >= n => (ts - n) / STEP + 1,
            _ => 0,
        }
    }

    pub fn target(&self) -> u64 {
        self.target
    }

    /// The RTP time of the frame the last [`Jitter::pop`] was for.
    #[cfg(test)]
    pub fn popped(&self) -> Option<u64> {
        self.popped
    }

    pub fn push(&mut self, ts: u64, packet: Vec<u8>) -> Push {
        let Some(next) = self.next else {
            // The first packet: playing starts `target` frames from now.
            self.next = Some(ts);
            self.packets.insert(ts, packet);
            return Push::Accepted;
        };
        let far = RESYNC_FRAMES * STEP;
        if ts + far < next || ts > next + far {
            self.packets.clear();
            self.next = Some(ts);
            self.packets.insert(ts, packet);
            return Push::Accepted;
        }
        if ts < next {
            self.calm = 0;
            if self.target < MAX_FRAMES {
                self.target += 1;
                self.stretch = true;
                return Push::Late;
            }
            self.late_run += 1;
            if self.late_run < LATE_RUN {
                return Push::Late;
            }
            // The sender's time fell behind ours for good: play from this
            // packet on, `target` frames from now (the packets held, all
            // newer, stay).
            self.target = TARGET_FRAMES;
            self.next = Some(ts.saturating_sub(self.target * STEP));
            self.stretch = false;
            self.deep = 0;
            self.late_run = 0;
            self.packets.insert(ts, packet);
            return Push::Restarted;
        }
        self.late_run = 0;
        if self.packets.contains_key(&ts) {
            return Push::Duplicate;
        }
        self.packets.insert(ts, packet);
        Push::Accepted
    }

    /// The next 20 ms to play (call every 20 ms once started).
    pub fn pop(&mut self) -> Play {
        let Some(mut next) = self.next else {
            return Play::Conceal;
        };
        if self.stretch {
            self.stretch = false;
            self.popped = None;
            return Play::Conceal;
        }
        // Calm for a while: aim a frame lower (the buffer then plays down to it).
        self.calm += 1;
        if self.calm >= CALM_POPS && self.target > TARGET_FRAMES {
            self.target -= 1;
            self.calm = 0;
        }
        // Too deep for a while: skip a frame (the sender's clock runs fast,
        // or a burst came in).
        if self.depth() > self.target + 2 {
            self.deep += 1;
        } else {
            self.deep = 0;
        }
        if self.depth() > MAX_FRAMES || self.deep >= 25 {
            self.packets.remove(&next);
            next += STEP;
            self.deep = 0;
            if self.target > TARGET_FRAMES {
                self.target -= 1;
            }
        }
        // (Nothing older than `next` is ever held: `push` refuses it as late.)
        self.next = Some(next + STEP);
        self.popped = Some(next);
        if let Some(p) = self.packets.remove(&next) {
            Play::Packet(p)
        } else if let Some(p) = self.packets.get(&(next + STEP)) {
            Play::Recover(p.clone())
        } else {
            Play::Conceal
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(i: u64) -> Vec<u8> {
        vec![i as u8]
    }

    const T0: u64 = 1_000_000;

    fn ts(i: u64) -> u64 {
        T0 + i * STEP
    }

    #[test]
    fn in_order_frames_play_in_order() {
        let mut j = Jitter::new();
        assert!(!j.started());
        assert_eq!(j.pop(), Play::Conceal);
        for i in 0..5 {
            assert_eq!(j.push(ts(i), p(i)), Push::Accepted);
        }
        assert!(j.started());
        assert_eq!(j.depth(), 5);
        for i in 0..5 {
            assert_eq!(j.pop(), Play::Packet(p(i)));
        }
        assert_eq!(j.pop(), Play::Conceal);
        assert_eq!(j.depth(), 0);
    }

    #[test]
    fn reordered_and_duplicate_frames() {
        let mut j = Jitter::new();
        for i in [0, 2, 1, 4, 3, 5] {
            j.push(ts(i), p(i));
        }
        assert_eq!(j.push(ts(3), p(3)), Push::Duplicate);
        for i in 0..6 {
            assert_eq!(j.pop(), Play::Packet(p(i)));
        }
    }

    /// A lost frame: the next packet's FEC rebuilds it; two lost in a row:
    /// the first is concealed.
    #[test]
    fn loss_uses_fec_then_concealment() {
        let mut j = Jitter::new();
        for i in [0, 3, 4] {
            j.push(ts(i), p(i));
        }
        assert_eq!(j.pop(), Play::Packet(p(0)));
        assert_eq!(j.pop(), Play::Conceal);
        assert_eq!(j.pop(), Play::Recover(p(3)));
        assert_eq!(j.pop(), Play::Packet(p(3)));
        assert_eq!(j.pop(), Play::Packet(p(4)));
    }

    /// A burst of 20% loss (5 of every 25 frames): every frame is played,
    /// as a packet, a recovery or a concealment.
    #[test]
    fn a_loss_burst_never_stops_the_output() {
        let mut j = Jitter::new();
        let mut kinds = [0usize; 3];
        // Frame i arrives at 20·i ms; playing runs 60 ms behind.
        for t in 0..103u64 {
            if t < 100 && t % 25 < 20 {
                j.push(ts(t), p(t));
            }
            if t >= TARGET_FRAMES {
                match j.pop() {
                    Play::Packet(_) => kinds[0] += 1,
                    Play::Recover(_) => kinds[1] += 1,
                    Play::Conceal => kinds[2] += 1,
                }
            }
        }
        // Each burst: 4 concealed and the 5th rebuilt from the next packet,
        // except the last, which has no next packet.
        assert_eq!(kinds, [80, 3, 17]);
    }

    #[test]
    fn a_late_frame_is_dropped_and_the_delay_grows() {
        let mut j = Jitter::new();
        j.push(ts(0), p(0));
        j.push(ts(1), p(1));
        assert_eq!(j.pop(), Play::Packet(p(0)));
        assert_eq!(j.pop(), Play::Packet(p(1)));
        assert_eq!(j.push(ts(1), p(1)), Push::Late);
        assert_eq!(j.target(), TARGET_FRAMES + 1);
        // The next pop stretches (repeats) instead of moving on.
        j.push(ts(2), p(2));
        assert_eq!(j.pop(), Play::Conceal);
        assert_eq!(j.pop(), Play::Packet(p(2)));
        // The delay never grows past the maximum: a late packet then is only dropped.
        for _ in TARGET_FRAMES + 1..MAX_FRAMES {
            assert_eq!(j.push(ts(0), p(0)), Push::Late);
        }
        assert_eq!(j.target(), MAX_FRAMES);
        assert_eq!(j.push(ts(0), p(0)), Push::Late);
        assert_eq!(j.target(), MAX_FRAMES);
        // A buffer that then stays deep brings the delay back down.
        let mut j = Jitter::new();
        j.push(ts(0), p(0));
        j.pop();
        j.push(ts(0), p(0));
        assert_eq!(j.target(), TARGET_FRAMES + 1);
        for i in 1..40 {
            j.push(ts(i), p(i));
        }
        for _ in 0..20 {
            j.pop();
        }
        assert_eq!(j.target(), TARGET_FRAMES);
    }

    /// The buffer never holds more than 200 ms: a deep one skips frames.
    #[test]
    fn a_deep_buffer_shrinks() {
        let mut j = Jitter::new();
        for i in 0..20 {
            j.push(ts(i), p(i));
        }
        assert_eq!(j.depth(), 20);
        let mut played = Vec::new();
        for _ in 0..20 {
            if let Play::Packet(x) = j.pop() {
                played.push(x[0]);
            }
        }
        assert!(played.len() < 20, "{played:?}");
        assert!(
            played.windows(2).all(|w| w[0] < w[1]),
            "in order: {played:?}"
        );
        // Staying a little too deep for a long time also skips (clock drift).
        let mut j = Jitter::new();
        for i in 0..8 {
            j.push(ts(i), p(i));
        }
        let mut skipped = false;
        for i in 8..60 {
            j.push(ts(i), p(i));
            if let Play::Packet(x) = j.pop()
                && x[0] as u64 != (i - 8)
            {
                skipped = true;
            }
        }
        assert!(skipped);
    }

    /// The sender's time falls behind ours for good (it stopped for 100 ms
    /// to almost 1 s and goes on where it was, as after a microphone that
    /// took its time to open): its packets are late, the delay grows (to its
    /// most, then the buffer starts again from the newest), and every packet
    /// plays again, in order, after no more than a moment of concealment.
    #[test]
    fn a_sender_that_falls_behind_for_good_is_heard_again() {
        for behind in [5u64, 25, 49] {
            let mut j = Jitter::new();
            // In time: frame i arrives at 20·i ms; playing runs 60 ms behind.
            let mut played = Vec::new();
            for t in 0..50u64 {
                j.push(ts(t), p(t));
                if t >= TARGET_FRAMES {
                    played.push(j.pop());
                }
            }
            assert!(played.iter().all(|x| matches!(x, Play::Packet(_))));
            // `behind` frames with nothing, then frames 50, 51… each 20 ms apart.
            for _ in 0..behind {
                j.pop();
            }
            let mut after = Vec::new();
            for t in 50..150u64 {
                let push = j.push(ts(t), p(t));
                assert_ne!(push, Push::Duplicate);
                after.push(j.pop());
            }
            let first = after
                .iter()
                .position(|x| matches!(x, Play::Packet(_)))
                .expect("heard again");
            assert!(
                first <= 12,
                "{behind} behind: heard again only after {first} frames"
            );
            // From then on, every frame plays as a packet, in order.
            let frames: Vec<u8> = after[first..]
                .iter()
                .map(|x| match x {
                    Play::Packet(b) => b[0],
                    other => panic!("{behind} behind: {other:?} after the first packet"),
                })
                .collect();
            assert!(frames.windows(2).all(|w| w[1] == w[0] + 1), "{frames:?}");
            assert!(j.target() < MAX_FRAMES);
        }
    }

    /// A late packet now and then with the delay at its most is only dropped:
    /// the buffer starts again only when they keep coming late.
    #[test]
    fn late_now_and_then_does_not_start_again() {
        let mut j = Jitter::new();
        j.push(ts(0), p(0));
        for _ in 0..MAX_FRAMES {
            j.pop();
        }
        for _ in TARGET_FRAMES..MAX_FRAMES {
            j.push(ts(0), p(0));
        }
        assert_eq!(j.target(), MAX_FRAMES);
        for i in 0..LATE_RUN as u64 - 1 {
            assert_eq!(j.push(ts(1 + i), p(1)), Push::Late);
        }
        // One in time (frame 10 is next) breaks the run.
        assert_eq!(j.push(ts(10), p(10)), Push::Accepted);
        for i in 0..LATE_RUN as u64 - 1 {
            assert_eq!(j.push(ts(3 + i), p(3)), Push::Late);
        }
        assert_eq!(j.push(ts(6), p(6)), Push::Restarted);
        assert_eq!(j.target(), TARGET_FRAMES);
        assert_eq!(j.pop(), Play::Conceal);
        assert_eq!(j.pop(), Play::Conceal);
        assert_eq!(j.pop(), Play::Recover(p(6)));
        assert_eq!(j.pop(), Play::Packet(p(6)));
    }

    /// After late packets raised the delay, 2 s with nothing late bring it
    /// down a frame at a time, to where it started (not below).
    #[test]
    fn a_calm_network_brings_the_delay_back_down() {
        let mut j = Jitter::new();
        j.push(ts(0), p(0));
        for _ in 0..4 {
            j.pop();
        }
        for _ in 0..3 {
            assert_eq!(j.push(ts(0), p(0)), Push::Late);
        }
        assert_eq!(j.target(), TARGET_FRAMES + 3);
        // In time from now on (frame 4 is next), each frame just before its
        // moment: never late, never deep (so only the calm brings it down).
        let mut i = 4;
        let mut targets = Vec::new();
        for _ in 0..5 * CALM_POPS {
            j.push(ts(i), p(i));
            i += 1;
            j.pop();
            targets.push(j.target());
        }
        let calm = CALM_POPS as usize;
        assert_eq!(targets[calm - 3], TARGET_FRAMES + 3, "not before 2 s");
        assert_eq!(targets[calm + 5], TARGET_FRAMES + 2);
        assert_eq!(*targets.last().unwrap(), TARGET_FRAMES, "and never below");
    }

    /// A packet far from where the buffer is: the sender started again.
    #[test]
    fn a_jump_starts_again() {
        let mut j = Jitter::new();
        j.push(ts(0), p(0));
        assert_eq!(j.push(ts(500), p(9)), Push::Accepted);
        assert_eq!(j.pop(), Play::Packet(p(9)));
        assert_eq!(j.push(ts(10), p(1)), Push::Accepted);
        assert_eq!(j.pop(), Play::Packet(p(1)));
    }
}

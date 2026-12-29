//! The relay's time, estimated from round trips (docs/online-play.md §6).
//!
//! The relay stamps each frame as it arrives and answers with a receipt that
//! carries the stamp. For a frame we sent at `sent` (our clock) whose receipt
//! came back at `received`, the relay stamped it in between, so the offset
//! (relay time − our time) lies in `[stamp − received, stamp − sent]`. That
//! holds on any link, slow or lopsided: a round trip can only be wide, never
//! wrong. It is wrong only if the receipt is not for that send (a resend that
//! keeps its first stamp, or two syncs in flight), and the session gives this
//! estimator only round trips whose receipt answers exactly that send. (Just
//! after the relay restarts, its stamps can be up to a tenth of a second ahead
//! of its clock, and an estimate made from them as much too high.)
//!
//! - **The offset** is the middle of the narrowest round trip seen (as NTP's
//!   clock filter does). Its error is at most half that round trip, and only
//!   the difference between its two directions moves it: zero on a symmetric
//!   link, half the asymmetry on a lopsided one. Clocks run at slightly
//!   different rates, so a round trip's width grows with its age
//!   ([`DRIFT_PPM`]); a newer round trip replaces it once it is narrower.
//!   A link that turns slow keeps the old, narrow estimate: it is still right.
//! - **A change of offset** (the relay restarted on another machine, this
//!   computer slept while its monotonic clock stood still): a round trip that
//!   cannot hold the current estimate starts it again.
//! - **The way up** (how long our message takes to reach the relay, for your
//!   own clock: docs/online-testing.md H16) is the larger of the latest
//!   round trip's and the median of the last [`RECENT`]: a link that turns
//!   slow counts from the first frame sent on it (your clock then errs on the
//!   safe side), one that turns fast from the second. **The round trip** is
//!   the median of the last [`RECENT`].

use std::collections::VecDeque;

/// How far two computers' clocks can drift apart: 100 parts per million
/// (0.1 ms a second), a cheap quartz without time sync. With time sync they
/// drift far less.
pub const DRIFT_PPM: u64 = 100;

/// The way up and the round trip follow the median of this many latest round trips.
pub const RECENT: usize = 3;

/// One of our frames and its receipt: when it left (our ms), the relay's
/// stamp (relay ms), and when the receipt came back (our ms).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RoundTrip {
    pub sent: u64,
    pub stamp: u64,
    pub received: u64,
}

impl RoundTrip {
    pub fn rtt(&self) -> u64 {
        self.received.saturating_sub(self.sent)
    }

    /// The smallest and largest offsets (relay − ours) this round trip allows.
    fn bounds(&self) -> (i64, i64) {
        let stamp = self.stamp as i64;
        (stamp - self.received as i64, stamp - self.sent as i64)
    }

    /// The bounds at `now`: wider by what the clocks may have drifted since.
    fn bounds_at(&self, now: u64) -> (i64, i64) {
        let drift = drift(now.saturating_sub(self.received));
        let (low, high) = self.bounds();
        (low - drift, high + drift)
    }

    fn width_at(&self, now: u64) -> i64 {
        let (low, high) = self.bounds_at(now);
        high - low
    }

    fn middle(&self) -> i64 {
        let (low, high) = self.bounds();
        low + (high - low) / 2
    }
}

/// How far the clocks may have drifted apart in `ms`.
fn drift(ms: u64) -> i64 {
    (ms.saturating_mul(DRIFT_PPM) / 1_000_000) as i64
}

fn median(mut values: Vec<u64>) -> Option<u64> {
    if values.is_empty() {
        return None;
    }
    values.sort_unstable();
    Some(values[(values.len() - 1) / 2])
}

/// The relay-time estimate.
#[derive(Debug, Clone, Default)]
pub struct RelayClock {
    /// The narrowest round trip (counting its age) that agrees with the newer ones.
    best: Option<RoundTrip>,
    /// The latest round trips, newest last.
    recent: VecDeque<RoundTrip>,
}

impl RelayClock {
    /// Takes a round trip whose receipt answers exactly that send.
    pub fn add(&mut self, trip: RoundTrip) {
        if trip.received < trip.sent {
            return;
        }
        let now = trip.received;
        match self.best {
            Some(best) if agrees(&best, &trip, now) => {
                if trip.rtt() as i64 <= best.width_at(now) {
                    self.best = Some(trip);
                }
            }
            Some(_) => {
                // The offset itself changed: what came before measured another clock.
                self.best = Some(trip);
                self.recent.clear();
            }
            None => self.best = Some(trip),
        }
        if self.recent.len() == RECENT {
            self.recent.pop_front();
        }
        self.recent.push_back(trip);
    }

    /// Relay time − our time (ms), once a round trip has been seen.
    pub fn offset(&self) -> Option<i64> {
        self.best.as_ref().map(RoundTrip::middle)
    }

    /// How long our messages take to reach the relay now (ms): each round
    /// trip's way up is measured against the offset; the larger of the
    /// latest one and the median of the last [`RECENT`].
    pub fn up(&self) -> Option<u64> {
        let offset = self.offset()?;
        let ups: Vec<u64> = self
            .recent
            .iter()
            .map(|t| {
                let up = t.stamp as i64 - offset - t.sent as i64;
                up.clamp(0, t.rtt() as i64) as u64
            })
            .collect();
        let latest = *ups.last()?;
        Some(latest.max(median(ups)?))
    }

    /// The round trip now (ms): the median of the latest ones.
    pub fn rtt(&self) -> Option<u64> {
        median(self.recent.iter().map(RoundTrip::rtt).collect())
    }

    /// The narrowest round trip the offset comes from.
    pub fn best(&self) -> Option<RoundTrip> {
        self.best
    }
}

/// The two round trips allow a common offset (the older one widened by the drift since).
fn agrees(old: &RoundTrip, new: &RoundTrip, now: u64) -> bool {
    let (old_low, old_high) = old.bounds_at(now);
    let (low, high) = new.bounds();
    low <= old_high && old_low <= high
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A relay whose clock is `OFFSET` ms ahead of ours.
    const OFFSET: i64 = 1_765_400_000_000;

    /// A frame sent at `sent` that takes `up` ms to the relay and `down` ms back.
    fn trip(sent: u64, up: u64, down: u64) -> RoundTrip {
        RoundTrip {
            sent,
            stamp: sent + up + OFFSET as u64,
            received: sent + up + down,
        }
    }

    fn fed(trips: &[RoundTrip]) -> RelayClock {
        let mut c = RelayClock::default();
        for t in trips {
            c.add(*t);
        }
        c
    }

    #[test]
    fn nothing_known_before_a_round_trip() {
        let c = RelayClock::default();
        assert_eq!(
            (c.offset(), c.up(), c.rtt(), c.best()),
            (None, None, None, None)
        );
    }

    #[test]
    fn a_symmetric_link_gives_the_offset_exactly_however_slow() {
        for each_way in [5, 800, 3_000] {
            let c = fed(&[
                trip(1_000, each_way, each_way),
                trip(20_000, each_way, each_way),
            ]);
            assert_eq!(c.offset(), Some(OFFSET), "{each_way} ms each way");
            assert_eq!(c.up(), Some(each_way));
            assert_eq!(c.rtt(), Some(2 * each_way));
        }
    }

    #[test]
    fn a_lopsided_link_is_off_by_half_its_asymmetry() {
        // Always 900 ms up and 100 ms back: the middle is 400 ms too far.
        let c = fed(&[trip(1_000, 900, 100), trip(5_000, 900, 100)]);
        assert_eq!(c.offset(), Some(OFFSET + 400));
        // The way up is then half the round trip, the best that can be known.
        assert_eq!(c.up(), Some(500));
        // A link that was ever fast keeps that measure: the way up is then exact.
        let c = fed(&[
            trip(1_000, 5, 5),
            trip(5_000, 900, 100),
            trip(9_000, 900, 100),
        ]);
        assert_eq!(c.offset(), Some(OFFSET));
        assert_eq!(c.up(), Some(900));
    }

    #[test]
    fn a_link_that_turns_slow_keeps_the_narrow_estimate_and_its_way_up_follows_at_once() {
        let mut c = fed(&[trip(0, 5, 5), trip(1_000, 5, 5), trip(2_000, 5, 5)]);
        // A frame sent fast whose receipt came back slow (the change in between), then slow both ways.
        c.add(trip(3_000, 5, 3_000));
        assert_eq!(c.offset(), Some(OFFSET));
        assert_eq!(c.up(), Some(5));
        // The first frame sent on the slow link: its way up counts at once; the round trip is a median.
        c.add(trip(10_000, 3_000, 3_000));
        assert_eq!(
            (c.offset(), c.up(), c.rtt()),
            (Some(OFFSET), Some(3_000), Some(3_005))
        );
        c.add(trip(20_000, 3_000, 3_000));
        assert_eq!(
            (c.offset(), c.up(), c.rtt()),
            (Some(OFFSET), Some(3_000), Some(6_000))
        );
    }

    #[test]
    fn a_link_that_turns_fast_takes_the_narrower_round_trip_at_once() {
        let mut c = fed(&[trip(0, 3_000, 3_000), trip(10_000, 3_000, 3_000)]);
        assert_eq!(c.best().map(|b| b.rtt()), Some(6_000));
        // Sent slow, back fast: narrower, but lopsided: half its asymmetry off, until…
        c.add(trip(20_000, 3_000, 5));
        assert_eq!(c.offset(), Some(OFFSET + 1_497));
        // …the next fast round trip, one frame later. The way up stays slow (the safe side)…
        c.add(trip(24_000, 5, 5));
        assert_eq!((c.offset(), c.up()), (Some(OFFSET), Some(3_000)));
        // …until a second fast frame.
        c.add(trip(25_000, 5, 5));
        assert_eq!((c.up(), c.rtt()), (Some(5), Some(10)));
    }

    #[test]
    fn one_slow_round_trip_never_moves_the_offset_and_the_way_up_only_to_the_safe_side() {
        let mut c = fed(&[trip(0, 40, 40), trip(1_000, 40, 40), trip(2_000, 40, 40)]);
        // A 5 s stall on the way back (a busy relay, a lost packet): nothing moves.
        c.add(trip(3_000, 40, 5_000));
        assert_eq!(
            (c.offset(), c.up(), c.rtt()),
            (Some(OFFSET), Some(40), Some(80))
        );
        // A stall on the way up counts at once: your own clock shows less, never more…
        c.add(trip(9_000, 5_000, 40));
        assert_eq!((c.offset(), c.up()), (Some(OFFSET), Some(5_000)));
        // …and is forgotten at the next frame.
        c.add(trip(16_000, 40, 40));
        assert_eq!(c.up(), Some(40));
    }

    #[test]
    fn an_old_narrow_round_trip_widens_with_the_drift_and_gives_way_to_a_new_one() {
        let mut c = fed(&[trip(0, 5, 5)]);
        // 1,000 s later it may be 100 ms off either way (100 ppm): wider than a 150 ms round trip.
        c.add(trip(1_000_000, 75, 75));
        assert_eq!(c.best().map(|b| b.sent), Some(1_000_000));
        // But not 10 s later: 1 ms of drift each way, still far narrower than 150 ms.
        let mut c = fed(&[trip(0, 5, 5)]);
        c.add(trip(10_000, 75, 75));
        assert_eq!(c.best().map(|b| b.sent), Some(0));
    }

    #[test]
    fn a_new_offset_starts_the_estimate_again() {
        // The relay restarted with its clock 2 s behind: a round trip that cannot hold the old offset.
        let mut c = fed(&[trip(0, 5, 5), trip(1_000, 5, 5), trip(2_000, 300, 300)]);
        let mut behind = trip(10_000, 50, 50);
        behind.stamp -= 2_000;
        c.add(behind);
        assert_eq!(c.offset(), Some(OFFSET - 2_000));
        assert_eq!((c.up(), c.rtt()), (Some(50), Some(100)));
        // This computer slept 60 s: its monotonic clock stood still while the relay's ran on.
        let mut woke = trip(20_000, 50, 50);
        woke.stamp += 60_000 - 2_000;
        c.add(woke);
        assert_eq!(c.offset(), Some(OFFSET - 2_000 + 60_000));
    }

    #[test]
    fn a_change_smaller_than_a_wide_round_trip_waits_for_a_narrow_one() {
        // Fast, then 3 s each way while the relay restarts 1 s behind: the slow
        // round trips still hold the old offset, so the narrow estimate stays…
        let mut c = fed(&[trip(0, 5, 5)]);
        let mut behind = trip(10_000, 3_000, 3_000);
        behind.stamp -= 1_000;
        c.add(behind);
        assert_eq!(c.offset(), Some(OFFSET));
        // …until a narrow one shows the change.
        let mut fast = trip(20_000, 5, 5);
        fast.stamp -= 1_000;
        c.add(fast);
        assert_eq!(c.offset(), Some(OFFSET - 1_000));
        // A relay 1 s behind on a link that was always slow: the newest round trip
        // as wide as the best one replaces it, and its middle is right.
        let mut c = fed(&[trip(0, 3_000, 3_000)]);
        let mut behind = trip(10_000, 3_000, 3_000);
        behind.stamp -= 1_000;
        c.add(behind);
        assert_eq!(c.offset(), Some(OFFSET - 1_000));
    }

    #[test]
    fn a_receipt_before_its_send_is_ignored() {
        let mut c = RelayClock::default();
        c.add(RoundTrip {
            sent: 10,
            stamp: 5,
            received: 5,
        });
        assert_eq!(c.offset(), None);
    }
}

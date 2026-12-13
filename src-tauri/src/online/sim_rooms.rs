//! Several rooms at once (docs/online-multi-game-plan.md §10.2): simulated
//! computers, each running several games, through one relay with one object
//! per room. Each room is a [`Net`] of its own (its own relay object, its own
//! dice, so its story is the same whatever the other rooms do), and all
//! rooms run in one time order. What the rooms share is modelled here, in
//! the [`Door`]: each computer's connection spacer (one opening at a time,
//! at most 20 a minute) and the relay's limit of 30 new connections a minute
//! per address (a refused try counts too: Cloudflare does not say, so the
//! stricter case). Computers can share one address (two people on one
//! network, or two apps on one computer).
//!
//! The model's spacer serves in order of asking (the app's real one puts
//! games in play first: `spacer.rs` and the manager's tests check that).
//!
//! Checked after every run, for every room: everything a room of its own is
//! checked for (`sim.rs`: both logs equal, each message once, clocks and
//! results equal, a final result never changes), plus:
//! - **isolation, exact**: with the door open (no limits), every room but
//!   the faulty one ends with the same logs (and stamps), the same sent
//!   messages and the same chat shown as in the run without the fault;
//! - **isolation, realistic**: with the limits on, no room ends before its
//!   games are over, the relay never closes an honest app with 4400, and no
//!   opening waits at the door longer than the bound.

use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex};

use super::*;

/// The door every connection goes through (shared by all rooms of a run).
#[derive(Debug, Default)]
pub struct Door {
    /// Which computer each room's two apps are: `computers[room] = [creator's, joiner's]`.
    pub computers: Vec<[usize; 2]>,
    /// Each computer's address (computers on one network share one).
    pub addresses: Vec<usize>,
    /// The spacer and the budget per computer; the relay's limit per address.
    pub spacer: bool,
    pub limits: bool,
    /// Per computer: until when its current opening holds the door, and when
    /// each opening began (the budget).
    busy_until: BTreeMap<usize, u64>,
    /// Per (computer, resume?): when openings began.
    starts: BTreeMap<(usize, bool), VecDeque<u64>>,
    /// Per address: when connections reached the relay.
    at_relay: BTreeMap<usize, VecDeque<u64>>,
    /// The longest any opening waited for its turn, and the 4429s given.
    pub max_wait: u64,
    pub refusals: u64,
    pub openings: u64,
}

/// The app's budgets (create/join, resume) and the relay's limit (per minute).
pub const NEW_BUDGET: usize = super::super::spacer::NEW_BUDGET;
pub const RESUME_BUDGET: usize = super::super::spacer::RESUME_BUDGET;
pub const RELAY_LIMIT: usize = 30;
pub const MINUTE: u64 = 60_000;

impl Door {
    /// A connection is asked for at `now`; it takes `delay` to reach the
    /// relay. When it reaches the relay, and whether the relay refuses it (4429).
    pub fn connect(
        &mut self,
        room: usize,
        app: usize,
        now: u64,
        delay: u64,
        holds_seat: bool,
    ) -> (u64, bool) {
        self.openings += 1;
        let computer = self.computers[room][app];
        let mut start = now;
        if self.spacer {
            start = start.max(self.busy_until.get(&computer).copied().unwrap_or(0));
            // A game holding a seat resumes; a code is made or joined.
            let budget = if holds_seat {
                RESUME_BUDGET
            } else {
                NEW_BUDGET
            };
            let starts = self.starts.entry((computer, holds_seat)).or_default();
            while starts.front().is_some_and(|t| *t + MINUTE <= start) {
                starts.pop_front();
            }
            if starts.len() >= budget {
                start = start.max(starts[starts.len() - budget] + MINUTE);
            }
            starts.push_back(start);
            // The handshake: one round trip.
            self.busy_until.insert(computer, start + 2 * delay);
            self.max_wait = self.max_wait.max(start - now);
        }
        let arrives = start + delay;
        let address = self.addresses[computer];
        let seen = self.at_relay.entry(address).or_default();
        while seen.front().is_some_and(|t| *t + MINUTE <= arrives) {
            seen.pop_front();
        }
        let refused = self.limits && seen.len() >= RELAY_LIMIT;
        seen.push_back(arrives);
        if refused {
            self.refusals += 1;
        }
        (arrives, refused)
    }
}

/// How the rooms meet at the door: each room's two computers, each
/// computer's address, and whether the spacer and the relay's limit apply.
pub type DoorPlan = (Vec<[usize; 2]>, Vec<usize>, bool, bool);

/// Each game's view on both apps (role, seq, stamp, message).
pub type Views = Vec<[Option<Vec<ViewEntry>>; 2]>;

/// A fault for every room at once, at a time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AllFault {
    /// The relay is redeployed: every room's object restarts (every socket closes).
    RelayRestart,
    /// Computer `c` changes network: every connection of its apps is lost at once.
    NetworkChange(usize),
    /// Computer `c` sleeps this long.
    Sleep(usize, u64),
    /// Computer `c`'s app crashes: every game comes back from its file.
    Crash(usize),
}

/// What to run.
#[derive(Debug, Clone)]
pub struct Plan {
    pub rooms: usize,
    /// Each room's faults (calm for all but the faulty ones, usually).
    pub faults: Vec<Faults>,
    pub games: u32,
    pub chat: bool,
    pub impolite: bool,
    pub door: Option<DoorPlan>,
    /// Faults for all rooms, by time (sim ms).
    pub all: Vec<(u64, AllFault)>,
}

impl Plan {
    /// `rooms` rooms between two computers (the same friend in all), all calm.
    pub fn calm(rooms: usize) -> Plan {
        Plan {
            rooms,
            faults: vec![Faults::CALM; rooms],
            games: 2,
            chat: true,
            impolite: false,
            door: None,
            all: Vec::new(),
        }
    }
}

/// One room's result, for comparing runs: every game's view on both apps
/// (role, seq, stamp, message), what each window sent, and the chat it showed.
#[derive(Debug, Clone)]
pub struct RoomResult {
    pub views: Views,
    pub sent: [Vec<(u32, u64, OnlineMessage)>; 2],
    pub chat_shown: [BTreeMap<(u32, u64), String>; 2],
    pub outcome: Outcome,
}

pub struct RoomsRun {
    pub rooms: Vec<RoomResult>,
    pub door: Option<Door>,
}

/// The seed of room `r`: its own dice.
pub fn room_seed(seed: u64, room: usize) -> u64 {
    seed.wrapping_mul(1_000_003)
        .wrapping_add(room as u64 * 7_777_777)
}

/// Where a room is in its run (as `sim.rs` runs one room: play in steps of
/// a minute until its games are over, then heal and settle in steps of 30 s).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    Playing,
    Settling {
        since: u64,
    },
    /// Settled at this time: it is still (nothing more is run in it until
    /// every room settled), so its story is exactly its own.
    Done,
}

/// Runs the rooms that are not done in one time order up to `until`, with
/// the faults for all that come due.
fn run_all_until(
    nets: &mut [Net],
    stages: &[Stage],
    until: u64,
    all: &mut VecDeque<(u64, AllFault)>,
    door: &Option<DoorPlan>,
) {
    let live = |i: usize| stages[i] != Stage::Done;
    loop {
        let next = nets
            .iter()
            .enumerate()
            .filter(|(i, _)| live(*i))
            .filter_map(|(i, n)| n.next_at().map(|t| (t, i)))
            .min();
        let fault_at = all.front().map(|(t, _)| *t);
        match (next, fault_at) {
            (_, Some(t)) if t <= until && next.is_none_or(|(n, _)| t <= n) => {
                let (t, fault) = all.pop_front().unwrap();
                for (r, net) in nets.iter_mut().enumerate() {
                    if live(r) {
                        net.run_until(t.max(net.now));
                        apply(net, r, fault, door);
                    }
                }
            }
            (Some((t, i)), _) if t <= until => nets[i].step_one(),
            _ => break,
        }
    }
    for (i, net) in nets.iter_mut().enumerate() {
        if live(i) {
            net.run_until(until);
        }
    }
}

fn apply(net: &mut Net, room: usize, fault: AllFault, door: &Option<DoorPlan>) {
    let apps_of = |c: usize| -> Vec<usize> {
        match door {
            Some((computers, _, _, _)) => (0..2).filter(|a| computers[room][*a] == c).collect(),
            None => (0..2).filter(|a| *a == c).collect(),
        }
    };
    match fault {
        AllFault::RelayRestart => net.restart_relay_now(),
        AllFault::NetworkChange(c) => {
            // The relay notices soon; the app when its ping goes unanswered.
            for app in apps_of(c) {
                net.cut_now(app, 100, 2_000);
            }
        }
        AllFault::Sleep(c, ms) => {
            for app in apps_of(c) {
                net.sleep_now(app, ms);
            }
        }
        AllFault::Crash(c) => {
            for app in apps_of(c) {
                if net.apps[app].session.is_some() {
                    net.crash_now(app);
                }
            }
        }
    }
}

/// Plays every room of `plan` to the end, checks each as `sim.rs` checks a
/// room, and returns each room's result.
pub fn play_rooms(seed: u64, plan: &Plan) -> RoomsRun {
    let door = plan
        .door
        .as_ref()
        .map(|(computers, addresses, spacer, limits)| {
            Arc::new(Mutex::new(Door {
                computers: computers.clone(),
                addresses: addresses.clone(),
                spacer: *spacer,
                limits: *limits,
                ..Door::default()
            }))
        });
    let mut nets: Vec<Net> = (0..plan.rooms)
        .map(|r| {
            let mut net = Net::new(room_seed(seed, r), plan.faults[r]);
            net.games = plan.games;
            net.chat = plan.chat;
            if plan.impolite {
                net.impolite = true;
                net.record = true;
                net.time_control = impolite::IMPOLITE_CONTROL;
                net.plies = (40, impolite::LONG_LINE.len() as u32);
            }
            net.door = door.as_ref().map(|d| (d.clone(), r));
            net
        })
        .collect();
    for net in &mut nets {
        net.start();
    }
    let mut all: VecDeque<(u64, AllFault)> = {
        let mut a = plan.all.clone();
        a.sort_by_key(|(t, _)| *t);
        a.into()
    };
    // Each room as `sim.rs` runs one: play in steps of a minute (up to three
    // hours) until its games are over, heal, then settle in steps of 30 s.
    let mut stages = vec![Stage::Playing; plan.rooms];
    let mut views: Vec<Option<Views>> = vec![None; plan.rooms];
    let mut until = 0;
    let limit = 3 * 3_600_000 + 240 * 30_000;
    while stages.iter().any(|s| *s != Stage::Done) && until < limit {
        until += 30_000;
        run_all_until(&mut nets, &stages, until, &mut all, &plan.door);
        for (r, net) in nets.iter_mut().enumerate() {
            match stages[r] {
                Stage::Playing
                    if until.is_multiple_of(60_000)
                        && (finished_playing(net) || until >= 3 * 3_600_000) =>
                {
                    net.heal();
                    stages[r] = Stage::Settling { since: until };
                }
                Stage::Settling { since } if until > since => {
                    if finished_playing(net) && agreed(net).is_ok() {
                        stages[r] = Stage::Done;
                        views[r] = Some(
                            (1..=net.games)
                                .map(|g| [net.view(0, g), net.view(1, g)])
                                .collect(),
                        );
                    } else if until - since >= 240 * 30_000 {
                        let why = agreed(net)
                            .err()
                            .unwrap_or_else(|| "the games did not finish".into());
                        net.fail(&format!("room {r} of {}: {why}", plan.rooms));
                    }
                }
                _ => {}
            }
        }
    }
    if let Some(r) = stages.iter().position(|s| *s != Stage::Done) {
        nets[r].fail(&format!("room {r} of {}: never settled", plan.rooms));
    }
    let mut rooms = Vec::new();
    for (r, net) in nets.iter().enumerate() {
        // No room ended before its games were over (only the final leave ends them).
        for (app, a) in net.apps.iter().enumerate() {
            if let Some(end) = &a.player.ended {
                net.fail(&format!("room {r}: app {app} ended early: {end:?}"));
            }
        }
        check(net);
        if net.relay.stats.protocol_closes > 0 {
            net.fail(&format!(
                "room {r}: the relay closed an honest app with 4400"
            ));
        }
        rooms.push(RoomResult {
            views: views[r].clone().unwrap_or_default(),
            sent: [net.apps[0].sent.clone(), net.apps[1].sent.clone()],
            chat_shown: [
                net.apps[0].chat_shown.clone(),
                net.apps[1].chat_shown.clone(),
            ],
            outcome: Outcome {
                games: net.games,
                reconnects: net
                    .apps
                    .iter()
                    .filter_map(|a| a.session.as_ref())
                    .map(|s| s.diary().reconnects)
                    .sum(),
                crashes: net.apps.iter().map(|a| a.crashes).sum(),
                restarts: net.relay.stats.restarts,
                ..Outcome::default()
            },
        });
    }
    let door = door.map(|d| std::mem::take(&mut *d.lock().unwrap()));
    RoomsRun { rooms, door }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every room's games end the same on both apps, whatever the others do;
    /// and the rooms other than `faulty` end exactly as without its faults.
    fn exact(seed: u64, rooms: usize, faulty: usize, impolite: bool) {
        let mut calm = Plan::calm(rooms);
        calm.impolite = impolite;
        if impolite {
            calm.chat = false;
            calm.games = 2;
        }
        let mut rough = calm.clone();
        rough.faults[faulty] = Faults::ROUGH;
        let base = play_rooms(seed, &calm);
        let run = play_rooms(seed, &rough);
        for r in 0..rooms {
            if r == faulty {
                continue;
            }
            let (b, f) = (&base.rooms[r], &run.rooms[r]);
            assert_eq!(
                b.views, f.views,
                "seed {seed}: room {r}'s logs changed with room {faulty}'s faults"
            );
            assert_eq!(b.sent, f.sent, "seed {seed}: room {r}'s messages changed");
            assert_eq!(
                b.chat_shown, f.chat_shown,
                "seed {seed}: room {r}'s chat changed"
            );
        }
    }

    #[test]
    fn faults_in_one_room_leave_every_other_room_exactly_as_it_was() {
        for seed in 0..40 {
            exact(seed, 4, (seed % 4) as usize, false);
        }
    }

    #[test]
    fn impolite_robots_in_several_rooms_with_the_same_friend_stay_apart() {
        for seed in 0..10 {
            exact(seed + 100, 3, (seed % 3) as usize, true);
        }
    }

    /// Two computers on one address (two people on one network), ten games
    /// between them, the relay's limit on, and faults for all: a redeploy,
    /// a network change, a sleep and a crash of one app, and one room rough.
    #[test]
    fn ten_rooms_on_one_address_survive_a_redeploy_a_network_change_a_sleep_and_a_crash() {
        let mut refused = 0;
        for seed in 0..8u64 {
            let rooms = 10;
            let mut plan = Plan::calm(rooms);
            plan.chat = seed % 2 == 0;
            plan.faults[(seed as usize * 3) % rooms] = Faults::ROUGH;
            plan.door = Some((vec![[0, 1]; rooms], vec![0, 0], true, true));
            // Early, while every room still plays (a room whose games are
            // over is left alone: its run is done).
            plan.all = vec![
                (20_000, AllFault::RelayRestart),
                (45_000, AllFault::NetworkChange(0)),
                (70_000, AllFault::Sleep(1, 30_000)),
                (110_000, AllFault::Crash(0)),
                (130_000, AllFault::RelayRestart),
            ];
            let run = play_rooms(seed, &plan);
            let door = run.door.unwrap();
            // One opening at a time, 20 a minute per computer: a storm of
            // twenty reconnections waits a minute or so at most.
            assert!(
                door.max_wait <= 2 * MINUTE,
                "seed {seed}: an opening waited {} ms",
                door.max_wait
            );
            assert!(
                door.openings > 2 * rooms as u64,
                "seed {seed}: {} openings",
                door.openings
            );
            for (r, room) in run.rooms.iter().enumerate() {
                assert!(
                    room.outcome.restarts >= 1,
                    "seed {seed}: room {r} saw the redeploy"
                );
            }
            refused += door.refusals;
        }
        // The storms really went over the relay's limit (both apps on one
        // address): the 4429s were met, waited out, and no room ended.
        assert!(
            refused > 0,
            "no 4429 in any run: the test did not reach the limit"
        );
    }

    /// Three computers, X in two games with A and Y in one, all three on one
    /// network: the same friend twice, another friend once.
    #[test]
    fn a_friend_in_two_games_and_another_in_one_on_one_network() {
        for seed in 0..4u64 {
            let mut plan = Plan::calm(3);
            plan.door = Some((vec![[0, 1], [0, 1], [0, 2]], vec![0, 0, 0], true, true));
            plan.all = vec![
                (300_000, AllFault::NetworkChange(0)),
                (500_000, AllFault::RelayRestart),
            ];
            plan.faults[1] = Faults::ROUGH;
            let run = play_rooms(seed + 40, &plan);
            assert_eq!(run.rooms.len(), 3);
        }
    }

    #[test]
    fn the_door_serves_one_opening_at_a_time_within_the_budget_and_counts_the_relays_limit() {
        let mut door = Door {
            computers: vec![[0, 1]; 40],
            addresses: vec![0, 0],
            spacer: true,
            limits: true,
            ..Door::default()
        };
        // 40 rooms' creators make codes at once: one at a time (each 2 × 10 ms), 20 a minute.
        let mut arrivals = Vec::new();
        for room in 0..40 {
            arrivals.push(door.connect(room, 0, 0, 10, false));
        }
        for w in arrivals.windows(2) {
            assert!(w[1].0 >= w[0].0 + 20, "{w:?}");
        }
        assert!(arrivals[19].0 < MINUTE && arrivals[20].0 >= MINUTE);
        assert_eq!(
            door.refusals, 0,
            "the budget keeps one app under the relay's limit"
        );
        // The joiners (computer 1, the same address) ask too: the address goes over 30.
        let mut refused = 0;
        for room in 0..20 {
            if door.connect(room, 1, 0, 10, false).1 {
                refused += 1;
            }
        }
        assert!(refused > 0);
        // Without the spacer and limits, the door is open.
        let mut open = Door {
            computers: vec![[0, 1]; 2],
            addresses: vec![0, 1],
            ..Door::default()
        };
        assert_eq!(open.connect(0, 0, 5, 10, false), (15, false));
        assert_eq!(open.connect(1, 0, 5, 10, false), (15, false));
    }
}

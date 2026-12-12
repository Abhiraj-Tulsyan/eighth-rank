// The clocks of an online game (docs/online-play.md §6). Every expected value is worked out
// from the formula and the time control by hand (CLAUDE.md rule 5), with made-up stamps:
// honest, lagging, lying and sleeping players.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  chargedTime,
  deadline,
  displayClock,
  flagClock,
  LAG_MS,
  newOnlineClock,
  type OnlineClock,
  stopOnlineClock,
  timeMove,
} from "./onlineClock";

const FIVE_THREE = { minutes: 5, increment: 3 };

/** A clock with White's first move stamped at `since` (5+3: White has 5:03, Black 5:00). */
function afterFirstMove(since = 1_000): OnlineClock {
  const timing = timeMove(newOnlineClock(FIVE_THREE), "white", since, 4_000);
  if (!timing.onTime) throw new Error("the first move is always on time");
  return timing.clock;
}

describe("the time charged for a move", () => {
  it("is 0.5 s, the owner's network allowance", () => {
    expect(LAG_MS).toBe(500);
  });

  it("charges an honest player exactly their think time while the network takes under 0.5 s", () => {
    // Thought 10 s; the move took 0.3 s to reach the relay and the friend's 0.2 s to arrive.
    expect(chargedTime(10_300, 10_000)).toBe(10_000);
    expect(chargedTime(10_499, 10_000)).toBe(10_000);
    expect(chargedTime(10_500, 10_000)).toBe(10_000);
  });

  it("charges a lagging player what the network took beyond 0.5 s", () => {
    // Thought 10 s, but the round trip took 2 s: elapsed 12 s, charged 12 − 0.5 = 11.5 s.
    expect(chargedTime(12_000, 10_000)).toBe(11_500);
  });

  it("charges a lying app (think 0) the elapsed time less 0.5 s", () => {
    expect(chargedTime(10_000, 0)).toBe(9_500);
    expect(chargedTime(300, 0)).toBe(0); // a fast premove-like answer: never below zero
  });

  it("never charges more than the elapsed time, whatever the app claims", () => {
    expect(chargedTime(10_000, 12_000)).toBe(10_000);
    expect(chargedTime(0, 5_000)).toBe(0);
  });

  it("charges a laptop's sleep: local think time leaves it out, the floor does not", () => {
    // Slept 60 s mid-think: the monotonic clock counted 5 s, the relay 65 s.
    expect(chargedTime(65_000, 5_000)).toBe(64_500);
  });

  it("treats a missing, negative or impossible think time as none", () => {
    expect(chargedTime(10_000, -3_000)).toBe(9_500);
    expect(chargedTime(10_000, Number.NaN)).toBe(9_500);
    expect(chargedTime(10_000, Number.POSITIVE_INFINITY)).toBe(9_500);
  });

  it("gives a modified app at most 0.5 s per move, and never charges past the elapsed time", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.oneof(fc.integer({ min: -1_000_000, max: 20_000_000 }), fc.constant(Number.NaN)),
        (elapsed, think) => {
          const charged = chargedTime(elapsed, think);
          expect(charged).toBeGreaterThanOrEqual(elapsed - LAG_MS);
          expect(charged).toBeLessThanOrEqual(elapsed);
        },
      ),
    );
  });

  it("charges an honest think time exactly whenever the round trip is under 0.5 s", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: LAG_MS }),
        (think, rtt) => {
          expect(chargedTime(think + rtt, think)).toBe(think);
        },
      ),
    );
  });
});

describe("a move on the clock", () => {
  it("starts the clocks after White's first move: nothing charged, the increment added", () => {
    const timing = timeMove(newOnlineClock(FIVE_THREE), "white", 1_000, 40_000);
    expect(timing).toEqual({
      onTime: true,
      charged: 0,
      clock: {
        control: FIVE_THREE,
        left: { white: 303_000, black: 300_000 },
        since: 1_000,
        history: [303_000],
        stoppedAt: null,
      },
    });
  });

  it("charges Black's first move from the stamp of White's and adds the increment", () => {
    // Black thought 9.8 s; the move was stamped 10 s after White's: charged 9.8 s.
    const timing = timeMove(afterFirstMove(1_000), "black", 11_000, 9_800);
    expect(timing.onTime).toBe(true);
    if (!timing.onTime) return;
    expect(timing.charged).toBe(9_800);
    expect(timing.clock.left).toEqual({ white: 303_000, black: 300_000 - 9_800 + 3_000 });
    expect(timing.clock.since).toBe(11_000);
    expect(timing.clock.history).toEqual([303_000, 293_200]);
  });

  it("counts a move stamped before T_prev + left + 0.5 s whose charge fits the clock", () => {
    // Black has 300 s: the deadline is 1 000 + 300 000 + 500.
    const clock = afterFirstMove(1_000);
    expect(deadline(clock, "black")).toBe(301_500);
    const timing = timeMove(clock, "black", 301_499, 299_999);
    expect(timing.onTime).toBe(true);
    if (timing.onTime) expect(timing.clock.left.black).toBe(300_000 - 299_999 + 3_000);
  });

  it("does not count a move stamped at the deadline or later: the flag fell first", () => {
    const clock = afterFirstMove(1_000);
    expect(timeMove(clock, "black", 301_500, 0)).toEqual({ onTime: false });
    expect(timeMove(clock, "black", 400_000, 0)).toEqual({ onTime: false });
  });

  it("does not count a move whose mover's own think time ran past the clock, even inside the allowance", () => {
    // Stamped 300.3 s after White's move (before the deadline), but Black's own clock said 300.2 s.
    expect(timeMove(afterFirstMove(1_000), "black", 301_300, 300_200)).toEqual({ onTime: false });
    // Exactly the time left is still on time (charged ≤ left).
    expect(timeMove(afterFirstMove(1_000), "black", 301_300, 300_000).onTime).toBe(true);
  });

  it("gives the flag deadline only while a clock runs", () => {
    expect(deadline(newOnlineClock(FIVE_THREE), "white")).toBeNull();
    const clock = afterFirstMove(1_000);
    expect(deadline(clock, "white")).toBe(1_000 + 303_000 + 500);
    expect(deadline({ ...clock, stoppedAt: 5_000 }, "black")).toBeNull();
  });

  it("leaves a liar at most n × 0.5 s ahead of an honest player after n moves on the same stamps", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({ think: fc.integer({ min: 0, max: 20_000 }), rtt: fc.integer({ min: 0, max: 3_000 }) }),
          {
            minLength: 1,
            maxLength: 40,
          },
        ),
        (turns) => {
          // Black's moves only (White answers at once); the same stamps for both players.
          let honest = afterFirstMove(0);
          let liar = afterFirstMove(0);
          let stamp = 0;
          for (const [n, turn] of turns.entries()) {
            stamp += turn.think + turn.rtt;
            const h = timeMove(honest, "black", stamp, turn.think);
            const l = timeMove(liar, "black", stamp, 0);
            if (!h.onTime || !l.onTime) return; // out of time: nothing more to compare
            const gain = l.clock.left.black - h.clock.left.black;
            expect(gain).toBeGreaterThanOrEqual(0);
            expect(gain).toBeLessThanOrEqual((n + 1) * LAG_MS);
            // White answers at once, so the next elapsed time is Black's alone.
            honest = { ...h.clock, since: stamp };
            liar = { ...l.clock, since: stamp };
          }
        },
      ),
    );
  });
});

describe("stopping the clocks", () => {
  it("shows zero on the clock whose flag fell, and stops both", () => {
    const clock = flagClock(afterFirstMove(1_000), "black", 301_500);
    expect(clock.left).toEqual({ white: 303_000, black: 0 });
    expect(clock.stoppedAt).toBe(301_500);
    expect(deadline(clock, "black")).toBeNull();
  });

  it("counts the side to move's time up to the stamp that ended the game (never below zero)", () => {
    const clock = afterFirstMove(1_000);
    expect(stopOnlineClock(clock, "black", 21_000).left).toEqual({ white: 303_000, black: 280_000 });
    expect(stopOnlineClock(clock, "black", 999_000).left.black).toBe(0);
    // Before White's first move no clock ran.
    const start = stopOnlineClock(newOnlineClock(FIVE_THREE), "white", 9_000);
    expect(start.left).toEqual({ white: 300_000, black: 300_000 });
    expect(start.stoppedAt).toBe(9_000);
    // A stopped clock stays as it is.
    const stopped = stopOnlineClock(clock, "black", 21_000);
    expect(stopOnlineClock(stopped, "black", 99_000)).toBe(stopped);
  });
});

describe("the clocks as shown", () => {
  it("runs your own clock from when your turn began on this computer", () => {
    // White's move stamped 1 000 (local −6 000); it reached you 300 ms later, at local −5 700.
    const shown = displayClock(afterFirstMove(1_000), "black", "black", -5_700, 7_000, 100);
    expect(shown.running).toEqual({ color: "black", since: -5_700 });
    expect(shown.left).toEqual({ white: 303_000, black: 300_000 });
  });

  it("never shows you more time than the relay grants: the deadline less the one-way delay (H16)", () => {
    // A slow link: the stamp 1 000 is local −6 000, your turn began 900 ms later (local −5 100),
    // and a move takes 800 ms to reach the relay. The relay's deadline (stamp + left + 0.5 s) is
    // then 300 ms of local time before your local clock would reach zero: shown from local −6 300.
    const shown = displayClock(afterFirstMove(1_000), "black", "black", -5_100, 7_000, 800);
    expect(shown.running).toEqual({ color: "black", since: -6_000 + 500 - 800 });
    // No delay known: the local count, unless the relay's deadline is earlier.
    expect(displayClock(afterFirstMove(1_000), "black", "black", -5_100, 7_000).running).toEqual({
      color: "black",
      since: -5_500,
    });
    // Before White's first move there is no deadline: the local count.
    expect(displayClock(newOnlineClock(FIVE_THREE), "white", "white", 42, 7_000, 800).running).toBeNull();
  });

  it("runs your friend's clock from your move's stamp in estimated relay time", () => {
    // Relay time is 7 s ahead of this computer: the stamp 1 000 was local −6 000.
    const shown = displayClock(afterFirstMove(1_000), "black", "white", 50_000, 7_000);
    expect(shown.running).toEqual({ color: "black", since: -6_000 });
  });

  it("runs no clock before White's first move, after the game, or with nobody to move", () => {
    expect(displayClock(newOnlineClock(FIVE_THREE), "white", "white", 0, 0).running).toBeNull();
    expect(
      displayClock({ ...afterFirstMove(), stoppedAt: 2_000 }, "black", "white", 0, 0).running,
    ).toBeNull();
    expect(displayClock(afterFirstMove(), null, "white", 0, 0).running).toBeNull();
  });
});

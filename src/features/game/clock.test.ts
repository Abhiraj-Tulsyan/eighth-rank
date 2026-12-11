import { describe, expect, it } from "vitest";
import {
  flagFallen,
  formatClock,
  msToNextChange,
  newClock,
  parseTimeControl,
  pgnTimeControl,
  pressClock,
  resumeClock,
  stopClock,
  TIME_PRESETS,
  timeControlKind,
  timeControlName,
  timeLeft,
} from "./clock";

const min = 60_000;
const sec = 1000;

describe("time controls", () => {
  it("offers the common ones the owner chose: 3+2, 5+0, 5+3, 10+0, 10+5, 15+10 and 30+0", () => {
    expect(TIME_PRESETS.map(timeControlName)).toEqual(["3+2", "5+0", "5+3", "10+0", "10+5", "15+10", "30+0"]);
    expect(timeControlName(null)).toBe("No clock");
  });

  it("are written in the PGN TimeControl tag as seconds + seconds per move (PGN §9.6.1), '-' for none", () => {
    expect(pgnTimeControl({ minutes: 5, increment: 3 })).toBe("300+3");
    expect(pgnTimeControl({ minutes: 90, increment: 30 })).toBe("5400+30");
    expect(pgnTimeControl({ minutes: 1, increment: 0 })).toBe("60+0");
    expect(pgnTimeControl(null)).toBe("-");
  });

  it("are called bullet, blitz, rapid or classical by the base time plus 40 increments", () => {
    expect(timeControlKind({ minutes: 1, increment: 0 })).toBe("Bullet"); // 60 s
    expect(timeControlKind({ minutes: 2, increment: 1 })).toBe("Bullet"); // 120 + 40 = 160 s
    expect(timeControlKind({ minutes: 3, increment: 0 })).toBe("Blitz"); // 180 s
    expect(timeControlKind({ minutes: 3, increment: 2 })).toBe("Blitz"); // 260 s
    expect(timeControlKind({ minutes: 5, increment: 3 })).toBe("Blitz"); // 420 s
    expect(timeControlKind({ minutes: 8, increment: 0 })).toBe("Rapid"); // 480 s
    expect(timeControlKind({ minutes: 15, increment: 10 })).toBe("Rapid"); // 1300 s
    expect(timeControlKind({ minutes: 25, increment: 0 })).toBe("Classical"); // 1500 s
    expect(timeControlKind({ minutes: 30, increment: 0 })).toBe("Classical");
  });

  it("are read back only when whole minutes 1–180 and whole seconds 0–60 (null: no clock)", () => {
    expect(parseTimeControl({ minutes: 5, increment: 3 })).toEqual({ minutes: 5, increment: 3 });
    expect(parseTimeControl(null)).toBeNull();
    for (const bad of [
      undefined,
      "5+3",
      5,
      { minutes: 0, increment: 0 },
      { minutes: 181, increment: 0 },
      { minutes: 1.5, increment: 0 },
      { minutes: 5, increment: 61 },
      { minutes: 5, increment: -1 },
      { minutes: 5, increment: 0.5 },
      { minutes: 5 },
    ]) {
      expect(parseTimeControl(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });
});

describe("the clock", () => {
  it("starts both sides with the base time, and nothing runs before White's first move", () => {
    const clock = newClock({ minutes: 5, increment: 3 });
    expect(clock.left).toEqual({ white: 5 * min, black: 5 * min });
    expect(clock.running).toBeNull();
    // However long White thinks about the first move, no clock runs.
    expect(timeLeft(clock, "white", 1_000_000)).toBe(5 * min);
    expect(flagFallen(clock, 10 ** 12)).toBeNull();
  });

  it("after a move the mover's clock stops and gains the increment, and the other one runs", () => {
    let clock = newClock({ minutes: 5, increment: 3 });
    // 1. e4 at t = 10 s: White's first move is not timed, and earns the increment like every move.
    clock = pressClock(clock, "white", 10 * sec);
    expect(clock.left.white).toBe(5 * min + 3 * sec);
    expect(clock.running).toEqual({ color: "black", since: 10 * sec });
    // Black thinks 7 s: their clock shows it, White's does not move.
    expect(timeLeft(clock, "black", 17 * sec)).toBe(5 * min - 7 * sec);
    expect(timeLeft(clock, "white", 17 * sec)).toBe(5 * min + 3 * sec);
    // 1... e5 at t = 17 s: Black spent 7 s and gains 3 s.
    clock = pressClock(clock, "black", 17 * sec);
    expect(clock.left.black).toBe(5 * min - 4 * sec);
    expect(clock.running).toEqual({ color: "white", since: 17 * sec });
    // 2. Nf3 after 20 s.
    clock = pressClock(clock, "white", 37 * sec);
    expect(clock.left.white).toBe(5 * min + 3 * sec - 20 * sec + 3 * sec);
    expect(clock.history).toEqual([5 * min + 3 * sec, 5 * min - 4 * sec, 5 * min - 14 * sec]);
  });

  it("without an increment nothing is added", () => {
    let clock = newClock({ minutes: 1, increment: 0 });
    clock = pressClock(clock, "white", 0);
    clock = pressClock(clock, "black", 2500);
    expect(clock.left).toEqual({ white: min, black: min - 2500 });
  });

  it("the flag falls when the running clock reaches zero, not a moment before (FIDE 6.9)", () => {
    let clock = newClock({ minutes: 1, increment: 0 });
    clock = pressClock(clock, "white", 0); // Black's clock runs from 0
    expect(flagFallen(clock, min - 1)).toBeNull();
    expect(timeLeft(clock, "black", min - 1)).toBe(1);
    expect(flagFallen(clock, min)).toBe("black");
    expect(flagFallen(clock, min + 5000)).toBe("black");
    expect(timeLeft(clock, "black", min + 5000)).toBe(0); // never below zero
    // White's clock was not running: it cannot run out.
    expect(timeLeft(clock, "white", 10 * min)).toBe(min);
  });

  it("stops both clocks when the game ends, counting the time spent", () => {
    let clock = newClock({ minutes: 3, increment: 2 });
    clock = pressClock(clock, "white", 0);
    clock = stopClock(clock, 4 * sec);
    expect(clock.running).toBeNull();
    expect(clock.left.black).toBe(3 * min - 4 * sec);
    expect(timeLeft(clock, "black", 99 * min)).toBe(3 * min - 4 * sec);
    expect(stopClock(clock, 100 * min)).toBe(clock); // already stopped
  });

  it("a saved game resumes with each side's last recorded time, the side to move's clock running", () => {
    const control = { minutes: 5, increment: 0 };
    const clock = resumeClock(control, [299_000, 290_500, 280_000], "white", "black", 1000);
    expect(clock.left).toEqual({ white: 280_000, black: 290_500 });
    expect(clock.running).toEqual({ color: "black", since: 1000 });
    // A move with no recorded time keeps the earlier one (or the start time).
    const gaps = resumeClock(control, [null, 250_000], "white", "white", 0);
    expect(gaps.left).toEqual({ white: 5 * min, black: 250_000 });
    // A game from a position with Black to move: the first move was Black's.
    const fromBlack = resumeClock(control, [200_000], "black", "white", 0);
    expect(fromBlack.left).toEqual({ white: 5 * min, black: 200_000 });
    // No move yet: the clocks wait for the first move; a finished game: nothing runs.
    expect(resumeClock(control, [], "white", "white", 0).running).toBeNull();
    expect(resumeClock(control, [299_000], "white", null, 0).running).toBeNull();
  });
});

describe("how the clock is shown", () => {
  it("minutes and seconds, rounded down as a clock counts; hours from an hour", () => {
    expect(formatClock(5 * min)).toBe("5:00");
    expect(formatClock(5 * min - 1)).toBe("4:59");
    expect(formatClock(30 * min)).toBe("30:00");
    expect(formatClock(59 * min + 59 * sec + 999)).toBe("59:59");
    expect(formatClock(60 * min)).toBe("1:00:00");
    expect(formatClock(180 * min)).toBe("3:00:00");
    expect(formatClock(61 * min + 5 * sec)).toBe("1:01:05");
    expect(formatClock(10 * sec)).toBe("0:10");
  });

  it("tenths of a second under ten seconds", () => {
    expect(formatClock(10 * sec - 1)).toBe("0:09.9");
    expect(formatClock(9_050)).toBe("0:09.0");
    expect(formatClock(1_234)).toBe("0:01.2");
    expect(formatClock(99)).toBe("0:00.0");
    expect(formatClock(0)).toBe("0:00.0");
    expect(formatClock(-500)).toBe("0:00.0");
  });

  it("is redrawn exactly when what it shows changes", () => {
    // 12.345 s shows 0:12 until it drops below 12 s.
    expect(msToNextChange(12_345)).toBe(346);
    expect(formatClock(12_345 - 346)).toBe("0:11");
    expect(formatClock(12_345 - 345)).toBe("0:12");
    // Ten seconds exactly: the next moment shows tenths.
    expect(msToNextChange(10_000)).toBe(1);
    // Tenths: 1.234 s shows 0:01.2 until it drops below 1.2 s.
    expect(msToNextChange(1_234)).toBe(35);
    expect(formatClock(1_234 - 35)).toBe("0:01.1");
    expect(msToNextChange(1)).toBe(2);
    expect(msToNextChange(0)).toBe(1);
  });
});

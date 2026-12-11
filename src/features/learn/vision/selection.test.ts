/**
 * Which item comes next: every item once per round before any repeat, never
 * one of the last few, weak items earlier and once more at the end of a
 * round, and never more than that, however thin or lopsided the history.
 */
import { describe, expect, it } from "vitest";
import { DIAGONALS } from "./geometry";
import { Rng } from "./random";
import {
  currentRound,
  MAX_WEIGHT,
  median,
  type PastAnswer,
  pickNext,
  RECENT,
  reviewsPerRound,
  weaknesses,
  weightOf,
} from "./selection";
import { ALL_SQUARES } from "./squares";

const SQUARES: readonly string[] = ALL_SQUARES;

/** Asks `count` questions from `history`, answering each with `answer(target)`. */
function simulate(
  items: readonly string[],
  count: number,
  seed: number,
  answer: (target: string) => { correct: boolean; ms: number } = () => ({ correct: true, ms: 1000 }),
  start: readonly PastAnswer[] = [],
): PastAnswer[] {
  const history = [...start];
  const rng = new Rng(seed);
  for (let i = 0; i < count; i++) {
    const pick = pickNext(items, history, rng);
    history.push({ ...pick, ...answer(pick.target) });
  }
  return history.slice(start.length);
}

/** The regular (not review) picks, cut into rounds of `items.length`. */
function rounds(asked: readonly PastAnswer[], size: number): string[][] {
  const regular = asked.filter((a) => !a.review).map((a) => a.target);
  const out: string[][] = [];
  for (let i = 0; i + size <= regular.length; i += size) out.push(regular.slice(i, i + size));
  return out;
}

describe("question selection", () => {
  it("asks every square once before any square twice", () => {
    for (const seed of [1, 2, 3, 99]) {
      const asked = simulate(SQUARES, 64, seed).map((a) => a.target);
      expect(new Set(asked).size).toBe(64);
    }
  });

  it("keeps full coverage round after round, in a new order each round", () => {
    const asked = simulate(SQUARES, 64 * 6, 7);
    const all = rounds(asked, 64);
    expect(all).toHaveLength(6);
    for (const round of all) expect([...round].sort()).toEqual([...SQUARES].sort());
    expect(all[1]).not.toEqual(all[0]);
  });

  it("continues a round across sessions: the history decides, not the session", () => {
    const first = simulate(SQUARES, 10, 5);
    const second = simulate(SQUARES, 54, 6, undefined, first);
    expect(new Set([...first, ...second].map((a) => a.target)).size).toBe(64);
  });

  it("never asks one of the last three again", () => {
    const answers = [true, false, true, true, false];
    let i = 0;
    const asked = simulate(SQUARES, 64 * 10, 11, () => ({
      correct: answers[i++ % answers.length] as boolean,
      ms: 900,
    }));
    for (let k = 1; k < asked.length; k++) {
      const before = asked.slice(Math.max(0, k - RECENT), k).map((a) => a.target);
      expect(before, `question ${k}`).not.toContain(asked[k]?.target);
    }
  });

  it("also avoids the last items asked from the other side (a change of side does not bring a square straight back)", () => {
    for (let seed = 0; seed < 200; seed++) {
      const pick = pickNext(["a1", "b1", "c1", "d1", "e1"], [], new Rng(seed), ["a1", "b1", "c1"]);
      expect(["d1", "e1"]).toContain(pick.target);
    }
    // With nothing else left, the oldest of them is allowed again.
    expect(pickNext(["a1", "b1"], [], new Rng(1), ["a1", "b1"]).target).toBe("a1");
  });

  it("covers the 26 diagonals the same way", () => {
    const ids = DIAGONALS.map((d) => d.id);
    const asked = simulate(ids, 26 * 3, 4);
    for (const round of rounds(asked, 26)) expect([...round].sort()).toEqual([...ids].sort());
  });

  it("asks a weak square once more at the end of each round, never more", () => {
    // d5 is always answered wrongly, everything else rightly.
    const asked = simulate(SQUARES, 64 * 12, 21, (t) => ({ correct: t !== "d5", ms: 1000 }));
    const counts = new Map<string, number>();
    for (const a of asked) counts.set(a.target, (counts.get(a.target) ?? 0) + 1);
    const d5 = counts.get("d5") ?? 0;
    const others = [...counts].filter(([t]) => t !== "d5").map(([, n]) => n);
    expect(d5).toBeGreaterThan(Math.max(...others)); // more often than any other square
    // At most twice per round: once in the round, once in its review.
    const regularRounds = asked.filter((a) => !a.review).length / 64;
    expect(d5).toBeLessThanOrEqual(2 * Math.ceil(regularRounds));
    expect(asked.filter((a) => a.review).every((a) => a.target === "d5")).toBe(true);
  });

  it("reviews only after the whole round has been asked, and at most one item in eight", () => {
    const asked = simulate(SQUARES, 64 * 8, 3, (t) => ({
      correct: !["a1", "b2", "c3", "h8"].includes(t),
      ms: 1000,
    }));
    let sinceRound = 0;
    let reviews = 0;
    for (const a of asked) {
      if (a.review) {
        expect(sinceRound).toBe(64); // the round was complete
        reviews++;
        expect(reviews).toBeLessThanOrEqual(reviewsPerRound(64));
      } else {
        if (sinceRound === 64) {
          sinceRound = 0;
          reviews = 0;
        }
        sinceRound++;
      }
    }
    expect(reviewsPerRound(64)).toBe(8);
    expect(reviewsPerRound(26)).toBe(4);
  });

  it("brings weak squares earlier in a round", () => {
    // Four complete rounds in which c6 and f3 were always missed.
    const history: PastAnswer[] = [];
    for (let round = 0; round < 4; round++) {
      for (const t of SQUARES)
        history.push({ target: t, correct: t !== "c6" && t !== "f3", ms: 1000, review: false });
    }
    let weakPositions = 0;
    let normalPositions = 0;
    const seeds = 300;
    for (let seed = 0; seed < seeds; seed++) {
      // The next round's order (its reviews of c6 and f3 come first and are left out).
      const asked = simulate(SQUARES, 66, seed, undefined, history)
        .filter((a) => !a.review)
        .map((a) => a.target);
      weakPositions += (asked.indexOf("c6") + asked.indexOf("f3")) / 2;
      normalPositions += asked.indexOf("a5");
    }
    // A normal square sits in the middle of the round on average (31.5).
    expect(normalPositions / seeds).toBeGreaterThan(28);
    // Twice as likely to be drawn at each step: earlier on average, but not always first.
    expect(weakPositions / seeds).toBeLessThan(26);
    expect(weakPositions / seeds).toBeGreaterThan(10);
  });

  it("cannot be skewed by a thin history: one miss is a small nudge, and the round still covers everything", () => {
    const thin: PastAnswer[] = [{ target: "a1", correct: false, ms: 5000, review: false }];
    const weak = weaknesses(SQUARES, thin);
    expect(weak.get("a1")).toBeCloseTo(1 / 4); // one miss, smoothed by three right answers
    expect(weightOf(weak.get("a1") ?? 0)).toBeCloseTo(1.5);
    expect(weak.get("b1")).toBe(0);
    const asked = simulate(SQUARES, 64, 8, undefined, thin).map((a) => a.target);
    expect(asked.filter((t) => t === "a1")).toHaveLength(1);
    expect(new Set(asked).size).toBe(64);
  });

  it("weighs a weak item at most three times a normal one, and counts only its recent answers", () => {
    const allWrong: PastAnswer[] = Array.from({ length: 50 }, () => ({
      target: "e4",
      correct: false,
      ms: 1000,
      review: false,
    }));
    const w = weaknesses(SQUARES, allWrong).get("e4") ?? 0;
    expect(w).toBeCloseTo(8 / 11); // its last 8 answers, smoothed by 3
    expect(weightOf(w)).toBeLessThan(MAX_WEIGHT);
    expect(weightOf(0.9999)).toBeLessThan(MAX_WEIGHT);
    // Later right answers wash an old weakness out.
    const recovered = [
      ...allWrong,
      ...Array.from({ length: 8 }, () => ({ ...allWrong[0], correct: true }) as PastAnswer),
    ];
    expect(weaknesses(SQUARES, recovered).get("e4")).toBe(0);
  });

  it("counts a right but slow answer as half a miss, once your usual time is known", () => {
    const quick = SQUARES.slice(0, 30).map((t) => ({ target: t, correct: true, ms: 1000, review: false }));
    const slow = { target: "h8", correct: true, ms: 4000, review: false };
    expect(weaknesses(SQUARES, [...quick, slow]).get("h8")).toBeCloseTo(0.5 / 4);
    // With too few answers to know the usual time, slowness is not counted.
    expect(weaknesses(SQUARES, [slow]).get("h8")).toBe(0);
  });

  it("rebuilds the current round from the history", () => {
    const history: PastAnswer[] = ["a1", "b1", "c1"].map((t) => ({
      target: t,
      correct: true,
      ms: 1,
      review: false,
    }));
    expect([...currentRound(["a1", "b1", "c1", "d1"], history).asked]).toEqual(["a1", "b1", "c1"]);
    // Asked again: a new round started there.
    history.push({ target: "a1", correct: true, ms: 1, review: false });
    expect([...currentRound(["a1", "b1", "c1", "d1"], history).asked]).toEqual(["a1"]);
    // Items no longer asked about are ignored.
    expect(currentRound(["x"], history).asked.size).toBe(0);
  });

  it("is the same for the same seed", () => {
    expect(simulate(SQUARES, 40, 123)).toEqual(simulate(SQUARES, 40, 123));
    expect(simulate(SQUARES, 40, 123)).not.toEqual(simulate(SQUARES, 40, 124));
  });

  it("works for tiny item lists, where avoiding the last few is impossible", () => {
    const asked = simulate(["x", "y"], 10, 1).map((a) => a.target);
    expect(asked.slice(0, 2).sort()).toEqual(["x", "y"]);
    expect(asked.every((t) => t === "x" || t === "y")).toBe(true);
  });

  it("takes the median of odd and even counts", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

/**
 * Which move the coach explains, and from which evaluations.
 */
import { describe, expect, it } from "vitest";
import { type MoveQuality, type PositionEval, positionKey } from "@/features/analysis/moveQuality";
import { coachForMove, coachMoveIndex, EXPLAINED, reasonSeenFrom } from "./moveCoach";

const QA7_BEFORE = "r5k1/8/8/8/3Q4/8/8/7K w - - 0 1";
const QA7_AFTER = "r5k1/Q7/8/8/8/8/8/7K b - - 1 1";
const evals: Record<string, PositionEval> = {
  [positionKey(QA7_BEFORE)]: { score: { kind: "cp", value: 400 }, turn: "white", depth: 22, best: "d4a1" },
  [positionKey(QA7_AFTER)]: {
    score: { kind: "cp", value: 500 },
    turn: "black",
    depth: 22,
    best: "a8a7",
    line: ["a8a7"],
  },
};

describe("the coach for a judged move", () => {
  it("says whom it means when the move is not by the player at the bottom of the board (#180)", () => {
    const text = "Kg7 was better.";
    expect(reasonSeenFrom(text, "white", "white")).toBe(text);
    expect(reasonSeenFrom(text, "black", "black")).toBe(text);
    expect(reasonSeenFrom(text, "black", "white")).toBe("For Black: Kg7 was better.");
    expect(reasonSeenFrom(text, "white", "black")).toBe("For White: Kg7 was better.");
  });

  it("explains inaccuracies, misses, mistakes and blunders only", () => {
    expect([...EXPLAINED].sort()).toEqual(["blunder", "inaccuracy", "miss", "mistake"]);
    expect(coachForMove(evals, QA7_BEFORE, "d4a7", QA7_AFTER, "blunder")?.text).toBe(
      "Your queen on a7 can be taken for free. Rxa7 wins it.",
    );
    for (const quality of ["best", "excellent", "good", null, undefined] as const) {
      expect(coachForMove(evals, QA7_BEFORE, "d4a7", QA7_AFTER, quality)).toBeNull();
    }
  });

  it("waits until both positions have been looked at", () => {
    expect(coachForMove({}, QA7_BEFORE, "d4a7", QA7_AFTER, "blunder")).toBeNull();
    const onlyBefore = { [positionKey(QA7_BEFORE)]: evals[positionKey(QA7_BEFORE)] as PositionEval };
    expect(coachForMove(onlyBefore, QA7_BEFORE, "d4a7", QA7_AFTER, "blunder")).toBeNull();
  });

  it("has nothing to say about a move that mated", () => {
    const before = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1";
    const mated = "R5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 1 1";
    const known = {
      [positionKey(before)]: { score: { kind: "mate", value: 1 }, turn: "white", depth: 22, best: "a1a2" },
    } as Record<string, PositionEval>;
    expect(coachForMove(known, before, "a1a8", mated, "blunder")).toBeNull();
  });

  it("knows the game ended after the move (a stalemate is a draw: nothing to search)", () => {
    const before = "k7/8/1K6/8/8/8/8/2Q5 w - - 0 1";
    const stalemate = "k7/2Q5/1K6/8/8/8/8/8 b - - 1 1";
    const known = {
      [positionKey(before)]: { score: { kind: "mate", value: 1 }, turn: "white", depth: 22, best: "c1c8" },
    } as Record<string, PositionEval>;
    expect(coachForMove(known, before, "c1c7", stalemate, "blunder")?.text).toBe(
      "You had checkmate in one: Qc8#.",
    );
  });
});

describe("which move the coach explains in a game", () => {
  // You are White: your moves are 0, 2, 4; the computer's are not judged.
  const q = (...marks: (MoveQuality | null)[]) => marks;

  it("live: your last move, also after the computer has replied", () => {
    expect(coachMoveIndex(q("good", null, "blunder"), 3, true)).toBe(2);
    expect(coachMoveIndex(q("good", null, "blunder", null), 4, true)).toBe(2);
  });

  it("live: nothing while your latest move is not judged yet", () => {
    expect(coachMoveIndex(q("good", null, null), 3, true)).toBe(-1);
    expect(coachMoveIndex(q(), 0, true)).toBe(-1);
  });

  it("looking back: the move looked at, or yours just before the computer's", () => {
    expect(coachMoveIndex(q("mistake", null, "blunder", null), 1, false)).toBe(0);
    expect(coachMoveIndex(q("mistake", null, "blunder", null), 2, false)).toBe(0);
    expect(coachMoveIndex(q("mistake", null, "blunder", null), 3, false)).toBe(2);
    expect(coachMoveIndex(q("mistake", null, "blunder", null), 0, false)).toBe(-1);
  });
});

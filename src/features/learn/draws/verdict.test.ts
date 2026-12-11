import { describe, expect, it } from "vitest";
import { DRAW_MARGIN_CP, DRAWS_DEPTH, evalText, holds, verdictTitle } from "./verdict";

const cp = (value: number, turn: "white" | "black" = "white") => ({
  score: { kind: "cp" as const, value },
  turn,
  best: null,
});
const mate = (value: number, turn: "white" | "black" = "white") => ({
  score: { kind: "mate" as const, value },
  turn,
  best: null,
});

describe("Stockfish's verdict on a defending move", () => {
  it("searches to depth 16, and a draw is the side trying to win at most 1.5 pawns ahead", () => {
    expect(DRAWS_DEPTH).toBe(16);
    expect(DRAW_MARGIN_CP).toBe(150);
  });

  it("holds while the side trying to win is at most the margin ahead, from either side's view", () => {
    // White tries to win and is to move (Black has just moved).
    expect(holds(cp(0), "white")).toBe(true);
    expect(holds(cp(150), "white")).toBe(true);
    expect(holds(cp(151), "white")).toBe(false);
    expect(holds(cp(-400), "white")).toBe(true); // the defender is better: more than held
    // Scores are the side to move's: with Black trying to win and to move, +4.3 for Black loses.
    expect(holds(cp(430, "black"), "black")).toBe(false);
    // Black to move but White trying to win: Black's -2.0 is White's +2.0.
    expect(holds(cp(-200, "black"), "white")).toBe(false);
    expect(holds(cp(-100, "black"), "white")).toBe(true);
  });

  it("loses to a forced mate for the side trying to win, holds when that side is the one mated", () => {
    expect(holds(mate(6), "white")).toBe(false);
    expect(holds(mate(-3), "white")).toBe(true);
    expect(holds(mate(0), "white")).toBe(true); // the side to move is checkmated
    expect(holds(mate(-2, "black"), "white")).toBe(false); // Black is mated in 2: White mates
  });

  it("has no verdict without a score", () => {
    expect(holds({ score: null, turn: "white", best: null }, "white")).toBeNull();
  });

  it("writes the evaluation as the eval bar does, from White's side", () => {
    expect(evalText(cp(23))).toBe("+0.2");
    expect(evalText(cp(23, "black"))).toBe("-0.2");
    expect(evalText(cp(2))).toBe("0.0");
    expect(evalText(mate(6))).toBe("#6");
    expect(evalText(mate(6, "black"))).toBe("#-6");
    expect(evalText({ score: null, turn: "white", best: null })).toBe("?");
  });

  it("says it is Stockfish's judgement, with the evaluation or the mate", () => {
    expect(verdictTitle(true, cp(23), "white")).toBe("Stockfish: still a draw (+0.2)");
    expect(verdictTitle(false, cp(430), "white")).toBe("Stockfish: this loses (+4.3)");
    expect(verdictTitle(false, mate(6), "white")).toBe("Stockfish: this loses (mate in 6)");
    expect(verdictTitle(false, mate(-6, "white"), "black")).toBe("Stockfish: this loses (mate in 6)");
    expect(verdictTitle(true, null, "white")).toBe("Stockfish: still a draw");
    expect(verdictTitle(false, { score: null, turn: "white", best: null }, "white")).toBe(
      "Stockfish: this loses",
    );
  });
});

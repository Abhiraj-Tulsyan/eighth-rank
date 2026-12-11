/**
 * The review of a defending move: what the board shows comes from the rules
 * of chess (mate, a capture, a promotion, the opposition: kings on one file
 * or rank with one square between, the other side to move); Stockfish's
 * evaluations are made up here, since only the wording is tested (the real
 * engine's are checked in realEngineDraws.test.ts).
 */
import { describe, expect, it } from "vitest";
import { positionFromFen } from "@/features/game/game";
import { hasOpposition, motifOf, reviewMove, sanOf, sideName } from "./explain";
import type { Evaluation } from "./verdict";

describe("the opposition", () => {
  it("is kings on one file or rank with one square between", () => {
    expect(hasOpposition(positionFromFen("4k3/8/4K3/4P3/8/8/8/8 b - - 0 1"))).toBe(true); // e8, e6
    expect(hasOpposition(positionFromFen("8/8/2k1K3/4P3/8/8/8/8 b - - 0 1"))).toBe(true); // c6, e6
    expect(hasOpposition(positionFromFen("3k4/8/4K3/4P3/8/8/8/8 b - - 0 1"))).toBe(false); // d8, e6
    expect(hasOpposition(positionFromFen("4k3/8/8/4K3/4P3/8/8/8 b - - 0 1"))).toBe(false); // three apart
    const kingless = positionFromFen("4k3/8/4K3/4P3/8/8/8/8 b - - 0 1");
    kingless.board.take(60); // e8: no black king, no opposition
    expect(hasOpposition(kingless)).toBe(false);
  });
});

describe("what a reply does", () => {
  it("is read off the board: mate, a capture, a promotion, the opposition, or nothing named", () => {
    // Black Kh8, White Kf7, Ng5, and Ne5–g6: the knight checks h8, and g8, g7 and h7 are covered.
    expect(motifOf(positionFromFen("7k/5K2/8/4N1N1/8/8/8/8 w - - 0 1"), "e5g6")).toEqual({ kind: "mate" });
    expect(motifOf(positionFromFen("7k/8/6K1/3b4/8/8/8/3R4 w - - 0 1"), "d1d5")).toEqual({
      kind: "capture",
      piece: "bishop",
    });
    expect(motifOf(positionFromFen("8/P7/8/8/8/8/8/k6K w - - 0 1"), "a7a8q")).toEqual({
      kind: "promotion",
      piece: "queen",
    });
    // A king move that faces the other king in a pawn ending (Ke6 against Ke8, Black to move).
    expect(motifOf(positionFromFen("4k3/8/8/3K4/4P3/8/8/8 w - - 0 1"), "d5e6")).toEqual({
      kind: "opposition",
    });
    // The same squares with a piece on the board: not a pawn ending, so not named.
    expect(motifOf(positionFromFen("4k3/8/8/3K4/4P3/8/8/7N w - - 0 1"), "d5e6")).toEqual({ kind: "none" });
    expect(() => motifOf(positionFromFen("4k3/8/8/3K4/4P3/8/8/8 w - - 0 1"), "d5d7")).toThrow(
      /not a legal move/,
    );
  });

  it("writes moves in SAN, and sides by name", () => {
    expect(sanOf("7k/8/6K1/3b4/8/8/8/3R4 w - - 0 1", "d1d5")).toBe("Rxd5");
    expect(sanOf("8/P7/8/8/8/8/8/k6K w - - 0 1", "a7a8q")).toBe("a8=Q+");
    expect([sideName("white"), sideName("black")]).toEqual(["White", "Black"]);
  });
});

/** A made-up evaluation: `value` centipawns (or a mate) for the side to move, `turn`, and the best move. */
const ev = (
  turn: "white" | "black",
  best: string | null,
  value: number,
  kind: "cp" | "mate" = "cp",
): Evaluation => ({
  score: { kind, value },
  turn,
  best,
});

describe("the review of a move", () => {
  // White: Kd5, Pe4; Black: Ke7, to move.
  const KP = "8/4k3/8/3K4/4P3/8/8/8 b - - 0 1";

  it("a losing move: the verdict with the evaluation, the best reply and what it does, the move preferred", () => {
    const r = reviewMove(KP, "e7e8", false, ev("white", "d5e6", 628), ev("black", "e7d7", 3));
    expect(r).toEqual({
      move: "e7e8",
      reply: "d5e6",
      preferred: "e7d7",
      holds: false,
      title: "Stockfish: this loses (+6.3)",
      reason: "After Ke8, Stockfish's best reply is Ke6, taking the opposition.",
      preferredText: "Stockfish preferred Kd7.",
      evaluation: ev("white", "d5e6", 628),
    });
  });

  it("a mate on the board is named, and a mate in the evaluation counted", () => {
    const r = reviewMove(
      "8/5K1k/8/4N1N1/8/8/8/8 b - - 0 1",
      "h7h8",
      false,
      ev("white", "e5g6", 1, "mate"),
      null,
    );
    expect(r.title).toBe("Stockfish: this loses (mate in 1)");
    expect(r.reason).toBe("After Kh8, Stockfish's best reply is Ng6#: checkmate.");
    expect(r.preferredText).toBe(""); // not asked
  });

  it("a capture and a promotion are named", () => {
    const capture = reviewMove(
      "7k/8/6K1/8/2b5/8/8/3R4 b - - 0 1",
      "c4d5",
      false,
      ev("white", "d1d5", 900),
      null,
    );
    expect(capture.reason).toBe("After Bd5, Stockfish's best reply is Rxd5, taking your bishop.");
    // Black Ka3; White Kg1, Pa7: after Kb4, a8=Q.
    const promotion = reviewMove(
      "8/P7/8/8/8/k7/8/6K1 b - - 0 1",
      "a3b4",
      false,
      ev("white", "a7a8q", 950),
      null,
    );
    expect(promotion.reason).toBe("After Kb4, Stockfish's best reply is a8=Q: the pawn becomes a queen.");
  });

  it("a holding move, the move Stockfish preferred being the same: nothing to add", () => {
    const r = reviewMove(KP, "e7d7", true, ev("white", "d5c5", 0), ev("black", "e7d7", 3));
    expect(r.title).toBe("Stockfish: still a draw (0.0)");
    expect(r.preferredText).toBe("");
  });

  it("no reply named when the engine has none or gives a move that is not legal", () => {
    expect(reviewMove(KP, "e7e8", false, ev("white", null, 600), null).reason).toBe("");
    expect(reviewMove(KP, "e7e8", false, ev("white", "a1a2", 600), null).reason).toBe("");
    expect(reviewMove(KP, "e7e8", false, null, ev("black", "h1h2", 0))).toMatchObject({
      reason: "",
      preferredText: "",
      title: "Stockfish: this loses",
    });
  });
});

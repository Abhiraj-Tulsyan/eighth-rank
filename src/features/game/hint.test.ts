import { describe, expect, it } from "vitest";
import { hintArrows, hintButtonLabel, hintSquares, hintText, nextHintStep, pieceName } from "./hint";

/** Lichess puzzle 00008 after 24…Bxg3: White to move, 25.Rxe7 is the answer. */
const AFTER_BXG3 = "r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2b1/PqP3PP/7K w - - 0 25";

describe("the two-step hint", () => {
  it("goes from nothing to the piece, then to the move, and stays there", () => {
    expect(nextHintStep(0)).toBe(1);
    expect(nextHintStep(1)).toBe(2);
    expect(nextHintStep(2)).toBe(2);
    expect(hintButtonLabel(0)).toBe("Hint");
    expect(hintButtonLabel(1)).toBe("Show where");
    expect(hintButtonLabel(2)).toBe("Show where");
  });

  it("marks the piece to move from the first step, and draws the move as a green arrow at the second", () => {
    expect(hintSquares("e6e7", 0)).toEqual([]);
    expect(hintSquares("e6e7", 1)).toEqual(["e6"]);
    expect(hintSquares("e6e7", 2)).toEqual(["e6"]);
    expect(hintArrows("e6e7", 0)).toEqual([]);
    expect(hintArrows("e6e7", 1)).toEqual([]);
    expect(hintArrows("e6e7", 2)).toEqual([{ from: "e6", to: "e7", brush: "green" }]);
    // Nothing to point at: nothing drawn.
    expect(hintSquares(null, 2)).toEqual([]);
    expect(hintArrows(undefined, 2)).toEqual([]);
  });

  it("says which piece, then the move in standard notation", () => {
    expect(pieceName(AFTER_BXG3, "e6e7")).toBe("rook");
    expect(pieceName(AFTER_BXG3, "b3c1")).toBe("knight");
    expect(pieceName(AFTER_BXG3, "e4e5")).toBe("piece"); // an empty square
    expect(hintText(AFTER_BXG3, "e6e7", 1)).toBe("Hint: move your rook");
    // The rook takes the rook on e7 (FIDE 3.1: a capture).
    expect(hintText(AFTER_BXG3, "e6e7", 2)).toBe("Hint: Rxe7");
    // 25.Qxh7+?? is legal and checks: the notation carries the check.
    expect(hintText(AFTER_BXG3, "h6h7", 2)).toBe("Hint: Qxh7+");
  });
});

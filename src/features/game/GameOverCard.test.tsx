import { describe, expect, it } from "vitest";
import { gameOverText } from "./GameOverCard";
import { outcomeReason, winnerOf } from "./game";

const SF = "Stockfish 19";

describe("who won, as the person reads it", () => {
  it("against the computer: your win, its win, a draw", () => {
    expect(gameOverText({ kind: "checkmate", winner: "white" }, true, "white", SF)).toEqual({
      title: "You won!",
      reason: "Checkmate · 1-0",
      tone: "win",
    });
    expect(gameOverText({ kind: "checkmate", winner: "white" }, true, "black", SF)).toEqual({
      title: "Stockfish 19 won",
      reason: "Checkmate · 1-0",
      tone: "loss",
    });
    expect(gameOverText({ kind: "stalemate" }, true, "black", SF)).toEqual({
      title: "Draw",
      reason: "Stalemate · ½-½",
      tone: "neutral",
    });
  });

  it("says 'You resigned' rather than naming your colour", () => {
    expect(gameOverText({ kind: "resignation", winner: "black" }, true, "white", SF)).toMatchObject({
      title: "Stockfish 19 won",
      reason: "You resigned · 0-1",
    });
  });

  it("on the free board names the colour", () => {
    expect(gameOverText({ kind: "checkmate", winner: "black" }, false, "white", SF)).toEqual({
      title: "Black wins",
      reason: "Checkmate · 0-1",
      tone: "neutral",
    });
    expect(gameOverText({ kind: "threefoldRepetition" }, false, "white", SF).title).toBe("Draw");
  });

  it.each([
    [{ kind: "checkmate", winner: "white" }, "Checkmate", "white"],
    [{ kind: "resignation", winner: "white" }, "Black resigned", "white"],
    [{ kind: "stalemate" }, "Stalemate", null],
    [{ kind: "insufficientMaterial" }, "Insufficient material", null],
    [{ kind: "threefoldRepetition" }, "Threefold repetition", null],
    [{ kind: "fiftyMoveRule" }, "50-move rule", null],
  ] as const)("%o: %s", (outcome, reason, winner) => {
    expect(outcomeReason(outcome)).toBe(reason);
    expect(winnerOf(outcome)).toBe(winner);
  });
});

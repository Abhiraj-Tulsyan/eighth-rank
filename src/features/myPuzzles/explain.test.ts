import { describe, expect, it } from "vitest";
import { personalPuzzle } from "@/test/myPuzzleFixtures";
import { explainForPuzzle, explanationText, puzzleExplanation } from "./explain";

const fen = "r1bqkbnr/pppp1ppp/2n5/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR w KQkq - 2 3";

describe("the explanation of a turning point", () => {
  it("says which move was better and how the game changed", () => {
    const e = explainForPuzzle({
      fen,
      playedSan: "Qxf7+",
      bestSan: "Bc4",
      scoreBefore: { kind: "cp", value: -35 },
      scoreAfter: { kind: "cp", value: -820 },
      chancesBefore: 0.4678,
      chancesAfter: 0.0466,
    });
    expect(e).toEqual({
      key: "betterMove",
      params: { best: "Bc4", played: "Qxf7+", before: 47, after: 5 },
      text: "Bc4 was better. The game was about equal, and now you are losing.",
    });
  });

  it("says when a forced mate was let go, in one move or more", () => {
    const one = explainForPuzzle({
      fen,
      playedSan: "h3",
      bestSan: "Rd8#",
      scoreBefore: { kind: "mate", value: 1 },
      scoreAfter: { kind: "cp", value: 600 },
      chancesBefore: 1,
      chancesAfter: 0.9,
    });
    expect(one).toEqual({
      key: "missedMate",
      params: { best: "Rd8#", played: "h3", mateIn: 1 },
      text: "Rd8# was checkmate.",
    });
    const three = explainForPuzzle({
      fen,
      playedSan: "Kh1",
      bestSan: "Qg7+",
      scoreBefore: { kind: "mate", value: 3 },
      scoreAfter: { kind: "mate", value: -2 },
      chancesBefore: 1,
      chancesAfter: 0,
    });
    expect(three.text).toBe("Qg7+ started a forced checkmate in 3 moves.");
    // A slower mate kept is not a mate let go.
    const slower = explainForPuzzle({
      fen,
      playedSan: "Qe2",
      bestSan: "Qg7+",
      scoreBefore: { kind: "mate", value: 2 },
      scoreAfter: { kind: "mate", value: 5 },
      chancesBefore: 1,
      chancesAfter: 1,
    });
    expect(slower.key).toBe("betterMove");
  });

  it("writes a stored key and params again, and something plain for a key it does not know", () => {
    expect(explanationText("betterMove", { best: "Nf3", before: 60, after: 40 })).toBe(
      "Nf3 was better. You were a little better, and now you are a little worse.",
    );
    expect(explanationText("coach.forkedPieces", { best: "Nc7+" })).toBe("Nc7+ was better.");
    expect(explanationText("coach.somethingNew", {})).toBe("There was a better move.");
  });
});

describe("the coach's reason, when it has one", () => {
  // Qa7?? Rxa7: White's queen goes where Black's rook takes it (the coach's own example).
  const BEFORE = "r5k1/8/8/8/3Q4/8/8/7K w - - 0 1";
  const input = {
    fen: BEFORE,
    playedSan: "Qa7",
    bestSan: "Qa1",
    scoreBefore: { kind: "cp", value: 400 } as const,
    scoreAfter: { kind: "cp", value: -500 } as const,
    chancesBefore: 0.82,
    chancesAfter: 0.12,
    coach: {
      fenBefore: BEFORE,
      played: "d4a7",
      before: { score: { kind: "cp", value: 400 } as const, turn: "white" as const, depth: 22, best: "d4a1" },
      after: {
        score: { kind: "cp", value: 500 } as const,
        turn: "black" as const,
        depth: 22,
        best: "a8a7",
        line: ["a8a7"],
      },
    },
  };

  it("is the explanation, stored so it can be said again word for word", () => {
    const e = explainForPuzzle(input);
    expect(e.text).toBe("Your queen on a7 can be taken for free. Rxa7 wins it.");
    expect(e.key).toBe("coach.hangs");
    expect(e.params).toEqual({ piece: "queen", square: "a7", takes: "Rxa7" });
    // My puzzles shows it again from the key and params.
    expect(explanationText(e.key, JSON.parse(JSON.stringify(e.params)))).toBe(e.text);
  });

  it("falls back to which move was better when the coach has nothing to say", () => {
    // The engine's own move: the coach says nothing about it.
    const e = explainForPuzzle({ ...input, coach: { ...input.coach, played: "d4a1" } });
    expect(e.key).toBe("betterMove");
    expect(e.text).toBe("Qa1 was better. You were winning, and now you are losing.");
  });

  it("a coach sentence this version does not know is still shown plainly", () => {
    expect(explanationText("coach.someFutureKey", { best: "Nf3" })).toBe("Nf3 was better.");
  });
});

describe("the explanation beside a solved puzzle", () => {
  it("begins with the move of the game: the sentence was written for the position after it", () => {
    // Saved by 0.9.9, with the percentages it stored.
    expect(puzzleExplanation(personalPuzzle())).toBe(
      "In the game you played 3. Qxf7+. Bc4 was better. The game was about equal, and now you are losing.",
    );
    const black = personalPuzzle({
      fen: "r1bq1rk1/pp3ppp/2np1n2/2bNp3/2B5/4P3/PPP2PPP/R1BQK1NR b KQ - 1 8",
      played: "c8g4",
      explanationKey: "coach.losesLater",
      explanationParamsJson: JSON.stringify({
        opponent: "White",
        lost: "bishop on g4",
        line: "9. Nxf6+ Qxf6 10. Qxg4",
      }),
    });
    expect(puzzleExplanation(black)).toBe(
      "In the game you played 8... Bg4. White can now win your bishop on g4: 9. Nxf6+ Qxf6 10. Qxg4.",
    );
  });

  it("is the sentence alone when there are no params or no such move", () => {
    expect(puzzleExplanation(personalPuzzle({ explanationKey: "later", explanationParamsJson: "" }))).toBe(
      "In the game you played 3. Qxf7+. There was a better move.",
    );
    expect(puzzleExplanation(personalPuzzle({ explanationKey: "later", played: "a1a8" }))).toBe(
      "Bc4 was better.",
    );
  });
});

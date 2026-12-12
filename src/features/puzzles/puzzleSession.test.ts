import { describe, expect, it } from "vitest";
import { currentFen } from "@/features/game/game";
import { hintSquares } from "@/features/game/hint";
import type { Puzzle } from "@/lib/bindings";
import { lastMoveBy } from "./PuzzlesPage";
import {
  expectedMove,
  isYourTurn,
  playReply,
  playYourMove,
  showSolution,
  solvedAtFirstTry,
  startPuzzle,
  takeHint,
} from "./puzzleSession";

/** Lichess puzzle 00008 (CC0): after 24...Bxg3?? White wins with 25.Rxe7! (crushing, hanging piece). */
const LICHESS_00008: Puzzle = {
  id: "00008",
  fen: "r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2R1/PqP2bPP/7K b - - 0 24",
  moves: ["f2g3", "e6e7", "b2b1", "b3c1", "b1c1", "h6c1"],
  rating: 1866,
  themes: ["crushing", "hangingPiece", "long", "middlegame"],
};

/** A back-rank mate in one where two rooks can mate (the puzzle's answer is Rb8#; Rc8# mates too). */
const TWO_MATES: Puzzle = {
  id: "twoMates",
  fen: "6k1/p4ppp/8/8/8/8/5PPP/1RR3K1 b - - 0 1",
  moves: ["a7a6", "b1b8"],
  rating: 600,
  themes: ["mateIn1", "backRankMate"],
};

describe("playing a puzzle", () => {
  it("starts with the opponent's move played, and you play the other side", () => {
    const s = startPuzzle(LICHESS_00008);
    // 24...Bxg3: the bishop took the g3 rook; White's c2 pawn is still there.
    expect(currentFen(s.game).split(" ")[0]).toBe("r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2b1/PqP3PP/7K");
    expect(s.you).toBe("white");
    expect(isYourTurn(s)).toBe(true);
    expect(expectedMove(s)).toBe("e6e7");
    expect(hintSquares(expectedMove(s), 1)).toEqual(["e6"]); // the hint marks the rook
  });

  it("plays the whole lichess solution: your moves, then the opponent's replies, until solved", () => {
    let s = startPuzzle(LICHESS_00008);
    for (const [mine, reply] of [
      ["e6e7", "b2b1"],
      ["b3c1", "b1c1"],
    ]) {
      const r = playYourMove(s, mine as string);
      expect(r.result).toBe("correct");
      expect(isYourTurn(r.session)).toBe(false);
      s = playReply(r.session);
      expect(s.game.moves.at(-1)?.uci).toBe(reply);
    }
    const last = playYourMove(s, "h6c1");
    expect(last.result).toBe("solved");
    expect(last.session.status).toBe("solved");
    expect(expectedMove(last.session)).toBeNull();
  });

  it("a wrong move is not played and the puzzle no longer counts as solved, but can be finished", () => {
    const s = startPuzzle(LICHESS_00008);
    const wrong = playYourMove(s, "h6h7"); // Qxh7+?: not the solution
    expect(wrong.result).toBe("wrong");
    expect(wrong.session.game).toBe(s.game); // nothing was played
    expect(wrong.session.missed).toBe(true);
    let t = playReply(playYourMove(wrong.session, "e6e7").session);
    t = playReply(playYourMove(t, "b3c1").session);
    const end = playYourMove(t, "h6c1");
    expect(end.result).toBe("solved");
    expect(end.session.status).toBe("failed"); // finished, but with a mistake
  });

  it("an illegal move is refused without counting as wrong", () => {
    const s = startPuzzle(LICHESS_00008);
    const r = playYourMove(s, "h1h3"); // a king moves one square
    expect(r.result).toBe("illegal");
    expect(r.session.missed).toBe(false);
  });

  it("any move that gives checkmate is accepted, as on lichess", () => {
    const answer = playYourMove(startPuzzle(TWO_MATES), "b1b8");
    expect(answer.result).toBe("solved");
    const other = playYourMove(startPuzzle(TWO_MATES), "c1c8");
    expect(other.result).toBe("solved");
    expect(other.session.status).toBe("solved");
  });

  it("showing the solution plays the rest and the puzzle counts as not solved", () => {
    const s = showSolution(startPuzzle(LICHESS_00008));
    expect(s.status).toBe("failed");
    expect(s.game.moves.map((m) => m.uci)).toEqual(LICHESS_00008.moves);
    expect(expectedMove(s)).toBeNull();
    expect(hintSquares(expectedMove(s), 1)).toEqual([]); // nothing left to hint
  });

  it("refuses a puzzle whose first move is not legal", () => {
    expect(() => startPuzzle({ ...TWO_MATES, moves: ["a7a5x"] })).toThrow(/not legal/);
  });

  it("a reply is only played when it is the opponent's turn", () => {
    const s = startPuzzle(LICHESS_00008);
    expect(playReply(s)).toBe(s);
  });

  it("says the opponent's last move with its move number", () => {
    const s = startPuzzle(LICHESS_00008); // the position is from Black's 24th move
    expect(lastMoveBy(s, "black")).toBe("Black played 24… Bxg3");
    expect(lastMoveBy(s, "white")).toBeNull();
    const after = playReply(playYourMove(s, "e6e7").session);
    expect(lastMoveBy(after, "black")).toBe("Black played 25… Qb1+");
    expect(lastMoveBy(after, "white")).toBe("White played 25. Rxe7"); // a black rook stands on e7
    expect(lastMoveBy(startPuzzle(TWO_MATES), "black")).toBe("Black played 1… a6");
  });

  it("solved at the first try: no wrong move, no hint, the solution not shown", () => {
    const clean = playYourMove(startPuzzle(TWO_MATES), "b1b8").session;
    expect(clean.status).toBe("solved");
    expect(solvedAtFirstTry(clean)).toBe(true);
    // With the hint: still solved (as on lichess), but not at the first try.
    const hinted = takeHint(startPuzzle(TWO_MATES));
    expect(hinted.hinted).toBe(true);
    expect(takeHint(hinted)).toBe(hinted);
    const withHint = playYourMove(hinted, "b1b8").session;
    expect(withHint.status).toBe("solved");
    expect(solvedAtFirstTry(withHint)).toBe(false);
    // A wrong move first, or the solution shown: not solved at all.
    const wrong = playYourMove(playYourMove(startPuzzle(TWO_MATES), "b1b7").session, "b1b8").session;
    expect(wrong.status).toBe("failed");
    expect(solvedAtFirstTry(wrong)).toBe(false);
    expect(solvedAtFirstTry(showSolution(startPuzzle(TWO_MATES)))).toBe(false);
    // No hint once the puzzle is over (nothing is left to find).
    expect(takeHint(clean)).toBe(clean);
  });
});

describe("a puzzle that opens with your move (a puzzle you made)", () => {
  /** Black to play: 1…Rd1+ 2.Re1 (forced) Rxe1#. */
  const BACK_RANK: Puzzle = {
    id: "made",
    fen: "3r2k1/5ppp/8/8/8/4R3/5PPP/6K1 b - - 0 30",
    moves: ["d8d1", "e3e1", "d1e1"],
    rating: 0,
    themes: [],
  };

  it("starts at once, nothing played, with you as the side to move", () => {
    const s = startPuzzle(BACK_RANK, "yours");
    expect(s.game.moves).toEqual([]);
    expect(currentFen(s.game)).toBe(BACK_RANK.fen);
    expect(s.you).toBe("black");
    expect(isYourTurn(s)).toBe(true);
    expect(expectedMove(s)).toBe("d8d1");
    expect(hintSquares(expectedMove(s), 1)).toEqual(["d8"]);
  });

  it("checks your moves, plays the reply, and is solved after your last one", () => {
    let s = startPuzzle(BACK_RANK, "yours");
    const wrong = playYourMove(s, "d8d7");
    expect(wrong.result).toBe("wrong");
    s = playYourMove(s, "d8d1").session;
    s = playReply(s);
    expect(s.game.moves.map((m) => m.san)).toEqual(["Rd1+", "Re1"]);
    const last = playYourMove(s, "d1e1");
    expect(last.result).toBe("solved");
    expect(last.session.status).toBe("solved");
    expect(solvedAtFirstTry(last.session)).toBe(true);
  });

  it("shows the whole solution on request", () => {
    const s = showSolution(startPuzzle(BACK_RANK, "yours"));
    expect(s.game.moves.map((m) => m.san)).toEqual(["Rd1+", "Re1", "Rxe1#"]);
    expect(s.status).toBe("failed");
  });
});

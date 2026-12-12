import { describe, expect, it } from "vitest";
import { currentFen, positionFromFen } from "@/features/game/game";
import { forkPuzzle, personalPuzzle } from "@/test/myPuzzleFixtures";
import {
  hintMove,
  isYourTurn,
  markWrong,
  playReply,
  playRight,
  resultOf,
  showSolution,
  startCheck,
  startSession,
  takeHint,
  verdict,
} from "./session";

describe("solving a 'find the win' puzzle", () => {
  it("your moves are checked, the replies are played for you, and it ends with the rook taken", () => {
    let s = startSession(forkPuzzle());
    expect(s.you).toBe("white");
    expect(isYourTurn(s)).toBe(true);
    expect(verdict(s, "g2g3")).toBe("wrong"); // the move played in the game
    expect(verdict(s, "h2h3")).toBe("wrong");
    expect(verdict(s, "b5d6")).toBe("wrong"); // a check, but not the fork
    expect(verdict(s, "b5b8")).toBe("illegal");
    expect(verdict(s, "b5c7")).toBe("right");
    s = playRight(s, "b5c7");
    expect(s.status).toBe("playing");
    expect(isYourTurn(s)).toBe(false);
    expect(verdict(s, "c7a8")).toBe("illegal"); // not your turn yet
    s = playReply(s);
    expect(s.game.moves.map((m) => m.san)).toEqual(["Nc7+", "Kd7"]);
    expect(verdict(s, "c7e6")).toBe("wrong"); // the knight escapes, the rook stays
    expect(verdict(s, "c7a8")).toBe("right");
    s = playRight(s, "c7a8");
    expect(s.status).toBe("done");
    expect(s.game.moves.map((m) => m.san)).toEqual(["Nc7+", "Kd7", "Nxa8"]);
    expect(resultOf(s)).toBe("first_try");
    expect(playReply(s)).toBe(s); // nothing left to reply
  });

  it("a wrong move is not played and makes it missed; a hint makes it 'with a hint'", () => {
    let s = startSession(forkPuzzle());
    s = markWrong(s);
    expect(s.game.moves).toEqual([]);
    expect(s.status).toBe("playing");
    s = playReply(playRight(s, "b5c7"));
    s = playRight(s, "c7a8");
    expect(resultOf(s)).toBe("missed");

    let h = startSession(forkPuzzle());
    expect(hintMove(h)).toBe("b5c7"); // Nc7+, the fork
    h = takeHint(h);
    h = playRight(h, "b5c7");
    expect(hintMove(h)).toBeNull(); // the reply is coming
    h = playReply(h);
    expect(hintMove(h)).toBe("c7a8"); // the next move of yours: a hint again
    h = playRight(h, "c7a8");
    expect(resultOf(h)).toBe("with_hint");
    // A hint and a wrong move: missed.
    expect(resultOf(markWrong(takeHint(startSession(forkPuzzle()))))).toBe("missed");
  });

  it("showing the solution plays it all and counts as missed", () => {
    const s = showSolution(playRight(startSession(forkPuzzle()), "b5c7"));
    expect(s.status).toBe("done");
    expect(s.shown).toBe(true);
    expect(s.game.moves.map((m) => m.uci)).toEqual(["b5c7", "e8d7", "c7a8"]);
    expect(resultOf(s)).toBe("missed");
    expect(isYourTurn(s)).toBe(false);
    expect(verdict(s, "a8b6")).toBe("illegal");
  });

  it("any checkmating move is right, even one that is not the solution", () => {
    // Back rank: Rb8# is the solution, Rc8# mates too.
    const s = startSession(
      personalPuzzle({
        fen: "6k1/p4ppp/8/8/8/8/5PPP/1RR3K1 w - - 0 1",
        kind: "win",
        played: "h2h3",
        solution: ["b1b8"],
        accepted: ["b1b8"],
      }),
    );
    expect(verdict(s, "c1c8")).toBe("right");
    const done = playRight(s, "c1c8");
    expect(done.status).toBe("done");
    expect(positionFromFen(currentFen(done.game)).isCheckmate()).toBe(true);
    expect(resultOf(done)).toBe("first_try");
  });
});

describe("solving a 'find a safe move' puzzle", () => {
  it("every move on the list is right; the game's move is wrong; others go to the engine", () => {
    const s = startSession(personalPuzzle());
    expect(verdict(s, "f1c4")).toBe("right"); // the solution
    expect(verdict(s, "b1c3")).toBe("right"); // on the list too
    expect(verdict(s, "h5f7")).toBe("wrong"); // 3.Qxf7+?? as in the game
    expect(verdict(s, "h5e2")).toBe("check"); // not on the list: the engine decides
    const done = playRight(s, "b1c3");
    expect(done.status).toBe("done");
    expect(done.game.moves.map((m) => m.san)).toEqual(["Nc3"]);
    expect(resultOf(done)).toBe("first_try");
  });

  it("while the engine checks, nothing can be played; a wrong answer can be tried again", () => {
    let s = startCheck(startSession(personalPuzzle()), "h5e2");
    expect(s.status).toBe("checking");
    expect(s.checking).toBe("h5e2");
    expect(isYourTurn(s)).toBe(false);
    expect(verdict(s, "f1c4")).toBe("illegal");
    s = markWrong(s);
    expect(s.checking).toBeNull();
    expect(isYourTurn(s)).toBe(true);
    s = playRight(s, "f1c4");
    expect(resultOf(s)).toBe("missed");
    // A right answer from the engine is played like any right move.
    const checked = playRight(startCheck(startSession(personalPuzzle()), "h5e2"), "h5e2");
    expect(checked.status).toBe("done");
    expect(checked.checking).toBeNull();
    expect(resultOf(checked)).toBe("first_try");
    expect(playRight(startSession(personalPuzzle()), "e1e3")).toMatchObject({ status: "playing" }); // illegal: unchanged
  });
});

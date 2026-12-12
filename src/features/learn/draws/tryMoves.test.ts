/**
 * Trying moves on a question step, with made-up evaluations. Legal and
 * illegal moves follow the FIDE Laws; the marks follow the app's move
 * feedback thresholds (moveQuality.ts, lichess's winning-chances curve
 * 2/(1+e^(−0.00368208·cp))−1 and lines at 2/5/10/15 points, and pawns lost
 * at 0.8/1.5/3), with the evaluations chosen to land well inside one band.
 */
import { describe, expect, it } from "vitest";
import type { Score } from "@/engine/uciInfo";
import type { Role, SquareName } from "@/features/game/game";
import { drawLessonById } from "./lessons";
import {
  backToPosition,
  marksOf,
  nextToEvaluate,
  positionOver,
  startTry,
  type TrySession,
  tryKind,
  tryMove,
  withEvaluation,
} from "./tryMoves";
import type { Evaluation } from "./verdict";

/** White: Ke5, Pe4; Black: Ke7. White to move: a draw (the King and pawn lesson's question). */
const KP = "8/4k3/8/4K3/4P3/8/8/8 w - - 0 1";
/** White: Kh8, Qh1; Black: Ke2, Pd2. White to move (the Queen against a pawn lesson's question). */
const QP = "7K/8/8/8/8/8/3pk3/7Q w - - 0 1";

function play(session: TrySession, uci: string, promotion?: Role): TrySession {
  const next = tryMove(session, uci.slice(0, 2) as SquareName, uci.slice(2, 4) as SquareName, promotion);
  if (!next) throw new Error(`refused: ${uci}`);
  return next;
}

const cp = (value: number): Score => ({ kind: "cp", value });

/** Answers the next position asked for with `e` (the side to move is the position's). */
function answer(session: TrySession, e: Omit<Evaluation, "turn">): TrySession {
  const next = nextToEvaluate(session);
  if (!next) throw new Error("nothing to evaluate");
  const fen =
    next.moves.length === 0 ? session.game.startFen : session.game.moves[next.moves.length - 1]?.fenAfter;
  const turn = fen?.split(" ")[1] === "w" ? "white" : "black";
  return withEvaluation(session, next.key, { ...e, turn });
}

function questionFen(lesson: string, step: string): string {
  const s = drawLessonById(lesson)?.steps.find((x) => x.id === step);
  if (!s) throw new Error(`${lesson}/${step}`);
  return s.fen;
}

describe("trying moves on a question step", () => {
  it("starts at the lesson's position with no moves and nothing to ask", () => {
    const s = startTry(KP);
    expect(s.game.startFen).toBe(KP);
    expect(s.game.moves).toEqual([]);
    expect(nextToEvaluate(s)).toBeNull();
    expect(marksOf(s)).toEqual([]);
  });

  it("knows the positions that are over by the rules: a dead position (FIDE 5.2.2) and stalemate (5.2.1)", () => {
    expect(positionOver(questionFen("not-enough", "bishop"))).toBe(true); // king and bishop against king
    expect(positionOver(questionFen("not-enough", "knight"))).toBe(true); // king and knight against king
    expect(positionOver(questionFen("tricks", "stalemate"))).toBe(true); // Black to move has no move, not in check
    expect(positionOver(questionFen("not-enough", "two-knights"))).toBe(false); // a mate exists: play on
    expect(positionOver(KP)).toBe(false);
  });

  it("tells what a learner can do with a question's position: play on, play on in a dead position, or nothing", () => {
    expect(tryKind(KP)).toBe("play");
    expect(tryKind(questionFen("not-enough", "two-knights"))).toBe("play"); // a mate exists, so it is not dead
    expect(tryKind(questionFen("not-enough", "bishop"))).toBe("dead"); // FIDE 5.2.2: no mate by any series of moves
    expect(tryKind(questionFen("not-enough", "knight"))).toBe("dead");
    expect(tryKind(questionFen("tricks", "stalemate"))).toBe("none"); // Black to move has no legal move (5.2.1)
  });

  it("plays on in a dead position, both sides in turn, legal moves only; no move is marked or sent to Stockfish", () => {
    // White: Ke3, Ng1; Black: Ke6. A dead position from the start (5.2.2), and after every move.
    let s = startTry(questionFen("not-enough", "knight"));
    s = play(s, "g1f3");
    s = play(s, "e6d5");
    s = play(s, "f3d2");
    expect(s.game.moves.map((m) => m.san)).toEqual(["Nf3", "Kd5", "Nd2"]);
    expect(tryMove(s, "d5" as SquareName, "d4" as SquareName)).toBeNull(); // Kd4 would stand next to Ke3
    expect(nextToEvaluate(s)).toBeNull();
    expect(marksOf(s)).toEqual([null, null, null]);
  });

  it("plays both sides in turn, legal moves only", () => {
    let s = startTry(QP);
    // Black may not move first: White is to move.
    expect(tryMove(s, "e2", "e3")).toBeNull();
    // Not a queen's move.
    expect(tryMove(s, "h1", "e2")).toBeNull();
    s = play(s, "h8g8");
    // Now Black: White's pieces stay put, and Black's king may not step onto the queen's rank.
    expect(tryMove(s, "h1", "h2")).toBeNull();
    expect(tryMove(s, "e2", "e1")).toBeNull();
    s = play(s, "e2e3");
    s = play(s, "h1h6");
    expect(s.game.moves.map((m) => m.san)).toEqual(["Kg8", "Ke3", "Qh6+"]);
    expect(s.game.moves.map((m) => m.uci)).toEqual(["h8g8", "e2e3", "h1h6"]);
  });

  it("promotes a pawn only to the piece chosen", () => {
    let s = play(startTry(QP), "h8g8");
    // A pawn reaching the last rank must become a piece, of the player's choice (FIDE Laws, promotion).
    expect(tryMove(s, "d2", "d1")).toBeNull();
    s = play(s, "d2d1", "knight");
    expect(s.game.moves.at(-1)?.san).toBe("d1=N");
    expect(s.game.moves.at(-1)?.uci).toBe("d2d1n");
  });

  it("asks Stockfish about each position in the order played, then marks each move by the app's thresholds", () => {
    let s = play(startTry(KP), "e5d5");
    expect(nextToEvaluate(s)).toEqual({ moves: [], key: "8/4k3/8/4K3/4P3/8/8/8 w - -" });
    s = answer(s, { score: cp(0), best: "e5d5" });
    expect(nextToEvaluate(s)).toEqual({ moves: ["e5d5"], key: "8/4k3/8/3K4/4P3/8/8/8 b - -" });
    expect(marksOf(s)).toEqual([null]); // the position after it is not known yet
    s = answer(s, { score: cp(0), best: "e7d7" });
    expect(marksOf(s)).toEqual(["best"]); // Stockfish's own choice
    expect(nextToEvaluate(s)).toBeNull();

    // Black's moves, from the position after Kd5 (level, Kd7 best), each tried after going back one move.
    const afterKd5 = s;
    const black = (uci: string, after: number) => {
      let t = play(afterKd5, uci);
      // The position after Black's move, White to move: `after` is White's score there.
      t = answer(t, { score: cp(after), best: null });
      return marksOf(t)[1];
    };
    expect(black("e7d7", 0)).toBe("best");
    expect(black("e7e8", 0)).toBe("excellent"); // nothing lost, not the engine's choice
    expect(black("e7f8", 30)).toBe("good"); // 2.8 points of winning chances
    expect(black("e7d8", 60)).toBe("inaccuracy"); // 5.5 points
    expect(black("e7f7", 120)).toBe("mistake"); // 10.9 points
    expect(black("e7f6", 300)).toBe("blunder"); // 25.1 points
  });

  it("counts the material the engine's line wins: a queen left to be taken makes a mistake a blunder", () => {
    // 1.Qe1+ (−1.6 for White after it: 14.3 points and 1.6 pawns, a mistake by the numbers) …
    const tried = play(startTry(QP), "h1e1");
    const before = answer(tried, { score: cp(0), best: "h1h2" });
    expect(marksOf(answer(before, { score: cp(160), best: "d2e1q" }))).toEqual(["mistake"]);
    // … but Stockfish's line takes the queen (…dxe1=Q): a piece given away is a blunder.
    expect(marksOf(answer(before, { score: cp(160), best: "d2e1q", line: ["d2e1q", "h8g7"] }))).toEqual([
      "blunder",
    ]);
  });

  it("marks a mate best and a stalemate as a draw, without asking about the position the move ends in", () => {
    // Black: Ka8; White: Kb6, Rh1. 1.Rh8 is mate.
    let mate = play(startTry("k7/8/1K6/8/8/8/8/7R w - - 0 1"), "h1h8");
    mate = answer(mate, { score: { kind: "mate", value: 1 }, best: "h1h8" });
    expect(nextToEvaluate(mate)).toBeNull();
    expect(marksOf(mate)).toEqual(["best"]);
    // The rook pawn: 1.a7 stalemates (Black's king has no square, and is not in check).
    let stalemate = play(startTry(questionFen("rook-pawn", "stalemate")), "a6a7");
    // Five pawns up before it (made up), nothing after: a blunder.
    stalemate = answer(stalemate, { score: cp(500), best: "b6c7" });
    expect(nextToEvaluate(stalemate)).toBeNull();
    expect(marksOf(stalemate)).toEqual(["blunder"]);
    // And no move from a finished position.
    expect(tryMove(stalemate, "a8", "b8")).toBeNull();
  });

  it("gives no mark from a position Stockfish gave no score for, and does not ask about it again", () => {
    let s = play(startTry(KP), "e5d5");
    s = answer(s, { score: null, best: null });
    expect(s.unscored).toEqual(["8/4k3/8/4K3/4P3/8/8/8 w - -"]);
    s = answer(s, { score: cp(0), best: null });
    expect(nextToEvaluate(s)).toBeNull();
    expect(marksOf(s)).toEqual([null]);
    // An answer for a position already known changes nothing.
    expect(
      withEvaluation(s, "8/4k3/8/4K3/4P3/8/8/8 w - -", { score: cp(0), best: null, turn: "white" }),
    ).toBe(s);
  });

  it("goes back to the position, keeping what Stockfish said: the same move is marked again at once", () => {
    let s = play(startTry(KP), "e5d5");
    s = answer(s, { score: cp(0), best: "e5d4" });
    s = answer(s, { score: cp(0), best: "e7d7" });
    expect(marksOf(s)).toEqual(["excellent"]);
    const back = backToPosition(s);
    expect(back.game.moves).toEqual([]);
    expect(back.game.startFen).toBe(KP);
    expect(back.judged).toEqual({});
    expect(backToPosition(back)).toBe(back); // already there
    const again = play(back, "e5d5");
    expect(nextToEvaluate(again)).toBeNull();
    expect(marksOf(again)).toEqual(["excellent"]);
  });
});

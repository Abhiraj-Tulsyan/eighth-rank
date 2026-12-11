/**
 * Holding a draw against the computer, move by move. Stockfish's
 * evaluations are made up here (the real engine's are checked in
 * realEngineDraws.test.ts); the rules of the game are chessops'.
 */
import { describe, expect, it } from "vitest";
import type { SquareName } from "@/features/game/game";
import type { PracticeStep } from "./lessons";
import {
  judgedPositions,
  learnerMoves,
  learnerToMove,
  type PracticeSession,
  playLearnerMove,
  startPractice,
  takeBackLoss,
  withEvaluation,
  withPreferred,
} from "./practice";
import type { Evaluation } from "./verdict";

const KP: PracticeStep = {
  id: "practice",
  kind: "practice",
  fen: "8/8/4k3/8/3KP3/8/8/8 b - - 0 1",
  text: "",
  moves: 10,
};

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

function learner(s: PracticeSession, uci: string): PracticeSession {
  const next = playLearnerMove(s, uci.slice(0, 2) as SquareName, uci.slice(2, 4) as SquareName);
  if (!next) throw new Error(`refused: ${uci}`);
  return next;
}

describe("a practice game", () => {
  it("starts with the learner to move; an illegal move or one out of turn is refused", () => {
    const s = startPractice(KP);
    expect(s).toMatchObject({ learner: "black", status: "playing", last: null, judging: null });
    expect(learnerToMove(s)).toBe(true);
    expect(judgedPositions(s)).toBeNull();
    expect(playLearnerMove(s, "e6", "e5")).toBeNull(); // next to White's king
    const waiting = learner(s, "e6d6");
    expect(playLearnerMove(waiting, "d4", "c4")).toBeNull(); // waiting for Stockfish, and not the learner's piece
  });

  it("a move Stockfish judges to hold: the verdict, and its best reply played", () => {
    const waiting = learner(startPractice(KP), "e6d6");
    expect(waiting.judging).toBe("e6d6");
    expect(learnerToMove(waiting)).toBe(false);
    expect(judgedPositions(waiting)).toEqual({ before: KP.fen, after: "8/8/3k4/8/3KP3/8/8/8 w - - 1 2" });
    expect(withEvaluation(waiting, "e6e7", ev("white", "d4c4", 0))).toBe(waiting); // another move's
    const s = withEvaluation(waiting, "e6d6", ev("white", "d4c4", 12));
    expect(s.last).toMatchObject({ move: "e6d6", holds: true, title: "Stockfish: still a draw (+0.1)" });
    expect(s.game.moves.map((m) => m.san)).toEqual(["Kd6", "Kc4"]);
    expect(learnerToMove(s)).toBe(true);
    expect(learnerMoves(s)).toBe(1);
  });

  it("a move it judges to lose: its best reply played, the game stops, the preferred move named, taken back", () => {
    const waiting = learner(startPractice(KP), "e6e7");
    const lost = withEvaluation(waiting, "e6e7", ev("white", "d4e5", 628));
    expect(lost.status).toBe("lost");
    expect(lost.game.moves.map((m) => m.san)).toEqual(["Ke7", "Ke5"]);
    expect(lost.last).toMatchObject({
      holds: false,
      title: "Stockfish: this loses (+6.3)",
      reason: "After Ke7, Stockfish's best reply is Ke5, taking the opposition.",
      preferred: null,
    });
    expect(learnerToMove(lost)).toBe(false);

    const named = withPreferred(lost, ev("black", "e6d6", -8));
    expect(named.last).toMatchObject({ preferred: "e6d6", preferredText: "Stockfish preferred Kd6." });
    expect(named.last?.reason).toBe(lost.last?.reason); // the reply is still named
    expect(withPreferred(named, ev("black", "e6d7", 0))).toBe(named); // once only

    const back = takeBackLoss(named);
    expect(back).toMatchObject({ status: "playing", last: null, judging: null, outcome: null });
    expect(back.game.moves).toEqual([]);
    expect(takeBackLoss(back)).toBe(back);
    expect(withPreferred(back, ev("black", "e6d6", 0))).toBe(back);
  });

  it("a loss with no reply given stops where it is, and is taken back one move", () => {
    const lost = withEvaluation(learner(startPractice(KP), "e6e7"), "e6e7", ev("white", null, 628));
    expect(lost.status).toBe("lost");
    expect(lost.game.moves).toHaveLength(1);
    expect(takeBackLoss(lost).game.moves).toEqual([]);
  });

  it("a mate in the evaluation for the side trying to win loses", () => {
    const fen = "8/5K1k/8/4N1N1/8/8/8/8 b - - 0 1";
    const waiting = learner(startPractice({ ...KP, fen }), "h7h8");
    const s = withEvaluation(waiting, "h7h8", ev("white", "e5g6", 1, "mate"));
    // The reply mates: the game is over, lost by checkmate.
    expect(s).toMatchObject({ status: "lost", outcome: { kind: "checkmate", winner: "white" } });
    expect(s.last?.title).toBe("Stockfish: this loses (mate in 1)");
  });

  it("is held when the rules draw the game: the king takes the last pawn", () => {
    // White Kb6, Pa7; Black Ka8, to move: Kxa7 leaves two bare kings (FIDE 5.2.2).
    const s = learner(startPractice({ ...KP, fen: "k7/P7/8/K7/8/8/8/8 b - - 0 1" }), "a8a7");
    expect(s).toMatchObject({ status: "held", outcome: { kind: "insufficientMaterial" }, judging: null });
    expect(learnerToMove(s)).toBe(false);
  });

  it("is held after the step's number of moves without a losing one", () => {
    const waiting = learner(startPractice({ ...KP, moves: 1 }), "e6d6");
    const s = withEvaluation(waiting, "e6d6", ev("white", "d4c4", 0));
    expect(s).toMatchObject({ status: "held", outcome: null });
    expect(s.game.moves).toHaveLength(1); // no reply needed
  });

  it("a reply that ends the game in a draw holds it; a missing score counts as holding", () => {
    // White Kb6, Pa6; Black Kb8 to move: Ka8, and the reply a7 stalemates.
    const waiting = learner(startPractice({ ...KP, fen: "1k6/8/PK6/8/8/8/8/8 b - - 0 1" }), "b8a8");
    const s = withEvaluation(waiting, "b8a8", { score: null, turn: "white", best: "a6a7" });
    expect(s).toMatchObject({ status: "held", outcome: { kind: "stalemate" } });
    expect(s.last?.holds).toBe(true);
  });

  it("counts the learner's moves when White is the learner", () => {
    // White Ke6, Pe7 against Ke8, White to move: Kd6, and the pawn queens.
    let s = startPractice({ ...KP, fen: "4k3/4P3/4K3/8/8/8/8/8 w - - 0 1" });
    expect(s.learner).toBe("white");
    s = withEvaluation(learner(s, "e6d6"), "e6d6", ev("black", "e8f7", -900));
    expect(s.last?.holds).toBe(true); // better than a draw
    expect(learnerMoves(s)).toBe(1);
  });
});

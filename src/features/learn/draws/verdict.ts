/**
 * Stockfish's judgement of a defending move in Theoretical draws, read the
 * way the eval bar reads an evaluation.
 *
 * After the learner's move the position is searched to a fixed depth
 * (`DRAWS_DEPTH`, from a fresh start, so the same position always gets the
 * same answer). The move holds when the side trying to win has no forced
 * mate and is at most `DRAW_MARGIN_CP` (1.5 pawns) better; beyond that it
 * loses. Textbook draws read near 0.00 at this depth, and the moves the
 * lessons call losing read +3.9 or more, or a mate (realEngineDraws.test.ts
 * checks every lesson position with the real Stockfish).
 *
 * This is the engine's judgement, and it is shown as such: "Stockfish: still
 * a draw (+0.2)", "Stockfish: this loses (+4.3)", "Stockfish: this loses
 * (mate in 6)".
 */
import type { Color } from "chessops/types";
import { formatScore, type Score } from "@/engine/uciInfo";

/** How deep Stockfish searches each position: well under a second on a slow laptop. */
export const DRAWS_DEPTH = 16;

/** The most the side trying to win may be ahead (centipawns) for a position to count as drawn. */
export const DRAW_MARGIN_CP = 150;

/** An evaluated position: the score from `turn`'s side, and the engine's best move there. */
export interface Evaluation {
  score: Score | null;
  /** The side to move in the evaluated position. */
  turn: Color;
  best: string | null;
  /** The engine's best line from here (UCI), when known: move marks count the material it wins. */
  line?: readonly string[];
}

/** The side to move's advantage in the evaluation, for `side`: centipawns, or a mate in moves (+ mates, − is mated). */
function forSide(e: Evaluation, side: Color): Score | null {
  if (!e.score) return null;
  const sign = e.turn === side ? 1 : -1;
  return { kind: e.score.kind, value: sign * e.score.value } as Score;
}

/**
 * Whether the defender's move holds, by the evaluation of the position it
 * left (`attacker` to move): no forced mate for the attacker, and at most
 * the margin ahead. Null when the engine gave no score.
 */
export function holds(e: Evaluation, attacker: Color): boolean | null {
  const s = forSide(e, attacker);
  if (!s) return null;
  if (s.kind === "mate") return s.value <= 0; // the attacker is mated, or mates
  return s.value <= DRAW_MARGIN_CP;
}

/** The evaluation as the eval bar writes it: from White's side ("+0.2", "0.0", "#6", "#-3"). */
export function evalText(e: Evaluation): string {
  return e.score ? formatScore(e.score, e.turn) : "?";
}

/** "Stockfish: still a draw (+0.2)", "Stockfish: this loses (+4.3)" or "Stockfish: this loses (mate in 6)". */
export function verdictTitle(held: boolean, e: Evaluation | null, attacker: Color): string {
  const s = e && forSide(e, attacker);
  if (!e || !s) return held ? "Stockfish: still a draw" : "Stockfish: this loses";
  if (held) return `Stockfish: still a draw (${evalText(e)})`;
  if (s.kind === "mate" && s.value > 0) return `Stockfish: this loses (mate in ${s.value})`;
  return `Stockfish: this loses (${evalText(e)})`;
}

/**
 * The coach on the Play page and the analysis board: which move to explain,
 * and its explanation from the evaluations move feedback already has.
 */
import type { Color } from "chessops/types";
import {
  type AfterMove,
  type MoveQuality,
  type PositionEval,
  positionKey,
} from "@/features/analysis/moveQuality";
import { gameOutcome, positionFromFen } from "@/features/game/game";
import { type CoachExplanation, explainMove } from "./coach";

/** Moves that get a reason: the ones that cost something. */
export const EXPLAINED: ReadonlySet<MoveQuality> = new Set<MoveQuality>([
  "inaccuracy",
  "miss",
  "mistake",
  "blunder",
]);

/**
 * The reason for a judged move from the analysis's evaluations (by
 * positionKey), or null: a move judged well, or positions not searched yet.
 */
export function coachForMove(
  evals: Readonly<Record<string, PositionEval>>,
  fenBefore: string,
  uci: string,
  fenAfter: string,
  quality: MoveQuality | null | undefined,
): CoachExplanation | null {
  if (!quality || !EXPLAINED.has(quality)) return null;
  const before = evals[positionKey(fenBefore)];
  if (!before) return null;
  let after: AfterMove | undefined = evals[positionKey(fenAfter)];
  if (!after) {
    const ended = gameOutcome(positionFromFen(fenAfter));
    if (ended) after = ended.kind === "checkmate" ? "checkmate" : "draw";
  }
  if (!after) return null;
  return explainMove({ fenBefore, played: uci, before, after });
}

/**
 * The reason for a move of `mover`, read by the player at the bottom of the board. It says "your" to
 * the player who moved: for the other side's move it says first whom it means (#180).
 */
export function reasonSeenFrom(text: string, mover: Color, bottom: Color): string {
  return mover === bottom ? text : `For ${mover === "white" ? "White" : "Black"}: ${text}`;
}

/**
 * Which move the coach explains in a game: your latest judged move while
 * playing (it stays after the computer replies, until your next move is
 * judged), or, looking back, the move looked at (or yours just before the
 * computer's move looked at). -1 for none.
 */
export function coachMoveIndex(
  qualities: readonly (MoveQuality | null)[],
  shownPly: number,
  live: boolean,
): number {
  const last = live ? qualities.length - 1 : shownPly - 1;
  for (const i of [last, last - 1]) {
    if (i >= 0 && qualities[i]) return i;
  }
  return -1;
}

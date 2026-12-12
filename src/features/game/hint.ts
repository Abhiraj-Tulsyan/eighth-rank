/**
 * The two-step hint, the same against the computer and in the puzzles: the
 * first press marks the piece to move, the second shows where it goes (a
 * green arrow), with the hint in words under the moves.
 */
import { parseSquare } from "chessops/util";
import { lineToSan } from "@/features/analysis/analysis";
import type { BoardArrow } from "@/features/board/Board";
import { positionFromFen, type SquareName } from "./game";

/** 0: no hint; 1: the piece to move is marked; 2: its move is shown as an arrow too. */
export type HintStep = 0 | 1 | 2;

/** The step after another press of the button. */
export function nextHintStep(step: HintStep): HintStep {
  return step === 0 ? 1 : 2;
}

/** What the button says before its next press: "Hint", then "Show where". */
export function hintButtonLabel(step: HintStep): string {
  return step === 0 ? "Hint" : "Show where";
}

/** The square marked: the piece to move (UCI `move`), from the first step on. */
export function hintSquares(move: string | null | undefined, step: HintStep): SquareName[] {
  return move && step > 0 ? [move.slice(0, 2) as SquareName] : [];
}

/** The move as a green arrow, at the second step. */
export function hintArrows(move: string | null | undefined, step: HintStep): BoardArrow[] {
  return move && step === 2
    ? [{ from: move.slice(0, 2) as SquareName, to: move.slice(2, 4) as SquareName, brush: "green" }]
    : [];
}

/** "knight", "pawn"…: the piece standing on the move's start square. */
export function pieceName(fen: string, move: string): string {
  const from = parseSquare(move.slice(0, 2));
  const piece = from === undefined ? undefined : positionFromFen(fen).board.get(from);
  return piece?.role ?? "piece";
}

/** "Hint: move your knight" (first step), then "Hint: Nf3" (second). */
export function hintText(fen: string, move: string, step: HintStep): string {
  return step === 1
    ? `Hint: move your ${pieceName(fen, move)}`
    : `Hint: ${lineToSan(fen, [move])[0] ?? move}`;
}

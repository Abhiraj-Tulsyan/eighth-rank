/**
 * After a move that is not the solution, its two squares get a light red tint
 * (the square it went to a little stronger), so you see which move was wrong
 * after the piece has gone back. Drawn under the pieces; it stays until the
 * next try, the next move of the puzzle or the next puzzle.
 */
import type { SquareSvg } from "@/features/board/Board";
import type { SquareName } from "@/features/game/game";

/** The wrong move and the moment it belongs to (puzzle and move number). */
export interface WrongMove {
  uci: string;
  at: string;
}

const TINT = "#e03131";

function tint(square: SquareName, opacity: number, end: "from" | "to"): SquareSvg {
  return {
    square,
    svg:
      `<g data-mark="wrong-move" data-end="${end}" data-square="${square}">` +
      `<rect x="0" y="0" width="100" height="100" fill="${TINT}" fill-opacity="${opacity}"/></g>`,
  };
}

/** The tint for `wrong` while the puzzle is still at the moment `at`; nothing otherwise. */
export function wrongMoveMarks(wrong: WrongMove | null, at: string): SquareSvg[] {
  if (!wrong || wrong.at !== at) return [];
  const from = wrong.uci.slice(0, 2) as SquareName;
  const to = wrong.uci.slice(2, 4) as SquareName;
  return [tint(from, 0.22, "from"), tint(to, 0.38, "to")];
}

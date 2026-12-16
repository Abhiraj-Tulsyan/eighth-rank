/**
 * A session's free board (owner, 2026-12-15): the teacher moves any piece to
 * any square, takes pieces off and puts new ones on, White or Black as often
 * as they like, with no chess rules and no check of the position. Students
 * will see the board after each change, never the dragging (owner). It is
 * never saved (owner).
 */
import { clickWithPiece, putPiece, removePiece } from "@/features/customPuzzles/editor";
import { INITIAL_FEN, type SquareName } from "@/features/game/game";
import { type PieceCode, type Placement, placementFromFen } from "@/features/learn/vision/positionMemory";

/** The board, and the squares its last change shows: a move's two, a new piece's one (null: none). */
export interface FreeBoard {
  placement: Placement;
  lastMove: readonly SquareName[] | null;
}

/** The usual starting position. */
export const START_PLACEMENT: Placement = placementFromFen(INITIAL_FEN);

/**
 * The piece on `from` goes to `to`, taking whatever stood there; nothing else
 * changes: no castling, no en passant, no promotion.
 */
export function freeMove(placement: Placement, from: SquareName, to: SquareName): Placement {
  const piece = placement[from];
  return piece && from !== to ? putPiece(removePiece(placement, from), to, piece) : placement;
}

/**
 * The board after a change the board reported (EditorBoard's `onChange`): a
 * move is made on the board as it was, so a rule the drawn board follows by
 * itself (taking a pawn en passant) never counts; a piece dropped on or taken
 * off is as reported.
 */
export function afterChange(
  board: FreeBoard,
  reported: Placement,
  moved: readonly SquareName[] | null,
): FreeBoard {
  if (moved?.length === 2) {
    const [from, to] = moved as [SquareName, SquareName];
    return { placement: freeMove(board.placement, from, to), lastMove: [from, to] };
  }
  return { placement: reported, lastMove: moved?.length === 1 ? moved : null };
}

/** A piece picked in a palette put on a square; the same piece there comes off (as in the puzzle editor). */
export function placePicked(placement: Placement, square: SquareName, code: PieceCode): FreeBoard {
  const next = clickWithPiece(placement, square, code);
  return { placement: next, lastMove: next[square] ? [square] : null };
}

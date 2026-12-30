/**
 * What a line of moves really wins or loses, once nothing is left to take:
 * the pieces that went for good, and how many moves it took. The engine gives
 * the line; the counting is done here, on the board.
 */
import type { Chess } from "chessops/chess";
import type { Color, NormalMove, Role, Square } from "chessops/types";
import { opposite } from "chessops/util";
import { materialBalance, PIECE_VALUE, seeSquare } from "./see";

/** A piece taken in the line. */
export interface Taken {
  role: Role;
  /** Where it stood when the line was told, or null when it had moved since. */
  square: Square | null;
}

export interface Outcome {
  /** Points `side` is up (or down, negative) at the end of it, compared with the start. */
  net: number;
  /** Moves (plies) of the line until the result stands. */
  plies: number;
  /** What `side` lost and won by then, equal pieces struck out against each other, most valuable first. */
  lost: Taken[];
  won: Taken[];
  /** A pawn that became a queen (or another piece) by then, and is still there; `plies` ends at that move. */
  promoted: { color: Color; role: Role; plies: number } | null;
}

/** Nothing is left to take: the side to move is not in check and no capture wins anything. */
export function isQuiet(pos: Chess): boolean {
  if (pos.isCheck()) return false;
  for (const square of pos.board[opposite(pos.turn)]) {
    if (pos.board.getRole(square) === "king") continue;
    if ((seeSquare(pos, square)?.gain ?? 0) > 0) return false;
  }
  return true;
}

/** Strikes out pieces of the same worth on both sides (a fair trade says nothing). */
function strikeOut(a: Taken[], b: Taken[]): [Taken[], Taken[]] {
  const left = [...b];
  const rest = a.filter((x) => {
    const i = left.findIndex((y) => PIECE_VALUE[y.role] === PIECE_VALUE[x.role]);
    if (i < 0) return true;
    left.splice(i, 1);
    return false;
  });
  const byValue = (x: Taken, y: Taken) => PIECE_VALUE[y.role] - PIECE_VALUE[x.role];
  return [rest.sort(byValue), left.sort(byValue)];
}

/** After a piece is gone, a pawn more or less does not make the story longer. */
const PIECE = 3;

/**
 * The result of `line` for `side`: at the last point of it where nothing is
 * left to take, told at the first moment from which it never got better (for a
 * loss) or worse (for a gain) again. Null when no point of the line is quiet.
 * `plies` ends at the last capture (or new queen) that counts. Pieces are
 * named where they stand after the line's first `begin` moves.
 */
export function outcomeOfLine(
  start: Chess,
  line: readonly NormalMove[],
  side: Color,
  plies: number,
  begin = 0,
): Outcome | null {
  const pos = start.clone();
  const base = materialBalance(pos, side);
  const from = new Map<Square, Square | null>();
  for (const s of pos.board.occupied) from.set(s, s);
  const lost: Taken[] = [];
  const won: Taken[] = [];
  let promoted: (Outcome["promoted"] & { square: Square }) | null = null;
  let told = 0;
  const points: Outcome[] = [];
  line.slice(0, plies).forEach((move, i) => {
    const mover = pos.turn;
    const own = pos.board.get(move.to)?.color === mover; // castling
    let taken: Square | undefined;
    if (!own && pos.board.get(move.to)) taken = move.to;
    else if (pos.board.getRole(move.from) === "pawn" && move.to === pos.epSquare)
      taken = move.to + (mover === "white" ? -8 : 8);
    if (taken !== undefined) {
      // A new queen that is taken again was only a pawn.
      const isNew = promoted?.square === taken;
      if (isNew) promoted = null;
      const role = isNew ? "pawn" : (pos.board.getRole(taken) as Role);
      (mover === side ? won : lost).push({ role, square: from.get(taken) ?? null });
      from.delete(taken);
    }
    from.set(move.to, i < begin ? move.to : null);
    from.delete(move.from);
    if (move.promotion) promoted = { color: mover, role: move.promotion, plies: i + 1, square: move.to };
    else if (promoted?.square === move.from) promoted = { ...promoted, square: move.to };
    if (taken !== undefined || move.promotion) told = i + 1;
    pos.play(move);
    if (isQuiet(pos)) {
      const [l, w] = strikeOut(lost, won);
      points.push({ net: materialBalance(pos, side) - base, plies: told, lost: l, won: w, promoted });
    }
  });
  const last = points[points.length - 1];
  if (!last) return null;
  const sign = Math.sign(last.net);
  const enough = Math.abs(last.net) - (Math.abs(last.net) > PIECE ? 1 : 0);
  let k = points.length - 1;
  while (k > 0 && (points[k - 1] as Outcome).net * sign >= enough) k--;
  return points[k] as Outcome;
}

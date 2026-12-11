/**
 * Static exchange evaluation (SEE), done exactly: the exchange on a square is
 * searched over the real LEGAL captures of real positions (chessops), so pins,
 * a king that may not take back onto a defended square, en passant and
 * promotion are all counted as the rules of chess have them.
 *
 * The first capture is forced (it is the one being asked about); after it,
 * either side may stop taking. Values: pawn 1, knight 3, bishop 3, rook 5,
 * queen 9 (the king is never captured).
 */

import { attacks, pawnAttacks } from "chessops/attacks";
import type { Chess } from "chessops/chess";
import type { Color, NormalMove, Role, Square } from "chessops/types";
import { opposite, squareRank } from "chessops/util";

/** Material points by piece. */
export const PIECE_VALUE: Readonly<Record<Role, number>> = {
  pawn: 1,
  knight: 3,
  bishop: 3,
  rook: 5,
  queen: 9,
  king: 0,
};

const PROMOTIONS: readonly Role[] = ["queen", "rook", "bishop", "knight"];

/**
 * The same position with the other side to move (a "null move"): en passant
 * is cleared, as after any move. Null when the side to move is in check:
 * passing is then impossible, and the result would not be a legal position.
 */
export function nullMove(pos: Chess): Chess | null {
  if (pos.isCheck()) return null;
  const passed = pos.clone();
  passed.turn = opposite(pos.turn);
  passed.epSquare = undefined;
  return passed;
}

/** Material balance from `side`'s point of view. */
export function materialBalance(pos: Chess, side: Color): number {
  let balance = 0;
  for (const [, piece] of pos.board) balance += (piece.color === side ? 1 : -1) * PIECE_VALUE[piece.role];
  return balance;
}

/**
 * Every legal capture by the side to move of the piece standing on `square`:
 * moves onto it, and en passant when that piece is the pawn that just moved
 * two squares. A capture that promotes appears once for each piece it can
 * become.
 */
export function capturesOn(pos: Chess, square: Square): NormalMove[] {
  const target = pos.board.get(square);
  if (!target || target.color === pos.turn || target.role === "king") return [];
  const ctx = pos.ctx();
  const moves: NormalMove[] = [];
  // Only pieces that attack the square can take on it: a cheap filter before the legality check.
  const occupied = pos.board.occupied;
  for (const from of pos.board[pos.turn]) {
    const piece = pos.board.get(from);
    if (!piece || !attacks(piece, from, occupied).has(square)) continue;
    if (!pos.dests(from, ctx).has(square)) continue;
    if (piece.role === "pawn" && squareRank(square) === (pos.turn === "white" ? 7 : 0)) {
      for (const promotion of PROMOTIONS) moves.push({ from, to: square, promotion });
    } else {
      moves.push({ from, to: square });
    }
  }
  // En passant: the pawn on `square` is taken by moving to the square behind it.
  const ep = pos.epSquare;
  if (ep !== undefined && target.role === "pawn" && ep === square + (target.color === "white" ? -8 : 8)) {
    for (const from of pos.board.pieces(pos.turn, "pawn").intersect(pawnAttacks(target.color, ep))) {
      if (pos.dests(from, ctx).has(ep)) moves.push({ from, to: ep });
    }
  }
  return moves;
}

/** The value a capture wins at once: the piece taken, plus what a promotion adds. */
function immediateGain(pos: Chess, move: NormalMove): number {
  const taken = pos.board.get(move.to);
  // En passant lands on an empty square and takes a pawn.
  const takenValue = taken ? PIECE_VALUE[taken.role] : 1;
  const promoted = move.promotion ? PIECE_VALUE[move.promotion] - PIECE_VALUE.pawn : 0;
  return takenValue + promoted;
}

/**
 * What the side to move gains (material points, possibly negative) by the
 * capture `move` when both sides then take back on the capturing piece's
 * square for as long as it pays, each free to stop.
 */
export function seeCapture(pos: Chess, move: NormalMove): number {
  const gain = immediateGain(pos, move);
  const after = pos.clone();
  after.play(move);
  let reply = 0; // the opponent may stop
  for (const recapture of capturesOn(after, move.to)) {
    reply = Math.max(reply, seeCapture(after, recapture));
  }
  return gain - reply;
}

export interface SquareExchange {
  /** The best first capture (for the side to move). */
  move: NormalMove;
  /** What it wins, after the best exchange that follows. */
  gain: number;
  /** Whether the other side can take back on the square after that capture at all. */
  recapturable: boolean;
}

/**
 * The best the side to move can do by taking the piece on `square` (the first
 * capture is forced): the capture and its exchange value. Null when the piece
 * cannot be taken legally (or the square holds no opposing piece).
 */
export function seeSquare(pos: Chess, square: Square): SquareExchange | null {
  let best: SquareExchange | null = null;
  for (const move of capturesOn(pos, square)) {
    const gain = seeCapture(pos, move);
    if (best === null || gain > best.gain) {
      const after = pos.clone();
      after.play(move);
      best = { move, gain, recapturable: capturesOn(after, move.to).length > 0 };
    }
  }
  return best;
}

/**
 * Pieces of `color` (the king aside) that the other side can win material by
 * taking: the exchange on their square is worth more than 0 to the taker.
 * Asked in the position as if the other side were to move (a null move when
 * `color` is to move). Empty when `color` is to move and in check (no passing).
 */
export function enPrise(pos: Chess, color: Color): { square: Square; exchange: SquareExchange }[] {
  const taker = pos.turn === color ? nullMove(pos) : pos;
  if (!taker) return [];
  const found: { square: Square; exchange: SquareExchange }[] = [];
  for (const square of taker.board[color]) {
    if (taker.board.get(square)?.role === "king") continue;
    const exchange = seeSquare(taker, square);
    if (exchange && exchange.gain > 0) found.push({ square, exchange });
  }
  return found;
}

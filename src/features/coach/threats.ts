/**
 * What a side threatens: what it could do if it were its move now. In the
 * position with that side to move (a null move when it is the other side's
 * turn; never while the other side is in check, since passing is then
 * impossible), a threat is a checkmate in one or a capture that wins material
 * by exact exchange (SEE > 0).
 */
import type { Chess } from "chessops/chess";
import type { Color, NormalMove, Square } from "chessops/types";
import { makeUci, opposite } from "chessops/util";
import { nullMove, type SquareExchange, seeSquare } from "./see";

/** Every legal move of the side to move, written as chessops moves (promotions listed per piece). */
export function legalMoves(pos: Chess): NormalMove[] {
  const moves: NormalMove[] = [];
  const ctx = pos.ctx();
  const lastRank = pos.turn === "white" ? 7 : 0;
  for (const [from, dests] of pos.allDests(ctx)) {
    const isPawn = pos.board.get(from)?.role === "pawn";
    for (const to of dests) {
      if (isPawn && to >> 3 === lastRank) {
        for (const promotion of ["queen", "rook", "bishop", "knight"] as const) {
          moves.push({ from, to, promotion });
        }
      } else {
        moves.push({ from, to });
      }
    }
  }
  return moves;
}

/** The side to move's moves that checkmate at once. */
export function matesInOne(pos: Chess): NormalMove[] {
  return legalMoves(pos).filter((move) => {
    const after = pos.clone();
    after.play(move);
    return after.isCheckmate();
  });
}

export type Threat =
  | { kind: "mate"; move: NormalMove; uci: string }
  | {
      kind: "capture";
      move: NormalMove;
      uci: string;
      /** The square of the piece that would be won. */
      target: Square;
      exchange: SquareExchange;
    };

/**
 * The position with `side` to move: as it is when it is `side`'s turn,
 * otherwise after a null move. Null when the other side is to move and in
 * check (it cannot pass).
 */
export function withTurn(pos: Chess, side: Color): Chess | null {
  return pos.turn === side ? pos : nullMove(pos);
}

/**
 * `side`'s threats: its checkmates in one, then every capture that wins
 * material (exact SEE > 0), best first. Empty when it is the other side's
 * move and that side is in check.
 */
export function findThreats(pos: Chess, side: Color): Threat[] {
  const mover = withTurn(pos, side);
  if (!mover) return [];
  const threats: Threat[] = matesInOne(mover).map((move) => ({ kind: "mate", move, uci: makeUci(move) }));
  const captures: Extract<Threat, { kind: "capture" }>[] = [];
  for (const target of mover.board[opposite(side)]) {
    const exchange = seeSquare(mover, target);
    if (exchange && exchange.gain > 0) {
      captures.push({ kind: "capture", move: exchange.move, uci: makeUci(exchange.move), target, exchange });
    }
  }
  captures.sort((a, b) => b.exchange.gain - a.exchange.gain);
  return [...threats, ...captures];
}

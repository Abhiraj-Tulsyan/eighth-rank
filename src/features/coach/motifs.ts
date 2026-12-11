/**
 * Tactical patterns a move creates, decided by exact board facts (chessops
 * attacks and legal moves). The ideas are the common chess ones; the rules
 * here are this app's own. A pattern found here only says the shape is on the
 * board: the coach also asks the engine's line whether it wins material.
 *
 * Every function takes the position BEFORE the move and the move (a legal
 * chessops move, castling as king-takes-rook), made by the side to move.
 */
import { attacks, between, bishopAttacks, ray, rookAttacks } from "chessops/attacks";
import type { Chess } from "chessops/chess";
import { SquareSet } from "chessops/squareSet";
import type { Color, NormalMove, Piece, Role, Square } from "chessops/types";
import { opposite, squareFile, squareRank } from "chessops/util";
import { capturesOn, PIECE_VALUE, seeCapture, seeSquare } from "./see";
import { legalMoves, withTurn } from "./threats";

const SLIDERS: ReadonlySet<Role> = new Set(["bishop", "rook", "queen"]);

export type Motif =
  /** The moved piece attacks two or more pieces worth attacking at once. */
  | { kind: "fork"; forker: Square; targets: Square[] }
  /** A piece pinned to its king by `pinner` that cannot escape an attack, or cannot make a capture it had. */
  | { kind: "pin"; pinner: Square; pinned: Square }
  /** A long-range piece attacks `front`; behind it on the same line stands `behind`, worth less. */
  | { kind: "skewer"; attacker: Square; front: Square; behind: Square }
  /** Moving the piece to `moved` lets `slider` attack `target` (the king: a discovered check). */
  | { kind: "discovered"; slider: Square; target: Square; check: boolean; moved: Square }
  /** The piece on `square` is attacked and every move it has is as bad. */
  | { kind: "trapped"; square: Square };

/** Two pieces give check at once (always also a discovered check, so not a motif of its own). */
export interface DoubleCheck {
  kind: "doubleCheck";
  checkers: Square[];
}

function played(pos: Chess, move: NormalMove): Chess {
  const after = pos.clone();
  after.play(move);
  return after;
}

/** Pieces of `color` that defend `square` (attack it), the board otherwise as it is. */
function defenders(pos: Chess, square: Square, color: Color, occupied = pos.board.occupied): SquareSet {
  return pos.kingAttackers(square, color, occupied);
}

/**
 * Whether the piece on `square` is worth attacking with a piece of value
 * `attackerValue`: the king, a piece worth more than the attacker, or a
 * piece (not a pawn) that nothing defends.
 */
function worthAttacking(pos: Chess, square: Square, attackerValue: number): boolean {
  const piece = pos.board.get(square) as Piece; // only occupied squares are asked about
  if (piece.role === "king") return true;
  if (piece.role === "pawn") return false;
  if (PIECE_VALUE[piece.role] > attackerValue) return true;
  return defenders(pos, square, piece.color).isEmpty();
}

/** Higher value first, the king above all. */
function byValue(pos: Chess): (a: Square, b: Square) => number {
  const v = (s: Square) => {
    const role = pos.board.getRole(s) as Role; // only occupied squares are sorted
    return role === "king" ? 100 : PIECE_VALUE[role];
  };
  return (a, b) => v(b) - v(a);
}

/**
 * Fork: the moved piece attacks at least two of the opponent's pieces, each
 * the king, worth more than the forker, or undefended (pawns do not count),
 * and the forker itself cannot be taken with a gain (exact exchange).
 */
export function findFork(pos: Chess, move: NormalMove): Motif | null {
  const after = played(pos, move);
  const forker = after.board.get(move.to);
  if (!forker || forker.color !== pos.turn) return null; // castling lands elsewhere
  const them = opposite(pos.turn);
  const value = forker.role === "king" ? 100 : PIECE_VALUE[forker.role];
  const targets = [...attacks(forker, move.to, after.board.occupied).intersect(after.board[them])]
    .filter((sq) => worthAttacking(after, sq, value))
    .sort(byValue(after));
  if (targets.length < 2) return null;
  const answer = seeSquare(after, move.to);
  if (answer && answer.gain > 0) return null;
  return { kind: "fork", forker: move.to, targets };
}

/** Pieces of `color` pinned to their own king, each with the long-range piece pinning it. */
export function absolutePins(pos: Chess, color: Color): { pinned: Square; pinner: Square }[] {
  const king = pos.board.kingOf(color) as Square; // a legal position has both kings
  const enemy = pos.board[opposite(color)];
  const snipers = rookAttacks(king, SquareSet.empty())
    .intersect(pos.board.rooksAndQueens())
    .union(bishopAttacks(king, SquareSet.empty()).intersect(pos.board.bishopsAndQueens()))
    .intersect(enemy);
  const pins: { pinned: Square; pinner: Square }[] = [];
  for (const pinner of snipers) {
    const blockers = between(king, pinner).intersect(pos.board.occupied);
    const pinned = blockers.singleSquare();
    if (pinned !== undefined && pos.board[color].has(pinned)) pins.push({ pinned, pinner });
  }
  return pins;
}

/**
 * Pin: after the move, a piece of the opponent is pinned to its king (a new
 * pin), and the pin costs something: the pinned piece is attacked by another
 * piece, or is worth more than its pinner and cannot take it, or it attacks
 * a piece it may no longer take.
 */
export function findPin(pos: Chess, move: NormalMove): Motif | null {
  const after = played(pos, move);
  const us = pos.turn;
  const them = opposite(us);
  const old = new Set(absolutePins(pos, them).map((p) => `${p.pinned}-${p.pinner}`));
  const king = after.board.kingOf(them) as Square;
  // Legal moves need the pinned side to move: as it is after the move, or after a pass.
  const theirs = withTurn(after, them);
  for (const { pinned, pinner } of absolutePins(after, them)) {
    if (old.has(`${pinned}-${pinner}`)) continue;
    const piece = after.board.get(pinned) as Piece;
    const pinnerRole = after.board.getRole(pinner) as Role;
    const legal = theirs ? theirs.dests(pinned) : SquareSet.empty();
    const attackedByOther = defenders(after, pinned, us).without(pinner).nonEmpty();
    // Worth more than its pinner, and taking the pinner (along the line) is impossible or loses material.
    const stuck =
      PIECE_VALUE[piece.role] > PIECE_VALUE[pinnerRole] &&
      (!legal.has(pinner) || (theirs !== null && seeCapture(theirs, { from: pinned, to: pinner }) < 0));
    const line = ray(king, pinner);
    const lostCaptures = attacks(piece, pinned, after.board.occupied)
      .intersect(after.board[us])
      .diff(line)
      .diff(after.board.king);
    if (attackedByOther || stuck || lostCaptures.nonEmpty()) return { kind: "pin", pinner, pinned };
  }
  return null;
}

/** The first occupied square beyond `through`, going from `from` through it (they must be aligned). */
function beyond(pos: Chess, from: Square, through: Square): Square | undefined {
  const df = Math.sign(squareFile(through) - squareFile(from));
  const dr = Math.sign(squareRank(through) - squareRank(from));
  let file = squareFile(through) + df;
  let rank = squareRank(through) + dr;
  while (file >= 0 && file < 8 && rank >= 0 && rank < 8) {
    const square = rank * 8 + file;
    if (pos.board.occupied.has(square)) return square;
    file += df;
    rank += dr;
  }
  return undefined;
}

/**
 * Skewer: the moved long-range piece attacks an opponent's piece (the king,
 * or one worth more than the piece behind it), and right behind it on the
 * same line stands another of the opponent's pieces (not a pawn), undefended
 * or worth at least the attacker. The attacker cannot be taken with a gain.
 */
export function findSkewer(pos: Chess, move: NormalMove): Motif | null {
  const after = played(pos, move);
  const attacker = after.board.get(move.to);
  if (!attacker || attacker.color !== pos.turn || !SLIDERS.has(attacker.role)) return null;
  const them = opposite(pos.turn);
  const answer = seeSquare(after, move.to);
  if (answer && answer.gain > 0) return null;
  for (const front of attacks(attacker, move.to, after.board.occupied).intersect(after.board[them])) {
    const behind = beyond(after, move.to, front);
    if (behind === undefined || !after.board[them].has(behind)) continue;
    const frontRole = after.board.getRole(front) as Role;
    const behindRole = after.board.getRole(behind) as Role;
    if (behindRole === "pawn" || behindRole === "king") continue;
    const frontWorthMore = frontRole === "king" || PIECE_VALUE[frontRole] > PIECE_VALUE[behindRole];
    if (!frontWorthMore) continue;
    const unguarded = defenders(after, behind, them, after.board.occupied.without(front))
      .without(front)
      .isEmpty();
    if (unguarded || PIECE_VALUE[behindRole] >= PIECE_VALUE[attacker.role]) {
      return { kind: "skewer", attacker: move.to, front, behind };
    }
  }
  return null;
}

/**
 * Discovered attack: the moved piece stood between one of our long-range
 * pieces and an opponent's piece (the king, one worth more than that
 * long-range piece, or an undefended one; not a pawn), and leaves the line.
 */
export function findDiscovered(pos: Chess, move: NormalMove): Motif | null {
  const after = played(pos, move);
  const us = pos.turn;
  const them = opposite(us);
  const sliders = after.board[us].intersect(
    after.board.rooksAndQueens().union(after.board.bishopsAndQueens()),
  );
  const found: Motif[] = [];
  for (const slider of sliders.without(move.to)) {
    const piece = after.board.get(slider) as Piece;
    const reach = attacks(piece, slider, after.board.occupied).intersect(after.board[them]);
    for (const target of reach) {
      const line = between(slider, target);
      if (!line.has(move.from) || line.has(move.to)) continue;
      // The moved piece was the only thing in the way.
      if (!line.intersect(pos.board.occupied).equals(SquareSet.fromSquare(move.from))) continue;
      const role = after.board.getRole(target);
      if (role === "pawn" || !worthAttacking(after, target, PIECE_VALUE[piece.role])) continue;
      found.push({ kind: "discovered", slider, target, check: role === "king", moved: move.to });
    }
  }
  found.sort((a, b) =>
    a.kind === "discovered" && b.kind === "discovered" ? byValue(after)(a.target, b.target) : 0,
  );
  return found[0] ?? null;
}

/** Double check: the move gives check with two pieces at once. */
export function findDoubleCheck(pos: Chess, move: NormalMove): DoubleCheck | null {
  const after = played(pos, move);
  const checkers = [...after.ctx().checkers];
  return checkers.length === 2 ? { kind: "doubleCheck", checkers } : null;
}

/**
 * Trapped: the piece on `square` (not a pawn or king, and not pinned to its
 * king) can be won where it stands (exact exchange), and every legal move it
 * has lands where it can be won too, unless that move takes a piece worth at
 * least as much.
 */
export function isTrapped(pos: Chess, square: Square): boolean {
  const piece = pos.board.get(square);
  if (!piece || piece.role === "pawn" || piece.role === "king") return false;
  // A piece that may not move because of its king is pinned, not trapped.
  if (absolutePins(pos, piece.color).some((p) => p.pinned === square)) return false;
  const them = opposite(piece.color);
  const attackerView = withTurn(pos, them);
  if (!attackerView) return false;
  const here = seeSquare(attackerView, square);
  if (!here || here.gain <= 0) return false;
  const ownView = withTurn(pos, piece.color);
  if (!ownView) return false;
  for (const move of legalMoves(ownView)) {
    if (move.from !== square) continue;
    const taken = ownView.board.get(move.to);
    if (taken && taken.color === them && PIECE_VALUE[taken.role] >= PIECE_VALUE[piece.role]) return false;
    const after = played(ownView, move);
    const there = seeSquare(after, move.to);
    if (!there || there.gain <= 0) return false;
  }
  return true;
}

/**
 * Trapped after a move: one of the opponent's pieces that the moved piece
 * attacks is trapped (in the position after the move).
 */
export function findTrapped(pos: Chess, move: NormalMove): Motif | null {
  const after = played(pos, move);
  const mover = after.board.get(move.to);
  if (!mover || mover.color !== pos.turn) return null;
  const them = opposite(pos.turn);
  const attacked = attacks(mover, move.to, after.board.occupied).intersect(after.board[them]);
  for (const square of [...attacked].sort(byValue(after))) {
    if (isTrapped(after, square)) return { kind: "trapped", square };
  }
  return null;
}

/** Every pattern the move makes, most telling first. */
export function motifsOf(pos: Chess, move: NormalMove): Motif[] {
  return [findFork, findSkewer, findDiscovered, findPin, findTrapped]
    .map((find) => find(pos, move))
    .filter((m): m is Motif => m !== null);
}

/**
 * Whether checkmate in `pos` (the side to move is mated) is a back-rank mate:
 * the king on its first rank, given by a rook or queen along that rank.
 */
export function isBackRankMate(pos: Chess): boolean {
  if (!pos.isCheckmate()) return false;
  const king = pos.board.kingOf(pos.turn) as Square;
  const backRank = pos.turn === "white" ? 0 : 7;
  if (squareRank(king) !== backRank) return false;
  return [...pos.ctx().checkers].some((sq) => {
    const role = pos.board.getRole(sq);
    return (role === "rook" || role === "queen") && squareRank(sq) === backRank;
  });
}

/**
 * The squares the side to move could take back on `square` with, each
 * followed by a back-rank mate for the other side: recaptures the back rank
 * forbids. Only meaningful when the side to move has a recapture at all.
 */
export function recapturesAllowingBackRankMate(pos: Chess, square: Square): NormalMove[] {
  return capturesOn(pos, square).filter((recapture) => {
    const after = played(pos, recapture);
    return legalMoves(after).some((reply) => isBackRankMate(played(after, reply)));
  });
}

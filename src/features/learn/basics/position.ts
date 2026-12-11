/**
 * The boards of the Basics lessons and what may be played on them, on chessops.
 *
 * A lesson board is one of two kinds:
 * - a game position (both kings on the board): every rule of chess applies,
 *   exactly as chessops plays it (FIDE Laws, Art. 3);
 * - a practice board (no king, or only the learner's): the pieces move by
 *   the same chessops rules (Art. 3.1–3.8), but there is no game, so the
 *   other side never moves. The piece lessons use these, as lessons usually
 *   do: one piece and its targets, nothing else to look at.
 *
 * When a move is not allowed, `whyIllegal` says which rule forbids it (with
 * its article) and which squares cause it, so the lesson can explain instead
 * of just putting the piece back.
 */
import { attacks, between, ray } from "chessops/attacks";
import { Castles, Chess, castlingSide, normalizeMove } from "chessops/chess";
import { makeFen, parseFen } from "chessops/fen";
import { makeSanAndPlay } from "chessops/san";
import { SquareSet } from "chessops/squareSet";
import type { CastlingSide, Color, NormalMove, Piece, Role, Square, SquareName } from "chessops/types";
import { makeSquare, opposite, parseSquare, squareFile, squareRank } from "chessops/util";
import { standardUci } from "@/features/game/game";

export class LessonFenError extends Error {
  override name = "LessonFenError";
}

/** A board's position: chessops's, for a game position or a practice board. */
export function lessonPosition(fen: string): Chess {
  const setup = parseFen(fen.trim());
  if (setup.isErr) throw new LessonFenError(`invalid FEN: ${fen}`);
  const s = setup.value;
  const kings = (color: Color) => s.board.pieces(color, "king").size();
  if (kings("white") === 1 && kings("black") === 1) {
    const pos = Chess.fromSetup(s);
    if (pos.isErr) throw new LessonFenError(`impossible position (${pos.error.message}): ${fen}`);
    return pos.value;
  }
  // A practice board: at most the learner's own king, no pawn on a back rank.
  if (kings(opposite(s.turn)) > 0 || kings(s.turn) > 1) {
    throw new LessonFenError(`a practice board may only have the learner's king: ${fen}`);
  }
  if (SquareSet.backranks().intersects(s.board.pawn)) {
    throw new LessonFenError(`a pawn on a back rank: ${fen}`);
  }
  const pos = Chess.default();
  pos.board = s.board.clone();
  pos.turn = s.turn;
  pos.castles = Castles.empty();
  pos.epSquare = undefined;
  pos.halfmoves = 0;
  pos.fullmoves = 1;
  return pos;
}

/** Both kings are on the board: a game position, where check and mate exist. */
export function isGamePosition(pos: Chess): boolean {
  return pos.board.king.size() === 2;
}

export function fenOf(pos: Chess): string {
  return makeFen(pos.toSetup());
}

export const ROLE_NAME: Record<Role, string> = {
  pawn: "pawn",
  knight: "knight",
  bishop: "bishop",
  rook: "rook",
  queen: "queen",
  king: "king",
};

const sq = (s: Square): SquareName => makeSquare(s);

/** "the knight on e6" */
export function pieceOn(pos: Chess, square: Square): string {
  const piece = pos.board.get(square);
  return piece ? `the ${ROLE_NAME[piece.role]} on ${sq(square)}` : sq(square);
}

/** a1 is dark, h1 light (FIDE Art. 2.1). */
export function squareColour(square: Square): "light" | "dark" {
  return (squareFile(square) + squareRank(square)) % 2 === 0 ? "dark" : "light";
}

/** The move from→to (castling as chessops writes it: the king onto its rook, when it may castle). */
export function moveFor(pos: Chess, from: SquareName, to: SquareName, promotion?: Role): NormalMove {
  const move: NormalMove = { from: parseSquare(from), to: parseSquare(to) };
  if (promotion) move.promotion = promotion;
  return normalizeMove(pos, move) as NormalMove;
}

/** The move in UCI, castling as the king's two-square move (e1g1), as lessons write it. */
export function uciOf(pos: Chess, move: NormalMove): string {
  return standardUci(pos, move);
}

/** The move in SAN ("Rxd5", "O-O", "e8=N+"), as played from `pos`. */
export function sanOf(pos: Chess, move: NormalMove): string {
  return makeSanAndPlay(pos.clone(), move);
}

/** True if from→to is a pawn reaching its last rank by a legal move: the piece must be chosen. */
export function isPromotion(pos: Chess, from: SquareName, to: SquareName): boolean {
  const f = parseSquare(from);
  const t = parseSquare(to);
  if (f === undefined || t === undefined) return false;
  const piece = pos.board.get(f);
  if (piece?.role !== "pawn" || piece.color !== pos.turn) return false;
  if (squareRank(t) !== (piece.color === "white" ? 7 : 0)) return false;
  return pos.isLegal({ from: f, to: t, promotion: "queen" });
}

/**
 * The position after a legal move. On a practice board it is the learner's
 * move again afterwards (the other side does not play).
 */
export function afterMove(pos: Chess, move: NormalMove): Chess {
  const next = pos.clone();
  next.play(move);
  if (!isGamePosition(pos)) {
    next.turn = pos.turn;
    next.epSquare = undefined;
  }
  return next;
}

/** The pieces of `by` that attack `square` (FIDE Art. 3.1.2, 3.1.3: pins do not matter), on `occupied`. */
export function attackersOf(pos: Chess, square: Square, by: Color, occupied = pos.board.occupied): Square[] {
  return [...pos.kingAttackers(square, by, occupied)];
}

/**
 * Where the piece on `from` could go by how it moves, before asking whether
 * its own king would be left in check (as chessops does it, Art. 3.1–3.7).
 */
export function pseudoDests(pos: Chess, from: Square): SquareSet {
  const piece = pos.board.get(from);
  if (!piece) return SquareSet.empty();
  let dests: SquareSet;
  if (piece.role === "pawn") {
    const forward = piece.color === "white" ? 8 : -8;
    dests = attacks(piece, from, pos.board.occupied).intersect(pos.board[opposite(piece.color)]);
    if (pos.epSquare !== undefined && attacks(piece, from, pos.board.occupied).has(pos.epSquare)) {
      dests = dests.with(pos.epSquare);
    }
    const one = from + forward;
    if (one >= 0 && one < 64 && !pos.board.occupied.has(one)) {
      dests = dests.with(one);
      const start = piece.color === "white" ? 1 : 6;
      const two = one + forward;
      if (squareRank(from) === start && !pos.board.occupied.has(two)) dests = dests.with(two);
    }
  } else {
    dests = attacks(piece, from, pos.board.occupied);
  }
  return dests.diff(pos.board[piece.color]);
}

/** Why a move is not allowed: the rule in one sentence, and what on the board causes it. */
export interface Explanation {
  text: string;
  /** Squares that cause it (a piece in the way, an attacker), to be pointed at. */
  cause: SquareName[];
  /** Arrows from an attacker to what it attacks. */
  arrows: [SquareName, SquareName][];
}

const explain = (text: string, cause: Square[] = [], arrows: [Square, Square][] = []): Explanation => ({
  text,
  cause: cause.map(sq),
  arrows: arrows.map(([a, b]) => [sq(a), sq(b)]),
});

/** The square of the first piece between `from` and `to`, seen from `from`. */
function firstBlocker(pos: Chess, from: Square, to: Square): Square | undefined {
  const inWay = between(from, to).intersect(pos.board.occupied);
  let best: Square | undefined;
  let bestDistance = 99;
  for (const s of inWay) {
    const d = Math.max(
      Math.abs(squareFile(s) - squareFile(from)),
      Math.abs(squareRank(s) - squareRank(from)),
    );
    if (d < bestDistance) {
      best = s;
      bestDistance = d;
    }
  }
  return best;
}

/** The king's castling move: from its starting square two files along its rank, or onto its own rook. */
export function castlingAttempt(pos: Chess, move: NormalMove): CastlingSide | undefined {
  const piece = pos.board.get(move.from);
  if (piece?.role !== "king") return undefined;
  const home = piece.color === "white" ? 4 : 60; // e1, e8
  if (move.from !== home || squareRank(move.to) !== squareRank(move.from)) return undefined;
  const target = pos.board.get(move.to);
  const ontoRook = target?.color === piece.color && target.role === "rook";
  if (Math.abs(move.to - move.from) !== 2 && !ontoRook) return undefined;
  return castlingSide(pos, move);
}

function whyNoCastling(pos: Chess, side: CastlingSide): Explanation {
  const color = pos.turn;
  const them = opposite(color);
  const king = color === "white" ? 4 : 60;
  const rook = pos.castles.rook[color][side];
  const sideName = side === "h" ? "king's side" : "queen's side";
  if (rook === undefined) {
    return explain(
      `Castling on the ${sideName} is no longer allowed: the king or that rook has already moved ` +
        `in this game, and the right to castle is then lost for good (3.8.2.1).`,
    );
  }
  const checkers = attackersOf(pos, king, them);
  if (checkers.length > 0) {
    const by = checkers[0] as Square;
    return explain(
      `You may not castle while your king is in check (3.8.2.2): ${pieceOn(pos, by)} attacks it.`,
      [by],
      [[by, king]],
    );
  }
  const inWay = pos.castles.path[color][side].intersect(pos.board.occupied).without(king).without(rook);
  const blocker = inWay.first();
  if (blocker !== undefined) {
    return explain(
      `${capitalise(pieceOn(pos, blocker))} stands between the king and the rook: ` +
        `castling needs every square between them empty (3.8.2.2).`,
      [blocker],
    );
  }
  const step = side === "h" ? 1 : -1;
  const occupied = pos.board.occupied.without(king);
  for (const [square, verb] of [
    [king + step, "pass over"],
    [king + 2 * step, "land on"],
  ] as const) {
    const by = attackersOf(pos, square, them, occupied)[0];
    if (by !== undefined) {
      return explain(
        `The king would ${verb} ${sq(square)}, which ${pieceOn(pos, by)} attacks: the king may not ` +
          `castle through or into an attacked square (3.8.2.2).`,
        [by],
        [[by, square]],
      );
    }
  }
  return explain("Castling is not possible here (3.8.2).");
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Why a piece cannot get from `from` to `to` by its own way of moving (Art. 3.2–3.8). */
function whyNotItsMove(pos: Chess, piece: Piece, from: Square, to: Square): Explanation {
  const df = squareFile(to) - squareFile(from);
  const dr = squareRank(to) - squareRank(from);
  const straight = df === 0 || dr === 0;
  const diagonal = Math.abs(df) === Math.abs(dr);
  const blocked = (rule: string, article: string) => {
    const b = firstBlocker(pos, from, to);
    return b === undefined
      ? explain(`${rule} (${article}).`)
      : explain(
          `A ${ROLE_NAME[piece.role]} cannot jump over pieces: ${pieceOn(pos, b)} is in the way (3.5).`,
          [b],
        );
  };
  switch (piece.role) {
    case "rook":
      return straight
        ? blocked("A rook moves along its file or its rank", "3.3")
        : explain("A rook moves only along its file or its rank, never diagonally (3.3).");
    case "bishop":
      if (diagonal) return blocked("A bishop moves along its diagonals", "3.2");
      if (squareColour(from) !== squareColour(to)) {
        return explain(
          `A bishop moves only along diagonals, so it never leaves its colour: this one stays on ` +
            `${squareColour(from)} squares, and ${sq(to)} is ${squareColour(to)} (3.2).`,
        );
      }
      return explain("A bishop moves only along diagonals (3.2).");
    case "queen":
      return straight || diagonal
        ? blocked("A queen moves along its file, rank and diagonals", "3.4")
        : explain("A queen moves only along files, ranks and diagonals, never in an L like a knight (3.4).");
    case "knight":
      return explain(
        "A knight moves in an L: two squares along a file or rank, then one square to the side (3.6).",
      );
    case "king":
      return explain("A king moves one square in any direction (3.8.1); only castling moves it two.");
    case "pawn": {
      const forward = piece.color === "white" ? dr : -dr;
      if (forward <= 0) return explain("A pawn only ever moves forward, never back or sideways (3.7.1).");
      const target = pos.board.get(to);
      if (df === 0 && forward === 1 && target) {
        return explain(
          `A pawn cannot capture straight ahead: ${pieceOn(pos, to)} blocks it. A pawn captures ` +
            `diagonally (3.7.1, 3.7.3).`,
          [to],
        );
      }
      if (df === 0 && forward === 2) {
        const start = piece.color === "white" ? 1 : 6;
        if (squareRank(from) !== start) {
          return explain(
            "Only on its first move, from its starting square, may a pawn advance two squares (3.7.2).",
          );
        }
        const inWay = [from + (to - from) / 2, to].find((s) => pos.board.occupied.has(s));
        if (inWay !== undefined) {
          return explain(
            `For the two-square move both squares in front must be empty, and ${pieceOn(pos, inWay)} ` +
              `is in the way (3.7.2).`,
            [inWay],
          );
        }
      }
      if (Math.abs(df) === 1 && forward === 1 && !target) {
        const passed = squareFile(to) + 8 * squareRank(from);
        const other = pos.board.get(passed);
        if (other?.role === "pawn" && other.color !== piece.color) {
          return explain(
            `En passant is only allowed on the very next move after that pawn's two-square advance ` +
              `(3.7.3.1, 3.7.3.2).`,
            [passed],
          );
        }
        return explain("A pawn moves diagonally only to capture an opponent's piece (3.7.3).");
      }
      return explain(
        "A pawn moves one square straight forward (two from its starting square) and captures one " +
          "square diagonally forward (3.7.1–3.7.3).",
      );
    }
  }
}

/**
 * Why `move` is not allowed in `pos` (call it for moves that are not legal):
 * the rule it breaks, with its article of the FIDE Laws, and its cause.
 */
export function whyIllegal(pos: Chess, move: NormalMove): Explanation {
  const piece = pos.board.get(move.from);
  if (!piece || piece.color !== pos.turn) return explain("Move one of your own pieces.");
  const side = castlingAttempt(pos, move);
  if (side) return whyNoCastling(pos, side);
  const target = pos.board.get(move.to);
  if (target && target.color === piece.color) {
    return explain("A piece may not move onto a square taken by a piece of its own colour (3.1).", [move.to]);
  }
  if (!pseudoDests(pos, move.from).has(move.to)) return whyNotItsMove(pos, piece, move.from, move.to);

  // It moves that way, but its own king would be in check (Art. 3.9).
  const them = opposite(pos.turn);
  const king = pos.board.kingOf(pos.turn);
  if (king === undefined) return explain("That move is not allowed (3.10.2).");
  if (piece.role === "king") {
    const occupied = pos.board.occupied.without(move.from);
    const by = attackersOf(pos, move.to, them, occupied);
    const first = by[0];
    if (first !== undefined) {
      const attacker = pos.board.get(first);
      const pinned = attacker && attacker.role !== "king" && isPinned(pos, first);
      const adjacentKing = attacker?.role === "king";
      return explain(
        adjacentKing
          ? `The king cannot go to ${sq(move.to)}: it would stand next to the other king, which attacks ` +
              `that square. A king may never move into check (3.8.1, 3.9.2).`
          : `The king cannot go to ${sq(move.to)}: ${pieceOn(pos, first)} attacks it, and a king may never ` +
              `move into check (3.9.2).` +
              (pinned
                ? ` That piece is pinned to its own king, but it still gives check: an attack counts even ` +
                  `from a piece that cannot move (3.9.1).`
                : ""),
        by,
        by.map((a) => [a, move.to] as [Square, Square]),
      );
    }
  }
  const pinner = pinnerOf(pos, move.from);
  if (pinner !== undefined && !ray(king, move.from).has(move.to)) {
    return explain(
      `${capitalise(pieceOn(pos, move.from))} is pinned: moving it would expose your king on ${sq(king)} ` +
        `to ${pieceOn(pos, pinner)} (3.9.2).`,
      [pinner],
      [[pinner, king]],
    );
  }
  const checkers = attackersOf(pos, king, them);
  if (checkers.length > 1) {
    return explain(
      `Two pieces give check at once, so only a king move can help: no single move can block or capture ` +
        `both (3.9.2).`,
      checkers,
      checkers.map((c) => [c, king] as [Square, Square]),
    );
  }
  const checker = checkers[0];
  if (checker !== undefined) {
    return explain(
      `Your king is in check from ${pieceOn(pos, checker)}, and this move leaves it in check: a move must ` +
        `end the check (3.9.2).`,
      [checker],
      [[checker, king]],
    );
  }
  return explain("That move would leave your king in check (3.9.2).");
}

/** The opponent's long-range piece that pins the piece on `square` to its own king, if one does. */
export function pinnerOf(pos: Chess, square: Square): Square | undefined {
  const piece = pos.board.get(square);
  if (!piece) return undefined;
  const king = pos.board.kingOf(piece.color);
  if (king === undefined) return undefined;
  const line = ray(king, square);
  if (line.isEmpty()) return undefined;
  const occupied = pos.board.occupied.without(square);
  for (const by of attackersOf(pos, king, opposite(piece.color), occupied)) {
    if (line.has(by) && between(king, by).has(square)) return by;
  }
  return undefined;
}

export function isPinned(pos: Chess, square: Square): boolean {
  return pinnerOf(pos, square) !== undefined;
}

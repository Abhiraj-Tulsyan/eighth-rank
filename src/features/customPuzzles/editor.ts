/**
 * Setting up a puzzle's position (Puzzles → Made by you → Create a puzzle):
 * pieces put on and taken off the board, the side to play, castling and en
 * passant, and what is wrong with the position in plain words. Pure: the
 * store keeps an `EditorSetup` and the page draws it.
 *
 * The rules come from the FIDE Laws of Chess:
 * - each side has exactly one king, and the kings never stand side by side
 *   (3.8, 3.9: a king may not move into check, nor be left in it);
 * - a pawn never stands on its first rank (it only moves forward from its
 *   second) nor on its last (it is promoted there at once, 3.7.5);
 * - a side has at most 8 pawns, and each piece beyond its starting set
 *   (1 queen, 2 rooks, 2 bishops, 2 knights) was a pawn once (3.7.5.1);
 * - the side not to play is never in check (3.9.2: the last move would have
 *   left that king in check);
 * - castling needs the king and the rook on their first squares, never moved
 *   (3.8.2.1); en passant only right after a pawn's two-square move, by a pawn
 *   beside it (3.7.3.1).
 * Positions that are already over (checkmate, stalemate, too little material
 * to mate: 5.1.1, 5.2.1, 5.2.2) have no move to find and are refused too.
 */

import { kingAttacks, ray } from "chessops/attacks";
import { Chess } from "chessops/chess";
import { INITIAL_FEN, makeFen, parseFen } from "chessops/fen";
import { emptySetup } from "chessops/setup";
import { SquareSet } from "chessops/squareSet";
import { makeSquare, parseSquare } from "chessops/util";
import { type Color, positionFromFen, type Role, type SquareName } from "@/features/game/game";
import {
  boardOf,
  type PieceCode,
  type Placement,
  pieceOf,
  placementFromFen,
} from "@/features/learn/vision/positionMemory";

export type { PieceCode, Placement };

/** A castling right, as FEN writes it: K and Q for White's king side and queen side, k and q for Black's. */
export type CastlingRight = "K" | "Q" | "k" | "q";

export const CASTLING_RIGHTS: readonly CastlingRight[] = ["K", "Q", "k", "q"];

/** Where the king and the rook of each castling stand before it (FIDE 3.8.2.1: neither has moved). */
export const CASTLING_SQUARES: Record<CastlingRight, { color: Color; king: SquareName; rook: SquareName }> = {
  K: { color: "white", king: "e1", rook: "h1" },
  Q: { color: "white", king: "e1", rook: "a1" },
  k: { color: "black", king: "e8", rook: "h8" },
  q: { color: "black", king: "e8", rook: "a8" },
};

export interface EditorSetup {
  placement: Placement;
  /** The side to play: the puzzle's solver. */
  turn: Color;
  /**
   * Castling left allowed by the person. It counts only while the king and
   * the rook stand on their first squares (see `castlingOptions`). True by
   * default, as in composed problems: castling is allowed unless it is shown
   * not to be.
   */
  castling: Readonly<Record<CastlingRight, boolean>>;
  /** The square the last move's pawn passed over (en passant), when chosen. */
  epSquare: SquareName | null;
  /** Kept from a loaded position (FEN), so its move number stays. */
  halfmoves: number;
  fullmoves: number;
}

const ALL_CASTLING: Record<CastlingRight, boolean> = { K: true, Q: true, k: true, q: true };

/** An empty board, White to play. */
export const EMPTY_SETUP: EditorSetup = {
  placement: {},
  turn: "white",
  castling: ALL_CASTLING,
  epSquare: null,
  halfmoves: 0,
  fullmoves: 1,
};

/** A FEN that could not be read, with the reason in plain words. */
export class FenReadError extends Error {
  override name = "FenReadError";
}

const FEN_PARTS: Record<string, string> = {
  ERR_BOARD: "the pieces (its first part) cannot be read",
  ERR_TURN: "the side to play must be w or b",
  ERR_CASTLING: "the castling part cannot be read",
  ERR_EP_SQUARE: "the en passant square cannot be read",
  ERR_HALFMOVES: "the move counts cannot be read",
  ERR_FULLMOVES: "the move counts cannot be read",
};

/**
 * The editor's setup for a FEN, as written: the position may still be wrong
 * (the problems then say what to fix). Throws FenReadError when the text is
 * not a FEN at all.
 */
export function setupFromFen(text: string): EditorSetup {
  const fen = text.trim();
  if (!fen) throw new FenReadError("Paste a FEN first.");
  const parsed = parseFen(fen);
  if (parsed.isErr) {
    const why = FEN_PARTS[parsed.error.message];
    throw new FenReadError(why ? `That FEN cannot be read: ${why}.` : "That is not a FEN.");
  }
  const s = parsed.value;
  if ([...s.board.promoted].length > 0 || s.pockets)
    throw new FenReadError("That is not a FEN for standard chess.");
  const castling = Object.fromEntries(
    CASTLING_RIGHTS.map((right) => [
      right,
      s.castlingRights.has(parseSquare(CASTLING_SQUARES[right].rook) as number),
    ]),
  ) as Record<CastlingRight, boolean>;
  return {
    placement: placementFromFen(fen),
    turn: s.turn,
    castling,
    epSquare: s.epSquare === undefined ? null : (makeSquare(s.epSquare) as SquareName),
    halfmoves: s.halfmoves,
    fullmoves: s.fullmoves,
  };
}

/** The starting position, every castling allowed. */
export function startingSetup(): EditorSetup {
  return setupFromFen(INITIAL_FEN);
}

/** A board with no pieces on it; the side to play stays. */
export function cleared(setup: EditorSetup): EditorSetup {
  return { ...EMPTY_SETUP, turn: setup.turn };
}

/** The setup with these pieces (an en passant square that no longer fits is dropped). */
export function withPlacement(setup: EditorSetup, placement: Placement): EditorSetup {
  const next = { ...setup, placement };
  return epOptions(next).some((o) => o.square === next.epSquare) ? next : { ...next, epSquare: null };
}

/** `code` put on `square` (whatever stood there goes). */
export function putPiece(placement: Placement, square: SquareName, code: PieceCode): Placement {
  return { ...placement, [square]: code };
}

export function removePiece(placement: Placement, square: SquareName): Placement {
  const next: Partial<Record<SquareName, PieceCode>> = { ...placement };
  delete next[square];
  return next;
}

/**
 * A click on a square with a piece picked from the palette: the piece goes
 * there; clicked again (the same piece already there), it comes off.
 */
export function clickWithPiece(placement: Placement, square: SquareName, code: PieceCode): Placement {
  return placement[square] === code ? removePiece(placement, square) : putPiece(placement, square, code);
}

/** The other side plays now: an en passant square belongs to one side's turn only, so it goes. */
export function withTurn(setup: EditorSetup, turn: Color): EditorSetup {
  return turn === setup.turn ? setup : { ...setup, turn, epSquare: null };
}

export function withCastling(setup: EditorSetup, right: CastlingRight, allowed: boolean): EditorSetup {
  return { ...setup, castling: { ...setup.castling, [right]: allowed } };
}

/** En passant on `square` now (null: none). Only a square from `epOptions` counts. */
export function withEpSquare(setup: EditorSetup, square: SquareName | null): EditorSetup {
  return { ...setup, epSquare: square };
}

/** The king and the rook of this castling stand on their first squares. */
export function castlingPossible(placement: Placement, right: CastlingRight): boolean {
  const { color, king, rook } = CASTLING_SQUARES[right];
  const k = color === "white" ? "K" : "k";
  const r = color === "white" ? "R" : "r";
  return placement[king] === k && placement[rook] === r;
}

/** The castlings the pieces still allow (each can be switched off). */
export function castlingOptions(placement: Placement): CastlingRight[] {
  return CASTLING_RIGHTS.filter((right) => castlingPossible(placement, right));
}

/** Castling allowed in the position: left on by the person, and possible with the pieces. */
function castlingRights(setup: EditorSetup): SquareSet {
  let rights = SquareSet.empty();
  for (const right of castlingOptions(setup.placement)) {
    if (setup.castling[right]) rights = rights.with(parseSquare(CASTLING_SQUARES[right].rook) as number);
  }
  return rights;
}

function chessopsSetup(setup: EditorSetup, epSquare: SquareName | null) {
  const s = emptySetup();
  s.board = boardOf(setup.placement);
  s.turn = setup.turn;
  s.castlingRights = castlingRights(setup);
  s.epSquare = epSquare === null ? undefined : parseSquare(epSquare);
  // A pawn has just moved when en passant is possible: the fifty-move count starts again (9.3).
  s.halfmoves = epSquare === null ? setup.halfmoves : 0;
  s.fullmoves = Math.max(1, setup.fullmoves);
  return s;
}

/** An en passant capture the side to play could make now, if the opponent's pawn has just moved two squares. */
export interface EpOption {
  /** The square passed over (the FEN's en passant square), e.g. "d6". */
  square: SquareName;
  /** The pawn's two-square move: "d7" → "d5". */
  from: SquareName;
  to: SquareName;
}

/**
 * Where an en passant capture would be legal now (FIDE 3.7.3.1): an
 * opponent's pawn that may have just moved two squares (the two squares it
 * crossed are empty), with one of the side to play's pawns beside it able to
 * take it. None while the position is not legal or the side to play is in
 * check.
 */
export function epOptions(setup: EditorSetup): EpOption[] {
  // Not while the side to play is in check: whether the two-square move could have given that
  // check is a puzzle of its own, and such positions are too rare to be worth it.
  const plain = Chess.fromSetup(chessopsSetup(setup, null));
  if (plain.isErr || plain.value.isCheck()) return [];
  const white = setup.turn === "white";
  const theirs: PieceCode = white ? "p" : "P";
  const ours: PieceCode = white ? "P" : "p";
  const [startRank, passedRank, landRank] = white ? [7, 6, 5] : [2, 3, 4];
  const options: EpOption[] = [];
  for (const file of "abcdefgh") {
    const to = `${file}${landRank}` as SquareName;
    const passed = `${file}${passedRank}` as SquareName;
    const from = `${file}${startRank}` as SquareName;
    if (setup.placement[to] !== theirs || setup.placement[passed] || setup.placement[from]) continue;
    const beside = [-1, 1].map((d) => String.fromCharCode(file.charCodeAt(0) + d));
    if (!beside.some((f) => setup.placement[`${f}${landRank}` as SquareName] === ours)) continue;
    // chessops writes the square into a FEN only when the capture is legal (no pin, no check left).
    const pos = Chess.fromSetup(chessopsSetup(setup, passed));
    if (pos.isErr || pos.value.toSetup().epSquare !== parseSquare(passed)) continue;
    options.push({ square: passed, from, to });
  }
  return options;
}

/** The position as a FEN: castling and en passant only where they apply. */
export function editorFen(setup: EditorSetup): string {
  const ep = epOptions(setup).some((o) => o.square === setup.epSquare) ? setup.epSquare : null;
  return makeFen(chessopsSetup(setup, ep));
}

const SIDE: Record<Color, string> = { white: "White", black: "Black" };
const SLIDERS = new Set<Role>(["queen", "rook", "bishop"]);

/** A dark square (a1, c1, …) or a light one (b1, d1, …). */
const darkSquare = (square: SquareName) => ((square.charCodeAt(0) - 97 + Number(square[1]) - 1) & 1) === 0;

function squaresOf(placement: Placement, code: PieceCode): SquareName[] {
  return (Object.entries(placement) as [SquareName, PieceCode][])
    .filter(([, c]) => c === code)
    .map(([square]) => square)
    .sort();
}

/** "e8", "a1 and e8", "a1, c8 and e8". */
function listSquares(squares: readonly string[]): string {
  if (squares.length <= 1) return squares.join("");
  return `${squares.slice(0, -1).join(", ")} and ${squares.at(-1)}`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What the pieces alone break: kings, pawns on the end ranks, too many pawns or pieces. */
function pieceProblems(placement: Placement): string[] {
  const problems: string[] = [];
  for (const color of ["white", "black"] as const) {
    const kings = squaresOf(placement, color === "white" ? "K" : "k").length;
    if (kings === 0) problems.push(`Put a ${color} king on the board.`);
    if (kings > 1) problems.push(`${SIDE[color]} has ${kings} kings: each side has exactly one.`);
  }
  const backRank = (Object.entries(placement) as [SquareName, PieceCode][])
    .filter(([square, code]) => pieceOf(code).role === "pawn" && (square[1] === "1" || square[1] === "8"))
    .map(([square]) => square)
    .sort();
  if (backRank.length > 0) {
    problems.push(
      `Pawns never stand on the first or the last rank: move the ${backRank.length === 1 ? "pawn" : "pawns"} on ${listSquares(backRank)}.`,
    );
  }
  for (const color of ["white", "black"] as const) {
    const own = (Object.entries(placement) as [SquareName, PieceCode][]).filter(
      ([, code]) => pieceOf(code).color === color,
    );
    const count = (role: Role, where: (square: SquareName) => boolean = () => true) =>
      own.filter(([square, code]) => pieceOf(code).role === role && where(square)).length;
    const pawns = count("pawn");
    if (pawns > 8) {
      problems.push(`${SIDE[color]} has ${pawns} pawns: a side has at most 8.`);
      continue;
    }
    // The starting set: 1 queen, 2 rooks, 2 knights, and a bishop on each colour of square.
    const extra =
      Math.max(0, count("queen") - 1) +
      Math.max(0, count("rook") - 2) +
      Math.max(0, count("knight") - 2) +
      Math.max(0, count("bishop", darkSquare) - 1) +
      Math.max(0, count("bishop", (sq) => !darkSquare(sq)) - 1);
    if (extra > 8 - pawns) {
      problems.push(
        `${SIDE[color]} has ${plural(extra, "piece")} more than at the start (1 queen, 2 rooks, 2 knights, a bishop on each colour of square) but only ${plural(8 - pawns, "pawn")} missing: each extra piece must be a pawn that was promoted.`,
      );
    }
  }
  return problems;
}

/** The pieces giving check to `color`'s king. */
function checkers(pos: Chess, color: Color): number[] {
  const king = pos.board.kingOf(color);
  return king === undefined
    ? []
    : [...pos.kingAttackers(king, color === "white" ? "black" : "white", pos.board.occupied)];
}

/**
 * What is wrong with the position, in plain words; empty when it is a legal
 * position with a move to find.
 */
export function problems(setup: EditorSetup): string[] {
  const found = pieceProblems(setup.placement);
  if (found.length > 0) return found;
  const board = boardOf(setup.placement);
  const whiteKing = board.kingOf("white") as number;
  const blackKing = board.kingOf("black") as number;
  if (kingAttacks(whiteKing).has(blackKing)) return ["The kings cannot stand next to each other."];

  const pos = Chess.fromSetup(chessopsSetup(setup, null));
  if (pos.isErr) {
    const other = setup.turn === "white" ? "black" : "white";
    if (pos.error.message === "ERR_OPPOSITE_CHECK") {
      return [
        `${SIDE[other]}'s king is in check, but it is ${SIDE[setup.turn]}'s turn: the side not to play is never in check. Change the side to play, or move a piece.`,
      ];
    }
    return ["This position cannot happen in a game."];
  }
  const giving = checkers(pos.value, setup.turn);
  const side = SIDE[setup.turn];
  if (giving.length > 2) {
    return [`${side}'s king is in check from ${giving.length} pieces at once: no move can give that.`];
  }
  // A double check is a discovered one: one of the two pieces is a long-range one, and the
  // two never stand on one line with the king (the piece that moved would have blocked the other).
  const [a, b] = giving;
  const king = pos.value.board.kingOf(setup.turn) as number;
  if (
    a !== undefined &&
    b !== undefined &&
    (!giving.some((sq) => SLIDERS.has(pos.value.board.getRole(sq) as Role)) || ray(a, b).has(king))
  ) {
    return [`${side}'s king is in check from two pieces that no single move could both have given.`];
  }
  let real: Chess;
  try {
    real = positionFromFen(editorFen(setup));
  } catch {
    return ["This position cannot happen in a game."];
  }
  if (real.isCheckmate()) return ["This is already checkmate: there is no move left to find."];
  if (real.isStalemate()) return [`This is stalemate: ${side} has no legal move.`];
  if (real.isInsufficientMaterial()) {
    return ["Neither side has the pieces to checkmate: the game would already be a draw. Add some pieces."];
  }
  return [];
}

/** The FEN of a legal position with a move to find, or null. */
export function readyFen(setup: EditorSetup): string | null {
  return problems(setup).length === 0 ? editorFen(setup) : null;
}

/** "White to play", "Black to play". */
export function sideToPlay(fen: string): string {
  return `${SIDE[positionFromFen(fen).turn]} to play`;
}

/** The board part of a FEN: what chessground draws. */
export { placementFen } from "@/features/learn/vision/positionMemory";

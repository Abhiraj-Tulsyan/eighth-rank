/**
 * Pure chess game logic on top of chessops. No React, no state: every
 * function takes a game and returns a new one, so it is easy to test.
 */
import { Chess, castlingSide, normalizeMove } from "chessops/chess";
import { chessgroundDests } from "chessops/compat";
import { INITIAL_FEN, makeFen, parseFen } from "chessops/fen";
import { makeSanAndPlay } from "chessops/san";
import type { Color, NormalMove, Role, SquareName } from "chessops/types";
import { makeUci, opposite, parseSquare, squareFromCoords, squareRank } from "chessops/util";

export type { Color, Role, SquareName };
export { INITIAL_FEN };

/** Pieces a pawn may promote to, in the order the picker shows them. */
export const PROMOTION_ROLES: readonly Role[] = ["queen", "rook", "bishop", "knight"];

export interface PlayedMove {
  /** Standard algebraic notation, e.g. "Nf3", "exd5", "O-O", "e8=Q+". */
  san: string;
  /** UCI notation as engines expect it (castling as the king's move: e1g1). */
  uci: string;
  /** Squares to highlight as the last move. */
  from: SquareName;
  to: SquareName;
  /** Position after this move. */
  fenAfter: string;
}

export interface Game {
  startFen: string;
  moves: PlayedMove[];
  /** Set when a player resigned. */
  resigned?: Color;
}

export type GameOutcome =
  | { kind: "checkmate"; winner: Color }
  | { kind: "resignation"; winner: Color }
  | { kind: "stalemate" }
  | { kind: "insufficientMaterial" }
  | { kind: "threefoldRepetition" }
  | { kind: "fiftyMoveRule" };

export class InvalidPositionError extends Error {
  override name = "InvalidPositionError";
}

export function positionFromFen(fen: string): Chess {
  const setup = parseFen(fen.trim());
  if (setup.isErr) throw new InvalidPositionError(`invalid FEN: ${fen}`);
  const pos = Chess.fromSetup(setup.value);
  if (pos.isErr) throw new InvalidPositionError(`impossible position: ${fen}`);
  return pos.value;
}

export function newGame(startFen: string = INITIAL_FEN): Game {
  const pos = positionFromFen(startFen);
  return { startFen: makeFen(pos.toSetup()), moves: [] };
}

export function currentFen(game: Game): string {
  return game.moves.at(-1)?.fenAfter ?? game.startFen;
}

export function currentPosition(game: Game): Chess {
  return positionFromFen(currentFen(game));
}

/** Legal destinations per square, in chessground's format (empty once the game is over). */
export function legalDests(pos: Chess): Map<SquareName, SquareName[]> {
  return pos.isEnd() ? new Map() : chessgroundDests(pos);
}

/** True if moving from→to is a legal pawn move onto the last rank. */
export function needsPromotion(pos: Chess, from: SquareName, to: SquareName): boolean {
  const f = parseSquare(from);
  const t = parseSquare(to);
  if (f === undefined || t === undefined) return false;
  const piece = pos.board.get(f);
  if (piece?.role !== "pawn") return false;
  if (squareRank(t) !== (piece.color === "white" ? 7 : 0)) return false;
  return pos.isLegal({ from: f, to: t, promotion: "queen" });
}

/** UCI for a legal move in `pos`, writing castling as the king's two-square move. */
export function standardUci(pos: Chess, move: NormalMove): string {
  const side = castlingSide(pos, move);
  if (side) {
    const to = squareFromCoords(side === "h" ? 6 : 2, squareRank(move.from));
    if (to !== undefined) return makeUci({ from: move.from, to });
  }
  return makeUci(move);
}

/**
 * Plays from→to (plus `promotion` for pawn promotions).
 * Returns the new game, or null if the move is not legal.
 */
export function playMove(game: Game, from: SquareName, to: SquareName, promotion?: Role): Game | null {
  if (outcomeOf(game)) return null;
  const pos = currentPosition(game);
  const f = parseSquare(from);
  const t = parseSquare(to);
  if (f === undefined || t === undefined) return null;

  const promoting = needsPromotion(pos, from, to);
  if (promoting !== (promotion !== undefined)) return null;

  const move = normalizeMove(
    pos,
    promotion ? { from: f, to: t, promotion } : { from: f, to: t },
  ) as NormalMove;
  if (!pos.isLegal(move)) return null;

  const uci = standardUci(pos, move);
  const san = makeSanAndPlay(pos, move);
  const played: PlayedMove = {
    san,
    uci,
    from: uci.slice(0, 2) as SquareName,
    to: uci.slice(2, 4) as SquareName,
    fenAfter: makeFen(pos.toSetup()),
  };
  return { ...game, moves: [...game.moves, played] };
}

/** Plays a move given in UCI notation (e.g. from an engine). */
export function playUci(game: Game, uci: string): Game | null {
  const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(uci);
  if (!m) return null;
  const roles: Record<string, Role> = { q: "queen", r: "rook", b: "bishop", n: "knight" };
  return playMove(game, m[1] as SquareName, m[2] as SquareName, m[3] ? roles[m[3]] : undefined);
}

/** Outcome decided by the position alone (checkmate, stalemate, insufficient material). */
export function gameOutcome(pos: Chess): GameOutcome | null {
  if (pos.isCheckmate()) return { kind: "checkmate", winner: opposite(pos.turn) };
  if (pos.isStalemate()) return { kind: "stalemate" };
  if (pos.isInsufficientMaterial()) return { kind: "insufficientMaterial" };
  return null;
}

/**
 * The position part of a FEN that decides repetition: pieces, side to move,
 * castling rights and en passant (chessops writes the en-passant square only
 * when the capture is actually possible, as the rules require).
 */
function repetitionKey(fen: string): string {
  return fen.split(" ").slice(0, 4).join(" ");
}

/**
 * How the game ended, or null while it goes on. Besides the position itself,
 * this applies resignation, threefold repetition and the 50-move rule (both
 * draws are applied automatically, as most online sites do).
 */
export function outcomeOf(game: Game): GameOutcome | null {
  if (game.resigned) return { kind: "resignation", winner: opposite(game.resigned) };
  const pos = currentPosition(game);
  const byPosition = gameOutcome(pos);
  if (byPosition) return byPosition;
  const key = repetitionKey(currentFen(game));
  let seen = repetitionKey(game.startFen) === key ? 1 : 0;
  for (const move of game.moves) if (repetitionKey(move.fenAfter) === key) seen++;
  if (seen >= 3) return { kind: "threefoldRepetition" };
  if (pos.halfmoves >= 100) return { kind: "fiftyMoveRule" };
  return null;
}

/** The game with `color` resigning (unchanged if it is already over). */
export function resign(game: Game, color: Color): Game {
  return outcomeOf(game) ? game : { ...game, resigned: color };
}

/** The game with its last `plies` moves taken back (and any resignation undone). */
export function takeBack(game: Game, plies: number): Game {
  const keep = Math.max(0, game.moves.length - Math.max(0, plies));
  return { startFen: game.startFen, moves: game.moves.slice(0, keep) };
}

/** PGN result for an outcome ("*" while the game is still going). */
export function resultOf(outcome: GameOutcome | null): "1-0" | "0-1" | "1/2-1/2" | "*" {
  if (!outcome) return "*";
  if (outcome.kind === "checkmate" || outcome.kind === "resignation") {
    return outcome.winner === "white" ? "1-0" : "0-1";
  }
  return "1/2-1/2";
}

const side = (c: Color) => (c === "white" ? "White" : "Black");

export function describeOutcome(outcome: GameOutcome): string {
  switch (outcome.kind) {
    case "checkmate":
      return `Checkmate — ${side(outcome.winner)} wins`;
    case "resignation":
      return `${side(opposite(outcome.winner))} resigned — ${side(outcome.winner)} wins`;
    case "stalemate":
      return "Stalemate — draw";
    case "insufficientMaterial":
      return "Insufficient material — draw";
    case "threefoldRepetition":
      return "Threefold repetition — draw";
    case "fiftyMoveRule":
      return "50-move rule — draw";
  }
}

/** Why the game ended, in a few words ("Checkmate", "White resigned"…). */
export function outcomeReason(outcome: GameOutcome): string {
  switch (outcome.kind) {
    case "checkmate":
      return "Checkmate";
    case "resignation":
      return `${side(opposite(outcome.winner))} resigned`;
    case "stalemate":
      return "Stalemate";
    case "insufficientMaterial":
      return "Insufficient material";
    case "threefoldRepetition":
      return "Threefold repetition";
    case "fiftyMoveRule":
      return "50-move rule";
  }
}

/** The winner, or null for a draw. */
export function winnerOf(outcome: GameOutcome): Color | null {
  return outcome.kind === "checkmate" || outcome.kind === "resignation" ? outcome.winner : null;
}

/** The king in check, if any (for highlighting). */
export function checkedColor(pos: Chess): Color | false {
  return pos.isCheck() ? pos.turn : false;
}

export interface MoveCell {
  san: string;
  /** Index into `game.moves`. */
  ply: number;
}

export interface MoveRow {
  number: number;
  white: MoveCell | null;
  black: MoveCell | null;
}

/** Groups moves into numbered rows ("1. e4 e5"), honouring the start position. */
export function moveRows(game: Game): MoveRow[] {
  const start = positionFromFen(game.startFen);
  const rows: MoveRow[] = [];
  let number = start.fullmoves;
  let color: Color = start.turn;
  game.moves.forEach((move, ply) => {
    const cell = { san: move.san, ply };
    if (color === "white") {
      rows.push({ number, white: cell, black: null });
    } else {
      const last = rows.at(-1);
      if (last && last.number === number && last.black === null) last.black = cell;
      else rows.push({ number, white: null, black: cell });
      number++;
    }
    color = opposite(color);
  });
  return rows;
}

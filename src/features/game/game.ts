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
  /** Set when a player's time ran out (the side to move: only a running clock runs out). */
  flagged?: Color;
  /** Set when the players agreed to a draw. */
  drawAgreed?: true;
}

export type GameOutcome =
  | { kind: "checkmate"; winner: Color }
  | { kind: "resignation"; winner: Color }
  /** The loser's time ran out. */
  | { kind: "timeout"; winner: Color }
  /** `flagged`'s time ran out, but the opponent cannot checkmate by any series of legal moves (FIDE 6.9). */
  | { kind: "timeoutDraw"; flagged: Color }
  | { kind: "drawAgreed" }
  | { kind: "stalemate" }
  | { kind: "insufficientMaterial" }
  | { kind: "threefoldRepetition" }
  | { kind: "fiftyMoveRule" }
  | { kind: "fivefoldRepetition" }
  | { kind: "seventyFiveMoveRule" };

/**
 * When repetition and long games end a game.
 * - "play": at threefold repetition and after 50 moves, at once (as most
 *   online sites do): the play page.
 * - "fide": as the FIDE Laws say: those two are only draws a player may claim
 *   (9.2, 9.3); fivefold repetition and 75 moves end the game (9.6.1, 9.6.2).
 *   The analysis board and imported games, so real games that went on load.
 * - "record": reading a game record (PGN): repetition and move counts never
 *   end it, only checkmate, stalemate or a dead position do. The automatic
 *   draws of 9.6 came with the 2014 Laws; older games sometimes went on past a
 *   fifth repetition (players repeated moves to reach the time control), and
 *   the record says what was played.
 * - "explore": trying moves on a lesson's position: as "record", and a dead
 *   position (5.2.2) does not end it either, so a learner can play on and see
 *   for themselves that no mate can come. Only checkmate and stalemate do.
 */
export type DrawRules = "play" | "fide" | "record" | "explore";

export class InvalidPositionError extends Error {
  override name = "InvalidPositionError";
}

export function positionFromFen(fen: string): Chess {
  const setup = parseFen(fen.trim());
  if (setup.isErr) throw new InvalidPositionError(`invalid FEN: ${fen}`);
  const pos = Chess.fromSetup(setup.value);
  if (pos.isErr) throw new InvalidPositionError(`impossible position: ${fen}`);
  const why = unreachable(pos.value);
  if (why) throw new InvalidPositionError(`impossible position (${why}): ${fen}`);
  return pos.value;
}

const SLIDERS = new Set<Role>(["bishop", "rook", "queen"]);

/**
 * Why no series of legal moves can reach `pos` (FIDE 3.10.3), for the cases
 * chessops lets through and engines can crash on; null if none applies.
 */
function unreachable(pos: Chess): string | null {
  for (const color of ["white", "black"] as const) {
    const count = (role: Role) => pos.board.pieces(color, role).size();
    const pawns = count("pawn");
    // Every piece beyond the starting set was a pawn once.
    const promoted =
      Math.max(0, count("queen") - 1) +
      Math.max(0, count("rook") - 2) +
      Math.max(0, count("bishop") - 2) +
      Math.max(0, count("knight") - 2);
    if (pawns > 8) return `${color} has more than 8 pawns`;
    if (pawns + promoted > 8) return `${color} has more promoted pieces than missing pawns`;
  }
  const checkers = [...pos.ctx().checkers];
  if (checkers.length > 2) return "more than two pieces give check";
  // A double check is always a discovered one: one of the two is a long-range piece.
  if (checkers.length === 2 && !checkers.some((sq) => SLIDERS.has(pos.board.getRole(sq) as Role))) {
    return "two pieces that cannot uncover each other give check";
  }
  return null;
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

/**
 * Legal destinations where a dead position does not end play (the "explore"
 * rules): empty only at checkmate or stalemate.
 */
export function exploreDests(pos: Chess): Map<SquareName, SquareName[]> {
  return pos.isCheckmate() || pos.isStalemate() ? new Map() : chessgroundDests(pos);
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
export function playMove(
  game: Game,
  from: SquareName,
  to: SquareName,
  promotion?: Role,
  rules: DrawRules = "play",
): Game | null {
  if (outcomeOf(game, rules)) return null;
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
export function playUci(game: Game, uci: string, rules: DrawRules = "play"): Game | null {
  const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(uci);
  if (!m) return null;
  const roles: Record<string, Role> = { q: "queen", r: "rook", b: "bishop", n: "knight" };
  return playMove(game, m[1] as SquareName, m[2] as SquareName, m[3] ? roles[m[3]] : undefined, rules);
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
 * this applies resignation, and repetition and long-game draws by `rules`.
 */
export function outcomeOf(game: Game, rules: DrawRules = "play"): GameOutcome | null {
  if (game.resigned) return { kind: "resignation", winner: opposite(game.resigned) };
  if (game.drawAgreed) return { kind: "drawAgreed" };
  const pos = currentPosition(game);
  if (game.flagged) {
    // FIDE 6.9: a draw if the opponent cannot checkmate by any series of legal moves
    // (chessops' rule, as lichess applies it: a lone king, a king and one knight against
    // no more than queens, or bishops all on one colour with no pawns or knights left).
    const opponent = opposite(game.flagged);
    return pos.hasInsufficientMaterial(opponent)
      ? { kind: "timeoutDraw", flagged: game.flagged }
      : { kind: "timeout", winner: opponent };
  }
  const byPosition = gameOutcome(pos);
  if (byPosition && !(rules === "explore" && byPosition.kind === "insufficientMaterial")) return byPosition;
  if (rules === "record" || rules === "explore") return null;
  const key = repetitionKey(currentFen(game));
  let seen = repetitionKey(game.startFen) === key ? 1 : 0;
  for (const move of game.moves) if (repetitionKey(move.fenAfter) === key) seen++;
  if (rules === "fide") {
    if (seen >= 5) return { kind: "fivefoldRepetition" };
    if (pos.halfmoves >= 150) return { kind: "seventyFiveMoveRule" };
    return null;
  }
  if (seen >= 3) return { kind: "threefoldRepetition" };
  if (pos.halfmoves >= 100) return { kind: "fiftyMoveRule" };
  return null;
}

/** The game with `color` resigning (unchanged if it is already over). */
export function resign(game: Game, color: Color): Game {
  return outcomeOf(game) ? game : { ...game, resigned: color };
}

/**
 * The game lost (or drawn) on time by the side to move, whose time ran out
 * (unchanged if it is already over).
 */
export function flag(game: Game): Game {
  return outcomeOf(game) ? game : { ...game, flagged: currentPosition(game).turn };
}

/** The game drawn by agreement (unchanged if it is already over). */
export function agreeDraw(game: Game): Game {
  return outcomeOf(game) ? game : { ...game, drawAgreed: true };
}

/** The game with its last `plies` moves taken back (and any resignation, time-out or agreed draw undone). */
export function takeBack(game: Game, plies: number): Game {
  const keep = Math.max(0, game.moves.length - Math.max(0, plies));
  return { startFen: game.startFen, moves: game.moves.slice(0, keep) };
}

/** PGN result for an outcome ("*" while the game is still going). */
export function resultOf(outcome: GameOutcome | null): "1-0" | "0-1" | "1/2-1/2" | "*" {
  if (!outcome) return "*";
  const winner = winnerOf(outcome);
  if (winner) return winner === "white" ? "1-0" : "0-1";
  return "1/2-1/2";
}

const side = (c: Color) => (c === "white" ? "White" : "Black");

export function describeOutcome(outcome: GameOutcome): string {
  switch (outcome.kind) {
    case "checkmate":
      return `Checkmate — ${side(outcome.winner)} wins`;
    case "resignation":
      return `${side(opposite(outcome.winner))} resigned — ${side(outcome.winner)} wins`;
    case "timeout":
      return `${side(opposite(outcome.winner))} ran out of time — ${side(outcome.winner)} wins`;
    case "timeoutDraw":
      return `${side(outcome.flagged)} ran out of time, but ${side(opposite(outcome.flagged))} cannot checkmate — draw`;
    case "drawAgreed":
      return "Draw agreed";
    case "stalemate":
      return "Stalemate — draw";
    case "insufficientMaterial":
      return "Insufficient material — draw";
    case "threefoldRepetition":
      return "Threefold repetition — draw";
    case "fiftyMoveRule":
      return "50-move rule — draw";
    case "fivefoldRepetition":
      return "Fivefold repetition — draw";
    case "seventyFiveMoveRule":
      return "75-move rule — draw";
  }
}

/** Why the game ended, in a few words ("Checkmate", "White resigned"…). */
export function outcomeReason(outcome: GameOutcome): string {
  switch (outcome.kind) {
    case "checkmate":
      return "Checkmate";
    case "resignation":
      return `${side(opposite(outcome.winner))} resigned`;
    case "timeout":
      return `${side(opposite(outcome.winner))} ran out of time`;
    case "timeoutDraw":
      return `${side(outcome.flagged)} out of time; ${side(opposite(outcome.flagged))} cannot checkmate`;
    case "drawAgreed":
      return "Draw agreed";
    case "stalemate":
      return "Stalemate";
    case "insufficientMaterial":
      return "Insufficient material";
    case "threefoldRepetition":
      return "Threefold repetition";
    case "fiftyMoveRule":
      return "50-move rule";
    case "fivefoldRepetition":
      return "Fivefold repetition";
    case "seventyFiveMoveRule":
      return "75-move rule";
  }
}

/** The winner, or null for a draw. */
export function winnerOf(outcome: GameOutcome): Color | null {
  return outcome.kind === "checkmate" || outcome.kind === "resignation" || outcome.kind === "timeout"
    ? outcome.winner
    : null;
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

/** Moves of a line written with numbers: "12. Nf3 Nc6 13. d4" / "12... Nc6 13. d4". */
export function numberLine(fen: string, sans: readonly string[]): string {
  const pos = positionFromFen(fen);
  let number = pos.fullmoves;
  let white = pos.turn === "white";
  const parts: string[] = [];
  sans.forEach((san, i) => {
    if (white) parts.push(`${number}. ${san}`);
    else parts.push(i === 0 ? `${number}... ${san}` : san);
    if (!white) number++;
    white = !white;
  });
  return parts.join(" ");
}

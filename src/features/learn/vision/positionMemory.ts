/**
 * Remember a position (Board vision): a position is shown for a few seconds,
 * then hidden, and the learner puts the pieces back. Pure: a position comes
 * from the seed (a random legal position) or from a bundled World
 * Championship game, and a placement is judged square by square.
 *
 * The scoring rule: a square is **right** when the piece placed on it is
 * exactly the piece of the position (colour and type); **wrong** when a
 * different piece was placed on it; **missing** when the position has a piece
 * there and nothing was placed. A piece placed on a square that is empty in
 * the position (an extra piece) counts as wrong.
 */
import { Board as ChessBoard } from "chessops/board";
import { Chess } from "chessops/chess";
import { makeBoardFen, parseBoardFen } from "chessops/fen";
import { emptySetup } from "chessops/setup";
import { charToRole, makeSquare, parseSquare, roleToChar } from "chessops/util";
import type { Color, Role, SquareName } from "@/features/game/game";
import { type ChampionshipGame, championshipGame, type Match, surname } from "../championships";
import type { Rng } from "./random";
import { ALL_SQUARES, rankOf, type SquareColor, squareColor } from "./squares";

/** A piece as its FEN letter: upper case for White ("N"), lower case for Black ("n"). */
export type PieceCode = "K" | "Q" | "R" | "B" | "N" | "P" | "k" | "q" | "r" | "b" | "n" | "p";

/** The palette's pieces: White's, then Black's, the king first. */
export const PIECE_CODES: readonly PieceCode[] = ["K", "Q", "R", "B", "N", "P", "k", "q", "r", "b", "n", "p"];

/** Which piece stands on each square; empty squares are left out. */
export type Placement = Readonly<Partial<Record<SquareName, PieceCode>>>;

export function codeOf(color: Color, role: Role): PieceCode {
  const letter = roleToChar(role);
  return (color === "white" ? letter.toUpperCase() : letter) as PieceCode;
}

export function pieceOf(code: PieceCode): { color: Color; role: Role } {
  return { color: code === code.toUpperCase() ? "white" : "black", role: charToRole(code) as Role };
}

/** "white knight". */
export function pieceName(code: PieceCode): string {
  const { color, role } = pieceOf(code);
  return `${color} ${role}`;
}

/** "White's knight". */
export function ownedName(code: PieceCode): string {
  const { color, role } = pieceOf(code);
  return `${color === "white" ? "White" : "Black"}'s ${role}`;
}

export function boardOf(placement: Placement): ChessBoard {
  const board = ChessBoard.empty();
  for (const [square, code] of Object.entries(placement) as [SquareName, PieceCode][]) {
    board.set(parseSquare(square), pieceOf(code));
  }
  return board;
}

export function placementOf(board: ChessBoard): Placement {
  const placement: Partial<Record<SquareName, PieceCode>> = {};
  for (const [square, piece] of board) placement[makeSquare(square)] = codeOf(piece.color, piece.role);
  return placement;
}

/** The placement as the board part of a FEN (what chessground draws). */
export function placementFen(placement: Placement): string {
  return makeBoardFen(boardOf(placement));
}

/** The placement of a FEN's board part (or of a whole FEN). */
export function placementFromFen(fen: string): Placement {
  return placementOf(parseBoardFen(fen.split(" ")[0] ?? "").unwrap());
}

export function pieceCount(placement: Placement): number {
  return Object.keys(placement).length;
}

/**
 * The placement as a chess position with `turn` to move, checked by
 * chessops' setup validation (exactly one king each, no pawns on the first or
 * last rank, the side not to move not in check); null when it is not legal.
 */
export function positionOf(placement: Placement, turn: Color): Chess | null {
  const setup = emptySetup();
  setup.board = boardOf(placement);
  setup.turn = turn;
  const result = Chess.fromSetup(setup);
  return result.isOk ? result.value : null;
}

/** A position to remember, and where it came from (a real game), said after the answer. */
export interface MemoryPosition {
  placement: Placement;
  turn: Color;
  source: string | null;
}

type Other = Exclude<Role, "king">;
const OTHERS: readonly Other[] = ["queen", "rook", "bishop", "knight", "pawn"];
/** How many of each piece one side may have: no promoted pieces. */
const MOST: Record<Other, number> = { queen: 1, rook: 2, bishop: 2, knight: 2, pawn: 8 };
/** How often each piece is drawn: pawns most, as in real games. */
const WEIGHT: Record<Other, number> = { queen: 2, rook: 3, bishop: 3, knight: 3, pawn: 9 };

/** Tries once; null when the pieces drawn do not make a calm legal position. */
function tryRandom(rng: Rng, count: number): MemoryPosition | null {
  const placement: Partial<Record<SquareName, PieceCode>> = {};
  const free = new Set<SquareName>(ALL_SQUARES);
  const put = (square: SquareName, code: PieceCode) => {
    placement[square] = code;
    free.delete(square);
  };
  put(rng.pick([...free]), "K");
  put(rng.pick([...free]), "k");
  // The other pieces shared out as evenly as the count allows (an odd one to either side).
  const others = count - 2;
  const white = Math.floor(others / 2) + (others % 2 === 1 && rng.next() < 0.5 ? 1 : 0);
  for (const [color, n] of [
    ["white", white],
    ["black", others - white],
  ] as const) {
    const have: Record<Other, number> = { queen: 0, rook: 0, bishop: 0, knight: 0, pawn: 0 };
    let bishopOn: SquareColor | null = null;
    for (let i = 0; i < n; i++) {
      const role = rng.weighted(
        OTHERS.filter((r) => have[r] < MOST[r]),
        (r) => WEIGHT[r],
      );
      have[role] += 1;
      let squares = [...free];
      // Pawns never stand on the first or last rank (FIDE Laws 3.7: they promote there).
      if (role === "pawn") squares = squares.filter((sq) => rankOf(sq) >= 2 && rankOf(sq) <= 7);
      // A side's two bishops stand on squares of both colours, as they start (no promoted bishop).
      if (role === "bishop" && bishopOn) squares = squares.filter((sq) => squareColor(sq) !== bishopOn);
      const square = rng.pick(squares);
      if (role === "bishop") bishopOn = squareColor(square);
      put(square, codeOf(color, role));
    }
  }
  const turn: Color = rng.next() < 0.5 ? "white" : "black";
  const pos = positionOf(placement, turn);
  // chessops refuses the side not to move in check; the side to move is kept out of check
  // too, so no position has a check that no game could reach (two knights giving check).
  if (!pos || pos.isCheck()) return null;
  return { placement, turn, source: null };
}

/** A random legal position with `count` pieces, both kings included (count 3 to 32). */
export function randomPosition(rng: Rng, count: number): MemoryPosition {
  for (let attempt = 0; attempt < 10_000; attempt++) {
    const found = tryRandom(rng, count);
    if (found) return found;
  }
  throw new Error(`no legal position with ${count} pieces found`); // never: most tries succeed
}

/** Positions from real games come after a move numbered 10 to 40: plies 19 (10. …) to 80 (… 40… …). */
export const FIRST_GAME_PLY = 19;
export const LAST_GAME_PLY = 80;

/** "23. Nf3" for White's move, "23... Nf6" for Black's. */
export function moveLabel(ply: number, san: string): string {
  const number = Math.ceil(ply / 2);
  return ply % 2 === 1 ? `${number}. ${san}` : `${number}... ${san}`;
}

/**
 * A position from a World Championship game, after a move numbered 10 to 40
 * (a game shorter than that is passed over).
 */
export function gamePosition(rng: Rng, matches: readonly Match[]): MemoryPosition {
  const games: { match: Match; game: ChampionshipGame }[] = matches.flatMap((match) =>
    match.games.map((game) => ({ match, game })),
  );
  for (let attempt = 0; attempt < 1000; attempt++) {
    const { match, game } = rng.pick(games);
    const moves = championshipGame(game).moves;
    if (moves.length < FIRST_GAME_PLY) continue;
    const last = Math.min(LAST_GAME_PLY, moves.length);
    const ply = FIRST_GAME_PLY + rng.int(last - FIRST_GAME_PLY + 1);
    const move = moves[ply - 1];
    if (!move) continue;
    return {
      placement: placementFromFen(move.fenAfter),
      turn: ply % 2 === 1 ? "black" : "white",
      source: `${surname(game.white)} – ${surname(game.black)}, ${match.year}, after ${moveLabel(ply, move.san)}`,
    };
  }
  throw new Error("no game long enough"); // never with the bundled games
}

export type SquareResult = "right" | "wrong" | "missing";

export interface SquareCheck {
  square: SquareName;
  /** The piece of the position on this square; null for an extra piece. */
  expected: PieceCode | null;
  /** The piece placed; null when it is missing. */
  placed: PieceCode | null;
  result: SquareResult;
}

export interface PlacementScore {
  /** Every square with a piece in the position or placed on it, a1 first. */
  squares: SquareCheck[];
  /** Pieces in the position. */
  total: number;
  right: number;
  /** Squares with a different piece, extra pieces included. */
  wrong: number;
  missing: number;
  /** Pieces placed on squares that are empty in the position (counted in `wrong`). */
  extra: number;
  /** Every piece right and nothing extra. */
  perfect: boolean;
}

export function scorePlacement(position: Placement, placed: Placement): PlacementScore {
  const squares: SquareCheck[] = [];
  for (const square of ALL_SQUARES) {
    const expected = position[square] ?? null;
    const given = placed[square] ?? null;
    if (!expected && !given) continue;
    const result: SquareResult = !given ? "missing" : given === expected ? "right" : "wrong";
    squares.push({ square, expected, placed: given, result });
  }
  const count = (result: SquareResult) => squares.filter((s) => s.result === result).length;
  const wrong = count("wrong");
  const missing = count("missing");
  return {
    squares,
    total: pieceCount(position),
    right: count("right"),
    wrong,
    missing,
    extra: squares.filter((s) => s.expected === null).length,
    perfect: wrong === 0 && missing === 0,
  };
}

/** "9 of 12 placed right". */
export function scoreLine(score: PlacementScore): string {
  return `${score.right} of ${score.total} placed right`;
}

/** At most this many squares are listed in the sentence about a placement. */
const LISTED = 6;

const article = (code: PieceCode) => `a ${pieceName(code)}`;

/**
 * One sentence about what was not right: each wrong, missing or extra
 * square, a1 first ("e4: a black knight instead of a white bishop; c3: a
 * white knight is missing; h5: a white pawn on an empty square.").
 */
export function placementSentence(score: PlacementScore): string {
  if (score.perfect) return "Every piece is in its place.";
  const parts = score.squares
    .filter((s) => s.result !== "right")
    .map((s) => {
      if (s.result === "missing") return `${s.square}: ${article(s.expected as PieceCode)} is missing`;
      if (s.expected === null) return `${s.square}: ${article(s.placed as PieceCode)} on an empty square`;
      return `${s.square}: ${article(s.placed as PieceCode)} instead of ${article(s.expected)}`;
    });
  const more = parts.length - LISTED;
  const shown = more > 1 ? [...parts.slice(0, LISTED), `and ${more} more`] : parts;
  return `${shown.join("; ")}.`;
}

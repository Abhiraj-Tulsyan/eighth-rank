/**
 * Empty-board geometry for the board-vision drills: where one piece can move,
 * how many moves it needs between two squares (breadth-first search over its
 * moves), one shortest route, and the board's diagonals.
 */
import { bishopAttacks, kingAttacks, knightAttacks, queenAttacks, rookAttacks } from "chessops/attacks";
import { SquareSet } from "chessops/squareSet";
import { makeSquare, parseSquare } from "chessops/util";
import type { SquareName } from "@/features/game/game";
import { ALL_SQUARES, fileOf, rankOf, squareAt } from "./squares";

/** The pieces the drills use (a pawn's moves on an empty board are not worth a drill). */
export type VisionPiece = "knight" | "bishop" | "rook" | "queen" | "king";
export const VISION_PIECES: readonly VisionPiece[] = ["knight", "bishop", "rook", "queen", "king"];

export const PIECE_LETTER: Record<VisionPiece, string> = {
  knight: "N",
  bishop: "B",
  rook: "R",
  queen: "Q",
  king: "K",
};

export const PIECE_NAME: Record<VisionPiece, string> = {
  knight: "Knight",
  bishop: "Bishop",
  rook: "Rook",
  queen: "Queen",
  king: "King",
};

const EMPTY = SquareSet.empty();

/** Every square `piece` can move to from `from` on an otherwise empty board, a1 first. */
export function reach(piece: VisionPiece, from: SquareName): SquareName[] {
  const sq = parseSquare(from);
  const set =
    piece === "knight"
      ? knightAttacks(sq)
      : piece === "bishop"
        ? bishopAttacks(sq, EMPTY)
        : piece === "rook"
          ? rookAttacks(sq, EMPTY)
          : piece === "queen"
            ? queenAttacks(sq, EMPTY)
            : kingAttacks(sq);
  return [...set].map(makeSquare);
}

/** Moves needed from `from` to every square (null: never reached), by breadth-first search. */
function search(piece: VisionPiece, from: SquareName): Map<SquareName, SquareName | null> {
  // Each square reached, with the square it was reached from (null for the start).
  const came = new Map<SquareName, SquareName | null>([[from, null]]);
  let frontier: SquareName[] = [from];
  while (frontier.length > 0) {
    const next: SquareName[] = [];
    for (const sq of frontier) {
      for (const to of reach(piece, sq)) {
        if (came.has(to)) continue;
        came.set(to, sq);
        next.push(to);
      }
    }
    frontier = next;
  }
  return came;
}

/** One shortest route from `from` to `to`, both included; null if the piece can never get there. */
export function shortestRoute(piece: VisionPiece, from: SquareName, to: SquareName): SquareName[] | null {
  const came = search(piece, from);
  if (!came.has(to)) return null;
  const route: SquareName[] = [to];
  let at = came.get(to) ?? null;
  while (at !== null) {
    route.unshift(at);
    at = came.get(at) ?? null;
  }
  return route;
}

/** The fewest moves from `from` to `to` (0 on the same square); null if never. */
export function distance(piece: VisionPiece, from: SquareName, to: SquareName): number | null {
  const route = shortestRoute(piece, from, to);
  return route ? route.length - 1 : null;
}

/** Fewest moves from `from` to every square (null: never). */
export function distancesFrom(piece: VisionPiece, from: SquareName): Map<SquareName, number | null> {
  const came = search(piece, from);
  const steps = (sq: SquareName): number => {
    let n = 0;
    for (let at = came.get(sq) ?? null; at !== null; at = came.get(at) ?? null) n++;
    return n;
  };
  return new Map(ALL_SQUARES.map((sq) => [sq, came.has(sq) ? steps(sq) : null]));
}

/** A diagonal of two squares or more, named by its end squares, left end (lower file) first. */
export interface Diagonal {
  /** "b1-h7": stored and compared in this form; shown with an en dash. */
  id: string;
  /** "rising": a1 towards h8; "falling": a8 towards h1. */
  direction: "rising" | "falling";
  /** From the left end to the right end. */
  squares: readonly SquareName[];
}

function buildDiagonals(): Diagonal[] {
  const list: Diagonal[] = [];
  for (const direction of ["rising", "falling"] as const) {
    const step = direction === "rising" ? 1 : -1;
    for (const start of ALL_SQUARES) {
      // Start only at a left end: the square before it on the diagonal is off the board.
      if (squareAt(fileOf(start) - 1, rankOf(start) - step)) continue;
      const squares: SquareName[] = [];
      for (let i = 0; ; i++) {
        const sq = squareAt(fileOf(start) + i, rankOf(start) + step * i);
        if (!sq) break;
        squares.push(sq);
      }
      if (squares.length >= 2) {
        list.push({ id: `${squares[0]}-${squares.at(-1)}`, direction, squares });
      }
    }
  }
  return list;
}

/** The 26 diagonals of two squares or more (13 each way); the corner squares a8 and h1 alone are not counted. */
export const DIAGONALS: readonly Diagonal[] = buildDiagonals();

export function diagonalById(id: string): Diagonal | undefined {
  return DIAGONALS.find((d) => d.id === id);
}

/** "b1–h7", as shown to the learner. */
export function diagonalName(d: Diagonal | string): string {
  return (typeof d === "string" ? d : d.id).replace("-", "–");
}

/** The diagonals through a square (one for a1 and h8, otherwise two). */
export function diagonalsThrough(square: SquareName): Diagonal[] {
  return DIAGONALS.filter((d) => d.squares.includes(square));
}

/** The diagonal both squares are on, if they share one (two different squares). */
export function sharedDiagonal(a: SquareName, b: SquareName): Diagonal | undefined {
  if (a === b) return undefined;
  return DIAGONALS.find((d) => d.squares.includes(a) && d.squares.includes(b));
}

/** Every other square on a diagonal through `square`. */
export function diagonalNeighbours(square: SquareName): SquareName[] {
  return ALL_SQUARES.filter((sq) => sharedDiagonal(square, sq) !== undefined);
}

/** The same diagonal on a board turned round (b1–h7 ↔ a2–g8). */
export function rotateDiagonal(d: Diagonal): Diagonal {
  const ends = d.squares.map((sq) => squareAt(9 - fileOf(sq), 9 - rankOf(sq)) as SquareName);
  return DIAGONALS.find(
    (x) => x.squares.length === ends.length && ends.every((sq) => x.squares.includes(sq)),
  ) as Diagonal;
}

/** The diagonal seen in a mirror between the d- and e-files (b1–h7 ↔ a7–g1). */
export function mirrorDiagonal(d: Diagonal): Diagonal {
  const ends = d.squares.map((sq) => squareAt(9 - fileOf(sq), rankOf(sq)) as SquareName);
  return DIAGONALS.find(
    (x) => x.squares.length === ends.length && ends.every((sq) => x.squares.includes(sq)),
  ) as Diagonal;
}

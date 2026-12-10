/**
 * Squares for the board-vision drills: names, colours and how two squares
 * lie to each other on the board as the learner sees it.
 */
import type { Color, SquareName } from "@/features/game/game";

export const FILES = "abcdefgh";

/** Every square, a1 b1 … h1 a2 … h8. */
export const ALL_SQUARES: readonly SquareName[] = Array.from(
  { length: 64 },
  (_, i) => `${FILES[i % 8]}${Math.floor(i / 8) + 1}` as SquareName,
);

/** File number, a = 1 … h = 8. */
export function fileOf(square: SquareName): number {
  return FILES.indexOf(square[0] ?? "") + 1;
}

/** Rank number, 1 … 8. */
export function rankOf(square: SquareName): number {
  return Number(square[1]);
}

/** The square on file 1–8 and rank 1–8, if there is one. */
export function squareAt(file: number, rank: number): SquareName | undefined {
  if (file < 1 || file > 8 || rank < 1 || rank > 8) return undefined;
  return `${FILES[file - 1]}${rank}` as SquareName;
}

export type SquareColor = "light" | "dark";

/**
 * FIDE Laws of Chess, Article 2.1: the board is placed so that the corner
 * square to each player's right (h1) is light; a1 is therefore dark, and the
 * colours alternate. A square is dark when its file number and rank add up to
 * an even number.
 */
export function squareColor(square: SquareName): SquareColor {
  return (fileOf(square) + rankOf(square)) % 2 === 0 ? "dark" : "light";
}

/** The square in the same place on a board turned round (e4 ↔ d5): the flipped-board mistake. */
export function rotate180(square: SquareName): SquareName {
  return squareAt(9 - fileOf(square), 9 - rankOf(square)) as SquareName;
}

/** The larger of the file and rank distances: the moves a king needs. */
export function chebyshev(a: SquareName, b: SquareName): number {
  return Math.max(Math.abs(fileOf(a) - fileOf(b)), Math.abs(rankOf(a) - rankOf(b)));
}

const COUNT_WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven"];

function count(n: number, word: string): string {
  return `${COUNT_WORDS[n] ?? String(n)} ${word}${n === 1 ? "" : "s"}`;
}

/**
 * Where `other` lies from `target` on the screen, for the side the board is
 * seen from: "one file to the left of e4", "two ranks above e4", "one file
 * to the right and one rank below e4".
 */
export function placeFrom(other: SquareName, target: SquareName, side: Color): string {
  const sign = side === "white" ? 1 : -1;
  const right = (fileOf(other) - fileOf(target)) * sign;
  const up = (rankOf(other) - rankOf(target)) * sign;
  const across =
    right === 0 ? "" : count(Math.abs(right), "file") + (right > 0 ? " to the right" : " to the left");
  const along = up === 0 ? "" : count(Math.abs(up), "rank") + (up > 0 ? " above" : " below");
  if (across && along) return `${across} and ${along} ${target}`;
  if (across) return `${across} of ${target}`;
  if (along) return `${along} ${target}`;
  return target;
}

/**
 * One plain sentence about a square given instead of `target`. `verb` is what
 * the learner did ("clicked", "chose"). The flipped-board mistake is named as such.
 */
export function describeMiss(given: SquareName, target: SquareName, side: Color, verb: string): string {
  if (given === rotate180(target)) {
    return `You ${verb} ${given}: that is where ${target} would be if the board were turned round.`;
  }
  return `You ${verb} ${given}: ${placeFrom(given, target, side)}.`;
}

/**
 * Practising an opening: the learner plays one side's book moves and the app
 * plays the other side's. A move that is not the book move is not played.
 * Pure functions on plain data.
 */
import {
  type Color,
  type Game,
  type PlayedMove,
  playMove,
  type Role,
  type SquareName,
} from "@/features/game/game";

export interface Practice {
  /** The opening's moves: the book line. */
  line: Game;
  /** The side the learner plays. */
  color: Color;
  /** How many book moves have been played. */
  played: number;
  /** The learner's last try was a legal move, but not the book move. */
  wrong: boolean;
}

/** Whose move it is: the learner's, the book's (the app plays it), or the line is complete. */
export type PracticeTurn = "learner" | "book" | "complete";

/** The side to move after `ply` moves of the line. */
function sideAt(line: Game, ply: number): Color {
  const first: Color = line.startFen.split(" ")[1] === "b" ? "black" : "white";
  return ply % 2 === 0 ? first : first === "white" ? "black" : "white";
}

/** True if the line has at least one move for `color` to find. */
export function canPractise(line: Game, color: Color): boolean {
  return line.moves.some((_, ply) => sideAt(line, ply) === color);
}

export function startPractice(line: Game, color: Color): Practice {
  return { line, color, played: 0, wrong: false };
}

export function practiceTurn(p: Practice): PracticeTurn {
  if (p.played >= p.line.moves.length) return "complete";
  return sideAt(p.line, p.played) === p.color ? "learner" : "book";
}

/** The moves played so far, as a game (what the board shows). */
export function practiceGame(p: Practice): Game {
  return { startFen: p.line.startFen, moves: p.line.moves.slice(0, p.played) };
}

/** The book's reply, when it is the book's turn (otherwise nothing changes). */
export function playBookMove(p: Practice): Practice {
  if (practiceTurn(p) !== "book") return p;
  return { ...p, played: p.played + 1, wrong: false };
}

/** The move the learner should play now, or null when it is not their turn. */
export function expectedMove(p: Practice): PlayedMove | null {
  return practiceTurn(p) === "learner" ? (p.line.moves[p.played] ?? null) : null;
}

/**
 * The learner tries from→to. The book move is played; another legal move is
 * refused and marks the try as wrong; an illegal move (or a move when it is
 * not the learner's turn) changes nothing.
 */
export function tryMove(p: Practice, from: SquareName, to: SquareName, promotion?: Role): Practice {
  const expected = expectedMove(p);
  if (!expected) return p;
  const played = playMove(practiceGame(p), from, to, promotion, "fide")?.moves.at(-1);
  if (!played) return p;
  // Both moves are written the same way (castling as the king's move), so they compare as text.
  if (played.uci === expected.uci) return { ...p, played: p.played + 1, wrong: false };
  return { ...p, wrong: true };
}

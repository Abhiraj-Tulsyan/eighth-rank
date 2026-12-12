/**
 * Playing one puzzle (lichess's format): the position is set just before the
 * opponent's move that creates the chance; `moves` is that move, then yours
 * and theirs in turn. You must find each of your moves; any move that gives
 * checkmate is also accepted, as on lichess.
 *
 * Pure functions on an immutable session, so the page only renders it.
 */

import { type Color, currentFen, type Game, newGame, playUci, positionFromFen } from "@/features/game/game";
import type { Puzzle } from "@/lib/bindings";

export type PuzzleStatus = "playing" | "solved" | "failed";

export interface PuzzleSession {
  puzzle: Puzzle;
  game: Game;
  /** Index in `puzzle.moves` of the next move to play (yours, or the opponent's reply). */
  step: number;
  /** The side you play. */
  you: Color;
  status: PuzzleStatus;
  /** A wrong move or the solution was used: it will not count as solved. */
  missed: boolean;
  /** The hint was shown (still solved, but not at the first try). */
  hinted: boolean;
}

export type MoveResult = "correct" | "solved" | "wrong" | "illegal";

/**
 * Who moves first in a puzzle: "theirs" (lichess's puzzles: the position is
 * set before the opponent's move that creates the chance), or "yours" (a
 * puzzle you made: `moves` starts with your move).
 */
export type PuzzleOpening = "theirs" | "yours";

/**
 * Starts a puzzle: the opponent's first move is played (lichess's puzzles),
 * and it is your turn. A puzzle that opens with your move starts at once.
 */
export function startPuzzle(puzzle: Puzzle, opening: PuzzleOpening = "theirs"): PuzzleSession {
  if (opening === "yours") {
    const game = newGame(puzzle.fen);
    return {
      puzzle,
      game,
      step: 0,
      you: positionFromFen(game.startFen).turn,
      status: "playing",
      missed: false,
      hinted: false,
    };
  }
  const first = puzzle.moves[0];
  const start = newGame(puzzle.fen);
  const game = first ? playUci(start, first, "fide") : null;
  if (!game) throw new Error(`puzzle ${puzzle.id}: its first move ${first} is not legal`);
  return {
    puzzle,
    game,
    step: 1,
    you: positionFromFen(currentFen(game)).turn,
    status: "playing",
    missed: false,
    hinted: false,
  };
}

/** The move you are expected to find now (UCI), or null when it is not your turn. */
export function expectedMove(s: PuzzleSession): string | null {
  return s.status === "playing" && isYourTurn(s) ? (s.puzzle.moves[s.step] ?? null) : null;
}

export function isYourTurn(s: PuzzleSession): boolean {
  return positionFromFen(currentFen(s.game)).turn === s.you;
}

/** Your move. A correct one is played; a wrong one is not (try again, or see the solution). */
export function playYourMove(s: PuzzleSession, uci: string): { session: PuzzleSession; result: MoveResult } {
  const expected = expectedMove(s);
  if (expected === null) return { session: s, result: "illegal" };
  const next = playUci(s.game, uci, "fide");
  if (!next) return { session: s, result: "illegal" };
  const mates = positionFromFen(currentFen(next)).isCheckmate();
  if (uci !== expected && !mates) return { session: { ...s, missed: true }, result: "wrong" };
  const step = s.step + 1;
  const done = mates || step >= s.puzzle.moves.length;
  const status: PuzzleStatus = done ? (s.missed ? "failed" : "solved") : "playing";
  return { session: { ...s, game: next, step, status }, result: done ? "solved" : "correct" };
}

/** The opponent's reply, after a correct move of yours. */
export function playReply(s: PuzzleSession): PuzzleSession {
  const reply = s.puzzle.moves[s.step];
  if (s.status !== "playing" || isYourTurn(s) || !reply) return s;
  const next = playUci(s.game, reply, "fide");
  return next ? { ...s, game: next, step: s.step + 1 } : s;
}

/** Plays the rest of the solution (the puzzle then counts as not solved). */
export function showSolution(s: PuzzleSession): PuzzleSession {
  let game = s.game;
  for (const uci of s.puzzle.moves.slice(s.step)) game = playUci(game, uci, "fide") ?? game;
  return { ...s, game, step: s.puzzle.moves.length, status: "failed", missed: true };
}

/** The square of the piece to move now (the hint). */
export function hintSquare(s: PuzzleSession): string | null {
  return expectedMove(s)?.slice(0, 2) ?? null;
}

/** The hint is shown: remembered, as a puzzle solved with it was not solved at the first try. */
export function takeHint(s: PuzzleSession): PuzzleSession {
  return expectedMove(s) === null || s.hinted ? s : { ...s, hinted: true };
}

/** Solved at the first try: no wrong move, no hint, the solution not shown. */
export function solvedAtFirstTry(s: PuzzleSession): boolean {
  return s.status === "solved" && !s.hinted;
}

/**
 * A puzzle's solution as it is recorded: the moves played on the board from
 * the puzzle's position, the solver's and the replies, as one line. It ends
 * with the solver's move (as lichess's puzzles do): the replies are played
 * for the solver, so a last reply would leave nothing to find after it.
 */
import { type Color, currentFen, type Game, newGame, playUci, positionFromFen } from "@/features/game/game";

/** At most 30 moves of the solver's, with the 29 replies between them (the backend's limit). */
export const MAX_SOLUTION_PLIES = 59;

const SIDE: Record<Color, string> = { white: "White", black: "Black" };

/** The solution played from `fen` (FIDE rules: a repetition never ends it). Throws on an illegal move. */
export function solutionGame(fen: string, moves: readonly string[]): Game {
  let game = newGame(fen);
  for (const uci of moves) {
    const next = playUci(game, uci, "fide");
    if (!next) throw new Error(`${uci} is not legal in the solution from ${fen}`);
    game = next;
  }
  return game;
}

/** The line with `uci` played after it, or null when that move is not legal there, the game is over, or the line is full. */
export function addMove(fen: string, moves: readonly string[], uci: string): string[] | null {
  if (moves.length >= MAX_SOLUTION_PLIES) return null;
  const game = solutionGame(fen, moves);
  if (positionFromFen(currentFen(game)).isEnd()) return null;
  return playUci(game, uci, "fide") ? [...moves, uci] : null;
}

/** The line without its last move. */
export function takeBack(moves: readonly string[]): string[] {
  return moves.slice(0, -1);
}

/** Why the line is not a solution yet, in plain words; null when it is one. */
export function solutionProblem(fen: string, moves: readonly string[]): string | null {
  const solver = SIDE[positionFromFen(fen).turn];
  if (moves.length === 0) return `Play the solution on the board, starting with ${solver}'s move.`;
  if (moves.length % 2 === 0) {
    const other = solver === "White" ? "Black" : "White";
    return `End the solution with ${solver}'s move: play ${solver}'s next move, or take back ${other}'s last one.`;
  }
  return null;
}

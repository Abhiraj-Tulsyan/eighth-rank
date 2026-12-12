/**
 * Solving one of your puzzles. The position is the one before your move in
 * the game, you to move. Your moves are checked against the solution; the
 * opponent's replies are played for you. Any checkmating move is right (as on
 * lichess). In a "Find a safe move" puzzle every move on its list is right,
 * and any other move is checked by the engine ("check"); the move you played
 * in the game is always wrong.
 *
 * How it went decides when the puzzle comes back: solved at the first try,
 * with a hint, or missed (a wrong move, or the solution shown).
 *
 * Pure functions on an immutable session, so the page only renders it.
 */
import type { Color } from "chessops";
import { currentFen, type Game, newGame, playUci, positionFromFen } from "@/features/game/game";
import type { PersonalPuzzle_Serialize, ReviewResult } from "@/lib/bindings";

export type SessionStatus = "playing" | "checking" | "done";

export interface MySession {
  puzzle: PersonalPuzzle_Serialize;
  game: Game;
  /** Index in the solution of the next move to play (yours, or the reply). */
  step: number;
  you: Color;
  status: SessionStatus;
  /** A wrong move was tried. */
  wrong: boolean;
  /** A hint was used. */
  hinted: boolean;
  /** The solution was shown. */
  shown: boolean;
  /** The move the engine is checking (a safe-move puzzle's move not on its list). */
  checking: string | null;
}

export type Verdict = "right" | "wrong" | "check" | "illegal";

export function startSession(puzzle: PersonalPuzzle_Serialize): MySession {
  const game = newGame(puzzle.fen);
  return {
    puzzle,
    game,
    step: 0,
    you: positionFromFen(puzzle.fen).turn,
    status: "playing",
    wrong: false,
    hinted: false,
    shown: false,
    checking: null,
  };
}

export function isYourTurn(s: MySession): boolean {
  return s.status === "playing" && positionFromFen(currentFen(s.game)).turn === s.you;
}

/** What a move of yours is worth here. */
export function verdict(s: MySession, uci: string): Verdict {
  if (!isYourTurn(s)) return "illegal";
  const next = playUci(s.game, uci, "fide");
  if (!next) return "illegal";
  if (positionFromFen(currentFen(next)).isCheckmate()) return "right";
  if (uci === s.puzzle.played && s.step === 0) return "wrong";
  if (uci === s.puzzle.solution[s.step]) return "right";
  if (s.step === 0 && s.puzzle.accepted.includes(uci)) return "right";
  if (s.step === 0 && s.puzzle.kind === "safe") return "check";
  return "wrong";
}

/** Plays a right move. Another right answer than the solution's (or a mate) ends the puzzle. */
export function playRight(s: MySession, uci: string): MySession {
  const game = playUci(s.game, uci, "fide");
  if (!game) return s;
  const expected = uci === s.puzzle.solution[s.step];
  const step = s.step + 1;
  const over = !expected || step >= s.puzzle.solution.length || positionFromFen(currentFen(game)).isEnd();
  return { ...s, game, step, status: over ? "done" : "playing", checking: null };
}

/** A wrong move: it is not played (try again), and the puzzle counts as missed. */
export function markWrong(s: MySession): MySession {
  return { ...s, wrong: true, status: "playing", checking: null };
}

/** The engine is asked about `uci` (a safe-move puzzle's move not on its list). */
export function startCheck(s: MySession, uci: string): MySession {
  return { ...s, status: "checking", checking: uci };
}

/** The opponent's reply, after a right move of yours. */
export function playReply(s: MySession): MySession {
  const reply = s.puzzle.solution[s.step];
  if (s.status !== "playing" || isYourTurn(s) || !reply) return s;
  const game = playUci(s.game, reply, "fide");
  return game ? { ...s, game, step: s.step + 1 } : s;
}

/** Plays the rest of the solution (the puzzle then counts as missed). */
export function showSolution(s: MySession): MySession {
  let game = s.game;
  for (const uci of s.puzzle.solution.slice(s.step)) game = playUci(game, uci, "fide") ?? game;
  return { ...s, game, step: s.puzzle.solution.length, status: "done", shown: true, checking: null };
}

export function takeHint(s: MySession): MySession {
  return { ...s, hinted: true };
}

/**
 * The move the hint points at (UCI): the solution's next move, or null when
 * it is not your turn. The hint shows its piece first, then the move.
 */
export function hintMove(s: MySession): string | null {
  return isYourTurn(s) ? (s.puzzle.solution[s.step] ?? null) : null;
}

/** How it went, for the schedule. */
export function resultOf(s: MySession): ReviewResult {
  if (s.wrong || s.shown) return "missed";
  return s.hinted ? "with_hint" : "first_try";
}

/** What a puzzle asks, in words: "Find the checkmate", "Find the win", "Find a safe move". */
export function puzzleTitle(kind: "win" | "safe", theme: string): string {
  if (kind === "safe") return "Find a safe move";
  return theme === "mate" ? "Find the checkmate" : "Find the win";
}

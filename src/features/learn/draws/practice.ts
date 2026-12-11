/**
 * Holding a draw against the computer: pure functions on plain data. After
 * each of the learner's moves, the store asks Stockfish to evaluate the
 * position (verdict.ts); this module turns that evaluation into the verdict
 * and the computer's move, which is Stockfish's best move from that same
 * search.
 *
 * - A move that keeps the draw (by Stockfish's evaluation): "Stockfish:
 *   still a draw (+0.2)", and the computer plays its best reply.
 * - A move that loses: the computer plays its best reply, the reason is
 *   shown with the move Stockfish preferred, and the game stops there: the
 *   learner takes the move back or starts again.
 * - Held: a draw by the rules (stalemate, insufficient material, threefold
 *   repetition, the 50-move rule, as the Play page applies them), or the
 *   step's number of moves played without a losing one.
 */
import type { Color } from "chessops/types";
import {
  currentPosition,
  type Game,
  type GameOutcome,
  newGame,
  outcomeOf,
  playMove,
  playUci,
  type Role,
  type SquareName,
  takeBack,
} from "@/features/game/game";
import { type MoveReview, reviewMove } from "./explain";
import type { PracticeStep } from "./lessons";
import { type Evaluation, holds } from "./verdict";

export interface PracticeSession {
  step: PracticeStep;
  learner: Color;
  game: Game;
  /** The learner's last move, waiting for Stockfish's evaluation (UCI). */
  judging: string | null;
  /** The review of the learner's last judged move. */
  last: MoveReview | null;
  status: "playing" | "held" | "lost";
  /** A game ended by the rules: how. */
  outcome: GameOutcome | null;
}

export function startPractice(step: PracticeStep): PracticeSession {
  const game = newGame(step.fen);
  return {
    step,
    learner: currentPosition(game).turn,
    game,
    judging: null,
    last: null,
    status: "playing",
    outcome: null,
  };
}

/** The side that made move number `ply` (0-based). */
function moverOf(game: Game, ply: number): Color {
  const first: Color = game.startFen.split(" ")[1] === "b" ? "black" : "white";
  return ply % 2 === 0 ? first : first === "white" ? "black" : "white";
}

/** How many moves the learner has made. */
export function learnerMoves(s: PracticeSession): number {
  return s.game.moves.filter((_, ply) => moverOf(s.game, ply) === s.learner).length;
}

/** The learner may move now. */
export function learnerToMove(s: PracticeSession): boolean {
  return s.status === "playing" && s.judging === null && currentPosition(s.game).turn === s.learner;
}

/** The game ended by the rules: held, unless the learner was mated. */
function settle(s: PracticeSession): PracticeSession {
  const outcome = outcomeOf(s.game, "play");
  if (!outcome) return s;
  const lost = outcome.kind === "checkmate" && outcome.winner !== s.learner;
  return { ...s, status: lost ? "lost" : "held", outcome, judging: null };
}

/**
 * The learner plays from→to; null when it is not their move or the move is
 * not legal. Unless the rules end the game, it then waits for Stockfish's
 * evaluation (`judging`).
 */
export function playLearnerMove(
  s: PracticeSession,
  from: SquareName,
  to: SquareName,
  promotion?: Role,
): PracticeSession | null {
  if (!learnerToMove(s)) return null;
  const game = playMove(s.game, from, to, promotion, "play");
  const played = game?.moves.at(-1);
  if (!game || !played) return null;
  const next = settle({ ...s, game, last: null });
  return next.status === "playing" ? { ...next, judging: played.uci } : next;
}

/** The position the learner's move being judged was played in, and the one it left. */
export function judgedPositions(s: PracticeSession): { before: string; after: string } | null {
  if (s.judging === null) return null;
  const moves = s.game.moves;
  return {
    before: moves.at(-2)?.fenAfter ?? s.game.startFen,
    after: moves.at(-1)?.fenAfter ?? s.game.startFen,
  };
}

/**
 * Stockfish's evaluation of the position the learner's move left: the
 * verdict, and its best move played as the computer's. A move that holds and
 * completes the step's number of moves is held at once.
 */
export function withEvaluation(s: PracticeSession, uci: string, evaluation: Evaluation): PracticeSession {
  const where = judgedPositions(s);
  if (!where || s.judging !== uci) return s;
  const attacker: Color = s.learner === "white" ? "black" : "white";
  // No score at all (never for a position still being played): the move counts as holding.
  const held = holds(evaluation, attacker) ?? true;
  const last = reviewMove(where.before, uci, held, evaluation, null);
  const judged: PracticeSession = { ...s, judging: null, last };
  if (held && learnerMoves(s) >= s.step.moves) return { ...judged, status: "held" };
  const game = last.reply ? (playUci(s.game, last.reply, "play") ?? s.game) : s.game;
  const replied = settle({ ...judged, game });
  if (!held && replied.status === "playing") return { ...replied, status: "lost" };
  return replied;
}

/** The move Stockfish preferred instead of a losing one (its evaluation of the position before it). */
export function withPreferred(s: PracticeSession, before: Evaluation): PracticeSession {
  const last = s.last;
  if (s.status !== "lost" || !last || last.holds || last.preferred !== null) return s;
  const ply = s.game.moves.findLastIndex((m) => m.uci === last.move);
  const fen = s.game.moves[ply - 1]?.fenAfter ?? s.game.startFen;
  return { ...s, last: reviewMove(fen, last.move, false, last.evaluation, before) };
}

/** Back to before the losing move (and the reply), to try another. */
export function takeBackLoss(s: PracticeSession): PracticeSession {
  if (s.status !== "lost" || !s.last || s.last.holds) return s;
  const game = takeBack(s.game, s.last.reply ? 2 : 1);
  return { ...s, game, last: null, judging: null, status: "playing", outcome: null };
}

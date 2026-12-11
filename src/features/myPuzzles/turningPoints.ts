/**
 * The turning points of a game: the moves of yours that cost the most.
 *
 * From the engine's evaluation of every position (and the move feedback's
 * judgements, moveQuality.ts), the candidates are your moves judged a
 * mistake, a blunder or a miss, and any forced mate in 1–3 you let go. Left
 * out:
 *
 * - forced moves (the only legal move: nothing to choose);
 * - decided positions: already lost before the move (below 5% winning
 *   chances) or still won after it (95% or more), unless a mate was missed;
 * - the opening's first 8 plies (4 moves each), unless the move is a blunder:
 *   with no opening book, the engine's early preferences are not lessons,
 *   but a piece given away is.
 *
 * They are ranked by winning chances lost, then material lost; the review
 * keeps the top 3 that are at least 4 plies apart (two moves next to each
 * other are usually one idea).
 */
import type { Color } from "chessops";
import { type Score, winningChances } from "@/engine/uciInfo";
import {
  type AfterMove,
  type MoveQuality,
  materialLost,
  moveKey,
  type PositionEval,
  positionKey,
} from "@/features/analysis/moveQuality";
import { type Game, gameOutcome, type PlayedMove, positionFromFen } from "@/features/game/game";

/** Below this many plies only blunders count (no opening book to tell taste from errors). */
export const OPENING_PLIES = 8;
/** Already lost before the move (below 5%) or still won after it (95%+): not a turning point. */
export const DECIDED_LOW = 0.05;
export const DECIDED_HIGH = 0.95;
/** A missed forced mate this short (in moves) is a puzzle even in a decided position. */
export const MAX_MISSED_MATE = 3;
/** At most this many turning points per game… */
export const MAX_MOMENTS = 3;
/** …at least this many plies apart. */
export const MIN_GAP_PLIES = 4;

const TURNING: readonly MoveQuality[] = ["mistake", "blunder", "miss"];

/** Your winning chances, 0–1 (uncapped, as moves are judged), from a score in your view. */
export function chances(score: Score): number {
  return (winningChances(score, Number.POSITIVE_INFINITY) + 1) / 2;
}

/** A score from the other side's point of view. */
export function flip(score: Score): Score {
  return { kind: score.kind, value: -score.value };
}

/** Your move's score, from your view, given what the engine saw after it. */
export function scoreAfterMove(after: AfterMove): Score {
  if (after === "checkmate") return { kind: "mate", value: 1 };
  if (after === "draw") return { kind: "cp", value: 0 };
  return flip(after.score);
}

/** The forced mate (in moves) you had before the move and let go, or null. */
export function missedMate(before: Score, after: Score): number | null {
  if (before.kind !== "mate" || before.value <= 0 || before.value > MAX_MISSED_MATE) return null;
  return after.kind === "mate" && after.value > 0 ? null : before.value;
}

export interface Candidate {
  /** The move's index in the game (plies played before it). */
  ply: number;
  fenBefore: string;
  move: PlayedMove;
  quality: MoveQuality;
  /** Your view, before (the engine's best) and after your move. */
  scoreBefore: Score;
  scoreAfter: Score;
  chancesBefore: number;
  chancesAfter: number;
  /** Winning chances lost, 0–1. */
  lost: number;
  /** Material lost for good, in pawns. */
  materialLost: number;
  /** The forced mate you let go, if any. */
  mateMissed: number | null;
}

/** The side to move before the move at `ply`. */
function moverAt(game: Game, ply: number): Color {
  const first = positionFromFen(game.startFen).turn;
  return (ply % 2 === 0) === (first === "white") ? "white" : "black";
}

/**
 * Your moves that may be turning points, ranked: most winning chances lost
 * first, then most material, then the earliest.
 */
export function findCandidates(
  game: Game,
  you: Color,
  evals: Readonly<Record<string, PositionEval>>,
  judgements: Readonly<Record<string, MoveQuality>>,
): Candidate[] {
  const found: Candidate[] = [];
  game.moves.forEach((move, ply) => {
    if (moverAt(game, ply) !== you) return;
    const fenBefore = ply === 0 ? game.startFen : (game.moves[ply - 1]?.fenAfter ?? "");
    const quality = judgements[moveKey(fenBefore, move.uci)];
    const before = evals[positionKey(fenBefore)];
    if (!quality || !before) return;
    const ended = gameOutcome(positionFromFen(move.fenAfter));
    const after: AfterMove | undefined = ended
      ? ended.kind === "checkmate"
        ? "checkmate"
        : "draw"
      : evals[positionKey(move.fenAfter)];
    if (!after) return;
    const scoreBefore = before.score;
    const scoreAfter = scoreAfterMove(after);
    const mateMissed = missedMate(scoreBefore, scoreAfter);
    if (!TURNING.includes(quality) && mateMissed === null) return;
    if (legalMoveCount(fenBefore) === 1) return; // forced
    const chancesBefore = chances(scoreBefore);
    const chancesAfter = chances(scoreAfter);
    const decided = chancesBefore < DECIDED_LOW || chancesAfter >= DECIDED_HIGH;
    if (decided && mateMissed === null) return;
    if (ply < OPENING_PLIES && quality !== "blunder" && mateMissed === null) return;
    found.push({
      ply,
      fenBefore,
      move,
      quality,
      scoreBefore,
      scoreAfter,
      chancesBefore,
      chancesAfter,
      lost: Math.max(0, chancesBefore - chancesAfter),
      materialLost: typeof after === "string" ? 0 : materialLost(fenBefore, move.uci, after.line),
      mateMissed,
    });
  });
  return found.sort((a, b) => b.lost - a.lost || b.materialLost - a.materialLost || a.ply - b.ply);
}

/** How many legal moves the side to move has. */
export function legalMoveCount(fen: string): number {
  let count = 0;
  for (const [, dests] of positionFromFen(fen).allDests()) count += dests.size();
  return count;
}

/** True if `ply` is at least MIN_GAP_PLIES away from every one already chosen. */
export function farEnough(chosen: readonly { ply: number }[], ply: number): boolean {
  return chosen.every((c) => Math.abs(c.ply - ply) >= MIN_GAP_PLIES);
}

/** The top candidates (already ranked), at most MAX_MOMENTS, spaced MIN_GAP_PLIES apart, in game order. */
export function pickTurningPoints(ranked: readonly Candidate[], max = MAX_MOMENTS): Candidate[] {
  const chosen: Candidate[] = [];
  for (const candidate of ranked) {
    if (chosen.length >= max) break;
    if (farEnough(chosen, candidate.ply)) chosen.push(candidate);
  }
  return chosen.sort((a, b) => a.ply - b.ply);
}

/**
 * Turning a moment of your game into a puzzle, or saying why it does not make
 * a good one. A good puzzle has a clear answer:
 *
 * - **Find the win**: one move wins (or mates) and no other comes close: the
 *   best beats the second best by 0.35 or more of winning chances (0–1), and
 *   for a mate, no other move mates at all; it must really win (a mate, or 75%
 *   winning chances, about three pawns up). The solution goes on for up to 3
 *   of your moves while each stays that clear; the opponent's replies (the
 *   engine's) are played for you.
 * - **Find a safe move** (after a blunder or a mistake): one move to find;
 *   every move within 0.05 winning chances (and under 0.8 pawns) of the best
 *   counts as right (when the best is a forced mate, only mates do). The engine's best lines give the list; any other move is
 *   checked by the engine when it is played. The move played in the game is
 *   always wrong.
 *
 * Otherwise (a miss where several moves are about as good) there is no puzzle.
 */
import type { Score } from "@/engine/uciInfo";
import type { MoveQuality } from "@/features/analysis/moveQuality";
import { newGame, playUci, positionFromFen } from "@/features/game/game";
import type { Analyser, EngineLine } from "./analyser";
import { chances, flip } from "./turningPoints";

/** The best move must beat the second best by this much (0–1 winning chances) to be the only answer. */
export const UNIQUE_GAP = 0.35;
/** "Find the win" needs a real win: a mate, or at least these winning chances (about +3). */
export const WIN_CHANCES = 0.75;
/** A safe move loses at most this much winning chance (0–1) against the best… */
export const SAFE_MARGIN = 0.05;
/** …and less than this many pawns (where chances barely move, far ahead). */
export const SAFE_MARGIN_PAWNS = 0.8;
/** At most this many of your moves in a solution. */
export const MAX_SOLUTION_MOVES = 3;
/** How deep each step of a solution is searched (as the review's closer look). */
export const SOLUTION_DEPTH = 16;

export type PuzzleKind = "win" | "safe";

export interface PuzzleDraft {
  kind: PuzzleKind;
  /** UCI: yours, the reply, yours… */
  solution: string[];
  /** First moves that count as right. */
  accepted: string[];
  /** The best move's score, from your view (other answers are measured against it). */
  best: Score;
}

/** True if the best line is the only good answer (lines best first, from the side to move's view). */
export function isOnlyMove(lines: readonly EngineLine[]): boolean {
  const [first, second] = lines;
  if (!first) return false;
  if (!second) return true; // the only legal move
  if (first.score.kind === "mate" && first.score.value > 0) {
    return !(second.score.kind === "mate" && second.score.value > 0);
  }
  return chances(first.score) - chances(second.score) >= UNIQUE_GAP;
}

/** True if a move scored `candidate` is as good as the best (`best`) for a safe-move puzzle (both your view). */
export function isSafeAnswer(best: Score, candidate: Score): boolean {
  // With a forced mate on the board, only a mate keeps it.
  if (best.kind === "mate" && best.value > 0) return candidate.kind === "mate" && candidate.value > 0;
  if (chances(best) - chances(candidate) > SAFE_MARGIN) return false;
  if (best.kind === "cp" && candidate.kind === "cp") {
    return (best.value - candidate.value) / 100 < SAFE_MARGIN_PAWNS;
  }
  return true;
}

/** The safe answers among the engine's lines (never the move played in the game). */
export function safeAnswers(lines: readonly EngineLine[], played: string): string[] {
  const best = lines[0];
  if (!best) return [];
  return lines.filter((l) => l.move !== played && isSafeAnswer(best.score, l.score)).map((l) => l.move);
}

function isMateInOne(score: Score): boolean {
  return score.kind === "mate" && score.value === 1;
}

/** True if the best line wins: a mate, or WIN_CHANCES or more. */
function wins(score: Score): boolean {
  return score.kind === "mate" ? score.value > 0 : chances(score) >= WIN_CHANCES;
}

export type BuildResult = { puzzle: PuzzleDraft } | { puzzle: null; reason: string };

/**
 * Builds the puzzle from the position before your move (`fen`), the engine's
 * best lines there (MultiPV, best first) and how your move was judged on a
 * closer look. The analyser extends a winning line.
 */
export async function buildPuzzle(
  fen: string,
  lines: readonly EngineLine[],
  played: string,
  quality: MoveQuality,
  analyser: Analyser,
  depth = SOLUTION_DEPTH,
): Promise<BuildResult> {
  const best = lines[0];
  if (!best) return { puzzle: null, reason: "The engine found no move here." };
  if (best.move === played) return { puzzle: null, reason: "On a closer look, your move was the best one." };
  // Mate in one: every mating move is right (as on lichess), however many there are.
  if (isMateInOne(best.score)) {
    const mates = lines.filter((l) => isMateInOne(l.score) && l.move !== played).map((l) => l.move);
    return { puzzle: { kind: "win", solution: [best.move], accepted: mates, best: best.score } };
  }
  if (best.move !== played && isOnlyMove(lines) && wins(best.score)) {
    return {
      puzzle: {
        kind: "win",
        solution: await winningLine(fen, best, analyser, depth),
        accepted: [best.move],
        best: best.score,
      },
    };
  }
  if (quality === "mistake" || quality === "blunder") {
    const accepted = safeAnswers(lines, played);
    if (accepted.length > 0) {
      return { puzzle: { kind: "safe", solution: [best.move], accepted, best: best.score } };
    }
  }
  return {
    puzzle: null,
    reason: "Several moves were about as good here, so it would not make a puzzle with a clear answer.",
  };
}

/**
 * The solution of a "Find the win" puzzle: your best move, the engine's reply,
 * and your next best move while it is the only good one, up to
 * MAX_SOLUTION_MOVES of yours. It stops at checkmate.
 */
async function winningLine(
  fen: string,
  first: EngineLine,
  analyser: Analyser,
  depth: number,
): Promise<string[]> {
  const solution = [first.move];
  let line = first;
  let game = playUci(newGame(fen), first.move, "fide");
  while (game && solution.length < MAX_SOLUTION_MOVES * 2 - 1) {
    const reply = line.pv[1];
    if (reply === undefined || positionFromFen(game.moves.at(-1)?.fenAfter ?? fen).isEnd()) break;
    const afterReply = playUci(game, reply, "fide");
    if (!afterReply) break;
    const next = await analyser.lines({
      startFen: fen,
      moves: afterReply.moves.map((m) => m.uci),
      depth,
      multiPv: 2,
    });
    const nextBest = next[0];
    // The last step of a mate is any mating move (the puzzle accepts them all).
    if (!nextBest || !(isMateInOne(nextBest.score) || isOnlyMove(next))) break;
    const afterNext = playUci(afterReply, nextBest.move, "fide");
    if (!afterNext) break;
    solution.push(reply, nextBest.move);
    game = afterNext;
    line = nextBest;
  }
  return solution;
}

/** The answer depth of a move outside the safe list: as deep as the review's first look. */
export const ANSWER_DEPTH = 14;

/**
 * Whether a move not on a safe-move puzzle's list is safe after all: the
 * engine looks at the position after it and compares with the best move's score.
 */
export async function checkSafeMove(
  fen: string,
  uci: string,
  best: Score,
  analyser: Analyser,
  depth = ANSWER_DEPTH,
): Promise<boolean> {
  const after = playUci(newGame(fen), uci, "fide");
  if (!after) return false;
  const pos = positionFromFen(after.moves[0]?.fenAfter ?? fen);
  if (pos.isCheckmate()) return true;
  const score: Score = pos.isEnd()
    ? { kind: "cp", value: 0 }
    : flip(
        (await analyser.lines({ startFen: fen, moves: [uci], depth, multiPv: 1 }))[0]?.score ?? {
          kind: "cp",
          value: 0,
        },
      );
  return isSafeAnswer(best, score);
}

/**
 * How good a move was. Moves are judged by how much they lower the mover's
 * winning chances, read from the engine's evaluation before and after the
 * move (the same curve as the eval bar, from lichess):
 *
 * - The bands are chess.com's, on a 0–100% scale of winning chances
 *   (https://support.chess.com/en/articles/8572705, read 2026-12-10):
 *   best = the engine's own first choice; excellent = loses under 2 points;
 *   good = under 5; inaccuracy = 5 or more; mistake = 10 or more;
 *   blunder = 20 or more. (lichess uses the same lines for inaccuracy and
 *   mistake but 15 for a blunder; the owner chose 20.)
 * - With mate scores, lichess's rules (lila modules/tree/src/main/Advice.scala):
 *   a mate created against the mover is an inaccuracy if they were already
 *   losing by more than 999 cp, a mistake beyond 700 cp, otherwise a
 *   blunder; a forced mate the mover had and lost is an inaccuracy if they
 *   are still more than 999 cp up, a mistake beyond 700 cp, otherwise a
 *   blunder. Other mate changes count as good.
 */
import type { Color } from "chessops";
import { type Score, winningChances } from "@/engine/uciInfo";
import { type Game, gameOutcome, positionFromFen } from "@/features/game/game";

export type MoveQuality = "best" | "excellent" | "good" | "inaccuracy" | "mistake" | "blunder";

/** The engine's view of a position: its best line's score (side to move) and first move. */
export interface PositionEval {
  score: Score;
  turn: Color;
  depth: number;
  best: string;
  /** The search of this position has ended (reached its depth or was stopped): no deeper result will come. */
  final?: boolean;
}

/**
 * A move is judged once both positions were searched at least this deep (or
 * their searches ended), and the judgement then never changes. Judging earlier
 * and re-judging as the search deepens made the mark flicker.
 */
export const JUDGE_DEPTH = 14;

/** Judging needs searches at least this deep on both sides of the move. */
export const MIN_JUDGE_DEPTH = 10;

/** What happened after the move when the game ended there. */
export type AfterMove = PositionEval | "checkmate" | "draw";

/** Lost winning chances in points of 0–100%, and the mark from that loss up (checked in order). */
const BANDS: [points: number, quality: MoveQuality][] = [
  [20, "blunder"],
  [10, "mistake"],
  [5, "inaccuracy"],
  [2, "good"],
];

/** Score from the mover's point of view. `after` is the opponent's position, so it is negated. */
function moverScoreAfter(after: PositionEval): Score {
  return { kind: after.score.kind, value: -after.score.value };
}

function cpOrZero(score: Score): number {
  return score.kind === "cp" ? score.value : 0;
}

function mateJudgement(before: Score, after: Score): MoveQuality | null {
  const mateBefore = before.kind === "mate" ? before.value : null;
  const mateAfter = after.kind === "mate" ? after.value : null;
  // A mate created against the mover.
  if (mateBefore === null && mateAfter !== null && mateAfter < 0) {
    const prev = cpOrZero(before);
    return prev < -999 ? "inaccuracy" : prev < -700 ? "mistake" : "blunder";
  }
  // A forced mate the mover had, lost (or turned into a mate against them).
  if (mateBefore !== null && mateBefore > 0 && (mateAfter === null || mateAfter < 0)) {
    const now = cpOrZero(after);
    return now > 999 ? "inaccuracy" : now > 700 ? "mistake" : "blunder";
  }
  return null;
}

/** Judges the move `played` (UCI) from the position `before`, given what the engine saw after it. */
export function judgeMove(before: PositionEval, after: AfterMove, played: string): MoveQuality | null {
  if (before.depth < MIN_JUDGE_DEPTH) return null;
  if (after === "checkmate") return "best"; // nothing beats mating
  if (played === before.best) return "best";
  const beforeScore = before.score;
  const afterScore: Score = after === "draw" ? { kind: "cp", value: 0 } : moverScoreAfter(after);
  if (after !== "draw" && after.depth < MIN_JUDGE_DEPTH) return null;

  if (beforeScore.kind === "cp" && afterScore.kind === "cp") {
    // Winning chances run from -1 to +1, so half the difference, times 100, is the loss in points of 0–100%.
    const lostPoints = 50 * (winningChances(beforeScore) - winningChances(afterScore));
    return BANDS.find(([points]) => lostPoints >= points)?.[1] ?? "excellent";
  }
  return mateJudgement(beforeScore, afterScore) ?? "good";
}

export const QUALITY_LABEL: Record<
  MoveQuality,
  { symbol: string; name: string; word: string; color: string }
> = {
  best: { symbol: "★", name: "Best move", word: "Best", color: "#0ca678" },
  excellent: { symbol: "!", name: "Excellent move", word: "Excellent", color: "#37b24d" },
  good: { symbol: "✓", name: "Good move", word: "Good", color: "#74b816" },
  inaccuracy: { symbol: "?!", name: "Inaccuracy", word: "Inaccuracy", color: "#f59f00" },
  mistake: { symbol: "?", name: "Mistake", word: "Mistake", color: "#f76707" },
  blunder: { symbol: "??", name: "Blunder", word: "Blunder", color: "#e03131" },
};

/** Positions are the same for evaluation when pieces, side to move, castling and en passant match. */
export function positionKey(fen: string): string {
  return fen.split(" ").slice(0, 4).join(" ");
}

/** Identifies a move by its position and the move itself (the same move from the same position). */
export function moveKey(fenBefore: string, uci: string): string {
  return `${positionKey(fenBefore)}|${uci}`;
}

function settled(e: PositionEval | undefined, judgeDepth: number): e is PositionEval {
  return e !== undefined && (e.final === true || e.depth >= judgeDepth);
}

/**
 * New judgements for moves of `game` whose two positions are settled (searched
 * to `judgeDepth` or finished) and which are not judged yet. Existing
 * judgements are never changed.
 */
export function newJudgements(
  game: Game,
  evals: Readonly<Record<string, PositionEval>>,
  judged: Readonly<Record<string, MoveQuality>>,
  judgeDepth = JUDGE_DEPTH,
): Record<string, MoveQuality> {
  const found: Record<string, MoveQuality> = {};
  game.moves.forEach((move, i) => {
    const fenBefore = i === 0 ? game.startFen : (game.moves[i - 1]?.fenAfter ?? "");
    const key = moveKey(fenBefore, move.uci);
    if (key in judged) return;
    const before = evals[positionKey(fenBefore)];
    if (!settled(before, judgeDepth)) return;
    let after: AfterMove | undefined = evals[positionKey(move.fenAfter)];
    if (!after) {
      const ended = gameOutcome(positionFromFen(move.fenAfter));
      if (ended) after = ended.kind === "checkmate" ? "checkmate" : "draw";
    } else if (!settled(after, judgeDepth)) {
      return;
    }
    if (!after) return;
    const quality = judgeMove(before, after, move.uci);
    if (quality) found[key] = quality;
  });
  return found;
}

/** `color`'s moves in `game` with their (frozen) judgements; null for the other side's or unjudged moves. */
export function judgeGame(
  game: Game,
  judged: Readonly<Record<string, MoveQuality>>,
  color: Color,
): (MoveQuality | null)[] {
  const firstMover = positionFromFen(game.startFen).turn;
  return game.moves.map((move, i) => {
    const mover = (i % 2 === 0) === (firstMover === "white") ? "white" : "black";
    if (mover !== color) return null;
    const fenBefore = i === 0 ? game.startFen : (game.moves[i - 1]?.fenAfter ?? "");
    return judged[moveKey(fenBefore, move.uci)] ?? null;
  });
}

/**
 * Which move gets the badge on the board: on the live board only your move
 * while it is the last one played (the badge goes once the opponent replies);
 * when looking back, the move being looked at (`shownPly` moves played). -1 for none.
 */
export function badgeMoveIndex(
  qualities: readonly (MoveQuality | null)[],
  shownPly: number,
  live: boolean,
): number {
  const index = live ? qualities.length - 1 : shownPly - 1;
  return index >= 0 && qualities[index] ? index : -1;
}

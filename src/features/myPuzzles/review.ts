/**
 * The review of a game against the computer: the 2–3 moments that cost you
 * most, each with a sentence that says why and, where it makes a good one, a
 * puzzle to practise it.
 *
 * 1. Every position of the game is searched to REVIEW_DEPTH (the depth move
 *    feedback judges at) and your moves are judged as move feedback judges
 *    them (moveQuality.ts). One engine at one depth for the whole game, so
 *    the review is consistent and repeatable.
 * 2. The candidates are ranked (turningPoints.ts). In rank order, each one is
 *    looked at again, deeper (RECHECK_DEPTH, the best RECHECK_LINES lines):
 *    it is kept only if it is still a mistake or worse (10% of winning
 *    chances or 1.5 pawns, moveQuality's line), or a missed mate. Kept ones
 *    must be MIN_GAP_PLIES apart, up to MAX_MOMENTS.
 * 3. Each kept moment gets its explanation and, if it makes one, its puzzle
 *    (puzzleBuilder.ts).
 */
import type { Color } from "chessops";
import type { Score } from "@/engine/uciInfo";
import { lineToSan } from "@/features/analysis/analysis";
import {
  type AfterMove,
  judgeMove,
  LINE_PLIES,
  type MoveQuality,
  materialLost,
  newJudgements,
  type PositionEval,
  positionKey,
} from "@/features/analysis/moveQuality";
import { type Game, gameOutcome, type PlayedMove, positionFromFen } from "@/features/game/game";
import type { NewPersonalPuzzle_Deserialize } from "@/lib/bindings";
import type { Analyser, EngineLine } from "./analyser";
import { type Explanation, explainForPuzzle } from "./explain";
import { buildPuzzle, type PuzzleDraft } from "./puzzleBuilder";
import {
  type Candidate,
  chances,
  farEnough,
  findCandidates,
  MAX_MOMENTS,
  missedMate,
  scoreAfterMove,
} from "./turningPoints";

/** Every position is searched this deep first (as move feedback judges moves). */
export const REVIEW_DEPTH = 14;
/** Each candidate is looked at again this deep… */
export const RECHECK_DEPTH = 16;
/** …with this many of the best lines (for the puzzle's answers). */
export const RECHECK_LINES = 5;

export interface Moment {
  /** Your move's index in the game (plies before it). */
  ply: number;
  /** The position before your move (you to move). */
  fen: string;
  move: PlayedMove;
  /** "14." or "14…": your move's number as it is written. */
  moveNumber: string;
  /** The opponent's move just before, if any. */
  lastMove: PlayedMove | null;
  quality: MoveQuality;
  best: { uci: string; san: string };
  /** Your view, after the closer look. */
  scoreBefore: Score;
  scoreAfter: Score;
  chancesBefore: number;
  chancesAfter: number;
  lost: number;
  materialLost: number;
  mateMissed: number | null;
  theme: "mate" | "win" | "material" | "position";
  explanation: Explanation;
  /** The best lines there (your view), as the puzzle was made from them. */
  lines: { move: string; score: Score }[];
  depth: number;
  /** The puzzle, or why there is none. */
  puzzle: PuzzleDraft | null;
  noPuzzleReason: string | null;
}

export interface ReviewProgress {
  /** "positions": the first look at every position; "moments": the closer look at the candidates. */
  stage: "positions" | "moments";
  done: number;
  total: number;
}

export interface ReviewOptions {
  onProgress?: (progress: ReviewProgress) => void;
  depth?: number;
  recheckDepth?: number;
}

const toEval = (line: EngineLine, turn: Color): PositionEval => ({
  score: line.score,
  turn,
  depth: line.depth,
  best: line.move,
  line: line.pv.slice(0, LINE_PLIES),
  final: true,
});

/** The engine's view of every position of `game` that is not over, by positionKey. */
export async function analyseGame(
  game: Game,
  analyser: Analyser,
  depth: number,
  onProgress: (done: number, total: number) => void = () => undefined,
): Promise<Record<string, PositionEval>> {
  const fens = [game.startFen, ...game.moves.map((m) => m.fenAfter)];
  const evals: Record<string, PositionEval> = {};
  onProgress(0, fens.length);
  for (const [i, fen] of fens.entries()) {
    const pos = positionFromFen(fen);
    const key = positionKey(fen);
    if (!pos.isEnd() && !(key in evals)) {
      const moves = game.moves.slice(0, i).map((m) => m.uci);
      const [best] = await analyser.lines({ startFen: game.startFen, moves, depth, multiPv: 1 });
      if (best) evals[key] = toEval(best, pos.turn);
    }
    onProgress(i + 1, fens.length);
  }
  return evals;
}

/** "14." for White's 14th move, "14…" for Black's. */
export function moveNumber(fen: string): string {
  const pos = positionFromFen(fen);
  return `${pos.fullmoves}${pos.turn === "white" ? "." : "…"}`;
}

/** The closer look at one candidate: still a turning point? Then its moment. */
async function lookCloser(
  game: Game,
  candidate: Candidate,
  analyser: Analyser,
  depth: number,
): Promise<Moment | null> {
  const { fenBefore: fen, move, ply } = candidate;
  const turn = positionFromFen(fen).turn;
  const lines = await analyser.lines({ startFen: fen, moves: [], depth, multiPv: RECHECK_LINES });
  const best = lines[0];
  if (!best) return null;
  const ended = gameOutcome(positionFromFen(move.fenAfter));
  let after: AfterMove;
  if (ended) {
    after = ended.kind === "checkmate" ? "checkmate" : "draw";
  } else {
    const [reply] = await analyser.lines({ startFen: fen, moves: [move.uci], depth, multiPv: 1 });
    if (!reply) return null;
    after = toEval(reply, turn === "white" ? "black" : "white");
  }
  const lost = typeof after === "string" ? 0 : materialLost(fen, move.uci, after.line);
  const judged = judgeMove(toEval(best, turn), after, move.uci, lost);
  const scoreBefore = best.score;
  const scoreAfter = scoreAfterMove(after);
  const mateMissed = missedMate(scoreBefore, scoreAfter);
  if (judged !== "mistake" && judged !== "blunder" && mateMissed === null) return null;

  // A miss stays a miss (it needs the opponent's move before to be seen); otherwise the closer look decides.
  const quality: MoveQuality = candidate.quality === "miss" ? "miss" : (judged ?? candidate.quality);
  const built = await buildPuzzle(fen, lines, move.uci, judged ?? candidate.quality, analyser, depth);
  const chancesBefore = chances(scoreBefore);
  const chancesAfter = chances(scoreAfter);
  const bestSan = lineToSan(fen, [best.move])[0] ?? best.move;
  const theme: Moment["theme"] =
    mateMissed !== null ? "mate" : built.puzzle?.kind === "win" ? "win" : lost >= 1 ? "material" : "position";
  return {
    ply,
    fen,
    move,
    moveNumber: moveNumber(fen),
    lastMove: ply > 0 ? (game.moves[ply - 1] ?? null) : null,
    quality,
    best: { uci: best.move, san: bestSan },
    scoreBefore,
    scoreAfter,
    chancesBefore,
    chancesAfter,
    lost: Math.max(0, chancesBefore - chancesAfter),
    materialLost: lost,
    mateMissed,
    theme,
    explanation: explainForPuzzle({
      fen,
      playedSan: move.san,
      bestSan,
      scoreBefore,
      scoreAfter,
      chancesBefore,
      chancesAfter,
      coach: { fenBefore: fen, played: move.uci, before: toEval(best, turn), after },
    }),
    lines: lines.map((l) => ({ move: l.move, score: l.score })),
    depth,
    puzzle: built.puzzle,
    noPuzzleReason: built.puzzle ? null : built.reason,
  };
}

/** Reviews `game` for the player of `you`: its turning points, in game order. */
export async function reviewGame(
  game: Game,
  you: Color,
  analyser: Analyser,
  options: ReviewOptions = {},
): Promise<Moment[]> {
  const depth = options.depth ?? REVIEW_DEPTH;
  const progress = options.onProgress ?? (() => undefined);
  const evals = await analyseGame(game, analyser, depth, (done, total) =>
    progress({ stage: "positions", done, total }),
  );
  const judgements = newJudgements(game, evals, {}, depth);
  const ranked = findCandidates(game, you, evals, judgements);
  const moments: Moment[] = [];
  progress({ stage: "moments", done: 0, total: Math.min(ranked.length, MAX_MOMENTS) });
  for (const candidate of ranked) {
    if (moments.length >= MAX_MOMENTS) break;
    if (!farEnough(moments, candidate.ply)) continue;
    const moment = await lookCloser(game, candidate, analyser, options.recheckDepth ?? RECHECK_DEPTH);
    if (moment) {
      moments.push(moment);
      progress({ stage: "moments", done: moments.length, total: Math.min(ranked.length, MAX_MOMENTS) });
    }
  }
  return moments.sort((a, b) => a.ply - b.ply);
}

/** Where a puzzle comes from: the game and its opponent. */
export interface PuzzleSource {
  gameId: string | null;
  startedAt: number | null;
  /** "Stockfish 19 · Level 3". */
  opponent: string;
}

/** A moment's puzzle, as the database keeps it (null if the moment has none). */
export function toNewPuzzle(
  moment: Moment,
  source: PuzzleSource,
  engine: string,
): NewPersonalPuzzle_Deserialize | null {
  const puzzle = moment.puzzle;
  if (!puzzle) return null;
  return {
    gameId: source.gameId,
    gameStartedAt: source.startedAt,
    opponent: source.opponent,
    ply: moment.ply,
    fen: moment.fen,
    lastMove: moment.lastMove?.uci ?? null,
    lastMoveSan: moment.lastMove?.san ?? null,
    played: moment.move.uci,
    kind: puzzle.kind,
    solution: puzzle.solution,
    accepted: puzzle.accepted,
    evalsJson: JSON.stringify({
      best: moment.scoreBefore,
      played: moment.scoreAfter,
      lines: moment.lines,
      depth: moment.depth,
    }),
    wcLost: Math.min(1, Math.max(0, Math.round(moment.lost * 1000) / 1000)),
    materialLost: Math.max(-64, Math.min(64, Math.round(moment.materialLost))),
    theme: moment.theme,
    explanationKey: moment.explanation.key,
    explanationParamsJson: JSON.stringify(moment.explanation.params),
    explanationText: moment.explanation.text,
    engine,
    depth: moment.depth,
  };
}

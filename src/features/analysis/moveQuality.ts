/**
 * How good a move was, from the engine's evaluation of the position before
 * and after it (and the engine's best move):
 *
 * - **Best**: the engine's own first choice.
 * - Otherwise the worse of two measures:
 *   1. **Winning chances lost**, on a 0–100 scale with lichess's curve (the
 *      eval bar's): good from 2 points, inaccuracy from 5, mistake from 10,
 *      blunder from 15. These are lichess's lines (lila Advice.scala: 0.1 / 0.2
 *      / 0.3 on its -1..1 scale); on 518 analysed lichess games they reproduce
 *      lichess's own marks for 99.7% of moves (lichessDataset.test.ts).
 *   2. **Pawns lost**: inaccuracy from 0.8, mistake from 1.5, blunder from 3
 *      (a piece). Winning chances barely move once a side is far ahead, so on
 *      their own they called a hung knight at +13 "excellent"; material given
 *      away is never good, however far ahead you are, and hanging a piece is
 *      a blunder as chess players use the word (owner's rules, 2026-12-10).
 *      Beyond ±15 pawns the game is won either way and the engine's numbers
 *      swing by pawns between depths, so evaluations are capped there for
 *      this measure.
 * - **A piece given away** (3+ material points lost for good along the
 *   engine's line after the move) makes a bad move (1.5+ pawns) a blunder:
 *   in a lost position the engine's number moves less than the material.
 * - **Miss** (as on chess.com): the opponent's previous move was a mistake or
 *   blunder, and this move, an inaccuracy or mistake, let part of that gift
 *   go while leaving the mover no worse off than before the opponent's error.
 *   A blunder stays a blunder.
 * - With mate scores, lichess's rules (lila Advice.scala): a mate created
 *   against the mover is an inaccuracy if they were already losing by more
 *   than 999 cp, a mistake beyond 700 cp, otherwise a blunder; a forced mate
 *   the mover had and lost is an inaccuracy if they are still more than 999 cp
 *   up, a mistake beyond 700 cp, otherwise a blunder. Other mate changes count
 *   as good.
 */
import type { Color } from "chessops";
import { parseUci } from "chessops/util";
import { type Score, winningChances } from "@/engine/uciInfo";
import { type Game, gameOutcome, positionFromFen } from "@/features/game/game";

export type MoveQuality = "best" | "excellent" | "good" | "inaccuracy" | "miss" | "mistake" | "blunder";

/** Moves (plies) of the engine's best line that are kept: enough for the coach to see what it wins or loses. */
export const LINE_PLIES = 8;

/** The engine's view of a position: its best line's score (side to move) and first move. */
export interface PositionEval {
  score: Score;
  turn: Color;
  depth: number;
  best: string;
  /** The engine's best line from here (UCI, up to LINE_PLIES moves), when known. */
  line?: string[];
  /** The search completed at the requested depth. */
  final?: boolean;
}

/** Material points: pawn 1, knight and bishop 3, rook 5, queen 9. */
const PIECE_VALUE: Record<string, number> = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 0 };

function materialBalance(pos: ReturnType<typeof positionFromFen>, side: Color): number {
  let balance = 0;
  for (const square of pos.board.occupied) {
    const piece = pos.board.get(square);
    if (piece) balance += (piece.color === side ? 1 : -1) * (PIECE_VALUE[piece.role] ?? 0);
  }
  return balance;
}

/**
 * Material the mover loses for good: their move `played` from `fenBefore`,
 * then the opponent's best reply and the mover's best answer from `line` (the
 * engine's line after the move). 5 when a rook is simply taken, 0 for a fair trade.
 */
export function materialLost(fenBefore: string, played: string, line: readonly string[] = []): number {
  const pos = positionFromFen(fenBefore);
  const mover = pos.turn;
  const start = materialBalance(pos, mover);
  for (const uci of [played, ...line.slice(0, 2)]) {
    const move = parseUci(uci);
    if (!move || !pos.isLegal(move)) break;
    pos.play(move);
  }
  return start - materialBalance(pos, mover);
}

/**
 * A move is judged once both positions were searched at least this deep (or
 * their searches completed at the requested depth), and the judgement then never changes. Judging earlier
 * and re-judging as the search deepens made the mark flicker.
 */
export const JUDGE_DEPTH = 14;

/** Judging needs searches at least this deep on both sides of the move. */
export const MIN_JUDGE_DEPTH = 7;

export function moveFeedbackEnabled(settings: { showMoveFeedback: boolean; analysisDepth: number }): boolean {
  return settings.showMoveFeedback && settings.analysisDepth >= MIN_JUDGE_DEPTH;
}

/** What happened after the move when the game ended there. */
export type AfterMove = PositionEval | "checkmate" | "draw";

/** Lost winning chances in points of 0–100%, and the mark from that loss up (checked in order). */
const BANDS: [points: number, quality: MoveQuality][] = [
  [15, "blunder"],
  [10, "mistake"],
  [5, "inaccuracy"],
  [2, "good"],
];

/**
 * Pawns given away, and the mark from that loss up: material counts even when
 * far ahead. Hanging a piece (3 pawns) is a blunder, as chess players use the
 * word, even when the game stays won (owner's rule, 2026-12-10).
 */
const MISTAKE_PAWNS = 1.5;
const PAWN_BANDS: [pawns: number, quality: MoveQuality][] = [
  [3, "blunder"],
  [MISTAKE_PAWNS, "mistake"],
  [0.8, "inaccuracy"],
];

/** Material lost for good from here (a knight or bishop) makes a bad move a blunder. */
const HUNG_PIECE = 3;

/** Beyond ±15 pawns the game is decided and engine numbers are noisy: pawns lost are counted up to here. */
const PAWN_CAP_CP = 1500;

/** From least to most serious (a miss is decided afterwards, from an inaccuracy or mistake). */
const SEVERITY: readonly MoveQuality[] = ["best", "excellent", "good", "inaccuracy", "mistake", "blunder"];

function worse(a: MoveQuality, b: MoveQuality): MoveQuality {
  return SEVERITY.indexOf(a) >= SEVERITY.indexOf(b) ? a : b;
}

/** Pawns the mover gave away, from centipawn scores in the mover's view (capped at ±15 pawns). */
function pawnsLost(beforeCp: number, afterCp: number): number {
  const cap = (cp: number) => Math.max(-PAWN_CAP_CP, Math.min(PAWN_CAP_CP, cp));
  return (cap(beforeCp) - cap(afterCp)) / 100;
}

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
export function judgeMove(
  before: PositionEval,
  after: AfterMove,
  played: string,
  /** Material the move loses for good (materialLost), if known. */
  lostMaterial = 0,
): MoveQuality | null {
  if (before.depth < MIN_JUDGE_DEPTH) return null;
  if (after === "checkmate") return "best"; // nothing beats mating
  if (played === before.best) return "best";
  const beforeScore = before.score;
  const afterScore: Score = after === "draw" ? { kind: "cp", value: 0 } : moverScoreAfter(after);
  if (after !== "draw" && after.depth < MIN_JUDGE_DEPTH) return null;

  if (beforeScore.kind === "cp" && afterScore.kind === "cp") {
    // Winning chances run from -1 to +1, so half the difference, times 100, is the loss in points of 0–100%.
    // Uncapped, as lichess judges moves (the eval bar caps at ±10 pawns).
    const lostPoints =
      50 *
      (winningChances(beforeScore, Number.POSITIVE_INFINITY) -
        winningChances(afterScore, Number.POSITIVE_INFINITY));
    const byChances = BANDS.find(([points]) => lostPoints >= points)?.[1] ?? "excellent";
    const lostPawns = pawnsLost(beforeScore.value, afterScore.value);
    const byPawns = PAWN_BANDS.find(([pawns]) => lostPawns >= pawns)?.[1] ?? "excellent";
    // A piece given away for nothing is a blunder, when the engine agrees the move was bad
    // (a lost position moves the engine's number less than the material: 31.Ra2 lost a rook, "2.97 pawns").
    const byMaterial = lostMaterial >= HUNG_PIECE && lostPawns >= MISTAKE_PAWNS ? "blunder" : "excellent";
    return worse(worse(byChances, byPawns), byMaterial);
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
  miss: { symbol: "✕", name: "Miss: the opponent's mistake went unpunished", word: "Miss", color: "#d6336c" },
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

/** The position was searched deeply enough (or to the end) for its moves to be judged. */
export function settled(e: PositionEval | undefined, judgeDepth: number): e is PositionEval {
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
    const lost = typeof after === "string" ? 0 : materialLost(fenBefore, move.uci, after.line);
    const quality = judgeMove(before, after, move.uci, lost);
    if (!quality) return;
    found[key] = isMiss(game, i, quality, after, evals, { ...judged, ...found }) ? "miss" : quality;
  });
  return found;
}

/**
 * A miss: the opponent's move just before was a mistake or blunder, this move
 * (an inaccuracy or mistake) let part of that gift go, and the mover is still
 * no worse off than before the opponent's error.
 */
function isMiss(
  game: Game,
  i: number,
  quality: MoveQuality,
  after: AfterMove,
  evals: Readonly<Record<string, PositionEval>>,
  judged: Readonly<Record<string, MoveQuality>>,
): boolean {
  if ((quality !== "inaccuracy" && quality !== "mistake") || i === 0 || typeof after === "string")
    return false;
  const theirMove = game.moves[i - 1];
  const beforeTheirs = i === 1 ? game.startFen : (game.moves[i - 2]?.fenAfter ?? "");
  if (!theirMove) return false;
  const theirs = judged[moveKey(beforeTheirs, theirMove.uci)];
  if (theirs !== "mistake" && theirs !== "blunder") return false;
  const earlier = evals[positionKey(beforeTheirs)]; // the opponent to move, before their error
  if (!earlier) return false;
  // Both positions have the opponent to move: compare their chances, lower is better for the mover.
  return winningChances(after.score) <= winningChances(earlier.score);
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

/**
 * Trying moves on a question step ("Can White win?"): while the question is
 * open the board is free, and the learner plays legal moves for both sides,
 * in turn, from the lesson's position. Each move gets the mark games give it
 * (moveQuality.ts: ★ best, ! excellent, ✓ good, ?! inaccuracy, ✕ miss, ?
 * mistake, ?? blunder), judged from Stockfish's evaluations of the positions
 * before and after it at the lessons' depth (verdict.ts), each searched from
 * a fresh start. The evaluation itself is never shown: a 0.0 would give the
 * answer away.
 *
 * The moves follow the rules of the game, positions only (checkmate,
 * stalemate, a dead position end it; repetition and the 50-move rule do
 * not, as on the analysis board). Pure: the store asks Stockfish
 * (drawsStore.ts) one position at a time.
 */
import {
  type MoveQuality,
  moveKey,
  newJudgements,
  type PositionEval,
  positionKey,
} from "@/features/analysis/moveQuality";
import {
  type Game,
  gameOutcome,
  newGame,
  playMove,
  positionFromFen,
  type Role,
  type SquareName,
} from "@/features/game/game";
import { DRAWS_DEPTH, type Evaluation } from "./verdict";

export interface TrySession {
  /** The moves tried, from the lesson's position. */
  game: Game;
  /** Stockfish's view of each position met, by positionKey: kept when going back to the position. */
  evals: Record<string, PositionEval>;
  /** Positions Stockfish gave no score for (moves from or to them get no mark), by positionKey. */
  unscored: string[];
  /** Each move's mark once both its positions are known, by moveKey: decided once, never changed. */
  judged: Record<string, MoveQuality>;
}

export function startTry(fen: string): TrySession {
  return { game: newGame(fen), evals: {}, unscored: [], judged: {} };
}

/** Whether the position is over by the rules (mate, stalemate, a dead position). */
export function positionOver(fen: string): boolean {
  return gameOutcome(positionFromFen(fen)) !== null;
}

/**
 * What a learner can do with a question's position: play on ("play"); play on
 * in a dead position, where no mate can ever come ("dead": FIDE Laws 5.2.2,
 * moves get no mark, since none is better than another); or nothing, as the
 * side to move has no legal move ("none": checkmate or stalemate).
 */
export function tryKind(fen: string): "play" | "dead" | "none" {
  const pos = positionFromFen(fen);
  if (pos.isCheckmate() || pos.isStalemate()) return "none";
  return pos.isInsufficientMaterial() ? "dead" : "play";
}

/** Marks the moves whose positions are known (the evaluations are final: searched to the lessons' depth). */
function judge(session: TrySession): TrySession {
  const found = newJudgements(session.game, session.evals, session.judged, DRAWS_DEPTH);
  return Object.keys(found).length === 0 ? session : { ...session, judged: { ...session.judged, ...found } };
}

/** Back to the lesson's position: no moves; what Stockfish said about each position is kept. */
export function backToPosition(session: TrySession): TrySession {
  if (session.game.moves.length === 0) return session;
  return { ...session, game: newGame(session.game.startFen), judged: {} };
}

/** The move played by the side to move, if it is legal there (a pawn reaching the last rank needs `promotion`); null if not. */
export function tryMove(
  session: TrySession,
  from: SquareName,
  to: SquareName,
  promotion?: Role,
): TrySession | null {
  const game = playMove(session.game, from, to, promotion, "explore");
  return game ? judge({ ...session, game }) : null;
}

/** The positions of the line: the lesson's, then the one after each move. */
function positions(game: Game): string[] {
  return [game.startFen, ...game.moves.map((m) => m.fenAfter)];
}

/**
 * The next position Stockfish must look at for a mark (the moves leading to
 * it from the lesson's position), in the order played; null when none: no
 * moves yet, or every position is known, unscored or over by the rules.
 */
export function nextToEvaluate(session: TrySession): { moves: string[]; key: string } | null {
  const { game } = session;
  if (game.moves.length === 0) return null;
  const fens = positions(game);
  for (const [i, fen] of fens.entries()) {
    const key = positionKey(fen);
    if (key in session.evals || session.unscored.includes(key)) continue;
    if (positionOver(fen)) continue; // the mark comes from the rules: a mate is best, a draw scores 0
    return { moves: game.moves.slice(0, i).map((m) => m.uci), key };
  }
  return null;
}

/** Stockfish's evaluation of the position `key`, and the marks it completes. */
export function withEvaluation(session: TrySession, key: string, e: Evaluation): TrySession {
  if (key in session.evals || session.unscored.includes(key)) return session;
  if (!e.score) return { ...session, unscored: [...session.unscored, key] };
  const view: PositionEval = {
    score: e.score,
    turn: e.turn,
    depth: DRAWS_DEPTH,
    best: e.best ?? "",
    line: [...(e.line ?? [])],
    final: true,
  };
  return judge({ ...session, evals: { ...session.evals, [key]: view } });
}

/** Each move's mark, in the order played (null: not known yet, or none). */
export function marksOf(session: TrySession): (MoveQuality | null)[] {
  const fens = positions(session.game);
  return session.game.moves.map((m, i) => session.judged[moveKey(fens[i] ?? "", m.uci)] ?? null);
}

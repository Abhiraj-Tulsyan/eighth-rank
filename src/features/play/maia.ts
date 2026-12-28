/**
 * Maia, the human-like opponent (docs/maia.md): for a rating, how likely
 * players of that rating are to choose each move. The network runs in Rust
 * (src-tauri/src/maia.rs); the rules of chess and the choice of a move are here.
 */
import { legalMoves } from "@/features/coach/threats";
import { type Game, positionFromFen, standardUci } from "@/features/game/game";
import { commands } from "@/lib/bindings";

/** The ratings offered: those of the players it learned from. */
export const MAIA_RATINGS: readonly number[] = [
  600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2400, 2600,
];
export const DEFAULT_MAIA_RATING = 1000;
/** It answers in milliseconds; a move at once feels strange. */
export const MAIA_MIN_THINK_MS = 700;
/** Loading its file and answering takes about 1.5 s on a slow phone. */
const MAIA_TIMEOUT_MS = 20_000;

export const isMaiaRating = (v: unknown): v is number => MAIA_RATINGS.includes(v as number);
export const maiaName = (rating: number): string => `Maia ${rating}`;

interface HumanMove {
  uci: string;
  /** 0–1: the share of players Maia expects to choose it. */
  chance: number;
}

/** Maia's question for the position after `ply` moves: the last eight positions and the legal moves. */
export function maiaQuestion(game: Game, ply: number): { fens: string[]; moves: string[] } {
  const fens = [game.startFen, ...game.moves.slice(0, ply).map((m) => m.fenAfter)];
  const pos = positionFromFen(fens[ply] as string);
  return { fens: fens.slice(-8), moves: legalMoves(pos).map((m) => standardUci(pos, m)) };
}

/** What players of `rating` choose after `ply` moves, the likeliest first. */
export async function humanMoves(game: Game, ply: number, rating: number): Promise<HumanMove[]> {
  const { fens, moves } = maiaQuestion(game, ply);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    const error = new Error("Maia did not answer. Take your move back or start a new game to ask it again.");
    timer = setTimeout(() => reject(error), MAIA_TIMEOUT_MS);
  });
  const answer = await Promise.race([commands.maiaAnswer(fens, moves, rating), late]).finally(() =>
    clearTimeout(timer),
  );
  return moves.map((uci, i) => ({ uci, chance: answer.moves[i] ?? 0 })).sort((a, b) => b.chance - a.chance);
}

/**
 * Maia's move: drawn by those chances, as people differ. Always taking the
 * likeliest would be a stronger player who repeats itself (docs/maia.md).
 */
export async function maiaMove(game: Game, rating: number, random = Math.random): Promise<string | null> {
  const moves = await humanMoves(game, game.moves.length, rating);
  let left = random() * moves.reduce((sum, m) => sum + m.chance, 0);
  for (const { uci, chance } of moves) {
    left -= chance;
    if (left < 0) return uci;
  }
  return moves[0]?.uci ?? null;
}

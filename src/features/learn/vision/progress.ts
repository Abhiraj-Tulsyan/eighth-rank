/**
 * Progress in a Board vision drill, from its saved answers: the summary
 * (accuracy, median time), and per square for the heat map.
 */
import type { Color, SquareName } from "@/features/game/game";
import type { VisionAnswer } from "@/lib/bindings";
import { squaresOfItem } from "./drills";
import { median, type PastAnswer } from "./selection";
import { ALL_SQUARES } from "./squares";

/** The answers from one side, as the question selection reads them (oldest first). */
export function historyFor(answers: readonly VisionAnswer[], side: Color): PastAnswer[] {
  return answers
    .filter((a) => a.side === side)
    .map((a) => ({ target: a.target, correct: a.correct, ms: a.ms, review: a.review }));
}

export interface Summary {
  answers: number;
  correct: number;
  /** 0–1; null with no answers. */
  accuracy: number | null;
  medianMs: number | null;
}

export function summarise(answers: readonly { correct: boolean; ms: number }[]): Summary {
  const correct = answers.filter((a) => a.correct).length;
  return {
    answers: answers.length,
    correct,
    accuracy: answers.length === 0 ? null : correct / answers.length,
    medianMs: median(answers.map((a) => a.ms)),
  };
}

/**
 * Per square: the answers about it. A diagonal's answers count for each of
 * its squares, so the heat map shows where on the board the diagonals are hard.
 */
export function squareStats(answers: readonly { target: string; correct: boolean; ms: number }[]) {
  const by = new Map<SquareName, { correct: boolean; ms: number }[]>();
  for (const a of answers) {
    for (const sq of squaresOfItem(a.target)) by.set(sq, [...(by.get(sq) ?? []), a]);
  }
  return new Map<SquareName, Summary>(
    ALL_SQUARES.filter((sq) => by.has(sq)).map((sq) => [sq, summarise(by.get(sq) ?? [])]),
  );
}

export type HeatKind = "accuracy" | "speed";

/**
 * One blue, light to dark (a sequential scale): the darker a square, the more
 * trouble it gives: more misses, or slower than your usual time.
 */
export const HEAT_STEPS = ["#b6d5f8", "#6aabf1", "#257de0", "#1b64be", "#0e3d7e"] as const;

/** What each step means, lightest first, for the legend. */
export const HEAT_LEGEND: Record<HeatKind, readonly string[]> = {
  accuracy: ["95% or more", "85–94%", "70–84%", "50–69%", "under 50%"],
  speed: ["much faster than usual", "a little faster", "a little slower", "slower", "much slower than usual"],
};

/** The step (0 lightest … 4 darkest) of a square's accuracy. */
export function accuracyStep(accuracy: number): number {
  if (accuracy >= 0.95) return 0;
  if (accuracy >= 0.85) return 1;
  if (accuracy >= 0.7) return 2;
  if (accuracy >= 0.5) return 3;
  return 4;
}

/** The step of a square's median time compared with your usual (median) time. */
export function speedStep(medianMs: number, usualMs: number): number {
  const ratio = usualMs > 0 ? medianMs / usualMs : 1;
  if (ratio <= 0.8) return 0;
  if (ratio <= 1) return 1;
  if (ratio <= 1.25) return 2;
  if (ratio <= 1.6) return 3;
  return 4;
}

/** "1.4 s". */
export function seconds(ms: number | null): string {
  return ms === null ? "–" : `${(ms / 1000).toFixed(1)} s`;
}

/** "87%". */
export function percent(accuracy: number | null): string {
  return accuracy === null ? "–" : `${Math.round(accuracy * 100)}%`;
}

/** The squares with the lowest accuracy (then the slowest), at most `count`, each answered at least twice. */
export function weakestSquares(stats: Map<SquareName, Summary>, count: number): SquareName[] {
  return [...stats]
    .filter(([, s]) => s.answers >= 2 && (s.accuracy ?? 1) < 1)
    .sort(([, a], [, b]) => (a.accuracy ?? 1) - (b.accuracy ?? 1) || (b.medianMs ?? 0) - (a.medianMs ?? 0))
    .slice(0, count)
    .map(([sq]) => sq);
}

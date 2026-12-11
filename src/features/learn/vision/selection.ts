/**
 * Which square (or diagonal) a drill asks about next. Pure: the same history
 * and seed always give the same choice.
 *
 * The rules:
 *  1. **Rounds.** Every item comes up once before any item comes up again
 *     (shuffled coverage). A round runs across sessions: it is rebuilt from
 *     the saved answers, so ten questions today and ten tomorrow continue it.
 *  2. **Weak items first.** Within a round, an item you got wrong or answered
 *     slowly lately is more likely to be drawn early. Its weight is at most
 *     `MAX_WEIGHT` times a normal item's.
 *  3. **A short review.** When a round is complete, up to one in eight items
 *     come up once more (only items with clear weakness), then a new round
 *     starts. So a weak item comes up at most twice per round.
 *  4. **No near repeats.** The next item is never one of the last `RECENT`.
 *  5. **A thin history cannot skew it.** Weakness is smoothed as if every item
 *     also had `PRIOR` quick right answers, and only an item's last `WINDOW`
 *     answers count: one early miss gives a small, temporary nudge.
 */
import type { Rng } from "./random";

/** One answer from the past, oldest first. `review`: asked again as a weak item. */
export interface PastAnswer {
  target: string;
  correct: boolean;
  ms: number;
  review: boolean;
}

export interface Pick {
  target: string;
  review: boolean;
}

/** The next item is never one of this many last ones. */
export const RECENT = 3;
/** Only an item's last answers count towards its weakness. */
export const WINDOW = 8;
/** Smoothing: as if every item also had this many quick right answers. */
export const PRIOR = 3;
/** A weak item is drawn at most this many times as readily as others within a round. */
export const MAX_WEIGHT = 3;
/** Slower than this many times your usual (median) time counts as slow... */
export const SLOW_FACTOR = 1.5;
/** ...once there are this many answers to know your usual time from. */
export const MIN_ANSWERS_FOR_SPEED = 20;
/** Weakness from which an item is reviewed at the end of a round. */
export const REVIEW_THRESHOLD = 0.2;

/** Most items reviewed at the end of a round: one in eight (8 of the 64 squares). */
export function reviewsPerRound(items: number): number {
  return Math.ceil(items / 8);
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

/**
 * How weak each item is, from 0 (no sign of weakness) towards 1: wrong
 * answers count fully, right but slow ones half, over the item's last
 * `WINDOW` answers, smoothed by `PRIOR`.
 */
export function weaknesses(items: readonly string[], history: readonly PastAnswer[]): Map<string, number> {
  const usual = history.length >= MIN_ANSWERS_FOR_SPEED ? median(history.map((a) => a.ms)) : null;
  const byItem = new Map<string, PastAnswer[]>(items.map((i) => [i, []]));
  for (const answer of history) byItem.get(answer.target)?.push(answer);
  const out = new Map<string, number>();
  for (const [item, answers] of byItem) {
    const recent = answers.slice(-WINDOW);
    let misses = 0;
    for (const a of recent) {
      if (!a.correct) misses += 1;
      else if (usual !== null && a.ms > SLOW_FACTOR * usual) misses += 0.5;
    }
    out.set(item, misses / (recent.length + PRIOR));
  }
  return out;
}

/** The draw weight within a round: 1 for no weakness, below `MAX_WEIGHT` for any. */
export function weightOf(weakness: number): number {
  return 1 + (MAX_WEIGHT - 1) * weakness;
}

export interface Round {
  /** Items asked in the current round (not counting reviews). */
  asked: Set<string>;
  /** Items reviewed since the current round was completed. */
  reviewed: Set<string>;
}

/** The current round, rebuilt from the history. */
export function currentRound(items: readonly string[], history: readonly PastAnswer[]): Round {
  const known = new Set(items);
  let asked = new Set<string>();
  let reviewed = new Set<string>();
  for (const answer of history) {
    if (!known.has(answer.target)) continue;
    if (answer.review) {
      reviewed.add(answer.target);
      continue;
    }
    // An item asked again (or anything after a complete round) starts a new round.
    if (asked.has(answer.target) || asked.size === known.size) {
      asked = new Set();
      reviewed = new Set();
    }
    asked.add(answer.target);
  }
  return { asked, reviewed };
}

/** Leaves out the last few items (fewer if that would leave nothing), then draws by weight. */
function drawAvoiding(
  rng: Rng,
  list: readonly string[],
  recent: readonly string[],
  weight: (item: string) => number,
): string {
  for (let k = recent.length; k >= 0; k--) {
    const avoid = new Set(recent.slice(recent.length - k));
    const allowed = list.filter((item) => !avoid.has(item));
    if (allowed.length > 0) return rng.weighted(allowed, weight);
  }
  return rng.pick(list);
}

/**
 * The next item to ask about. `history` holds every earlier answer for this
 * drill and side, oldest first. `lately` are the items asked last in this
 * session from either side (oldest first): they are avoided too, so a square
 * does not come straight back when the side changes.
 */
export function pickNext(
  items: readonly string[],
  history: readonly PastAnswer[],
  rng: Rng,
  lately: readonly string[] = [],
): Pick {
  const last = [...history.slice(-RECENT).map((a) => a.target), ...lately.slice(-RECENT)];
  // Each once, keeping its latest place (the oldest are given up first when nothing else is left).
  const recent = last.filter((item, i) => last.lastIndexOf(item) === i);
  const round = currentRound(items, history);
  const weak = weaknesses(items, history);
  const weight = (item: string) => weightOf(weak.get(item) ?? 0);

  if (round.asked.size < items.length) {
    const pending = items.filter((item) => !round.asked.has(item));
    return { target: drawAvoiding(rng, pending, recent, weight), review: false };
  }
  if (round.reviewed.size < reviewsPerRound(items.length)) {
    const candidates = items.filter(
      (item) =>
        (weak.get(item) ?? 0) >= REVIEW_THRESHOLD && !round.reviewed.has(item) && !recent.includes(item),
    );
    if (candidates.length > 0) {
      return { target: rng.weighted(candidates, (item) => weak.get(item) ?? 0), review: true };
    }
  }
  // A new round.
  return { target: drawAvoiding(rng, items, recent, weight), review: false };
}

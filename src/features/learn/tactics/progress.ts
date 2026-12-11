/**
 * Progress through Tactics and mates, kept in one setting (`learn.tactics`)
 * as a small JSON object, so no database change is needed:
 *
 *   { "done": ["mate-in-1"],
 *     "topics": { "forks": { "round": 1, "results": [true, false], "best": 6 } } }
 *
 * The rule: a topic is played in rounds of ROUND_SIZE puzzles (the easiest
 * first; each new round brings the next ones). A puzzle counts when it is
 * solved at the first try: no wrong move, no hint, the solution not shown.
 * A round with PASS_MARK or more of those finishes the topic (ticked in the
 * list, for good). `round` is the round being played, `results` how its
 * puzzles went so far (so leaving and coming back carries on), `best` the
 * best finished round. Ids this version does not know (from a newer
 * version) are kept.
 */
import type { Topic } from "./topics";

export const ROUND_SIZE = 10;
export const PASS_MARK = 8;

export interface TopicProgress {
  /** The round being played (0: the easiest puzzles). */
  round: number;
  /** This round so far, in order: true = solved at the first try. */
  results: boolean[];
  /** The best score of a finished round (0 to ROUND_SIZE). */
  best: number;
}

export interface TacticsProgress {
  /** Topics finished (PASS_MARK of a round at the first try). */
  done: string[];
  topics: Record<string, TopicProgress>;
}

export const NO_TACTICS_PROGRESS: TacticsProgress = Object.freeze({
  done: [],
  topics: {},
}) as TacticsProgress;

const NOT_STARTED: TopicProgress = Object.freeze({ round: 0, results: [], best: 0 }) as TopicProgress;

const ID = /^[a-z0-9-]{1,40}$/;
/** Far more than there are topics: a guard against a broken value, not a limit. */
const MAX_IDS = 500;
/** A guard too: nobody plays a million rounds. */
const MAX_ROUND = 1_000_000;

const count = (v: unknown, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;

function topicProgress(value: unknown): TopicProgress | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  if (!count(v.round, MAX_ROUND) || !count(v.best, ROUND_SIZE)) return undefined;
  if (!Array.isArray(v.results) || v.results.length >= ROUND_SIZE) return undefined;
  if (!v.results.every((r) => typeof r === "boolean")) return undefined;
  return { round: v.round, results: [...(v.results as boolean[])], best: v.best };
}

/** The stored value, or undefined when it is not readable (the setting then falls back to no progress). */
export function parseTacticsProgress(value: unknown): TacticsProgress | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.done) || v.done.length > MAX_IDS) return undefined;
  if (!v.done.every((id) => typeof id === "string" && ID.test(id))) return undefined;
  if (typeof v.topics !== "object" || v.topics === null || Array.isArray(v.topics)) return undefined;
  const entries = Object.entries(v.topics as Record<string, unknown>);
  if (entries.length > MAX_IDS) return undefined;
  const topics: Record<string, TopicProgress> = {};
  for (const [id, entry] of entries) {
    const progress = topicProgress(entry);
    if (!ID.test(id) || !progress) return undefined;
    topics[id] = progress;
  }
  return { done: [...new Set(v.done as string[])], topics };
}

export function isDone(progress: TacticsProgress, id: string): boolean {
  return progress.done.includes(id);
}

/** Where a topic stands (not started: round 0, nothing played). */
export function progressOf(progress: TacticsProgress, id: string): TopicProgress {
  return progress.topics[id] ?? NOT_STARTED;
}

/** How many of `results` were solved at the first try. */
export function score(results: readonly boolean[]): number {
  return results.filter(Boolean).length;
}

export interface Recorded {
  progress: TacticsProgress;
  /** The round just finished, when this was its last puzzle: its results and whether it passed. */
  finished: { results: boolean[]; score: number; passed: boolean } | null;
}

/**
 * Progress after one more puzzle of topic `id`: `firstTry` when it was solved
 * at the first try. The round's last puzzle finishes the round: the topic is
 * done if it scored PASS_MARK or more, and the next round comes next time.
 */
export function withResult(progress: TacticsProgress, id: string, firstTry: boolean): Recorded {
  const before = progressOf(progress, id);
  const results = [...before.results, firstTry];
  if (results.length < ROUND_SIZE) {
    return {
      progress: { ...progress, topics: { ...progress.topics, [id]: { ...before, results } } },
      finished: null,
    };
  }
  const points = score(results);
  const passed = points >= PASS_MARK;
  const done = passed && !progress.done.includes(id) ? [...progress.done, id] : progress.done;
  const after: TopicProgress = { round: before.round + 1, results: [], best: Math.max(before.best, points) };
  return {
    progress: { done, topics: { ...progress.topics, [id]: after } },
    finished: { results, score: points, passed },
  };
}

/** The suggested next topic: the first one, in order, not done yet (null when all are). */
export function suggestedTopic(progress: TacticsProgress, topics: readonly Topic[]): Topic | null {
  return topics.find((t) => !isDone(progress, t.id)) ?? null;
}

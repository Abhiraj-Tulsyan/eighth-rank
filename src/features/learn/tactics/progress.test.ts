import { describe, expect, it } from "vitest";
import {
  isDone,
  NO_TACTICS_PROGRESS,
  PASS_MARK,
  parseTacticsProgress,
  progressOf,
  ROUND_SIZE,
  score,
  suggestedTopic,
  type TacticsProgress,
  withResult,
} from "./progress";
import { PATH, PATTERNS } from "./topics";

/** Plays a whole round of `id`: `pattern` gives each puzzle's result (true = solved at the first try). */
function round(progress: TacticsProgress, id: string, pattern: boolean[]) {
  let p = progress;
  let finished: ReturnType<typeof withResult>["finished"] = null;
  for (const r of pattern) {
    const next = withResult(p, id, r);
    p = next.progress;
    finished = next.finished;
  }
  return { progress: p, finished };
}

const times = (n: number, value: boolean) => Array.from({ length: n }, () => value);

describe("the rule: rounds of 10, finished with 8 solved at the first try", () => {
  it("is 10 puzzles a round and 8 to pass", () => {
    expect(ROUND_SIZE).toBe(10);
    expect(PASS_MARK).toBe(8);
  });

  it("each puzzle is kept in the round until the tenth; nothing is decided before", () => {
    let p = NO_TACTICS_PROGRESS;
    for (let i = 1; i < ROUND_SIZE; i++) {
      const r = withResult(p, "forks", true);
      expect(r.finished).toBeNull();
      p = r.progress;
      expect(progressOf(p, "forks")).toEqual({ round: 0, results: times(i, true), best: 0 });
    }
    expect(isDone(p, "forks")).toBe(false); // 9 of 9 so far, but the round is not over
  });

  it("8 of 10 finishes the topic; the next round comes next time", () => {
    const { progress, finished } = round(NO_TACTICS_PROGRESS, "forks", [
      ...times(8, true),
      ...times(2, false),
    ]);
    expect(finished).toEqual({ results: [...times(8, true), false, false], score: 8, passed: true });
    expect(isDone(progress, "forks")).toBe(true);
    expect(progressOf(progress, "forks")).toEqual({ round: 1, results: [], best: 8 });
  });

  it("7 of 10 does not, whatever order the misses come in; the best score is kept", () => {
    const pattern = [true, false, true, true, false, true, true, false, true, true];
    expect(score(pattern)).toBe(7);
    const { progress, finished } = round(NO_TACTICS_PROGRESS, "pins", pattern);
    expect(finished).toEqual({ results: pattern, score: 7, passed: false });
    expect(isDone(progress, "pins")).toBe(false);
    expect(progressOf(progress, "pins")).toEqual({ round: 1, results: [], best: 7 });
    // A worse round keeps the best; a passing one finishes it.
    const worse = round(progress, "pins", times(10, false));
    expect(progressOf(worse.progress, "pins")).toEqual({ round: 2, results: [], best: 7 });
    const passed = round(worse.progress, "pins", times(10, true));
    expect(passed.finished?.passed).toBe(true);
    expect(isDone(passed.progress, "pins")).toBe(true);
    expect(progressOf(passed.progress, "pins").best).toBe(10);
  });

  it("a topic once done stays done, listed once, after a worse round", () => {
    const done = round(NO_TACTICS_PROGRESS, "skewers", times(10, true)).progress;
    const again = round(done, "skewers", times(10, false));
    expect(again.finished?.passed).toBe(false);
    expect(isDone(again.progress, "skewers")).toBe(true);
    const twice = round(again.progress, "skewers", times(10, true)).progress;
    expect(twice.done).toEqual(["skewers"]);
  });

  it("topics do not touch each other, and the old value is never changed", () => {
    const before = round(NO_TACTICS_PROGRESS, "forks", [true, true]).progress;
    const copy = structuredClone(before);
    const after = withResult(before, "pins", false).progress;
    expect(before).toEqual(copy);
    expect(progressOf(after, "forks")).toEqual({ round: 0, results: [true, true], best: 0 });
    expect(progressOf(after, "pins")).toEqual({ round: 0, results: [false], best: 0 });
    expect(NO_TACTICS_PROGRESS).toEqual({ done: [], topics: {} });
  });
});

describe("the suggested topic", () => {
  it("is the first one not done, in order; none when all are", () => {
    expect(suggestedTopic(NO_TACTICS_PROGRESS, PATH)?.id).toBe("mate-in-1");
    const some: TacticsProgress = { done: ["mate-in-1", "forks"], topics: {} };
    expect(suggestedTopic(some, PATH)?.id).toBe("hanging-pieces");
    expect(suggestedTopic(some, PATTERNS)?.id).toBe("back-rank");
    expect(suggestedTopic({ done: PATH.map((t) => t.id), topics: {} }, PATH)).toBeNull();
  });
});

describe("the stored setting", () => {
  it("reads a well-formed value, keeping ids this version does not know", () => {
    const value = {
      done: ["forks", "from-a-newer-version"],
      topics: {
        pins: { round: 3, results: [true, false, true], best: 6 },
        "new-topic": { round: 0, results: [], best: 0 },
      },
    };
    expect(parseTacticsProgress(value)).toEqual(value);
    expect(parseTacticsProgress({ done: ["a", "a"], topics: {} })).toEqual({ done: ["a"], topics: {} });
  });

  it.each([
    ["not an object", 5],
    ["null", null],
    ["a list", []],
    ["no done list", { topics: {} }],
    ["a bad id", { done: ["Forks!"], topics: {} }],
    ["topics a list", { done: [], topics: [] }],
    ["a bad topic id", { done: [], topics: { "x y": { round: 0, results: [], best: 0 } } }],
    ["a negative round", { done: [], topics: { a: { round: -1, results: [], best: 0 } } }],
    ["a round that is not whole", { done: [], topics: { a: { round: 1.5, results: [], best: 0 } } }],
    ["a best above 10", { done: [], topics: { a: { round: 1, results: [], best: 11 } } }],
    [
      "a full round left unfinished",
      { done: [], topics: { a: { round: 0, results: times(10, true), best: 0 } } },
    ],
    ["results that are not true or false", { done: [], topics: { a: { round: 0, results: [1], best: 0 } } }],
    ["a topic that is not an object", { done: [], topics: { a: 3 } }],
    ["far too many ids", { done: Array.from({ length: 501 }, (_, i) => `t${i}`), topics: {} }],
  ])("refuses %s", (_, value) => {
    expect(parseTacticsProgress(value)).toBeUndefined();
  });

  it("refuses far too many topics", () => {
    const topics = Object.fromEntries(
      Array.from({ length: 501 }, (_, i) => [`t${i}`, { round: 0, results: [], best: 0 }]),
    );
    expect(parseTacticsProgress({ done: [], topics })).toBeUndefined();
  });
});

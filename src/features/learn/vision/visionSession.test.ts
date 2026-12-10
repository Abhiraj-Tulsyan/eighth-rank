import { describe, expect, it } from "vitest";
import type { SquareName } from "@/features/game/game";
import { answerOf } from "./drills";
import type { PastAnswer } from "./selection";
import {
  answer,
  DEFAULT_VISION_SETTINGS,
  isOver,
  next,
  plannedQuestions,
  type StartOptions,
  score,
  startVisionSession,
  stop,
  timeUp,
  togglePick,
  toSaved,
  type VisionSession,
} from "./visionSession";

const T0 = 1_765_000_000_000;

function start(overrides: Partial<StartOptions> = {}): VisionSession {
  return startVisionSession({
    drill: "find-square",
    pieces: "all",
    settings: { ...DEFAULT_VISION_SETTINGS, side: "white" },
    history: { white: [], black: [] },
    seed: 1,
    now: T0,
    ...overrides,
  });
}

/** Answers the question on screen rightly (or with `given`) after `ms`, then goes on. */
function play(s: VisionSession, ms: number, given?: string): VisionSession {
  const answered = answer(s, given ?? answerOf(s.question), s.askedAt + ms);
  return next(answered, s.askedAt + ms + 500);
}

describe("a Board vision session", () => {
  it("asks ten questions by default and scores first-try accuracy and the median time", () => {
    let s = start();
    expect(plannedQuestions(s.settings)).toBe(10);
    expect(s.status).toBe("asking");
    const seen = new Set<string>();
    for (let i = 0; i < 10; i++) {
      expect(s.status).toBe("asking");
      seen.add(s.question.target);
      s = play(s, 1000 + i * 100, i === 3 ? "a1" : undefined);
    }
    expect(seen.size).toBe(10); // no square twice
    expect(s.status).toBe("done");
    expect(s.stopped).toBe(false);
    const sc = score(s);
    expect(sc.answered).toBe(10);
    expect(sc.correct).toBe(s.answers[3]?.target === "a1" ? 10 : 9);
    expect(sc.medianMs).toBe(1450);
    expect(s.answers.map((a) => a.ms)).toEqual([1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900]);
  });

  it("counts only the first answer to a question, and times it from when it was asked", () => {
    let s = start();
    const target = s.question.target;
    const wrong = target === "a1" ? "b1" : "a1";
    s = answer(s, wrong, T0 + 2345);
    expect(s.status).toBe("answered");
    expect(s.verdict).toMatchObject({ correct: false, given: wrong, answer: target });
    const again = answer(s, target, T0 + 3000);
    expect(again).toBe(s); // ignored
    expect(s.answers).toEqual([
      { target, code: target, given: wrong, correct: false, review: false, ms: 2345 },
    ]);
    expect(s.history.at(-1)).toEqual({ target, correct: false, ms: 2345, review: false });
  });

  it("chooses the side at random when asked to, and keeps it all session", () => {
    const sides = new Set<string>();
    for (let seed = 0; seed < 20; seed++) {
      const s = start({ seed, settings: { ...DEFAULT_VISION_SETTINGS, side: "random" } });
      sides.add(s.side);
      expect(play(s, 500).side).toBe(s.side);
    }
    expect([...sides].sort()).toEqual(["black", "white"]);
    expect(start({ settings: { ...DEFAULT_VISION_SETTINGS, side: "black" } }).side).toBe("black");
  });

  it("continues from the history of the side it is played from", () => {
    const white: PastAnswer[] = ["a1", "b1", "c1"].map((t) => ({
      target: t,
      correct: true,
      ms: 1000,
      review: false,
    }));
    let s = start({
      history: { white, black: [] },
      settings: { ...DEFAULT_VISION_SETTINGS, side: "white", length: "20" },
    });
    const asked: string[] = [];
    while (s.status !== "done") {
      asked.push(s.question.target);
      s = play(s, 800);
    }
    expect(asked).toHaveLength(20);
    expect(asked).not.toContain("a1"); // asked already in this round
    expect(asked).not.toContain("b1");
  });

  it("a sprint runs for 30 seconds: a question not answered in time is dropped", () => {
    let s = start({ settings: { ...DEFAULT_VISION_SETTINGS, side: "white", length: "sprint" } });
    expect(s.endsAt).toBe(T0 + 30_000);
    expect(plannedQuestions(s.settings)).toBeNull();
    s = play(s, 1000);
    s = play(s, 1000);
    expect(timeUp(s, T0 + 29_999)).toBe(s);
    expect(isOver(s, T0 + 29_999)).toBe(false);
    const over = timeUp(s, T0 + 31_000);
    expect(over.status).toBe("done");
    expect(over.endedAt).toBe(T0 + 30_000);
    expect(over.answers).toHaveLength(2);
    // An answer given just before the end is kept, and Next then ends it.
    const late = answer(s, answerOf(s.question), T0 + 29_000);
    expect(next(late, T0 + 30_500).status).toBe("done");
    expect(next(late, T0 + 30_500).answers).toHaveLength(3);
    expect(toSaved(over)).toMatchObject({ plannedQuestions: null, sprintSeconds: 30, completed: true });
  });

  it("stopped early, it is saved as not completed; with no answers there is nothing to save", () => {
    let s = start({ settings: { side: "black", coordinates: "hidden", length: "20" } });
    expect(toSaved(stop(s, T0 + 100))).toBeNull();
    s = play(s, 1500);
    const stopped = stop(s, T0 + 5000);
    expect(stopped.status).toBe("done");
    expect(stop(stopped, T0 + 9000)).toBe(stopped);
    const saved = toSaved(stopped);
    expect(saved).toMatchObject({
      drill: "find-square",
      variant: "",
      side: "black",
      coordinates: "hidden",
      plannedQuestions: 20,
      sprintSeconds: null,
      startedAt: T0,
      endedAt: T0 + 5000,
      completed: false,
    });
    expect(saved?.answers).toEqual([
      expect.objectContaining({ target: s.answers[0]?.target, correct: true, review: false, ms: 1500 }),
    ]);
    expect(toSaved(s)).toBeNull(); // not done yet
  });

  it("every square it reaches: squares are clicked on and off, the piece's own square is not", () => {
    let s = start({ drill: "piece-reach", pieces: "knight" });
    const q = s.question;
    if (q.kind !== "reach") throw new Error("not a reach question");
    s = togglePick(s, q.from);
    expect(s.picked).toEqual([]);
    const [first, ...rest] = q.squares;
    s = togglePick(s, first as SquareName);
    s = togglePick(s, "h8" === q.from ? "a1" : "h8");
    s = togglePick(s, "h8" === q.from ? "a1" : "h8");
    for (const sq of rest) s = togglePick(s, sq);
    expect([...s.picked].sort()).toEqual([...q.squares].sort());
    s = answer(s, s.picked, T0 + 4000);
    expect(s.verdict?.correct).toBe(true);
    expect(togglePick(s, first as SquareName)).toBe(s); // answered: no more clicks
    expect(toSaved(stop(s, T0 + 5000))?.variant).toBe("knight");
  });

  it("keeps the yes/no questions close to even within a session", () => {
    let s = start({
      drill: "diagonal-same",
      settings: { ...DEFAULT_VISION_SETTINGS, side: "white", length: "20" },
    });
    while (s.status !== "done") s = play(s, 700);
    expect(s.yesNo.yes + s.yesNo.no).toBe(20);
    expect(Math.abs(s.yesNo.yes - s.yesNo.no)).toBeLessThanOrEqual(6);
  });

  it("is the same for the same seed", () => {
    const run = (seed: number) => {
      let s = start({ drill: "distance", seed });
      while (s.status !== "done") s = play(s, 900);
      return s.answers.map((a) => a.code);
    };
    expect(run(5)).toEqual(run(5));
  });
});

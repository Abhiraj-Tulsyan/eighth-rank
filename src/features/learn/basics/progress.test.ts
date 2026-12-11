import { describe, expect, it } from "vitest";
import { LESSONS, lessonById } from "./lessons";
import {
  type BasicsProgress,
  firstOpenStep,
  isFinished,
  NO_PROGRESS,
  parseProgress,
  stepsDone,
  suggestedLesson,
  withStepDone,
} from "./progress";

const rook = lessonById("rook");
if (!rook) throw new Error("no rook lesson");
const ids = rook.steps.map((s) => s.id);

describe("reading the stored progress", () => {
  it("reads a well-formed value, dropping repeated ids", () => {
    expect(parseProgress({ done: ["board", "board"], steps: { rook: ["first", "two-stars"] } })).toEqual({
      done: ["board"],
      steps: { rook: ["first", "two-stars"] },
    });
  });

  it("keeps ids this version does not know (from a newer version)", () => {
    expect(parseProgress({ done: ["future-lesson"], steps: { "future-lesson": ["a"] } })).toEqual({
      done: ["future-lesson"],
      steps: { "future-lesson": ["a"] },
    });
  });

  it("refuses anything else (the setting then falls back to no progress)", () => {
    for (const bad of [
      null,
      42,
      "board",
      [],
      {},
      { done: "board", steps: {} },
      { done: [], steps: [] },
      { done: [], steps: null },
      { done: [1], steps: {} },
      { done: ["Board Lesson"], steps: {} },
      { done: [], steps: { rook: "first" } },
      { done: [], steps: { "Not An Id": ["first"] } },
      { done: Array.from({ length: 501 }, (_, i) => `l${i}`), steps: {} },
      { done: [], steps: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`l${i}`, []])) },
    ]) {
      expect(parseProgress(bad), JSON.stringify(bad)?.slice(0, 60)).toBeUndefined();
    }
  });
});

describe("recording steps", () => {
  it("collects a lesson's steps, in any order, and moves the lesson to done when all are there", () => {
    let p: BasicsProgress = NO_PROGRESS;
    p = withStepDone(p, rook, ids[2] as string);
    expect(p).toEqual({ done: [], steps: { rook: [ids[2]] } });
    expect(withStepDone(p, rook, ids[2] as string)).toBe(p); // already there
    for (const id of ids) p = withStepDone(p, rook, id);
    expect(p).toEqual({ done: ["rook"], steps: {} });
    expect(isFinished(p, "rook")).toBe(true);
    expect(withStepDone(p, rook, ids[0] as string)).toBe(p); // finished already
    expect(NO_PROGRESS).toEqual({ done: [], steps: {} }); // never changed
  });

  it("the steps done: all once finished; unknown step ids are not counted", () => {
    expect(stepsDone({ done: ["rook"], steps: {} }, rook).size).toBe(ids.length);
    expect([...stepsDone({ done: [], steps: { rook: ["first", "old-step"] } }, rook)]).toEqual(["first"]);
    expect(stepsDone(NO_PROGRESS, rook).size).toBe(0);
  });

  it("a lesson opens at its first step not done, or at the start once finished", () => {
    expect(firstOpenStep(NO_PROGRESS, rook)).toBe(0);
    expect(firstOpenStep({ done: [], steps: { rook: [ids[0] as string, ids[1] as string] } }, rook)).toBe(2);
    expect(firstOpenStep({ done: [], steps: { rook: [ids[1] as string] } }, rook)).toBe(0);
    expect(firstOpenStep({ done: ["rook"], steps: {} }, rook)).toBe(0);
    // Every step recorded but the lesson not marked finished (cannot happen through withStepDone): the start.
    expect(firstOpenStep({ done: [], steps: { rook: ids } }, rook)).toBe(0);
  });

  it("the suggested lesson is the first one not finished, in the lessons' order", () => {
    expect(suggestedLesson(NO_PROGRESS, LESSONS)?.id).toBe("board");
    expect(suggestedLesson({ done: ["board", "bishop"], steps: {} }, LESSONS)?.id).toBe("rook");
    expect(suggestedLesson({ done: LESSONS.map((l) => l.id), steps: {} }, LESSONS)).toBeNull();
  });
});

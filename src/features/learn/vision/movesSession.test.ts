import { beforeAll, describe, expect, it } from "vitest";
import { loadOpenings, type Opening } from "../openings";
import { movesAnswer } from "./movesInHead";
import {
  answerMoves,
  levelOfPrompt,
  MAX_LEVEL,
  MIN_LEVEL,
  MOVES_QUESTIONS,
  type MovesSession,
  movesScore,
  movesToSaved,
  nextLevel,
  nextMoves,
  resumeLevel,
  startMovesSession,
  stopMoves,
} from "./movesSession";
import { DEFAULT_VISION_SETTINGS } from "./visionSession";

const T0 = 2_000_000;

let openings: Opening[];
beforeAll(async () => {
  openings = await loadOpenings();
});

function start(level = 2, seed = 5): MovesSession {
  return startMovesSession({
    vision: { ...DEFAULT_VISION_SETTINGS, side: "white" },
    level,
    openings,
    seed,
    now: T0,
  });
}

/** A wrong choice for the question on screen. */
const wrong = (s: MovesSession) =>
  s.question.choices.find((c) => c.value !== movesAnswer(s.question))?.value as string;

describe("the level", () => {
  it("goes up one after two right answers in a row and down one after a miss, between 2 and 10", () => {
    expect([MIN_LEVEL, MAX_LEVEL]).toEqual([2, 10]);
    expect(nextLevel(2, 0, true)).toEqual({ level: 2, streak: 1 });
    expect(nextLevel(2, 1, true)).toEqual({ level: 3, streak: 0 });
    expect(nextLevel(5, 1, false)).toEqual({ level: 4, streak: 0 });
    expect(nextLevel(2, 1, false)).toEqual({ level: 2, streak: 0 }); // never below 2
    expect(nextLevel(10, 1, true)).toEqual({ level: 10, streak: 0 }); // never above 10
  });

  it("of a saved answer is the number its prompt starts with", () => {
    expect(levelOfPrompt("5 piece")).toBe(5);
    expect(levelOfPrompt("10 attacked n")).toBe(10);
    expect(levelOfPrompt("1 piece")).toBeNull();
    expect(levelOfPrompt("x")).toBeNull();
  });

  it("a new session starts where the last one ended, or at 2", () => {
    expect(resumeLevel([])).toBe(2);
    const answers = (id: string, level: number, results: boolean[]) =>
      results.map((correct) => ({ sessionId: id, prompt: `${level} piece`, correct }));
    // An older session reached 9; the last started at 4: right, right (5), miss (4), right.
    expect(
      resumeLevel([...answers("a", 9, [true, true]), ...answers("b", 4, [true, true, false, true])]),
    ).toBe(4);
    expect(resumeLevel(answers("c", 6, [true, true]))).toBe(7);
  });
});

describe("a Moves in your head session", () => {
  it("asks at its level: as many moves as the level, from the starting position", () => {
    const s = start(4);
    expect(s).toMatchObject({ level: 4, startLevel: 4, status: "asking", side: "white", shownAt: T0 });
    expect(s.question.line.moves).toHaveLength(4);
    expect(s.kinds.slice().sort()).toEqual(["attacked", "moves", "piece"]);
    expect(start(1).level).toBe(2);
    expect(start(40).level).toBe(10);
  });

  it("goes up after two right, down after a miss; the next question has the new number of moves", () => {
    let s = start(2);
    s = answerMoves(s, movesAnswer(s.question), T0 + 1500);
    expect(s).toMatchObject({ status: "answered", level: 2, streak: 1 });
    expect(s.verdict?.correct).toBe(true);
    expect(answerMoves(s, "again", T0 + 2000)).toBe(s); // only the first answer counts
    s = nextMoves(s, openings, T0 + 2000);
    s = answerMoves(s, movesAnswer(s.question), T0 + 3000);
    expect(s.level).toBe(3);
    s = nextMoves(s, openings, T0 + 4000);
    expect(s.question.line.moves).toHaveLength(3);
    s = answerMoves(s, wrong(s), T0 + 6000);
    expect(s).toMatchObject({ level: 2, streak: 0 });
    expect(s.verdict?.correct).toBe(false);
    expect(s.verdict?.sentence).not.toBe("");
    s = nextMoves(s, openings, T0 + 7000);
    expect(s.question.line.moves).toHaveLength(2);
    expect(s.answers.map((a) => [a.level, a.correct, a.ms])).toEqual([
      [2, true, 1500],
      [2, true, 1000],
      [3, false, 2000],
    ]);
    // The kinds take turns.
    expect(s.answers.map((a) => a.code.split(" ")[1])).toEqual(s.kinds);
  });

  it("ends after ten questions; what is saved; where the next one starts", () => {
    let s = start(2, 9);
    let now = T0;
    for (let i = 0; i < MOVES_QUESTIONS; i++) {
      now += 1000;
      s = answerMoves(s, i === 4 ? wrong(s) : movesAnswer(s.question), now);
      now += 500;
      s = nextMoves(s, openings, now);
    }
    expect(s.status).toBe("done");
    expect(nextMoves(s, openings, now)).toBe(s);
    // Right, right (3), right, right (4), miss (3), then five right: (4) (5), one more right.
    expect(s.level).toBe(5);
    expect(movesScore(s)).toMatchObject({
      answered: 10,
      correct: 9,
      accuracy: 0.9,
      medianMs: 1000,
      highest: 5,
    });
    const saved = movesToSaved(s);
    expect(saved).toMatchObject({
      drill: "moves-in-head",
      variant: "",
      side: "white",
      coordinates: "edges",
      plannedQuestions: 10,
      sprintSeconds: null,
      startedAt: T0,
      endedAt: now,
      completed: true,
    });
    expect(saved?.answers).toHaveLength(10);
    expect(saved?.answers[0]?.prompt).toMatch(/^2 (piece|attacked|moves)/);
    expect(saved?.answers.every((a) => /^[a-h][1-8]$/.test(a.target))).toBe(true);
    const asStored = (saved?.answers ?? []).map((a) => ({ ...a, sessionId: "s" }));
    expect(resumeLevel(asStored)).toBe(5);
  });

  it("stopped: what was answered is saved; nothing answered, nothing to save", () => {
    const s = start();
    expect(movesToSaved(stopMoves(s, T0 + 1))).toBeNull();
    expect(movesScore(s)).toMatchObject({ answered: 0, accuracy: null, medianMs: null, highest: 2 });
    const one = stopMoves(answerMoves(s, movesAnswer(s.question), T0 + 1000), T0 + 2000);
    expect(one).toMatchObject({ status: "done", stopped: true, endedAt: T0 + 2000 });
    expect(stopMoves(one, T0 + 3000)).toBe(one);
    expect(nextMoves(s, openings, T0)).toBe(s); // not answered yet
    expect(movesToSaved(one)?.completed).toBe(false);
    // An answer slower than an hour (the backend's limit) is saved as an hour.
    const slow = stopMoves(answerMoves(s, movesAnswer(s.question), T0 + 2 * 3_600_000), T0 + 3 * 3_600_000);
    expect(movesToSaved(slow)?.answers[0]?.ms).toBe(3_600_000);
  });

  it("draws the side for each question with Random", () => {
    let s = startMovesSession({
      vision: { ...DEFAULT_VISION_SETTINGS, side: "random" },
      level: 2,
      openings,
      seed: 3,
      now: T0,
    });
    for (let i = 0; i < 9; i++) s = nextMoves(answerMoves(s, movesAnswer(s.question), T0), openings, T0);
    expect(s.sides).toHaveLength(10);
    expect(new Set(s.sides)).toEqual(new Set(["white", "black"]));
    expect(s.side).toBe(s.sides.at(-1));
  });
});

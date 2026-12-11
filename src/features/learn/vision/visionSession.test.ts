import { describe, expect, it } from "vitest";
import type { SquareName } from "@/features/game/game";
import { missedMoves } from "./checksCaptures";
import { answerOf, makeQuestion } from "./drills";
import { Rng } from "./random";
import type { PastAnswer } from "./selection";
import {
  answer,
  chooseSide,
  DEFAULT_VISION_SETTINGS,
  huntDone,
  huntTry,
  isOver,
  lengthFor,
  lengthsOf,
  MAX_ANSWER_MS,
  MAX_SAME_SIDE,
  next,
  plannedQuestions,
  SIDE_FLASH_MS,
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
    s = answer(s, wrong, s.askedAt + 2345);
    expect(s.status).toBe("answered");
    expect(s.verdict).toMatchObject({ correct: false, given: wrong, answer: target });
    const again = answer(s, target, s.askedAt + 3000);
    expect(again).toBe(s); // ignored
    expect(s.answers).toEqual([
      { side: "white", target, code: target, given: wrong, correct: false, review: false, ms: 2345 },
    ]);
    expect(s.history.white.at(-1)).toEqual({ target, correct: false, ms: 2345, review: false });
    expect(s.history.black).toEqual([]);
  });

  it("with a fixed side, every question is seen from it, and only the first one flashes it", () => {
    for (const side of ["white", "black"] as const) {
      let s = start({ settings: { ...DEFAULT_VISION_SETTINGS, side, length: "20" } });
      const flashes: boolean[] = [];
      while (s.status !== "done") {
        expect(s.side).toBe(side);
        flashes.push(s.flash);
        s = play(s, 700);
      }
      expect(flashes).toEqual([true, ...Array(19).fill(false)]);
      expect(new Set(s.answers.map((a) => a.side))).toEqual(new Set([side]));
    }
  });

  it("with Random, each question draws its side: both come up, about half each, never more than 3 in a row", () => {
    const all: string[] = [];
    for (let seed = 0; seed < 50; seed++) {
      let s = start({ seed, settings: { ...DEFAULT_VISION_SETTINGS, side: "random", length: "20" } });
      const sides: string[] = [];
      while (s.status !== "done") {
        sides.push(s.side);
        s = play(s, 700);
      }
      expect(s.answers.map((a) => a.side)).toEqual(sides);
      let run = 1;
      for (let i = 1; i < sides.length; i++) {
        run = sides[i] === sides[i - 1] ? run + 1 : 1;
        expect(run, `seed ${seed}: ${sides.join(" ")}`).toBeLessThanOrEqual(MAX_SAME_SIDE);
      }
      all.push(...sides);
    }
    const white = all.filter((x) => x === "white").length / all.length;
    expect(white).toBeGreaterThan(0.45);
    expect(white).toBeLessThan(0.55);
  });

  it("flashes the side at the start and on every change of side, never when it stays", () => {
    let s = start({ seed: 9, settings: { ...DEFAULT_VISION_SETTINGS, side: "random", length: "20" } });
    let previous: string | null = null;
    let changes = 0;
    while (s.status !== "done") {
      expect(s.flash).toBe(s.side !== previous);
      if (previous !== null && s.side !== previous) changes++;
      previous = s.side;
      s = play(s, 700);
    }
    expect(changes).toBeGreaterThan(0);
  });

  it("does not count the flash in the time to answer: the time starts when the side label has gone", () => {
    let s = start(); // the first question flashes its side
    expect(s.flash).toBe(true);
    expect(s.shownAt).toBe(T0);
    expect(s.askedAt).toBe(T0 + SIDE_FLASH_MS);
    const late = answer(s, answerOf(s.question), T0 + SIDE_FLASH_MS + 1500);
    expect(late.answers[0]?.ms).toBe(1500);
    const early = answer(s, answerOf(s.question), T0 + 400); // answered while the label still shows
    expect(early.answers[0]?.ms).toBe(0);
    // A question without a flash is timed from when it appears.
    s = next(late, T0 + 5000);
    expect(s.flash).toBe(false);
    expect(s.askedAt).toBe(T0 + 5000);
    expect(answer(s, answerOf(s.question), T0 + 6200).answers[1]?.ms).toBe(1200);
  });

  it("chooses sides by the rule: the setting's own, or after three of one side the other", () => {
    const rng = new Rng(1);
    expect(chooseSide("black", ["black", "black", "black"], rng)).toBe("black");
    expect(chooseSide("white", [], rng)).toBe("white");
    expect(chooseSide("random", ["white", "white", "white"], rng)).toBe("black");
    expect(chooseSide("random", ["white", "black", "black", "black"], rng)).toBe("white");
  });

  it("asks from each side's own history, and does not repeat a square across a change of side", () => {
    const white: PastAnswer[] = ["a1", "b1", "c1"].map((t) => ({
      target: t,
      correct: true,
      ms: 1,
      review: false,
    }));
    let s = start({
      seed: 4,
      history: { white, black: [] },
      settings: { ...DEFAULT_VISION_SETTINGS, side: "random", length: "20" },
    });
    const asked: string[] = [];
    while (s.status !== "done") {
      if (s.side === "white") expect(["a1", "b1", "c1"]).not.toContain(s.question.target);
      expect(asked.slice(-3)).not.toContain(s.question.target);
      asked.push(s.question.target);
      s = play(s, 600);
    }
    expect(s.history.white.length + s.history.black.length).toBe(23);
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

/**
 * OKR9A (a lichess puzzle's start), White to move: White Kf3 and Ra1, Black
 * Kc3, Rc6 and pawns a6 and f4. Worked out by hand: the checks are Ra3+ (along
 * the 3rd rank) and Rc1+ (up the c-file); the captures Kxf4 (f4 is not
 * defended) and Rxa6. Kf3's e3 and g3 are guarded by the f4 pawn.
 */
function onOKR9A(): VisionSession {
  const s = start({
    drill: "checks-captures",
    settings: { ...DEFAULT_VISION_SETTINGS, side: "white", length: "5" },
  });
  const question = makeQuestion(
    "checks-captures",
    { target: "OKR9A", review: false },
    { rng: new Rng(1), pieces: "all", yesNo: { yes: 0, no: 0 } },
  );
  return { ...s, question };
}

describe("checks and captures", () => {
  it("asks positions with the side the board is seen from to move; five or ten of them, never a sprint", () => {
    for (const side of ["white", "black"] as const) {
      let s = start({
        drill: "checks-captures",
        settings: { ...DEFAULT_VISION_SETTINGS, side, length: "5" },
      });
      expect(plannedQuestions(s.settings)).toBe(5);
      for (let i = 0; i < 5; i++) {
        const q = s.question;
        if (q.kind !== "checks-captures") throw new Error("not a position");
        expect(q.position.side).toBe(side);
        expect(s.hunt).toEqual({ phase: "checks", found: { checks: [], captures: [] }, tries: [] });
        s = huntDone(huntDone(s, s.askedAt + 1000), s.askedAt + 2000);
        expect(s.status).toBe("answered");
        s = next(s, s.askedAt + 3000);
      }
      expect(s.status).toBe("done");
      expect(new Set(s.answers.map((a) => a.target)).size).toBe(5);
    }
    expect(lengthsOf("checks-captures")).toEqual(["5", "10"]);
    expect(lengthsOf("find-square")).toEqual(["10", "20", "sprint"]);
    expect(lengthFor("checks-captures", "sprint")).toBe("5");
    expect(lengthFor("checks-captures", "10")).toBe("10");
    expect(lengthFor("find-square", "5")).toBe("10");
  });

  it("first every check, then every capture: each found once, the rest wrong tries, Done goes on", () => {
    let s = onOKR9A();
    s = huntTry(s, "a1", "a3");
    expect(s.hunt?.tries.at(-1)).toMatchObject({ verdict: "found", text: "Ra3+ gives check." });
    s = huntTry(s, "a1", "a3");
    expect(s.hunt?.tries.at(-1)).toMatchObject({ verdict: "again", text: "You found Ra3+ already." });
    s = huntTry(s, "f3", "f4");
    expect(s.hunt?.tries.at(-1)?.text).toBe("Kxf4 is a capture, not a check. Captures come next.");
    s = huntTry(s, "a1", "a2");
    expect(s.hunt?.tries.at(-1)).toMatchObject({ verdict: "wrong", text: "Ra2 is not a check." });
    s = huntTry(s, "f3", "e3");
    expect(s.hunt?.tries.at(-1)?.text).toBe("Your king cannot go to e3: it would be in check there.");
    expect(s.hunt?.found).toEqual({ checks: ["a1a3"], captures: [] });

    s = huntDone(s, T0 + 10_000);
    expect(s.status).toBe("asking");
    expect(s.hunt?.phase).toBe("captures");
    s = huntTry(s, "f3", "f4");
    expect(s.hunt?.tries.at(-1)).toMatchObject({ verdict: "found", text: "Kxf4 takes the pawn on f4." });
    s = huntTry(s, "a1", "c1");
    expect(s.hunt?.tries.at(-1)?.text).toBe("Rc1+ gives check but takes nothing.");

    s = huntDone(s, T0 + 20_000);
    expect(s.status).toBe("answered");
    expect(s.verdict).toEqual({
      correct: false,
      given: "checks a1a3; captures f3f4; wrong 4",
      answer: "2 checks, 2 captures",
      sentence: "You found 1 of 2 checks and 1 of 2 captures; you missed Rc1+ and Rxa6; 4 wrong tries.",
    });
    // Timed from when "Seen from White" has gone (SIDE_FLASH_MS after the start).
    expect(s.answers[0]).toMatchObject({ target: "OKR9A", code: "OKR9A", correct: false, ms: 19_000 });
    expect(missedMoves(s.answers)).toEqual(["Rc1+", "Rxa6"]);
    // Nothing more is taken once answered.
    expect(huntTry(s, "a1", "a6")).toBe(s);
    expect(huntDone(s, T0 + 30_000)).toBe(s);
  });

  it("everything found with no wrong try is right; a repeat and the order do not matter", () => {
    let s = onOKR9A();
    s = huntTry(huntTry(s, "a1", "c1"), "a1", "a3");
    s = huntTry(s, "a1", "c1"); // again: not wrong
    s = huntDone(s, T0 + 5000);
    s = huntTry(huntTry(s, "a1", "a6"), "f3", "f4");
    s = huntDone(s, T0 + 9000);
    expect(s.verdict?.correct).toBe(true);
    expect(s.verdict?.sentence).toBe("You found both checks and both captures.");
    expect(score(s)).toMatchObject({ answered: 1, correct: 1 });
    expect(missedMoves(s.answers)).toEqual([]);
  });

  it("is saved like the other drills: the position's id, what was found, no variant", () => {
    let s = onOKR9A();
    s = huntDone(huntDone(huntTry(s, "a1", "a3"), T0 + 1000), T0 + 2000);
    s = stop(s, T0 + 3000);
    expect(toSaved(s)).toMatchObject({
      drill: "checks-captures",
      variant: "",
      side: "white",
      plannedQuestions: 5,
      sprintSeconds: null,
      completed: false,
      answers: [
        {
          side: "white",
          target: "OKR9A",
          prompt: "OKR9A",
          given: "checks a1a3; captures ; wrong 0",
          correct: false,
          review: false,
          ms: 1000, // from the end of the side's flash
        },
      ],
    });
  });

  it("a move tried in another drill changes nothing; an answer's time is kept up to an hour", () => {
    const other = start();
    expect(huntTry(other, "e2", "e4")).toBe(other);
    expect(huntDone(other, T0 + 1)).toBe(other);
    const late = answer(other, "a1", other.askedAt + 3 * MAX_ANSWER_MS);
    expect(late.answers[0]?.ms).toBe(MAX_ANSWER_MS);
  });
});

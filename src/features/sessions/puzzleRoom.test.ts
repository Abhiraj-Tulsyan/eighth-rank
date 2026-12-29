import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentFen, INITIAL_FEN } from "@/features/game/game";
import type { PuzzleAttempt, PuzzleNotice } from "@/lib/bindings";
import { BACK_RANK_FEN, SCHOLAR_FEN } from "@/test/madePuzzleFixtures";
import { createPuzzleRoom, resultOf, roundScores } from "./puzzleRoom";
import { MAX_STUDENTS, SCORE_ROWS } from "./sessionStore";

const back = { fen: BACK_RANK_FEN, line: ["d8d1", "e3e1", "d1e1"], saved: false };
const scholar = { fen: SCHOLAR_FEN, line: ["h5f7"], saved: true };
function required<T>(value: T | undefined | null): T {
  if (value == null) throw Error("Expected a puzzle message or player");
  return value;
}
function setup(count = 2) {
  const sent: { id: number; notice: PuzzleNotice }[] = [];
  const attempts: { id: number; attempt: PuzzleAttempt }[] = [];
  const host = createPuzzleRoom({
    send: (id, notice) => sent.push({ id, notice }),
    attempt: () => {
      throw Error("teacher attempted");
    },
  });
  const teacher = host.getState;
  // Ten rooms at least: some tests seat more students than they start with.
  const students = Array.from(
    { length: Math.max(count, 10) },
    (_, index) =>
      createPuzzleRoom({
        send: () => {
          throw Error("student published");
        },
        attempt: (attempt) => attempts.push({ id: index + 1, attempt }),
      }).getState,
  );
  const roster = (ids: number[]) => teacher().roster(ids.map((id) => ({ id, name: "Ravi" })));
  roster(Array.from({ length: count }, (_, i) => i + 1));
  const deliver = () => {
    for (const { id, notice } of sent.splice(0)) students[id - 1]?.().receive(notice);
  };
  const answer = () => {
    for (const { id, attempt } of attempts.splice(0)) teacher().handle(id, attempt);
    deliver();
  };
  const play = (uci?: string, index = 0) => {
    students[index]?.().request(uci);
    answer();
  };
  const start = (p = back, seconds = 60) => {
    teacher().prepare(p);
    teacher().start(1, seconds, 2);
    deliver();
  };
  const a = students[0],
    b = students[1];
  if (!a || !b) throw Error("missing students");
  return { teacher, students, a, b, roster, sent, attempts, deliver, answer, play, start };
}

describe("private session puzzles", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });
  it.each([60, 180, 300, 600])("gives every solver the same %i second deadline", (seconds) => {
    const { teacher, start, a, b, deliver } = setup();
    start(scholar, seconds);
    expect(teacher().deadline).toBe(performance.now() + seconds * 1000);
    expect(a().deadline).toBe(teacher().deadline);
    expect(b().deadline).toBe(teacher().deadline);
    vi.advanceTimersByTime(seconds * 1000 + 999);
    expect(teacher().phase).toBe("playing");
    vi.advanceTimersByTime(1);
    deliver();
    expect(teacher().phase).toBe("ended");
    expect(a().local?.locked).toBe(true);
    expect(b().local?.locked).toBe(true);
  });
  /** A round of a minute on a line that takes 0.15 s each way, up to when the students' clocks show 0.2 s. */
  function lastMoment(hints = false) {
    const room = setup();
    room.teacher().prepare(scholar);
    room.teacher().start(1, 60, 2);
    room.teacher().allow(hints);
    vi.advanceTimersByTime(150);
    room.deliver();
    vi.advanceTimersByTime(59800);
    expect(required(room.a().deadline) - performance.now()).toBe(200);
    return room;
  }
  it("counts an answer that was on its way when the teacher's clock reached zero", () => {
    const { teacher, a, roster, answer, deliver } = lastMoment();
    a().request("h5f7");
    vi.advanceTimersByTime(100);
    roster([1]); // a classmate leaving in the extra second does not end the round
    vi.advanceTimersByTime(50);
    answer();
    expect(a().local?.feedback).toBe("solved");
    vi.advanceTimersByTime(1000);
    deliver();
    expect(teacher().phase).toBe("ended");
    expect(teacher().rounds[1]?.scores).toEqual([
      [1, 10],
      [2, 0],
    ]);
    // Solved within the round's minute, as the student's clock showed.
    expect(teacher().rounds[1]?.details?.[1]).toMatchObject({ result: "Solved", elapsed: 60000 });
    expect(resultOf(a().local)).toBe("Solved");
  });
  it("says that an answer came too late when the line took it past the end, not that there was none", () => {
    const { teacher, a, b, answer, deliver } = lastMoment();
    a().request("h5f7");
    vi.advanceTimersByTime(1150); // the teacher's round ended while it was on its way
    expect(teacher().phase).toBe("ended");
    expect(resultOf(teacher().players[1])).toBe("No attempt"); // nothing came yet
    vi.advanceTimersByTime(350);
    deliver();
    answer();
    for (const result of [
      resultOf(a().local),
      resultOf(teacher().players[1]),
      teacher().rounds[1]?.details?.[1]?.result,
    ])
      expect(result).toBe("Too late");
    expect(teacher().rounds[1]?.scores).toEqual([
      [1, 0],
      [2, 0],
    ]);
    // The student who sent nothing.
    expect(resultOf(b().local)).toBe("No attempt");
    expect(teacher().rounds[1]?.details?.[2]?.result).toBe("No attempt");
  });
  it("does not charge for a hint that arrives after zero, when the board is locked", () => {
    const { teacher, a, answer, deliver } = lastMoment(true);
    a().request();
    vi.advanceTimersByTime(150);
    answer();
    vi.advanceTimersByTime(1000);
    deliver();
    expect(teacher().rounds[1]?.scores?.[0]).toEqual([1, 0]);
    expect(resultOf(teacher().players[1])).toBe("No attempt");
    expect(resultOf(a().local)).toBe("No attempt");
  });
  it("ends the extra second at once on End round and leaves the next round alone", () => {
    const { teacher, a, attempts, deliver, start } = lastMoment();
    a().request("h5f7");
    vi.advanceTimersByTime(100);
    expect(teacher().phase).toBe("playing");
    teacher().finish();
    expect(teacher().phase).toBe("ended");
    start(scholar);
    // The late answer to the round before, then the moment that round would have ended by itself.
    teacher().handle(1, required(attempts[0]).attempt);
    vi.advanceTimersByTime(1000);
    deliver();
    expect(teacher().rounds[1]?.scores?.[0]).toEqual([1, 0]);
    expect(teacher().phase).toBe("playing");
    expect(teacher().players[1]?.play.step).toBe(0);
    expect(a().phase).toBe("playing");
    expect(a().local?.pending).toBeNull();
  });
  it("records the time a move arrived even if grading crosses the ten-minute deadline", () => {
    const { teacher, start, a, answer, deliver } = setup(1);
    start(scholar, 600);
    a().request("h5f7");
    const deadline = required(teacher().deadline);
    const clock = vi
      .spyOn(performance, "now")
      .mockReturnValueOnce(deadline - 1)
      .mockReturnValue(deadline + 1);
    try {
      answer();
    } finally {
      clock.mockRestore();
    }
    teacher().finish();
    teacher().share();
    deliver();
    expect(teacher().rounds[1]?.details?.[1]?.elapsed).toBe(599999);
    expect(a().rounds[1]?.scores).toEqual([[1, 10]]);
  });
  it("keeps attempts, mistakes, hints and solve time private even after publication and late joins", () => {
    const { teacher, start, play, deliver, a, b, roster, students } = setup();
    start(back);
    teacher().allow(true);
    deliver();
    play("d8d7");
    play();
    play("d8d1");
    vi.advanceTimersByTime(46000);
    play("d1e1");
    play(undefined, 1);
    teacher().finish();
    deliver();
    start(scholar);
    const rows = [
      [1, 9],
      [2, -1],
    ];
    expect(teacher().rounds[1]?.details).toEqual({
      1: { result: "Solved with hints", attempts: 3, mistakes: 1, hints: 1, elapsed: 46000 },
      2: { result: "Unfinished", attempts: 0, mistakes: 0, hints: 1, elapsed: null },
    });
    expect(teacher().rounds[1]?.scores).toEqual(rows);
    expect(a().rounds[1]?.scores).toBeNull();
    teacher().share(1);
    deliver();
    expect(b().rounds[1]?.scores).toEqual(rows);
    expect(b().rounds[1]?.details).toBeUndefined();
    expect(roundScores(a().rounds, 1, [1, 2])).toEqual([
      [1, 9, 9],
      [2, -1, -1],
    ]);
    roster([1, 2, 3]);
    deliver();
    expect(required(students[2])().rounds[1]?.scores).toEqual(rows);
    expect(required(students[2])().rounds[1]?.details).toBeUndefined();
    expect(a().rounds[1]?.solution).toBeUndefined();
  });
  it("retains every solution for the teacher and can reveal an old puzzle without publishing or moving the live board", () => {
    const { teacher, start, deliver, roster, students, a, b, sent } = setup();
    start(back);
    teacher().finish();
    deliver();
    start(scholar);
    const live = a().local;
    expect(teacher().rounds[1]?.solution?.line).toBe("d8d1 e3e1 d1e1");
    expect(a().rounds[1]?.solution).toBeUndefined();
    roster([1, 2, 3]);
    deliver();
    const late = required(students[2]);
    expect(late().rounds[1]?.solution).toBeUndefined();
    teacher().shareSolution(1);
    teacher().shareSolution(1);
    teacher().shareSolution(2);
    expect(sent).toHaveLength(3);
    deliver();
    for (const student of [a, b, late]) {
      expect(student().rounds[1]?.solution?.line).toBe("d8d1 e3e1 d1e1");
      expect(student().rounds[1]?.scores).toBeNull();
    }
    expect(a().local).toBe(live);
    expect(a().review).toBeNull();
    expect(teacher().rounds[1]?.published).toBe(false);
    teacher().reset();
    expect(teacher().rounds).toEqual({});
  });
  it("shares teacher drawings only during review and clears them on each step", () => {
    const { teacher, start, deliver, a, b, roster, students, sent } = setup();
    const marks = [
      { orig: "d8", dest: "d1", brush: "green" },
      { orig: "g1", brush: "red" },
    ] as const;
    start();
    teacher().draw([...marks]);
    teacher().finish();
    teacher().draw([...marks]);
    deliver();
    expect(a().shapes).toEqual([]);
    teacher().reveal(0);
    teacher().draw([...marks]);
    const stale = required(sent.at(-1)).notice;
    deliver();
    expect(a().shapes).toEqual(marks);
    a().draw([]);
    expect(a().shapes).toEqual(marks);
    roster([1, 2, 3]);
    deliver();
    expect(required(students[2])().shapes).toEqual(marks);
    teacher().draw(Array(13).fill(marks[0]));
    expect(teacher().annotationOverflow).toBe(true);
    expect(teacher().shapes).toEqual(marks);
    expect(sent).toHaveLength(0);
    teacher().reveal(1);
    deliver();
    a().receive(stale);
    expect(a().shapes).toEqual([]);
    expect(teacher().annotationOverflow).toBe(false);
    teacher().draw([...marks]);
    deliver();
    teacher().reveal(0);
    deliver();
    expect(b().shapes).toEqual([]);
    start();
    a().receive(stale);
    expect(a().shapes).toEqual([]);
  });
  it("keeps a hundred rounds consistent across ten seats, including a late join and out-of-order releases", () => {
    const { teacher, students, roster, sent, start, deliver, play } = setup(9);
    for (let i = 1; i <= 100; ++i) {
      start(scholar);
      play("h5f7", (i - 1) % 9);
      teacher().finish();
      if (i % 2 === 0) teacher().share(i);
      if (i % 3 === 0) teacher().shareSolution(i);
      deliver();
    }
    roster(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(sent.every(({ id }) => id === 10)).toBe(true);
    deliver();
    const late = required(students[9]);
    expect(late().rounds[1]?.scores).toBeNull();
    expect(late().rounds[2]?.solution).toBeUndefined();
    expect(late().rounds[3]?.solution?.line).toBe("h5f7");
    for (let i = 100; i >= 1; --i) {
      teacher().share(i);
      teacher().shareSolution(i);
      deliver();
    }
    const shared = Object.fromEntries(
      Object.entries(teacher().rounds).map(([n, { scores, solution, published, revealed }]) => [
        n,
        { scores, solution, published, revealed },
      ]),
    );
    for (const student of students) {
      expect(student().rounds).toEqual(shared);
      expect(roundScores(student().rounds, 100, [1, 2, 10])).toEqual([
        [1, 10, 120],
        [2, 0, 110],
        [10, 0, 0],
      ]);
    }
    expect(sent).toHaveLength(0);
  });
  it("publishes older rounds in any order without interrupting a new puzzle or leaking hidden points", () => {
    const { teacher, start, play, a, b, deliver, sent, roster, students } = setup();
    for (let i = 1; i <= 10; i++) {
      start(scholar);
      play("h5f7", i % 2);
      teacher().finish();
      if (i === 1 || i === 2) teacher().reveal(0);
      deliver();
    }
    start(back);
    const before = a().local;
    const deadline = a().deadline;
    expect(Object.keys(a().rounds)).toHaveLength(10);
    expect(a().rounds[2]?.solution?.line).toBe("h5f7");
    expect(a().rounds[3]?.solution).toBeUndefined();
    expect(a().rounds[4]?.scores).toBeNull();
    for (const i of [11, 12, 0]) teacher().share(i);
    expect(sent).toHaveLength(0);
    teacher().share(4);
    teacher().share(4);
    expect(sent).toHaveLength(2);
    expect(sent[0]?.notice).toEqual({
      round: 4,
      data: {
        kind: "results",
        scores: [
          [1, 10],
          [2, 0],
        ],
      },
    });
    sent.push(...sent);
    deliver();
    expect(roundScores(a().rounds, 4, [1, 2])).toEqual([
      [1, 10, 10],
      [2, 0, 0],
    ]);
    teacher().share(1);
    deliver();
    expect(roundScores(a().rounds, 4, [1, 2])).toEqual([
      [1, 10, 10],
      [2, 0, 10],
    ]);
    expect(a().activeResults).toBeNull();
    expect(a().local).toBe(before);
    expect(a().deadline).toBe(deadline);
    expect(a().review).toBeNull();
    expect(a().phase).toBe("playing");
    roster([1, 2, 3]);
    deliver();
    const late = required(students[2])();
    expect(late.rounds).toEqual(b().rounds);
    expect(late.activeResults).toBeNull();
    expect(late.deadline).toBe(deadline);
    expect(late.rounds[3]?.scores).toBeNull();
    play("d8d1");
    expect(a().local?.game.moves).toHaveLength(2);
    for (let i = 10; i > 0; i--) teacher().share(i);
    deliver();
    expect(roundScores(a().rounds, 1, [1, 2, 3])).toEqual([
      [1, 0, 50],
      [2, 10, 50],
      [3, 0, 0],
    ]);
    a().reset();
    teacher().reset();
    expect(a().rounds).toEqual({});
    expect(teacher().rounds).toEqual({});
  });
  it("requires a preset timer and a newly prepared puzzle for each round", () => {
    const { teacher, sent, deliver } = setup();
    teacher().prepare(scholar);
    for (const seconds of [0, -1, 30, 60.5, 90, 120, 601, NaN]) {
      teacher().start(0, seconds, 0);
      expect(teacher().phase).toBe("setup");
    }
    expect(sent).toHaveLength(0);
    teacher().start(0, 60, 0);
    teacher().finish();
    deliver();
    teacher().start(0, 60, 0);
    expect(teacher().phase).toBe("ended");
    expect(sent).toHaveLength(0);
  });
  it("starts ten private boards with no answer, library information or coach motif", () => {
    const { teacher, sent, students, deliver } = setup(10);
    const puzzle = { ...back, line: [...back.line] };
    teacher().prepare(puzzle);
    puzzle.line.splice(0);
    expect(sent).toHaveLength(0);
    teacher().start(2, 60, 3);
    expect(sent).toHaveLength(10);
    for (const { notice } of sent)
      expect(notice.data).toEqual({
        kind: "start",
        fen: BACK_RANK_FEN,
        goal: 2,
        remaining: 60000,
        total: 2,
        allowed: false,
        closed: false,
        active: true,
      });
    deliver();
    for (const s of students) {
      expect(s().local?.game.moves).toEqual([]);
      expect(s().motif).toBe(0);
    }
    teacher().allow(true);
    expect(sent).toHaveLength(10);
    deliver();
    expect(students.every((s) => s().local?.allowed)).toBe(true);
    teacher().allow(false, 3);
    deliver();
    expect(students.filter((s) => s().local?.allowed)).toHaveLength(9);
    teacher().allow(true);
    deliver();
    expect(students.every((s) => s().local?.allowed)).toBe(true);
    teacher().allow(false);
    deliver();
    expect(students.some((s) => s().local?.allowed)).toBe(false);
  });
  it("plays the forced reply privately, counts a retry and solves independently", () => {
    const { teacher, a, b, play, start } = setup();
    start();
    play("d8d7");
    expect(a().local?.feedback).toBe("wrong");
    expect(b().local?.feedback).toBe("ready");
    play("d8d1");
    expect(a().local?.feedback).toBe("correct");
    expect(teacher().players[1]?.play.step).toBe(2);
    expect(teacher().players[2]?.play.step).toBe(0);
    expect(a().local?.game.moves.map((m) => m.san)).toEqual(["Rd1+", "Re1"]);
    vi.advanceTimersByTime(1200);
    play("d1e1");
    expect(a().local?.feedback).toBe("solved");
    expect(resultOf(teacher().players[1])).toBe("Solved after retry");
    expect(currentFen(required(b().local).game)).toBe(BACK_RANK_FEN);
    expect(teacher().players[1]?.elapsed).toBe(1200);
  });
  it("only grants hints on request, clears them on revoke and ignores an old hint crossing a new grant", () => {
    const { teacher, a, b, attempts, sent, play, deliver, start } = setup();
    start();
    a().request();
    expect(attempts).toHaveLength(0);
    teacher().allow(true, 1);
    deliver();
    expect(teacher().players[1]?.hints).toBe(0);
    play();
    expect(a().local?.mark).toBe("d8");
    play();
    expect(a().local?.mark).toBe("d8d1");
    expect(b().local?.mark).toBe("");
    teacher().allow(false, 1);
    deliver();
    expect(a().local?.mark).toBe("");
    teacher().allow(true, 1);
    deliver();
    a().request();
    const old = required(attempts.shift());
    teacher().handle(1, old.attempt);
    const delayed = required(sent.shift());
    teacher().allow(false);
    teacher().allow(true);
    deliver();
    a().receive(delayed.notice);
    expect(a().local?.mark).toBe("");
    play("d8d1");
    play();
    expect(a().local?.mark).toBe("d1");
    play("d1e1");
    expect(resultOf(teacher().players[1])).toBe("Solved with hints");
    expect(a().local?.mark).toBe("");
  });
  it("rejects duplicates, foreign seats, stale steps and replies from a previous round", () => {
    const { teacher, a, attempts, sent, deliver, start } = setup();
    start();
    a().request("d8d1");
    a().request("d8d7");
    expect(attempts).toHaveLength(1);
    const first = required(attempts[0]).attempt;
    teacher().handle(19, first);
    teacher().handle(1, { ...first, step: 2 });
    teacher().handle(1, { ...first, action: { kind: "move", uci: "e3e1" } });
    expect(sent).toEqual([]);
    teacher().handle(1, first);
    teacher().handle(1, first);
    expect(sent).toHaveLength(1);
    const old = required(sent.shift());
    teacher().finish();
    teacher().prepare(back);
    teacher().start(1, 60, 0);
    deliver();
    teacher().handle(1, first);
    a().receive(old.notice);
    expect(sent).toEqual([]);
    expect(a().local?.game.moves).toEqual([]);
    expect(teacher().players[1]?.play.step).toBe(0);
  });
  it("locks at the teacher's timeout, including a late attempt and late joins", () => {
    const { teacher, students, a, roster, sent, deliver, attempts, start } = setup();
    start(scholar, 60);
    vi.advanceTimersByTime(42000);
    teacher().allow(true);
    deliver();
    roster([1, 2, 3]);
    expect(sent[0]?.notice.data).toMatchObject({ kind: "start", remaining: 18000, allowed: true });
    deliver();
    a().request("h5f7");
    vi.advanceTimersByTime(19000);
    teacher().handle(1, required(attempts[0]).attempt);
    expect(teacher().phase).toBe("ended");
    deliver();
    expect(a().phase).toBe("ended");
    expect(a().local?.game.moves).toEqual([]);
    expect(resultOf(teacher().players[1])).toBe("Too late");
    roster([1, 3, 4]);
    deliver();
    expect(teacher().players[2]?.left).toBe(true);
    expect(students[3]?.().phase).toBe("ended");
    expect(teacher().players[4]).toBeUndefined();
    teacher().reset();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("reveals only on demand and steps through the line without changing the private solution", () => {
    const { teacher, a, b, start, play, deliver, sent } = setup();
    start(scholar);
    teacher().allow(true);
    deliver();
    play("h5f7");
    expect(a().local?.feedback).toBe("solved");
    expect(resultOf(teacher().players[1])).toBe("Solved");
    teacher().reveal(1);
    teacher().share();
    expect(sent).toEqual([]);
    teacher().finish();
    deliver();
    expect(b().rounds[b().round]?.published).toBeFalsy();
    teacher().share();
    deliver();
    expect(a().local?.feedback).toBe("solved");
    expect(a().rounds[a().round]?.published).toBe(true);
    expect(a().rounds[a().round]?.solution).toBeUndefined();
    expect(a().review).toBeNull();
    teacher().reveal(0);
    deliver();
    expect(a().rounds[a().round]?.solution?.line).toBe("h5f7");
    expect(roundScores(b().rounds, b().round, [1, 2])).toEqual([
      [1, 10, 10],
      [2, 0, 0],
    ]);
    expect(b().review?.moves.length).toBe(0);
    teacher().reveal(1);
    deliver();
    expect(b().review?.moves[0]?.san).toBe("Qxf7#");
    expect(b().local?.game.moves).toHaveLength(0);
    teacher().prepare(back);
    teacher().start(0, 60, 0);
    deliver();
    expect(a().local?.allowed).toBe(false);
    expect(a().review).toBeNull();
    expect(b().rounds[b().round]?.published).toBeFalsy();
  });
  it("keeps scores and teacher details when students leave during play and before publication", () => {
    const { teacher, students, start, play, deliver, roster, sent } = setup(3);
    const observer = required(students[2]);
    start(scholar);
    teacher().allow(true);
    deliver();
    play("h5f7");
    play(undefined, 1);
    roster([2, 3]);
    teacher().finish();
    roster([3, 4]);
    deliver();
    expect(teacher().rounds[1]?.details?.[1]).toMatchObject({ attempts: 1, result: "Solved" });
    expect(teacher().rounds[1]?.details?.[2]).toMatchObject({ hints: 1, result: "Unfinished" });
    expect(observer().rounds[1]?.scores).toBeNull();
    expect(students[3]?.().rounds[1]?.scores).toBeNull();
    start(scholar);
    teacher().share(1);
    expect(sent.map(({ id }) => id)).not.toContain(1);
    expect(sent.map(({ id }) => id)).not.toContain(2);
    deliver();
    for (const student of students.slice(2, 4)) {
      expect(student().rounds[1]?.scores).toEqual([
        [1, 10],
        [2, -1],
        [3, 0],
      ]);
      expect(student().rounds[1]?.details).toBeUndefined();
      expect(student().former).toEqual({ 1: "Ravi", 2: "Ravi" });
      expect(student().phase).toBe("playing");
    }
    teacher().reset();
    observer().reset();
    expect(teacher().former).toEqual({});
    expect(observer().former).toEqual({});
  });
  it("sends a full round in bounded batches when earlier players free seats during play", () => {
    const { teacher, start, roster, play, deliver, sent, students } = setup(10);
    start(scholar);
    play("h5f7", 0);
    roster([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    roster([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    teacher().finish();
    deliver();
    teacher().share();
    const notices = sent.filter((x) => x.id === 3).map((x) => x.notice);
    const viewer = required(students[2]);
    expect(notices.some((n) => n.data.kind === "scorePart")).toBe(true);
    for (const n of notices) {
      if ("scores" in n.data) expect(n.data.scores?.length).toBeLessThanOrEqual(SCORE_ROWS);
      if (n.data.kind !== "results") expect(viewer().rounds[1]?.scores).toBeNull();
      viewer().receive(n);
      viewer().receive(n);
    }
    expect(viewer().rounds[1]?.scores).toEqual(teacher().rounds[1]?.scores);
    expect(viewer().rounds[1]?.scores).toHaveLength(12);
    expect(roundScores(viewer().rounds, 1, [1])).toEqual([[1, 10, 10]]);
    deliver();
    roster([3, 4, 5, 6, 7, 8, 9, 10, 11]);
    roster([3, 4, 5, 6, 7, 8, 9, 10, 11, 13]);
    const late = createPuzzleRoom({ send: vi.fn(), attempt: vi.fn() });
    for (const { id, notice } of sent) if (id === 13) late.getState().receive(notice);
    expect(late.getState().rounds[1]?.scores).toEqual(teacher().rounds[1]?.scores);
  });
  it("sends a full class of 25 its results in packets of at most ten rows", () => {
    expect(MAX_STUDENTS).toBe(25);
    expect(SCORE_ROWS).toBe(10);
    const { teacher, start, roster, play, deliver, sent, students } = setup(25);
    start(scholar);
    play("h5f7", 0);
    teacher().finish();
    deliver();
    teacher().share();
    const kinds = (id: number) =>
      sent
        .filter((x) => x.id === id)
        .map(({ notice: { data } }) => [data.kind, "scores" in data ? data.scores?.length : null]);
    // 25 rows go as 10 + 10 + 5: two parts, then the results that commit the round.
    expect(kinds(25)).toEqual([
      ["scorePart", 10],
      ["scorePart", 10],
      ["results", 5],
    ]);
    deliver();
    const scores = teacher().rounds[1]?.scores;
    expect(scores).toHaveLength(25);
    for (const student of students) expect(student().rounds[1]?.scores).toEqual(scores);
    // A student who joins after the first one left gets every row, in the same batches.
    roster(Array.from({ length: 25 }, (_, i) => i + 2));
    const late = createPuzzleRoom({ send: vi.fn(), attempt: vi.fn() });
    const catchUp = sent.filter(({ id }) => id === 26);
    for (const { notice } of catchUp) {
      if ("scores" in notice.data) expect(notice.data.scores?.length).toBeLessThanOrEqual(SCORE_ROWS);
      late.getState().receive(notice);
    }
    expect(late.getState().rounds[1]?.scores).toEqual(scores);
    expect(late.getState().former[1]).toBe("Ravi");
  });
  it("includes departed students in results sent to late joiners", () => {
    const { teacher, students, start, play, deliver, roster } = setup();
    start(scholar);
    play("h5f7");
    teacher().finish();
    teacher().share();
    deliver();
    roster([2, 3]);
    deliver();
    expect(students[2]?.().rounds[1]?.scores).toEqual([
      [1, 10],
      [2, 0],
    ]);
    expect(students[2]?.().former[1]).toBe("Ravi");
  });
  it("scores one solve and each hint once, with zero for unfinished and unattempted puzzles", () => {
    const { teacher, a, b, students, start, play, deliver, sent, attempts, answer, roster } = setup(4);
    start(scholar);
    teacher().allow(true);
    deliver();
    a().request();
    attempts.push(...attempts);
    answer();
    play();
    play("h5f7");
    play(undefined, 1);
    play("h5g5", 2);
    expect(resultOf(teacher().players[3])).toBe("Unfinished");
    expect(resultOf(teacher().players[4])).toBe("No attempt");
    teacher().finish();
    teacher().finish();
    deliver();
    expect(a().rounds[a().round]?.published).toBeFalsy();
    teacher().share();
    teacher().share();
    expect(sent).toHaveLength(4);
    deliver();
    // Same display name, distinct students. Granting permission costs nothing.
    expect(roundScores(b().rounds, b().round, [1, 2, 3, 4])).toEqual([
      [1, 8, 8],
      [2, -1, -1],
      [3, 0, 0],
      [4, 0, 0],
    ]);
    roster([1, 2, 3, 4, 5]);
    deliver();
    expect(students[4]?.().rounds).toEqual(b().rounds);
    start(scholar);
    expect(b().rounds[b().round]?.published).toBeFalsy();
    expect(a().local?.allowed).toBe(false);
    play("h5f7", 1);
    vi.advanceTimersByTime(61000);
    deliver();
    expect(a().rounds[a().round]?.published).toBeFalsy();
    // A private round counts towards the teacher’s total only.
    start(scholar);
    for (let i = 0; i < 5; i++) play("h5f7", i);
    expect(teacher().phase).toBe("playing");
    teacher().finish();
    teacher().share();
    deliver();
    expect(roundScores(teacher().rounds, 3, [2])).toEqual([[2, 10, 19]]);
    expect(roundScores(a().rounds, 3, [1, 2, 3, 4, 5])).toEqual([
      [1, 10, 18],
      [2, 10, 9],
      [3, 10, 10],
      [4, 10, 10],
      [5, 10, 10],
    ]);
    teacher().reset();
    a().reset();
    roster([1]);
    start(scholar);
    teacher().finish();
    teacher().share();
    deliver();
    expect(roundScores(a().rounds, 1, [1])).toEqual([[1, 0, 0]]);
  });
  it("treats an illegal drag differently from a legal wrong answer and supports underpromotion", () => {
    const { teacher, play, start, a, attempts } = setup();
    expect(teacher().prepare({ fen: INITIAL_FEN, line: ["e2e5"], saved: false })).toBe(false);
    start({ fen: "7k/P7/8/8/8/8/8/4K3 w - - 0 1", line: ["a7a8n"], saved: false });
    a().request("a7a8");
    expect(attempts).toHaveLength(0);
    play("a7a8n");
    expect(a().local?.feedback).toBe("solved");
    expect(teacher().players[1]?.mistakes).toBe(0);
  });
  it.each([
    ["e1g1", "e1h1"],
    ["e1h1", "e1g1"],
    ["e1a1", "e1c1"],
  ])("accepts both ways of castling, recorded %s and played %s", (recorded, played) => {
    const { teacher, play, start, a } = setup();
    start({ fen: "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", line: [recorded], saved: false });
    play(played);
    expect(resultOf(teacher().players[1])).toBe("Solved");
    expect(a().local?.feedback).toBe("solved");
  });
  it("does not include the promotion piece in a square or arrow hint", () => {
    const { teacher, play, deliver, start, a } = setup();
    start({ fen: "7k/P7/8/8/8/8/8/4K3 w - - 0 1", line: ["a7a8n"], saved: false });
    teacher().allow(true);
    deliver();
    play();
    expect(a().local?.mark).toBe("a7");
    play();
    expect(a().local?.mark).toBe("a7a8");
  });
  it("accepts a different immediate checkmate without changing the recorded solution", () => {
    const { teacher, play, start, a, deliver } = setup();
    start({ fen: "6k1/5ppp/p7/8/8/8/5PPP/1RR3K1 w - - 0 2", line: ["b1b8"], saved: false });
    play("c1c8");
    expect(a().local?.feedback).toBe("solved");
    teacher().finish();
    teacher().reveal(1);
    deliver();
    expect(a().review?.moves[0]?.san).toBe("Rb8#");
    expect(a().local?.game.moves[0]?.san).toBe("Rc8#");
  });
  it("keeps all ten seats independent through a five-ply round including delayed duplicates", () => {
    const { teacher, students, attempts, answer, start, play, deliver } = setup(10);
    start({ fen: INITIAL_FEN, line: ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5"], saved: false });
    teacher().allow(true);
    deliver();
    for (const s of students) s().request("d2d4");
    attempts.push(...attempts);
    answer();
    for (let i = 0; i < 10; i++) {
      const p = required(students[i])();
      expect(p.local?.mistakes).toBe(1);
      expect(teacher().players[i + 1]?.mistakes).toBe(1);
      if (i % 2) play("e2e4", i);
      play(undefined, i);
      expect(students[i]?.().local?.mark).toBe(i % 2 ? "g1" : "e2");
    }
    for (let i = 0; i < 10; i++) {
      if (!(i % 2)) play("e2e4", i);
      play("g1f3", i);
      play("f1b5", i);
      expect(teacher().players[i + 1]?.play.step).toBe(5);
    }
    teacher().finish();
    teacher().share();
    deliver();
    for (const s of students) {
      expect(
        roundScores(
          s().rounds,
          1,
          Array.from({ length: 10 }, (_, i) => i + 1),
        ),
      ).toEqual(students.map((_, i) => [i + 1, 9, 9]));
    }
  });
  it("drops late messages on replacement, disconnect and teardown, including timer callbacks", () => {
    const { teacher, start, roster, a, attempts, sent, deliver } = setup();
    start(back, 60);
    expect(teacher().prepare(null)).toBe(false);
    teacher().show(false);
    deliver();
    expect(a().visible).toBe(false);
    teacher().show(true);
    deliver();
    expect(a().visible).toBe(true);
    a().request("d8d1");
    // The departing client gets its own disconnect event and tears down its clock.
    a().reset();
    roster([2]);
    teacher().handle(1, required(attempts[0]).attempt);
    expect(sent).toHaveLength(0);
    expect(teacher().players[1]?.left).toBe(true);
    teacher().finish();
    teacher().share();
    const previous = required(sent.at(-1)).notice;
    teacher().prepare(scholar);
    deliver();
    expect(vi.getTimerCount()).toBe(0);
    teacher().start(0, 60, 0);
    deliver();
    a().receive(previous);
    expect(a().rounds[a().round]?.published).toBeFalsy();
    teacher().reset();
    vi.advanceTimersByTime(61000);
    expect(sent).toHaveLength(0);
    expect(teacher().source).toBeNull();
  });
  it("keeps the private grade in sync when the first requested hint arrives after zero", () => {
    const { teacher, a, attempts, sent, deliver, start } = setup(1);
    start(scholar, 60);
    teacher().allow(true);
    deliver();
    a().request();
    teacher().handle(1, required(attempts[0]).attempt);
    vi.advanceTimersByTime(60000);
    a().receive(required(sent.shift()).notice);
    expect(a().local?.mark).toBe("");
    deliver();
    expect(resultOf(teacher().players[1])).toBe("Unfinished");
    expect(resultOf(a().local)).toBe("Unfinished");
  });
  it("clears local hints at zero during a stall but keeps answers already accepted by the teacher", () => {
    const { teacher, a, b, attempts, deliver, start, play } = setup();
    start(scholar, 60);
    teacher().allow(true);
    deliver();
    play();
    expect(a().local?.mark).toBe("h5");
    a().request();
    b().request("h5f7");
    for (const { id, attempt } of attempts) teacher().handle(id, attempt);
    vi.advanceTimersByTime(60000);
    expect(a().local?.mark).toBe("");
    expect(a().local?.allowed).toBe(false);
    deliver();
    expect(a().local?.pending).toBeNull();
    expect(a().local?.hints).toBe(teacher().players[1]?.hints);
    expect(a().local?.mark).toBe("");
    expect(b().local?.feedback).toBe("solved");
  });
});

/**
 * The Theoretical draws store: lessons step by step, with a stand-in for
 * Stockfish (made-up evaluations: the real engine's are checked in
 * realEngineDraws.test.ts) and progress saved in the `learn.draws` setting.
 */
import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { SquareName } from "@/features/game/game";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { mockCommands } from "@/lib/bindings";
import {
  DRAWS_START,
  type Evaluator,
  engineStep,
  questionAsChoiceStep,
  resetDrawsStore,
  useDrawsStore,
} from "./drawsStore";
import { drawLessonById } from "./lessons";
import { marksOf, type TrySession } from "./tryMoves";
import type { Evaluation } from "./verdict";

const draws = () => useDrawsStore.getState();
const progress = () => useSettingsStore.getState().settings.drawsProgress;
const move = (uci: string) => draws().move(uci.slice(0, 2) as SquareName, uci.slice(2, 4) as SquareName);

/** The settings backend, keeping what is saved. */
function backend(opts: { failSave?: boolean } = {}) {
  const saved: { key: string; valueJson: string }[] = [];
  mockCommands({
    settingsSet: (args) => {
      if (opts.failSave) throw { kind: "database", message: "disk full" };
      saved.push(args);
      return null;
    },
  });
  return saved;
}

/**
 * A stand-in for Stockfish: the answer for "fen|moves" from `answers`, else
 * level with no best move. Records what it was asked.
 */
function engine(answers: Record<string, Partial<Evaluation>> = {}, fail = false) {
  const asked: string[] = [];
  const evaluator: Evaluator = {
    async evaluate(startFen, moves) {
      const key = `${startFen}|${moves.join(" ")}`;
      asked.push(key);
      if (fail) throw new Error("the engine stopped");
      const turn = (startFen.split(" ")[1] === "w") === (moves.length % 2 === 0) ? "white" : "black";
      return { score: { kind: "cp", value: 0 }, best: null, turn, ...answers[key] };
    },
  };
  draws().setEvaluator(evaluator);
  return asked;
}

function lesson(id: string) {
  const l = drawLessonById(id);
  if (!l) throw new Error(id);
  return l;
}

/**
 * A stand-in for Stockfish that answers only when the test says so: each
 * question waits in the list returned, with `answer` to reply.
 */
function waitingEngine() {
  const waiting: { key: string; answer(e?: Partial<Evaluation>): void }[] = [];
  draws().setEvaluator({
    evaluate(startFen, moves) {
      const turn = (startFen.split(" ")[1] === "w") === (moves.length % 2 === 0) ? "white" : "black";
      return new Promise((resolve) => {
        waiting.push({
          key: `${startFen}|${moves.join(" ")}`,
          answer: (e = {}) => resolve({ score: { kind: "cp", value: 0 }, best: null, turn, ...e }),
        });
      });
    },
  });
  return waiting;
}

const cp = (value: number) => ({ kind: "cp", value }) as const;
const trial = (): TrySession => {
  const t = draws().trial;
  if (!t) throw new Error("no moves to try here");
  return t;
};
const tried = () => trial().game.moves.map((m) => m.san);

// White: Ke5, Pe4; Black: Ke7. White to move: a draw (the King and pawn lesson's question, step 2).
const OPP = "8/4k3/8/4K3/4P3/8/8/8 w - - 0 1";
// White: Kd5, Pe4; Black: Ke7, to move (the King and pawn lesson's step 4).
const KD5 = "8/4k3/8/3K4/4P3/8/8/8 b - - 0 1";
// The King and pawn practice: White Kd4, Pe4; Black Ke6, to move.
const KP = "8/8/4k3/8/3KP3/8/8/8 b - - 0 1";

describe("the Theoretical draws store", () => {
  it("starts on the list, and actions without a lesson change nothing", () => {
    expect(draws()).toMatchObject(DRAWS_START);
    move("e2e4");
    draws().choose("yes");
    draws().showHint();
    draws().restartStep();
    draws().next();
    draws().goToStep(2);
    draws().takeBack();
    draws().openLesson("no-such-lesson");
    expect(draws()).toMatchObject(DRAWS_START);
  });

  it("turns questions into Yes/No choices and hold steps into the step engine's moves", () => {
    const kp = lesson("king-pawn");
    expect(engineStep(kp.steps[0] as never)).toBeNull(); // a read step
    expect(engineStep(kp.steps[5] as never)).toBeNull(); // the practice
    const q = kp.steps[1];
    if (q?.kind !== "question") throw new Error("not a question");
    expect(questionAsChoiceStep(q)).toMatchObject({
      kind: "choice",
      choices: [
        { value: "yes", label: "Yes: White wins" },
        { value: "no", label: "No: it is a draw" },
      ],
      answer: "no",
    });
    expect(questionAsChoiceStep({ ...q, side: "black", wins: true })).toMatchObject({
      choices: [{ label: "Yes: Black wins" }, { label: "No: it is a draw" }],
      answer: "yes",
    });
    expect(engineStep(kp.steps[3] as never)).toMatchObject({
      kind: "play",
      goal: { type: "moves", moves: ["e7d7"] },
      solution: ["e7d7"],
    });
  });

  it("a read step is done once shown; a question is answered until it is right", async () => {
    const saved = backend();
    draws().openLesson("king-pawn");
    expect(draws()).toMatchObject({ lesson: "king-pawn", index: 0, step: null, practice: null });
    await waitFor(() => expect(progress().steps["king-pawn"]).toEqual(["in-front"]));
    expect(saved.at(-1)?.key).toBe("learn.draws");
    draws().next();
    draws().choose("yes");
    expect(draws().step).toMatchObject({ status: "playing", wrong: "yes" });
    draws().choose("maybe"); // not an answer
    draws().choose("no");
    expect(draws().step?.status).toBe("done");
    await waitFor(() => expect(progress().steps["king-pawn"]).toEqual(["in-front", "opposition-white"]));
    draws().choose("yes"); // done: nothing changes
    expect(draws().step?.status).toBe("done");
  });

  it("a hold step: a losing move is put back and reviewed by Stockfish; a hint after two; the holding move", async () => {
    backend();
    const asked = engine({
      [`${KD5}|e7e8`]: { score: { kind: "cp", value: 628 }, best: "d5e6" },
      [`${KD5}|`]: { best: "e7d7" },
      [`${KD5}|e7d7`]: { score: { kind: "cp", value: 4 }, best: "d5c5" },
    });
    draws().openLesson("king-pawn");
    draws().goToStep(3);
    const sync = draws().sync;
    move("e7e8");
    expect(draws().step).toMatchObject({ status: "playing", misses: 1, fen: KD5 });
    expect(draws().sync).toBe(sync + 1); // the board puts the piece back
    await waitFor(() => expect(draws().review?.title).toBe("Stockfish: this loses (+6.3)"));
    expect(draws().review).toMatchObject({
      reason: "After Ke8, Stockfish's best reply is Ke6, taking the opposition.",
      preferredText: "Stockfish preferred Kd7.",
    });
    expect(asked).toEqual([`${KD5}|e7e8`, `${KD5}|`]);
    draws().showHint();
    expect(draws().hint).toBeNull();

    move("e7d6"); // not legal: next to White's king; nothing asked
    expect(draws().step?.feedback?.kind).toBe("illegal");
    expect(draws().review).toBeNull();
    draws().showHint();
    expect(draws().hint).toEqual({ arrow: ["e7", "d7"] });

    move("e7d7");
    expect(draws().step?.status).toBe("done");
    await waitFor(() => expect(draws().review?.title).toBe("Stockfish: still a draw (0.0)"));
    expect(asked.at(-1)).toBe(`${KD5}|e7d7`); // a holding move: only the position after it
    await waitFor(() => expect(progress().steps["king-pawn"]).toContain("take-opposition"));
  });

  it("a review that arrives after the step has changed is dropped; without an engine, or when it fails, it says why", async () => {
    backend();
    engine();
    draws().openLesson("king-pawn");
    draws().goToStep(3);
    move("e7e8");
    draws().restartStep(); // before Stockfish answers
    await new Promise((done) => setTimeout(done, 10));
    expect(draws().review).toBeNull();

    draws().setEvaluator(null);
    move("e7e8");
    await waitFor(() => expect(draws().engineError).toBe("the engine is not running"));
    engine({}, true);
    draws().restartStep();
    move("e7e8");
    await waitFor(() => expect(draws().engineError).toBe("the engine stopped"));
  });

  it("says when progress cannot be saved", async () => {
    backend({ failSave: true });
    draws().openLesson("rook-pawn");
    await waitFor(() => expect(draws().saveError).toBe("disk full"));
    expect(progress()).toEqual({ done: [], steps: {} });
  });

  it("the practice: a losing move is answered, the preferred move named, and taken back; a holding one answered", async () => {
    backend();
    const asked = engine({
      [`${KP}|e6e7`]: { score: { kind: "cp", value: 628 }, best: "d4e5" },
      [`${KP}|`]: { best: "e6d6", score: { kind: "cp", value: -8 } },
      [`${KP}|e6d6`]: { score: { kind: "cp", value: 0 }, best: "d4c4" },
    });
    draws().openLesson("king-pawn");
    draws().goToStep(5);
    const sync = draws().sync;
    move("e6e5"); // not legal: refused, the board redrawn
    expect(draws().sync).toBe(sync + 1);

    move("e6e7");
    expect(draws().practice?.judging).toBe("e6e7");
    await waitFor(() => expect(draws().practice?.last?.preferredText).toBe("Stockfish preferred Kd6."));
    const lost = draws().practice;
    expect(lost?.status).toBe("lost");
    expect(lost?.game.moves.map((m) => m.san)).toEqual(["Ke7", "Ke5"]);
    expect(lost?.last).toMatchObject({
      title: "Stockfish: this loses (+6.3)",
      reason: "After Ke7, Stockfish's best reply is Ke5, taking the opposition.",
    });
    expect(asked).toEqual([`${KP}|e6e7`, `${KP}|`]);

    draws().takeBack();
    expect(draws().practice).toMatchObject({ status: "playing", last: null });
    move("e6d6");
    await waitFor(() => expect(draws().practice?.game.moves.map((m) => m.san)).toEqual(["Kd6", "Kc4"]));
    expect(draws().practice?.last?.title).toBe("Stockfish: still a draw (0.0)");
    draws().takeBack(); // nothing to take back
    expect(draws().practice?.game.moves).toHaveLength(2);
  });

  it("the practice: an answer for a game started again is dropped; a failure is said", async () => {
    backend();
    engine();
    draws().openLesson("king-pawn");
    draws().goToStep(5);
    move("e6d6");
    draws().restartStep(); // before Stockfish answers
    await new Promise((done) => setTimeout(done, 10));
    expect(draws().practice?.game.moves).toEqual([]);

    engine({}, true);
    move("e6d6");
    await waitFor(() => expect(draws().engineError).toBe("the engine stopped"));
  });

  it("the practice: when asking for the preferred move fails, the loss stays and the failure is said", async () => {
    backend();
    let calls = 0;
    draws().setEvaluator({
      async evaluate() {
        calls++;
        if (calls === 2) throw new Error("the engine stopped");
        return { score: { kind: "cp", value: 628 }, best: "d4e5", turn: "white" };
      },
    });
    draws().openLesson("king-pawn");
    draws().goToStep(5);
    move("e6e7");
    await waitFor(() => expect(draws().engineError).toBe("the engine stopped"));
    expect(draws().practice?.status).toBe("lost");
    expect(draws().practice?.last?.preferredText).toBe("");
  });

  it("a held practice is saved as the step done, and the lesson's end follows", async () => {
    backend();
    engine();
    draws().openLesson("rook-pawn");
    draws().goToStep(3);
    // The rook pawn practice with the step shortened to one move by the test: Kc8 holds it.
    const p = draws().practice;
    if (!p) throw new Error("no practice");
    useDrawsStore.setState({ practice: { ...p, step: { ...p.step, moves: 1 } } });
    move("d7c8");
    await waitFor(() => expect(draws().practice?.status).toBe("held"));
    await waitFor(() => expect(progress().steps["rook-pawn"]).toEqual(["corner", "practice"])); // the read step on opening
    draws().next();
    expect(draws().ended).toBe(true);
    draws().goToStep(0);
    expect(draws()).toMatchObject({ index: 0, ended: false });
  });

  it("a lesson with every step done is finished, and opens again from its start", async () => {
    backend();
    engine();
    draws().openLesson("tricks");
    draws().choose("no"); // stalemate
    draws().next();
    move("e1f1"); // Rf1+, the only move that holds
    expect(draws().step?.status).toBe("done");
    draws().next();
    const p = draws().practice;
    if (!p) throw new Error("no practice");
    useDrawsStore.setState({ practice: { ...p, step: { ...p.step, moves: 1 } } });
    move("e1f1");
    await waitFor(() => expect(progress().done).toEqual(["tricks"]));
    draws().openLesson(null);
    expect(draws().lesson).toBeNull();
    draws().openLesson("tricks");
    expect(draws().index).toBe(0);
  });

  it("moves where none is asked for change nothing; a move after the step is done only redraws", () => {
    backend();
    engine();
    draws().openLesson("king-pawn"); // a read step
    const sync = draws().sync;
    move("e3d3");
    expect(draws().sync).toBe(sync);
    draws().goToStep(99); // no such step
    expect(draws().index).toBe(0);
    draws().goToStep(3);
    move("e7d7");
    const done = draws().sync;
    move("d7c7");
    expect(draws().sync).toBe(done + 1);
    draws().cancelMove();
    expect(draws().sync).toBe(done + 2);
    resetDrawsStore();
    expect(draws()).toMatchObject(DRAWS_START);
  });
});

describe("trying moves on a question step", () => {
  it("the board is free for both sides in turn, legal moves only; each move is marked from Stockfish's evaluations", async () => {
    backend();
    const asked = engine({
      [`${OPP}|`]: { score: cp(0), best: "e5d5" },
      [`${OPP}|e5d5`]: { score: cp(0), best: "e7d7" },
      // 1…Kf6 lets White's king reach d6, a key square of the e-pawn: a win (made up: +3).
      [`${OPP}|e5d5 e7f6`]: { score: cp(300), best: "d5d6" },
    });
    draws().openLesson("king-pawn");
    draws().goToStep(1);
    expect(trial().game).toMatchObject({ startFen: OPP, moves: [] });
    const sync = draws().sync;
    move("e7d7"); // Black may not move first: White is to move
    move("e5e6"); // next to Black's king: a king may not move into check
    expect(draws().sync).toBe(sync + 2); // each piece put back
    expect(tried()).toEqual([]);
    expect(asked).toEqual([]);

    move("e5d5");
    move("e7f6");
    expect(tried()).toEqual(["Kd5", "Kf6"]);
    // Kd5 is Stockfish's choice; Kf6 throws the draw away (3 pawns).
    await waitFor(() => expect(marksOf(trial())).toEqual(["best", "blunder"]));
    expect(asked).toEqual([`${OPP}|`, `${OPP}|e5d5`, `${OPP}|e5d5 e7f6`]);
    expect(draws().marking).toBeNull();
    expect(draws().step?.status).toBe("playing"); // the question is still open
  });

  it("back to the position: the moves go, Stockfish's answers stay; the same move is marked again at once", async () => {
    backend();
    const asked = engine({ [`${OPP}|`]: { score: cp(0), best: "e5d4" } });
    draws().openLesson("king-pawn");
    draws().goToStep(1);
    move("e5d5");
    await waitFor(() => expect(marksOf(trial())).toEqual(["excellent"])); // nothing lost, not Stockfish's choice
    draws().backToPosition();
    expect(trial().game).toMatchObject({ startFen: OPP, moves: [] });
    draws().backToPosition(); // already there
    expect(tried()).toEqual([]);
    move("e5d5");
    expect(marksOf(trial())).toEqual(["excellent"]);
    expect(asked).toHaveLength(2);
  });

  it("answering works before and after trying moves; an answer puts the board back on the lesson's position", async () => {
    backend();
    engine();
    draws().openLesson("king-pawn");
    draws().goToStep(1);
    draws().choose("yes"); // wrong: Black has the opposition
    expect(draws().step).toMatchObject({ status: "playing", wrong: "yes" });
    move("e5d5");
    move("e7d7");
    expect(tried()).toEqual(["Kd5", "Kd7"]);
    draws().choose("yes"); // wrong again: the board goes back
    expect(tried()).toEqual([]);
    move("e5f5");
    draws().choose("no");
    expect(draws().step?.status).toBe("done");
    expect(draws().step?.feedback?.text).toContain("Black has the opposition");
    expect(tried()).toEqual([]);
    await waitFor(() => expect(progress().steps["king-pawn"]).toContain("opposition-white"));
    // The board stays free after the answer, to follow the explanation's moves.
    move("e5d5");
    expect(tried()).toEqual(["Kd5"]);
    draws().choose("no"); // answered already: nothing changes
    expect(tried()).toEqual(["Kd5"]);
  });

  it("a pawn reaching the last rank becomes the piece chosen", () => {
    backend();
    engine();
    draws().openLesson("queen-pawn");
    draws().goToStep(1); // White: Kh8, Qh1; Black: Ke2, Pd2
    move("h8g8");
    const sync = draws().sync;
    move("d2d1"); // a promotion needs its piece
    expect(draws().sync).toBe(sync + 1);
    draws().move("d2", "d1", "queen");
    expect(tried()).toEqual(["Kg8", "d1=Q"]);
  });

  it("read, hold and practice steps have no free board; a dead position is played on, a stalemate takes no move", () => {
    backend();
    engine();
    draws().openLesson("not-enough");
    expect(draws().trial).toBeNull(); // a read step
    draws().goToStep(1); // king and bishop against king: a dead position (5.2.2), played on all the same
    move("e3d3");
    expect(tried()).toEqual(["Kd3"]);
    draws().openLesson("tricks"); // Black to move is stalemated (5.2.1): no legal move at all
    move("e8d7");
    expect(tried()).toEqual([]);
    draws().openLesson("king-pawn");
    draws().goToStep(3);
    expect(draws().trial).toBeNull(); // a hold step
    draws().goToStep(5);
    expect(draws().trial).toBeNull(); // the practice
    draws().backToPosition(); // nothing to go back to
    expect(draws().trial).toBeNull();
  });

  it("when Stockfish fails it says why, and the next move asks again", async () => {
    backend();
    engine({}, true);
    draws().openLesson("king-pawn");
    draws().goToStep(1);
    move("e5d5");
    await waitFor(() => expect(draws().engineError).toBe("the engine stopped"));
    expect(draws().marking).toBeNull();
    expect(marksOf(trial())).toEqual([null]);
    const asked = engine({ [`${OPP}|`]: { score: cp(0), best: "e5d5" } });
    move("e7d7");
    await waitFor(() => expect(marksOf(trial())).toEqual(["best", "excellent"]));
    expect(asked).toEqual([`${OPP}|`, `${OPP}|e5d5`, `${OPP}|e5d5 e7d7`]);
    expect(draws().engineError).toBeNull();
  });

  it("an answer about another step's position is dropped; after a reset, a late answer changes nothing", async () => {
    backend();
    const waiting = waitingEngine();
    draws().openLesson("king-pawn");
    draws().goToStep(1);
    move("e5d5");
    expect(waiting.map((w) => w.key)).toEqual([`${OPP}|`]);
    draws().goToStep(2); // the same position with Black to move: another question
    const black = trial();
    waiting[0]?.answer({ best: "e5d5" });
    await waitFor(() => expect(draws().marking).toBeNull());
    expect(draws().trial).toBe(black); // nothing added from the other position
    expect(waiting).toHaveLength(1);

    move("e7d7");
    expect(waiting.map((w) => w.key)).toEqual([`${OPP}|`, "8/4k3/8/4K3/4P3/8/8/8 b - - 0 1|"]);
    resetDrawsStore();
    waiting[1]?.answer();
    await new Promise((done) => setTimeout(done, 10));
    expect(draws()).toMatchObject(DRAWS_START);
    expect(waiting).toHaveLength(2); // nothing more asked
  });
});

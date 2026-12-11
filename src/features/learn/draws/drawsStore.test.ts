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

import { describe, expect, it } from "vitest";
import {
  mockCommands,
  type VisionAnswer,
  type VisionSessionInput_Deserialize,
  type VisionSessionSummary_Serialize,
} from "@/lib/bindings";
import { currentRound } from "./memorySession";
import { MEMORY_START, useMemoryStore } from "./memoryStore";
import { movesAnswer } from "./movesInHead";
import { useVisionStore } from "./visionStore";

const memory = () => useMemoryStore.getState();
const T0 = 3_000_000;

/** The backend keeping saved sessions in memory, as the database would. */
function backend(options: { failSave?: boolean } = {}) {
  const saved: VisionSessionInput_Deserialize[] = [];
  const calls = mockCommands({
    visionSaveSession: ({ session }) => {
      if (options.failSave) throw { kind: "database", message: "disk full" };
      saved.push(session);
      const summary: VisionSessionSummary_Serialize = {
        id: `id-${saved.length}`,
        drill: session.drill,
        variant: session.variant,
        side: session.side,
        coordinates: session.coordinates,
        plannedQuestions: session.plannedQuestions ?? null,
        sprintSeconds: session.sprintSeconds ?? null,
        startedAt: session.startedAt,
        endedAt: session.endedAt,
        completed: session.completed,
        answers: session.answers.length,
        correct: session.answers.filter((a) => a.correct).length,
        medianMs: 1,
      };
      return summary;
    },
    visionProgress: ({ drill }) => ({
      answers: saved
        .filter((s) => s.drill === drill)
        .flatMap((s, i) =>
          s.answers.map((a): VisionAnswer => ({ ...a, sessionId: `id-${i + 1}`, endedAt: s.endedAt })),
        ),
      sessions: [],
    }),
    visionOverview: () => [],
  });
  return { saved, calls };
}

const settle = () => new Promise((done) => setTimeout(done, 0));

describe("the memory drills' store", () => {
  it("starts with nothing being played, 10 seconds and 5 pieces", () => {
    expect(memory()).toMatchObject(MEMORY_START);
    expect(MEMORY_START.memorySettings).toEqual({ seconds: "10", pieces: "5" });
  });

  it("plays Remember a position with the Board vision side and coordinates, and saves it at the end", async () => {
    const { saved } = backend();
    useVisionStore.getState().setSettings({ side: "black", coordinates: "hidden" });
    memory().setMemorySettings({ seconds: "5", pieces: "8" });
    await memory().startPosition({ seed: 4, now: T0 });
    const s = memory().position;
    expect(s?.vision).toMatchObject({ side: "black", coordinates: "hidden" });
    expect(s?.settings).toEqual({ seconds: "5", pieces: "8" });
    memory().tick(T0 + 4000);
    expect(memory().position?.status).toBe("showing");
    memory().tick(T0 + 5000);
    expect(memory().position?.status).toBe("placing");
    memory().select("K");
    memory().clickSquare("a1");
    expect(currentRound(memory().position as never).placed).toEqual({ a1: "K" });
    memory().check(T0 + 9000);
    memory().show("placed");
    expect(memory().position?.shows).toBe("placed");
    for (let i = 1; i < 5; i++) {
      memory().nextPosition(T0 + 10_000 * i);
      memory().hide(T0 + 10_000 * i + 100);
      memory().check(T0 + 10_000 * i + 200);
    }
    memory().nextPosition(T0 + 60_000);
    expect(memory().position?.status).toBe("done");
    await settle();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ drill: "remember-position", variant: "eight-five", side: "black" });
    expect(memory().save).toEqual({ status: "saved" });
    // Progress is reloaded into the Board vision store, as for every drill.
    expect(useVisionStore.getState().progress["remember-position"]?.answers.length).toBe(
      saved[0]?.answers.length,
    );
    memory().close();
    expect(memory().position).toBeNull();
  });

  it("from real games: loads the bundled games first", async () => {
    backend();
    memory().setMemorySettings({ pieces: "games" });
    await memory().startPosition({ seed: 2, now: T0 });
    expect(memory().position?.positions.every((p) => p.source?.includes(", after "))).toBe(true);
    expect(memory().starting).toBe(false);
  });

  it("stopping with nothing checked goes back to the drill page; after a check, to the results", async () => {
    const { saved } = backend();
    await memory().startPosition({ seed: 1, now: T0 });
    memory().stop(T0 + 10);
    expect(memory().position).toBeNull();
    await memory().startPosition({ seed: 1, now: T0 });
    memory().hide(T0 + 1);
    memory().check(T0 + 2);
    memory().stop(T0 + 3);
    expect(memory().position).toMatchObject({ status: "done", stopped: true });
    await settle();
    expect(saved[0]?.completed).toBe(false);
  });

  it("a failed save says why and can be tried again", async () => {
    backend({ failSave: true });
    await memory().startPosition({ seed: 1, now: T0 });
    memory().hide(T0 + 1);
    memory().check(T0 + 2);
    memory().stop(T0 + 3);
    await settle();
    expect(memory().save).toEqual({ status: "error", message: "disk full" });
    const { saved } = backend();
    await memory().saveSession();
    expect(saved).toHaveLength(1);
    expect(memory().save).toEqual({ status: "saved" });
  });

  it("plays Moves in your head from the level saved last, and keeps the level it reached", async () => {
    const { saved } = backend();
    useVisionStore.setState({
      progress: {
        "moves-in-head": {
          answers: [6, 6].map((level) => ({
            sessionId: "old",
            side: "white",
            target: "e4",
            prompt: `${level} piece`,
            given: "empty",
            correct: true,
            review: false,
            ms: 1,
            endedAt: 1,
          })),
          sessions: [],
        },
      },
    });
    await memory().startMoves({ seed: 8, now: T0 });
    let s = memory().moves;
    expect(s?.level).toBe(7); // 6, then two right
    expect(s?.question.line.moves).toHaveLength(7);
    memory().answer("nonsense", T0 + 1000); // wrong
    expect(memory().moves?.level).toBe(6);
    memory().nextQuestion(T0 + 2000);
    s = memory().moves;
    expect(s?.question.line.moves).toHaveLength(6);
    memory().answer(movesAnswer(s?.question as never), T0 + 3000);
    memory().stop(T0 + 4000);
    await settle();
    expect(saved[0]).toMatchObject({ drill: "moves-in-head", completed: false });
    expect(memory().lastLevel).toBe(6);
    memory().close();
    // The next session starts at the level this one reached, even before the saved answers are read.
    useVisionStore.setState({ progress: {} });
    await memory().startMoves({ seed: 9, now: T0 });
    expect(memory().moves?.level).toBe(6);
    // Stopping before an answer: back to the drill page, nothing saved.
    memory().stop(T0);
    expect(memory().moves).toBeNull();
    expect(saved).toHaveLength(1);
  });

  it("does nothing without a session, and does not start twice at once", async () => {
    backend();
    memory().tick();
    memory().answer("x");
    memory().nextQuestion();
    memory().stop();
    await memory().saveSession();
    expect(memory().save).toEqual({ status: "idle" });
    const first = memory().startMoves({ seed: 1, now: T0 });
    const second = memory().startMoves({ seed: 2, now: T0 });
    await Promise.all([first, second]);
    expect(memory().moves?.rng).toBeDefined();
    expect(memory().starting).toBe(false);
  });
});

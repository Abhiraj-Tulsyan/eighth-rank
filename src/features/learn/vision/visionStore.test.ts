import { describe, expect, it } from "vitest";
import { mockCommands, type VisionSessionSummary_Serialize } from "@/lib/bindings";
import { answerOf } from "./drills";
import { SIDE_FLASH_MS } from "./visionSession";
import { drillOf, useVisionStore, VISION_START } from "./visionStore";

const vision = () => useVisionStore.getState();

function summary(id: string): VisionSessionSummary_Serialize {
  return {
    id,
    drill: "find-square",
    variant: "",
    side: "white",
    coordinates: "edges",
    plannedQuestions: 10,
    sprintSeconds: null,
    startedAt: 1,
    endedAt: 2,
    completed: true,
    answers: 1,
    correct: 1,
    medianMs: 1,
  };
}

describe("the Board vision store", () => {
  it("starts on the list of drills, random side, ten questions, coordinates on the edges", () => {
    expect(vision()).toMatchObject(VISION_START);
    expect(VISION_START.settings).toEqual({ side: "random", coordinates: "edges", length: "10" });
  });

  it("plays a drill group's chosen mode, else its first", () => {
    expect(drillOf("diagonals", {})).toBe("diagonal-same");
    expect(drillOf("diagonals", { diagonals: "diagonal-name" })).toBe("diagonal-name");
    expect(drillOf("diagonals", { diagonals: "find-square" })).toBe("diagonal-same"); // not one of its modes
    expect(drillOf("nonsense", {})).toBe("find-square");
  });

  it("loads a drill's progress when its page opens or its mode changes", async () => {
    const calls = mockCommands({
      visionProgress: () => ({ answers: [], sessions: [summary("s1")] }),
      visionOverview: () => [],
    });
    vision().openGroup("piece-moves");
    vision().setMode("piece-reach");
    await new Promise((done) => setTimeout(done, 0));
    expect(calls.calls.map((c) => c.args)).toEqual([{ drill: "piece-move" }, { drill: "piece-reach" }]);
    expect(vision().progress["piece-reach"]?.sessions[0]?.id).toBe("s1");
  });

  it("shows the progress of the side chosen, and keeps it when Random is chosen", () => {
    vision().setSettings({ side: "black" });
    expect(vision().statsSide).toBe("black");
    vision().setSettings({ side: "random" });
    expect(vision().statsSide).toBe("black");
  });

  it("does nothing without a drill open, and saves nothing for a session without answers", async () => {
    const calls = mockCommands({
      visionProgress: () => ({ answers: [], sessions: [] }),
      visionOverview: () => [],
    });
    vision().start();
    expect(vision().session).toBeNull();
    vision().openGroup("find-square");
    vision().start({ seed: 1, now: 1000 });
    vision().stop(2000); // nothing answered: straight back to the drill page
    expect(vision().session).toBeNull();
    await vision().saveSession();
    expect(calls.calls.filter((c) => c.command === "visionSaveSession")).toHaveLength(0);
  });

  it("only the first answer counts, and a finished session is saved once", async () => {
    const calls = mockCommands({
      visionProgress: () => ({ answers: [], sessions: [] }),
      visionOverview: () => [],
      visionSaveSession: () => summary("saved"),
    });
    vision().openGroup("light-dark");
    vision().setSettings({ side: "white" });
    vision().start({ seed: 2, now: 1000 });
    const q = vision().session?.question;
    if (!q) throw new Error("no question");
    // Started at 1000; the first question shows its side for SIDE_FLASH_MS, then its time starts.
    vision().answer(answerOf(q), 1000 + SIDE_FLASH_MS + 500);
    vision().answer(answerOf(q) === "light" ? "dark" : "light", 1000 + SIDE_FLASH_MS + 600); // ignored
    expect(vision().session?.answers).toEqual([expect.objectContaining({ correct: true, ms: 500 })]);
    vision().stop(5000);
    await new Promise((done) => setTimeout(done, 0));
    expect(calls.calls.filter((c) => c.command === "visionSaveSession")).toHaveLength(1);
    expect(vision().save).toEqual({ status: "saved" });
    expect(vision().lastEnded).toMatchObject({
      drill: "light-dark",
      answers: [expect.objectContaining({ side: "white", correct: true })],
      savedId: "saved",
    });
    vision().closeSession();
    expect(vision().session).toBeNull();
  });
});

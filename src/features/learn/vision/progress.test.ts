import { describe, expect, it } from "vitest";
import type { VisionAnswer } from "@/lib/bindings";
import {
  accuracyStep,
  HEAT_LEGEND,
  HEAT_STEPS,
  historyFor,
  percent,
  seconds,
  speedStep,
  squareStats,
  summarise,
  weakestSquares,
} from "./progress";

function row(target: string, correct: boolean, ms: number, side = "white"): VisionAnswer {
  return {
    sessionId: "s",
    side,
    target,
    prompt: target,
    given: target,
    correct,
    review: false,
    ms,
    endedAt: 1,
  };
}

describe("progress", () => {
  it("summarises accuracy and the median time", () => {
    expect(summarise([])).toEqual({ answers: 0, correct: 0, accuracy: null, medianMs: null });
    expect(
      summarise([
        { correct: true, ms: 1000 },
        { correct: false, ms: 3000 },
        { correct: true, ms: 2000 },
        { correct: true, ms: 800 },
      ]),
    ).toEqual({ answers: 4, correct: 3, accuracy: 0.75, medianMs: 1500 });
  });

  it("gives the selection one side's answers, oldest first", () => {
    const answers = [row("a1", true, 1), row("b2", false, 2, "black"), row("c3", true, 3)];
    expect(historyFor(answers, "white")).toEqual([
      { target: "a1", correct: true, ms: 1, review: false },
      { target: "c3", correct: true, ms: 3, review: false },
    ]);
    expect(historyFor(answers, "black").map((a) => a.target)).toEqual(["b2"]);
  });

  it("counts per square; a diagonal's answers count for each of its squares", () => {
    const stats = squareStats([row("e4", true, 1000), row("e4", false, 3000), row("a7-b8", true, 500)]);
    expect([...stats.keys()]).toEqual(["e4", "a7", "b8"]);
    expect(stats.get("e4")).toEqual({ answers: 2, correct: 1, accuracy: 0.5, medianMs: 2000 });
    expect(stats.get("b8")).toEqual({ answers: 1, correct: 1, accuracy: 1, medianMs: 500 });
  });

  it("darkens a square with more misses or a slower time than usual", () => {
    expect([1, 0.95, 0.9, 0.85, 0.75, 0.7, 0.6, 0.5, 0.2].map(accuracyStep)).toEqual([
      0, 0, 1, 1, 2, 2, 3, 3, 4,
    ]);
    expect([700, 800, 1000, 1200, 1500, 1700].map((ms) => speedStep(ms, 1000))).toEqual([0, 0, 1, 2, 3, 4]);
    expect(speedStep(500, 0)).toBe(1);
    expect(HEAT_STEPS).toHaveLength(5);
    expect(HEAT_LEGEND.accuracy).toHaveLength(5);
    expect(HEAT_LEGEND.speed).toHaveLength(5);
  });

  it("lists the weakest squares answered at least twice", () => {
    const stats = squareStats([
      row("a1", false, 1),
      row("a1", false, 1),
      row("b2", true, 1),
      row("b2", false, 5),
      row("c3", false, 1), // once only
      row("d4", true, 1),
      row("d4", true, 1),
    ]);
    expect(weakestSquares(stats, 5)).toEqual(["a1", "b2"]);
    expect(weakestSquares(stats, 1)).toEqual(["a1"]);
  });

  it("writes seconds and percentages", () => {
    expect(seconds(1449)).toBe("1.4 s");
    expect(seconds(null)).toBe("–");
    expect(percent(0.867)).toBe("87%");
    expect(percent(null)).toBe("–");
  });
});

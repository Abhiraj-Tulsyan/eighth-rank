import { describe, expect, it } from "vitest";
import { wrongMoveMarks } from "./wrongMove";

const shown = (marks: { square: string; svg: string }[]) =>
  marks.map(
    (m) => `${/data-end="(\w+)"/.exec(m.svg)?.[1]} ${m.square} ${/fill-opacity="([\d.]+)"/.exec(m.svg)?.[1]}`,
  );

describe("the red tint of a wrong move", () => {
  it("tints the move's two squares, the square it went to a little stronger", () => {
    expect(shown(wrongMoveMarks({ uci: "b1b7", at: "p1:1:playing" }, "p1:1:playing"))).toEqual([
      "from b1 0.22",
      "to b7 0.38",
    ]);
  });

  it("is light: never more than 40% red, under the pieces", () => {
    for (const m of wrongMoveMarks({ uci: "e7e8q", at: "x" }, "x")) {
      expect(Number(/fill-opacity="([\d.]+)"/.exec(m.svg)?.[1])).toBeLessThanOrEqual(0.4);
      expect(m.above).toBeFalsy();
    }
    // A promotion's letter is not a square.
    expect(wrongMoveMarks({ uci: "e7e8q", at: "x" }, "x").map((m) => m.square)).toEqual(["e7", "e8"]);
  });

  it("goes once the puzzle moves on (another move, another puzzle), and with no wrong move", () => {
    const wrong = { uci: "b1b7", at: "p1:1:playing" };
    expect(wrongMoveMarks(wrong, "p1:2:playing")).toEqual([]);
    expect(wrongMoveMarks(wrong, "p2:1:playing")).toEqual([]);
    expect(wrongMoveMarks(wrong, "p1:1:failed")).toEqual([]);
    expect(wrongMoveMarks(null, "p1:1:playing")).toEqual([]);
  });
});

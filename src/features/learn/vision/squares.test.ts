/**
 * Square names and colours. Expected values come from the FIDE Laws of Chess,
 * Article 2.1 (the square to each player's right, h1, is light) and from
 * counting files and ranks on the board.
 */
import { describe, expect, it } from "vitest";
import type { SquareName } from "@/features/game/game";
import {
  ALL_SQUARES,
  chebyshev,
  describeMiss,
  fileOf,
  placeFrom,
  rankOf,
  rotate180,
  squareAt,
  squareColor,
} from "./squares";

describe("squares", () => {
  it("are the 64 squares a1 to h8, each once", () => {
    expect(ALL_SQUARES).toHaveLength(64);
    expect(new Set(ALL_SQUARES).size).toBe(64);
    expect(ALL_SQUARES.slice(0, 9)).toEqual(["a1", "b1", "c1", "d1", "e1", "f1", "g1", "h1", "a2"]);
    expect(ALL_SQUARES.at(-1)).toBe("h8");
  });

  it("have a file and a rank from 1 to 8, and back", () => {
    expect([fileOf("a1"), rankOf("a1")]).toEqual([1, 1]);
    expect([fileOf("e4"), rankOf("e4")]).toEqual([5, 4]);
    expect([fileOf("h8"), rankOf("h8")]).toEqual([8, 8]);
    for (const sq of ALL_SQUARES) expect(squareAt(fileOf(sq), rankOf(sq))).toBe(sq);
    expect(squareAt(0, 4)).toBeUndefined();
    expect(squareAt(9, 1)).toBeUndefined();
    expect(squareAt(3, 9)).toBeUndefined();
  });

  it("are light or dark as FIDE Art. 2.1 says: h1 light, a1 dark, alternating", () => {
    expect(squareColor("h1")).toBe("light");
    expect(squareColor("a1")).toBe("dark");
    expect(squareColor("e4")).toBe("light");
    expect(squareColor("d4")).toBe("dark");
    expect(squareColor("a8")).toBe("light");
    expect(squareColor("h8")).toBe("dark");
    expect(squareColor("d1")).toBe("light"); // the white queen starts on her own colour, a light square
    expect(squareColor("d8")).toBe("dark"); // and the black queen on a dark one
    // Neighbours along a rank or a file always differ.
    for (const sq of ALL_SQUARES) {
      const right = squareAt(fileOf(sq) + 1, rankOf(sq));
      const up = squareAt(fileOf(sq), rankOf(sq) + 1);
      if (right) expect(squareColor(right)).not.toBe(squareColor(sq));
      if (up) expect(squareColor(up)).not.toBe(squareColor(sq));
    }
    expect(ALL_SQUARES.filter((sq) => squareColor(sq) === "light")).toHaveLength(32);
  });

  it("turned round, swap with the square opposite (e4 ↔ d5, a1 ↔ h8), keeping their colour", () => {
    expect(rotate180("e4")).toBe("d5");
    expect(rotate180("d5")).toBe("e4");
    expect(rotate180("a1")).toBe("h8");
    expect(rotate180("b7")).toBe("g2");
    for (const sq of ALL_SQUARES) {
      expect(rotate180(rotate180(sq))).toBe(sq);
      expect(rotate180(sq)).not.toBe(sq);
      expect(squareColor(rotate180(sq))).toBe(squareColor(sq));
    }
  });

  it("measure a king's distance as the larger of the file and rank distances", () => {
    expect(chebyshev("a1", "h8")).toBe(7);
    expect(chebyshev("e4", "e5")).toBe(1);
    expect(chebyshev("b2", "f3")).toBe(4);
    expect(chebyshev("c3", "c3")).toBe(0);
  });
});

describe("where a square lies from another", () => {
  it("is told as the learner sees the board", () => {
    expect(placeFrom("d4", "e4", "white")).toBe("one file to the left of e4");
    expect(placeFrom("d4", "e4", "black")).toBe("one file to the right of e4");
    expect(placeFrom("e6", "e4", "white")).toBe("two ranks above e4");
    expect(placeFrom("e6", "e4", "black")).toBe("two ranks below e4");
    expect(placeFrom("f5", "e4", "white")).toBe("one file to the right and one rank above e4");
    expect(placeFrom("b1", "e4", "white")).toBe("three files to the left and three ranks below e4");
  });

  it("names the flipped-board mistake, else says where the click was", () => {
    expect(describeMiss("d4", "e4", "white", "clicked")).toBe("You clicked d4: one file to the left of e4.");
    expect(describeMiss("d5", "e4", "white", "clicked")).toBe(
      "You clicked d5: that is where e4 would be if the board were turned round.",
    );
    const square: SquareName = "c7";
    expect(describeMiss("c6", square, "black", "clicked")).toBe("You clicked c6: one rank above c7.");
  });
});

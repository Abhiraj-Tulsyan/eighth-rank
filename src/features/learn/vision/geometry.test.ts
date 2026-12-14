/**
 * Empty-board geometry. The expected values come from how the pieces move
 * (FIDE Laws Art. 3) and from well-known facts (a knight needs four moves from
 * a corner to the square diagonally next to it, and six from corner to
 * corner), checked against formulas written here, never against the code.
 */
import { describe, expect, it } from "vitest";
import type { SquareName } from "@/features/game/game";
import {
  DIAGONALS,
  diagonalById,
  diagonalName,
  diagonalNeighbours,
  diagonalsThrough,
  distance,
  distancesFrom,
  mirrorDiagonal,
  reach,
  rotateDiagonal,
  sharedDiagonal,
  shortestRoute,
  VISION_PIECES,
  type VisionPiece,
} from "./geometry";
import { ALL_SQUARES, fileOf, rankOf, squareColor } from "./squares";

const df = (a: SquareName, b: SquareName) => Math.abs(fileOf(a) - fileOf(b));
const dr = (a: SquareName, b: SquareName) => Math.abs(rankOf(a) - rankOf(b));

/** One move of the piece, by the rules of movement on an empty board. */
function isMove(piece: VisionPiece, a: SquareName, b: SquareName): boolean {
  if (a === b) return false;
  const [x, y] = [df(a, b), dr(a, b)];
  switch (piece) {
    case "knight":
      return (x === 1 && y === 2) || (x === 2 && y === 1);
    case "bishop":
      return x === y;
    case "rook":
      return x === 0 || y === 0;
    case "queen":
      return x === y || x === 0 || y === 0;
    case "king":
      return Math.max(x, y) === 1;
  }
}

describe("where a piece can move on an empty board", () => {
  it("matches the rules of movement for every piece on every square", () => {
    for (const piece of VISION_PIECES) {
      for (const from of ALL_SQUARES) {
        expect(reach(piece, from), `${piece} ${from}`).toEqual(
          ALL_SQUARES.filter((to) => isMove(piece, from, to)),
        );
      }
    }
  });

  it("has the well-known counts", () => {
    expect(reach("knight", "a1")).toEqual(["c2", "b3"]);
    expect(reach("knight", "b1")).toHaveLength(3);
    expect(reach("knight", "d4")).toHaveLength(8);
    expect(reach("bishop", "d4")).toHaveLength(13);
    expect(reach("bishop", "a1")).toHaveLength(7);
    expect(reach("queen", "d4")).toHaveLength(27);
    expect(reach("queen", "a1")).toHaveLength(21);
    expect(reach("king", "a1")).toHaveLength(3);
    expect(reach("king", "a4")).toHaveLength(5);
    expect(reach("king", "e5")).toHaveLength(8);
    for (const sq of ALL_SQUARES) expect(reach("rook", sq)).toHaveLength(14);
  });
});

describe("fewest moves between two squares", () => {
  it("for a knight: the known values", () => {
    expect(distance("knight", "a1", "b2")).toBe(4);
    expect(distance("knight", "h8", "g7")).toBe(4);
    expect(distance("knight", "a1", "h8")).toBe(6);
    expect(distance("knight", "a1", "c2")).toBe(1);
    expect(distance("knight", "a1", "b3")).toBe(1);
    expect(distance("knight", "e4", "e5")).toBe(3);
    expect(distance("knight", "d4", "d5")).toBe(3);
    expect(distance("knight", "d4", "e5")).toBe(2);
    expect(distance("knight", "d4", "f6")).toBe(4);
    expect(distance("knight", "a1", "a2")).toBe(3);
    expect(distance("knight", "e4", "e4")).toBe(0);
  });

  it("for a knight: even between squares of one colour, odd otherwise, at most six, the same both ways", () => {
    for (const a of ALL_SQUARES) {
      for (const b of ALL_SQUARES) {
        const n = distance("knight", a, b);
        expect(n).not.toBeNull();
        expect((n as number) % 2 === 0).toBe(squareColor(a) === squareColor(b));
        expect(n).toBeLessThanOrEqual(6);
        expect(distance("knight", b, a)).toBe(n);
        expect(n === 1).toBe(isMove("knight", a, b));
      }
    }
  });

  it("for a bishop: never to the other colour, one on a shared diagonal, otherwise two", () => {
    for (const a of ALL_SQUARES) {
      for (const b of ALL_SQUARES) {
        if (a === b) continue;
        const expected = squareColor(a) !== squareColor(b) ? null : df(a, b) === dr(a, b) ? 1 : 2;
        expect(distance("bishop", a, b), `${a}-${b}`).toBe(expected);
      }
    }
  });

  // Every pair of squares: 8,064 searches. Under 0.5 s here, but 5.3 s on GitHub's Windows machine
  // with coverage and the other test files running, past the 5 s a test gets by default.
  it("for a rook and a queen: one on a shared line, otherwise two", () => {
    for (const a of ALL_SQUARES) {
      for (const b of ALL_SQUARES) {
        if (a === b) continue;
        const rookLine = df(a, b) === 0 || dr(a, b) === 0;
        expect(distance("rook", a, b)).toBe(rookLine ? 1 : 2);
        expect(distance("queen", a, b)).toBe(rookLine || df(a, b) === dr(a, b) ? 1 : 2);
      }
    }
  }, 30_000);

  it("for a king: the larger of the file and rank distances", () => {
    for (const a of ALL_SQUARES) {
      for (const b of ALL_SQUARES) expect(distance("king", a, b)).toBe(Math.max(df(a, b), dr(a, b)));
    }
  });

  it("agree with the table of all distances from a square", () => {
    for (const piece of VISION_PIECES) {
      const table = distancesFrom(piece, "b2");
      for (const to of ALL_SQUARES) expect(table.get(to)).toBe(distance(piece, "b2", to));
    }
  });

  it("go by a route of legal moves, as long as the distance", () => {
    for (const piece of VISION_PIECES) {
      for (const [a, b] of [
        ["a1", "b2"],
        ["a1", "h8"],
        ["c1", "f4"],
        ["c1", "h8"],
        ["e4", "e5"],
        ["h1", "a8"],
      ] as [SquareName, SquareName][]) {
        const route = shortestRoute(piece, a, b);
        const n = distance(piece, a, b);
        if (n === null) {
          expect(route).toBeNull();
          continue;
        }
        expect(route?.[0]).toBe(a);
        expect(route?.at(-1)).toBe(b);
        expect(route).toHaveLength(n + 1);
        for (let i = 1; i < (route?.length ?? 0); i++) {
          expect(isMove(piece, route?.[i - 1] as SquareName, route?.[i] as SquareName)).toBe(true);
        }
      }
    }
    expect(shortestRoute("bishop", "a1", "a2")).toBeNull();
  });
});

describe("diagonals", () => {
  it("are the 26 diagonals of two squares or more, 13 each way, named by their ends, left end first", () => {
    expect(DIAGONALS).toHaveLength(26);
    expect(DIAGONALS.filter((d) => d.direction === "rising")).toHaveLength(13);
    expect(new Set(DIAGONALS.map((d) => d.id)).size).toBe(26);
    expect(diagonalById("a1-h8")?.squares).toEqual(["a1", "b2", "c3", "d4", "e5", "f6", "g7", "h8"]);
    expect(diagonalById("a8-h1")?.squares).toEqual(["a8", "b7", "c6", "d5", "e4", "f3", "g2", "h1"]);
    expect(diagonalById("b1-h7")?.squares).toHaveLength(7);
    expect(diagonalById("a7-b8")?.squares).toEqual(["a7", "b8"]);
    expect(diagonalById("a2-b1")?.direction).toBe("falling");
    expect(diagonalName("b1-h7")).toBe("b1–h7");
    // Lengths: four of each from 2 to 7 squares, and the two long diagonals.
    const lengths = DIAGONALS.map((d) => d.squares.length);
    for (let n = 2; n <= 7; n++) expect(lengths.filter((l) => l === n)).toHaveLength(4);
    expect(lengths.filter((l) => l === 8)).toHaveLength(2);
    for (const d of DIAGONALS) {
      // Every square on a diagonal is one colour, one file and one rank from the next.
      expect(new Set(d.squares.map(squareColor)).size).toBe(1);
      for (let i = 1; i < d.squares.length; i++) {
        const [a, b] = [d.squares[i - 1] as SquareName, d.squares[i] as SquareName];
        expect([fileOf(b) - fileOf(a), df(a, b), dr(a, b)]).toEqual([1, 1, 1]);
      }
    }
  });

  it("are shared by two squares exactly when they are as many files apart as ranks, both ways round", () => {
    for (const a of ALL_SQUARES) {
      for (const b of ALL_SQUARES) {
        const expected = a !== b && df(a, b) === dr(a, b);
        expect(sharedDiagonal(a, b) !== undefined, `${a}-${b}`).toBe(expected);
        expect(sharedDiagonal(b, a)?.id).toBe(sharedDiagonal(a, b)?.id);
      }
    }
    expect(sharedDiagonal("b2", "f6")?.id).toBe("a1-h8");
    expect(sharedDiagonal("c1", "h6")?.id).toBe("c1-h6");
    expect(sharedDiagonal("b2", "f5")).toBeUndefined();
    expect(diagonalNeighbours("c1").sort()).toEqual(["a3", "b2", "d2", "e3", "f4", "g5", "h6"]);
  });

  it("through a square: one for the corners a1 and h8 (a8 and h1 lie alone the other way), else two", () => {
    expect(diagonalsThrough("a1").map((d) => d.id)).toEqual(["a1-h8"]);
    expect(diagonalsThrough("h1").map((d) => d.id)).toEqual(["a8-h1"]);
    expect(
      diagonalsThrough("e4")
        .map((d) => d.id)
        .sort(),
    ).toEqual(["a8-h1", "b1-h7"]);
  });

  it("turned round or mirrored, keep their length", () => {
    expect(rotateDiagonal(diagonalById("b1-h7") as never).id).toBe("a2-g8");
    expect(mirrorDiagonal(diagonalById("b1-h7") as never).id).toBe("a7-g1");
    expect(rotateDiagonal(diagonalById("a1-h8") as never).id).toBe("a1-h8");
    expect(mirrorDiagonal(diagonalById("a1-h8") as never).id).toBe("a8-h1");
    for (const d of DIAGONALS) {
      expect(rotateDiagonal(d).squares).toHaveLength(d.squares.length);
      expect(mirrorDiagonal(d).direction).not.toBe(d.direction);
    }
  });
});

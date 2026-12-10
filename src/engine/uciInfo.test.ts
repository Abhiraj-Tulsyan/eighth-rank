import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { formatScore, parseInfoLine, type Score, whiteWinningChances, winningChances } from "./uciInfo";

describe("parseInfoLine", () => {
  it("reads a line as Stockfish 19 writes it", () => {
    expect(
      parseInfoLine(
        "info depth 18 seldepth 25 multipv 1 score cp 31 nodes 812345 nps 1023456 hashfull 312 tbhits 0 time 794 pv e2e4 e7e5 g1f3",
      ),
    ).toEqual({
      depth: 18,
      multipv: 1,
      score: { kind: "cp", value: 31 },
      bound: null,
      pv: ["e2e4", "e7e5", "g1f3"],
      nodes: 812345,
    });
  });

  it("reads mate scores, bounds, other lines and promotions", () => {
    expect(parseInfoLine("info depth 9 multipv 2 score mate -3 upperbound pv a7a8q b8a8")).toMatchObject({
      multipv: 2,
      score: { kind: "mate", value: -3 },
      bound: "upper",
      pv: ["a7a8q", "b8a8"],
    });
    expect(parseInfoLine("info depth 9 score cp 12 lowerbound pv d2d4")?.bound).toBe("lower");
  });

  it("skips the WDL numbers and other single values it does not use", () => {
    expect(
      parseInfoLine(
        "info depth 10 seldepth 12 multipv 1 score cp 25 wdl 512 450 38 nodes 900 currmovenumber 1 pv d2d4",
      ),
    ).toMatchObject({ depth: 10, score: { kind: "cp", value: 25 }, nodes: 900, pv: ["d2d4"] });
  });

  it("stops the line at anything that is not a move", () => {
    expect(parseInfoLine("info depth 3 score cp 5 pv e2e4 e7e5 (none)")?.pv).toEqual(["e2e4", "e7e5"]);
  });

  it.each([
    ["not an info line", "bestmove e2e4"],
    ["engine text", "info string NNUE evaluation using nn-1111cefa1111.nnue enabled"],
    ["the current move only", "info depth 5 currmove e2e4 currmovenumber 1"],
    ["checkmated: no line", "info depth 0 score mate 0"],
    ["no depth", "info score cp 10 pv e2e4"],
    ["an unreadable score", "info depth 3 score cp abc pv e2e4"],
    ["an unknown score kind", "info depth 3 score wdl 1 pv e2e4"],
    ["an empty line", "info"],
    ["multipv zero", "info depth 3 multipv 0 score cp 1 pv e2e4"],
    ["a refutation", "info depth 3 score cp 1 refutation e2e4 e7e5"],
  ])("ignores %s", (_, line) => {
    expect(parseInfoLine(line)).toBeNull();
  });

  it("treats an unreadable multipv as the first line", () => {
    expect(parseInfoLine("info depth 3 multipv x score cp 1 pv e2e4")?.multipv).toBe(1);
  });

  it("never throws on arbitrary text (property test)", () => {
    fc.assert(
      fc.property(fc.array(fc.string({ maxLength: 8 }), { maxLength: 30 }), (tokens) => {
        const result = parseInfoLine(["info", ...tokens].join(" "));
        if (result) {
          expect(result.depth).toBeGreaterThanOrEqual(0);
          expect(result.pv.length).toBeGreaterThan(0);
        }
      }),
    );
  });
});

describe("winning chances (the eval bar)", () => {
  it("is even at 0, and full for a mate", () => {
    expect(winningChances({ kind: "cp", value: 0 })).toBe(0);
    expect(winningChances({ kind: "mate", value: 4 })).toBe(1);
    expect(winningChances({ kind: "mate", value: -2 })).toBe(-1);
    expect(winningChances({ kind: "mate", value: 0 })).toBe(-1); // the side to move is mated
  });

  it("matches lichess's curve: about +0.18 for a one-pawn edge", () => {
    expect(winningChances({ kind: "cp", value: 100 })).toBeCloseTo(0.182, 3);
  });

  it("stays between -1 and 1, grows with the score, and is clamped at ±1000 cp (property test)", () => {
    fc.assert(
      fc.property(fc.integer({ min: -5000, max: 5000 }), fc.integer({ min: 1, max: 500 }), (cp, more) => {
        const a = winningChances({ kind: "cp", value: cp });
        const b = winningChances({ kind: "cp", value: cp + more });
        expect(a).toBeGreaterThanOrEqual(-1);
        expect(a).toBeLessThanOrEqual(1);
        expect(b).toBeGreaterThanOrEqual(a);
        expect(winningChances({ kind: "cp", value: -cp })).toBeCloseTo(-a, 12);
      }),
    );
    expect(winningChances({ kind: "cp", value: 4000 })).toBe(winningChances({ kind: "cp", value: 1000 }));
  });

  it("is mirrored for Black to move (property test)", () => {
    const score = fc.oneof(
      fc.record({ kind: fc.constant("cp" as const), value: fc.integer({ min: -3000, max: 3000 }) }),
      fc.record({ kind: fc.constant("mate" as const), value: fc.integer({ min: -30, max: 30 }) }),
    );
    fc.assert(
      fc.property(score, (s: Score) => {
        expect(whiteWinningChances(s, "black")).toBeCloseTo(-whiteWinningChances(s, "white"), 12);
      }),
    );
  });
});

describe("formatScore", () => {
  it.each([
    [{ kind: "cp", value: 31 }, "white", "+0.3"],
    [{ kind: "cp", value: 31 }, "black", "-0.3"],
    [{ kind: "cp", value: -250 }, "white", "-2.5"],
    [{ kind: "cp", value: 4 }, "white", "0.0"],
    [{ kind: "cp", value: -4 }, "black", "0.0"],
    [{ kind: "mate", value: 3 }, "white", "#3"],
    [{ kind: "mate", value: 3 }, "black", "#-3"],
    [{ kind: "mate", value: -2 }, "white", "#-2"],
    [{ kind: "mate", value: -2 }, "black", "#2"],
    [{ kind: "mate", value: 0 }, "white", "#-0"],
    [{ kind: "mate", value: 0 }, "black", "#0"],
  ] as const)("%o with %s to move reads %s (from White's side)", (score, turn, text) => {
    expect(formatScore(score, turn)).toBe(text);
  });
});

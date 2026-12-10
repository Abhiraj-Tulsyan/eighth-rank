import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { winningChances } from "@/engine/uciInfo";
import { type Game, newGame, playUci } from "@/features/game/game";
import {
  badgeMoveIndex,
  JUDGE_DEPTH,
  judgeGame,
  judgeMove,
  MIN_JUDGE_DEPTH,
  type MoveQuality,
  materialLost,
  moveKey,
  newJudgements,
  type PositionEval,
  positionKey,
} from "./moveQuality";

const cp = (value: number, turn: "white" | "black" = "white", best = "e2e4", depth = 20): PositionEval => ({
  score: { kind: "cp", value },
  turn,
  depth,
  best,
});
const mate = (value: number, turn: "white" | "black" = "white", best = "e2e4"): PositionEval => ({
  score: { kind: "mate", value },
  turn,
  depth: 20,
  best,
});

/** Centipawns giving exactly `percent` winning chance (inverse of the eval-bar curve). */
const cpForPercent = (percent: number) => {
  const chances = percent / 50 - 1;
  return Math.log((1 + chances) / (1 - chances)) / 0.00368208;
};

describe("judging a move", () => {
  it("calls the engine's own first choice the best move, and a mating move too", () => {
    expect(judgeMove(cp(30), cp(-30, "black"), "e2e4")).toBe("best");
    expect(judgeMove(cp(300, "white", "a1a2"), "checkmate", "a1a8")).toBe("best");
  });

  it("uses lichess's lines on lost winning chances: 2 / 5 / 10 / 15 points", () => {
    // Before: 50% (equal). After the move the opponent (to move) is better, leaving us `left` %.
    // (Up to 10 points lost is also under 1.5 pawns, so the pawn rule adds nothing here.)
    const before = cp(0);
    const leaving = (left: number) => cp(-cpForPercent(left), "black"); // the opponent's score, their view
    expect(winningChances({ kind: "cp", value: cpForPercent(40) })).toBeCloseTo(-0.2, 6);
    expect(judgeMove(before, leaving(48.5), "a2a3")).toBe("excellent"); // lost 1.5
    expect(judgeMove(before, leaving(47.5), "a2a3")).toBe("good"); // lost 2.5
    expect(judgeMove(before, leaving(45.5), "a2a3")).toBe("good"); // lost 4.5
    expect(judgeMove(before, leaving(44.5), "a2a3")).toBe("inaccuracy"); // lost 5.5
    expect(judgeMove(before, leaving(40.5), "a2a3")).toBe("inaccuracy"); // lost 9.5
    expect(judgeMove(before, leaving(39.5), "a2a3")).toBe("mistake"); // lost 10.5
    expect(judgeMove(before, leaving(35.5), "a2a3")).toBe("mistake"); // lost 14.5
    expect(judgeMove(before, leaving(34.5), "a2a3")).toBe("blunder"); // lost 15.5
  });

  it("in an equal position, giving away a piece or two pawns is a blunder, one pawn an inaccuracy", () => {
    // 0.0 to -3.0: 25 points of winning chances; -2.0: 17.6 points; -1.0: 9.0 points.
    expect(judgeMove(cp(0), cp(300, "black"), "a2a3")).toBe("blunder");
    expect(judgeMove(cp(0), cp(200, "black"), "a2a3")).toBe("blunder");
    expect(judgeMove(cp(0), cp(100, "black"), "a2a3")).toBe("inaccuracy");
  });

  describe("material given away counts even when the game is decided (owner's rule)", () => {
    it("+10 to +9 is an inaccuracy, +10 to +8.4 a mistake", () => {
      // Winning chances: lost only 1.0 and 1.6 points; pawns: 1.0 and 1.6.
      expect(judgeMove(cp(1000), cp(-900, "black"), "a2a3")).toBe("inaccuracy");
      expect(judgeMove(cp(1000), cp(-840, "black"), "a2a3")).toBe("mistake");
    });

    it("hanging a piece is a blunder even while still winning (the owner's game, Stockfish 19 at depth 18)", () => {
      expect(judgeMove(cp(1393, "black"), cp(-992, "white"), "d4f3")).toBe("blunder"); // 26...Nf3: 4.0 pawns, the knight hangs
      expect(judgeMove(cp(1755, "black"), cp(-1024, "white"), "e7d7")).toBe("blunder"); // 22...Qd7: 15 to 10.2, 4.8 pawns
      expect(judgeMove(cp(980, "black"), cp(-892, "white"), "g5f4")).toBe("inaccuracy"); // 15...Bf4
    });

    it("3 pawns is the line: 2.9 pawns is a mistake, 3 a blunder", () => {
      // +12 to +9.1 and +12 to +9: winning chances lose only 2.4 and 2.5 points.
      expect(judgeMove(cp(1200), cp(-910, "black"), "a2a3")).toBe("mistake");
      expect(judgeMove(cp(1200), cp(-900, "black"), "a2a3")).toBe("blunder");
    });

    it("counts pawns only up to ±15: beyond that the game is won either way", () => {
      expect(judgeMove(cp(2500), cp(-2100, "black"), "a2a3")).toBe("excellent");
      expect(judgeMove(cp(2500), cp(-1300, "black"), "a2a3")).toBe("mistake"); // 15 to 13: 2 pawns
    });

    it("works for the losing side too", () => {
      // -5 to -6.6: 1.6 pawns (5.6 points of winning chances).
      expect(judgeMove(cp(-500), cp(660, "black"), "a2a3")).toBe("mistake");
    });
  });

  it("works the same for Black's moves", () => {
    expect(judgeMove(cp(0, "black"), cp(500, "white"), "a7a6")).toBe("blunder");
  });

  it("judges a draw after the move as 0.0", () => {
    expect(judgeMove(cp(600), "draw", "a2a3")).toBe("blunder"); // stalemating a won game
    expect(judgeMove(cp(-600), "draw", "a2a3")).toBe("excellent"); // saving a lost game
  });

  describe("mate scores (lichess's rules)", () => {
    it("a mate created against you: blunder, unless you were already lost", () => {
      expect(judgeMove(cp(50), mate(3, "black"), "a2a3")).toBe("blunder");
      expect(judgeMove(cp(-800), mate(3, "black"), "a2a3")).toBe("mistake");
      expect(judgeMove(cp(-1200), mate(3, "black"), "a2a3")).toBe("inaccuracy");
    });

    it("a forced mate you let slip: blunder, unless you are still far ahead", () => {
      expect(judgeMove(mate(2), cp(-300, "black"), "a2a3")).toBe("blunder");
      expect(judgeMove(mate(2), cp(-800, "black"), "a2a3")).toBe("mistake");
      expect(judgeMove(mate(2), cp(-1200, "black"), "a2a3")).toBe("inaccuracy");
      expect(judgeMove(mate(2), mate(4, "black"), "a2a3")).toBe("blunder"); // now you get mated
    });

    it("a slower mate, or staying mated, counts as good", () => {
      expect(judgeMove(mate(2), mate(-5, "black"), "a2a3")).toBe("good");
      expect(judgeMove(mate(-3), mate(2, "black"), "a2a3")).toBe("good");
    });
  });

  it("does not judge shallow searches", () => {
    const shallow = MIN_JUDGE_DEPTH - 1;
    expect(judgeMove(cp(0, "white", "e2e4", shallow), cp(900, "black"), "a2a3")).toBeNull();
    expect(judgeMove(cp(0), cp(900, "black", "e7e5", shallow), "a2a3")).toBeNull();
  });

  it("never calls a move worse when the position after it is better (property test)", () => {
    const order: MoveQuality[] = ["excellent", "good", "inaccuracy", "mistake", "blunder"];
    // (Miss is decided per game, from the opponent's move before: see below.)
    fc.assert(
      fc.property(
        fc.integer({ min: -2000, max: 2000 }),
        fc.integer({ min: -2000, max: 2000 }),
        fc.integer({ min: 0, max: 1000 }),
        (before, after, better) => {
          const worse = judgeMove(cp(before), cp(after, "black"), "a2a3") as MoveQuality;
          const improved = judgeMove(cp(before), cp(after - better, "black"), "a2a3") as MoveQuality;
          expect(order.indexOf(improved)).toBeLessThanOrEqual(order.indexOf(worse));
        },
      ),
    );
  });
});

/*
 * Material given away for good, counted along the engine's line after the move
 * (the move, the opponent's best reply, the mover's best answer), with the usual
 * values: pawn 1, knight 3, bishop 3, rook 5, queen 9. Every position below is
 * built so that the count follows from the rules alone (who can take what).
 */
describe("material given away (materialLost)", () => {
  it("a hung pawn costs 1: e4 is taken by the d5 pawn", () => {
    expect(materialLost("4k3/8/8/3p4/8/8/4P3/4K3 w - - 0 1", "e2e4", ["d5e4", "e1e2"])).toBe(1);
  });

  it("a hung knight costs 3: Ne5 is taken by the d6 pawn", () => {
    expect(materialLost("4k3/8/3p4/8/8/5N2/8/4K3 w - - 0 1", "f3e5", ["d6e5", "e1e2"])).toBe(3);
  });

  it("a hung bishop costs 3: Bc4 is taken by the d5 pawn", () => {
    expect(materialLost("4k3/8/8/3p4/8/8/8/4KB2 w - - 0 1", "f1c4", ["d5c4", "e1e2"])).toBe(3);
  });

  it("a hung rook costs 5: Ra2 is taken by the b3 pawn", () => {
    expect(materialLost("4k3/8/8/8/8/1p6/8/R3K3 w - - 0 1", "a1a2", ["b3a2", "e1d2"])).toBe(5);
  });

  it("a hung queen costs 8 when the king takes the pawn back: Qd2 cxd2+ Kxd2", () => {
    expect(materialLost("4k3/8/8/8/8/2p5/8/3QK3 w - - 0 1", "d1d2", ["c3d2", "e1d2"])).toBe(8);
  });

  it("the owner's 31.Ra2: Rxa2+ and nothing takes back, a whole rook", () => {
    expect(materialLost("8/5ppk/2p4p/p2bP3/r1pN2P1/2P4P/4R2K/8 w - - 2 31", "e2a2", ["a4a2", "h2g3"])).toBe(
      5,
    );
  });

  it("fair trades cost nothing: knight for knight, rook for rook", () => {
    expect(materialLost("4k3/4p3/3n4/8/4N3/8/8/4K3 w - - 0 1", "e4d6", ["e7d6", "e1e2"])).toBe(0);
    expect(materialLost("r3k3/8/1n6/8/8/8/8/R3K3 w - - 0 1", "a1a8", ["b6a8", "e1e2"])).toBe(0);
  });

  it("an exchange sacrifice (rook for knight) costs 2: not a hung piece", () => {
    expect(materialLost("4k3/4p3/3n4/8/8/8/8/3RK3 w - - 0 1", "d1d6", ["e7d6", "e1e2"])).toBe(2);
  });

  it("winning material is a gain (negative)", () => {
    expect(materialLost("4k3/8/3n4/8/4N3/8/8/4K3 w - - 0 1", "e4d6", ["e8e7", "d6f5"])).toBe(-3);
  });

  it("works for Black's moves, and counts en passant", () => {
    // Black hangs a knight: ...Nd4 is taken by the e3 pawn.
    expect(materialLost("4k3/8/8/8/8/4P1n1/8/4K3 b - - 0 1", "g3f5", ["e3e4", "e8e7"])).toBe(0);
    expect(materialLost("4k3/8/2n5/8/8/4P3/8/4K3 b - - 0 1", "c6d4", ["e3d4", "e8e7"])).toBe(3);
    // White's e4 is taken en passant by the d4 pawn.
    expect(materialLost("4k3/8/8/8/3p4/8/4P3/4K3 w - - 0 1", "e2e4", ["d4e3", "e1d1"])).toBe(1);
  });

  it("stops at the end of the line, or at a move that is not legal", () => {
    expect(materialLost("4k3/8/3p4/8/8/5N2/8/4K3 w - - 0 1", "f3e5", ["d6e5"])).toBe(3);
    expect(materialLost("4k3/8/3p4/8/8/5N2/8/4K3 w - - 0 1", "f3e5", [])).toBe(0);
    expect(materialLost("4k3/8/3p4/8/8/5N2/8/4K3 w - - 0 1", "f3e5", ["a1a2", "d6e5"])).toBe(0);
    expect(materialLost("4k3/8/3p4/8/8/5N2/8/4K3 w - - 0 1", "f3f7", ["d6e5"])).toBe(0); // not a legal move
  });
});

describe("a piece given away is a blunder", () => {
  it("the owner's 31.Ra2: Stockfish says 2.94 pawns (a mistake), but a whole rook is lost: blunder", () => {
    const before = cp(-476, "white", "e5e6");
    const after = cp(770, "black", "a4a2");
    expect(judgeMove(before, after, "e2a2")).toBe("mistake"); // the engine's number alone
    expect(judgeMove(before, after, "e2a2", 5)).toBe("blunder");
  });

  it("a hung knight while winning (+12 to +9.1): blunder", () => {
    expect(judgeMove(cp(1200), cp(-910, "black"), "a2a3", 3)).toBe("blunder");
  });

  it("a sound sacrifice is not a blunder: material goes, but the engine finds nothing lost", () => {
    expect(judgeMove(cp(150), cp(-150, "black"), "a2a3", 3)).toBe("excellent");
    expect(judgeMove(cp(150), cp(-110, "black"), "a2a3", 9)).toBe("good");
  });

  it("a pawn given away is judged by the engine's number only", () => {
    expect(judgeMove(cp(1000), cp(-840, "black"), "a2a3", 1)).toBe("mistake");
  });
});

describe("judging the moves of a game, once", () => {
  const play = (ucis: string[], g: Game = newGame()) =>
    ucis.reduce((x, u) => {
      const next = playUci(x, u);
      if (!next) throw new Error(`illegal ${u}`);
      return next;
    }, g);
  const fenAt = (g: Game, ply: number) => (ply === 0 ? g.startFen : (g.moves[ply - 1]?.fenAfter ?? ""));
  const evalsFor = (g: Game, list: [ply: number, e: PositionEval][]) =>
    Object.fromEntries(list.map(([ply, e]) => [positionKey(fenAt(g, ply)), e]));

  it("judges each side's moves once both positions are settled", () => {
    const g = play(["e2e4", "e7e5", "a2a3"]);
    const evals = evalsFor(g, [
      [0, cp(30, "white", "e2e4")],
      [1, cp(-30, "black", "e7e5")],
      [2, cp(30, "white", "g1f3")],
      [3, cp(500, "black", "b8c6")], // after a3 Black is clearly better
    ]);
    const judged = newJudgements(g, evals, {});
    expect(judgeGame(g, judged, "white")).toEqual(["best", null, "blunder"]);
    expect(judgeGame(g, judged, "black")).toEqual([null, "best", null]);
  });

  it("waits until both searches reach the judging depth, or have ended", () => {
    const g = play(["e2e4"]);
    const shallowAfter = evalsFor(g, [
      [0, cp(30, "white", "d2d4")],
      [1, cp(-25, "black", "e7e5", JUDGE_DEPTH - 2)],
    ]);
    expect(newJudgements(g, shallowAfter, {})).toEqual({}); // still searching: no mark yet
    const deep = evalsFor(g, [
      [0, cp(30, "white", "d2d4")],
      [1, cp(-25, "black", "e7e5", JUDGE_DEPTH)],
    ]);
    expect(Object.values(newJudgements(g, deep, {}))).toEqual(["excellent"]);
    // A search that was stopped early still counts, if it got deep enough to judge at all.
    const stopped = evalsFor(g, [
      [0, cp(30, "white", "d2d4")],
      [1, { ...cp(-25, "black", "e7e5", MIN_JUDGE_DEPTH), final: true }],
    ]);
    expect(Object.values(newJudgements(g, stopped, {}))).toEqual(["excellent"]);
    expect(newJudgements(g, {}, {})).toEqual({});
  });

  describe("a miss: the opponent's error went unpunished", () => {
    // 1. e4 e5 2. Qh5?? (hangs the queen) ... the opponent's errors are made up; the rules are what is tested.
    const g = play(["e2e4", "e7e5", "d1h5", "b8c6"]);
    const base: [number, PositionEval][] = [
      [0, cp(30, "white", "e2e4")],
      [1, cp(-30, "black", "e7e5")], // e4 was best
      [2, cp(30, "white", "g1f3")], // e5 was best
    ];

    it("an inaccuracy or mistake after the opponent's mistake, still no worse off than before it, is a miss", () => {
      const judged = newJudgements(
        g,
        evalsFor(g, [
          ...base,
          [3, cp(600, "black", "g7g6")], // after Qh5?: Black is 6 pawns up if they find g6
          [4, cp(-450, "white", "f1c4")], // after Nc6: +4.5 for Black: 1.5 pawns of the gift let go
        ]),
        {},
      );
      expect(judgeGame(g, judged, "white")).toEqual(["best", null, "blunder", null]);
      expect(judgeGame(g, judged, "black")).toEqual([null, "best", null, "miss"]);
    });

    it("stays a blunder when the reply throws away more than the gift", () => {
      const judged = newJudgements(
        g,
        evalsFor(g, [...base, [3, cp(600, "black", "g7g6")], [4, cp(500, "white", "h5f7")]]),
        {},
      );
      expect(judgeGame(g, judged, "black")[3]).toBe("blunder");
    });

    it("is not a miss when the opponent's move before was fine", () => {
      const judged = newJudgements(
        g,
        evalsFor(g, [...base, [3, cp(-20, "black", "g7g6")], [4, cp(200, "white", "f1c4")]]),
        {},
      );
      expect(judgeGame(g, judged, "black")[3]).not.toBe("miss");
    });
  });

  it("counts the material along the engine's line it stored: the owner's 31.Ra2 is a blunder", () => {
    const g = play(["e2a2"], newGame("8/5ppk/2p4p/p2bP3/r1pN2P1/2P4P/4R2K/8 w - - 2 31"));
    const judged = newJudgements(
      g,
      evalsFor(g, [
        [0, cp(-476, "white", "e5e6")],
        [1, { ...cp(770, "black", "a4a2"), line: ["a4a2", "h2g3", "a2a1"] }],
      ]),
      {},
    );
    expect(judgeGame(g, judged, "white")).toEqual(["blunder"]);
  });

  it("never changes a judgement once made (no flicker as the search goes deeper)", () => {
    const g = play(["e2e4"]);
    const key = moveKey(g.startFen, "e2e4");
    const deeper = evalsFor(g, [
      [0, cp(30, "white", "d2d4", 30)],
      [1, cp(900, "black", "e7e5", 30)], // a much worse verdict later
    ]);
    expect(newJudgements(g, deeper, { [key]: "good" })).toEqual({});
    expect(judgeGame(g, { [key]: "good" }, "white")).toEqual(["good"]);
  });

  it("knows who moves first in a game that starts with Black to move", () => {
    const g = play(["e7e5"], newGame("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"));
    const judged = newJudgements(
      g,
      evalsFor(g, [
        [0, cp(-30, "black", "e7e5")],
        [1, cp(30, "white", "g1f3")],
      ]),
      {},
    );
    expect(judgeGame(g, judged, "black")).toEqual(["best"]);
    expect(judgeGame(g, judged, "white")).toEqual([null]);
  });

  it("judges a mating move as best and a stalemating one from the result, without a search after it", () => {
    const mating = play(["a1a8"], newGame("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1"));
    const mateJudged = newJudgements(mating, evalsFor(mating, [[0, cp(900, "white", "a1a2")]]), {});
    expect(judgeGame(mating, mateJudged, "white")).toEqual(["best"]);
    const stalemating = play(["g6f7"], newGame("7k/8/6Q1/8/8/8/8/K7 w - - 0 1"));
    const staleJudged = newJudgements(
      stalemating,
      evalsFor(stalemating, [[0, cp(2000, "white", "g6g7")]]),
      {},
    );
    expect(judgeGame(stalemating, staleJudged, "white")).toEqual(["blunder"]);
  });
});

describe("which move gets the badge", () => {
  it("on the live board: your move, only while it is the last move", () => {
    expect(badgeMoveIndex(["best", null, "blunder"], 3, true)).toBe(2);
    expect(badgeMoveIndex(["best", null, "blunder", null], 4, true)).toBe(-1); // the opponent replied
  });

  it("when looking back: the move being looked at, if it was judged", () => {
    const qualities = ["best", null, "blunder", null] as const;
    expect(badgeMoveIndex(qualities, 3, false)).toBe(2);
    expect(badgeMoveIndex(qualities, 1, false)).toBe(0);
    expect(badgeMoveIndex(qualities, 2, false)).toBe(-1);
    expect(badgeMoveIndex(qualities, 0, false)).toBe(-1);
  });

  it("none when nothing is judged", () => {
    expect(badgeMoveIndex([null, null], 2, true)).toBe(-1);
    expect(badgeMoveIndex([], 0, true)).toBe(-1);
  });
});

/**
 * Picking the turning points. The engine's scores are given by each test;
 * which moves become turning points then follows from the rules in
 * turningPoints.ts (and the judging of moveQuality.ts, whose lines are
 * lichess's).
 */
import { describe, expect, it } from "vitest";
import type { Score } from "@/engine/uciInfo";
import {
  type MoveQuality,
  moveKey,
  newJudgements,
  type PositionEval,
  positionKey,
} from "@/features/analysis/moveQuality";
import { type Game, newGame, playUci, positionFromFen } from "@/features/game/game";
import {
  type Candidate,
  chances,
  DECIDED_HIGH,
  DECIDED_LOW,
  findCandidates,
  flip,
  legalMoveCount,
  MAX_MOMENTS,
  MIN_GAP_PLIES,
  missedMate,
  OPENING_PLIES,
  pickTurningPoints,
  scoreAfterMove,
} from "./turningPoints";

function gameOf(moves: string[], startFen?: string): Game {
  let game = newGame(startFen);
  for (const uci of moves) {
    const next = playUci(game, uci, "fide");
    if (!next) throw new Error(`illegal move ${uci}`);
    game = next;
  }
  return game;
}

// The Ruy Lopez, Breyer variation: 20 plies, White's moves at even plies.
const RUY = gameOf(
  "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1 b7b5 a4b3 d7d6 c2c3 e8g8 h2h3 c6b8 d2d4 b8d7".split(
    " ",
  ),
);

type WhiteView = number | { mate: number };

/** The engine's view of every position, from White's point of view (index = plies played). */
function evals(
  game: Game,
  white: readonly WhiteView[],
  lines: Record<number, string[]> = {},
): Record<string, PositionEval> {
  const fens = [game.startFen, ...game.moves.map((m) => m.fenAfter)];
  const out: Record<string, PositionEval> = {};
  fens.forEach((fen, i) => {
    const v = white[i];
    if (v === undefined) return;
    const turn = positionFromFen(fen).turn;
    const sign = turn === "white" ? 1 : -1;
    const score: Score =
      typeof v === "number" ? { kind: "cp", value: sign * v } : { kind: "mate", value: sign * v.mate };
    out[positionKey(fen)] = { score, turn, depth: 20, best: "a2a3", line: lines[i] ?? [], final: true };
  });
  return out;
}

/** Judgements given by hand, by ply. */
function judged(game: Game, byPly: Record<number, MoveQuality>): Record<string, MoveQuality> {
  const out: Record<string, MoveQuality> = {};
  for (const [ply, quality] of Object.entries(byPly)) {
    const i = Number(ply);
    const before = i === 0 ? game.startFen : (game.moves[i - 1]?.fenAfter ?? "");
    out[moveKey(before, game.moves[i]?.uci ?? "")] = quality;
  }
  return out;
}

/** A level game (+0.3 for White) where White's moves at the given plies lose to the given scores. */
function evalsWithDrops(drops: Record<number, number>): WhiteView[] {
  const white: WhiteView[] = [];
  let v = 30;
  for (let i = 0; i <= RUY.moves.length; i++) {
    white.push(v);
    const drop = drops[i];
    if (drop !== undefined) v = drop; // White's move at ply i leads to `drop`
  }
  return white;
}

describe("winning chances", () => {
  it("follow lichess's curve, from your point of view", () => {
    expect(chances({ kind: "cp", value: 0 })).toBe(0.5);
    // 1 / (1 + e^(-0.00368208 × 300)) = 0.7511…
    expect(chances({ kind: "cp", value: 300 })).toBeCloseTo(0.7511, 4);
    expect(chances({ kind: "cp", value: -300 })).toBeCloseTo(0.2489, 4);
    expect(chances({ kind: "mate", value: 2 })).toBe(1);
    expect(chances({ kind: "mate", value: -1 })).toBe(0);
    expect(flip({ kind: "cp", value: 120 })).toEqual({ kind: "cp", value: -120 });
  });

  it("after your move are the opponent's, turned round; mate and draws count as won and level", () => {
    expect(
      scoreAfterMove({ score: { kind: "cp", value: 250 }, turn: "black", depth: 20, best: "e7e5" }),
    ).toEqual({
      kind: "cp",
      value: -250,
    });
    expect(scoreAfterMove("checkmate")).toEqual({ kind: "mate", value: 1 });
    expect(scoreAfterMove("draw")).toEqual({ kind: "cp", value: 0 });
  });

  it("a missed mate is a forced mate of 1–3 moves that your move let go", () => {
    expect(missedMate({ kind: "mate", value: 1 }, { kind: "cp", value: 900 })).toBe(1);
    expect(missedMate({ kind: "mate", value: 3 }, { kind: "mate", value: -4 })).toBe(3);
    expect(missedMate({ kind: "mate", value: 4 }, { kind: "cp", value: 900 })).toBeNull(); // too long for a puzzle
    expect(missedMate({ kind: "mate", value: 2 }, { kind: "mate", value: 3 })).toBeNull(); // still mating
    expect(missedMate({ kind: "cp", value: 900 }, { kind: "cp", value: 100 })).toBeNull();
    expect(missedMate({ kind: "mate", value: -2 }, { kind: "mate", value: -1 })).toBeNull();
  });
});

describe("finding the candidates", () => {
  it("takes your mistakes, blunders and misses, ranked by winning chances lost", () => {
    // White: a mistake at ply 8 (+0.3 → -0.9), a blunder at ply 12 (-0.9 → -4).
    const white = evalsWithDrops({ 8: -90, 12: -400 });
    const e = evals(RUY, white);
    const j = newJudgements(RUY, e, {});
    const found = findCandidates(RUY, "white", e, j);
    expect(found.map((c) => [c.ply, c.quality])).toEqual([
      [12, "blunder"],
      [8, "mistake"],
    ]);
    const [blunder] = found;
    expect(blunder?.move.san).toBe("Bb3");
    expect(blunder?.scoreBefore).toEqual({ kind: "cp", value: -90 });
    expect(blunder?.scoreAfter).toEqual({ kind: "cp", value: -400 });
    expect(blunder?.lost).toBeCloseTo(
      chances({ kind: "cp", value: -90 }) - chances({ kind: "cp", value: -400 }),
      10,
    );
    expect(blunder?.mateMissed).toBeNull();
    // Black's moves are never yours.
    expect(findCandidates(RUY, "black", e, j)).toEqual([]);
  });

  it("leaves out the first 8 plies, unless the move is a blunder", () => {
    expect(OPENING_PLIES).toBe(8);
    const e = evals(RUY, evalsWithDrops({}));
    const j = judged(RUY, { 4: "mistake", 6: "blunder", 2: "miss", 8: "mistake" });
    expect(findCandidates(RUY, "white", e, j).map((c) => c.ply)).toEqual([6, 8]);
  });

  it("leaves out games already decided: lost before the move, or still won after it", () => {
    expect([DECIDED_LOW, DECIDED_HIGH]).toEqual([0.05, 0.95]);
    // Already lost (-10, under 5%) before the blunder at ply 10; still won (+9, 96.5%) after the one at ply 14.
    const lost = evals(RUY, evalsWithDrops({ 8: -1000, 10: -1500 }));
    expect(findCandidates(RUY, "white", lost, judged(RUY, { 10: "blunder" }))).toEqual([]);
    const won = evals(RUY, evalsWithDrops({ 0: 1200, 14: 900 }));
    expect(chances({ kind: "cp", value: 900 })).toBeGreaterThan(0.95);
    expect(findCandidates(RUY, "white", won, judged(RUY, { 14: "blunder" }))).toEqual([]);
    // Just inside: 7.9 pawns down is 5.2%, 7.9 pawns up 94.8%: both kept.
    expect(chances({ kind: "cp", value: -790 })).toBeCloseTo(0.0517, 4);
    expect(chances({ kind: "cp", value: 790 })).toBeCloseTo(0.9483, 4);
    const inside = evals(RUY, evalsWithDrops({ 8: -790, 10: -900, 12: 1000, 14: 790 }));
    expect(
      findCandidates(RUY, "white", inside, judged(RUY, { 10: "blunder", 14: "blunder" }))
        .map((c) => c.ply)
        .sort(),
    ).toEqual([10, 14]);
  });

  it("keeps a missed mate of 1–3 moves even in a won game, but not a longer one", () => {
    // Mate in 2 at ply 10, let go for +12 (lichess calls that an inaccuracy when still 10 pawns up).
    const white: WhiteView[] = evalsWithDrops({ 10: 1200 });
    white[9] = { mate: 3 }; // Black's move before was no gift (mate in 3 became mate in 2)
    white[10] = { mate: 2 };
    const e = evals(RUY, white);
    const j = newJudgements(RUY, e, {});
    expect(j[moveKey(RUY.moves[9]?.fenAfter ?? "", RUY.moves[10]?.uci ?? "")]).toBe("inaccuracy");
    const [missed] = findCandidates(RUY, "white", e, j);
    expect(missed?.ply).toBe(10);
    expect(missed?.mateMissed).toBe(2);
    // Mate in 4 let go the same way: not a turning point.
    white[9] = { mate: 5 };
    white[10] = { mate: 4 };
    const longer = evals(RUY, white);
    expect(findCandidates(RUY, "white", longer, newJudgements(RUY, longer, {}))).toEqual([]);
  });

  it("never takes a forced move (the only legal one)", () => {
    // White's king on h1 is in check from the rook on a1: Kh2 is the only move (the rules).
    const start = "7k/8/8/8/8/8/6P1/r6K w - - 0 1";
    expect(legalMoveCount(start)).toBe(1);
    const game = gameOf(["h1h2", "a1a2", "h2g3", "a2g2"], start);
    const e = evals(game, [0, -500, -500, -900, -900]);
    const j = judged(game, { 0: "blunder", 2: "blunder" });
    expect(findCandidates(game, "white", e, j).map((c) => c.ply)).toEqual([2]);
  });

  it("ranks by winning chances lost, then by material given away, then by the earliest move", () => {
    // The bigger loss first, wherever it is.
    const bigger = evals(RUY, evalsWithDrops({ 10: -400, 16: -1000 }));
    expect(
      findCandidates(RUY, "white", bigger, judged(RUY, { 10: "blunder", 16: "blunder" })).map((c) => c.ply),
    ).toEqual([10, 16]); // +0.3 → -4 loses 34 points; -4 → -10 loses 16
    // Equal losses, no material: the earlier first.
    const same = evals(RUY, evalsWithDrops({ 10: -300, 12: 30, 16: -300 }));
    const both = findCandidates(RUY, "white", same, judged(RUY, { 10: "mistake", 16: "mistake" }));
    expect(both.map((c) => c.ply)).toEqual([10, 16]);
    // Equal losses, but 3.Qxf7+ gives the queen for a pawn (…Kxf7): it goes first.
    const scholar = gameOf(["e2e4", "e7e5", "d1h5", "b8c6", "h5f7", "e8f7", "g1f3", "d7d6"]);
    const e = evals(scholar, [30, -300, -300, -300, 30, -300, -300, -300, -300], { 5: ["e8f7"] });
    const found = findCandidates(scholar, "white", e, judged(scholar, { 0: "blunder", 4: "blunder" }));
    expect(found.map((c) => [c.ply, c.materialLost])).toEqual([
      [4, 8], // the queen (9) for a pawn (1)
      [0, 0],
    ]);
  });
});

describe("picking the turning points", () => {
  const candidate = (ply: number, lost: number): Candidate =>
    ({ ply, lost, materialLost: 0 }) as unknown as Candidate;

  it("keeps the top 3, at least 4 plies apart, in the order of the game", () => {
    expect([MAX_MOMENTS, MIN_GAP_PLIES]).toEqual([3, 4]);
    const ranked = [
      candidate(12, 0.4),
      candidate(10, 0.3),
      candidate(30, 0.2),
      candidate(15, 0.15),
      candidate(20, 0.1),
      candidate(40, 0.05),
    ];
    // 10 is 2 plies from 12 (left out), 15 is 3 plies from 12 (left out).
    expect(pickTurningPoints(ranked).map((c) => c.ply)).toEqual([12, 20, 30]);
    expect(pickTurningPoints(ranked, 2).map((c) => c.ply)).toEqual([12, 30]);
    expect(pickTurningPoints([candidate(8, 0.2), candidate(12, 0.1)]).map((c) => c.ply)).toEqual([8, 12]); // exactly 4 apart
    expect(pickTurningPoints([])).toEqual([]);
  });
});

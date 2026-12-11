/**
 * Making a puzzle from a moment. The engine is scripted (each test chooses
 * its scores); the positions and moves are real, and what makes a good puzzle
 * follows from the rules in puzzleBuilder.ts.
 */
import { describe, expect, it } from "vitest";
import { currentFen, newGame, playUci } from "@/features/game/game";
import { line, ScriptedAnalyser } from "@/test/scriptedAnalyser";
import {
  buildPuzzle,
  checkSafeMove,
  isOnlyMove,
  isSafeAnswer,
  MAX_SOLUTION_MOVES,
  SAFE_MARGIN,
  SAFE_MARGIN_PAWNS,
  safeAnswers,
  UNIQUE_GAP,
  WIN_CHANCES,
} from "./puzzleBuilder";

const positionAfter = (fen: string, ...moves: string[]) => {
  let game = newGame(fen);
  for (const uci of moves) game = playUci(game, uci, "fide") ?? game;
  return currentFen(game);
};

/** 1.Nc7+ forks the king on e8 and the rook on a8 (White to move). */
const FORK = "r3k3/6pp/8/1N6/8/8/6PP/4K3 w - - 0 1";
/** Back rank: Rb8# and Rc8# both mate. */
const TWO_MATES = "6k1/p4ppp/8/8/8/8/5PPP/1RR3K1 w - - 0 1";
/** 1.e4 e5 2.Qh5 Nc6: White's queen can be lost with 3.Qxf7+?? */
const QUEEN = "r1bqkbnr/pppp1ppp/2n5/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR w KQkq - 2 3";

describe("the only good move", () => {
  it("beats the second best by 0.35 of winning chances; for a mate, no other move mates", () => {
    expect(UNIQUE_GAP).toBe(0.35);
    expect(isOnlyMove([])).toBe(false);
    expect(isOnlyMove([line("e1d1", 0)])).toBe(true); // the only legal move
    // +6 (90.1%) against +0.5 (54.6%): 0.355 apart.
    expect(isOnlyMove([line("a", 600), line("b", 50)])).toBe(true);
    // +5 (86.3%) against +0.6 (55.5%): 0.308 apart.
    expect(isOnlyMove([line("a", 500), line("b", 60)])).toBe(false);
    expect(isOnlyMove([line("a", { mate: 2 }), line("b", 900)])).toBe(true);
    expect(isOnlyMove([line("a", { mate: 2 }), line("b", { mate: 5 })])).toBe(false);
    expect(isOnlyMove([line("a", 300), line("b", { mate: -3 })])).toBe(true);
  });
});

describe("a safe answer", () => {
  it("is within 0.05 of the best move's winning chances, and under 0.8 pawns", () => {
    expect([SAFE_MARGIN, SAFE_MARGIN_PAWNS]).toEqual([0.05, 0.8]);
    const level = { kind: "cp" as const, value: 0 };
    expect(isSafeAnswer(level, { kind: "cp", value: -20 })).toBe(true); // 1.8% less
    expect(isSafeAnswer(level, { kind: "cp", value: -54 })).toBe(true); // 4.97% less
    expect(isSafeAnswer(level, { kind: "cp", value: -55 })).toBe(false); // 5.06% less
    // Far ahead, chances barely move: a piece is still a piece.
    const far = { kind: "cp" as const, value: 1000 };
    expect(isSafeAnswer(far, { kind: "cp", value: 950 })).toBe(true);
    expect(isSafeAnswer(far, { kind: "cp", value: 920 })).toBe(false); // 0.8 pawns
    expect(isSafeAnswer(far, { kind: "cp", value: 850 })).toBe(false);
    // Mates: any mate is as good as a mate; a mate let go is not safe.
    expect(isSafeAnswer({ kind: "mate", value: 2 }, { kind: "mate", value: 6 })).toBe(true);
    expect(isSafeAnswer({ kind: "mate", value: 2 }, { kind: "cp", value: 800 })).toBe(false);
  });

  it("lists the safe moves among the engine's lines, never the move played in the game", () => {
    const lines = [
      line("f1c4", -35),
      line("b1c3", -78),
      line("h5d1", -87),
      line("c2c3", -97),
      line("h5f7", -900),
    ];
    // -0.35 (46.8%): -0.78 is 4.0% less, -0.87 4.8%, -0.97 5.6%.
    expect(safeAnswers(lines, "h5f7")).toEqual(["f1c4", "b1c3", "h5d1"]);
    expect(safeAnswers(lines, "b1c3")).toEqual(["f1c4", "h5d1"]);
    expect(safeAnswers([], "e2e4")).toEqual([]);
  });
});

describe("building the puzzle", () => {
  it("a missed knight fork becomes 'find the win': fork, the king's reply, take the rook", async () => {
    const afterKing = positionAfter(FORK, "b5c7", "e8d7");
    const engine = new ScriptedAnalyser()
      .set(afterKing, [line("c7a8", 450, ["d7c6"]), line("h2h4", -150)])
      .set(positionAfter(FORK, "b5c7", "e8d7", "c7a8", "d7c6"), [line("g2g4", 420), line("h2h4", 410)]);
    const lines = [line("b5c7", 400, ["e8d7"]), line("g2g4", -180), line("h2h3", -190)];
    const built = await buildPuzzle(FORK, lines, "g2g3", "blunder", engine);
    expect(built.puzzle).toEqual({
      kind: "win",
      solution: ["b5c7", "e8d7", "c7a8"],
      accepted: ["b5c7"],
      best: { kind: "cp", value: 400 },
    });
    // The third step was not the only good move: the solution stopped after taking the rook.
    expect(engine.requests.map((r) => r.moves.length)).toEqual([2, 4]);
    expect(engine.requests.every((r) => r.multiPv === 2)).toBe(true);
  });

  it("a solution has at most 3 of your moves, and stops at checkmate", async () => {
    expect(MAX_SOLUTION_MOVES).toBe(3);
    // A scripted chase on an open board: every step is the only good move.
    const start = "4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1";
    const engine = new ScriptedAnalyser()
      .set(positionAfter(start, "a1a7", "e8d8"), [line("h1h8", { mate: 1 }, [])])
      .set(positionAfter(start, "a1a7", "e8f8"), [line("h1h7", 900, ["f8g8"]), line("e1g1", 100)])
      .set(positionAfter(start, "a1a7", "e8f8", "h1h7", "f8g8"), [
        line("h7b7", 900, ["g8f8"]),
        line("e1g1", 100),
      ]);
    const mate = await buildPuzzle(
      start,
      [line("a1a7", { mate: 2 }, ["e8d8"]), line("e1g1", 500)],
      "e1f1",
      "blunder",
      engine,
    );
    // Mate in two: Ra7, then Rh8# (the last step is any mate).
    expect(mate.puzzle?.solution).toEqual(["a1a7", "e8d8", "h1h8"]);
    const long = await buildPuzzle(
      start,
      [line("a1a7", 900, ["e8f8"]), line("e1f1", 100)],
      "e1f1",
      "mistake",
      engine,
    );
    // Three of your moves at most: Ra7, Rh7, Rb7.
    expect(long.puzzle?.solution).toEqual(["a1a7", "e8f8", "h1h7", "f8g8", "h7b7"]);
  });

  it("mate in one: every mating move is right", async () => {
    const lines = [line("b1b8", { mate: 1 }), line("c1c8", { mate: 1 }), line("h2h3", 900)];
    const built = await buildPuzzle(TWO_MATES, lines, "h2h3", "inaccuracy", new ScriptedAnalyser());
    expect(built.puzzle).toEqual({
      kind: "win",
      solution: ["b1b8"],
      accepted: ["b1b8", "c1c8"],
      best: { kind: "mate", value: 1 },
    });
  });

  it("after a blunder with several good moves: 'find a safe move', with every safe one", async () => {
    const lines = [line("f1c4", -35), line("b1c3", -78), line("h5d1", -87), line("c2c3", -97)];
    const built = await buildPuzzle(QUEEN, lines, "h5f7", "blunder", new ScriptedAnalyser());
    expect(built.puzzle).toEqual({
      kind: "safe",
      solution: ["f1c4"],
      accepted: ["f1c4", "b1c3", "h5d1"],
      best: { kind: "cp", value: -35 },
    });
  });

  it("an only move that does not win (a save) is a safe-move puzzle with one answer", async () => {
    expect(WIN_CHANCES).toBe(0.75);
    // +1 (59%) against -4 (19%): the only move, but it does not win.
    const lines = [line("h5e2", 100), line("f1c4", -400)];
    expect(isOnlyMove(lines)).toBe(true);
    const built = await buildPuzzle(QUEEN, lines, "h5f7", "blunder", new ScriptedAnalyser());
    expect(built.puzzle).toMatchObject({ kind: "safe", accepted: ["h5e2"] });
  });

  it("a miss where several moves are about as good makes no puzzle, and says why", async () => {
    const lines = [line("f1c4", 300), line("b1c3", 280)];
    const built = await buildPuzzle(QUEEN, lines, "h5f7", "miss", new ScriptedAnalyser());
    expect(built.puzzle).toBeNull();
    expect(built).toMatchObject({ reason: expect.stringContaining("Several moves were about as good") });
    expect((await buildPuzzle(QUEEN, [], "h5f7", "blunder", new ScriptedAnalyser())).puzzle).toBeNull();
    // On a closer look the move played was the best: no puzzle.
    const best = await buildPuzzle(
      QUEEN,
      [line("h5f7", 50), line("f1c4", -35)],
      "h5f7",
      "blunder",
      new ScriptedAnalyser(),
    );
    expect(best).toMatchObject({ puzzle: null, reason: expect.stringContaining("best") });
  });
});

describe("checking a move outside the list", () => {
  it("asks the engine about the position after it, and compares with the best move", async () => {
    const best = { kind: "cp" as const, value: -35 };
    const engine = new ScriptedAnalyser()
      .set(positionAfter(QUEEN, "h5e2"), [line("g8f6", 60)]) // Black's view: -0.6 for White, 2.3% less than -0.35
      .set(positionAfter(QUEEN, "h5f7"), [line("e8f7", 820)]);
    expect(await checkSafeMove(QUEEN, "h5e2", best, engine, 10)).toBe(true);
    expect(await checkSafeMove(QUEEN, "h5f7", best, engine, 10)).toBe(false);
    expect(engine.requests.map((r) => [r.moves, r.depth, r.multiPv])).toEqual([
      [["h5e2"], 10, 1],
      [["h5f7"], 10, 1],
    ]);
    expect(await checkSafeMove(QUEEN, "h5h9", best, engine)).toBe(false); // not a move
  });

  it("a mate needs no engine; a stalemate counts as level", async () => {
    const engine = new ScriptedAnalyser();
    expect(await checkSafeMove(TWO_MATES, "c1c8", { kind: "mate", value: 1 }, engine)).toBe(true);
    // White stalemates Black with Qb6 (the king on a8 has no square and is not in check).
    const stalemate = "k7/8/8/2Q5/8/8/8/6K1 w - - 0 1";
    expect(await checkSafeMove(stalemate, "c5b6", { kind: "cp", value: 900 }, engine)).toBe(false);
    expect(await checkSafeMove(stalemate, "c5b6", { kind: "cp", value: 0 }, engine)).toBe(true);
    expect(engine.requests).toEqual([]);
  });
});

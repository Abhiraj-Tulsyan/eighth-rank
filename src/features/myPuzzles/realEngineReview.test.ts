/**
 * The game review with the REAL Stockfish 19 (skipped when it is not
 * downloaded; CI always has it), on games whose turning point is known from
 * chess itself:
 *
 * - 3.Qxf7+?? gives the queen (9) for a pawn (1): the king takes it, 8 points
 *   lost, a blunder;
 * - with the rook on d1 and Black's king boxed in by its own pawns, 1.Rd8 is
 *   checkmate (the only one): playing anything else misses it;
 * - far ahead (25 points up), giving the queen away for a pawn still leaves
 *   the game won (17 points up): a bad move by move feedback's measure, but
 *   not a turning point.
 *
 * The engine gets analysis's threads and memory on this computer, as the app
 * gives them to the review (engine/resources.ts). With several threads a
 * fixed-depth search can differ a little from one run to the next, so each
 * check is one the chess decides by a wide margin (a queen lost, a mate
 * missed, a rook forked). Each test starts its own engine (no search memory
 * shared between tests).
 */
import { makeUci } from "chessops/util";
import { afterEach, describe, expect, it } from "vitest";
import { engineSizes } from "@/engine/resources";
import { judgeGame, newJudgements, positionKey } from "@/features/analysis/moveQuality";
import { type Game, newGame, playUci, positionFromFen } from "@/features/game/game";
import { NodeTransport, stockfishAvailable, thisComputer } from "@/test/nodeStockfish";
import { type Analyser, EngineAnalyser } from "./analyser";
import { checkSafeMove } from "./puzzleBuilder";
import { analyseGame, reviewGame } from "./review";
import { chances, DECIDED_HIGH, flip } from "./turningPoints";

function gameOf(moves: string[], startFen?: string): Game {
  let game = newGame(startFen);
  for (const uci of moves) {
    const next = playUci(game, uci, "fide");
    if (!next) throw new Error(`illegal move ${uci}`);
    game = next;
  }
  return game;
}

/** Every legal move from `fen` that gives checkmate (by chessops: the rules, not the engine). */
function matingMoves(fen: string): string[] {
  const game = newGame(fen);
  const mates: string[] = [];
  for (const [from, dests] of positionFromFen(fen).allDests()) {
    for (const to of dests) {
      const uci = makeUci({ from, to });
      const after = playUci(game, uci, "fide");
      if (after && positionFromFen(after.moves[0]?.fenAfter ?? fen).isCheckmate()) mates.push(uci);
    }
  }
  return mates;
}

const engines: Analyser[] = [];
afterEach(async () => {
  for (const engine of engines.splice(0)) await engine.close();
});

function stockfish(): Analyser {
  const engine = new EngineAnalyser({
    engine: () => ({ id: 1, name: "Stockfish 19" }),
    createTransport: () => new NodeTransport(),
    sizes: async () => engineSizes(thisComputer(), "analysis"),
  });
  engines.push(engine);
  return engine;
}

const options = { depth: 12, recheckDepth: 14 };

describe.skipIf(!stockfishAvailable)("reviewing a game with the real Stockfish 19", () => {
  it("finds the queen given away for a pawn, and makes a safe-move puzzle of it", async () => {
    // 1.e4 e5 2.Qh5 Nc6 3.Qxf7+?? Kxf7 4.Bc4+ d5 5.Bxd5+ Qxd5: White, the learner, resigned.
    const game = gameOf(["e2e4", "e7e5", "d1h5", "b8c6", "h5f7", "e8f7", "f1c4", "d7d5", "c4d5", "d8d5"]);
    const moments = await reviewGame(game, "white", stockfish(), options);
    const queen = moments.find((m) => m.move.san === "Qxf7+");
    expect(queen, "3.Qxf7+ is a turning point").toBeDefined();
    if (!queen) return;
    expect(queen.ply).toBe(4);
    expect(queen.moveNumber).toBe("3.");
    expect(queen.quality).toBe("blunder");
    expect(queen.materialLost).toBe(8); // the queen (9) for a pawn (1)
    expect(queen.lastMove?.san).toBe("Nc6");
    expect(queen.theme).toBe("material");
    // Many moves keep the queen: a safe-move puzzle (not one only move wins), never with the
    // move played. Which others are on its list depends on the engine's search (with several
    // threads, from one run to the next): any move off the list is checked when it is played.
    expect(queen.puzzle?.kind).toBe("safe");
    expect(queen.puzzle?.accepted).toContain(queen.best.uci);
    expect(queen.puzzle?.accepted).not.toContain("h5f7");
    expect(queen.puzzle?.solution).toEqual([queen.best.uci]);
    // The coach says why: only the king guards f7, and nothing of White's covers it.
    expect(queen.explanation).toMatchObject({
      key: "coach.hangs",
      text: "Your queen on f7 can be taken for free. Kxf7 wins it.",
    });
    expect(queen.chancesBefore - queen.chancesAfter).toBeGreaterThan(0.15);
    // Moments are of the learner's moves only: Black's are never listed.
    for (const m of moments) expect(m.ply % 2).toBe(0);

    // Checked by the engine when played: the best move is safe; giving the queen away for at
    // most a pawn never is (3.Qxf7+ Kxf7, 3.Qxe5+ Nxe5, 3.Qh6 gxh6, 3.Qg5 Qxg5).
    const best = queen.puzzle?.best ?? { kind: "cp", value: 0 };
    const engine = stockfish();
    expect(await checkSafeMove(queen.fen, queen.best.uci, best, engine)).toBe(true);
    for (const giveaway of ["h5f7", "h5e5", "h5h6", "h5g5"]) {
      expect(await checkSafeMove(queen.fen, giveaway, best, engine), giveaway).toBe(false);
    }
  }, 120_000);

  it("finds a missed mate in one and makes a 'find the checkmate' puzzle with the only mate", async () => {
    const start = "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1";
    expect(matingMoves(start)).toEqual(["d1d8"]); // from the rules: Rd8# is the only mate
    // 1.h3? (1.Rd8# was there) h6: the learner resigned.
    const game = gameOf(["h2h3", "h7h6"], start);
    const moments = await reviewGame(game, "white", stockfish(), options);
    expect(moments).toHaveLength(1);
    const [missed] = moments;
    expect(missed?.move.san).toBe("h3");
    expect(missed?.mateMissed).toBe(1);
    expect(missed?.theme).toBe("mate");
    expect(missed?.puzzle).toMatchObject({ kind: "win", solution: ["d1d8"], accepted: ["d1d8"] });
    expect(missed?.explanation).toMatchObject({
      key: "coach.missedMateInOne",
      params: { best: "Rd8#" },
      text: "You had checkmate in one: Rd8#.",
    });
  }, 120_000);

  it("finds a missed knight fork and makes a 'find the win' puzzle: fork, then take the rook", async () => {
    // 1.Nc7+ forks the king on e8 and the rook on a8; after any king move 2.Nxa8 takes the rook.
    const start = "r3k3/6pp/8/1N6/8/8/6PP/4K3 w - - 0 1";
    const fork = playUci(newGame(start), "b5c7", "fide");
    const afterFork = positionFromFen(fork?.moves[0]?.fenAfter ?? start);
    expect(afterFork.isCheck()).toBe(true);
    // 1.g3? h6: the learner played on and resigned.
    const game = gameOf(["g2g3", "h7h6"], start);
    const moments = await reviewGame(game, "white", stockfish(), options);
    expect(moments).toHaveLength(1);
    const [missed] = moments;
    expect(missed?.move.san).toBe("g3");
    expect(missed?.quality).toBe("blunder");
    expect(missed?.theme).toBe("win");
    expect(missed?.puzzle?.kind).toBe("win");
    expect(missed?.puzzle?.accepted).toEqual(["b5c7"]);
    const solution = missed?.puzzle?.solution ?? [];
    expect(solution[0]).toBe("b5c7");
    expect(solution[2]).toBe("c7a8"); // the rook
    expect(solution.length === 3 || solution.length === 5).toBe(true);
    // Every move of the solution is legal, in order, and the king's reply is a king move.
    let line = newGame(start);
    for (const uci of solution) line = playUci(line, uci, "fide") ?? line;
    expect(line.moves.map((m) => m.uci)).toEqual(solution);
    expect(line.moves[1]?.san).toMatch(/^K/);
  }, 120_000);

  it("leaves out a piece given away when the game stays won (95%+), though it was a bad move", async () => {
    // Black has only its knights and pawns (25 points down). 3.Qxf7+?? Kxf7 gives the queen away for a pawn.
    // Both halves need room, as the engine's number moves from run to run: with a knight given away at 12
    // points up, White's chances came out between 94.7% and 96.9%. Here (24 runs) they were 98.3% or more,
    // and the move cost 2.3 pawns or more (an inaccuracy starts at 0.8).
    const start = "1n2k1n1/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQ - 0 1";
    const game = gameOf(["e2e4", "e7e5", "d1h5", "b8c6", "h5f7", "e8f7"], start);
    const engine = stockfish();
    // The move is a bad one by move feedback's measure (the queen for a pawn: how bad, by the bands,
    // depends on the search, as winning chances barely move this far ahead)…
    const evals = await analyseGame(game, engine, options.depth);
    const judged = judgeGame(game, newJudgements(game, evals, {}, options.depth), "white");
    expect(["inaccuracy", "mistake", "blunder"]).toContain(judged[4]);
    const after = evals[positionKey(game.moves[4]?.fenAfter ?? "")];
    expect(after && chances(flip(after.score))).toBeGreaterThanOrEqual(DECIDED_HIGH);
    // …but White still wins: not a turning point.
    expect(await reviewGame(game, "white", engine, options)).toEqual([]);
  }, 120_000);
});

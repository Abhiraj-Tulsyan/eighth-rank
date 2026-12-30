/**
 * The review from start to end with a scripted engine: the scores are the
 * test's choice, the game and moves are real, and which moments are kept
 * follows from the review's rules (review.ts).
 */
import { describe, expect, it } from "vitest";
import { legalUciMoves } from "@/engine/testing/fakeEngine";
import { type Game, newGame, playUci, positionFromFen } from "@/features/game/game";
import { line, ScriptedAnalyser } from "@/test/scriptedAnalyser";
import {
  analyseGame,
  moveNumber,
  RECHECK_DEPTH,
  RECHECK_LINES,
  REVIEW_DEPTH,
  type ReviewProgress,
  reviewGame,
  toNewPuzzle,
} from "./review";

function gameOf(moves: string[], startFen?: string): Game {
  let game = newGame(startFen);
  for (const uci of moves) {
    const next = playUci(game, uci, "fide");
    if (!next) throw new Error(`illegal move ${uci}`);
    game = next;
  }
  return game;
}

const RUY = gameOf(
  "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1 b7b5 a4b3 d7d6 c2c3 e8g8 h2h3 c6b8 d2d4 b8d7".split(
    " ",
  ),
);
const fens = (game: Game) => [game.startFen, ...game.moves.map((m) => m.fenAfter)];

/**
 * An engine that sees every position of `game` as `white[i]` (White's view):
 * its best move is a legal one other than the move played there, and a second
 * line 0.1 behind it.
 */
function engineFor(game: Game, white: readonly number[]): ScriptedAnalyser {
  const engine = new ScriptedAnalyser();
  fens(game).forEach((fen, i) => {
    const pos = positionFromFen(fen);
    if (pos.isEnd()) return;
    const sign = pos.turn === "white" ? 1 : -1;
    const v = sign * (white[i] ?? 0);
    const [a, b] = legalUciMoves(pos).filter((m) => m !== game.moves[i]?.uci);
    engine.set(fen, [line(a ?? "", v), line(b ?? "", v - 10)]);
  });
  return engine;
}

/** White's view of every position: +0.3, changed to `changes[i]` by the move at ply i. */
function whiteView(changes: Record<number, number>, start = 30): number[] {
  const out: number[] = [];
  let v = start;
  for (let i = 0; i <= RUY.moves.length; i++) {
    out.push(v);
    v = changes[i] ?? v;
  }
  return out;
}

describe("looking at every position", () => {
  it("searches each one once, with the game's moves, and skips the end of the game", async () => {
    const mate = gameOf(["f2f3", "e7e5", "g2g4", "d8h4"]); // the fool's mate
    const engine = engineFor(mate, [0, 0, 0, 0, 0]);
    const progress: [number, number][] = [];
    const evals = await analyseGame(mate, engine, REVIEW_DEPTH, (done, total) =>
      progress.push([done, total]),
    );
    expect(engine.requests.map((r) => r.moves.length)).toEqual([0, 1, 2, 3]); // not the mated position
    expect(engine.requests.every((r) => r.depth === REVIEW_DEPTH && r.multiPv === 1)).toBe(true);
    expect(Object.keys(evals)).toHaveLength(4);
    expect(progress).toEqual([
      [0, 5],
      [1, 5],
      [2, 5],
      [3, 5],
      [4, 5],
      [5, 5],
    ]);
  });
});

describe("the review", () => {
  it("keeps the biggest moments, a closer look drops one that was fine, and they come in game order", async () => {
    // White loses 0.3→-3 at ply 8, gets back to +0.3 at ply 10, loses to -2.5 at ply 12,
    // and -2.5→-7 at ply 16: three candidates, biggest first 8, 12, 16.
    const white = whiteView({ 8: -300, 10: 30, 12: -250, 16: -700 });
    const engine = engineFor(RUY, white);
    // Looked at more closely, castling at ply 8 was fine (the position after it is level).
    engine.set(RUY.moves[8]?.fenAfter ?? "", [line("f8e7", 20)], RECHECK_DEPTH);
    const progress: ReviewProgress[] = [];
    const moments = await reviewGame(RUY, "white", engine, { onProgress: (p) => progress.push({ ...p }) });
    expect(moments.map((m) => m.ply)).toEqual([12, 16]);
    const [first, second] = moments;
    expect(first?.move.san).toBe("Bb3");
    expect(first?.moveNumber).toBe("7.");
    expect(first?.lastMove?.san).toBe("b5");
    expect(first?.quality).toBe("blunder");
    expect(first?.scoreBefore).toEqual({ kind: "cp", value: 30 });
    expect(first?.scoreAfter).toEqual({ kind: "cp", value: -250 });
    expect(first?.depth).toBe(RECHECK_DEPTH);
    expect(first?.lines).toHaveLength(2);
    expect(first?.puzzle?.kind).toBe("safe"); // two moves about as good: no single winning answer
    expect(first?.explanation.text).toMatch(
      /was better.*\. The game was about equal, and now you are clearly worse\.$/,
    );
    expect(second?.moveNumber).toBe("9.");
    // The closer look asks for the best lines before the move, and for the position after it.
    const closer = engine.requests.filter((r) => r.depth === RECHECK_DEPTH);
    expect(closer.filter((r) => r.multiPv === RECHECK_LINES)).toHaveLength(3);
    expect(progress[0]).toEqual({ stage: "positions", done: 0, total: 21 });
    expect(progress).toContainEqual({ stage: "positions", done: 21, total: 21 });
    expect(progress.filter((p) => p.stage === "moments")).toEqual([
      { stage: "moments", done: 0, total: 3 },
      { stage: "moments", done: 1, total: 3 },
      { stage: "moments", done: 2, total: 3 },
    ]);
  });

  it("tells the coach enough of the engine's line to see a bishop fall on its seventh move", async () => {
    const start = "rnbq1b1r/pppp1kpp/8/8/4np2/5N2/PPPP2PP/RNBQ1RK1 b - - 1 6";
    const game = gameOf(["f8c5"], start);
    const engine = new ScriptedAnalyser()
      .set(start, [line("d7d5", 0), line("d7d6", -10)])
      .set(game.moves[0]?.fenAfter ?? "", [
        line("d2d4", 300, ["c5b6", "c2c4", "h8f8", "c4c5", "f7g8", "c5b6", "a7b6", "f3e5"]),
      ]);
    const [moment] = await reviewGame(game, "black", engine);
    expect(moment?.explanation.text).toBe(
      "White can now win a bishop for a pawn: 7. d4 Bb6 8. c4 Rf8 9. c5 Kg8 10. cxb6 axb6.",
    );
  });

  it("keeps at most 3, 4 plies apart; a dropped one does not keep its neighbours away", async () => {
    // Losses at plies 8 (biggest), 10, 14, 18 and 12 (smallest).
    const white = whiteView({
      8: -400,
      9: 30,
      10: -300,
      11: 30,
      12: -100,
      13: 30,
      14: -280,
      15: 30,
      18: -260,
    });
    const engine = engineFor(RUY, white);
    const moments = await reviewGame(RUY, "white", engine);
    // 8 is kept; 10 is too close to it; 14 and 18 are kept; 12 would be a fourth.
    expect(moments.map((m) => m.ply)).toEqual([8, 14, 18]);
    // If the closer look drops 8, its neighbour 10 can come in.
    const again = engineFor(RUY, white);
    again.set(RUY.moves[8]?.fenAfter ?? "", [line("f8e7", 20)], RECHECK_DEPTH);
    expect((await reviewGame(RUY, "white", again)).map((m) => m.ply)).toEqual([10, 14, 18]);
  });

  it("finds nothing in a game without mistakes, and only the learner's moves count", async () => {
    const engine = engineFor(RUY, whiteView({}));
    expect(await reviewGame(RUY, "white", engine)).toEqual([]);
    // Black's moves at plies 9 and 13 lose; reviewed for White, they are not White's turning points.
    const blackErrs = engineFor(RUY, whiteView({ 9: 400, 13: 900 }));
    expect(await reviewGame(RUY, "white", blackErrs)).toEqual([]);
    expect(
      (await reviewGame(RUY, "black", engineFor(RUY, whiteView({ 9: 400, 13: 900 })))).map((m) => m.ply),
    ).toEqual([9, 13]);
    expect(moveNumber(RUY.moves[8]?.fenAfter ?? "")).toBe("5…");
  });
});

describe("a moment's puzzle as the database keeps it", () => {
  it("has the position, the moves, the engine's evidence and where it came from", async () => {
    const white = whiteView({ 12: -250 });
    const [moment] = await reviewGame(RUY, "white", engineFor(RUY, white));
    if (!moment) throw new Error("no moment");
    const source = {
      gameId: "01938a6b-0000-7000-8000-0000000000aa",
      startedAt: 1765000000000,
      opponent: "Stockfish 19 · Level 3",
    };
    const input = toNewPuzzle(moment, source, "Stockfish 19");
    expect(input).toMatchObject({
      gameId: source.gameId,
      gameStartedAt: source.startedAt,
      opponent: "Stockfish 19 · Level 3",
      ply: 12,
      fen: RUY.moves[11]?.fenAfter,
      lastMove: "b7b5",
      lastMoveSan: "b5",
      played: "a4b3",
      kind: "safe",
      theme: "position",
      explanationKey: "coach.better", // nothing more exact than the cost in winning chances
      engine: "Stockfish 19",
      depth: RECHECK_DEPTH,
    });
    expect(input?.solution).toEqual([moment.best.uci]);
    expect(input?.accepted).toEqual(moment.puzzle?.accepted);
    expect(input?.wcLost).toBe(Math.round(moment.lost * 1000) / 1000);
    expect(JSON.parse(input?.evalsJson ?? "")).toEqual({
      best: { kind: "cp", value: 30 },
      played: { kind: "cp", value: -250 },
      lines: moment.lines,
      depth: RECHECK_DEPTH,
    });
    expect(JSON.parse(input?.explanationParamsJson ?? "")).toEqual(moment.explanation.params);
    expect(toNewPuzzle({ ...moment, puzzle: null }, source, "Stockfish 19")).toBeNull();
  });
});

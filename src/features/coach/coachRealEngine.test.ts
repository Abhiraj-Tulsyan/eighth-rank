/**
 * The coach with the REAL Stockfish 19 (`pnpm fetch-engines`; skipped locally
 * if it is missing, required in CI). Each position is searched to the judging
 * depth with the threads and memory the app gives analysis on this computer
 * (engine/resources.ts), as move feedback does, and the sentence the coach
 * gives is checked against what the rules say happened (a queen left where a
 * knight takes it, a mate allowed, a mate missed, a queen left en prise, a
 * discovered check that wins the queen). The engine supplies only the
 * evaluations and the lines; the expected sentences follow from the board.
 * On more than one thread Stockfish's search differs from run to run, so each
 * case is one the chess decides by a wide margin: a queen or a mate, with one
 * move that wins it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EngineConnection } from "@/engine/engineService";
import { applySizes, engineSizes } from "@/engine/resources";
import type { InfoLine } from "@/engine/uciInfo";
import { JUDGE_DEPTH, judgeMove, LINE_PLIES, type PositionEval } from "@/features/analysis/moveQuality";
import { currentFen, gameOutcome, positionFromFen } from "@/features/game/game";
import { gameFromPgn } from "@/features/game/pgn";
import { NodeTransport, stockfishAvailable, thisComputer } from "@/test/nodeStockfish";
import { explainMove } from "./coach";

let engine: EngineConnection | null = null;

beforeAll(async () => {
  if (!stockfishAvailable) return;
  engine = await EngineConnection.connect(new NodeTransport());
  // Analysis's threads and memory on this computer, as the app gives them, and one line.
  await applySizes(engine, engineSizes(thisComputer(), "analysis"));
  await engine.configure({ MultiPV: 1 });
}, 30_000);

afterAll(async () => {
  await engine?.close();
  engine = null;
});

/** The engine's view of `fen` at the judging depth: its best line's score, first move and line. */
async function evaluate(fen: string): Promise<PositionEval> {
  if (!engine) throw new Error("no engine");
  let last: InfoLine | null = null;
  await engine.newGame();
  await engine.analyse({ startFen: fen, moves: [], depth: JUDGE_DEPTH }, (info) => {
    if (info.multipv === 1 && info.bound === null) last = info;
  });
  const found = last as InfoLine | null;
  if (!found?.pv[0]) throw new Error(`no line for ${fen}`);
  return {
    score: found.score,
    turn: positionFromFen(fen).turn,
    depth: found.depth,
    best: found.pv[0],
    line: found.pv.slice(0, LINE_PLIES),
    final: true,
  };
}

/** Plays `pgn`, then explains its last move with real evaluations before and after it. */
async function coachOnLastMove(pgn: string) {
  const game = gameFromPgn(pgn);
  const last = game.moves.at(-1);
  if (!last) throw new Error("no moves");
  const fenBefore = game.moves.at(-2)?.fenAfter ?? game.startFen;
  const before = await evaluate(fenBefore);
  const ended = gameOutcome(positionFromFen(currentFen(game)));
  const after = ended ? (ended.kind === "checkmate" ? "checkmate" : "draw") : await evaluate(last.fenAfter);
  return {
    quality: judgeMove(before, after, last.uci),
    explanation: explainMove({ fenBefore, played: last.uci, before, after }),
  };
}

describe.skipIf(!stockfishAvailable)("the coach with the real Stockfish 19", () => {
  it("3.Qxe5+?? puts the queen where the knight on c6 takes it", async () => {
    const { quality, explanation } = await coachOnLastMove("1. e4 e5 2. Qh5 Nc6 3. Qxe5+");
    expect(quality).toBe("blunder");
    expect(explanation?.text).toBe("Your queen on e5 can be taken for free. Nxe5 wins it.");
  }, 60_000);

  it("2.g4?? allows Qh4# (Fool's mate)", async () => {
    const { quality, explanation } = await coachOnLastMove("1. f3 e5 2. g4");
    expect(quality).toBe("blunder");
    expect(explanation?.text).toBe("After g4, Black can checkmate with Qh4#.");
  }, 60_000);

  it("4.d3 misses Qxf7#", async () => {
    const { quality, explanation } = await coachOnLastMove("1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. d3");
    expect(quality).toBe("blunder");
    expect(explanation?.text).toBe("You had checkmate in one: Qxf7#.");
  }, 60_000);

  it("3.d3 leaves Black's queen on h4, which the knight takes for free", async () => {
    const { quality, explanation } = await coachOnLastMove("1. e4 e5 2. Nf3 Qh4 3. d3");
    expect(quality).toBe("blunder");
    expect(explanation?.text).toBe("Black's queen on h4 was free: Nxh4 takes it.");
  }, 60_000);

  it("4...Nf6?? in the Petrov lets Nc6+ uncover the queen's check and win Black's queen", async () => {
    const { quality, explanation } = await coachOnLastMove("1. e4 e5 2. Nf3 Nf6 3. Nxe5 Nxe4 4. Qe2 Nf6");
    expect(quality).toBe("blunder");
    expect(explanation?.key).toBe("discoveredCheck");
    expect(explanation?.text).toBe(
      "Nc6+ uncovers a check from the queen on e2 and attacks your queen on d8 (a discovered attack).",
    );
  }, 60_000);

  // A bishop put where a check uncovers the queen's attack on it (from a real game), and the same chance missed.
  const BISHOP_FALLS = "r1bq1rk1/pp3ppp/2np1n2/2bNp3/2B5/4P3/PPP2PPP/R1BQK1NR b KQ - 1 8";

  it("8...Bg4?? loses the bishop after a check on f6", async () => {
    const { quality, explanation } = await coachOnLastMove(`[FEN "${BISHOP_FALLS}"]\n\n8... Bg4`);
    expect(quality).toBe("blunder");
    // With more than one thread the engine now and then plays on past the capture.
    expect(explanation?.text).toMatch(/^White can now win your bishop on g4: 9\. Nxf6\+ [Qg]xf6 10\. Qxg4\b/);
  }, 60_000);

  it("9.Nf3?? lets that bishop go", async () => {
    const { quality, explanation } = await coachOnLastMove(`[FEN "${BISHOP_FALLS}"]\n\n8... Bg4 9. Nf3`);
    expect(quality).toBe("blunder");
    expect(explanation?.key).toBe("missedWin");
    expect(explanation?.text).toMatch(/^You could have won .*: 9\. Nxf6\+ [Qg]xf6 10\. Qxg4\b/);
  }, 60_000);
});

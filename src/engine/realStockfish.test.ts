/**
 * The engine layer against the REAL bundled Stockfish 19 (downloaded by
 * `pnpm fetch-engines`). Skipped locally if it is missing; required in CI.
 * Stockfish 19 exits on an invalid option, so configuring every level here
 * also proves the level table is valid for the real engine.
 */
import { describe, expect, it, onTestFinished } from "vitest";
import { COMPUTER_LEVELS } from "@/features/play/levels";
import { stockfishAvailable as available, NodeTransport } from "@/test/nodeStockfish";
import { EngineConnection } from "./engineService";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

describe.skipIf(!available)("real Stockfish 19", () => {
  it("accepts every computer level and plays a legal move at each", async () => {
    const conn = await EngineConnection.connect(new NodeTransport());
    onTestFinished(() => conn.close());
    expect(conn.info.name).toBe("Stockfish 19");
    for (const level of COMPUTER_LEVELS) {
      await conn.newGame();
      await conn.configure(level.options);
      const move = await conn.bestMove({ startFen: START, moves: ["e2e4"], limits: level.limits });
      expect(move, `level ${level.level}`).toMatch(/^[a-h][1-8][a-h][1-8][qrbn]?$/);
    }
  }, 30_000);

  it("finds mate in one at full strength", async () => {
    const conn = await EngineConnection.connect(new NodeTransport());
    onTestFinished(() => conn.close());
    const move = await conn.bestMove({
      startFen: "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1",
      moves: [],
      limits: { depth: 8 },
    });
    expect(move).toBe("d1d8");
  }, 30_000);

  it("stops a long search on request", async () => {
    const conn = await EngineConnection.connect(new NodeTransport());
    onTestFinished(() => conn.close());
    const started = Date.now();
    const search = conn.bestMove({ startFen: START, moves: [], limits: { movetime: 20_000 } });
    await new Promise((r) => setTimeout(r, 200));
    await conn.stop();
    expect(await search).toMatch(/^[a-h][1-8][a-h][1-8]$/);
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 30_000);
});

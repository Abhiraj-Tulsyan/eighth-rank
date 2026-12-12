import { describe, expect, it } from "vitest";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import type { EngineTransport } from "@/engine/transport";
import { INITIAL_FEN } from "@/features/game/game";
import { bundledEngine, EngineUnavailableError, LearnEngine } from "./learnEngine";

const search = { startFen: INITIAL_FEN, moves: [], limits: { movetime: 300 } };

function source(opts: { engine?: { id: number } | null; fail?: boolean; thinkMs?: number } = {}) {
  const transports: FakeEngineTransport[] = [];
  const ids: number[] = [];
  return {
    transports,
    ids,
    engine: () => (opts.engine === undefined ? { id: 7 } : opts.engine),
    createTransport(engineId: number): EngineTransport {
      ids.push(engineId);
      if (opts.fail) {
        return {
          start: () => Promise.reject(new Error("engine program not found")),
          send: () => Promise.resolve(),
          stop: () => Promise.resolve(),
        };
      }
      const t = new FakeEngineTransport({ thinkMs: opts.thinkMs ?? 1 });
      transports.push(t);
      return t;
    },
  };
}

describe("the bundled engine", () => {
  it("is the one marked bundled, else the first one installed", () => {
    const a = { id: 1, isBundled: false };
    const b = { id: 2, isBundled: true };
    expect(bundledEngine([a, b])).toBe(b);
    expect(bundledEngine([a])).toBe(a);
    expect(bundledEngine([])).toBeNull();
  });
});

describe("the endgame engine", () => {
  it("starts its own process at the first move and keeps it for the next", async () => {
    const s = source();
    const engine = new LearnEngine(s);
    await engine.newGame(); // nothing running yet: nothing to tell
    expect(s.ids).toEqual([]);
    expect(await engine.bestMove(search)).toBe("a2a3"); // the test engine's first legal move
    expect(await engine.bestMove({ ...search, moves: ["a2a3"] })).toBe("a7a5");
    await engine.newGame();
    expect(s.ids).toEqual([7]);
    expect(s.transports[0]?.newGames).toBe(1);
    expect(s.transports[0]?.sent.filter((l) => l.startsWith("go"))).toEqual([
      "go movetime 300",
      "go movetime 300",
    ]);
    await engine.close();
    expect(s.transports[0]?.stopped).toBe(true);
    await expect(engine.bestMove(search)).rejects.toThrow(EngineUnavailableError);
  });

  it("says so when no engine is installed", async () => {
    const engine = new LearnEngine(source({ engine: null }));
    await expect(engine.bestMove(search)).rejects.toThrow("no engine is installed");
  });

  it("tries again after the engine failed to start or crashed", async () => {
    const failing = source({ fail: true });
    const engine = new LearnEngine(failing);
    await expect(engine.bestMove(search)).rejects.toThrow(/engine program not found/);
    await expect(engine.bestMove(search)).rejects.toThrow(/engine program not found/);
    expect(failing.ids).toEqual([7, 7]);

    const s = source();
    const crashing = new LearnEngine(s);
    await crashing.bestMove(search);
    s.transports[0]?.exit(1);
    await new Promise((r) => setTimeout(r, 5));
    expect(await crashing.bestMove(search)).toBe("a2a3");
    expect(s.transports).toHaveLength(2);
    await crashing.close();
  });

  it("evaluates a position from a fresh start: the best line's score, its first move and the line", async () => {
    const s = source();
    const engine = new LearnEngine(s);
    // The test engine scores its first legal move by material for the side to move (level here),
    // and its line is that move and the first legal reply in UCI order (a7a5 comes before a7a6).
    expect(await engine.evaluate({ startFen: INITIAL_FEN, moves: [], depth: 16 })).toEqual({
      score: { kind: "cp", value: 0 },
      best: "a2a3",
      line: ["a2a3", "a7a5"],
    });
    const after = await engine.evaluate({ startFen: INITIAL_FEN, moves: ["e2e4"], depth: 16 });
    expect(after.best).toBe("a7a5");
    expect(s.transports[0]?.newGames).toBe(2); // a fresh start for each
    expect(s.transports[0]?.sent).toContain("go depth 16");
    await engine.close();
  });

  it("has no best move, and no scored line, where the game is over", async () => {
    const engine = new LearnEngine(source());
    // Fool's mate: White is checkmated.
    const mated = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3";
    expect(await engine.evaluate({ startFen: mated, moves: [], depth: 16 })).toEqual({
      score: null,
      best: null,
      line: [],
    });
    await engine.close();
  });

  it("can stop a search early, and closing before it ever started is fine", async () => {
    const s = source({ thinkMs: 10_000 });
    const engine = new LearnEngine(s);
    const move = engine.bestMove(search);
    await new Promise((r) => setTimeout(r, 20));
    await engine.stop();
    expect(await move).toBe("a2a3");
    await engine.close();
    await new LearnEngine(source()).stop();
    await new LearnEngine(source()).close();
  });

  it("a stop that comes while the engine is still starting ends the search as soon as it starts (a slow computer)", async () => {
    const engine10s = new FakeEngineTransport({ thinkMs: 10_000 });
    const start = engine10s.start.bind(engine10s);
    engine10s.start = async (handlers) => {
      await new Promise((r) => setTimeout(r, 100)); // the program takes its time to open
      return start(handlers);
    };
    const engine = new LearnEngine({ engine: () => ({ id: 7 }), createTransport: () => engine10s });
    const move = engine.bestMove(search);
    await new Promise((r) => setTimeout(r, 20));
    await engine.stop();
    const started = Date.now();
    expect(await move).toBe("a2a3");
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(engine10s.sent.slice(-2)).toEqual(["go movetime 300", "stop"]);
    await engine.close();
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { useAppStore } from "@/app/appStore";
import { setTransportFactory } from "@/engine/engineStore";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import type { InfoLine } from "@/engine/uciInfo";
import {
  AnalyserClosedError,
  createAnalyser,
  EngineAnalyser,
  finalLines,
  setAnalyserFactory,
} from "./analyser";

const info = (
  multipv: number,
  depth: number,
  cp: number,
  pv: string[],
  bound: InfoLine["bound"] = null,
): InfoLine => ({
  multipv,
  depth,
  score: { kind: "cp", value: cp },
  bound,
  pv,
  nodes: null,
});

describe("the engine's final lines", () => {
  it("keep each line's deepest final score, best line first", () => {
    const lines = finalLines([
      info(1, 10, 20, ["e2e4", "e7e5"]),
      info(2, 10, 5, ["d2d4"]),
      info(1, 11, 35, ["e2e4", "c7c5"]),
      info(1, 12, 90, ["g1f3"], "lower"), // only a bound: not a score
      info(2, 11, 10, ["d2d4", "d7d5"]),
      info(3, 9, -50, []), // no moves: nothing to play
    ]);
    expect(lines).toEqual([
      { move: "e2e4", score: { kind: "cp", value: 35 }, pv: ["e2e4", "c7c5"], depth: 11 },
      { move: "d2d4", score: { kind: "cp", value: 10 }, pv: ["d2d4", "d7d5"], depth: 11 },
    ]);
    expect(finalLines([])).toEqual([]);
  });
});

describe("the review's engine", () => {
  const transports: FakeEngineTransport[] = [];
  const source = (threads?: number) => ({
    engine: () => ({ id: 1, name: "Stockfish 19" }),
    createTransport: () => {
      const t = new FakeEngineTransport({ thinkMs: 1 });
      transports.push(t);
      return t;
    },
    threads,
  });
  afterEach(() => {
    transports.length = 0;
  });

  it("starts once, on a new game, and answers each position with the lines asked for", async () => {
    const engine = new EngineAnalyser(source(3));
    expect(engine.name).toBeNull();
    const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const lines = await engine.lines({ startFen: start, moves: ["e2e4"], depth: 7, multiPv: 3 });
    expect(engine.name).toBe("Stockfish 19");
    // The fake engine lists Black's legal moves in UCI order, each with its first reply.
    expect(lines.map((l) => l.move)).toEqual(["a7a5", "a7a6", "b7b5"]);
    expect(lines.every((l) => l.depth === 7 && l.pv.length === 2)).toBe(true);
    const single = await engine.lines({ startFen: start, moves: [], depth: 5, multiPv: 1 });
    expect(single).toHaveLength(1);
    await engine.lines({ startFen: start, moves: [], depth: 5, multiPv: 1 });
    const [transport] = transports;
    expect(transports).toHaveLength(1);
    expect(transport?.newGames).toBe(1);
    expect(transport?.options.get("Threads")).toBe("3");
    // MultiPV is set only when it changes.
    expect(transport?.sent.filter((l) => l.startsWith("setoption name MultiPV"))).toEqual([
      "setoption name MultiPV value 3",
      "setoption name MultiPV value 1",
    ]);
    expect(transport?.sent).toContain("position startpos moves e2e4");
    expect(transport?.sent).toContain("go depth 7");
    await engine.close();
    expect(transport?.stopped).toBe(true);
    await expect(engine.lines({ startFen: start, moves: [], depth: 5, multiPv: 1 })).rejects.toBeInstanceOf(
      AnalyserClosedError,
    );
  });

  it("uses one thread unless told otherwise, and has nothing to say when the game is over", async () => {
    const engine = new EngineAnalyser(source());
    const mated = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3";
    expect(await engine.lines({ startFen: mated, moves: [], depth: 5, multiPv: 2 })).toEqual([]);
    expect(transports[0]?.options.has("Threads")).toBe(false);
    await engine.close();
    await engine.close(); // twice is fine
  });

  it("closed while searching, the search ends and says so", async () => {
    const engine = new EngineAnalyser({
      engine: () => ({ id: 1 }),
      createTransport: () => new FakeEngineTransport({ thinkMs: 5_000 }),
    });
    const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const search = engine.lines({ startFen: start, moves: [], depth: 20, multiPv: 1 });
    await new Promise((r) => setTimeout(r, 50));
    expect(engine.name).toBe("Fake Engine 1.0"); // the engine's own name when none is registered
    await engine.close();
    await expect(search).rejects.toBeInstanceOf(AnalyserClosedError);
  });

  it("explains when there is no engine, and a crashed engine is started again", async () => {
    const none = new EngineAnalyser({ engine: () => null, createTransport: () => new FakeEngineTransport() });
    await expect(
      none.lines({ startFen: "8/8/8/8/8/8/8/K6k w - - 0 1", moves: [], depth: 1, multiPv: 1 }),
    ).rejects.toThrow("no engine is installed");
    const engine = new EngineAnalyser(source());
    const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    await engine.lines({ startFen: start, moves: [], depth: 1, multiPv: 1 });
    transports[0]?.exit(1);
    await new Promise((r) => setTimeout(r, 10));
    expect(await engine.lines({ startFen: start, moves: [], depth: 1, multiPv: 1 })).toHaveLength(1);
    expect(transports).toHaveLength(2);
    await engine.close();
    // A start that fails can be tried again.
    let fail = true;
    const flaky = new EngineAnalyser({
      engine: () => ({ id: 1 }),
      createTransport: () =>
        fail
          ? {
              start: () => Promise.reject(new Error("not found")),
              send: async () => {},
              stop: async () => {},
            }
          : new FakeEngineTransport({ thinkMs: 1 }),
    });
    await expect(flaky.lines({ startFen: start, moves: [], depth: 1, multiPv: 1 })).rejects.toThrow(
      "not found",
    );
    fail = false;
    expect(await flaky.lines({ startFen: start, moves: [], depth: 1, multiPv: 1 })).toHaveLength(1);
    await flaky.close();
  });

  it("is the bundled engine through the app's transport, unless a test sets another", async () => {
    setTransportFactory(() => {
      const t = new FakeEngineTransport({ thinkMs: 1 });
      transports.push(t);
      return t;
    });
    useAppStore.setState({
      engines: [
        { id: 2, name: "Berserk 13", path: "/engines/berserk", isBundled: false, optionsJson: "{}" },
        { id: 1, name: "Stockfish 19", path: "bundled:stockfish", isBundled: true, optionsJson: "{}" },
      ],
    });
    const engine = createAnalyser();
    const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    expect(await engine.lines({ startFen: start, moves: [], depth: 2, multiPv: 1 })).toHaveLength(1);
    expect(engine.name).toBe("Stockfish 19");
    await engine.close();
    const mine = new EngineAnalyser(source());
    setAnalyserFactory(() => mine);
    expect(createAnalyser()).toBe(mine);
  });
});

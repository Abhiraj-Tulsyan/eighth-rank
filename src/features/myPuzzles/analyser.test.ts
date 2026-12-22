import { afterEach, describe, expect, it } from "vitest";
import { useAppStore } from "@/app/appStore";
import { setTransportFactory } from "@/engine/engineStore";
import type { EngineSizes } from "@/engine/resources";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import type { InfoLine } from "@/engine/uciInfo";
import { mockCommands } from "@/lib/bindings";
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
  const source = (sizes?: EngineSizes) => ({
    engine: () => ({ id: 1, name: "Stockfish 19" }),
    createTransport: () => {
      const t = new FakeEngineTransport({ thinkMs: 1 });
      transports.push(t);
      return t;
    },
    ...(sizes ? { sizes: async () => sizes } : {}),
  });
  afterEach(() => {
    transports.length = 0;
  });

  it("starts once, on a new game, and answers each position with the lines asked for", async () => {
    const engine = new EngineAnalyser(source({ threads: 3, hashMb: 64 }));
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
    expect(transport?.options.get("Hash")).toBe("64");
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

  it("uses this computer's sizes unless told otherwise (one thread when it cannot say), and has nothing to say when the game is over", async () => {
    const engine = new EngineAnalyser(source());
    const mated = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3";
    expect(await engine.lines({ startFen: mated, moves: [], depth: 5, multiPv: 2 })).toEqual([]);
    expect(transports[0]?.options.get("Threads")).toBe("1");
    expect(transports[0]?.options.get("Hash")).toBe("128");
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

  it("an engine announcing less gets at most that, one announcing neither gets none", async () => {
    const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const multiPv = "option name MultiPV type spin default 1 min 1 max 8";
    for (const [options, expected] of [
      [
        [
          "option name Threads type spin default 1 min 1 max 4",
          "option name Hash type spin default 16 min 1 max 128",
          multiPv,
        ],
        ["setoption name Threads value 4", "setoption name Hash value 128"],
      ],
      [[multiPv], []],
    ] as const) {
      const t = new FakeEngineTransport({ thinkMs: 1, options });
      const engine = new EngineAnalyser({
        engine: () => ({ id: 2 }),
        createTransport: () => t,
        sizes: async () => ({ threads: 8, hashMb: 512 }),
      });
      expect(await engine.lines({ startFen: start, moves: [], depth: 3, multiPv: 1 })).toHaveLength(1);
      expect(t.sent.filter((l) => /^setoption name (Threads|Hash) /.test(l))).toEqual(expected);
      expect(t.errors).toEqual([]);
      await engine.close();
    }
  });

  it("an engine that fails while it is being set up is closed, and the next request starts another", async () => {
    const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const started: FakeEngineTransport[] = [];
    const engine = new EngineAnalyser({
      engine: () => ({ id: 1 }),
      createTransport: () => {
        const t = new FakeEngineTransport({ thinkMs: 1 });
        // The first one stops when given its memory (Stockfish exits on a value it cannot take).
        if (started.length === 0) {
          const send = t.send.bind(t);
          t.send = async (line) => (line.startsWith("setoption name Hash") ? t.exit(1) : send(line));
        }
        started.push(t);
        return t;
      },
      sizes: async () => ({ threads: 2, hashMb: 256 }),
    });
    await expect(engine.lines({ startFen: start, moves: [], depth: 1, multiPv: 1 })).rejects.toThrow();
    expect(started[0]?.stopped).toBe(true);
    expect(await engine.lines({ startFen: start, moves: [], depth: 1, multiPv: 1 })).toHaveLength(1);
    expect(started).toHaveLength(2);
    expect(started[1]?.options.get("Hash")).toBe("256");
    await engine.close();
  });

  it.each([
    // [computer, its threads, memory it reports, the review's threads (analysis's, at most 4) and Hash]
    ["the 24-thread development desktop (125 GiB)", "desktop", 24, 131_252_836 * 1024, 4, 512],
    ['an 8-thread "8 GB" laptop', "desktop", 8, 7.6 * 1024 ** 3, 4, 512],
    ['a 3-thread "3 GB" laptop', "desktop", 3, 2.8 * 1024 ** 3, 3, 256],
    ['a 2-thread "2 GB" laptop', "desktop", 2, 1_887_436 * 1024, 2, 256],
    ['an 8-core "6 GB" phone', "android", 8, 5.35 * 1024 ** 3, 4, 256],
    ["the owner's realme Note 70 (8 cores, 3.7 GiB)", "android", 8, 3.7 * 1024 ** 3, 4, 128],
    ['a 4-core "2 GB" phone', "android", 4, 1_857_420 * 1024, 2, 64],
  ] as const)("%s: %i threads and %i MB", async (_, platform, threads, memoryBytes, expected, hashMb) => {
    mockCommands({ systemResources: () => ({ platform, threads, memoryBytes }) });
    setTransportFactory(() => {
      const t = new FakeEngineTransport({ thinkMs: 1 });
      transports.push(t);
      return t;
    });
    useAppStore.setState({
      engines: [
        { id: 1, name: "Stockfish 19", path: "bundled:stockfish", isBundled: true, optionsJson: "{}" },
      ],
    });
    const engine = createAnalyser();
    const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    await engine.lines({ startFen: start, moves: [], depth: 2, multiPv: 1 });
    expect(transports[0]?.sent.filter((l) => /^setoption name (Threads|Hash) /.test(l))).toEqual([
      `setoption name Threads value ${expected}`,
      `setoption name Hash value ${hashMb}`,
    ]);
    await engine.close();
  });

  it("is the bundled engine through the app's transport, unless a test sets another", async () => {
    // 16 threads and a "16 GB" computer (15.5 GiB): analysis gets 8 threads and 512 MB, the review
    // at most 4 of those threads and the same memory.
    mockCommands({
      systemResources: () => ({ platform: "desktop", threads: 16, memoryBytes: 16_304_184 * 1024 }),
    });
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
    const sent = transports[0]?.sent ?? [];
    expect(sent.filter((l) => /^setoption name (Threads|Hash) /.test(l))).toEqual([
      "setoption name Threads value 4",
      "setoption name Hash value 512",
    ]);
    // Set before the new game and the first search.
    expect(sent.indexOf("setoption name Hash value 512")).toBeLessThan(sent.indexOf("ucinewgame"));
    await engine.close();
    const mine = new EngineAnalyser(source());
    setAnalyserFactory(() => mine);
    expect(createAnalyser()).toBe(mine);
  });
});

import { describe, expect, it, vi } from "vitest";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import type { EngineTransport } from "@/engine/transport";
import { INITIAL_FEN } from "@/features/game/game";
import { mockCommands } from "@/lib/bindings";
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

/** Engines that think for `thinkMs` each (the first one `firstThinkMs`), all kept. */
function engines(firstThinkMs: number, thinkMs = 1) {
  const started: FakeEngineTransport[] = [];
  const engine = new LearnEngine({
    engine: () => ({ id: 7 }),
    createTransport: () => {
      const t = new FakeEngineTransport({ thinkMs: started.length === 0 ? firstThinkMs : thinkMs });
      started.push(t);
      return t;
    },
    sizes: async () => ({ threads: 1, hashMb: 64 }),
  });
  return { engine, started };
}
const later = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const searches = (t: FakeEngineTransport | undefined) => (t?.sent ?? []).filter((l) => l.startsWith("go "));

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

describe("the Learn engine's threads and memory", () => {
  const sizing = (t: FakeEngineTransport | undefined) =>
    (t?.sent ?? []).filter((l) => /^setoption name (Threads|Hash) /.test(l));

  it.each([
    // [device, its threads, memory it reports]: analysis gets 512 MB on the first and 64 MB on the last.
    ['a 24-thread "128 GB" desktop', "desktop", 24, 131_252_836 * 1024],
    ['a 16-thread "16 GB" computer', "desktop", 16, 16_304_184 * 1024],
    ['a 2-thread "2 GB" laptop', "desktop", 2, 1_887_436 * 1024],
    ['an 8-core "8 GB" phone', "android", 8, 7.4 * 1024 ** 3],
    ["the owner's realme Note 70 (8 cores, 3.7 GiB)", "android", 8, 3.7 * 1024 ** 3],
    ['a 4-core "2 GB" phone (1.77 GiB)', "android", 4, 1_857_420 * 1024],
  ] as const)(
    "%s: one thread and 64 MB, as on every device, set before the first search",
    async (_, platform, threads, memoryBytes) => {
      mockCommands({ systemResources: () => ({ platform, threads, memoryBytes }) });
      const s = source();
      const engine = new LearnEngine(s);
      await engine.bestMove(search);
      await engine.evaluate({ startFen: INITIAL_FEN, moves: [], depth: 4 });
      const sent = s.transports[0]?.sent ?? [];
      // The same sizes everywhere: a fixed-depth search from a fresh start gives a position the same
      // verdict on every device, and on one thread a drawn fortress is judged in a moment.
      expect(sizing(s.transports[0])).toEqual([
        "setoption name Threads value 1",
        "setoption name Hash value 64",
      ]);
      expect(sent.indexOf("setoption name Hash value 64")).toBeLessThan(sent.indexOf("go movetime 300"));
      expect(s.transports[0]?.errors).toEqual([]);
      await engine.close();
    },
  );

  it("an engine announcing less gets at most that, one announcing neither gets none", async () => {
    for (const [options, expected] of [
      [
        [
          "option name Threads type spin default 1 min 1 max 2",
          "option name Hash type spin default 4 min 1 max 32",
        ],
        ["setoption name Threads value 2", "setoption name Hash value 32"],
      ],
      [[], []],
    ] as const) {
      const t = new FakeEngineTransport({ thinkMs: 1, options });
      const engine = new LearnEngine({
        engine: () => ({ id: 3 }),
        createTransport: () => t,
        sizes: async () => ({ threads: 8, hashMb: 256 }),
      });
      expect(await engine.bestMove(search)).toBe("a2a3");
      expect(sizing(t)).toEqual(expected);
      expect(t.errors).toEqual([]);
      await engine.close();
    }
  });

  it("an engine that fails while it is being set up is closed, and the next move starts another", async () => {
    const started: FakeEngineTransport[] = [];
    const engine = new LearnEngine({
      engine: () => ({ id: 7 }),
      createTransport: () => {
        const t = new FakeEngineTransport({ thinkMs: 1 });
        // The first one stops when given its threads (Stockfish exits on a value it cannot take).
        if (started.length === 0) {
          const send = t.send.bind(t);
          t.send = async (line) => (line.startsWith("setoption name Threads") ? t.exit(1) : send(line));
        }
        started.push(t);
        return t;
      },
      sizes: async () => ({ threads: 4, hashMb: 128 }),
    });
    await expect(engine.bestMove(search)).rejects.toThrow();
    expect(started[0]?.stopped).toBe(true);
    expect(await engine.bestMove(search)).toBe("a2a3");
    expect(started).toHaveLength(2);
    expect(started[1]?.options.get("Threads")).toBe("4");
    await engine.close();
  });
});

describe("paused while the phone's app is hidden", () => {
  it("a search in progress: its engine is closed, and the search runs again from the start when shown", async () => {
    const { engine, started } = engines(60_000);
    let answer: string | null | undefined;
    void engine.bestMove(search).then((move) => {
      answer = move;
    });
    await vi.waitFor(() => expect(searches(started[0])).toEqual(["go movetime 300"]));
    engine.pause();
    await vi.waitFor(() => expect(started[0]?.stopped).toBe(true));
    await later(50);
    // Nothing answered, and nothing runs while hidden.
    expect(answer).toBeUndefined();
    expect(started).toHaveLength(1);
    engine.resume();
    await vi.waitFor(() => expect(answer).toBe("a2a3"));
    expect(started).toHaveLength(2);
    expect(searches(started[1])).toEqual(["go movetime 300"]);
    // The new engine gets its threads and memory again.
    expect(started[1]?.options.get("Threads")).toBe("1");
    expect(started[1]?.options.get("Hash")).toBe("64");
    await engine.close();
  });

  it("an evaluation the closing engine answered early is not used: it is searched again in full", async () => {
    // As Stockfish does when told to stop: it answers at once with what it has.
    const started: FakeEngineTransport[] = [];
    const engine = new LearnEngine({
      engine: () => ({ id: 7 }),
      createTransport: () => {
        const t = new FakeEngineTransport({ thinkMs: started.length === 0 ? 60_000 : 1 });
        const quit = t.stop.bind(t);
        t.stop = async () => {
          await t.send("stop");
          await later(5);
          await quit();
        };
        started.push(t);
        return t;
      },
      sizes: async () => ({ threads: 1, hashMb: 64 }),
    });
    let evaluated: unknown;
    void engine.evaluate({ startFen: INITIAL_FEN, moves: [], depth: 16 }).then((e) => {
      evaluated = e;
    });
    await vi.waitFor(() => expect(searches(started[0])).toEqual(["go depth 16"]));
    engine.pause();
    await vi.waitFor(() => expect(started[0]?.stopped).toBe(true));
    await later(50);
    expect(started[0]?.sent).toContain("stop"); // it did answer, while closing
    expect(evaluated).toBeUndefined();
    engine.resume();
    await vi.waitFor(() =>
      expect(evaluated).toEqual({ score: { kind: "cp", value: 0 }, best: "a2a3", line: ["a2a3", "a7a5"] }),
    );
    expect(searches(started[1])).toEqual(["go depth 16"]);
    expect(started[1]?.newGames).toBe(1); // from a fresh start
    await engine.close();
  });

  it("a request made while hidden waits until shown", async () => {
    const { engine, started } = engines(1);
    engine.pause();
    let answer: string | null | undefined;
    void engine.bestMove(search).then((move) => {
      answer = move;
    });
    await later(50);
    expect(started).toHaveLength(0);
    expect(answer).toBeUndefined();
    engine.resume();
    await vi.waitFor(() => expect(answer).toBe("a2a3"));
    expect(started).toHaveLength(1);
    await engine.close();
  });

  it("an engine that was running starts again when shown; one never started is not started", async () => {
    const { engine, started } = engines(1);
    engine.pause();
    engine.resume();
    await later(50);
    expect(started).toHaveLength(0);
    expect(await engine.bestMove(search)).toBe("a2a3");
    engine.pause();
    await vi.waitFor(() => expect(started[0]?.stopped).toBe(true));
    // Hidden twice, shown twice: one pause, one start.
    engine.pause();
    engine.resume();
    engine.resume();
    await vi.waitFor(() => expect(started).toHaveLength(2));
    await vi.waitFor(() => expect(started[1]?.sent).toContain("setoption name Hash value 64"));
    await later(50);
    expect(started).toHaveLength(2);
    expect(started[1]?.stopped).toBe(false);
    await engine.close();
    expect(started[1]?.stopped).toBe(true);
  });

  it("closed while hidden: what waits is told the engine was closed, and nothing starts", async () => {
    const { engine, started } = engines(60_000);
    const waiting = engine.bestMove(search);
    await vi.waitFor(() => expect(searches(started[0])).toHaveLength(1));
    engine.pause();
    const asked = engine.evaluate({ startFen: INITIAL_FEN, moves: [], depth: 16 });
    await engine.close();
    const [cut, waited] = await Promise.allSettled([waiting, asked]);
    // The search cut short ended with its engine; the request waiting finds it closed.
    expect(cut.status).toBe("rejected");
    expect(waited).toMatchObject({ status: "rejected", reason: expect.any(EngineUnavailableError) });
    engine.resume();
    await later(50);
    expect(started).toHaveLength(1);
  });

  it("stopped while hidden: the search cut short is not run again, and answers nothing", async () => {
    const { engine, started } = engines(60_000);
    const move = engine.bestMove(search);
    const position = engine.evaluate({ startFen: INITIAL_FEN, moves: ["e2e4"], depth: 16 });
    await vi.waitFor(() => expect(searches(started[0])).toHaveLength(1));
    engine.pause();
    await engine.stop();
    engine.resume();
    expect(await move).toBeNull();
    expect(await position).toEqual({ score: null, best: null, line: [] });
    // The engine is started again (it was running), but searches nothing for them.
    await vi.waitFor(() => expect(started).toHaveLength(2));
    await later(50);
    expect(searches(started[1])).toEqual([]);
    // The next request is answered as usual.
    expect(await engine.bestMove(search)).toBe("a2a3");
    await engine.close();
  });
});

describe("evaluations asked for together", () => {
  // Each evaluation is a fresh start (ucinewgame) and then its search: another's fresh start
  // between them would let the second search keep what the first learnt (a different score).
  const order = (t: FakeEngineTransport | undefined) =>
    (t?.sent ?? []).filter((l) => l === "ucinewgame" || l.startsWith("position ") || l.startsWith("go "));
  const at = (moves: string[]) => ({ startFen: INITIAL_FEN, moves, depth: 16 });

  it("run one after the other, each from its own fresh start", async () => {
    const s = source();
    const engine = new LearnEngine(s);
    const [first, second] = await Promise.all([engine.evaluate(at([])), engine.evaluate(at(["e2e4"]))]);
    expect(order(s.transports[0])).toEqual([
      "ucinewgame",
      "position startpos",
      "go depth 16",
      "ucinewgame",
      "position startpos moves e2e4",
      "go depth 16",
    ]);
    // The test engine's first legal move in UCI order, for each position.
    expect([first.best, second.best]).toEqual(["a2a3", "a7a5"]);
    await engine.close();
  });

  it("waiting when the app is shown again: run in the order asked, each whole", async () => {
    const { engine, started } = engines(60_000);
    const first = engine.evaluate(at([]));
    const second = engine.evaluate(at(["e2e4"]));
    await vi.waitFor(() => expect(searches(started[0])).toEqual(["go depth 16"]));
    // The second waits for the first: nothing of it is sent yet.
    expect(order(started[0])).toEqual(["ucinewgame", "position startpos", "go depth 16"]);
    engine.pause();
    await vi.waitFor(() => expect(started[0]?.stopped).toBe(true));
    const third = engine.evaluate(at(["a2a4", "a7a5"])); // asked while hidden
    engine.resume();
    const answers = await Promise.all([first, second, third]);
    expect(order(started[1])).toEqual([
      "ucinewgame",
      "position startpos",
      "go depth 16",
      "ucinewgame",
      "position startpos moves e2e4",
      "go depth 16",
      "ucinewgame",
      "position startpos moves a2a4 a7a5",
      "go depth 16",
    ]);
    expect(answers.map((a) => a.best)).toEqual(["a2a3", "a7a5", "a1a2"]);
    expect(started).toHaveLength(2);
    await engine.close();
  });

  it("one that fails does not hold up the next", async () => {
    const { engine, started } = engines(60_000);
    const failing = engine.evaluate(at([]));
    const next = engine.evaluate(at(["e2e4"]));
    await vi.waitFor(() => expect(searches(started[0])).toEqual(["go depth 16"]));
    started[0]?.exit(1); // the engine crashes during the first search
    await expect(failing).rejects.toThrow("the engine stopped (exit code 1)");
    expect((await next).best).toBe("a7a5");
    // On a new engine, from its own fresh start.
    expect(order(started[1])).toEqual(["ucinewgame", "position startpos moves e2e4", "go depth 16"]);
    await engine.close();
  });

  it("a stop ends the one searching, and those waiting answer nothing without a search", async () => {
    const t = new FakeEngineTransport({ depthMs: 50 }); // one depth every 50 ms
    const engine = new LearnEngine({
      engine: () => ({ id: 7 }),
      createTransport: () => t,
      sizes: async () => ({ threads: 1, hashMb: 64 }),
    });
    const first = engine.evaluate(at([]));
    const second = engine.evaluate(at(["e2e4"]));
    await vi.waitFor(() => expect(searches(t)).toEqual(["go depth 16"]));
    await engine.stop();
    await first; // answered with what it had (ignored by the caller)
    expect(await second).toEqual({ score: null, best: null, line: [] });
    expect(searches(t)).toEqual(["go depth 16"]);
    // One asked for after the stop is answered as usual.
    expect((await engine.evaluate({ ...at(["e2e4"]), depth: 2 })).best).toBe("a7a5");
    expect(searches(t)).toEqual(["go depth 16", "go depth 2"]);
    await engine.close();
  });
});

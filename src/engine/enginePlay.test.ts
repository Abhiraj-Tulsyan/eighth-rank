import { describe, expect, it } from "vitest";
import { EngineConnection, EngineError, SEARCH_GRACE_MS } from "./engineService";
import { FakeEngineTransport } from "./testing/fakeEngine";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

async function connect(opts: ConstructorParameters<typeof FakeEngineTransport>[0] = {}, timeoutMs?: number) {
  const engine = new FakeEngineTransport(opts);
  const conn = await EngineConnection.connect(engine, timeoutMs === undefined ? {} : { timeoutMs });
  return { engine, conn };
}

describe("playing with an engine", () => {
  it("configures options with setoption and waits until the engine is ready", async () => {
    const { engine, conn } = await connect();
    await conn.configure({ "Skill Level": 3, UCI_LimitStrength: false });
    expect(engine.sent).toContain("setoption name Skill Level value 3");
    expect(engine.sent).toContain("setoption name UCI_LimitStrength value false");
    expect(engine.sent.at(-1)).toBe("isready");
    expect(engine.options.get("Skill Level")).toBe("3");
    expect(engine.errors).toEqual([]);
  });

  it("refuses option names or values with line breaks", async () => {
    const { conn } = await connect();
    await expect(conn.configure({ "Hash\nquit": 1 })).rejects.toThrow(EngineError);
    await expect(conn.configure({ Hash: "1\nquit" })).rejects.toThrow("invalid option");
  });

  it("starts a new game with ucinewgame", async () => {
    const { engine, conn } = await connect();
    await conn.newGame();
    expect(engine.newGames).toBe(1);
  });

  it("asks for a move from the start position and after moves", async () => {
    const { engine, conn } = await connect();
    expect(await conn.bestMove({ startFen: START, moves: [], limits: { depth: 1 } })).toBe("a2a3");
    expect(engine.sent).toContain("position startpos");
    expect(engine.sent).toContain("go depth 1");

    const reply = await conn.bestMove({
      startFen: START,
      moves: ["e2e4"],
      limits: { movetime: 50, nodes: 1000 },
    });
    expect(reply).toBe("a7a5");
    expect(engine.sent).toContain("position startpos moves e2e4");
    expect(engine.sent).toContain("go movetime 50 nodes 1000");
  });

  it("sends a FEN for other start positions", async () => {
    const { engine, conn } = await connect();
    const fen = "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1";
    await conn.bestMove({ startFen: fen, moves: [], limits: { depth: 1 } });
    expect(engine.sent).toContain(`position fen ${fen}`);
    expect(engine.errors).toEqual([]);
  });

  it("returns null when there is no move (the game is over)", async () => {
    const { conn } = await connect();
    const mated = "3R2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 1 1";
    expect(await conn.bestMove({ startFen: mated, moves: [], limits: { depth: 1 } })).toBeNull();
  });

  it("rejects searches without a sensible limit", async () => {
    const { conn } = await connect();
    await expect(conn.bestMove({ startFen: START, moves: [], limits: {} })).rejects.toThrow("needs a limit");
    await expect(conn.bestMove({ startFen: START, moves: [], limits: { movetime: 0 } })).rejects.toThrow(
      "invalid search limit movetime=0",
    );
    await expect(conn.bestMove({ startFen: START, moves: [], limits: { depth: 2.5 } })).rejects.toThrow(
      "invalid search limit",
    );
  });

  it("runs searches one at a time, in order", async () => {
    const { engine, conn } = await connect({ thinkMs: 20 });
    const first = conn.bestMove({ startFen: START, moves: [], limits: { depth: 1 } });
    const second = conn.bestMove({ startFen: START, moves: ["e2e4"], limits: { depth: 1 } });
    expect(await Promise.all([first, second])).toEqual(["a2a3", "a7a5"]);
    const positions = engine.sent.filter((l) => l.startsWith("position") || l.startsWith("go"));
    expect(positions).toEqual([
      "position startpos",
      "go depth 1",
      "position startpos moves e2e4",
      "go depth 1",
    ]);
  });

  it("stop() ends a long search early with the engine's move", async () => {
    const { engine, conn } = await connect({ thinkMs: 60_000 });
    const search = conn.bestMove({ startFen: START, moves: [], limits: { movetime: 60_000 } });
    await new Promise((r) => setTimeout(r, 20));
    expect(conn.searching).toBe(true);
    await conn.stop();
    expect(await search).toBe("a2a3");
    expect(conn.searching).toBe(false);
    expect(engine.sent).toContain("stop");
  });

  it("stop() while the search's position is still on its way stops it as soon as it starts (a slow engine or computer)", async () => {
    // The position takes its time to reach the engine (a slow Windows runner
    // starting the process): stop() comes after the search began and before its `go`.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const engine = new FakeEngineTransport({ thinkMs: 60_000 });
    const send = engine.send.bind(engine);
    engine.send = async (line: string) => {
      if (line.startsWith("position")) await gate;
      return send(line);
    };
    const conn = await EngineConnection.connect(engine);
    const search = conn.bestMove({ startFen: START, moves: [], limits: { movetime: 60_000 } });
    await new Promise((r) => setTimeout(r, 10));
    expect(conn.searching).toBe(false);
    await conn.stop();
    release();
    const started = Date.now();
    expect(await search).toBe("a2a3");
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(engine.sent.slice(-2)).toEqual(["go movetime 60000", "stop"]);
    // The next search is not stopped by it: it runs until it is stopped itself.
    const next = conn.bestMove({ startFen: START, moves: [], limits: { movetime: 60_000 } });
    await new Promise((r) => setTimeout(r, 50));
    expect(conn.searching).toBe(true);
    expect(engine.sent.slice(-2)).toEqual(["position startpos", "go movetime 60000"]);
    await conn.stop();
    expect(await next).toBe("a2a3");
  });

  it("stop() does nothing when no search is running", async () => {
    const { engine, conn } = await connect();
    await conn.stop();
    expect(engine.sent).not.toContain("stop");
  });

  it("fails the search if the engine crashes during it", async () => {
    const { engine, conn } = await connect({ thinkMs: 60_000 });
    const search = conn.bestMove({ startFen: START, moves: [], limits: { movetime: 60_000 } });
    await new Promise((r) => setTimeout(r, 10));
    engine.exit(139);
    await expect(search).rejects.toThrow("the engine stopped (exit code 139)");
  });

  it("gives up on an engine that never answers a search", async () => {
    const { conn } = await connect({ silentSearch: true });
    await expect(
      conn.bestMove({ startFen: START, moves: [], limits: { depth: 1 }, graceMs: 30 }),
    ).rejects.toThrow("did not answer the search");
    expect(SEARCH_GRACE_MS).toBe(15_000);
  });

  it("gives up on an engine that stops answering isready", async () => {
    const { engine, conn } = await connect({}, 50);
    const original = engine.send.bind(engine);
    engine.send = async (line) => (line === "isready" ? undefined : original(line));
    await expect(conn.newGame()).rejects.toThrow("stopped responding");
  });

  it("refuses to work after close", async () => {
    const { conn } = await connect();
    await conn.close();
    await expect(conn.newGame()).rejects.toThrow("closed");
    await expect(conn.configure({ Hash: 1 })).rejects.toThrow("closed");
    await expect(conn.bestMove({ startFen: START, moves: [], limits: { depth: 1 } })).rejects.toThrow(
      "closed",
    );
    await conn.stop(); // harmless
  });
});

describe("stop() before a search starts", () => {
  it("cancels queued searches (they resolve with null) and later searches run normally", async () => {
    const { engine, conn } = await connect({ thinkMs: 30 });
    const running = conn.bestMove({ startFen: START, moves: [], limits: { depth: 1 } });
    const queued = conn.bestMove({ startFen: START, moves: ["e2e4"], limits: { depth: 1 } });
    await new Promise((r) => setTimeout(r, 5));
    await conn.stop();
    expect(await running).toBe("a2a3"); // the running one answers early
    expect(await queued).toBeNull(); // the queued one never starts
    expect(engine.sent.filter((l) => l.startsWith("go"))).toHaveLength(1);
    expect(await conn.bestMove({ startFen: START, moves: ["e2e4"], limits: { depth: 1 } })).toBe("a7a5");
  });
});

describe("stop() with several queued searches", () => {
  it("cancels all of them", async () => {
    const { engine, conn } = await connect({ thinkMs: 30 });
    const running = conn.bestMove({ startFen: START, moves: [], limits: { depth: 1 } });
    const q1 = conn.bestMove({ startFen: START, moves: ["e2e4"], limits: { depth: 1 } });
    const q2 = conn.bestMove({ startFen: START, moves: ["d2d4"], limits: { depth: 1 } });
    await new Promise((r) => setTimeout(r, 5));
    await conn.stop();
    expect(await Promise.all([running, q1, q2])).toEqual(["a2a3", null, null]);
    expect(engine.sent.filter((l) => l.startsWith("go"))).toHaveLength(1);
  });
});

describe("analysis", () => {
  it("reports one scored line per MultiPV line, then the best move", async () => {
    const { engine, conn } = await connect();
    await conn.configure({ MultiPV: 3 });
    const infos: import("./uciInfo").InfoLine[] = [];
    const best = await conn.analyse({ startFen: START, moves: ["e2e4"], depth: 12 }, (info) =>
      infos.push(info),
    );
    expect(engine.sent).toContain("position startpos moves e2e4");
    expect(engine.sent).toContain("go depth 12");
    expect(best).toBe("a7a5");
    expect(infos.map((i) => [i.multipv, i.depth, i.pv[0]])).toEqual([
      [1, 12, "a7a5"],
      [2, 12, "a7a6"],
      [3, 12, "b7b5"],
    ]);
  });

  it("can be stopped early, and a later analysis does not feed the old listener", async () => {
    const { conn } = await connect({ thinkMs: 200 });
    const first: number[] = [];
    const analysis = conn.analyse({ startFen: START, moves: [], depth: 30 }, (info) =>
      first.push(info.depth),
    );
    await new Promise((r) => setTimeout(r, 20));
    await conn.stop(); // the engine answers at once with what it has
    expect(await analysis).toBe("a2a3");
    expect(first).toEqual([30]);

    const second: number[] = [];
    expect(
      await conn.analyse({ startFen: START, moves: [], depth: 7 }, (info) => second.push(info.depth)),
    ).toBe("a2a3");
    expect(second).toEqual([7]);
    expect(first).toEqual([30]);
  });

  it("refuses a depth that is not a positive whole number", async () => {
    const { conn } = await connect();
    await expect(conn.analyse({ startFen: START, moves: [], depth: 0 }, () => undefined)).rejects.toThrow(
      "invalid analysis depth 0",
    );
    await expect(conn.analyse({ startFen: START, moves: [], depth: 2.5 }, () => undefined)).rejects.toThrow(
      EngineError,
    );
  });

  it("ignores info lines that carry no scored line", async () => {
    const { engine, conn } = await connect();
    const seen: unknown[] = [];
    const analysis = conn.analyse(
      { startFen: "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", moves: [], depth: 5 },
      (info) => seen.push(info),
    );
    expect(await analysis).toBeNull(); // stalemate: "info depth 0 score mate 0", "bestmove (none)"
    expect(seen).toEqual([]);
    expect(engine.errors).toEqual([]);
  });
});

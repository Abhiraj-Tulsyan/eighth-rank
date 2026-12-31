import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineSizes } from "@/engine/resources";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import type { EngineTransport, TransportHandlers } from "@/engine/transport";
import { currentFen, INITIAL_FEN, newGame, numberLine, playUci } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { DEFAULT_SETTINGS, type Settings, useSettingsStore } from "@/features/settings/settingsStore";
import { mockCommands } from "@/lib/bindings";
import {
  addAnalysisViewer,
  analysisEngine,
  HINT_MIN_DEPTH,
  hintReady,
  lineToSan,
  positionEval,
  startAnalysis,
  useAnalysisStore,
} from "./analysis";
import { JUDGE_DEPTH, moveKey, positionKey } from "./moveQuality";

const analysis = () => useAnalysisStore.getState();
const game = () => useGameStore.getState();

let stop: (() => void) | null = null;
let leave: (() => void) | null = null;
let transports: FakeEngineTransport[] = [];
/** The engine each process was started for. */
let engineIds: number[] = [];

function settings(changes: Partial<Settings>) {
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, ...changes } });
}

/** Starts the analysis service with fake engines (one new process per start). */
type TestEngine = { id: number; name?: string };

function start(
  opts: {
    engine?: TestEngine | null;
    transport?: (engineId: number) => EngineTransport;
    sizes?: EngineSizes;
  } = {},
) {
  const listeners = new Set<() => void>();
  let engine = opts.engine === undefined ? { id: 1 } : opts.engine;
  stop = startAnalysis({
    engine: () => engine,
    createTransport: (engineId) => {
      engineIds.push(engineId);
      if (opts.transport) return opts.transport(engineId);
      const t = new FakeEngineTransport({ thinkMs: 5 });
      transports.push(t);
      return t;
    },
    subscribeEngine: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    ...(opts.sizes === undefined ? {} : { sizes: async () => opts.sizes as EngineSizes }),
  });
  return {
    setEngine(next: TestEngine | null) {
      engine = next;
      for (const l of listeners) l();
    },
  };
}

beforeEach(() => {
  transports = [];
  engineIds = [];
  settings({});
  useAnalysisStore.setState({
    status: "off",
    error: null,
    fen: null,
    lines: [],
    finished: false,
    reached: false,
    hintStep: 0,
    evals: {},
    judgements: {},
    board: null,
  });
  game().startGame({ color: "white", level: 3 });
});

afterEach(() => {
  leave?.();
  leave = null;
  stop?.();
  stop = null;
});

describe("when the analysis runs", () => {
  it("preserves Play lines when a previous Analysis screen finishes starting late", async () => {
    const slow = new FakeEngineTransport({ name: "Old engine" });
    const connect = slow.start.bind(slow);
    let resume!: () => void;
    const ready = new Promise<void>((resolve) => {
      resume = resolve;
    });
    slow.start = async (handlers) => {
      await ready;
      await connect(handlers);
    };
    leave = addAnalysisViewer();
    start({ transport: () => slow });
    expect(analysis().status).toBe("starting");
    stop?.();
    start({ engine: { id: 1, name: "Play engine" } });
    try {
      await vi.waitFor(() => expect(analysis().finished).toBe(true));
    } finally {
      resume();
    }
    await vi.waitFor(() => expect(slow.stopped).toBe(true));
    expect(analysis().status).toBe("running");
    expect(analysis().engineName).toBe("Play engine");
    expect(analysis().lines[0]?.pv[0]).toBe("a2a3");
  });

  it("does nothing until a Play page is open", async () => {
    start();
    await new Promise((r) => setTimeout(r, 20));
    expect(transports).toHaveLength(0);
    expect(analysis().status).toBe("off");
  });

  it("analyses the live position of a game, with the eval bar on (the default)", async () => {
    start();
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    expect(analysis().status).toBe("running");
    expect(analysis().fen).toBe(currentFen(game().game));
    expect(analysis().lines[0]?.pv[0]).toBe("a2a3");
    expect(transports[0]?.sent).toContain(`go depth ${DEFAULT_SETTINGS.analysisDepth}`);
  });

  it("never runs on the free board", async () => {
    game().newBoard();
    start();
    leave = addAnalysisViewer();
    await new Promise((r) => setTimeout(r, 20));
    expect(transports).toHaveLength(0);
  });

  it("closes the engine when nothing needs it any more", async () => {
    start();
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    settings({ showEvalBar: false, showEngineLines: false, showMoveFeedback: false });
    await vi.waitFor(() => expect(analysis().status).toBe("off"));
    expect(transports[0]?.stopped).toBe(true);
    expect(analysis().lines).toEqual([]);
  });

  it("stops when the Play page closes", async () => {
    start();
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    leave();
    leave = null;
    await vi.waitFor(() => expect(transports[0]?.stopped).toBe(true));
  });

  it("waits for the app to know which engine to use", async () => {
    const service = start({ engine: null });
    leave = addAnalysisViewer();
    await new Promise((r) => setTimeout(r, 20));
    expect(transports).toHaveLength(0);
    service.setEngine({ id: 1 });
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
  });
});

describe("what it searches", () => {
  it("clears the previous view before a teaching search can inherit its finished score", async () => {
    settings({ analysisDepth: 6 });
    start();
    const fen = newGame().startFen;
    const board = { startFen: fen, moves: [], fen };
    useAnalysisStore.setState({ board });
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    expect(analysis().lines[0]?.depth).toBe(6);
    leave();
    useAnalysisStore.setState({ board: { ...board, depth: JUDGE_DEPTH, multiPv: 1 } });
    leave = addAnalysisViewer();
    expect(analysis().finished).toBe(false);
    expect(analysis().lines).toEqual([]);
    await vi.waitFor(() => expect(analysis().lines[0]?.depth).toBe(JUDGE_DEPTH));
  });

  it("never settles a stopped teaching search when the teacher switches to three choices", async () => {
    const fake = new FakeEngineTransport({ silentSearch: true });
    let handlers: TransportHandlers;
    let searches = 0;
    start({
      transport: () => ({
        start(h) {
          handlers = h;
          return fake.start(h);
        },
        async send(command) {
          await fake.send(command);
          if (command.startsWith("go ")) {
            searches++;
            if (searches === 1) handlers.onLine("info depth 11 score cp -400 pv e2e4");
            else {
              handlers.onLine("info depth 14 score cp 42 pv d2d4");
              handlers.onLine("bestmove d2d4");
            }
          } else if (command === "stop" && searches === 1) handlers.onLine("bestmove e2e4");
        },
        stop: () => fake.stop(),
      }),
    });
    const fen = newGame().startFen;
    const board = { startFen: fen, moves: [], fen, depth: JUDGE_DEPTH, multiPv: 1 };
    useAnalysisStore.setState({ board });
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().lines[0]?.depth).toBe(11));
    const settled: number[] = [];
    const unwatch = useAnalysisStore.subscribe((s, prev) => {
      if (s.finished && !prev.finished && s.lines[0]) settled.push(s.lines[0].score.value);
    });
    try {
      useAnalysisStore.setState({ board: { ...board, multiPv: 3 } });
      await vi.waitFor(() => expect(analysis().lines[0]?.depth).toBe(14));
      expect(settled).toEqual([42]);
      expect(analysis().evals).toEqual({});
    } finally {
      unwatch();
    }
  });

  it("can analyse a teaching board at a fixed depth with three choices without changing Analysis settings", async () => {
    settings({ engineLineCount: 2, analysisDepth: 6 });
    start();
    leave = addAnalysisViewer();
    const fen = newGame().startFen;
    const board = { startFen: fen, moves: [], fen };
    useAnalysisStore.setState({ board });
    await vi.waitFor(() => expect(analysis().lines).toHaveLength(2));
    expect(analysis().evals[positionKey(fen)]?.depth).toBe(6);
    useAnalysisStore.setState({ board: { ...board, multiPv: 3, depth: JUDGE_DEPTH } });
    await vi.waitFor(() => expect(analysis().lines).toHaveLength(3));
    expect(analysis().lines[0]?.depth).toBe(JUDGE_DEPTH);
    expect(analysis().evals[positionKey(fen)]?.depth).toBe(6);
    expect(useSettingsStore.getState().settings).toMatchObject({ engineLineCount: 2, analysisDepth: 6 });
    useAnalysisStore.setState({ board });
    await vi.waitFor(() => expect(analysis().lines).toHaveLength(2));
  });
  it("shows as many lines as chosen, to the chosen depth", async () => {
    settings({ showEngineLines: true, engineLineCount: 2, analysisDepth: 9 });
    start({ sizes: { threads: 2, hashMb: 256 } });
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().lines).toHaveLength(2));
    const sent = transports[0]?.sent ?? [];
    expect(sent).toContain("setoption name MultiPV value 2");
    expect(sent).toContain("setoption name Threads value 2");
    expect(sent).toContain("setoption name Hash value 256");
    expect(sent).toContain("go depth 9");
    expect(analysis().lines.map((l) => l.multipv)).toEqual([1, 2]);
  });

  it("starts again on the new position after every move", async () => {
    start();
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    game().tryMove("e2", "e4");
    await vi.waitFor(() => expect(analysis().fen).toBe(currentFen(game().game)));
    await vi.waitFor(() => expect(analysis().lines[0]?.pv[0]).toBe("a7a5"));
    expect(transports).toHaveLength(1); // the same engine process
  });

  it("does not search a finished position", async () => {
    useGameStore.setState({ game: newGame("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1") }); // stalemate
    start();
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    expect(analysis().lines).toEqual([]);
    expect(transports[0]?.sent.some((l) => l.startsWith("go"))).toBe(false);
  });
});

describe("the time limit", () => {
  // Every search ends after the time limit, whatever its depth: a minute on a computer,
  // 20 seconds on a phone (the owner's decision, 2026-12-21). The engines here find one
  // depth every few seconds, as Stockfish does on a hard position or a slow computer.
  /** A computer with 16 threads and 16 GB, and an 8-core phone with 6 GB, as they report them. */
  const COMPUTER = { platform: "desktop", threads: 16, memoryBytes: 16_304_184 * 1024 } as const;
  const PHONE = { platform: "android", threads: 8, memoryBytes: 5_605_152 * 1024 } as const;
  const on = (system: typeof COMPUTER | typeof PHONE) => mockCommands({ systemResources: () => system });
  /** [line, depth, score] of the lines shown. */
  const shown = () => analysis().lines.map((l) => [l.multipv, l.depth, l.score.value]);
  /** One depth every `depthMs`; after a stop it reports the next depth, which it did not finish. */
  const slow = (depthMs: number) =>
    new FakeEngineTransport({ depthMs, scoreAtDepth: (depth, material) => material + depth });
  const count = (t: { sent: string[] }, line: string) => t.sent.filter((l) => l === line).length;
  const goes = (t: { sent: string[] }) => t.sent.filter((l) => l.startsWith("go "));
  const positions = (t: { sent: string[] }) => t.sent.filter((l) => l.startsWith("position "));
  const afterE4 = playUci(newGame(), "e2e4", "fide") ?? newGame();
  // Deeper than the default (15), so that a slow engine is still searching when the time is up.
  beforeEach(() => settings({ analysisDepth: 22 }));
  /** The analysis board after 1.e4, with e4 waiting for its mark (move feedback is on by default). */
  const showE4 = () =>
    useAnalysisStore.setState({
      board: { startFen: INITIAL_FEN, moves: ["e2e4"], fen: currentFen(afterE4), judge: ["e2e4"] },
    });

  it.each([22, 30])(
    "on a computer, a search to depth %i still going after a minute (not 15 s) is stopped: its deepest lines kept, time's up, no final evaluation",
    async (depth) => {
      vi.useFakeTimers();
      on(COMPUTER);
      settings({ analysisDepth: depth, showEngineLines: true, engineLineCount: 2 });
      const engine = slow(4_400); // depth 13 at 57.2 s, depth 14 at 61.6 s
      start({ transport: () => engine });
      leave = addAnalysisViewer();
      await vi.advanceTimersByTimeAsync(15_100); // the old safety stop's 15 s
      expect(count(engine, "stop")).toBe(0);
      expect(analysis()).toMatchObject({ finished: false, timeUp: null });
      await vi.advanceTimersByTimeAsync(60_000 - 15_100 - 100); // 59.9 s
      expect(goes(engine)).toEqual([`go depth ${depth}`]);
      expect(analysis()).toMatchObject({ status: "running", finished: false, timeUp: null });
      // The fake's two lines: a2a3 (material 0) and a2a4 (10 less), plus the depth.
      expect(shown()).toEqual([
        [1, 13, 13],
        [2, 13, 3],
      ]);
      expect(count(engine, "stop")).toBe(0);

      await vi.advanceTimersByTimeAsync(200); // 60.1 s
      expect(count(engine, "stop")).toBe(1);
      expect(analysis()).toMatchObject({
        status: "running",
        finished: true,
        reached: false,
        error: null,
        timeUp: { limitMs: 60_000, depth },
      });
      // What the engine said after the stop (depth 14, which it had not finished) is not shown.
      expect(shown()).toEqual([
        [1, 13, 13],
        [2, 13, 3],
      ]);
      // Move feedback keeps the depth reached, not as a finished search to the chosen depth.
      const here = analysis().evals[positionKey(currentFen(game().game))];
      expect(here).toMatchObject({ depth: 13, best: "a2a3" });
      expect(here?.final).toBeUndefined();

      // The engine rests: no other search, nothing changes.
      await vi.advanceTimersByTimeAsync(120_000);
      expect(goes(engine)).toEqual([`go depth ${depth}`]);
      expect(shown()).toEqual([
        [1, 13, 13],
        [2, 13, 3],
      ]);
      expect(engine.errors).toEqual([]);
    },
  );

  it("on a phone, the limit is 20 s", async () => {
    vi.useFakeTimers();
    on(PHONE);
    settings({ analysisDepth: 15 });
    const engine = slow(1_500); // depth 13 at 19.5 s, depth 14 at 21 s
    start({ transport: () => engine });
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(19_900);
    expect(count(engine, "stop")).toBe(0);
    expect(analysis()).toMatchObject({ finished: false, timeUp: null });
    expect(analysis().lines[0]?.depth).toBe(13);
    await vi.advanceTimersByTimeAsync(200); // 20.1 s
    expect(count(engine, "stop")).toBe(1);
    expect(analysis()).toMatchObject({
      finished: true,
      reached: false,
      timeUp: { limitMs: 20_000, depth: 15 },
    });
    expect(analysis().lines[0]?.depth).toBe(13);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(goes(engine)).toEqual(["go depth 15"]);
  });

  it.each([
    ["computer", COMPUTER],
    ["phone", PHONE],
  ] as const)(
    "on a %s, a search that reaches its depth in time is never stopped and never says time's up",
    async (_, system) => {
      vi.useFakeTimers();
      on(system);
      settings({ analysisDepth: 22 });
      const engine = slow(50); // depth 22 at 1.1 s
      start({ transport: () => engine });
      leave = addAnalysisViewer();
      await vi.advanceTimersByTimeAsync(1_200);
      expect(analysis()).toMatchObject({ finished: true, reached: true, timeUp: null });
      expect(analysis().lines[0]?.depth).toBe(22);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(count(engine, "stop")).toBe(0);
      expect(analysis()).toMatchObject({ finished: true, reached: true, timeUp: null });
      expect(analysis().evals[positionKey(currentFen(game().game))]).toMatchObject({
        depth: 22,
        final: true,
      });
    },
  );

  it("each search gets its own minute: back on a position, its new search is not stopped by the old one's time", async () => {
    vi.useFakeTimers();
    settings({ analysisDepth: 22 });
    const engine = slow(4_400);
    start({ transport: () => engine });
    leave = addAnalysisViewer();
    const start0 = newGame();
    const show = (g: typeof start0) =>
      useAnalysisStore.setState({
        board: { startFen: g.startFen, moves: g.moves.map((m) => m.uci), fen: currentFen(g) },
      });
    show(start0);
    await vi.advanceTimersByTimeAsync(20_000);
    show(afterE4); // the old search is stopped for the new position
    await vi.advanceTimersByTimeAsync(20_000);
    show(start0); // back, 40 s after the first search of this position started
    await vi.advanceTimersByTimeAsync(20_100); // 60.1 s after the first: only 20.1 s for this one
    expect(count(engine, "stop")).toBe(2);
    expect(analysis()).toMatchObject({ fen: currentFen(start0), finished: false, timeUp: null });
    await vi.advanceTimersByTimeAsync(39_800); // 59.9 s for this search
    expect(count(engine, "stop")).toBe(2);
    expect(analysis().finished).toBe(false);
    await vi.advanceTimersByTimeAsync(200); // 60.1 s
    expect(count(engine, "stop")).toBe(3);
    expect(analysis()).toMatchObject({
      fen: currentFen(start0),
      finished: true,
      reached: false,
      timeUp: { limitMs: 60_000, depth: 22 },
    });
    expect(analysis().lines[0]?.depth).toBe(13);
  });

  it("a board of its own (Sessions' depth 14) is stopped the same way", async () => {
    vi.useFakeTimers();
    const engine = slow(8_000); // depth 7 at 56 s
    start({ transport: () => engine });
    leave = addAnalysisViewer();
    const fen = newGame().startFen;
    useAnalysisStore.setState({ board: { startFen: fen, moves: [], fen, depth: JUDGE_DEPTH, multiPv: 3 } });
    await vi.advanceTimersByTimeAsync(60_100);
    expect(engine.sent).toContain(`go depth ${JUDGE_DEPTH}`);
    expect(analysis()).toMatchObject({
      finished: true,
      reached: false,
      timeUp: { limitMs: 60_000, depth: JUDGE_DEPTH },
    });
    expect(analysis().lines.map((l) => l.depth)).toEqual([7, 7, 7]);
    // A board of its own never gives the game's move feedback its evaluations.
    expect(analysis().evals).toEqual({});
  });

  it("a search stopped before its first line has none, and is not taken for an ended game", async () => {
    vi.useFakeTimers();
    const engine = slow(90_000); // depth 1 at 90 s
    start({ transport: () => engine });
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(60_100);
    expect(count(engine, "stop")).toBe(1);
    expect(analysis()).toMatchObject({
      fen: currentFen(game().game),
      finished: true,
      reached: false,
      timeUp: { limitMs: 60_000, depth: 22 },
      lines: [],
    });
  });

  it("a search whose best line reached the chosen depth has reached it, though its second line is one shallower", async () => {
    // Stockfish reports each line as it finishes: when the limit comes, line 1 may be done at
    // depth 13 while line 2 still shows depth 12. Line 1 at depth 13 is a complete search.
    vi.useFakeTimers();
    settings({ analysisDepth: 13, showEngineLines: true, engineLineCount: 2 });
    const fake = new FakeEngineTransport({ silentSearch: true });
    let handlers: TransportHandlers;
    start({
      transport: () => ({
        start(h) {
          handlers = h;
          return fake.start(h);
        },
        async send(command) {
          await fake.send(command);
          if (command.startsWith("go ")) {
            handlers.onLine("info depth 13 multipv 1 score cp 20 pv e2e4");
            handlers.onLine("info depth 12 multipv 2 score cp 10 pv d2d4");
          } else if (command === "stop") {
            handlers.onLine("info depth 14 multipv 1 score cp 99 pv g1f3"); // after the stop: not finished
            handlers.onLine("bestmove e2e4");
          }
        },
        stop: () => fake.stop(),
      }),
    });
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(59_900);
    expect(analysis()).toMatchObject({ finished: false, reached: false });
    await vi.advanceTimersByTimeAsync(200);
    expect(fake.sent.filter((l) => l === "stop")).toHaveLength(1);
    expect(analysis()).toMatchObject({ finished: true, reached: true, timeUp: null });
    expect(shown()).toEqual([
      [1, 13, 20],
      [2, 12, 10],
    ]);
    expect(analysis().evals[positionKey(currentFen(game().game))]).toMatchObject({
      depth: 13,
      best: "e2e4",
      final: true,
    });
  });

  it("a position the time limit ended is not searched again for a mark: no second search, no mark, then the engine rests", async () => {
    vi.useFakeTimers();
    const engine = slow(4_500); // depth 13 at 58.5 s, depth 14 at 63 s
    start({ transport: () => engine });
    leave = addAnalysisViewer();
    showE4();
    await vi.advanceTimersByTimeAsync(60_100);
    expect(analysis()).toMatchObject({
      fen: currentFen(afterE4),
      finished: true,
      reached: false,
      timeUp: { limitMs: 60_000, depth: 22 },
    });
    expect(analysis().lines[0]?.depth).toBe(13);
    await vi.advanceTimersByTimeAsync(120_000);
    // The position after e4 was searched once. The one before it was searched for e4's mark,
    // and that search too was stopped after a minute (depth 13; 14 would come at 63 s).
    expect(positions(engine)).toEqual(["position startpos moves e2e4", "position startpos"]);
    expect(goes(engine)).toEqual(["go depth 22", `go depth ${JUDGE_DEPTH}`]);
    expect(count(engine, "stop")).toBe(2);
    expect(analysis().judgements).toEqual({});
    // Neither evaluation is final, and neither took the depth the engine named after a stop.
    for (const fen of [currentFen(afterE4), INITIAL_FEN]) {
      expect(analysis().evals[positionKey(fen)]).toMatchObject({ depth: 13 });
      expect(analysis().evals[positionKey(fen)]?.final).toBeUndefined();
    }
    // At rest: nothing more is sent, and the lines shown stay.
    const sent = engine.sent.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(engine.sent).toHaveLength(sent);
    expect(analysis()).toMatchObject({ fen: currentFen(afterE4), timeUp: { limitMs: 60_000, depth: 22 } });
  });

  /**
   * An engine for the analysis board after 1.e4: the position after e4 is done at once
   * (depth 22: Black's best is e5, level). The one before it, searched for e4's mark,
   * reaches depth 13 after 1 s, and depth 14 (its depth) after `markMs`, or never. After
   * a stop it says what Stockfish says: the next depth, which it did not finish.
   */
  function markEngine(markMs: number | null) {
    const fake = new FakeEngineTransport({ silentSearch: true });
    let handlers: TransportHandlers;
    let timers: ReturnType<typeof setTimeout>[] = [];
    const say = (...lines: string[]) => {
      for (const line of lines) handlers.onLine(line);
    };
    const transport: EngineTransport = {
      start(h) {
        handlers = h;
        return fake.start(h);
      },
      async send(command) {
        await fake.send(command);
        if (command === "go depth 22") say("info depth 22 score cp -30 pv e7e5", "bestmove e7e5");
        else if (command === `go depth ${JUDGE_DEPTH}`) {
          timers.push(setTimeout(() => say("info depth 13 score cp 30 pv e2e4"), 1_000));
          if (markMs !== null)
            timers.push(setTimeout(() => say("info depth 14 score cp 30 pv e2e4", "bestmove e2e4"), markMs));
        } else if (command === "stop") {
          for (const timer of timers) clearTimeout(timer);
          timers = [];
          say("info depth 14 score cp 30 pv e2e4", "bestmove e2e4");
        }
      },
      stop: () => fake.stop(),
    };
    return { transport, sent: fake.sent };
  }

  it("a search for a mark that finishes in time gives the mark", async () => {
    vi.useFakeTimers();
    const engine = markEngine(30_000);
    start({ transport: () => engine.transport });
    leave = addAnalysisViewer();
    showE4();
    await vi.advanceTimersByTimeAsync(30_100);
    // e4 was the engine's choice at the start, and nothing was lost.
    expect(analysis().judgements).toEqual({ [moveKey(INITIAL_FEN, "e2e4")]: "best" });
    expect(analysis().evals[positionKey(INITIAL_FEN)]).toMatchObject({ depth: JUDGE_DEPTH, final: true });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(count(engine, "stop")).toBe(0);
    expect(goes(engine)).toEqual(["go depth 22", `go depth ${JUDGE_DEPTH}`]);
  });

  it("a search for a mark still going after a minute is stopped: no mark from what the engine says after the stop, and it is not searched again", async () => {
    vi.useFakeTimers();
    const engine = markEngine(null);
    start({ transport: () => engine.transport });
    leave = addAnalysisViewer();
    showE4();
    await vi.advanceTimersByTimeAsync(59_900);
    expect(count(engine, "stop")).toBe(0);
    expect(goes(engine)).toEqual(["go depth 22", `go depth ${JUDGE_DEPTH}`]);
    await vi.advanceTimersByTimeAsync(300);
    expect(count(engine, "stop")).toBe(1);
    // It said "depth 14" after the stop, with depth 13's score: not a search to depth 14.
    expect(analysis().evals[positionKey(INITIAL_FEN)]).toMatchObject({ depth: 13 });
    expect(analysis().evals[positionKey(INITIAL_FEN)]?.final).toBeUndefined();
    expect(analysis().judgements).toEqual({});
    await vi.advanceTimersByTimeAsync(120_000);
    expect(goes(engine)).toEqual(["go depth 22", `go depth ${JUDGE_DEPTH}`]);
    expect(analysis().judgements).toEqual({});
    // The shown position's lines stay.
    expect(analysis()).toMatchObject({
      fen: currentFen(afterE4),
      finished: true,
      reached: true,
      timeUp: null,
    });
  });

  /** An engine that never answers "stop": it goes on searching. */
  class DeafToStop extends FakeEngineTransport {
    override async send(line: string) {
      if (line === "stop") this.sent.push(line);
      else await super.send(line);
    }
  }

  it("an engine that ignores the stop at the time limit is closed 5 s later, its lines kept; the next position gets a new engine", async () => {
    vi.useFakeTimers();
    const engines: FakeEngineTransport[] = [];
    start({
      transport: () => {
        const t = engines.length === 0 ? new DeafToStop({ depthMs: 4_400 }) : slow(50);
        engines.push(t);
        return t;
      },
    });
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(64_900); // stopped at 60 s; 4.9 s later
    const [deaf] = engines;
    expect(count(deaf ?? { sent: [] }, "stop")).toBe(1);
    expect(deaf?.stopped).toBe(false);
    // Still waiting for its answer; what it said after the stop (depth 14 at 61.6 s) is not shown.
    expect(analysis()).toMatchObject({ finished: false, timeUp: null });
    expect(analysis().lines[0]?.depth).toBe(13);
    await vi.advanceTimersByTimeAsync(200); // 65.1 s
    expect(deaf?.stopped).toBe(true);
    expect(analysis()).toMatchObject({
      status: "running",
      error: null,
      finished: true,
      timeUp: { limitMs: 60_000, depth: 22 },
    });
    expect(analysis().lines[0]?.depth).toBe(13);
    // Nothing needs an engine until the position changes.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(engines).toHaveLength(1);
    game().tryMove("e2", "e4");
    await vi.advanceTimersByTimeAsync(1_200);
    expect(engines).toHaveLength(2);
    expect(positions(engines[1] ?? { sent: [] })).toEqual(["position startpos moves e2e4"]);
    expect(analysis()).toMatchObject({
      status: "running",
      fen: currentFen(game().game),
      finished: true,
      reached: true,
      timeUp: null,
    });
  });

  it("an engine whose process is gone unnoticed (it can be neither stopped nor closed) does not hold up the analysis", async () => {
    vi.useFakeTimers();
    /** "stop" cannot be sent to it, and closing it fails. */
    class Gone extends FakeEngineTransport {
      override async send(line: string) {
        if (line === "stop") throw new Error("the engine is not running");
        await super.send(line);
      }
      override async stop() {
        this.stopped = true;
        throw new Error("the engine is not running");
      }
    }
    const engines: FakeEngineTransport[] = [];
    start({
      transport: () => {
        const t = engines.length === 0 ? new Gone({ depthMs: 4_400 }) : slow(50);
        engines.push(t);
        return t;
      },
    });
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(65_100); // its stop failed at 60 s; closed 5 s later
    expect(engines[0]?.stopped).toBe(true);
    expect(analysis()).toMatchObject({
      status: "running",
      error: null,
      finished: true,
      timeUp: { limitMs: 60_000, depth: 22 },
    });
    expect(analysis().lines[0]?.depth).toBe(13);
    game().tryMove("e2", "e4");
    await vi.advanceTimersByTimeAsync(1_200);
    expect(engines).toHaveLength(2);
    expect(analysis()).toMatchObject({
      status: "running",
      error: null,
      fen: currentFen(game().game),
      finished: true,
      reached: true,
    });
  });

  it("an engine closed for ignoring the stop is replaced for the marks still to search", async () => {
    vi.useFakeTimers();
    const engines: FakeEngineTransport[] = [];
    start({
      transport: () => {
        const t = engines.length === 0 ? new DeafToStop({ depthMs: 4_400 }) : slow(50);
        engines.push(t);
        return t;
      },
    });
    leave = addAnalysisViewer();
    showE4();
    await vi.advanceTimersByTimeAsync(65_100); // stopped at 60 s, closed 5 s later
    expect(engines[0]?.stopped).toBe(true);
    // A new engine searches the position before e4 for e4's mark; the lines shown stay.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(engines).toHaveLength(2);
    expect(positions(engines[1] ?? { sent: [] })).toEqual(["position startpos"]);
    expect(goes(engines[1] ?? { sent: [] })).toEqual([`go depth ${JUDGE_DEPTH}`]);
    expect(analysis()).toMatchObject({
      status: "running",
      error: null,
      fen: currentFen(afterE4),
      finished: true,
      timeUp: { limitMs: 60_000, depth: 22 },
    });
    expect(analysis().lines[0]?.depth).toBe(13);
    expect(analysis().evals[positionKey(INITIAL_FEN)]).toMatchObject({ depth: JUDGE_DEPTH, final: true });
  });

  it("an engine that ignores the stop when the position changes is closed 5 s later; the new position gets a new engine", async () => {
    vi.useFakeTimers();
    const engines: FakeEngineTransport[] = [];
    start({
      transport: () => {
        const t = engines.length === 0 ? new DeafToStop({ depthMs: 1_000 }) : slow(50);
        engines.push(t);
        return t;
      },
    });
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(10_000);
    game().tryMove("e2", "e4");
    await vi.advanceTimersByTimeAsync(4_900);
    const [deaf] = engines;
    expect(count(deaf ?? { sent: [] }, "stop")).toBe(1);
    expect(deaf?.stopped).toBe(false);
    expect(engines).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200); // 5.1 s after the stop
    expect(deaf?.stopped).toBe(true);
    expect(goes(deaf ?? { sent: [] })).toEqual(["go depth 22"]);
    await vi.advanceTimersByTimeAsync(1_200);
    expect(engines).toHaveLength(2);
    expect(positions(engines[1] ?? { sent: [] })).toEqual(["position startpos moves e2e4"]);
    expect(analysis()).toMatchObject({
      status: "running",
      error: null,
      fen: currentFen(game().game),
      finished: true,
      reached: true,
    });
    expect(analysis().lines[0]?.pv[0]).toBe("a7a5");
  });

  /** Writing "stop" to it never completes (a stuck pipe). */
  class StuckStop extends FakeEngineTransport {
    override async send(line: string) {
      if (line !== "stop") return super.send(line);
      this.sent.push(line);
      return new Promise<void>(() => undefined);
    }
  }

  it("a stop whose writing never completes holds nothing up: the engine is closed 5 s later; the new position gets a new engine", async () => {
    vi.useFakeTimers();
    const engines: FakeEngineTransport[] = [];
    start({
      transport: () => {
        const t = engines.length === 0 ? new StuckStop({ depthMs: 1_000 }) : slow(50);
        engines.push(t);
        return t;
      },
    });
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(10_000);
    game().tryMove("e2", "e4");
    await vi.advanceTimersByTimeAsync(4_900);
    const [stuck] = engines;
    expect(count(stuck ?? { sent: [] }, "stop")).toBe(1);
    expect(stuck?.stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(200); // 5.1 s after the stop
    expect(stuck?.stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(1_200);
    expect(engines).toHaveLength(2);
    expect(positions(engines[1] ?? { sent: [] })).toEqual(["position startpos moves e2e4"]);
    expect(analysis()).toMatchObject({
      status: "running",
      error: null,
      fen: currentFen(game().game),
      finished: true,
      reached: true,
    });
  });

  it("a stop whose writing never completes, as its search reaches its depth anyway, holds nothing up either: the engine is closed 5 s later", async () => {
    vi.useFakeTimers();
    const engines: FakeEngineTransport[] = [];
    start({
      transport: () => {
        const t = engines.length === 0 ? new StuckStop({ depthMs: 50 }) : slow(50);
        engines.push(t);
        return t;
      },
    });
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(1_000);
    game().tryMove("e2", "e4"); // its search answers at 1.1 s (depth 22), its stop never gets there
    await vi.advanceTimersByTimeAsync(4_900);
    const [stuck] = engines;
    expect(count(stuck ?? { sent: [] }, "stop")).toBe(1);
    expect(stuck?.stopped).toBe(false);
    expect(positions(stuck ?? { sent: [] })).toEqual(["position startpos"]);
    await vi.advanceTimersByTimeAsync(200); // 5.1 s after the stop
    expect(stuck?.stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(1_200);
    expect(engines).toHaveLength(2);
    expect(positions(engines[1] ?? { sent: [] })).toEqual(["position startpos moves e2e4"]);
    expect(analysis()).toMatchObject({
      status: "running",
      error: null,
      fen: currentFen(game().game),
      finished: true,
      reached: true,
    });
  });

  /**
   * Writing "stop" completes only 10 ms after the search has answered on its own: each
   * line is written to the engine apart, and a later one can get there first.
   */
  class LateStop extends FakeEngineTransport {
    #held: (() => void)[] = [];
    override start(handlers: TransportHandlers) {
      return super.start({
        ...handlers,
        onLine: (line) => {
          handlers.onLine(line);
          if (line.startsWith("bestmove ")) for (const write of this.#held.splice(0)) setTimeout(write, 10);
        },
      });
    }
    override async send(line: string) {
      if (line === "stop") await new Promise<void>((write) => this.#held.push(write));
      return super.send(line);
    }
  }

  it("a stop that reaches the engine after its search has answered on its own cannot end the next search: the next position is sent after it", async () => {
    vi.useFakeTimers();
    const engine = new LateStop({ depthMs: 50 }); // depth 22 at 1.1 s
    start({ transport: () => engine });
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(1_000);
    game().tryMove("e2", "e4"); // its stop comes in after depth 22 and the answer
    await vi.advanceTimersByTimeAsync(2_000);
    expect(engine.sent.filter((l) => /^(position|go|stop)/.test(l))).toEqual([
      "position startpos",
      "go depth 22",
      "stop",
      "position startpos moves e2e4",
      "go depth 22",
    ]);
    expect(analysis()).toMatchObject({
      status: "running",
      fen: currentFen(game().game),
      finished: true,
      reached: true,
      timeUp: null,
    });
    expect(analysis().lines[0]?.depth).toBe(22);
    // It took the stop: it is not closed when the 5 s of grace would have ended.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(engine.stopped).toBe(false);
  });

  it("the time limit's stop of a search for a mark that reaches its depth as the limit comes cannot end the next mark's search", async () => {
    vi.useFakeTimers();
    on(COMPUTER);
    settings({ analysisDepth: 12 });
    const pace = { depthMs: 50 };
    /** The starting position (searched for e4's mark) gets a depth every 5 s: depth 12 at the limit's 60 s. */
    class SlowStart extends LateStop {
      override async send(line: string) {
        if (line.startsWith("position ")) pace.depthMs = line === "position startpos" ? 5_000 : 50;
        return super.send(line);
      }
    }
    const engine = new SlowStart(pace);
    start({ transport: () => engine });
    leave = addAnalysisViewer();
    // 1.e4 shown on the line 1.e4 e5: then the positions for e4's mark and e5's.
    useAnalysisStore.setState({
      board: { startFen: INITIAL_FEN, moves: ["e2e4"], fen: currentFen(afterE4), judge: ["e2e4", "e7e5"] },
    });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(engine.sent.filter((l) => /^(position|go|stop)/.test(l))).toEqual([
      "position startpos moves e2e4",
      "go depth 12",
      "position startpos",
      "go depth 12",
      "stop",
      "position startpos moves e2e4 e7e5",
      "go depth 12",
    ]);
    expect(analysis().evals[positionKey(currentFen(afterE5))]).toMatchObject({ depth: 12, final: true });
    expect(analysis().judgements).toHaveProperty([moveKey(currentFen(afterE4), "e7e5")]);
  });

  it.each([
    ["between the time limit and the search's own answer", false],
    ["just after the search's own answer", true],
  ] as const)(
    "a new game %s, the time limit's stop still on its way: it cannot end the new game's search, and 1.e4 gets its mark",
    async (_when, answered) => {
      vi.useFakeTimers();
      on(COMPUTER);
      settings({ analysisDepth: 12 });
      const pace = { depthMs: 5_100 };
      const engine = new LateStop(pace);
      start({ transport: () => engine });
      leave = addAnalysisViewer();
      await vi.advanceTimersByTimeAsync(60_500); // stopped at 60 s; it answers at depth 12, at 61.2 s
      expect(analysis().finished).toBe(false);
      if (answered) {
        while (!analysis().finished) await vi.advanceTimersByTimeAsync(1);
        expect(analysis().timeUp).toEqual({ limitMs: 60_000, depth: 12 });
      }
      pace.depthMs = 50;
      game().startGame({ color: "white", level: 5 }); // the same position
      await vi.advanceTimersByTimeAsync(2_000);
      expect(engine.sent.filter((l) => /^(position|go|stop)/.test(l))).toEqual([
        "position startpos",
        "go depth 12",
        "stop",
        "position startpos",
        "go depth 12",
      ]);
      expect(analysis()).toMatchObject({ fen: INITIAL_FEN, finished: true, reached: true, timeUp: null });
      expect(analysis().evals[positionKey(INITIAL_FEN)]).toMatchObject({ depth: 12, final: true });
      game().tryMove("e2", "e4");
      await vi.advanceTimersByTimeAsync(2_000);
      expect(analysis().judgements).toHaveProperty([moveKey(INITIAL_FEN, "e2e4")]);
    },
  );

  it("a new game just after its search answered on its own as the time limit stopped it, the stop's writing never completing: the engine is closed 5 s later, and a new one searches the new game", async () => {
    vi.useFakeTimers();
    on(COMPUTER);
    settings({ analysisDepth: 12 });
    const engines: FakeEngineTransport[] = [];
    start({
      transport: () => {
        const t = engines.length === 0 ? new StuckStop({ depthMs: 5_100 }) : slow(50);
        engines.push(t);
        return t;
      },
    });
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(60_500); // stopped at 60 s; it answers at depth 12, at 61.2 s
    while (!analysis().finished) await vi.advanceTimersByTimeAsync(1);
    game().startGame({ color: "white", level: 5 }); // the same position
    await vi.advanceTimersByTimeAsync(3_000);
    expect(engines).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_000); // closed at 65 s
    expect(engines[0]?.stopped).toBe(true);
    expect(goes(engines[0] ?? { sent: [] })).toEqual(["go depth 12"]);
    expect(engines).toHaveLength(2);
    expect(positions(engines[1] ?? { sent: [] })).toEqual(["position startpos"]);
    expect(analysis()).toMatchObject({
      status: "running",
      error: null,
      fen: INITIAL_FEN,
      finished: true,
      reached: true,
      timeUp: null,
    });
  });

  it("another engine chosen after one was closed for ignoring the stop starts, on the same position", async () => {
    vi.useFakeTimers();
    const engines: FakeEngineTransport[] = [];
    const service = start({
      engine: { id: 1, name: "Deaf engine" },
      transport: () => {
        const t = engines.length === 0 ? new DeafToStop({ depthMs: 4_400 }) : slow(50);
        engines.push(t);
        return t;
      },
    });
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(65_100); // stopped at 60 s, closed 5 s later
    expect(engines[0]?.stopped).toBe(true);
    expect(analysis()).toMatchObject({ finished: true, engineName: "Deaf engine" });
    service.setEngine({ id: 2, name: "Second engine" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(engineIds).toEqual([1, 2]);
    expect(positions(engines[1] ?? { sent: [] })).toEqual(["position startpos"]);
    expect(analysis()).toMatchObject({
      status: "running",
      error: null,
      engineName: "Second engine",
      fen: INITIAL_FEN,
      finished: true,
      reached: true,
      timeUp: null,
    });
  });

  it("stopping the analysis closes its engine at once, even one whose ignored stop it is still waiting for", async () => {
    vi.useFakeTimers();
    const engines: FakeEngineTransport[] = [];
    start({
      transport: () => {
        const t = new DeafToStop({ depthMs: 1_000 });
        engines.push(t);
        return t;
      },
    });
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(3_000);
    game().tryMove("e2", "e4"); // its stop is ignored: 5 s of grace begin
    await vi.advanceTimersByTimeAsync(100);
    expect(engines[0]?.stopped).toBe(false);
    stop?.();
    stop = null;
    await vi.advanceTimersByTimeAsync(10);
    expect(engines[0]?.stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(engines).toHaveLength(1); // and none starts after it
  });

  it("a new game does not keep the last one's time's up: its first position is searched again", async () => {
    vi.useFakeTimers();
    on(COMPUTER);
    const engine = slow(4_400);
    start({ transport: () => engine });
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(60_100);
    expect(analysis()).toMatchObject({ finished: true, timeUp: { limitMs: 60_000, depth: 22 } });
    // A new game as White again, on the same position.
    game().startGame({ color: "white", level: 5 });
    await vi.advanceTimersByTimeAsync(100);
    expect(goes(engine)).toEqual(["go depth 22", "go depth 22"]);
    expect(analysis()).toMatchObject({
      status: "running",
      fen: INITIAL_FEN,
      lines: [],
      finished: false,
      reached: false,
      timeUp: null,
    });
  });

  it("a new game just before the time limit gets its own minute, not the rest of the last game's", async () => {
    vi.useFakeTimers();
    on(COMPUTER);
    const engine = slow(4_400);
    start({ transport: () => engine });
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(59_900);
    expect(shown()).toEqual([[1, 13, 13]]);
    // A new game as White again, on the same position.
    game().startGame({ color: "white", level: 5 });
    await vi.advanceTimersByTimeAsync(59_000); // 58.9 s into the new game
    expect(goes(engine)).toEqual(["go depth 22", "go depth 22"]);
    expect(analysis()).toMatchObject({ status: "running", finished: false, timeUp: null });
    expect(shown()).toEqual([[1, 13, 13]]);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(analysis()).toMatchObject({ finished: true, timeUp: { limitMs: 60_000, depth: 22 } });
  });

  it("a new game while the engine ignores the time limit's stop: a new engine searches its first position again, with no time's up, and 1.e4 gets its mark", async () => {
    vi.useFakeTimers();
    const engines: FakeEngineTransport[] = [];
    start({
      transport: () => {
        const t = engines.length === 0 ? new DeafToStop({ depthMs: 4_400 }) : slow(50);
        engines.push(t);
        return t;
      },
    });
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(61_000); // stopped at 60 s: it goes on searching
    game().startGame({ color: "white", level: 5 }); // the same position
    await vi.advanceTimersByTimeAsync(10_000); // its engine closed at 65 s
    expect(engines).toHaveLength(2);
    expect(goes(engines[0] ?? { sent: [] })).toEqual(["go depth 22"]);
    expect(positions(engines[1] ?? { sent: [] })).toEqual(["position startpos"]);
    expect(analysis()).toMatchObject({
      status: "running",
      error: null,
      fen: INITIAL_FEN,
      finished: true,
      reached: true,
      timeUp: null,
    });
    game().tryMove("e2", "e4");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(analysis().judgements).toHaveProperty([moveKey(INITIAL_FEN, "e2e4")]);
  });

  it("a board with its own depth (Sessions) keeps its time's up when a Play game starts while the engine ignores the stop", async () => {
    vi.useFakeTimers();
    const engines: FakeEngineTransport[] = [];
    start({
      transport: () => {
        const t = engines.length === 0 ? new DeafToStop({ depthMs: 4_400 }) : slow(50);
        engines.push(t);
        return t;
      },
    });
    leave = addAnalysisViewer();
    useAnalysisStore.setState({
      board: { startFen: INITIAL_FEN, moves: [], fen: INITIAL_FEN, depth: JUDGE_DEPTH, multiPv: 3 },
    });
    await vi.advanceTimersByTimeAsync(61_000); // depth 13 at 57.2 s, stopped at 60 s
    game().startGame({ color: "white", level: 5 }); // it answers (depth 14 at 61.6 s)
    await vi.advanceTimersByTimeAsync(10_000);
    expect(engines).toHaveLength(1);
    expect(goes(engines[0] ?? { sent: [] })).toEqual([`go depth ${JUDGE_DEPTH}`]);
    expect(analysis()).toMatchObject({
      fen: INITIAL_FEN,
      finished: true,
      reached: false,
      timeUp: { limitMs: 60_000, depth: JUDGE_DEPTH },
    });
  });

  const afterE5 = playUci(afterE4, "e7e5", "fide") ?? afterE4;
  const afterD4 = playUci(newGame(), "d2d4", "fide") ?? newGame();

  it("a board with its own depth (Sessions) that the time limit ended still leaves its position to the Analysis board's marks", async () => {
    vi.useFakeTimers();
    const pace = { depthMs: 4_500, scoreAtDepth: (depth: number, material: number) => material + depth };
    const engine = new FakeEngineTransport(pace); // depth 13 at 58.5 s
    start({ transport: () => engine });
    leave = addAnalysisViewer();
    // Sessions shows the position after 1.e4 at its own depth, and the time limit ends it.
    useAnalysisStore.setState({
      board: {
        startFen: INITIAL_FEN,
        moves: ["e2e4"],
        fen: currentFen(afterE4),
        depth: JUDGE_DEPTH,
        multiPv: 3,
      },
    });
    await vi.advanceTimersByTimeAsync(60_100);
    expect(analysis()).toMatchObject({
      finished: true,
      reached: false,
      timeUp: { limitMs: 60_000, depth: JUDGE_DEPTH },
    });
    // Then the Analysis board shows 1.e4 e5, with the engine quick now (a depth every 50 ms).
    pace.depthMs = 50;
    useAnalysisStore.setState({
      board: {
        startFen: INITIAL_FEN,
        moves: ["e2e4", "e7e5"],
        fen: currentFen(afterE5),
        judge: ["e2e4", "e7e5"],
      },
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(positions(engine)).toEqual([
      "position startpos moves e2e4", // Sessions
      "position startpos moves e2e4 e7e5", // shown
      "position startpos moves e2e4", // for e5's mark (and e4's)
      "position startpos", // for e4's mark
    ]);
    expect(Object.keys(analysis().judgements).sort()).toEqual(
      [moveKey(INITIAL_FEN, "e2e4"), moveKey(currentFen(afterE4), "e7e5")].sort(),
    );
  });

  /** Never answers "stop", and never ends a search of `position` (the others end at once). */
  class StuckOn extends DeafToStop {
    #at = "";
    constructor(readonly position: string) {
      super({ thinkMs: 5 });
    }
    override async send(line: string) {
      if (line.startsWith("position ")) this.#at = line;
      if (line.startsWith("go ") && this.#at === this.position) this.sent.push(line);
      else await super.send(line);
    }
  }

  /**
   * The position the engines get stuck on, the board showing it, and the board the reader
   * goes to next, whose marks still need it: the position after 1.e4, shown on the line
   * 1.e4 e5, then 1...e5; or the starting position, searched for e4's mark, then 1.d4.
   */
  const stuck = {
    shown: {
      position: "position startpos moves e2e4",
      first: { startFen: INITIAL_FEN, moves: ["e2e4"], fen: currentFen(afterE4), judge: ["e2e4", "e7e5"] },
      next: {
        startFen: INITIAL_FEN,
        moves: ["e2e4", "e7e5"],
        fen: currentFen(afterE5),
        judge: ["e2e4", "e7e5"],
      },
    },
    "searched for a mark": {
      position: "position startpos",
      first: { startFen: INITIAL_FEN, moves: ["e2e4"], fen: currentFen(afterE4), judge: ["e2e4"] },
      next: { startFen: INITIAL_FEN, moves: ["d2d4"], fen: currentFen(afterD4), judge: ["d2d4"] },
    },
  };

  /** Shows `first`, goes to `next` `leaveAt` ms later; returns how often the stuck position was searched. */
  async function leaveStuck(which: keyof typeof stuck, leaveAt: number): Promise<number> {
    vi.useFakeTimers();
    const { position, first, next } = stuck[which];
    const engines: StuckOn[] = [];
    start({
      transport: () => {
        const t = new StuckOn(position);
        engines.push(t);
        return t;
      },
    });
    leave = addAnalysisViewer();
    useAnalysisStore.setState({ board: first });
    await vi.advanceTimersByTimeAsync(leaveAt);
    useAnalysisStore.setState({ board: next });
    await vi.advanceTimersByTimeAsync(300_000);
    return engines.flatMap((e) => e.sent).filter((l) => l === position).length;
  }

  it.each(["shown", "searched for a mark"] as const)(
    "a position %s that the time limit ended is not searched again, though the reader moves on before its engine, which ignores the stop, is closed",
    async (which) => {
      expect(await leaveStuck(which, 62_000)).toBe(1); // ended at 60 s, its engine closed at 65 s
    },
  );

  it.each(["shown", "searched for a mark"] as const)(
    "a position %s that the reader leaves just before the time limit is searched again for a mark, though its engine ignores the stop past the limit",
    async (which) => {
      expect(await leaveStuck(which, 58_000)).toBe(2); // stopped at 58 s, its engine closed at 63 s
    },
  );
});

describe("when the engine's sizes cannot be set", () => {
  it("the engine is closed, the error shown, and no search is sent to it", async () => {
    vi.useFakeTimers();
    /** Never answers the "isready" after its memory (Hash) is set. */
    class HangsOnHash extends FakeEngineTransport {
      #hang = false;
      override async send(line: string) {
        if (line.startsWith("setoption name Hash")) this.#hang = true;
        if (line === "isready" && this.#hang) this.sent.push(line);
        else await super.send(line);
      }
    }
    const engines: HangsOnHash[] = [];
    start({
      transport: () => {
        const t = new HangsOnHash();
        engines.push(t);
        return t;
      },
      sizes: { threads: 4, hashMb: 512 },
    });
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(9_900);
    expect(analysis().status).toBe("starting");
    expect(engines[0]?.stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(200); // the engine's 10 s to answer
    expect(analysis().status).toBe("error");
    expect(analysis().error).toContain("could not start");
    expect(engines[0]?.stopped).toBe(true);
    game().tryMove("e2", "e4");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(engines).toHaveLength(1);
    expect(engines[0]?.sent.some((l) => l.startsWith("go "))).toBe(false);
    expect(analysis().status).toBe("error");
  });
});

describe("when the engine stops answering as its number of lines is set", () => {
  /** Never answers the "isready" after its number of lines (MultiPV) is set. */
  class HangsOnLines extends FakeEngineTransport {
    #hang = false;
    override async send(line: string) {
      if (line.startsWith("setoption name MultiPV")) this.#hang = true;
      if (line === "isready" && this.#hang) this.sent.push(line);
      else await super.send(line);
    }
  }
  /** The first engine hangs, the next ones work. */
  const startHanging = () => {
    const engines: FakeEngineTransport[] = [];
    start({
      transport: () => {
        const t = engines.length === 0 ? new HangsOnLines() : new FakeEngineTransport({ thinkMs: 5 });
        engines.push(t);
        return t;
      },
    });
    return engines;
  };

  it("it is closed and the error shown; the next move gets a new engine", async () => {
    vi.useFakeTimers();
    const engines = startHanging();
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(10_100); // the engine's 10 s to answer
    expect(analysis()).toMatchObject({
      status: "error",
      error: expect.stringContaining("stopped responding"),
    });
    expect(engines.map((e) => e.stopped)).toEqual([true]);
    await vi.advanceTimersByTimeAsync(60_000); // not started again by itself
    expect(engines).toHaveLength(1);
    game().tryMove("e2", "e4");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(engines).toHaveLength(2);
    expect(analysis()).toMatchObject({ status: "running", error: null, finished: true, reached: true });
  });

  it("leaving the page meanwhile still closes it", async () => {
    vi.useFakeTimers();
    const engines = startHanging();
    leave = addAnalysisViewer();
    await vi.advanceTimersByTimeAsync(5_000);
    leave();
    leave = null;
    await vi.advanceTimersByTimeAsync(5_100);
    expect(engines.map((e) => e.stopped)).toEqual([true]);
    expect(analysis().status).toBe("off");
  });
});

describe("a position for the move marks and the coach", () => {
  it("keeps the first 8 moves of the engine's line", () => {
    const pv = "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7".split(" ");
    const info = {
      score: { kind: "cp" as const, value: 30 },
      pv,
      multipv: 1,
      bound: null,
      nodes: 1,
      depth: 20,
    };
    expect(positionEval("white", info)?.line).toEqual(pv.slice(0, 8));
  });
});

describe("when a hint is ready", () => {
  const line = (depth: number) => ({
    score: { kind: "cp" as const, value: 30 },
    pv: ["e2e4"],
    multipv: 1,
    bound: null,
    nodes: 1,
    depth,
  });

  it(`are ready from depth ${HINT_MIN_DEPTH}, or at any depth once the search has ended`, () => {
    expect(HINT_MIN_DEPTH).toBe(12);
    expect(hintReady(undefined, true)).toBe(false);
    expect(hintReady(undefined, false)).toBe(false);
    // Still searching.
    expect(hintReady(line(12), false)).toBe(true);
    expect(hintReady(line(20), false)).toBe(true);
    expect(hintReady(line(11), false)).toBe(false);
    expect(hintReady(line(1), false)).toBe(false);
    // Ended: a phone's default depth, 9, reached, or the time limit at depth 9 or 1.
    expect(hintReady(line(9), true)).toBe(true);
    expect(hintReady(line(1), true)).toBe(true);
  });

  it("a depth-9 line gives a hint once the search has ended: cut there by the time limit, or 9 was its depth", async () => {
    vi.useFakeTimers();
    settings({ showEvalBar: false, showMoveFeedback: false });
    // One depth every 6.4 s: depth 9 at 57.6 s, then stopped at 60 s (the default depth is 15).
    const engine = new FakeEngineTransport({ depthMs: 6_400 });
    start({ transport: () => engine });
    leave = addAnalysisViewer();
    analysis().requestHint();
    // 59.9 s: depth 9, still searching for depth 12.
    await vi.advanceTimersByTimeAsync(59_900);
    expect(analysis()).toMatchObject({ finished: false, reached: false });
    expect(analysis().lines[0]?.depth).toBe(9);
    expect(hintReady(analysis().lines[0], analysis().finished)).toBe(false);
    // 60.1 s: stopped at 60 s.
    await vi.advanceTimersByTimeAsync(200);
    expect(engine.sent.filter((l) => l.startsWith("go ") || l === "stop")).toEqual(["go depth 15", "stop"]);
    expect(analysis()).toMatchObject({ finished: true, reached: false });
    expect(analysis().lines[0]?.depth).toBe(9);
    expect(hintReady(analysis().lines[0], analysis().finished)).toBe(true);

    // A phone's default depth, 9: reached at 57.6 s, before the time limit.
    settings({ showEvalBar: false, showMoveFeedback: false, analysisDepth: 9 });
    await vi.advanceTimersByTimeAsync(60_100);
    expect(engine.sent.filter((l) => l.startsWith("go ") || l === "stop")).toEqual([
      "go depth 15",
      "stop",
      "go depth 9",
    ]);
    expect(analysis()).toMatchObject({ finished: true, reached: true, timeUp: null });
    expect(analysis().lines[0]?.depth).toBe(9);
    expect(hintReady(analysis().lines[0], analysis().finished)).toBe(true);
  });
});

describe("the engine's threads and memory", () => {
  /** The `setoption`s for Threads and Hash, as sent before the first search. */
  const sizing = (t: FakeEngineTransport | undefined) => {
    const sent = t?.sent ?? [];
    const firstGo = sent.findIndex((l) => l.startsWith("go "));
    return sent.slice(0, firstGo).filter((l) => /^setoption name (Threads|Hash) /.test(l));
  };

  it("gets analysis's for this computer, before its first search", async () => {
    // 16 threads and a "16 GB" computer, which reports 15.5 GiB.
    const { calls } = mockCommands({
      systemResources: () => ({ platform: "desktop", threads: 16, memoryBytes: 16_304_184 * 1024 }),
    });
    start();
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    expect(sizing(transports[0])).toEqual([
      "setoption name Threads value 4",
      "setoption name Hash value 512",
    ]);
    expect(calls.map((c) => c.command)).toEqual(["systemResources"]);
    expect(transports[0]?.errors).toEqual([]);
  });

  it("on a phone, all its threads but two (at most 4) and 256 MB from 6 GB", async () => {
    // An 8-core phone sold with 6 GB (it reports 5.35 GiB): 8 threads but two would be 6.
    mockCommands({
      systemResources: () => ({ platform: "android", threads: 8, memoryBytes: 5_605_152 * 1024 }),
    });
    start();
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    expect(sizing(transports[0])).toEqual([
      "setoption name Threads value 4",
      "setoption name Hash value 256",
    ]);
  });

  it("an engine the person added gets at most what it announces, and nothing it does not", async () => {
    mockCommands({
      systemResources: () => ({ platform: "desktop", threads: 16, memoryBytes: 16_304_184 * 1024 }),
    });
    const multiPv = "option name MultiPV type spin default 1 min 1 max 8";
    const small = new FakeEngineTransport({
      thinkMs: 5,
      options: [
        "option name Threads type spin default 1 min 1 max 2",
        "option name Hash type spin default 8 min 1 max 64",
        multiPv,
      ],
    });
    const plain = new FakeEngineTransport({ thinkMs: 5, options: [multiPv] });
    const handle = start({ engine: { id: 2 }, transport: (id) => (id === 2 ? small : plain) });
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    expect(sizing(small)).toEqual(["setoption name Threads value 2", "setoption name Hash value 64"]);
    handle.setEngine({ id: 3 });
    await vi.waitFor(() => expect(plain.sent.some((l) => l.startsWith("go "))).toBe(true));
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    expect(plain.sent.filter((l) => l.startsWith("setoption"))).toEqual(["setoption name MultiPV value 1"]);
    expect([...small.errors, ...plain.errors]).toEqual([]);
  });
});

describe("evaluations for move feedback", () => {
  it("keeps the deepest evaluation of each position, and forgets them in a new game", async () => {
    start();
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    const key = positionKey(currentFen(game().game));
    expect(analysis().evals[key]).toMatchObject({ turn: "white", depth: 15, best: "a2a3" });
    game().startGame({ color: "black", level: 3 });
    await vi.waitFor(() => expect(Object.keys(analysis().evals)).not.toContain(key));
  });
});

describe("judging your moves", () => {
  it.each([
    { partial: 7, retry: 12, stopped: true },
    { partial: 9, retry: 7, stopped: true },
    { partial: 9, retry: 12, stopped: false },
  ])(
    "replaces a partial depth $partial line on a depth $retry revisit (stop: $stopped)",
    async ({ partial, retry, stopped }) => {
      settings({ analysisDepth: 12, showMoveFeedback: true });
      const fake = new FakeEngineTransport({ silentSearch: true });
      let handlers: TransportHandlers;
      let searches = 0;
      let afterMove = false;
      start({
        transport: () => ({
          start(h) {
            handlers = h;
            return fake.start(h);
          },
          async send(command) {
            await fake.send(command);
            if (command.startsWith("position ")) afterMove = command.endsWith("moves e2e4");
            if (command === "stop") handlers.onLine("bestmove e2e4");
            if (!command.startsWith("go ")) return;
            searches++;
            if (searches === 1) {
              handlers.onLine(`info depth ${partial} score cp 0 pv e2e4`);
              if (!stopped) handlers.onLine("bestmove e2e4");
            } else if (afterMove) {
              handlers.onLine(`info depth ${command.split(" ").at(-1)} score cp 400 pv e7e5`);
              handlers.onLine("bestmove e7e5");
            } else {
              handlers.onLine(`info depth ${retry} score cp 0 pv d2d4`);
              handlers.onLine("bestmove d2d4");
            }
          },
          stop: () => fake.stop(),
        }),
      });
      const fen = currentFen(game().game);
      const key = moveKey(fen, "e2e4");
      leave = addAnalysisViewer();
      await vi.waitFor(() => expect(analysis().lines[0]?.depth).toBe(partial));
      game().tryMove("e2", "e4");
      await vi.waitFor(() =>
        expect(analysis()).toMatchObject({ fen: currentFen(game().game), finished: true }),
      );
      expect(fake.sent.includes("stop")).toBe(stopped);
      expect.soft(analysis().judgements[key]).toBeUndefined();
      if (retry !== 12) settings({ analysisDepth: retry, showMoveFeedback: true });
      useAnalysisStore.setState({ board: { startFen: fen, moves: [], fen } });
      await vi.waitFor(() => expect(analysis()).toMatchObject({ fen, finished: true }));
      expect
        .soft(analysis().evals[positionKey(fen)])
        .toMatchObject({ depth: retry, final: true, best: "d2d4" });
      expect(analysis().judgements[key]).toBe("blunder");
    },
  );

  it.each([
    [5, 0],
    [6, 0],
    [7, 1],
    [8, 1],
    [9, 1],
    [10, 1],
  ] as const)(
    "grades finished analysis at depth %s only when deep enough",
    async (analysisDepth, expected) => {
      settings({ analysisDepth, showMoveFeedback: true });
      start();
      leave = addAnalysisViewer();
      await vi.waitFor(() => expect(analysis().finished).toBe(true));
      game().tryMove("e2", "e4");
      await vi.waitFor(() => expect(analysis().fen).toBe(currentFen(game().game)));
      await vi.waitFor(() => expect(analysis().finished).toBe(true));
      expect(Object.keys(analysis().judgements)).toHaveLength(expected);
    },
  );

  it("can grade when a shallow position is searched again at seven", async () => {
    settings({ analysisDepth: 6, showMoveFeedback: true });
    start();
    leave = addAnalysisViewer();
    const key = positionKey(currentFen(game().game));
    await vi.waitFor(() => expect(analysis().evals[key]).toMatchObject({ depth: 6, final: true }));
    settings({ analysisDepth: 7, showMoveFeedback: true });
    await vi.waitFor(() => expect(analysis().evals[key]).toMatchObject({ depth: 7, final: true }));
    game().tryMove("e2", "e4");
    await vi.waitFor(() => expect(Object.keys(analysis().judgements)).toHaveLength(1));
  });

  it("decides once the search is deep enough, and never changes it (no flicker)", async () => {
    // A deepening engine whose verdict swings with depth. Before the move (the
    // start, searched to the end) it says 0.0. After 1.e4 (Black to move) it says
    // Black is +4.00 below depth 14 (a blunder), +1.30 at depths 14–19 (White lost
    // 11.7 points of winning chances and 1.3 pawns: a mistake) and 0.0 from depth 20 (excellent).
    const scoreAtDepth = (depth: number) => (depth < JUDGE_DEPTH ? 400 : depth < 20 ? 130 : 0);
    settings({ analysisDepth: 22 });
    start({
      transport: () => {
        const t = new FakeEngineTransport({ thinkMs: 5, scoreAtDepth });
        transports.push(t);
        return t;
      },
    });
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));

    const seen: string[] = [];
    const unsubscribe = useAnalysisStore.subscribe((s) => {
      const value = Object.values(s.judgements).join(",");
      if (value && seen.at(-1) !== value) seen.push(value);
    });
    game().tryMove("e2", "e4"); // not the engine's choice (a2a3)
    // Wait for the search of the NEW position (the old one's "finished" is still set at first).
    await vi.waitFor(() => expect(analysis().fen).toBe(currentFen(game().game)));
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    await vi.waitFor(() => expect(Object.keys(analysis().judgements)).toHaveLength(1));
    unsubscribe();
    // Decided once, at depth 14, and kept: never the early "blunder", never the later "excellent".
    expect(seen).toEqual(["mistake"]);
    expect(Object.values(analysis().judgements)).toEqual(["mistake"]);
  });

  it("forgets the judgements in a new game", async () => {
    start();
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    game().tryMove("e2", "e4");
    await vi.waitFor(() => expect(Object.keys(analysis().judgements)).toHaveLength(1));
    game().startGame({ color: "white", level: 3 });
    await vi.waitFor(() => expect(analysis().judgements).toEqual({}));
  });

  it("keeps the marks of the moves that stay when a take-back goes on after the end", async () => {
    start();
    leave = addAnalysisViewer();
    game().startGame({ color: "white", level: 3 });
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    game().tryMove("e2", "e4");
    const mark = moveKey(INITIAL_FEN, "e2e4");
    await vi.waitFor(() => expect(analysis().judgements).toHaveProperty([mark]));
    game().applyComputerMove("e7e5", game().generation);
    game().tryMove("g1", "f3");
    game().resign();
    game().takeBack();
    expect(game().game.moves.map((m) => m.san)).toEqual(["e4", "e5"]);
    expect(analysis().judgements).toHaveProperty([mark]);
    // Taken back to the start there is nothing left of it.
    game().resign();
    game().takeBack();
    expect(game().game.moves).toEqual([]);
    expect(analysis().judgements).toEqual({});
  });

  const sentToEngines = (start: string) =>
    transports.flatMap((t) => t.sent).filter((line) => line.startsWith(start));

  it.each([
    ["on a computer, where the analysis follows the game", false],
    ["on a phone, where the game is shown as a board", true],
  ])(
    "a new game on the position just searched searches it again: 1.e4 gets its mark (%s)",
    async (_, phone) => {
      start();
      leave = addAnalysisViewer();
      // The phone's Play page shows the game's position as a board, one line with engine lines
      // off (AndroidApp's useEngineHelp).
      const show = (moves: string[]) => {
        const fen = currentFen(game().game);
        if (phone) useAnalysisStore.setState({ board: { startFen: INITIAL_FEN, moves, fen, multiPv: 1 } });
      };
      show([]);
      await vi.waitFor(() => expect(analysis().finished).toBe(true));
      // A new game as White again before any move: the same position, and on a phone the same board.
      game().startGame({ color: "white", level: 5 });
      await vi.waitFor(() => expect(analysis().finished).toBe(true));
      expect(sentToEngines("go ")).toHaveLength(2);
      game().tryMove("e2", "e4");
      show(["e2e4"]);
      await vi.waitFor(() => expect(analysis().judgements).toHaveProperty([moveKey(INITIAL_FEN, "e2e4")]));
      expect(sentToEngines("position ")).toEqual([
        "position startpos",
        "position startpos",
        "position startpos moves e2e4",
      ]);
    },
  );

  it("a board with its own depth (Sessions) is not searched again when a Play game starts", async () => {
    start();
    leave = addAnalysisViewer();
    useAnalysisStore.setState({
      board: { startFen: INITIAL_FEN, moves: [], fen: INITIAL_FEN, depth: JUDGE_DEPTH, multiPv: 3 },
    });
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    game().startGame({ color: "white", level: 5 });
    await new Promise((r) => setTimeout(r, 50));
    expect(sentToEngines("go ")).toEqual([`go depth ${JUDGE_DEPTH}`]);
    expect(analysis()).toMatchObject({ fen: INITIAL_FEN, finished: true, reached: true });
  });
});

describe("hints", () => {
  it("come in two steps and start over after a move", async () => {
    settings({ showEvalBar: false, showMoveFeedback: false });
    start();
    leave = addAnalysisViewer();
    analysis().requestHint();
    expect(analysis().hintStep).toBe(1);
    await vi.waitFor(() => expect(analysis().finished).toBe(true)); // a hint alone starts the engine
    analysis().requestHint();
    analysis().requestHint();
    expect(analysis().hintStep).toBe(2);
    game().tryMove("e2", "e4");
    expect(analysis().hintStep).toBe(0);
  });

  it("a hint is taken back when its Play page closes", async () => {
    settings({ showEvalBar: false, showMoveFeedback: false });
    start();
    leave = addAnalysisViewer();
    analysis().requestHint();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    expect(analysis().hintStep).toBe(1);
    leave();
    leave = null;
    expect(analysis().hintStep).toBe(0);
    // Another game is opened while the Play page is closed: no hint shows there.
    game().startGame({ color: "white", level: 3 });
    leave = addAnalysisViewer();
    expect(analysis().hintStep).toBe(0);
  });
});

describe("move feedback on the analysis board", () => {
  it("judges both sides' moves of the line on the board, as each position is analysed", async () => {
    start();
    leave = addAnalysisViewer();
    const board = (moves: string[]) => {
      const g = moves.reduce((x, u) => playUci(x, u, "fide") ?? x, newGame());
      useAnalysisStore.setState({ board: { startFen: g.startFen, moves, fen: currentFen(g) } });
      return g;
    };
    // The fake engine's best move is the first legal one (a2a3, then a7a5); scores are material.
    for (const moves of [[], ["e2e4"], ["e2e4", "e7e5"], ["e2e4", "e7e5", "a2a3"]]) {
      const g = board(moves);
      await vi.waitFor(() => expect(analysis()).toMatchObject({ fen: currentFen(g), finished: true }));
    }
    const g = board(["e2e4", "e7e5", "a2a3"]);
    await vi.waitFor(() => expect(Object.keys(analysis().judgements)).toHaveLength(3));
    const fenAt = (ply: number) => (ply === 0 ? g.startFen : (g.moves[ply - 1]?.fenAfter ?? ""));
    const mark = (ply: number) => analysis().judgements[moveKey(fenAt(ply), g.moves[ply]?.uci ?? "")];
    expect(mark(0)).toBe("excellent"); // White's e4: not the engine's a3, nothing lost
    expect(mark(1)).toBe("excellent"); // Black's e5 is judged too
    expect(mark(2)).toBe("best"); // a3 after e4 e5 is the engine's first choice
  });

  // Quick clicks on Forward, Back or Last move show a position too briefly for its
  // search to finish: those positions must still be searched later (issue #92).
  const LINE = ["e2e4", "e7e5", "a2a3", "a7a6"];
  /** The analysis board's line `LINE` with its first `shown` moves on the board. */
  const showLine = (shown: number) => {
    const g = LINE.slice(0, shown).reduce((x, u) => playUci(x, u, "fide") ?? x, newGame());
    useAnalysisStore.setState({
      board: { startFen: g.startFen, moves: LINE.slice(0, shown), fen: currentFen(g), judge: LINE },
    });
    return g;
  };
  /** The positions searched so far, as "moves played to reach it", in order. */
  const searched = () =>
    (transports[0]?.sent ?? [])
      .filter((c) => c.startsWith("position "))
      .map((c) => c.replace(/^position startpos( moves )?/, ""));
  const goes = () => (transports[0]?.sent ?? []).filter((c) => c.startsWith("go "));

  it("marks a line jumped through again after a new game, which forgot its marks", async () => {
    start();
    leave = addAnalysisViewer();
    showLine(4);
    await vi.waitFor(() => expect(Object.keys(analysis().judgements)).toHaveLength(4));
    leave();
    game().startGame({ color: "white", level: 3 });
    await vi.waitFor(() => expect(analysis().judgements).toEqual({}));
    leave = addAnalysisViewer();
    showLine(4);
    await vi.waitFor(() => expect(Object.keys(analysis().judgements)).toHaveLength(4));
  });

  it("marks every move of a line jumped through, the move on the board first", async () => {
    start();
    leave = addAnalysisViewer();
    const g = showLine(4); // straight to the end, as Last move does
    await vi.waitFor(() => expect(Object.keys(analysis().judgements)).toHaveLength(4));
    // The shown position first, at the chosen depth; then the one before it, so the
    // move on the board was the first to get its mark; then outwards to the start.
    expect(searched()).toEqual(["e2e4 e7e5 a2a3 a7a6", "e2e4 e7e5 a2a3", "e2e4 e7e5", "e2e4", ""]);
    expect(goes()).toEqual([
      `go depth ${DEFAULT_SETTINGS.analysisDepth}`,
      ...Array(4).fill(`go depth ${JUDGE_DEPTH}`),
    ]);
    // The lines and the eval bar still show the position on the board, all three lines.
    expect(analysis()).toMatchObject({ fen: currentFen(g), finished: true });
    expect(analysis().lines).toHaveLength(3);
    // A search for a mark needs one line only: three would take longer.
    expect(transports[0]?.sent.filter((c) => c.startsWith("setoption name MultiPV"))).toEqual([
      "setoption name MultiPV value 3",
      "setoption name MultiPV value 1",
    ]);
  });

  it("marks the moves after the shown position too, after a jump back to the start", async () => {
    start();
    leave = addAnalysisViewer();
    showLine(0);
    await vi.waitFor(() => expect(Object.keys(analysis().judgements)).toHaveLength(4));
    expect(searched()).toEqual(["", "e2e4", "e2e4 e7e5", "e2e4 e7e5 a2a3", "e2e4 e7e5 a2a3 a7a6"]);
  });

  it("puts a newly shown position before the remaining searches", async () => {
    start({
      transport: () => {
        const t = new FakeEngineTransport({ thinkMs: 40 });
        transports.push(t);
        return t;
      },
    });
    leave = addAnalysisViewer();
    showLine(4);
    await vi.waitFor(() => expect(goes()).toHaveLength(2), { interval: 2 }); // the position before the last
    const g = showLine(2); // the reader steps back while that search runs
    await vi.waitFor(() => expect(goes()).toHaveLength(3), { interval: 2 });
    expect(searched()[2]).toBe("e2e4 e7e5");
    expect(goes()[2]).toBe(`go depth ${DEFAULT_SETTINGS.analysisDepth}`);
    await vi.waitFor(() => expect(analysis()).toMatchObject({ fen: currentFen(g), finished: true }));
    await vi.waitFor(() => expect(Object.keys(analysis().judgements)).toHaveLength(4), { timeout: 3000 });
    // Then it rests: a position searched deeply enough is not searched again.
    const sent = transports[0]?.sent.length;
    await new Promise((r) => setTimeout(r, 120));
    expect(transports[0]?.sent.length).toBe(sent);
    expect(analysis().lines).toHaveLength(3); // still the shown position's lines
  });

  it("searches a skipped position once, even when its search ends too early to judge by", async () => {
    // An engine that ends every search for a mark at depth 3 (a bestmove can come early).
    const fake = new FakeEngineTransport({ silentSearch: true });
    let handlers: TransportHandlers;
    start({
      transport: () => {
        transports.push(fake);
        return {
          start(h) {
            handlers = h;
            return fake.start(h);
          },
          async send(command) {
            await fake.send(command);
            if (command === "stop") handlers.onLine("bestmove a2a3");
            if (!command.startsWith("go ")) return;
            const depth = Number(command.split(" ").at(-1));
            handlers.onLine(`info depth ${depth === JUDGE_DEPTH ? 3 : depth} score cp 0 pv a2a3`);
            handlers.onLine("bestmove a2a3");
          },
          stop: () => fake.stop(),
        };
      },
    });
    leave = addAnalysisViewer();
    showLine(4);
    await vi.waitFor(() => expect(searched()).toHaveLength(5));
    await new Promise((r) => setTimeout(r, 100));
    expect(searched()).toEqual(["e2e4 e7e5 a2a3 a7a6", "e2e4 e7e5 a2a3", "e2e4 e7e5", "e2e4", ""]);
    expect(analysis().judgements).toEqual({}); // nothing deep enough to judge by
  });

  it("reports an engine that stops during a search for a mark, without starting it again", async () => {
    start({
      transport: () => {
        const t = new FakeEngineTransport({ thinkMs: 40 });
        transports.push(t);
        return t;
      },
    });
    leave = addAnalysisViewer();
    showLine(4);
    await vi.waitFor(() => expect(goes()).toHaveLength(2), { interval: 2 }); // searching for a mark
    transports[0]?.exit(1);
    await vi.waitFor(() => expect(analysis().status).toBe("error"));
    expect(analysis().error).toBe("The analysis engine stopped unexpectedly.");
    await new Promise((r) => setTimeout(r, 100));
    expect(transports).toHaveLength(1);
  });

  it("shows a position's lines again when the reader steps back to it before the next one finished", async () => {
    start({
      transport: () => {
        const t = new FakeEngineTransport({ thinkMs: 40 });
        transports.push(t);
        return t;
      },
    });
    leave = addAnalysisViewer();
    const first = showLine(1);
    await vi.waitFor(() => expect(analysis()).toMatchObject({ fen: currentFen(first), finished: true }));
    const second = showLine(2);
    await vi.waitFor(() => expect(analysis().fen).toBe(currentFen(second)), { interval: 2 });
    showLine(1); // back, before the second position's search finished
    await vi.waitFor(() => expect(analysis()).toMatchObject({ fen: currentFen(first), finished: true }));
    expect(analysis().lines.length).toBeGreaterThan(0);
  });

  it("searches only the shown position when move feedback is off", async () => {
    settings({ showMoveFeedback: false });
    start();
    leave = addAnalysisViewer();
    const g = showLine(4);
    await vi.waitFor(() => expect(analysis()).toMatchObject({ fen: currentFen(g), finished: true }));
    await new Promise((r) => setTimeout(r, 50));
    expect(searched()).toEqual(["e2e4 e7e5 a2a3 a7a6"]);
    expect(analysis().judgements).toEqual({});
  });
});

describe("choosing the engine", () => {
  it("uses the chosen engine while it is installed, else the bundled one", () => {
    const engines = [
      { id: 1, name: "Stockfish 19", isBundled: true },
      { id: 5, name: "PlentyChess", isBundled: true },
    ];
    expect(analysisEngine(engines, 5)?.name).toBe("PlentyChess");
    expect(analysisEngine(engines, null)?.name).toBe("Stockfish 19");
    expect(analysisEngine(engines, 99)?.name).toBe("Stockfish 19"); // removed since it was chosen
    expect(analysisEngine([], null)).toBeNull();
  });

  it("names the engine whose lines are shown", async () => {
    start({ engine: { id: 1, name: "Stockfish 19" } });
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    expect(analysis().engineName).toBe("Stockfish 19");
  });

  it("switches to another engine: the old one is closed, the new one analyses, and lines never carry the other's name", async () => {
    const service = start({
      engine: { id: 1, name: "Stockfish 19" },
      transport: (id) => {
        const t = new FakeEngineTransport({ thinkMs: 5, scoreAtDepth: () => id * 10 });
        transports.push(t);
        return t;
      },
    });
    /** Every score that was on the screen, with the name above it. */
    const seen = new Set<string>();
    const unwatch = useAnalysisStore.subscribe((s) => {
      if (s.lines[0]) seen.add(`${s.engineName}: ${s.lines[0].score.value}`);
    });
    try {
      leave = addAnalysisViewer();
      await vi.waitFor(() => expect(analysis().finished).toBe(true));
      service.setEngine({ id: 2, name: "Second Engine" });
      await vi.waitFor(() => expect(engineIds).toEqual([1, 2]));
      await vi.waitFor(() => expect(transports[0]?.stopped).toBe(true));
      await vi.waitFor(() =>
        expect(analysis()).toMatchObject({ finished: true, engineName: "Second Engine" }),
      );
      expect(transports[1]?.sent).toContain("go depth 15");
      expect([...seen]).toEqual(["Stockfish 19: 10", "Second Engine: 20"]);
    } finally {
      unwatch();
    }
  });

  it("after one engine fails to start, choosing another tries that one", async () => {
    const service = start({
      engine: { id: 7, name: "Broken" },
      transport: (id) => {
        if (id !== 7) {
          const t = new FakeEngineTransport({ thinkMs: 5 });
          transports.push(t);
          return t;
        }
        return {
          start: () => Promise.reject(new Error("no such program")),
          send: async () => undefined,
          stop: async () => undefined,
        };
      },
    });
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().status).toBe("error"));
    service.setEngine({ id: 1, name: "Stockfish 19" });
    await vi.waitFor(() =>
      expect(analysis()).toMatchObject({ status: "running", finished: true, engineName: "Stockfish 19" }),
    );
  });
});

describe("when the engine fails", () => {
  it("reports an engine that cannot start, without retrying in a loop", async () => {
    let attempts = 0;
    start({
      transport: () => {
        attempts++;
        return {
          start: () => Promise.reject(new Error("no such program")),
          send: async () => undefined,
          stop: async () => undefined,
        };
      },
    });
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().status).toBe("error"));
    expect(analysis().error).toContain("could not start");
    await new Promise((r) => setTimeout(r, 30));
    game().tryMove("e2", "e4"); // a new position does not retry
    await new Promise((r) => setTimeout(r, 30));
    expect(attempts).toBe(1);
    // Switching the display off and on again tries once more.
    settings({ showEvalBar: false, showEngineLines: false, showMoveFeedback: false });
    await vi.waitFor(() => expect(analysis().status).toBe("off"));
    settings({});
    await vi.waitFor(() => expect(attempts).toBe(2));
  });

  it("reports an engine that stops unexpectedly", async () => {
    start();
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    transports[0]?.exit(1);
    await vi.waitFor(() => expect(analysis().status).toBe("error"));
    expect(analysis().error).toBe("The analysis engine stopped unexpectedly.");
  });
});

describe("writing lines", () => {
  const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

  it("turns UCI into SAN and stops at the first impossible move", () => {
    expect(lineToSan(start, ["e2e4", "e7e5", "g1f3"])).toEqual(["e4", "e5", "Nf3"]);
    expect(lineToSan(start, ["e2e4", "e2e4", "g1f3"])).toEqual(["e4"]);
    expect(lineToSan(start, ["zz"])).toEqual([]);
    expect(lineToSan(start, ["e2e4", "e7e5", "g1f3", "b8c6"], 2)).toEqual(["e4", "e5"]);
  });

  it("numbers moves for White and for Black to move", () => {
    expect(numberLine(start, ["e4", "e5", "Nf3"])).toBe("1. e4 e5 2. Nf3");
    const blackToMove = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    expect(numberLine(blackToMove, ["e5", "Nf3", "Nc6"])).toBe("1... e5 2. Nf3 Nc6");
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import type { EngineTransport, TransportHandlers } from "@/engine/transport";
import { currentFen, newGame, playUci } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { DEFAULT_SETTINGS, type Settings, useSettingsStore } from "@/features/settings/settingsStore";
import {
  addAnalysisViewer,
  analysisEngine,
  lineToSan,
  numberLine,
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
    threads?: number;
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
    ...(opts.threads === undefined ? {} : { threads: opts.threads }),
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
    start({ threads: 2 });
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().lines).toHaveLength(2));
    const sent = transports[0]?.sent ?? [];
    expect(sent).toContain("setoption name MultiPV value 2");
    expect(sent).toContain("setoption name Threads value 2");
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

describe("evaluations for move feedback", () => {
  it("keeps the deepest evaluation of each position, and forgets them in a new game", async () => {
    start();
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    const key = positionKey(currentFen(game().game));
    expect(analysis().evals[key]).toMatchObject({ turn: "white", depth: 22, best: "a2a3" });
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

  it("switches to another engine: the old one is closed, the new one analyses", async () => {
    const service = start({ engine: { id: 1, name: "Stockfish 19" } });
    leave = addAnalysisViewer();
    await vi.waitFor(() => expect(analysis().finished).toBe(true));
    service.setEngine({ id: 2, name: "Second Engine" });
    await vi.waitFor(() => expect(engineIds).toEqual([1, 2]));
    await vi.waitFor(() => expect(transports[0]?.stopped).toBe(true));
    await vi.waitFor(() => expect(analysis()).toMatchObject({ finished: true, engineName: "Second Engine" }));
    expect(transports[1]?.sent).toContain("go depth 22");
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

/**
 * The analysis time limit with the REAL Stockfish 19, at the sizes the app
 * gives analysis on this computer (engine/resources.ts).
 *
 * The app's limit is a minute on a computer (TIME_LIMIT_MS). These tests give
 * the analysis less (`timeLimitMs`), so that the file runs in about 20 s: the
 * rule is the same at any length, and analysis.test.ts checks the minute
 * itself with a fake engine. Skipped when Stockfish is not downloaded; CI
 * always has it.
 */
import { expect, it, onTestFinished, vi } from "vitest";
import { engineSizes } from "@/engine/resources";
import type { TransportHandlers } from "@/engine/transport";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import { NodeTransport, stockfishAvailable, thisComputer } from "@/test/nodeStockfish";
import { addAnalysisViewer, startAnalysis, useAnalysisStore } from "./analysis";
import { positionKey } from "./moveQuality";

/** Stockfish, noting what it was told, its answers to a search, and when it was told to quit. */
class Watched extends NodeTransport {
  closed = false;
  /** "> stop", "< bestmove e7e6 ponder …": the lines sent, and its bestmove lines, in order. */
  readonly talk: string[] = [];
  override async start(h: TransportHandlers): Promise<void> {
    await super.start({
      ...h,
      onLine: (line) => {
        if (line.startsWith("bestmove")) this.talk.push(`< ${line}`);
        h.onLine(line);
      },
    });
  }
  override async send(line: string): Promise<void> {
    this.talk.push(`> ${line}`);
    await super.send(line);
  }
  override async stop(): Promise<void> {
    this.closed = true;
    await super.stop();
  }
}

/**
 * Analyses `fen` to `depth`, two lines, with `limitMs` as the time limit, until
 * the search has ended. The engines are closed when the test ends.
 */
async function analyse(fen: string, depth: number, limitMs: number) {
  useSettingsStore.setState({
    settings: { ...DEFAULT_SETTINGS, analysisDepth: depth, showEngineLines: true, engineLineCount: 2 },
  });
  const sizes = engineSizes(thisComputer(), "analysis");
  const engines: Watched[] = [];
  const stop = startAnalysis({
    engine: () => ({ id: 1, name: "Stockfish 19" }),
    createTransport: () => {
      const engine = new Watched();
      engines.push(engine);
      return engine;
    },
    subscribeEngine: () => () => undefined,
    sizes: async () => sizes,
    timeLimitMs: limitMs,
  });
  useAnalysisStore.setState({ board: { startFen: fen, moves: [], fen } });
  const started = performance.now();
  const leave = addAnalysisViewer();
  onTestFinished(async () => {
    leave();
    stop();
    await vi.waitFor(() => expect(engines.every((e) => e.closed)).toBe(true));
  });
  // Generous: the engine's start and its answer to the stop on a busy test machine.
  const bound = limitMs + 5_000;
  await vi.waitFor(() => expect(useAnalysisStore.getState().finished).toBe(true), {
    timeout: bound,
    interval: 50,
  });
  const took = performance.now() - started;
  expect(took, `${sizes.threads} threads and ${sizes.hashMb} MB`).toBeLessThan(bound);
  return { took, engines };
}

/**
 * The Queen's Gambit Declined, Orthodox Defence, after 1.d4 d5 2.c4 e6 3.Nc3
 * Nf6 4.Bg5 Be7 5.e3 O-O 6.Nf3: a middlegame no computer searches to depth 40
 * within 5 s. In 5 s the 24-thread development desktop reached depth 27-29
 * (with 12 threads and with 4), and each depth takes longer than the one
 * before (2026-12-21).
 */
const MIDDLEGAME = "rnbq1rk1/ppp1bppp/4pn2/3p2B1/2PP4/2N1PN2/PP3PPP/R2QKB1R b KQ - 2 6";
const MIDDLEGAME_LIMIT_MS = 5_000;

it.skipIf(!stockfishAvailable)(
  "a middlegame to depth 40 is stopped when the time is up, its lines kept, the engine at rest",
  async () => {
    const { took, engines } = await analyse(MIDDLEGAME, 40, MIDDLEGAME_LIMIT_MS);
    // Not before the time was up.
    expect(took).toBeGreaterThanOrEqual(MIDDLEGAME_LIMIT_MS);
    const { status, fen, lines, evals, reached, timeUp } = useAnalysisStore.getState();
    expect(timeUp).toEqual({ limitMs: MIDDLEGAME_LIMIT_MS, depth: 40 });
    expect(reached).toBe(false);
    expect(evals[positionKey(MIDDLEGAME)]?.final).toBeUndefined();
    // Its lines stay on screen, as deep as it got.
    expect(status).toBe("running");
    expect(fen).toBe(MIDDLEGAME);
    expect(lines).toHaveLength(2);
    const [best] = lines;
    expect(best?.pv.length).toBeGreaterThan(0);
    expect(best?.depth).toBeGreaterThanOrEqual(10);
    expect(best?.depth).toBeLessThan(40);
    // At rest: it answered the stop with its move, and stays open for the next position.
    expect(engines).toHaveLength(1);
    const [engine] = engines;
    const stopAt = engine?.talk.indexOf("> stop") ?? -1;
    expect(stopAt).toBeGreaterThan(engine?.talk.indexOf("> go depth 40") ?? -1);
    expect(engine?.talk.slice(stopAt)).toContainEqual(expect.stringMatching(/^< bestmove /));
    expect(engine?.closed).toBe(false);
  },
  20_000,
);

/**
 * The wrong-bishop fortress: White Kf2, Bd3, Ph6, Black Kf7. A draw: the
 * promotion square h8 is a dark corner and the bishop on d3 is light-squared,
 * so it can never control h8 (the wrong bishop), and Black's king holds the
 * corner. Searched to the default depth 22 it took 0.29 s on one thread, 4.1 s
 * on 4, 52 s on 8 and over a minute on 12 (the owner's measurements,
 * 2026-12-21; GitHub's 4-thread runners reach it in 1-4 s). Whatever this
 * computer is, the shown search ends within the time limit, with its lines; a
 * final evaluation only if it did reach depth 22.
 */
const FORTRESS = "8/5k2/7P/8/8/3B4/5K2/8 w - - 0 1";
const FORTRESS_LIMIT_MS = 15_000;

it.skipIf(!stockfishAvailable)(
  "the wrong-bishop fortress to depth 22 ends within the time limit, its lines kept",
  async () => {
    const { engines } = await analyse(FORTRESS, 22, FORTRESS_LIMIT_MS);
    const { status, fen, lines, evals, reached, timeUp } = useAnalysisStore.getState();
    expect(status).toBe("running");
    expect(fen).toBe(FORTRESS);
    expect(lines).toHaveLength(2);
    const [best] = lines;
    expect(best?.pv.length).toBeGreaterThan(0);
    // Deep enough to be worth showing, even when stopped: on the 24-thread development desktop
    // (12 threads, two lines) depth 12 was done 4-8 s in, depth 13 about 13 s in. What
    // Stockfish reports after a stop (the next depth, with the last one's scores) is not shown.
    expect(best?.depth).toBeGreaterThanOrEqual(10);
    // A draw: White is not winning (the engine's drifting score stays far from a won ending).
    expect(best?.score.kind).toBe("cp");
    expect(best?.score.value).toBeLessThan(300);
    // Reached, and a final evaluation, only for a search that reached the chosen depth;
    // otherwise the time was up.
    const recorded = evals[positionKey(FORTRESS)];
    expect(reached).toBe((best?.depth ?? 0) >= 22);
    if (reached) {
      expect(recorded?.final).toBe(true);
      expect(timeUp).toBeNull();
    } else {
      expect(recorded?.final).toBeUndefined();
      expect(timeUp).toEqual({ limitMs: FORTRESS_LIMIT_MS, depth: 22 });
    }
    expect(engines).toHaveLength(1);
  },
  40_000,
);

/**
 * The analysis time limit with the REAL Stockfish 19, at the sizes the app
 * gives analysis on this computer (engine/resources.ts). The wrong-bishop
 * fortress: White Kf2, Bd3, Ph6, Black Kf7. A draw: the promotion square h8 is
 * a dark corner and the bishop on d3 is light-squared, so it can never control
 * h8 (the wrong bishop), and Black's king holds the corner. Searched to the
 * default depth 22 it took 0.29 s on one thread, 4.1 s on 4, 52 s on 8 and
 * over a minute on 12 (the owner's measurements, 2026-12-21). Whatever this
 * computer is, the shown search ends within the time limit, with its lines;
 * a final evaluation only if it did reach depth 22.
 *
 * The app's limit is a minute on a computer (TIME_LIMIT_MS). This test gives
 * the analysis 15 s instead (`timeLimitMs`), so that it runs in under 20 s:
 * the rule is the same at any length, and analysis.test.ts checks the minute
 * itself with a fake engine. Skipped when Stockfish is not downloaded; CI
 * always has it.
 */
import { expect, it, vi } from "vitest";
import { engineSizes } from "@/engine/resources";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import { NodeTransport, stockfishAvailable, thisComputer } from "@/test/nodeStockfish";
import { addAnalysisViewer, startAnalysis, useAnalysisStore } from "./analysis";
import { positionKey } from "./moveQuality";

const FORTRESS = "8/5k2/7P/8/8/3B4/5K2/8 w - - 0 1";
const LIMIT_MS = 15_000;

/** Stockfish, saying when it was told to quit. */
class Closing extends NodeTransport {
  closed = false;
  override async stop(): Promise<void> {
    this.closed = true;
    await super.stop();
  }
}

it.skipIf(!stockfishAvailable)(
  "the wrong-bishop fortress to depth 22 ends within the time limit, its lines kept",
  async () => {
    useSettingsStore.setState({
      settings: { ...DEFAULT_SETTINGS, analysisDepth: 22, showEngineLines: true, engineLineCount: 2 },
    });
    const sizes = engineSizes(thisComputer(), "analysis");
    const engines: Closing[] = [];
    const stop = startAnalysis({
      engine: () => ({ id: 1, name: "Stockfish 19" }),
      createTransport: () => {
        const engine = new Closing();
        engines.push(engine);
        return engine;
      },
      subscribeEngine: () => () => undefined,
      sizes: async () => sizes,
      timeLimitMs: LIMIT_MS,
    });
    useAnalysisStore.setState({ board: { startFen: FORTRESS, moves: [], fen: FORTRESS } });
    const started = performance.now();
    const leave = addAnalysisViewer();
    try {
      // Generous: the engine's start and its answer to the stop on a busy test machine.
      const bound = LIMIT_MS + 5_000;
      await vi.waitFor(() => expect(useAnalysisStore.getState().finished).toBe(true), {
        timeout: bound,
        interval: 50,
      });
      const took = performance.now() - started;
      expect(took, `${sizes.threads} threads and ${sizes.hashMb} MB`).toBeLessThan(bound);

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
        expect(timeUp).toEqual({ limitMs: LIMIT_MS, depth: 22 });
      }
      expect(engines).toHaveLength(1);
    } finally {
      leave();
      stop();
      await vi.waitFor(() => expect(engines.every((e) => e.closed)).toBe(true));
    }
  },
  40_000,
);

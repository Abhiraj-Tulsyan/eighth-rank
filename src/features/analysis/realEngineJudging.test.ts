/**
 * Move feedback with the REAL Stockfish 19 and real timing, replaying the
 * opening of a game the owner played as Black against level 4 (2026-12-10),
 * when the app was said to mark every move "excellent".
 *
 * After 6...Nxe5 7.a4 Black is a whole knight up (White did not take back on
 * e5). 7...Be7 leaves that knight where 8.dxe5 takes it, so the extra piece is
 * gone: by the bands (BANDS in moveQuality.ts) that loss of winning chances is
 * a blunder.
 */
import { afterEach, expect, it } from "vitest";
import { engineSizes } from "@/engine/resources";
import type { SquareName } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { gameFromPgn } from "@/features/game/pgn";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import { NodeTransport, stockfishAvailable, thisComputer } from "@/test/nodeStockfish";
import { addAnalysisViewer, startAnalysis, useAnalysisStore } from "./analysis";
import { judgeGame } from "./moveQuality";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanup) c();
  cleanup = [];
});

it.skipIf(!stockfishAvailable)(
  "marks a real blunder as a blunder, and not every move the same",
  async () => {
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, showEvalBar: true, analysisDepth: 18 } });
    useAnalysisStore.setState({ evals: {}, judgements: {} });
    const moves = gameFromPgn(
      "1. d4 d5 2. Nd2 Nf6 3. g3 e6 4. Ngf3 c6 5. Ne5 Nbd7 6. Bg2 Nxe5 7. a4 Be7 8. dxe5",
    ).moves;
    const stop = startAnalysis({
      engine: () => ({ id: 1, name: "Stockfish 19" }),
      createTransport: () => new NodeTransport(),
      subscribeEngine: () => () => undefined,
      // Analysis's threads and memory on this computer, as the app gives them.
      sizes: async () => engineSizes(thisComputer(), "analysis"),
    });
    cleanup.push(stop, addAnalysisViewer());
    useGameStore.getState().startGame({ color: "black", level: 4 });

    for (const [i, move] of moves.entries()) {
      const s = useGameStore.getState();
      if (i % 2 === 0) {
        s.applyComputerMove(move.uci, s.generation);
        await sleep(2000); // the player thinks
      } else {
        s.tryMove(move.uci.slice(0, 2) as SquareName, move.uci.slice(2, 4) as SquareName);
        await sleep(700); // level 4 answers after at least 0.7 s
      }
    }
    await sleep(2000);

    const { game } = useGameStore.getState();
    const marks = judgeGame(game, useAnalysisStore.getState().judgements, "black");
    const be7 = game.moves.findIndex((m) => m.san === "Be7");
    expect(marks[be7]).toBe("blunder");
    const blackMarks = marks.filter((m) => m !== null);
    expect(blackMarks.length).toBeGreaterThanOrEqual(5);
    expect(new Set(blackMarks).size).toBeGreaterThan(1);
  },
  90_000,
);

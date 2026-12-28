import { useEffect } from "react";
import { useAppStore } from "@/app/appStore";
import { useEngineStore } from "@/engine/engineStore";
import { useGameStore } from "@/features/game/gameStore";
import { startComputerOpponent } from "@/features/play/computerOpponent";
import { commands } from "@/lib/bindings";

/** Only search while Play is visible. The desktop opponent guards against stale replies. */
export function usePhoneOpponent(enabled: boolean) {
  const maia = useGameStore((s) => s.maia !== null);
  useEffect(() => {
    if (!enabled) return;
    let stop: (() => void) | undefined;
    function sync() {
      stop?.();
      stop = undefined;
      if (document.hidden) return;
      let active = true;
      let stopMoves: (() => void) | undefined;
      const start = async () => {
        if (maia) {
          // Maia needs no engine: Stockfish starts only to judge (PhoneAnalysis.tsx).
          useGameStore.getState().setEngineError(null);
          stopMoves = startComputerOpponent({ getConnection: () => null, subscribeEngine: () => () => {} });
          return;
        }
        const cached = useAppStore.getState().engines;
        const engines = cached.length ? cached : await commands.enginesList();
        useAppStore.setState({ engines });
        const engine = engines.find((e) => e.isBundled);
        if (!active) return;
        if (!engine) throw new Error("Stockfish unavailable");
        await useEngineStore.getState().start(engine.id, engine.name);
        if (!active) return;
        const { connection } = useEngineStore.getState();
        if (!connection) throw new Error("Stockfish unavailable");
        useGameStore.getState().setEngineError(null);
        stopMoves = startComputerOpponent({
          getConnection: () => connection,
          subscribeEngine: () => () => {},
          stockfishOnly: true,
        });
      };
      void start().catch(() => {
        if (!active) return;
        useGameStore.getState().setEngineError("Reopen Play to restart Stockfish.");
        // A new game and a take-back clear that sentence, so they start Stockfish again.
        stopMoves = useGameStore.subscribe((s) => s.engineError === null && sync());
      });
      stop = () => {
        active = false;
        stopMoves?.();
        void useEngineStore.getState().stop();
      };
    }
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      document.removeEventListener("visibilitychange", sync);
      stop?.();
    };
  }, [enabled, maia]);
}

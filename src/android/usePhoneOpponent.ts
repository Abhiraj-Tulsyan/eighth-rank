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
    /**
     * A new game, a take-back and a move start a Stockfish that is gone again: they clear the reason.
     * Not a game against Maia, which needs none: this effect then runs again for it.
     */
    const again = (gone: () => boolean) =>
      useGameStore.subscribe((s) => s.engineError === null && s.maia === null && gone() && sync());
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
        // It can also end by itself during the game. First, so that this one never gets the next move.
        const stopWatching = again(() => useEngineStore.getState().connection !== connection);
        const stopPlaying = startComputerOpponent({
          getConnection: () => connection,
          subscribeEngine: () => () => {},
          stockfishOnly: true,
        });
        stopMoves = () => {
          stopWatching();
          stopPlaying();
        };
      };
      void start().catch(() => {
        if (!active) return;
        useGameStore.getState().setEngineError("Reopen Play to restart Stockfish.");
        stopMoves = again(() => true);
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

import { useEffect } from "react";
import { useAppStore } from "@/app/appStore";
import { useEngineStore } from "@/engine/engineStore";
import { useGameStore } from "@/features/game/gameStore";
import { startComputerOpponent } from "@/features/play/computerOpponent";
import { commands } from "@/lib/bindings";

/** Only search while Play is visible. The desktop opponent guards against stale replies. */
export function usePhoneOpponent(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let stop: (() => void) | undefined;
    /** True while this hook's own "could not start" message is showing. */
    let failed = false;
    function sync() {
      stop?.();
      stop = undefined;
      failed = false;
      if (document.hidden) return;
      let active = true;
      let stopMoves: (() => void) | undefined;
      const start = async () => {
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
        });
      };
      void start().catch(() => {
        if (!active) return;
        failed = true;
        useGameStore.getState().setEngineError("Reopen Play to restart Stockfish.");
      });
      stop = () => {
        active = false;
        stopMoves?.();
        void useEngineStore.getState().stop();
      };
    }
    document.addEventListener("visibilitychange", sync);
    // A new game or a take-back clears the message: then Stockfish is started again.
    // If it still cannot start, the message comes back.
    const unsubscribeGame = useGameStore.subscribe((state, previous) => {
      if (failed && previous.engineError !== null && state.engineError === null) sync();
    });
    sync();
    return () => {
      unsubscribeGame();
      document.removeEventListener("visibilitychange", sync);
      stop?.();
    };
  }, [enabled]);
}

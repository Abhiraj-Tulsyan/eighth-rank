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
    function sync() {
      stop?.();
      stop = undefined;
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
        await connection.configure({ Threads: 2 });
        if (!active) return;
        useGameStore.getState().setEngineError(null);
        stopMoves = startComputerOpponent({
          getConnection: () => connection,
          subscribeEngine: () => () => {},
        });
      };
      void start().catch(() => {
        if (active) useGameStore.getState().setEngineError("Reopen Play to restart Stockfish.");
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
  }, [enabled]);
}

import { Alert } from "@mantine/core";
import { useEffect, useState } from "react";
import { useAppStore } from "@/app/appStore";
import { createTransport } from "@/engine/engineStore";
import { AnalysisBoardPage } from "@/features/analysis/AnalysisPage";
import { startAnalysis, useAnalysisStore } from "@/features/analysis/analysis";
import { useGameStore } from "@/features/game/gameStore";
import { commands } from "@/lib/bindings";

export function usePhoneAnalysis(enabled: boolean) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const broken = useAnalysisStore((s) => s.status === "error") || failed;
  // A new game or a take-back starts it again, as it does the opponent's (usePhoneOpponent.ts).
  useEffect(() => {
    if (!enabled || !broken) return;
    return useGameStore.subscribe((s, before) => {
      if (s.generation !== before.generation) setAttempt((n) => n + 1);
    });
  }, [enabled, broken]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` starts it again
  useEffect(() => {
    if (!enabled) return;
    setFailed(false);
    let closed = false;
    let stop: (() => void) | undefined;
    let dispose: (() => void) | undefined;
    const start = async () => {
      const cached = useAppStore.getState().engines;
      const engines = cached.length ? cached : await commands.enginesList();
      if (closed) return;
      useAppStore.setState({ engines });
      const engine = engines.find((e) => e.isBundled);
      if (!engine) {
        setFailed(true);
        return;
      }
      function sync() {
        stop?.();
        stop = undefined;
        if (document.hidden || !engine) return;
        stop = startAnalysis({
          engine: () => engine,
          createTransport,
          subscribeEngine: () => () => {},
        });
      }
      document.addEventListener("visibilitychange", sync);
      sync();
      dispose = () => {
        document.removeEventListener("visibilitychange", sync);
        stop?.();
      };
    };
    void start().catch(() => {
      if (!closed) setFailed(true);
    });
    return () => {
      closed = true;
      dispose?.();
    };
  }, [enabled, attempt]);
  return enabled && failed;
}

export function PhoneAnalysis() {
  const failed = usePhoneAnalysis(true);
  if (failed) return <Alert color="red">Stockfish could not start. Reopen Analysis to try again.</Alert>;
  return <AnalysisBoardPage phone />;
}

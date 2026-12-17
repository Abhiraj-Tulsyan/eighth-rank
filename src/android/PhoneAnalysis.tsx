import { Alert } from "@mantine/core";
import { useEffect, useState } from "react";
import { useAppStore } from "@/app/appStore";
import { createTransport } from "@/engine/engineStore";
import { AnalysisBoardPage } from "@/features/analysis/AnalysisPage";
import { startAnalysis } from "@/features/analysis/analysis";
import { commands } from "@/lib/bindings";

export function usePhoneAnalysis(enabled: boolean) {
  const [failed, setFailed] = useState(false);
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
          threads: 2,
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
  }, [enabled]);
  return enabled && failed;
}

export function PhoneAnalysis() {
  const failed = usePhoneAnalysis(true);
  if (failed) return <Alert color="red">Stockfish could not start. Reopen Analysis to try again.</Alert>;
  return <AnalysisBoardPage phone />;
}

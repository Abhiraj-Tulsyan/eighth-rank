import { createRootRoute, Outlet } from "@tanstack/react-router";
import { useEffect } from "react";
import { AppLayout } from "@/app/AppLayout";
import { useAppStore } from "@/app/appStore";
import { DatabaseErrorScreen, LoadingScreen, StartupErrorScreen } from "@/app/ErrorScreens";
import { createTransport, engineDisplayName, useEngineStore } from "@/engine/engineStore";
import { startAnalysis } from "@/features/analysis/analysis";
import { startAutosave } from "@/features/games/savedGames";
import { startComputerOpponent } from "@/features/play/computerOpponent";

/** Background services: the computer's moves, automatic saving and live analysis. */
function GameServices() {
  useEffect(() => {
    const stopComputer = startComputerOpponent({
      getConnection: () => useEngineStore.getState().connection,
      // Only a new or lost engine matters here, not every line of its log.
      subscribeEngine: (listener) =>
        useEngineStore.subscribe((s, prev) => {
          if (s.connection !== prev.connection) listener();
        }),
    });
    const stopAutosave = startAutosave({
      engineName: () => {
        const { engines } = useAppStore.getState();
        return engineDisplayName(
          useEngineStore.getState().status,
          engines.find((e) => e.isBundled)?.name ?? engines[0]?.name,
        );
      },
    });
    const stopAnalysis = startAnalysis({
      engine: () => {
        const { engines } = useAppStore.getState();
        return engines.find((e) => e.isBundled) ?? engines[0] ?? null;
      },
      createTransport,
      subscribeEngine: (listener) => useAppStore.subscribe(listener),
      threads: Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2))),
    });
    return () => {
      stopComputer();
      stopAutosave();
      stopAnalysis();
    };
  }, []);
  return null;
}

function RootLayout() {
  const info = useAppStore((s) => s.info);
  const startupError = useAppStore((s) => s.startupError);

  useEffect(() => {
    void useAppStore.getState().start();
  }, []);

  if (startupError) return <StartupErrorScreen message={startupError} />;
  if (!info) return <LoadingScreen />;
  if (!info.database.ok) return <DatabaseErrorScreen info={info} />;
  return (
    <AppLayout>
      <GameServices />
      <Outlet />
    </AppLayout>
  );
}

export const Route = createRootRoute({ component: RootLayout });

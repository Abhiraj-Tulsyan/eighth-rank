import { createRootRoute, Outlet } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { AppLayout } from "@/app/AppLayout";
import { useAppStore } from "@/app/appStore";
import { DatabaseErrorScreen, LoadingScreen, StartupErrorScreen } from "@/app/ErrorScreens";
import { createTransport, engineDisplayName, useEngineStore } from "@/engine/engineStore";
import { analysisEngine, startAnalysis } from "@/features/analysis/analysis";
import { startAutosave } from "@/features/games/savedGames";
import { startOnlineService } from "@/features/online/onlineService";
import { startComputerOpponent } from "@/features/play/computerOpponent";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { checkSoundAtStart } from "@/features/sound/soundCheck";

/** Background services: the computer's moves, automatic saving, live analysis and online play. */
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
    const stopAnalysis = startAnalysis({
      engine: () =>
        analysisEngine(useAppStore.getState().engines, useSettingsStore.getState().settings.analysisEngineId),
      createTransport,
      subscribeEngine: (listener) => {
        const stopApp = useAppStore.subscribe(listener);
        const stopSettings = useSettingsStore.subscribe((s, prev) => {
          if (s.settings.analysisEngineId !== prev.settings.analysisEngineId) listener();
        });
        return () => {
          stopApp();
          stopSettings();
        };
      },
    });
    return () => {
      stopComputer();
      stopAnalysis();
    };
  }, []);
  return null;
}

/** Saves the games. Not a part of the layout: a required update takes that away (AppLayout.tsx), never these. */
function SavingServices() {
  useEffect(() => {
    const stopAutosave = startAutosave({
      engineName: () => {
        const { engines } = useAppStore.getState();
        return engineDisplayName(
          useEngineStore.getState().status,
          engines.find((e) => e.isBundled)?.name ?? engines[0]?.name,
        );
      },
    });
    // Online play: flag claims, saving its games, the game saved to return to.
    const stopOnline = startOnlineService();
    return () => {
      stopAutosave();
      stopOnline();
    };
  }, []);
  return null;
}

/** Checks run once at start; a problem is offered as an error report (soundCheck.ts). */
function StartupChecks() {
  const loaded = useSettingsStore((s) => s.loaded);
  const done = useRef(false);
  useEffect(() => {
    if (!loaded || done.current) return;
    done.current = true;
    void checkSoundAtStart(useSettingsStore.getState().settings.soundEnabled);
  }, [loaded]);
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
    <>
      <SavingServices />
      <AppLayout>
        <GameServices />
        <StartupChecks />
        <Outlet />
      </AppLayout>
    </>
  );
}

export const Route = createRootRoute({ component: RootLayout });

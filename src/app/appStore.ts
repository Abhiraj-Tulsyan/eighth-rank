import { create } from "zustand";
import { useEngineStore } from "@/engine/engineStore";
import { askForBoard } from "@/features/games/deleteGame";
import { fromRecord } from "@/features/games/savedGames";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useUpdateStore } from "@/features/updates/updateStore";
import { type AppInfo_Serialize, commands, type EngineRecord } from "@/lib/bindings";

interface AppStore {
  info: AppInfo_Serialize | null;
  /** Set if the app could not even ask the backend for its state. */
  startupError: string | null;
  engines: EngineRecord[];
  started: boolean;
  /** Runs once: app info → settings (→ the start-up update check) → engines → start the default engine. */
  start(): Promise<void>;
}

function message(err: unknown): string {
  if (typeof err === "object" && err !== null && "message" in err) return String(err.message);
  return String(err);
}

export const useAppStore = create<AppStore>()((set, get) => ({
  info: null,
  startupError: null,
  engines: [],
  started: false,

  async start() {
    if (get().started) return;
    set({ started: true });
    // The window can be used meanwhile: a game opened or begun before the last one is read stays.
    const board = askForBoard(null);

    let info: AppInfo_Serialize;
    try {
      info = await commands.appInfo();
    } catch (err) {
      set({ startupError: `The app could not start: ${message(err)}` });
      return;
    }
    set({ info });
    // Without a healthy database the UI shows an explanation and does nothing else.
    if (!info.database.ok) return;

    try {
      await useSettingsStore.getState().load();
      // In the background, once per start, if the setting allows it.
      void useUpdateStore.getState().checkOnStart();
      const engines = await commands.enginesList();
      set({ engines });
      const engine = engines.find((e) => e.isBundled) ?? engines[0];
      if (engine) void useEngineStore.getState().start(engine.id, engine.name);
      const unfinished = await commands.gamesLatestUnfinished(null);
      // Only games against the computer are resumed (the free board starts empty).
      if (unfinished && unfinished.mode === "vs_engine") {
        try {
          board.put(fromRecord(unfinished));
        } catch (err) {
          console.warn("the last unfinished game could not be restored:", err);
        }
      }
    } catch (err) {
      set({ startupError: `The app could not load its data: ${message(err)}` });
    }
  },
}));

/** For tests: forget everything so `start()` runs again. */
export function resetAppStore(): void {
  useAppStore.setState({ info: null, startupError: null, engines: [], started: false });
}

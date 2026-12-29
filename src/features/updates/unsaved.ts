/**
 * An update closes the app, so a game that is not saved yet comes first: shared by the computer's
 * update (updateStore.ts) and the phone's (PhoneUpdate.tsx). A computer's update also waits for what
 * closing would cut short (`goingOn`).
 */
import { useAutosaveStore } from "@/features/games/savedGames";
import { callOpen, useCallStore } from "@/features/online/callStore";
import { useOnlineSaves } from "@/features/online/onlineService";
import { onlineGameInProgress, useOnlineStore } from "@/features/online/onlineStore";
import { useClassroom, useSessionInProgress } from "@/features/sessions/classroom";

/** Until when an update must wait, in words: an online game, a session or a call goes on (online-play.md §10). */
export function goingOn(): string | null {
  if (onlineGameInProgress(useOnlineStore.getState())) return "until your online game is over";
  if (useClassroom.getState().phase !== "idle") return "until you leave the session";
  return callOpen(useCallStore.getState()) ? "until your call is over" : null;
}
export function useGoingOn(): string | null {
  useOnlineStore(onlineGameInProgress);
  useSessionInProgress();
  useCallStore(callOpen);
  return goingOn();
}

export const UNSAVED = "A game is not saved yet, and an update closes 8th Rank.";

type Local = ReturnType<typeof useAutosaveStore.getState>;
type Online = ReturnType<typeof useOnlineSaves.getState>;
const localUnsaved = (s: Local) => !!s.error || s.unsavedPrevious > 0;
const onlineUnsaved = (s: Online) => s.unsaved > 0;

/** A game could not be saved, and only Retry save, or its next move, saves it. */
export const unsavedGame = () =>
  localUnsaved(useAutosaveStore.getState()) || onlineUnsaved(useOnlineSaves.getState());
export function useUnsavedGame(): boolean {
  const local = useAutosaveStore(localUnsaved);
  const online = useOnlineSaves(onlineUnsaved);
  return local || online;
}

/** A save is running, on the board or online: it ends as saved, or as one that failed. */
const saving = () => useAutosaveStore.getState().saving || useOnlineSaves.getState().saving;
export function useSaving(): boolean {
  const local = useAutosaveStore((s) => s.saving);
  const online = useOnlineSaves((s) => s.saving);
  return local || online;
}
/** Resolves once no save is running. */
export const savesDone = () =>
  new Promise<void>((done) => {
    const look = () => {
      if (saving()) return;
      for (const off of stop) off();
      done();
    };
    const stop = [useAutosaveStore, useOnlineSaves].map((store) => store.subscribe(look));
    look();
  });

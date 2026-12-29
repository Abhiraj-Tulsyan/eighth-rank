import { type LoadedGame, useGameStore } from "@/features/game/gameStore";
import { holdOnlineSaves, onlineRestored } from "@/features/online/onlineService";
import { gameOpen, useOnlineStore } from "@/features/online/onlineStore";
import { commands } from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";
import { fromRecord, holdLocalSaves, useAutosaveStore } from "./savedGames";

type Deleted = { id: string; onlineGameId?: string | null };
/** The deletions running now, by the game's id: asked for twice, a game is deleted once. */
const running = new Map<string, Promise<void>>();
/** The game being opened (`openSavedGame`), until another one is, or it is deleted. */
let opening: { id: string } | null = null;
onTestReset(() => {
  running.clear();
  opening = null;
});

/**
 * Deletes a game from Games, with no save of it running or beginning meanwhile: neither a save, its
 * board nor Retry save may bring it back. When it cannot be deleted (this throws), nothing is lost:
 * what waited to be saved still is. `phone`: as for `gameOpen`.
 */
export function deleteGame(game: Deleted, phone = false): Promise<void> {
  const deletion = running.get(game.id) ?? remove(game, phone).finally(() => running.delete(game.id));
  running.set(game.id, deletion);
  return deletion;
}

async function remove(game: Deleted, phone: boolean): Promise<void> {
  if (game.onlineGameId) {
    // Asked for while the app was starting: its board can still come back, and would save it again.
    await onlineRestored();
    if (gameOpen(useOnlineStore.getState(), game.onlineGameId, phone))
      throw new Error("This online game is still open. Finish it and leave its board first.");
  }
  // Being opened, before or while it is deleted: dropped.
  const dropOpening = () => {
    if (opening?.id === game.id) opening = null;
  };
  dropOpening();
  const releases = await Promise.all([holdLocalSaves(game.id), holdOnlineSaves(game.onlineGameId)]);
  let deleted = false;
  try {
    await commands.gamesDelete(game.id);
    deleted = true;
    dropOpening();
  } finally {
    for (const release of releases) release(deleted);
  }
}

/**
 * Puts a saved game on the board, as it is now: what waits to be saved of it (a resignation, say) is
 * saved first, so an older copy never takes its place. False when another game was opened or begun
 * meanwhile, this one was deleted, or `stopOpening`. Throws when it cannot be read, or its last change
 * cannot be saved (on the board already, it is simply shown there, with Retry save).
 */
export async function openSavedGame(id: string): Promise<boolean> {
  const mine = { id };
  opening = mine;
  const { gameSerial, game } = useGameStore.getState();
  const wanted = () => {
    const board = useGameStore.getState();
    // An empty free board is no game begun: a deleted game leaves one.
    const empty = board.mode === "two_player" && !board.game.moves.length;
    return opening === mine && (board.gameSerial === gameSerial || empty);
  };
  let loaded: LoadedGame | null = null;
  try {
    await running.get(id)?.catch(() => {});
    if (await useAutosaveStore.getState().settle(id)) loaded = fromRecord(await commands.gamesGet(id));
    else if (useGameStore.getState().savedId !== id)
      throw new Error("Its last change is not saved yet. Press Retry save first.");
  } catch (err) {
    if (wanted()) throw err;
  }
  if (!wanted()) return false;
  opening = null;
  const board = useGameStore.getState();
  // On the board already, and played on while it was read (the computer moved): the board is newer.
  if (loaded && (board.savedId !== id || board.game === game)) board.loadGame(loaded);
  return true;
}

/** The game being opened is not wanted any more (Cancel on a phone). */
export function stopOpening() {
  opening = null;
}

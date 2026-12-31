import { type LoadedGame, useGameStore } from "@/features/game/gameStore";
import { holdOnlineSaves, onlineRestored } from "@/features/online/onlineService";
import { boardsShown, gameOpen, useOnlineStore } from "@/features/online/onlineStore";
import { commands } from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";
import { fromRecord, holdLocalSaves, useAutosaveStore } from "./savedGames";

type Deleted = { id: string; onlineGameId?: string | null };
/** The deletions running now, by the game's id: asked for twice, a game is deleted once. */
const running = new Map<string, Promise<void>>();
/**
 * The saved game asked for last (null: the one the app starts with), and the board as it was then.
 * One at a time: another one, its deletion, or leaving the list it was chosen in drops it.
 */
let opening: { id: string | null; board: string } | null = null;
/** Games deleted since the app was opened: the answer to an older question can still hold one. */
const gone = new Set<string>();
/** The game on the board, and what was done there: a deletion that clears it is not the person's doing. */
const boardNow = () => {
  const { gameSerial, acts } = useGameStore.getState();
  return `${gameSerial} ${acts}`;
};
onTestReset(() => {
  running.clear();
  opening = null;
  gone.clear();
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
    gone.add(game.id);
    dropOpening();
  } finally {
    // A deleted game leaves the board: another one being opened is for the empty board then.
    const { board } = opening ?? {};
    const same = board === boardNow();
    for (const release of releases) release(deleted);
    if (opening && same) opening.board = boardNow();
  }
}

/**
 * Asks for the board, for a saved game still to be read. The answer puts the game there, and is false
 * when it is not wanted any more: whatever was done on the board, opened or begun since then stays.
 * A game on the board already goes on as it stands (read again, its clock would get time back), and
 * the computer is asked again when it could not move.
 */
export function askForBoard(id: string | null) {
  const mine = { id, board: boardNow() };
  opening = mine;
  const wanted = () => opening === mine && mine.board === boardNow();
  const put = (loaded: LoadedGame | null): boolean => {
    if (!wanted() || (loaded && gone.has(loaded.id))) return false;
    opening = null;
    const board = useGameStore.getState();
    // A clock that ran out ends the game on the board, also when another one takes its place.
    board.checkFlag();
    if (loaded && board.savedId !== loaded.id) {
      board.loadGame(loaded);
      // At the start the app does it, not a person: an update pressed meanwhile goes in (`playedSince`).
      if (id === null) useGameStore.setState({ acts: board.acts });
    } else if (board.engineError) board.setEngineError(null);
    return true;
  };
  return { wanted, put };
}

/**
 * Puts a saved game on the board, as it is now: what waits to be saved of it (a resignation, say) is
 * saved first, so an older copy never takes its place. False when it is not wanted any more
 * (`askForBoard`). Throws when it cannot be read, or its last change cannot be saved (on the board
 * already, it is simply shown there, with Retry save).
 */
export async function openSavedGame(id: string): Promise<boolean> {
  const { wanted, put } = askForBoard(id);
  let loaded: LoadedGame | null = null;
  try {
    await running.get(id)?.catch(() => {});
    if (useGameStore.getState().savedId !== id) {
      if (!(await useAutosaveStore.getState().settle(id)))
        throw new Error("Its last change is not saved yet. Press Retry save first.");
      loaded = fromRecord(await commands.gamesGet(id));
    }
  } catch (err) {
    if (wanted()) throw err;
  }
  if (!put(loaded)) return false;
  // Play shows this game now, whose clock runs: the online boards go on without being shown.
  if (boardsShown(useOnlineStore.getState())) useOnlineStore.setState({ hidden: true });
  return true;
}

/**
 * Reads a saved game for Analysis, which leaves the board on Play as it is. Null when it is not
 * wanted any more: another game was chosen since, here or for the board, or this one was deleted.
 */
export async function readSavedGame(id: string): Promise<LoadedGame | null> {
  const { wanted } = askForBoard(id);
  try {
    const loaded = fromRecord(await commands.gamesGet(id));
    return wanted() ? loaded : null;
  } catch (err) {
    if (wanted()) throw err;
    return null;
  }
}

/** The game chosen from a list is not wanted any more: the list was left, or Cancel pressed. */
export function stopOpening() {
  if (opening?.id) opening = null;
}

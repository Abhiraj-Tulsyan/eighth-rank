import { holdOnlineSaves } from "@/features/online/onlineService";
import { commands } from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";
import { holdLocalSaves } from "./savedGames";

type Deleted = { id: string; onlineGameId?: string | null };
/** The deletions running now, by the game's id: asked for twice, a game is deleted once. */
const running = new Map<string, Promise<void>>();
onTestReset(() => running.clear());

/**
 * Deletes a game from Games, with no save of it running or beginning meanwhile: neither a save, its
 * board nor Retry save may bring it back. When it cannot be deleted (this throws), nothing is lost:
 * what waited to be saved still is.
 */
export function deleteGame(game: Deleted): Promise<void> {
  const deletion = running.get(game.id) ?? remove(game).finally(() => running.delete(game.id));
  running.set(game.id, deletion);
  return deletion;
}

async function remove(game: Deleted): Promise<void> {
  const releases = await Promise.all([holdLocalSaves(game.id), holdOnlineSaves(game.onlineGameId)]);
  let deleted = false;
  try {
    await commands.gamesDelete(game.id);
    deleted = true;
  } finally {
    for (const release of releases) release(deleted);
  }
}

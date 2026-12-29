import { holdOnlineSaves } from "@/features/online/onlineService";
import { commands } from "@/lib/bindings";
import { holdLocalSaves } from "./savedGames";

/**
 * Deletes a game from Games, with no save of it running or beginning meanwhile: neither a save, its
 * board nor Retry save may bring it back. When it cannot be deleted (this throws), nothing is lost:
 * what waited to be saved still is.
 */
export async function deleteGame(game: { id: string; onlineGameId?: string | null }): Promise<void> {
  const releases = await Promise.all([holdLocalSaves(game.id), holdOnlineSaves(game.onlineGameId)]);
  let deleted = false;
  try {
    await commands.gamesDelete(game.id);
    deleted = true;
  } finally {
    for (const release of releases) release(deleted);
  }
}

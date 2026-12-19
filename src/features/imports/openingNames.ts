/**
 * A game's opening by name, from the list Learn → Openings shows (lichess's
 * chess-openings, CC0): the deepest position of the game that ends a named
 * line, so a transposition is named too. Chess.com's own opening address mixes
 * moves into the name, so it is not used.
 */
import type { Game } from "@/features/game/game";
import { gameFromPgn } from "@/features/game/pgn";
import { loadOnce } from "@/features/learn/loadOnce";
import { loadOpenings, type Opening } from "@/features/learn/openings";

/** A position without its move counters: the same position whatever the move number. */
const positionKey = (fen: string) => fen.split(" ").slice(0, 4).join(" ");

export type OpeningNamer = (game: Game) => string | null;

export function openingNamer(openings: readonly Opening[]): OpeningNamer {
  const names = new Map<string, string>();
  for (const opening of openings) {
    const end = gameFromPgn(opening.pgn).moves.at(-1);
    // The first line to reach a position names it (the list is in ECO order).
    if (end && !names.has(positionKey(end.fenAfter))) names.set(positionKey(end.fenAfter), opening.name);
  }
  return (game) => {
    let name: string | null = null;
    for (const move of game.moves) name = names.get(positionKey(move.fenAfter)) ?? name;
    return name;
  };
}

/** The namer for the bundled list, made once (the list is read when first needed). */
export const loadOpeningNamer = loadOnce(async () => openingNamer(await loadOpenings()));

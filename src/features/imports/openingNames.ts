/**
 * A game's opening by name, from the list Learn → Openings shows (lichess's
 * chess-openings, CC0): the deepest position of the game that ends a named
 * line, so a transposition is named too. Chess.com's own opening address mixes
 * moves into the name, so it is not used.
 */
import { Chess } from "chessops/chess";
import { makeFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import type { Game } from "@/features/game/game";
import { loadOnce } from "@/features/learn/loadOnce";
import { loadOpenings, type Opening } from "@/features/learn/openings";

/** A position without its move counters: the same position whatever the move number. */
const positionKey = (fen: string) => fen.split(" ").slice(0, 4).join(" ");

/** A line's moves: "1. e4 e5 2. Nf3" → ["e4", "e5", "Nf3"]. */
const movesOf = (pgn: string) => pgn.split(/\s+/).filter((token) => token && !/^\d+\.+$/.test(token));

export type OpeningNamer = (game: Game) => string | null;

export function openingNamer(openings: readonly Opening[]): OpeningNamer {
  const names = new Map<string, string>();
  // The lines share their first moves ("1. e4 e5 2. Nf3" begins hundreds of them): each position
  // on the way is played once and kept, and only a line's end is written out. Replaying every
  // line in full took about a second here and froze a phone's screen for longer during a sync.
  const reached = new Map<string, Chess>();
  for (const opening of openings) {
    let pos = Chess.default();
    let line = "";
    for (const san of movesOf(opening.pgn)) {
      line += ` ${san}`;
      const known = reached.get(line);
      if (known) {
        pos = known;
        continue;
      }
      const move = parseSan(pos, san);
      if (!move) {
        line = "";
        break;
      }
      pos = pos.clone();
      pos.play(move);
      reached.set(line, pos);
    }
    if (!line) continue;
    // Written as a game writes each position (game.ts: makeFen of the position after a move).
    const key = positionKey(makeFen(pos.toSetup()));
    // The first line to reach a position names it (the list is in ECO order).
    if (!names.has(key)) names.set(key, opening.name);
  }
  return (game) => {
    let name: string | null = null;
    for (const move of game.moves) name = names.get(positionKey(move.fenAfter)) ?? name;
    return name;
  };
}

/** The namer for the bundled list, made once (the list is read when first needed). */
export const loadOpeningNamer = loadOnce(async () => openingNamer(await loadOpenings()));

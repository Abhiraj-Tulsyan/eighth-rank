/**
 * World Championship games (see data/README.md): the matches, and each
 * match's games with their basic headers. A game's moves are read only when
 * it is opened.
 */
import type { Game } from "@/features/game/game";
import { gameFromPgn } from "@/features/game/pgn";
import { loadOnce } from "./loadOnce";

export interface MatchInfo {
  year: number;
  /** "Steinitz – Zukertort": the winner first (see data/README.md). */
  title: string;
  /** How many games of the PGN file belong to this match. */
  games: number;
}

export interface ChampionshipGame {
  event: string;
  site: string;
  date: string;
  round: string;
  white: string;
  black: string;
  result: string;
  whiteElo?: number;
  blackElo?: number;
  /** The game as PGN (headers and moves). */
  pgn: string;
}

export interface Match {
  year: number;
  title: string;
  games: ChampionshipGame[];
}

export class ChampionshipDataError extends Error {
  override name = "ChampionshipDataError";
}

const HEADER = /^\[(\w+) "((?:[^"\\]|\\.)*)"\]$/gm;

function headersOf(pgn: string): Map<string, string> {
  const headers = new Map<string, string>();
  for (const [, name, value] of pgn.matchAll(HEADER)) {
    if (name !== undefined && value !== undefined) headers.set(name, value.replace(/\\(.)/g, "$1"));
  }
  return headers;
}

/** A game's basic headers, read from its PGN text; a missing header is a data error. */
export function gameOf(pgn: string): ChampionshipGame {
  const h = headersOf(pgn);
  const text = (name: string) => {
    const value = h.get(name);
    if (!value) throw new ChampionshipDataError(`a game has no ${name} header: ${pgn.slice(0, 120)}`);
    return value;
  };
  const elo = (name: string) => {
    const value = Number(h.get(name));
    return Number.isInteger(value) && value > 0
      ? { [name === "WhiteElo" ? "whiteElo" : "blackElo"]: value }
      : {};
  };
  return {
    event: text("Event"),
    site: text("Site"),
    date: text("Date"),
    round: text("Round"),
    white: text("White"),
    black: text("Black"),
    result: text("Result"),
    ...elo("WhiteElo"),
    ...elo("BlackElo"),
    pgn,
  };
}

/** A games file cut into its games' PGN texts (each game starts with its Event header). */
export function splitGames(pgn: string): string[] {
  return pgn
    .split(/\n(?=\[Event )/)
    .map((g) => g.trim())
    .filter(Boolean);
}

/** Splits the games file into matches, as the index lists them. */
export function parseChampionships(pgn: string, index: readonly MatchInfo[]): Match[] {
  const texts = splitGames(pgn);
  const wanted = index.reduce((sum, m) => sum + m.games, 0);
  if (texts.length !== wanted) {
    throw new ChampionshipDataError(`the index lists ${wanted} games, the file has ${texts.length}`);
  }
  let next = 0;
  return index.map((m) => {
    const games = texts.slice(next, next + m.games).map(gameOf);
    next += m.games;
    return { year: m.year, title: m.title, games };
  });
}

/** "Steinitz" for "Steinitz, William" or "Anand,V"; names without a comma ("Ding Liren") stay whole. */
export function surname(name: string): string {
  const comma = name.indexOf(",");
  return (comma < 0 ? name : name.slice(0, comma)).trim();
}

/** "1886 · Steinitz – Zukertort" */
export function matchLabel(match: Pick<Match, "year" | "title">): string {
  return `${match.year} · ${match.title}`;
}

/** A tiebreak or play-off game: its event is not the match's main event (the first game's). */
export function isTiebreak(match: Match, game: ChampionshipGame): boolean {
  return game.event !== match.games[0]?.event;
}

/** Points per player from the results (1 for a win, ½ each for a draw). */
export function matchScore(match: Match): Map<string, number> {
  const score = new Map<string, number>();
  const add = (name: string, points: number) => score.set(name, (score.get(name) ?? 0) + points);
  for (const g of match.games) {
    const white = surname(g.white);
    const black = surname(g.black);
    const [w, b] = g.result === "1-0" ? [1, 0] : g.result === "0-1" ? [0, 1] : [0.5, 0.5];
    add(white, w);
    add(black, b);
  }
  return score;
}

/** The game's moves, read with the app's PGN reader. */
export function championshipGame(game: ChampionshipGame): Game {
  return gameFromPgn(game.pgn);
}

/** The bundled games, read once (loaded only when the Learn page needs them). */
export const loadChampionships = loadOnce(() =>
  Promise.all([import("./data/world-championships.pgn?raw"), import("./data/world-championships.json")]).then(
    ([pgn, index]) => parseChampionships(pgn.default, index.default),
  ),
);

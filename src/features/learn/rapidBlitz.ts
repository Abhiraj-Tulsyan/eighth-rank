/**
 * World Rapid and World Blitz Championship games (see data/README.md): the
 * editions and their sections (open, women), each section's rounds, and each
 * round's games board by board. A section's games are a file of their own,
 * loaded only when the section is opened; the list of editions is small and
 * loaded with the first of them.
 */
import { ChampionshipDataError, type ChampionshipGame, gameOf, splitGames } from "./championships";
import { type DataLoader, loadOnce } from "./loadOnce";

export type SwissKind = "rapid" | "blitz";
export type SwissGroup = "open" | "women";

/** A round as the index lists it: its name ("Round 1", "Final, game 2") and how many games it has. */
export interface SwissRoundInfo {
  name: string;
  games: number;
}

export interface SwissSectionInfo {
  /** "2025-rapid-open": also the name of its games file. */
  id: string;
  kind: SwissKind;
  group: SwissGroup;
  /** "FIDE World Rapid Championship 2025", as the games' Event header. */
  event: string;
  /** The champion as FIDE reported it (see data/README.md); a shared title names both. */
  champion: string;
  games: number;
  /** In the order of the games file. */
  rounds: SwissRoundInfo[];
}

export interface SwissEdition {
  year: number;
  /** Where it was played: "Doha". */
  site: string;
  sections: SwissSectionInfo[];
}

export interface RapidBlitzIndex {
  editions: SwissEdition[];
}

export interface SwissGame extends ChampionshipGame {
  /** The board it was played on (1 is where the leaders play). */
  board: number;
  /** The round's name, as in the index. */
  roundName: string;
}

export interface SwissRound {
  name: string;
  games: SwissGame[];
}

export interface SwissSection extends Omit<SwissSectionInfo, "rounds"> {
  rounds: SwissRound[];
}

/** The board from a Round header: "5.12" is round 5, board 12. */
function boardOf(round: string): number {
  const board = Number(round.split(".")[1]);
  if (!Number.isInteger(board) || board < 1) throw new ChampionshipDataError(`no board in round "${round}"`);
  return board;
}

/** Splits a section's games file into its rounds, as the index lists them. */
export function parseSection(pgn: string, info: SwissSectionInfo): SwissSection {
  const texts = splitGames(pgn);
  const wanted = info.rounds.reduce((sum, r) => sum + r.games, 0);
  if (texts.length !== wanted || wanted !== info.games) {
    throw new ChampionshipDataError(
      `${info.id}: the index lists ${info.games} games (${wanted} in its rounds), the file has ${texts.length}`,
    );
  }
  let next = 0;
  const rounds = info.rounds.map((r) => {
    const games = texts.slice(next, next + r.games).map((text) => {
      const game = gameOf(text);
      return { ...game, board: boardOf(game.round), roundName: r.name };
    });
    next += r.games;
    return { name: r.name, games };
  });
  return { ...info, rounds };
}

/** The editions and their sections (loaded with the first section shown). */
export const loadRapidBlitzIndex: DataLoader<RapidBlitzIndex> = loadOnce(() =>
  import("./data/rapid-blitz.json").then((index) => index.default as RapidBlitzIndex),
);

/** Each section's games file, a chunk of its own: "./data/rapid-blitz/2025-rapid-open.pgn". */
const FILES = import.meta.glob<string>("./data/rapid-blitz/*.pgn", { query: "?raw", import: "default" });

const sectionLoaders = new Map<string, DataLoader<SwissSection>>();

/** The loader of one section's games: the same loader for the same section, so its games are read once. */
export function sectionLoader(info: SwissSectionInfo): DataLoader<SwissSection> {
  let loader = sectionLoaders.get(info.id);
  if (!loader) {
    const file = FILES[`./data/rapid-blitz/${info.id}.pgn`];
    loader = loadOnce(async () => {
      if (!file) throw new ChampionshipDataError(`no games file for ${info.id}`);
      return parseSection(await file(), info);
    });
    sectionLoaders.set(info.id, loader);
  }
  return loader;
}

/** "Rapid" / "Blitz" */
export const KIND_LABEL: Record<SwissKind, string> = { rapid: "World Rapid", blitz: "World Blitz" };
/** "Open" / "Women" */
export const GROUP_LABEL: Record<SwissGroup, string> = { open: "Open", women: "Women" };

/** "World Rapid 2025 · Open" */
export function sectionLabel(year: number, info: Pick<SwissSectionInfo, "kind" | "group">): string {
  return `${KIND_LABEL[info.kind]} ${year} · ${GROUP_LABEL[info.group]}`;
}

/** Without accents and capitals, so "humpy" finds "Koneru, Humpy" and "zhu" finds "Zhu, Jiner". */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * Every game of the players whose name holds `query` (letters in any case,
 * accents ignored), round by round, board by board. Nothing for fewer than
 * two letters.
 */
export function playerGames(section: SwissSection, query: string): SwissGame[] {
  const wanted = fold(query.trim());
  if (wanted.length < 2) return [];
  return section.rounds.flatMap((r) =>
    r.games.filter((g) => fold(g.white).includes(wanted) || fold(g.black).includes(wanted)),
  );
}

/** "Carlsen, M." for "Carlsen, Magnus"; a name without a comma ("Gukesh D", "Erigaisi Arjun") stays whole. */
export function shortName(name: string): string {
  const comma = name.indexOf(",");
  if (comma < 0) return name.trim();
  const first = name.slice(comma + 1).trim();
  return first ? `${name.slice(0, comma).trim()}, ${first[0]}.` : name.slice(0, comma).trim();
}

/** "1-0", "0-1", "½-½", or "*" when the broadcast has no result. */
export function scoreText(result: string): string {
  return result === "1/2-1/2" ? "½-½" : result;
}

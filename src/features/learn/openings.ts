/**
 * Named openings from lichess's chess-openings list (CC0, see data/README.md):
 * ECO code, name and moves. Browsed by family, the part of the name before
 * the colon ("Sicilian Defense" for "Sicilian Defense: Najdorf Variation").
 */
import type { Color, Game } from "@/features/game/game";
import { gameFromPgn } from "@/features/game/pgn";
import { loadOnce } from "./loadOnce";

export interface Opening {
  /** Line number in the list, from 0 (stable for one version of the data). */
  id: number;
  /** Encyclopaedia of Chess Openings code, e.g. "C60". */
  eco: string;
  name: string;
  /** The name before the colon: "Sicilian Defense". */
  family: string;
  /** The name after the colon ("Najdorf Variation"); empty for the family's own line. */
  variation: string;
  /** The moves as PGN movetext: "1. e4 c5". */
  pgn: string;
}

export interface OpeningFamily {
  name: string;
  openings: Opening[];
}

export class OpeningDataError extends Error {
  override name = "OpeningDataError";
}

/** Reads the tab-separated list (header `eco	name	pgn`, then one opening per line). */
export function parseOpenings(tsv: string): Opening[] {
  const lines = tsv.split(/\r?\n/).filter((line) => line.trim() !== "");
  const [header, ...rows] = lines;
  if (header?.trim() !== "eco\tname\tpgn") throw new OpeningDataError("the opening list has no header");
  return rows.map((row, id) => {
    const [eco = "", name = "", pgn = "", ...extra] = row.split("\t");
    if (!/^[A-E]\d\d$/.test(eco) || !name || !pgn || extra.length > 0) {
      throw new OpeningDataError(`line ${id + 2} of the opening list is not "eco, name, moves": ${row}`);
    }
    const colon = name.indexOf(":");
    return {
      id,
      eco,
      name,
      family: colon < 0 ? name : name.slice(0, colon).trim(),
      variation: colon < 0 ? "" : name.slice(colon + 1).trim(),
      pgn,
    };
  });
}

/** Families in alphabetical order, each with its openings in list order (by ECO code). */
export function groupFamilies(openings: readonly Opening[]): OpeningFamily[] {
  const byName = new Map<string, Opening[]>();
  for (const opening of openings) {
    const list = byName.get(opening.family);
    if (list) list.push(opening);
    else byName.set(opening.family, [opening]);
  }
  return [...byName]
    .map(([name, list]) => ({ name, openings: list }))
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
}

/**
 * Lower case, without accents or punctuation ("Grünfeld", "grunfeld" and "Grunfeld's" all match), and
 * the two words the list spells the American way ("Defense", "Center") found by their British spelling.
 */
export function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/defenc/g, "defens")
    .replace(/centre/g, "center")
    .trim();
}

/**
 * Openings matching `query`: an ECO code or its start ("C60", "c6"), or words
 * that all appear in the name, in any order ("najdorf sicilian").
 */
export function searchOpenings(openings: readonly Opening[], query: string): Opening[] {
  const q = query.trim();
  if (q === "") return [];
  if (/^[a-e]\d{1,2}$/i.test(q)) {
    const code = q.toUpperCase();
    return openings.filter((o) => o.eco.startsWith(code));
  }
  const words = normalize(q).split(" ").filter(Boolean);
  if (words.length === 0) return [];
  return openings.filter((o) => {
    const name = normalize(o.name);
    return words.every((word) => name.includes(word));
  });
}

/** Black's own openings: a defence or a countergambit by name, and the few that are neither. */
const FOR_BLACK =
  /Defense|Countergambit|^(Benko|Duras|Elephant|Englund|Latvian) Gambit|^Queen's Gambit (Accepted|Declined)|^(Queen's|Slav) Indian/;

/** The side an opening is learned for: it is at the bottom of the board when the opening opens. */
export function openingSide(opening: Opening): Color {
  return FOR_BLACK.test(opening.name) ? "black" : "white";
}

/** The opening's moves as a game from the starting position. */
export function openingGame(opening: Opening): Game {
  return gameFromPgn(opening.pgn);
}

/** The bundled list, read once (it is loaded only when the Learn page needs it). */
export const loadOpenings = loadOnce(() =>
  import("./data/openings.tsv?raw").then((data) => parseOpenings(data.default)),
);

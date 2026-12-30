/**
 * The bundled opening list (lichess chess-openings, CC0). Expected counts are
 * read from the data file itself (e.g. `grep -ci najdorf openings.tsv`), and
 * names and codes from the published list.
 */
import { describe, expect, it } from "vitest";
import { INITIAL_FEN } from "@/features/game/game";
import tsv from "./data/openings.tsv?raw";
import {
  groupFamilies,
  loadOpenings,
  normalize,
  OpeningDataError,
  openingGame,
  openingSide,
  parseOpenings,
  searchOpenings,
} from "./openings";

const openings = parseOpenings(tsv);

describe("the opening list", () => {
  it("has every line of lichess's a.tsv … e.tsv: 3,865 openings", () => {
    expect(openings).toHaveLength(3865);
    expect(openings[0]).toEqual({
      id: 0,
      eco: "A00",
      name: "Amar Opening",
      family: "Amar Opening",
      variation: "",
      pgn: "1. Nh3",
    });
    expect(openings.every((o, i) => o.id === i)).toBe(true);
  });

  // All 3,865 lines are replayed: about 10 s on a CI runner with coverage on.
  it("every line replays legally from the starting position, with the same moves as written", () => {
    for (const opening of openings) {
      const game = openingGame(opening);
      expect(game.startFen).toBe(INITIAL_FEN);
      const written = opening.pgn.split(/\s+/).filter((t) => !/^\d+\.$/.test(t));
      expect(
        game.moves.map((m) => m.san),
        opening.name,
      ).toEqual(written);
    }
  }, 60_000);

  it("knows 1. e4 e5 2. Nf3 Nc6 3. Bb5 as the Ruy Lopez, C60", () => {
    const ruy = openings.filter((o) => o.pgn === "1. e4 e5 2. Nf3 Nc6 3. Bb5");
    expect(ruy.map((o) => [o.eco, o.name])).toEqual([["C60", "Ruy Lopez"]]);
  });

  it("splits a name into its family and variation at the colon", () => {
    const najdorf = openings.find((o) => o.name === "Sicilian Defense: Najdorf Variation");
    expect(najdorf).toMatchObject({ eco: "B90", family: "Sicilian Defense", variation: "Najdorf Variation" });
  });

  // The side as chess books group them: a defence, or a gambit that Black offers, is Black's opening.
  it("is learned for the side that chooses it", () => {
    const side = (name: string) => {
      const opening = openings.find((o) => o.name === name);
      return opening ? openingSide(opening) : name;
    };
    for (const name of [
      "Sicilian Defense",
      "Sicilian Defense: Najdorf Variation",
      "French Defense: Advance Variation",
      "King's Indian Defense",
      "Ruy Lopez: Berlin Defense",
      "Queen's Gambit Declined",
      "Queen's Gambit Accepted",
      "Queen's Gambit Declined: Albin Countergambit",
      "Benko Gambit",
      "Latvian Gambit",
      "Englund Gambit",
    ])
      expect(side(name), name).toBe("black");
    for (const name of [
      "Ruy Lopez",
      "Italian Game",
      "Queen's Gambit",
      "King's Gambit",
      "King's Gambit Accepted",
      "Danish Gambit",
      "English Opening",
      "London System",
      "King's Indian Attack",
      "Scotch Game",
      "Vienna Game",
      "Catalan Opening",
    ])
      expect(side(name), name).toBe("white");
  });

  it("refuses a file that is not the opening list", () => {
    expect(() => parseOpenings("A00\tAmar Opening\t1. Nh3")).toThrow(OpeningDataError);
    expect(() => parseOpenings("eco\tname\tpgn\nA00\tAmar Opening")).toThrow(/line 2/);
    expect(() => parseOpenings("eco\tname\tpgn\nZ00\tNowhere\t1. e4")).toThrow(OpeningDataError);
    expect(parseOpenings("eco\tname\tpgn\r\nA00\tAmar Opening\t1. Nh3\r\n\r\n")).toHaveLength(1);
  });

  it("loads once, when first needed", async () => {
    const first = loadOpenings();
    expect(loadOpenings()).toBe(first);
    expect(await first).toHaveLength(3865);
    expect(loadOpenings.current()).toBe(await first); // kept for the next visit, without waiting
  });
});

describe("families", () => {
  const families = groupFamilies(openings);

  it("groups the list into its 149 families, in alphabetical order", () => {
    expect(families).toHaveLength(149);
    const names = families.map((f) => f.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "en")));
    expect(families.reduce((n, f) => n + f.openings.length, 0)).toBe(3865);
  });

  it("keeps a family's openings in list order: the Sicilian Defense has 400", () => {
    const sicilian = families.find((f) => f.name === "Sicilian Defense");
    expect(sicilian?.openings).toHaveLength(400);
    expect(sicilian?.openings[0]).toMatchObject({ eco: "B20", name: "Sicilian Defense", pgn: "1. e4 c5" });
    const ids = sicilian?.openings.map((o) => o.id) ?? [];
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
  });
});

describe("search", () => {
  it("finds every opening with a word in its name, ignoring case", () => {
    expect(searchOpenings(openings, "najdorf")).toHaveLength(33);
    expect(searchOpenings(openings, "NAJDORF sicilian")).toHaveLength(33);
    expect(searchOpenings(openings, "  najdorf  ").every((o) => o.family === "Sicilian Defense")).toBe(true);
  });

  it("ignores accents and apostrophes", () => {
    expect(searchOpenings(openings, "grunfeld")).toHaveLength(113);
    expect(searchOpenings(openings, "Grünfeld")).toHaveLength(113);
    // Names with both words, wherever they are ("Queen's Pawn Game: Liedmann Gambit" too).
    expect(searchOpenings(openings, "queens gambit")).toHaveLength(291);
    expect(searchOpenings(openings, "Queen's gambit")).toHaveLength(291);
    expect(normalize("Queen's Gambit: Grünfeld—Trap!")).toBe("queens gambit grunfeld trap");
  });

  // The list is written in American English: "defense" and "center" are its two words that
  // British English spells otherwise. Counts from the data file, as above.
  it("takes the British spelling as well as the list's own, also while it is typed", () => {
    for (const [british, listed, count] of [
      ["French Defence", "French Defense", 219],
      ["defence kings indian", "defense kings indian", 129],
      ["Caro-Kann Defenc", "Caro-Kann Defens", 111],
      ["Centre Game", "Center Game", 21],
    ] as const) {
      const found = searchOpenings(openings, british);
      expect(found, british).toHaveLength(count);
      expect(found, british).toEqual(searchOpenings(openings, listed));
    }
  });

  it("finds an ECO code, or every code that starts with what was typed", () => {
    expect(searchOpenings(openings, "C60")).toHaveLength(19);
    expect(searchOpenings(openings, "c6")).toHaveLength(92);
    expect(searchOpenings(openings, "c60").every((o) => o.eco === "C60")).toBe(true);
  });

  it("finds nothing for nothing", () => {
    expect(searchOpenings(openings, "")).toEqual([]);
    expect(searchOpenings(openings, "   ")).toEqual([]);
    expect(searchOpenings(openings, "!!")).toEqual([]);
    expect(searchOpenings(openings, "xyzzy")).toEqual([]);
  });
});

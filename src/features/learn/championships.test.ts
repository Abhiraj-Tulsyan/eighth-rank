/**
 * The bundled World Championship games. Match scores are compared with the
 * published results (FIDE / Wikipedia, "World Chess Championship <year>").
 */
import { beforeAll, describe, expect, it } from "vitest";
import { outcomeOf } from "@/features/game/game";
import {
  ChampionshipDataError,
  championshipGame,
  isTiebreak,
  loadChampionships,
  type Match,
  matchLabel,
  matchScore,
  parseChampionships,
  surname,
} from "./championships";

let matches: Match[];
beforeAll(async () => {
  matches = await loadChampionships();
});

const find = (year: number, title?: string) => {
  const found = matches.find((m) => m.year === year && (title === undefined || m.title === title));
  if (!found) throw new Error(`no match in ${year}`);
  return found;
};

describe("the matches", () => {
  it("are the 55 title matches and tournaments from 1886 to 2026, oldest first", () => {
    expect(matches).toHaveLength(55);
    expect(matchLabel(matches[0] as Match)).toBe("1886 · Steinitz – Zukertort");
    expect(matchLabel(matches.at(-1) as Match)).toBe("2026 · Sindarov – Gukesh");
    const years = matches.map((m) => m.year);
    expect(years).toEqual([...years].sort((a, b) => a - b));
    expect(matches.reduce((n, m) => n + m.games.length, 0)).toBe(1175);
  });

  it("name the players of every two-player match as they appear in its games", () => {
    for (const m of matches) {
      if (m.title.startsWith("Tournament")) continue;
      const named = m.title.replace(/ \((PCA|FIDE)\)$/, "").split(" – ");
      const players = new Set(m.games.flatMap((g) => [surname(g.white), surname(g.black)]));
      expect([...players].sort(), matchLabel(m)).toEqual([...named].sort());
    }
  });

  it("name the winner first: the player with more points (a drawn match keeps the champion first)", () => {
    for (const m of matches) {
      if (m.title.startsWith("Tournament")) continue;
      const [first, second] = m.title.replace(/ \((PCA|FIDE)\)$/, "").split(" – ");
      const score = matchScore(m);
      expect(score.get(first ?? "") ?? 0, matchLabel(m)).toBeGreaterThanOrEqual(score.get(second ?? "") ?? 0);
    }
  });

  it("add up to the published scores", () => {
    const score = (year: number) => Object.fromEntries(matchScore(find(year)));
    expect(score(1886)).toEqual({ Steinitz: 12.5, Zukertort: 7.5 });
    expect(score(1927)).toEqual({ Alekhine: 18.5, Capablanca: 15.5 });
    // Published 12½–8½ includes game 2, which Fischer forfeited and which is left out.
    expect(score(1972)).toEqual({ Fischer: 12.5, Spassky: 7.5 });
    expect(score(1984)).toEqual({ Karpov: 25, Kasparov: 23 }); // 48 games, ended without a result
    expect(score(1985)).toEqual({ Kasparov: 13, Karpov: 11 });
    expect(score(2013)).toEqual({ Carlsen: 6.5, Anand: 3.5 });
    expect(score(2018)).toEqual({ Carlsen: 9, Caruana: 6 }); // 6–6, then the rapid tiebreak 3–0
    expect(score(2024)).toEqual({ Gukesh: 7.5, "Ding Liren": 6.5 });
    // FIDE: Sindarov won 7½–5½ after game 13; game 14 was not played.
    expect(score(2026)).toEqual({ Sindarov: 7.5, Gukesh: 5.5 });
  });

  it("2026: the games, colours and results of FIDE's game reports", () => {
    // FIDE's fact sheet of each game (fide.com, "Salesforce FIDE World Championship Match 2026"):
    // Sindarov had White in the odd games; decisive games 5 (1–0), 6, 11 and 12 (0–1).
    const games = find(2026).games;
    expect(games.map((g) => g.round)).toEqual(Array.from({ length: 13 }, (_, i) => String(i + 1)));
    expect(games.map((g) => surname(g.white))).toEqual(
      Array.from({ length: 13 }, (_, i) => (i % 2 === 0 ? "Sindarov" : "Gukesh")),
    );
    const draw = "1/2-1/2";
    expect(games.map((g) => g.result)).toEqual([
      ...[draw, draw, draw, draw, "1-0", "0-1"],
      ...[draw, draw, draw, draw, "0-1", "0-1", draw],
    ]);
    const days = "11.24 11.25 11.26 11.28 11.29 11.30 12.02 12.03 12.04 12.06 12.07 12.08 12.10";
    expect(games.map((g) => g.date)).toEqual(days.split(" ").map((day) => `2026.${day}`));
    expect(games[0]).toMatchObject({ white: "Sindarov, Javokhir", black: "Gukesh,D" });
  });

  it("the three tournaments have eight players (1948: five), each meeting every other", () => {
    const tournaments = matches.filter((m) => m.title.startsWith("Tournament"));
    expect(tournaments.map((m) => [m.year, m.games.length, matchScore(m).size])).toEqual([
      [1948, 50, 5], // five rounds of a five-player round robin
      [2005, 56, 8], // a double round robin
      [2007, 56, 8],
    ]);
    expect(Object.fromEntries(matchScore(find(1948)))).toMatchObject({ Botvinnik: 14 });
  });
});

describe("the games", () => {
  it("every game is read by the app's PGN reader and replays legally, ending as its result says", () => {
    for (const m of matches) {
      for (const g of m.games) {
        const game = championshipGame(g);
        expect(game.moves.length, `${matchLabel(m)} round ${g.round}`).toBeGreaterThan(0);
        // A finished game ends by the rules or by resignation (restored from the result), or is a draw agreed.
        const outcome = outcomeOf(game, "fide");
        if (g.result === "1/2-1/2")
          expect(outcome?.kind === "checkmate" || outcome?.kind === "resignation").toBe(false);
        else
          expect(outcome && "winner" in outcome ? outcome.winner : null).toBe(
            g.result === "1-0" ? "white" : "black",
          );
      }
    }
    // About 100,000 moves: a second or two, longer under the coverage tool or on a slow machine.
  }, 60_000);

  it("keep the basic headers only, with Elo ratings when known", () => {
    for (const m of matches) {
      for (const g of m.games) {
        expect(g.event && g.site && g.date && g.round && g.white && g.black).toBeTruthy();
        expect(["1-0", "0-1", "1/2-1/2"]).toContain(g.result);
        expect(g.date.startsWith(String(m.year)) || g.date.startsWith(String(m.year + 1))).toBe(true);
        const tags = [...g.pgn.matchAll(/^\[(\w+) /gm)].map((t) => t[1]);
        expect(tags.filter((t) => !["WhiteElo", "BlackElo"].includes(t ?? ""))).toEqual([
          "Event",
          "Site",
          "Date",
          "Round",
          "White",
          "Black",
          "Result",
        ]);
        expect(g.pgn).not.toMatch(/[{}();$]/); // no comments, side lines or annotations
      }
    }
    const first = find(1886).games[0];
    expect(first).toMatchObject({
      white: "Zukertort, Johannes Hermann",
      black: "Steinitz, William",
      result: "0-1",
    });
    expect(first?.whiteElo).toBeUndefined();
    expect(find(2024).games[0]).toMatchObject({ whiteElo: expect.any(Number), blackElo: expect.any(Number) });
  });

  it("start in the order they were played, tiebreak games last", () => {
    const rounds = (year: number) => find(year).games.map((g) => g.round);
    expect(rounds(1886)).toEqual(Array.from({ length: 20 }, (_, i) => String(i + 1)));
    expect(rounds(1948).slice(0, 2)).toEqual(["1", "1"]);
    const tiebreaks = (year: number) => find(year).games.map((g) => isTiebreak(find(year), g));
    expect(tiebreaks(2012)).toEqual([...Array(12).fill(false), ...Array(4).fill(true)]);
    expect(tiebreaks(2018)).toEqual([...Array(12).fill(false), ...Array(3).fill(true)]);
    expect(tiebreaks(1886).some(Boolean)).toBe(false);
    expect(tiebreaks(2026).some(Boolean)).toBe(false); // decided in the classical games
  });

  it("leave out the two games that were forfeited, never played", () => {
    expect(find(1972).games.map((g) => g.round)).not.toContain("2");
    expect(
      find(2006)
        .games.filter((g) => !isTiebreak(find(2006), g))
        .map((g) => g.round),
    ).not.toContain("5");
  });
});

describe("reading the data", () => {
  const game = (event: string, round: string) =>
    `[Event "${event}"]\n[Site "Here"]\n[Date "2000.01.01"]\n[Round "${round}"]\n[White "A, B"]\n[Black "C \\"D\\""]\n[Result "1-0"]\n[WhiteElo "2700"]\n\n1. e4 1-0\n`;

  it("splits the file into matches by the index, and reads escaped quotes", () => {
    const parsed = parseChampionships(`${game("X", "1")}\n${game("X", "2")}\n${game("Y", "1")}`, [
      { year: 2000, title: "A – C", games: 2 },
      { year: 2001, title: "E – F", games: 1 },
    ]);
    expect(parsed.map((m) => m.games.length)).toEqual([2, 1]);
    expect(parsed[0]?.games[0]).toMatchObject({ white: "A, B", black: 'C "D"', whiteElo: 2700 });
    expect(parsed[0]?.games[0]?.blackElo).toBeUndefined();
  });

  it("refuses a file that does not match its index, or a game without a header", () => {
    expect(() => parseChampionships(game("X", "1"), [{ year: 2000, title: "A – C", games: 2 }])).toThrow(
      ChampionshipDataError,
    );
    expect(() =>
      parseChampionships('[Event "X"]\n\n1. e4 *', [{ year: 2000, title: "A – C", games: 1 }]),
    ).toThrow(/no Site header/);
  });

  it("shortens names to the surname", () => {
    expect(surname("Steinitz, William")).toBe("Steinitz");
    expect(surname("Anand,V")).toBe("Anand");
    expect(surname("Ding Liren")).toBe("Ding Liren");
  });

  it("loads once", () => {
    expect(loadChampionships()).toBe(loadChampionships());
  });
});

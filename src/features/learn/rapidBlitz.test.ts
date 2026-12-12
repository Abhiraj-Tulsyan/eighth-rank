/**
 * The bundled World Rapid and World Blitz games (data/README.md). Expected
 * values come from FIDE's reports of each edition (linked below), from the
 * lichess broadcast exports the build read (games per section, as
 * scripts/build-rapid-blitz.mjs reported them on 2026-12-12) and from the
 * official results on chess-results.com.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePgn, startingPosition } from "chessops/pgn";
import { parseSan } from "chessops/san";
import { beforeAll, describe, expect, it } from "vitest";
import { outcomeOf } from "@/features/game/game";
import { ChampionshipDataError, championshipGame } from "./championships";
import {
  fold,
  loadRapidBlitzIndex,
  parseSection,
  playerGames,
  type RapidBlitzIndex,
  type SwissSection,
  type SwissSectionInfo,
  scoreText,
  sectionLabel,
  sectionLoader,
  shortName,
} from "./rapidBlitz";

const DATA = join(__dirname, "data");
const read = (file: string) => readFileSync(join(DATA, file), "utf8");

let index: RapidBlitzIndex;
const sections = new Map<string, SwissSection>();
beforeAll(async () => {
  index = await loadRapidBlitzIndex();
  for (const e of index.editions) {
    for (const info of e.sections) sections.set(info.id, await sectionLoader(info)());
  }
}, 60_000);

const section = (id: string) => {
  const found = sections.get(id);
  if (!found) throw new Error(`no section ${id}`);
  return found;
};
const round = (id: string, name: string) => {
  const found = section(id).rounds.find((r) => r.name === name);
  if (!found) throw new Error(`no ${name} in ${id}`);
  return found;
};
/** Points of `name` in the rounds given (1 a win, ½ a draw), and wins / draws / losses. */
function record(id: string, name: string, rounds: (r: string) => boolean) {
  const games = section(id)
    .rounds.filter((r) => rounds(r.name))
    .flatMap((r) => r.games.filter((g) => g.white === name || g.black === name));
  const won = games.filter((g) => g.result === (g.white === name ? "1-0" : "0-1")).length;
  const drawn = games.filter((g) => g.result === "1/2-1/2").length;
  return { games: games.length, points: won + drawn / 2, won, drawn, lost: games.length - won - drawn };
}
const swissOnly = (name: string) => name.startsWith("Round ");

describe("the editions", () => {
  it("are 2025 (Doha) and 2024 (New York), each with rapid and blitz, open and women's", () => {
    expect(index.editions.map((e) => [e.year, e.site])).toEqual([
      [2025, "Doha"],
      [2024, "New York"],
    ]);
    for (const e of index.editions) {
      expect(e.sections.map((s) => s.id)).toEqual(
        ["rapid-open", "rapid-women", "blitz-open", "blitz-women"].map((s) => `${e.year}-${s}`),
      );
      expect(e.sections.map((s) => sectionLabel(e.year, s))).toEqual([
        `World Rapid ${e.year} · Open`,
        `World Rapid ${e.year} · Women`,
        `World Blitz ${e.year} · Open`,
        `World Blitz ${e.year} · Women`,
      ]);
    }
  });

  it("name the champions as FIDE's reports do", () => {
    const champions = Object.fromEntries(
      index.editions.flatMap((e) => e.sections.map((s) => [s.id, s.champion])),
    );
    expect(champions).toEqual({
      // https://www.fide.com/carlsen-and-goryachkina-take-world-rapid-titles-in-doha/
      "2025-rapid-open": "Magnus Carlsen",
      "2025-rapid-women": "Aleksandra Goryachkina",
      // https://www.fide.com/magnus-carlsen-and-bibisara-assaubayeva-win-world-blitz-crowns/
      "2025-blitz-open": "Magnus Carlsen",
      "2025-blitz-women": "Bibisara Assaubayeva",
      // https://www.fide.com/volodar-murzin-and-humpy-koneru-new-fide-world-rapid-champions/
      "2024-rapid-open": "Volodar Murzin",
      "2024-rapid-women": "Humpy Koneru",
      // https://www.fide.com/world-blitz-championship-carlsen-nepomniachtchi-share-gold-ju-wenjun-triumphs-in-womens-blitz/
      "2024-blitz-open": "Magnus Carlsen and Ian Nepomniachtchi (shared)",
      "2024-blitz-women": "Ju Wenjun",
    });
  });

  it("have the rounds of FIDE's formats: the Swiss, then the play-off or knockout", () => {
    const swiss = (id: string) => section(id).rounds.filter((r) => swissOnly(r.name)).length;
    // 2025: rapid 13 and 11 rounds; blitz 19 and 15, then a four-player knockout
    // (https://www.fide.com/changes-to-the-world-rapid-blitz-format-and-a-1m-euro-prize-fund/).
    expect([
      swiss("2025-rapid-open"),
      swiss("2025-rapid-women"),
      swiss("2025-blitz-open"),
      swiss("2025-blitz-women"),
    ]).toEqual([13, 11, 19, 15]);
    // 2024: 13 and 11 rounds each, the blitz then an eight-player knockout.
    expect([
      swiss("2024-rapid-open"),
      swiss("2024-rapid-women"),
      swiss("2024-blitz-open"),
      swiss("2024-blitz-women"),
    ]).toEqual([13, 11, 13, 11]);
    const beyondSwiss = (id: string) =>
      section(id)
        .rounds.filter((r) => !swissOnly(r.name))
        .map((r) => r.name);
    const games4 = (stage: string) => [1, 2, 3, 4].map((n) => `${stage}, game ${n}`);
    expect(beyondSwiss("2025-blitz-open")).toEqual([...games4("Semi-finals"), ...games4("Final")]);
    expect(beyondSwiss("2025-blitz-women")).toEqual([...games4("Semi-finals"), ...games4("Final")]);
    const knockout2024 = [
      ...games4("Quarter-finals"),
      ...games4("Semi-finals"),
      "Semi-finals, tiebreaks",
      ...games4("Final"),
      "Final, tiebreaks",
    ];
    expect(beyondSwiss("2024-blitz-open")).toEqual(knockout2024);
    expect(beyondSwiss("2024-blitz-women")).toEqual(knockout2024);
    expect(beyondSwiss("2025-rapid-women")).toEqual(["Play-off"]); // Goryachkina – Zhu Jiner
    expect(beyondSwiss("2025-rapid-open")).toEqual([]);
    expect(beyondSwiss("2024-rapid-open")).toEqual([]);
  });
});

describe("the games", () => {
  it("are those of the broadcasts, less the boards listed in rapid-blitz-changes.tsv", () => {
    // Games in each lichess export, as the build counted them on 2026-12-12.
    const broadcast: Record<string, number> = {
      "2025-rapid-open": 1586,
      "2025-rapid-women": 772,
      "2025-blitz-open": 2395,
      "2025-blitz-women": 1061,
      "2024-rapid-open": 1161,
      "2024-rapid-women": 605,
      "2024-blitz-open": 1238,
      "2024-blitz-women": 619,
    };
    const changes = read("rapid-blitz-changes.tsv")
      .trim()
      .split("\n")
      .slice(1)
      .map((line) => line.split("\t"));
    for (const e of index.editions) {
      for (const info of e.sections) {
        const leftOut = changes.filter(
          (c) => `${c[0]}-${c[1]}` === info.id && (c[7] ?? "").startsWith("left out"),
        ).length;
        const games = section(info.id).rounds.reduce((n, r) => n + r.games.length, 0);
        expect(games, info.id).toBe(info.games);
        expect(games + leftOut, info.id).toBe(broadcast[info.id]);
      }
    }
    expect([...sections.values()].reduce((n, s) => n + s.games, 0)).toBe(9414);
  });

  it("every game replays legally from the initial position (chessops)", () => {
    let games = 0;
    for (const e of index.editions) {
      for (const info of e.sections) {
        for (const game of parsePgn(read(`rapid-blitz/${info.id}.pgn`))) {
          const pos = startingPosition(game.headers).unwrap();
          expect(game.headers.get("FEN"), info.id).toBeUndefined();
          for (const node of game.moves.mainline()) {
            const move = parseSan(pos, node.san);
            if (!move) throw new Error(`${info.id} ${game.headers.get("Round")}: illegal ${node.san}`);
            pos.play(move);
          }
          games++;
        }
      }
    }
    expect(games).toBe(9414);
  }, 120_000);

  it("every game is read by the app's PGN reader, ending as its result says", () => {
    // Decisive games whose record goes on past a draw the Laws make automatic
    // (9.6: a fifth repetition, 75 moves): the arbiter did not stop them, and
    // the official result stands.
    const pastAutomaticDraw: string[] = [];
    for (const s of sections.values()) {
      for (const r of s.rounds) {
        for (const g of r.games) {
          const where = `${s.id} ${g.round}`;
          const game = championshipGame(g);
          expect(game.moves.length, where).toBeGreaterThan(0);
          const outcome = outcomeOf(game, "fide");
          if (g.result === "1/2-1/2") {
            expect(outcome?.kind === "checkmate" || outcome?.kind === "resignation", where).toBe(false);
          } else if (outcome?.kind === "fivefoldRepetition" || outcome?.kind === "seventyFiveMoveRule") {
            pastAutomaticDraw.push(`${where} ${outcome.kind}`);
          } else {
            expect(outcome && "winner" in outcome ? outcome.winner : null, where).toBe(
              g.result === "1-0" ? "white" : "black",
            );
          }
        }
      }
    }
    // 2025, round 13, board 78: Kg3 Nd8 Kf2 Nf7 repeated, then 49.Nd5 Nd8 50.Nb6 Nf7, 1-0.
    expect(pastAutomaticDraw).toEqual(["2025-rapid-open 13.78 fivefoldRepetition"]);
  }, 300_000);

  it("keep the basic headers only, the same way in every game of a section", () => {
    for (const e of index.editions) {
      for (const info of e.sections) {
        const rapid = info.kind === "rapid";
        for (const [n, r] of section(info.id).rounds.entries()) {
          for (const [i, g] of r.games.entries()) {
            const tags = [...g.pgn.matchAll(/^\[(\w+) /gm)].map((t) => t[1]);
            expect(tags.filter((t) => t !== "WhiteElo" && t !== "BlackElo")).toEqual([
              "Event",
              "Site",
              "Date",
              "Round",
              "White",
              "Black",
              "Result",
            ]);
            // No comments, clocks, evaluations or side lines in the moves.
            expect(g.pgn.slice(g.pgn.indexOf("\n\n"))).not.toMatch(/[{}();$]/);
            expect(g.event).toBe(info.event);
            expect(g.site).toBe(e.site);
            // Rapid on 26–28 December, blitz on 29–31 December (FIDE's schedules).
            expect(g.date).toMatch(new RegExp(`^${e.year}\\.12\\.${rapid ? "2[678]" : "(29|3[01])"}$`));
            expect(["1-0", "0-1", "1/2-1/2"]).toContain(g.result);
            // A Swiss round keeps its number; boards in order within a round.
            if (swissOnly(r.name)) expect(g.round.split(".")[0]).toBe(r.name.slice(6));
            else expect(Number(g.round.split(".")[0])).toBeGreaterThan(n);
            if (i > 0) expect(g.board).toBeGreaterThan(r.games[i - 1]?.board ?? 0);
          }
        }
      }
    }
  });

  it("name each player one way in a section", () => {
    for (const s of sections.values()) {
      const names = new Set(s.rounds.flatMap((r) => r.games.flatMap((g) => [g.white, g.black])));
      const folded = new Map<string, string>();
      for (const name of names) {
        const key = fold(name)
          .replace(/[^a-z0-9]+/g, " ")
          .trim()
          .split(" ")
          .sort()
          .join(" ");
        expect(folded.get(key), `${s.id}: "${name}" and "${folded.get(key)}"`).toBeUndefined();
        folded.set(key, name);
      }
    }
  });
});

describe("the champions' results add up to FIDE's reports", () => {
  it("2025 World Rapid: Carlsen 10½/13; Goryachkina won the play-off's first game and drew the second", () => {
    expect(record("2025-rapid-open", "Carlsen, Magnus", swissOnly)).toMatchObject({
      games: 13,
      points: 10.5,
    });
    expect(round("2025-rapid-women", "Play-off").games.map((g) => [g.white, g.black, g.result])).toEqual([
      ["Goryachkina, Aleksandra", "Zhu, Jiner", "1-0"],
      ["Zhu, Jiner", "Goryachkina, Aleksandra", "1/2-1/2"],
    ]);
  });

  it("2025 World Blitz: Carlsen beat Abdusattorov 2½–1½ in the final; Assaubayeva beat Anna Muzychuk 2½–1½, decided in the last game", () => {
    const final = (id: string, name: string) => record(id, name, (r) => r.startsWith("Final")).points;
    expect(final("2025-blitz-open", "Carlsen, Magnus")).toBe(2.5);
    expect(final("2025-blitz-open", "Abdusattorov, Nodirbek")).toBe(1.5);
    // Semi-finals: "Abdusattorov, defeated India's Arjun Erigaisi 2.5–0.5"; "Assaubayeva swept Zhu Jiner 3-0".
    expect(record("2025-blitz-open", "Erigaisi Arjun", (r) => r.startsWith("Semi")).points).toBe(0.5);
    expect(record("2025-blitz-women", "Assaubayeva, Bibisara", (r) => r.startsWith("Semi"))).toMatchObject({
      games: 3,
      won: 3,
    });
    expect(final("2025-blitz-women", "Assaubayeva, Bibisara")).toBe(2.5);
    expect(round("2025-blitz-women", "Final, game 4").games[0]).toMatchObject({
      white: "Assaubayeva, Bibisara",
      black: "Muzychuk, Anna",
      result: "1-0",
    });
  });

  it("2024 World Rapid: Murzin unbeaten, seven wins and six draws; Koneru 8½/11", () => {
    expect(record("2024-rapid-open", "Murzin, Volodar", swissOnly)).toEqual({
      games: 13,
      points: 10,
      won: 7,
      drawn: 6,
      lost: 0,
    });
    expect(record("2024-rapid-women", "Koneru, Humpy", swissOnly)).toMatchObject({ games: 11, points: 8.5 });
  });

  it("2024 World Blitz: Carlsen led the final 2–0, Nepomniachtchi levelled, three drawn tiebreaks; Ju Wenjun won the women's final in its second tiebreak game, with White", () => {
    const final = (id: string) =>
      section(id)
        .rounds.filter((r) => r.name.startsWith("Final"))
        .flatMap((r) => r.games.map((g) => [r.name, g.white, g.result]));
    expect(final("2024-blitz-open")).toEqual([
      ["Final, game 1", "Nepomniachtchi, Ian", "0-1"],
      ["Final, game 2", "Carlsen, Magnus", "1-0"],
      ["Final, game 3", "Nepomniachtchi, Ian", "1-0"],
      ["Final, game 4", "Carlsen, Magnus", "0-1"],
      ["Final, tiebreaks", "Nepomniachtchi, Ian", "1/2-1/2"],
      ["Final, tiebreaks", "Carlsen, Magnus", "1/2-1/2"],
      ["Final, tiebreaks", "Nepomniachtchi, Ian", "1/2-1/2"],
    ]);
    // "The final match between Ju and Lei stretched to five grueling games, all of which ended in draws."
    expect(final("2024-blitz-women")).toEqual([
      ["Final, game 1", "Lei, Tingjie", "1/2-1/2"],
      ["Final, game 2", "Ju, Wenjun", "1/2-1/2"],
      ["Final, game 3", "Lei, Tingjie", "1/2-1/2"],
      ["Final, game 4", "Ju, Wenjun", "1/2-1/2"],
      ["Final, tiebreaks", "Lei, Tingjie", "1/2-1/2"],
      ["Final, tiebreaks", "Ju, Wenjun", "1-0"],
    ]);
  });
});

describe("known games, against their source", () => {
  it("2025 World Rapid, round 1, board 1: Carlsen – Lodici, 1-0 in 47 moves (the lichess broadcast)", () => {
    const g = round("2025-rapid-open", "Round 1").games[0];
    expect(g).toMatchObject({ board: 1, white: "Carlsen, Magnus", black: "Lodici, Lorenzo", result: "1-0" });
    expect(g?.whiteElo).toBe(2824);
    const moves = championshipGame(g as SwissSection["rounds"][number]["games"][number]).moves.map(
      (m) => m.san,
    );
    expect(moves.slice(0, 6)).toEqual(["d4", "Nf6", "c4", "e6", "Nf3", "d5"]);
    expect(moves).toHaveLength(93);
    expect(moves.at(-1)).toBe("Nf3");
  });

  it("2025 World Blitz final, game 4: Abdusattorov – Carlsen 0-1, the title decided", () => {
    const g = round("2025-blitz-open", "Final, game 4").games[0];
    expect(g).toMatchObject({ white: "Abdusattorov, Nodirbek", black: "Carlsen, Magnus", result: "0-1" });
  });

  it("2024 World Rapid round 10: the broadcast had boards 59 and 60 the wrong way round; both are left out", () => {
    const boards = round("2024-rapid-open", "Round 10").games.map((g) => g.board);
    expect(boards).not.toContain(59);
    expect(boards).not.toContain(60);
    const changes = read("rapid-blitz-changes.tsv");
    expect(changes).toContain(
      "2024\trapid-open\tRound 10\t59\tEscobar Forero, Alder\tChirila, Ioan-Cristian\t1/2-1/2\tleft out: the official result is 0 - 1",
    );
    expect(changes).toContain(
      "2024\trapid-open\tRound 10\t60\tSardana, Rishi\tGrebnev, Aleksey\t0-1\tleft out: the official result is ½ - ½",
    );
  });

  it("2024 Women's World Rapid round 9: board 1 is Koneru – Ju, board 28 Nurman – Vantika Agrawal (official pairings)", () => {
    const r9 = round("2024-rapid-women", "Round 9").games;
    expect(r9.find((g) => g.board === 1)).toMatchObject({ white: "Koneru, Humpy", black: "Ju, Wenjun" });
    expect(r9.find((g) => g.board === 28)).toMatchObject({ white: "Nurman, Alua", black: "Vantika Agrawal" });
  });
});

describe("reading and finding", () => {
  const info: SwissSectionInfo = {
    id: "2000-rapid-open",
    kind: "rapid",
    group: "open",
    event: "E",
    champion: "C",
    games: 3,
    rounds: [
      { name: "Round 1", games: 2 },
      { name: "Final, game 1", games: 1 },
    ],
  };
  const game = (round: string, white: string, black: string) =>
    `[Event "E"]\n[Site "S"]\n[Date "2000.12.26"]\n[Round "${round}"]\n[White "${white}"]\n[Black "${black}"]\n[Result "1-0"]\n\n1. e4 1-0\n`;
  const file = [
    game("1.1", "Žukov, Ivan", "Ab, C"),
    game("1.2", "Humpy, K", "Zhu, Jiner"),
    game("2.1", "Ab, C", "Zhu, Jiner"),
  ].join("\n");

  it("splits a section into its rounds by the index, with boards from the Round header", () => {
    const s = parseSection(file, info);
    expect(s.rounds.map((r) => [r.name, r.games.map((g) => g.board)])).toEqual([
      ["Round 1", [1, 2]],
      ["Final, game 1", [1]],
    ]);
    expect(s.rounds[1]?.games[0]).toMatchObject({ roundName: "Final, game 1", white: "Ab, C" });
  });

  it("refuses a file that does not match its index, or a game without a board", () => {
    expect(() => parseSection(file, { ...info, games: 4 })).toThrow(ChampionshipDataError);
    expect(() =>
      parseSection(game("1", "A", "B"), { ...info, games: 1, rounds: [{ name: "Round 1", games: 1 }] }),
    ).toThrow(/no board/);
  });

  it("finds a player's games by any part of the name, in any case, accents ignored", () => {
    const s = parseSection(file, info);
    expect(playerGames(s, "zukov").map((g) => g.white)).toEqual(["Žukov, Ivan"]);
    expect(playerGames(s, "ZHU").map((g) => g.round)).toEqual(["1.2", "2.1"]);
    expect(playerGames(s, " ab ").length).toBe(2);
    expect(playerGames(s, "z")).toEqual([]); // fewer than two letters
    expect(playerGames(s, "nobody")).toEqual([]);
  });

  it("shortens names and results for the lists", () => {
    expect(shortName("Carlsen, Magnus")).toBe("Carlsen, M.");
    expect(shortName("Gukesh D")).toBe("Gukesh D");
    expect(shortName("Nobody,")).toBe("Nobody");
    expect(scoreText("1/2-1/2")).toBe("½-½");
    expect(scoreText("0-1")).toBe("0-1");
  });

  it("loads each section once", () => {
    const first = index.editions[0]?.sections[0] as SwissSectionInfo;
    expect(sectionLoader(first)).toBe(sectionLoader(first));
    expect(loadRapidBlitzIndex()).toBe(loadRapidBlitzIndex());
  });
});

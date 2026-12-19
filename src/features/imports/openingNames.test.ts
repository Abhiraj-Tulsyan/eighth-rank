// A game's opening, named from the list Learn → Openings shows (lichess's chess-openings, CC0,
// src/features/learn/data/openings.tsv): the expected names are that list's lines.
import { beforeAll, describe, expect, it } from "vitest";
import { gameFromPgn } from "@/features/game/pgn";
import { loadOpenings, type Opening } from "@/features/learn/openings";
import { type OpeningNamer, openingNamer } from "./openingNames";

let name: OpeningNamer;
beforeAll(async () => {
  name = openingNamer(await loadOpenings());
});

describe("a game's opening", () => {
  it("is the deepest named line the game reaches", () => {
    // C20 "King's Pawn Game: Wayward Queen Attack" = 1. e4 e5 2. Qh5; no line goes on to Nc6 Bc4 Nf6.
    expect(name(gameFromPgn("1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0"))).toBe(
      "King's Pawn Game: Wayward Queen Attack",
    );
    // D30 "Queen's Gambit Declined" = 1. d4 d5 2. c4 e6.
    expect(name(gameFromPgn("1. d4 d5 2. c4 e6 0-1"))).toBe("Queen's Gambit Declined");
    // B12 "Caro-Kann Defense: Modern Variation" = 1. e4 c6 2. d4 d5 3. Nd2 (its hyphen kept).
    expect(name(gameFromPgn("1. e4 c6 2. d4 d5 3. Nd2 dxe4 *"))).toBe("Caro-Kann Defense: Modern Variation");
  });

  it("is found by position, so a transposition is named too", () => {
    // D30's position (openings.tsv: "Queen's Gambit Declined", 1. d4 d5 2. c4 e6) reached in
    // another order: 1. c4 e6 2. d4 d5.
    expect(name(gameFromPgn("1. c4 e6 2. d4 d5 *"))).toBe("Queen's Gambit Declined");
  });

  it("is none for a game from a set-up position or before any named line", () => {
    expect(name(gameFromPgn('[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]\n\n1. Kd2 *'))).toBeNull();
    expect(name(gameFromPgn("*"))).toBeNull();
  });

  it("names every line of the list as a full replay of that line does", { timeout: 60_000 }, async () => {
    // The reference: each line played as a game (gameFromPgn) and its last position looked up,
    // the first line to reach a position naming it. The namer must agree on all of them.
    const openings = await loadOpenings();
    const byPosition = new Map<string, string>();
    const key = (fen: string) => fen.split(" ").slice(0, 4).join(" ");
    const games = openings.map((opening) => ({ opening, game: gameFromPgn(opening.pgn) }));
    for (const { opening, game } of games) {
      const end = game.moves.at(-1);
      if (end && !byPosition.has(key(end.fenAfter))) byPosition.set(key(end.fenAfter), opening.name);
    }
    let checked = 0;
    for (const { game } of games) {
      const end = game.moves.at(-1);
      if (!end) continue;
      expect(name(game)).toBe(byPosition.get(key(end.fenAfter)));
      checked++;
    }
    expect(checked).toBe(openings.length);
  });

  it("a line with a move that cannot be played names nothing", () => {
    const list: Opening[] = [
      { id: 0, eco: "A00", name: "Broken", family: "Broken", variation: "", pgn: "1. e4 e5 2. Ke3" },
      { id: 1, eco: "A01", name: "Fine", family: "Fine", variation: "", pgn: "1. e4" },
    ];
    const namer = openingNamer(list);
    expect(namer(gameFromPgn("1. e4 e5 *"))).toBe("Fine");
  });

  it("the first line to reach a position names it", () => {
    const list: Opening[] = [
      { id: 0, eco: "A00", name: "First", family: "First", variation: "", pgn: "1. e4" },
      { id: 1, eco: "A01", name: "Second", family: "Second", variation: "", pgn: "1. e4" },
    ];
    expect(openingNamer(list)(gameFromPgn("1. e4 *"))).toBe("First");
  });
});

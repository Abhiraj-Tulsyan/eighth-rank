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

  it("the first line to reach a position names it", () => {
    const list: Opening[] = [
      { id: 0, eco: "A00", name: "First", family: "First", variation: "", pgn: "1. e4" },
      { id: 1, eco: "A01", name: "Second", family: "Second", variation: "", pgn: "1. e4" },
    ];
    expect(openingNamer(list)(gameFromPgn("1. e4 *"))).toBe("First");
  });
});

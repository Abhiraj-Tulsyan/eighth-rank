import { describe, expect, it, vi } from "vitest";
import { type Game, newGame, playUci } from "@/features/game/game";
import { mockCommands } from "@/lib/bindings";
import reference from "../../../src-tauri/tests/fixtures/maia/reference.json";
import {
  DEFAULT_MAIA_RATING,
  humanMoves,
  isMaiaRating,
  MAIA_RATINGS,
  maiaMove,
  maiaName,
  maiaQuestion,
} from "./maia";

const play = (moves: string[], from: Game = newGame()) => moves.reduce((g, m) => playUci(g, m) as Game, from);

describe("Maia's ratings", () => {
  it("600 to 2600 in steps of 200, as the network accepts (src-tauri/src/maia.rs); 1000 first", () => {
    expect(MAIA_RATINGS).toHaveLength(11);
    expect(MAIA_RATINGS[0]).toBe(600);
    expect(MAIA_RATINGS.at(-1)).toBe(2600);
    expect(MAIA_RATINGS.every((r, i) => r === 600 + 200 * i)).toBe(true);
    expect(DEFAULT_MAIA_RATING).toBe(1000);
    expect(maiaName(1000)).toBe("Maia 1000");
  });
  it.each([1100, 500, 2800, "1000", null, Number.NaN])("%s is not one of them", (v) => {
    expect(isMaiaRating(v)).toBe(false);
  });
});

/** The table was made with python-chess and the original Maia code (scripts/maia/reference.py). */
describe("what Maia is asked", () => {
  it("the table covers castling, en passant and promotion for both colours", () => {
    expect(reference).toHaveLength(20);
  });
  it.each(reference.map((r) => [r.name, r] as const))("%s: the same positions and legal moves", (_, r) => {
    const game = play(r.line, newGame(r.startFen));
    const { fens, moves } = maiaQuestion(game, r.line.length);
    // Only the pieces and the side to move reach the network.
    const seen = (fen: string) => fen.split(" ").slice(0, 2).join(" ");
    expect(fens.map(seen)).toEqual(r.fens.map(seen));
    expect([...moves].sort()).toEqual(Object.keys(r.moves).sort());
  });
  it("an earlier position of a game: nothing played after it is sent", () => {
    const game = play(["e2e4", "e7e5", "g1f3"]);
    expect(maiaQuestion(game, 1)).toEqual(maiaQuestion(play(["e2e4"]), 1));
  });
});

describe("Maia's move", () => {
  /** After 1. e4: e5 50%, c5 30%, a6 20%, everything else never. */
  const CHANCES: Record<string, number> = { e7e5: 0.5, c7c5: 0.3, a7a6: 0.2 };
  const answers = (chances = CHANCES) =>
    mockCommands({
      maiaAnswer: ({ moves }) => ({
        moves: moves.map((m) => chances[m] ?? 0),
        win: 0.4,
        draw: 0.1,
        loss: 0.5,
      }),
    });
  const game = play(["e2e4"]);

  it("lists what people play, the likeliest first", async () => {
    answers();
    const moves = await humanMoves(game, 1, 800);
    expect(moves).toHaveLength(20);
    expect(moves.slice(0, 3)).toEqual([
      { uci: "e7e5", chance: 0.5 },
      { uci: "c7c5", chance: 0.3 },
      { uci: "a7a6", chance: 0.2 },
    ]);
  });

  it.each([
    [0, "e7e5"],
    [0.499, "e7e5"],
    [0.501, "c7c5"],
    [0.799, "c7c5"],
    [0.801, "a7a6"],
    [0.999999999, "a7a6"],
  ])("a draw of %d takes %s: each move by its chance", async (draw, uci) => {
    const calls = answers();
    expect(await maiaMove(game, 1400, () => draw)).toBe(uci);
    expect(calls.calls).toEqual([
      { command: "maiaAnswer", args: { ...maiaQuestion(game, 1), rating: 1400 } },
    ]);
  });

  it("chances that miss 1 by a rounding error still give every draw a move people play", async () => {
    answers({ e7e5: 0.49999, c7c5: 0.29999, a7a6: 0.19999 });
    expect(await maiaMove(game, 1000, () => 0.9999999999)).toBe("a7a6");
  });

  it("draws anew each time", async () => {
    answers();
    const random = vi.fn().mockReturnValueOnce(0.1).mockReturnValueOnce(0.6).mockReturnValueOnce(0.9);
    const played = [];
    for (let i = 0; i < 3; i++) played.push(await maiaMove(game, 1000, random));
    expect(played).toEqual(["e7e5", "c7c5", "a7a6"]);
  });
});

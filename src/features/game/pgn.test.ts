import { makeSquare } from "chessops/util";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  currentFen,
  currentPosition,
  type Game,
  needsPromotion,
  newGame,
  PROMOTION_ROLES,
  playMove,
  playUci,
  resign,
} from "./game";
import { gameFromPgn, gameToPgn, PgnImportError, pgnDate } from "./pgn";

const players = { white: "You", black: "Stockfish 19 · Level 4" };
const at = new Date(2026, 11, 10, 15, 30);
const play = (ucis: string[], g: Game = newGame()) => ucis.reduce((x, u) => playUci(x, u) as Game, g);

describe("gameToPgn", () => {
  it("writes standard headers and the moves", () => {
    const pgn = gameToPgn(play(["e2e4", "e7e5", "g1f3"]), players, at);
    expect(pgn).toContain('[Event "8th Rank game"]');
    expect(pgn).toContain('[Date "2026.12.10"]');
    expect(pgn).toContain('[White "You"]');
    expect(pgn).toContain('[Black "Stockfish 19 · Level 4"]');
    expect(pgn).toContain('[Result "*"]');
    expect(pgn).toContain("1. e4 e5 2. Nf3 *");
    expect(pgn).not.toContain("[FEN");
  });

  it("records the result and how the game ended", () => {
    const mate = gameToPgn(play(["f2f3", "e7e5", "g2g4", "d8h4"]), players, at);
    expect(mate).toContain('[Result "0-1"]');
    expect(mate).toContain('[Termination "Checkmate — Black wins"]');
    expect(mate).toContain("2. g4 Qh4# 0-1");
    const resigned = gameToPgn(resign(play(["e2e4"]), "white"), players, at);
    expect(resigned).toContain('[Result "0-1"]');
  });

  it("records a custom start position", () => {
    const pgn = gameToPgn(newGame("8/P7/8/8/8/8/7P/k6K w - - 0 1"), players, at);
    expect(pgn).toContain('[SetUp "1"]');
    expect(pgn).toContain('[FEN "8/P7/8/8/8/8/7P/k6K w - - 0 1"]');
  });

  it("pads dates", () => {
    expect(pgnDate(new Date(2027, 0, 5))).toBe("2027.01.05");
  });
});

describe("gameFromPgn", () => {
  it("restores castling, en passant and promotions exactly", () => {
    const g = play(["e2e4", "a7a6", "e4e5", "d7d5", "e5d6", "c7d6", "g1f3", "b7b5", "f1e2", "b5b4", "e1g1"]);
    const back = gameFromPgn(gameToPgn(g, players, at));
    expect(back.moves.map((m) => m.uci)).toEqual(g.moves.map((m) => m.uci));
    expect(currentFen(back)).toBe(currentFen(g));
    const promo = play(["a7a8n"], newGame("8/P7/8/8/8/8/7P/k6K w - - 0 1"));
    expect(gameFromPgn(gameToPgn(promo, players, at))).toEqual(promo);
  });

  it("restores a resignation from the result", () => {
    const g = resign(play(["e2e4", "e7e5"]), "white");
    expect(gameFromPgn(gameToPgn(g, players, at)).resigned).toBe("white");
  });

  it("does not invent a resignation for a checkmate", () => {
    const back = gameFromPgn(gameToPgn(play(["f2f3", "e7e5", "g2g4", "d8h4"]), players, at));
    expect(back.resigned).toBeUndefined();
  });

  it("explains bad input", () => {
    expect(() => gameFromPgn("")).toThrow(PgnImportError);
    expect(() => gameFromPgn('[FEN "not a fen"]\n\n1. e4 *')).toThrow("invalid starting position");
    expect(() => gameFromPgn("1. e4 e5 2. Ke3 *")).toThrow('illegal move "Ke3"');
  });

  it("round-trips any legal game (property test)", () => {
    fc.assert(
      fc.property(fc.array(fc.nat(), { maxLength: 80 }), (choices) => {
        let game = newGame();
        for (const c of choices) {
          const pos = currentPosition(game);
          const moves = [...pos.allDests()].flatMap(([f, ds]) =>
            [...ds].map((t) => [makeSquare(f), makeSquare(t)] as const),
          );
          if (moves.length === 0) break;
          const [from, to] = moves[c % moves.length] as readonly [string, string];
          const promo = needsPromotion(pos, from as never, to as never) ? PROMOTION_ROLES[c % 4] : undefined;
          const next = playMove(game, from as never, to as never, promo);
          if (!next) break; // the game ended (e.g. repetition)
          game = next;
        }
        const back = gameFromPgn(gameToPgn(game, players, at));
        expect(back.moves.map((m) => m.uci)).toEqual(game.moves.map((m) => m.uci));
      }),
      { numRuns: 200 },
    );
  });
});

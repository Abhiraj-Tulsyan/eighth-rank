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
    expect(mate).toContain('[Termination "normal"]'); // PGN §9.8.1: a game ended by the rules
    expect(mate).toContain("2. g4 Qh4# 0-1");
    const resigned = gameToPgn(resign(play(["e2e4"]), "white"), players, at);
    expect(resigned).toContain('[Result "0-1"]');
  });

  it("escapes quotes and backslashes in names (PGN §7)", () => {
    const pgn = gameToPgn(newGame(), { white: 'Bob "The Hammer" \\ Jr', black: "Ann" }, at);
    expect(pgn).toContain('[White "Bob \\"The Hammer\\" \\\\ Jr"]');
  });

  it("keeps every line of the moves under 80 characters (PGN §8.2.1)", () => {
    // Morphy's Opera Game (Paris, 1858).
    const g = gameFromPgn(
      "1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 " +
        "10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8#",
    );
    expect(g.moves).toHaveLength(33);
    const movetext = gameToPgn(g, players, at).split("\n\n")[1] ?? "";
    expect(movetext.split("\n").length).toBeGreaterThan(1);
    for (const line of movetext.split("\n")) expect(line.length).toBeLessThan(80);
    expect(gameFromPgn(gameToPgn(g, players, at)).moves).toHaveLength(g.moves.length);
  });

  it("numbers a game that starts with Black to move from its own move number (PGN §8.2.2.2)", () => {
    const g = play(["e8d8"], newGame("4k3/8/8/8/8/8/4P3/4K3 b - - 0 37"));
    expect(gameToPgn(g, players, at)).toContain("37... Kd8 *");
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

  it("imports games that went on after a repetition or 50 moves: those are only claims (FIDE 9.2, 9.3)", () => {
    // The start position for the third time after 4...Ng8; nobody claimed, play went on.
    const repeated = gameFromPgn("1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 5. e4 *");
    expect(repeated.moves).toHaveLength(9);
    const fifty = gameFromPgn(
      '[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/8/R3K3 w - - 99 80"]\n\n80. Ra2 Kd7 81. Ra7+ *',
    );
    expect(fifty.moves.map((m) => m.san)).toEqual(["Ra2", "Kd7", "Ra7+"]);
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

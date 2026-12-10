/**
 * Rule edge cases that chess programs commonly get wrong. Every expectation
 * here comes from the FIDE Laws of Chess, not from what the code happens to
 * do: if one fails, the code is wrong (or the position in the test is).
 */
import { describe, expect, it } from "vitest";
import {
  currentFen,
  currentPosition,
  type DrawRules,
  type Game,
  gameOutcome,
  InvalidPositionError,
  legalDests,
  newGame,
  outcomeOf,
  playUci,
  positionFromFen,
  takeBack,
} from "./game";

function play(ucis: string[], game: Game, rules: DrawRules = "play"): Game {
  return ucis.reduce((g, uci) => {
    const next = playUci(g, uci, rules);
    if (!next) throw new Error(`illegal move in test setup: ${uci} at ${currentFen(g)}`);
    return next;
  }, game);
}

const fenField = (g: Game, index: number) => currentFen(g).split(" ")[index];

describe("en passant", () => {
  it("is illegal when it would expose your own king along the rank", () => {
    // Both pawns leave the 5th rank, so the rook on h5 would attack the king on a5.
    const g = newGame("8/8/8/K1pP3r/8/8/8/7k w - c6 0 2");
    expect(playUci(g, "d5c6")).toBeNull();
    expect(legalDests(currentPosition(g)).get("d5")).toEqual(["d6"]);
  });

  it("is legal when nothing is exposed, and removes the captured pawn", () => {
    const g = play(["d5c6"], newGame("8/8/8/K1pP4/8/8/8/7k w - c6 0 2"));
    expect(g.moves[0]?.san).toBe("dxc6");
    expect(fenField(g, 0)).toBe("8/8/2P5/K7/8/8/8/7k");
  });

  it("records the en passant square only when the capture is really possible", () => {
    const epSquareAfterC5 = (fen: string) => fenField(play(["c7c5"], newGame(fen)), 3);
    // A white pawn on d5 can take: the square is recorded.
    expect(epSquareAfterC5("4k3/2p5/8/3P4/8/8/8/4K3 b - - 0 1")).toBe("c6");
    // No pawn next to it: nothing to record.
    expect(epSquareAfterC5("4k3/2p5/8/8/8/8/8/4K3 b - - 0 1")).toBe("-");
    // The only capture is illegal (pinned along the rank): nothing to record.
    expect(epSquareAfterC5("8/2p5/8/K2P3r/8/8/8/7k b - - 0 1")).toBe("-");
  });

  it("makes a position different for repetition while the capture is possible", () => {
    // After 1...c5 White could take en passant; once the kings have walked out and
    // back that right is gone, so the board looks the same but the position is not.
    const lap = ["e1e2", "e8e7", "e2e1", "e7e8"];
    const withEp = play(["c7c5"], newGame("4k3/2p5/8/3P4/8/8/8/4K3 b - - 0 1"));
    expect(outcomeOf(play([...lap, ...lap], withEp))).toBeNull(); // once with the right, twice without
    // The same walk where en passant was never possible: three times, a draw.
    const withoutEp = play(["c7c5"], newGame("4k3/2p5/8/8/3P4/8/8/4K3 b - - 0 1"));
    expect(outcomeOf(play([...lap, ...lap], withoutEp))).toEqual({ kind: "threefoldRepetition" });
  });
});

describe("castling", () => {
  it("is lost on one side when that rook is captured", () => {
    const g = play(["g2a8"], newGame("r3k2r/8/8/8/8/8/6B1/R3K2R w KQkq - 0 1"));
    expect(fenField(g, 2)).toBe("KQk");
    expect(playUci(g, "e8c8")).toBeNull();
    expect(playUci(g, "e8g8")?.moves.at(-1)?.san).toBe("O-O");
  });

  it("is lost for good once the king has moved, even if it comes back", () => {
    const g = play(["e1f1", "e8f8", "f1e1", "f8e8"], newGame("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"));
    expect(fenField(g, 2)).toBe("-");
    expect(playUci(g, "e1g1")).toBeNull();
  });

  it("is illegal out of check", () => {
    expect(playUci(newGame("4k3/8/8/8/8/8/4r3/R3K2R w KQ - 0 1"), "e1g1")).toBeNull();
    expect(playUci(newGame("4k3/8/8/8/8/8/4r3/R3K2R w KQ - 0 1"), "e1c1")).toBeNull();
  });

  it("is illegal into check, but only the king's squares matter", () => {
    // The rook on g8 covers g1: no kingside castling.
    const g8 = newGame("4k1r1/8/8/8/8/8/8/R3K2R w KQ - 0 1");
    expect(playUci(g8, "e1g1")).toBeNull();
    expect(playUci(g8, "e1c1")?.moves[0]?.san).toBe("O-O-O");
    // The rook on b8 covers b1, which only the rook crosses: queenside castling is legal.
    const b8 = newGame("1r2k3/8/8/8/8/8/8/R3K2R w KQ - 0 1");
    expect(playUci(b8, "e1c1")?.moves[0]?.san).toBe("O-O-O");
  });

  it("needs every square between king and rook to be empty", () => {
    // A knight on b1 blocks queenside castling even though the king never crosses b1.
    expect(playUci(newGame("4k3/8/8/8/8/8/8/RN2K2R w KQ - 0 1"), "e1c1")).toBeNull();
  });

  it("can give check, and the notation says so", () => {
    // After O-O the rook lands on f1 and checks the king on f8.
    const g = play(["e1g1"], newGame("5k2/8/8/8/8/8/8/4K2R w K - 0 1"));
    expect(g.moves[0]?.san).toBe("O-O+");
  });
});

describe("promotion", () => {
  it("marks a check given by the new piece (under-promotion to a knight)", () => {
    const fen = "8/4P1k1/8/8/8/8/8/4K3 w - - 0 1";
    expect(play(["e7e8n"], newGame(fen)).moves[0]?.san).toBe("e8=N+");
    expect(play(["e7e8q"], newGame(fen)).moves[0]?.san).toBe("e8=Q");
  });

  it("can capture onto the last rank and give mate", () => {
    // The new queen on a8 is defended by the rook on a1, and every flight square is covered.
    const g = play(["b7a8q"], newGame("rk6/1P6/1K6/8/8/8/8/R7 w - - 0 1"));
    expect(g.moves[0]?.san).toBe("bxa8=Q#");
    expect(outcomeOf(g)).toEqual({ kind: "checkmate", winner: "white" });
  });

  it("is refused for a pinned pawn", () => {
    // The rook on a7 pins the pawn on b7 to the king on e7 along the 7th rank.
    const g = newGame("8/rP2K3/8/8/8/8/8/k7 w - - 0 1");
    expect(playUci(g, "b7b8q")).toBeNull();
  });
});

describe("check", () => {
  it("allows only moves that answer a double check by moving the king", () => {
    // Rook e1 and bishop b5 both check the king on e8; blocking or capturing one is not enough.
    const pos = positionFromFen("r3k3/8/8/1B6/8/8/8/4R1K1 b - - 0 1");
    const dests = legalDests(pos);
    expect([...dests.keys()]).toEqual(["e8"]);
  });

  it("does not let a pinned piece move off the line of the pin", () => {
    const pos = positionFromFen("4k3/4r3/8/8/8/8/4R3/4K3 b - - 0 1");
    expect(legalDests(pos).get("e7")?.sort()).toEqual(["e2", "e3", "e4", "e5", "e6"]);
  });
});

describe("dead positions (insufficient material)", () => {
  // A draw only when no sequence of legal moves can lead to checkmate.
  it.each([
    ["king and bishop vs king and bishop, bishops on the same colour", "4kb2/8/8/8/8/8/8/2B1K3 w - - 0 1"],
    ["king and two bishops on the same colour vs king", "4k3/8/8/8/8/8/7B/2B1K3 w - - 0 1"],
  ])("draws: %s", (_, fen) => {
    expect(gameOutcome(positionFromFen(fen))).toEqual({ kind: "insufficientMaterial" });
  });

  it.each([
    ["bishops on opposite colours (a mate is possible)", "4kb2/8/8/8/8/8/8/4KB2 w - - 0 1"],
    ["knight vs knight (a helpmate is possible)", "4kn2/8/8/8/8/8/8/4KN2 w - - 0 1"],
    ["two knights vs king (a helpmate is possible)", "4k3/8/8/8/8/8/8/1N2K1N1 w - - 0 1"],
    ["bishop vs knight (a helpmate is possible)", "4kn2/8/8/8/8/8/8/2B1K3 w - - 0 1"],
    ["a single pawn", "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"],
  ])("plays on: %s", (_, fen) => {
    expect(gameOutcome(positionFromFen(fen))).toBeNull();
  });

  it("ends the game the moment the last piece that could mate is captured", () => {
    const g = play(["e1d2"], newGame("4k3/8/8/8/8/8/3r4/4K3 w - - 0 1"));
    expect(outcomeOf(g)).toEqual({ kind: "insufficientMaterial" });
  });
});

describe("repetition and the 50-move rule", () => {
  it("counts repetitions that are not consecutive", () => {
    // Knights out and back by different routes: the start position recurs at
    // plies 4 and 8, with other positions in between.
    const g = play(["g1f3", "g8f6", "f3g1", "f6g8", "b1c3", "b8c6", "c3b1", "c6b8"], newGame());
    expect(outcomeOf(g)).toEqual({ kind: "threefoldRepetition" });
  });

  it("needs the same player to move", () => {
    // The same placement with the other side to move is a different position.
    const g = play(["g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1"], newGame());
    expect(outcomeOf(g)).toBeNull();
  });

  it("resets the count after a pawn move or capture", () => {
    const fen = (halfmoves: number) => `4k3/8/8/8/8/8/4P3/R3K3 w - - ${halfmoves} 60`;
    const g = play(["e2e3"], newGame(fen(99)));
    expect(fenField(g, 4)).toBe("0");
    expect(outcomeOf(g)).toBeNull();
  });

  it("is undone by taking the move back", () => {
    const g = play(["a1a2"], newGame("4k3/8/8/8/8/8/8/R3K3 w - - 99 80"));
    expect(outcomeOf(g)).toEqual({ kind: "fiftyMoveRule" });
    expect(outcomeOf(takeBack(g, 1))).toBeNull();
  });
});

/*
 * FIDE Laws of Chess (2023), https://handbook.fide.com/chapter/E012023
 * 9.2 / 9.3: threefold repetition and the 50-move rule are draws a player may
 * *claim*; until then the game goes on. 9.6.1 / 9.6.2: fivefold repetition and
 * 75 moves end it automatically (unless the last move mated). The play page
 * ends at the claim points, as most sites do; the analysis board and imported
 * games follow the Laws ("fide").
 */
describe("FIDE draw rules (analysis board and imported games)", () => {
  const knights = ["g1f3", "g8f6", "f3g1", "f6g8"]; // back to the start position

  it("threefold repetition is only a claim: the game goes on (9.2)", () => {
    const g = play([...knights, ...knights], newGame(), "fide");
    expect(outcomeOf(g, "fide")).toBeNull();
    expect(play(["e2e4"], g, "fide").moves).toHaveLength(9);
    expect(outcomeOf(g)).toEqual({ kind: "threefoldRepetition" }); // the play page ends here
  });

  it("the fifth occurrence ends the game (9.6.1)", () => {
    const four = play([...knights, ...knights, ...knights], newGame(), "fide");
    expect(outcomeOf(four, "fide")).toBeNull(); // the 4th occurrence
    const five = play(knights, four, "fide");
    expect(outcomeOf(five, "fide")).toEqual({ kind: "fivefoldRepetition" });
    expect(playUci(five, "e2e4", "fide")).toBeNull();
  });

  it("50 moves without a capture or pawn move is only a claim (9.3)", () => {
    const g = play(["a1a2", "e8d7"], newGame("4k3/8/8/8/8/8/8/R3K3 w - - 99 80"), "fide");
    expect(fenField(g, 4)).toBe("101");
    expect(outcomeOf(g, "fide")).toBeNull();
  });

  it("75 moves end the game (9.6.2)", () => {
    const g = play(["a1a2"], newGame("4k3/8/8/8/8/8/8/R3K3 w - - 149 120"), "fide");
    expect(outcomeOf(g, "fide")).toEqual({ kind: "seventyFiveMoveRule" });
    expect(playUci(g, "e8d7", "fide")).toBeNull();
  });

  it("…unless that move mated (9.6.2)", () => {
    // Ra8 is mate: the e6 king covers d7, e7 and f7; the rook the 8th rank.
    const g = play(["a1a8"], newGame("4k3/8/4K3/8/8/8/8/R7 w - - 149 120"), "fide");
    expect(outcomeOf(g, "fide")).toEqual({ kind: "checkmate", winner: "white" });
  });
});

/*
 * Game records: 9.6 (fivefold repetition, 75 moves) came with the FIDE Laws of
 * 1 July 2014. Older games were played without it, so reading a record never
 * stops at those; checkmate, stalemate and a dead position still end a game.
 */
describe("reading a game record", () => {
  const knights = ["g1f3", "g8f6", "f3g1", "f6g8"];

  it("goes on past a fifth repetition and 75 moves", () => {
    const five = play([...knights, ...knights, ...knights, ...knights], newGame(), "record");
    expect(outcomeOf(five, "fide")).toEqual({ kind: "fivefoldRepetition" });
    expect(outcomeOf(five, "record")).toBeNull();
    expect(play(["e2e4"], five, "record").moves).toHaveLength(17);
    const long = play(["a1a2", "e8d7"], newGame("4k3/8/8/8/8/8/8/R3K3 w - - 149 120"), "record");
    expect(long.moves).toHaveLength(2);
  });

  it("still ends at checkmate, stalemate and a dead position (5.1.1, 5.2.1, 5.2.2)", () => {
    const mated = play(["f2f3", "e7e5", "g2g4", "d8h4"], newGame(), "record");
    expect(outcomeOf(mated, "record")).toEqual({ kind: "checkmate", winner: "black" });
    // Qc7: Black's a8 king has no move and is not in check.
    const stalemate = play(["h2c7"], newGame("k7/8/1K6/8/8/8/7Q/8 w - - 0 1"), "record");
    expect(outcomeOf(stalemate, "record")).toEqual({ kind: "stalemate" });
    const dead = play(["c1c2", "b3c2"], newGame("8/8/8/8/8/1k6/8/K1Q5 w - - 0 1"), "record");
    expect(outcomeOf(dead, "record")).toEqual({ kind: "insufficientMaterial" });
    expect(playUci(dead, "a1b1", "record")).toBeNull();
  });
});

describe("famous and tricky positions", () => {
  it("en passant that uncovers a bishop's check is mate (Benko, Chess Life, April 1982)", () => {
    // 5. g5+ is a discovered check from h3; 5...f5 blocks; 6. gxf6 e.p. opens the line again.
    const g = play(
      ["e2e4", "e7e5", "d1h5", "b8c6", "g2g4", "d7d6", "f1h3", "e8d7", "g4g5", "f7f5", "g5f6"],
      newGame(),
    );
    expect(g.moves.at(-1)?.san).toBe("gxf6#");
    expect(outcomeOf(g)).toEqual({ kind: "checkmate", winner: "white" });
  });

  it("en passant as the only legal move is not stalemate (FIDE 3.7.3, 5.2.1)", () => {
    // Black: Ka8 boxed in by Kc7 and the b6 pawn; b4 is blocked by b3. White has just played c2-c4.
    const withEp = currentPosition(newGame("k7/2K5/1P6/8/1pP5/1P6/8/8 b - c3 0 1"));
    expect([...legalDests(withEp)].flatMap(([from, tos]) => tos.map((to) => `${from}${to}`))).toEqual([
      "b4c3",
    ]);
    expect(gameOutcome(withEp)).toBeNull();
    // Without the en passant right it is stalemate.
    expect(gameOutcome(positionFromFen("k7/2K5/1P6/8/1pP5/1P6/8/8 b - - 0 1"))).toEqual({
      kind: "stalemate",
    });
  });

  it("the Saavedra position: promoting to a queen only draws, to a rook wins (Saavedra, 1895)", () => {
    const start = newGame("8/8/1KP5/3r4/8/8/8/k7 w - - 0 1");
    const line = ["c6c7", "d5d6", "b6b5", "d6d5", "b5b4", "d5d4", "b4b3", "d4d3", "b3c2", "d3d4"];
    const queen = play([...line, "c7c8q", "d4c4", "c8c4"], start);
    expect(outcomeOf(queen)).toEqual({ kind: "stalemate" });
    const rook = play([...line, "c7c8r", "d4a4", "c2b3"], start);
    expect(outcomeOf(rook)).toBeNull(); // and Rc1# or Kxa4 next
  });
});

describe("positions from a FEN", () => {
  it.each([
    ["the side not to move is in check (FIDE 3.9)", "4k3/4R3/8/8/8/8/8/4K3 w - - 0 1"],
    ["the kings touch (FIDE 3.8)", "8/8/8/8/8/8/8/Kk6 w - - 0 1"],
    ["a pawn on the first or last rank (FIDE 3.7.5)", "P3k3/8/8/8/8/8/8/4K3 w - - 0 1"],
    // FIDE 3.10.3: a position no series of legal moves can reach. Engines may crash on these.
    ["two knights give check at once", "8/8/N7/2k5/N7/8/8/3K4 b - - 0 1"],
    ["three pieces give check", "8/8/8/4k3/8/3N4/1B6/4R1K1 b - - 0 1"],
    ["White has nine pawns", "4k3/8/8/8/8/P7/PPPPPPPP/4K3 w - - 0 1"],
    ["White has more promoted pieces than missing pawns", "4k3/8/8/8/8/8/PPPPPPPP/QQQ1K3 w - - 0 1"],
  ])("is refused when %s", (_why, fen) => {
    expect(() => newGame(fen)).toThrow(InvalidPositionError);
  });

  it("accepts a real double check: a knight that uncovered a rook", () => {
    expect(() => newGame("4k3/8/3N4/8/8/8/8/4RK2 b - - 0 1")).not.toThrow();
  });

  it("drops castling rights whose rook is gone (FIDE 3.8.2.1; Stockfish 16.1 hung on this FEN)", () => {
    expect(currentFen(newGame("4k3/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"))).toBe(
      "4k3/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQ - 0 1",
    );
  });

  it("drops an en passant square no pawn could have used", () => {
    expect(currentFen(newGame("4k3/8/8/8/8/8/8/4K3 w - e3 0 1")).split(" ")[3]).toBe("-");
  });
});

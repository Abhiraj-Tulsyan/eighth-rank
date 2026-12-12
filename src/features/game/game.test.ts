import { makeFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import { makeSquare } from "chessops/util";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  agreeDraw,
  checkedColor,
  currentFen,
  currentPosition,
  describeOutcome,
  exploreDests,
  flag,
  type Game,
  type GameOutcome,
  gameOutcome,
  INITIAL_FEN,
  InvalidPositionError,
  legalDests,
  moveRows,
  needsPromotion,
  newGame,
  outcomeOf,
  outcomeReason,
  PROMOTION_ROLES,
  playMove,
  playUci,
  positionFromFen,
  resign,
  resultOf,
  type SquareName,
  takeBack,
  winnerOf,
} from "./game";

/** Plays a list of UCI moves, failing the test on any illegal one. */
function play(ucis: string[], game: Game = newGame()): Game {
  return ucis.reduce((g, uci) => {
    const next = playUci(g, uci);
    if (!next) throw new Error(`illegal move in test setup: ${uci} at ${currentFen(g)}`);
    return next;
  }, game);
}

const sans = (g: Game) => g.moves.map((m) => m.san);

describe("starting position", () => {
  it("has 20 legal moves and White to move", () => {
    const pos = currentPosition(newGame());
    const total = [...legalDests(pos).values()].reduce((n, d) => n + d.length, 0);
    expect(total).toBe(20);
    expect(pos.turn).toBe("white");
    expect(currentFen(newGame())).toBe(INITIAL_FEN);
  });

  it("rejects illegal and nonsense moves", () => {
    const g = newGame();
    expect(playMove(g, "e2", "e5")).toBeNull();
    expect(playMove(g, "e7", "e5")).toBeNull(); // Black's pawn, White to move
    expect(playMove(g, "e3", "e4")).toBeNull(); // empty square
    expect(playMove(g, "zz" as SquareName, "e4")).toBeNull();
    expect(playMove(g, "e2", "e4", "queen")).toBeNull(); // promotion piece on a normal move
  });
});

describe("standard algebraic notation", () => {
  it("writes pawn moves, piece moves, captures and checks", () => {
    const g = play(["e2e4", "f7f6", "d1h5", "g7g6", "h5g6"]);
    expect(sans(g)).toEqual(["e4", "f6", "Qh5+", "g6", "Qxg6+"]);
    expect(checkedColor(currentPosition(g))).toBe("black");
  });

  it("disambiguates two knights that can reach the same square", () => {
    const g = newGame("4k3/8/8/8/8/5N2/8/1N2K3 w - - 0 1");
    expect(playMove(g, "b1", "d2")?.moves[0]?.san).toBe("Nbd2");
    expect(playMove(g, "f3", "d2")?.moves[0]?.san).toBe("Nfd2");
  });

  it("marks checkmate with # (fool's mate)", () => {
    const g = play(["f2f3", "e7e5", "g2g4", "d8h4"]);
    expect(sans(g)).toEqual(["f3", "e5", "g4", "Qh4#"]);
    const outcome = gameOutcome(currentPosition(g));
    expect(outcome).toEqual({ kind: "checkmate", winner: "black" });
    expect(resultOf(outcome)).toBe("0-1");
    expect(describeOutcome(outcome as NonNullable<typeof outcome>)).toBe("Checkmate — Black wins");
  });
});

describe("castling", () => {
  const ready = () => play(["e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "f8c5"]);

  it.each([
    ["king two squares", "e1", "g1"],
    ["king onto rook", "e1", "h1"],
  ] as const)("kingside by %s is O-O and sent to engines as e1g1", (_, from, to) => {
    const g = playMove(ready(), from, to);
    expect(g?.moves.at(-1)).toMatchObject({ san: "O-O", uci: "e1g1", from: "e1", to: "g1" });
    const board = currentFen(g as Game).split(" ")[0];
    expect(board?.endsWith("RNBQ1RK1")).toBe(true);
  });

  it("works on both wings for both colours", () => {
    const start = newGame("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
    expect(playMove(start, "e1", "c1")?.moves[0]).toMatchObject({ san: "O-O-O", uci: "e1c1" });

    const whiteShort = playMove(start, "e1", "g1") as Game; // rook to f1 now attacks f8
    expect(playMove(whiteShort, "e8", "a8")?.moves[1]).toMatchObject({ san: "O-O-O", uci: "e8c8" });
    expect(playMove(whiteShort, "e8", "g8")).toBeNull();

    const quiet = playMove(start, "a1", "a2") as Game;
    expect(playMove(quiet, "e8", "h8")?.moves[1]).toMatchObject({ san: "O-O", uci: "e8g8" });
  });

  it("is refused through an attacked square", () => {
    // After White's O-O-O the rook on d1 attacks d8, which Black's king must cross.
    const g = playMove(newGame("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"), "e1", "c1") as Game;
    expect(playMove(g, "e8", "c8")).toBeNull();
    // The black rook on f8 attacks f1.
    expect(playMove(newGame("k4r2/8/8/8/8/8/8/4K2R w K - 0 1"), "e1", "g1")).toBeNull();
  });
});

describe("en passant", () => {
  it("captures the passed pawn and writes exd6", () => {
    const g = play(["e2e4", "a7a6", "e4e5", "d7d5", "e5d6"]);
    expect(g.moves.at(-1)?.san).toBe("exd6");
    const board = currentFen(g).split(" ")[0];
    expect(board).toBe("rnbqkbnr/1pp1pppp/p2P4/8/8/8/PPPP1PPP/RNBQKBNR");
  });

  it("is only possible right after the double step", () => {
    const g = play(["e2e4", "a7a6", "e4e5", "d7d5", "h2h3", "h7h6"]);
    expect(playMove(g, "e5", "d6")).toBeNull();
  });
});

describe("promotion", () => {
  const start = () => newGame("8/P7/8/8/8/8/8/k6K w - - 0 1");

  it("needs a piece choice", () => {
    expect(needsPromotion(currentPosition(start()), "a7", "a8")).toBe(true);
    expect(playMove(start(), "a7", "a8")).toBeNull();
  });

  it("supports every piece, including under-promotion", () => {
    const got = PROMOTION_ROLES.map((role) => playMove(start(), "a7", "a8", role)?.moves[0]);
    expect(got.map((m) => m?.san)).toEqual(["a8=Q+", "a8=R+", "a8=B", "a8=N"]);
    expect(got.map((m) => m?.uci)).toEqual(["a7a8q", "a7a8r", "a7a8b", "a7a8n"]);
  });

  it("works with a capture", () => {
    const g = newGame("1r5k/P7/8/8/8/8/8/K7 w - - 0 1");
    expect(playMove(g, "a7", "b8", "queen")?.moves[0]?.san).toBe("axb8=Q+");
  });

  it("is not triggered by other pieces or other ranks", () => {
    const pos = positionFromFen("7k/P7/8/8/8/8/4P3/4R2K w - - 0 1");
    expect(needsPromotion(pos, "e1", "e8")).toBe(false);
    expect(needsPromotion(pos, "e2", "e4")).toBe(false);
    expect(needsPromotion(pos, "a7", "b8")).toBe(false); // no piece to capture
    expect(needsPromotion(pos, "zz" as SquareName, "a8")).toBe(false);
  });

  it("parses promotions from UCI", () => {
    expect(playUci(start(), "a7a8n")?.moves[0]?.san).toBe("a8=N");
  });
});

describe("game end", () => {
  it("detects stalemate and allows no moves", () => {
    const g = newGame("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1");
    const pos = currentPosition(g);
    expect(gameOutcome(pos)).toEqual({ kind: "stalemate" });
    expect(legalDests(pos).size).toBe(0);
    expect(playMove(g, "h8", "h7")).toBeNull();
    expect(resultOf(gameOutcome(pos))).toBe("1/2-1/2");
    expect(describeOutcome({ kind: "stalemate" })).toBe("Stalemate — draw");
  });

  it.each([
    ["king vs king", "8/8/8/4k3/8/8/8/4K3 w - - 0 1"],
    ["king and bishop vs king", "8/8/8/4k3/8/8/8/3BK3 w - - 0 1"],
    ["king and knight vs king", "8/8/8/4k3/8/8/8/3NK3 b - - 0 1"],
  ])("detects insufficient material: %s", (_, fen) => {
    expect(gameOutcome(positionFromFen(fen))).toEqual({ kind: "insufficientMaterial" });
  });

  it("does not call a rook ending insufficient", () => {
    expect(gameOutcome(positionFromFen("8/8/8/4k3/8/8/8/3RK3 w - - 0 1"))).toBeNull();
  });

  it("describes every outcome", () => {
    expect(describeOutcome({ kind: "checkmate", winner: "white" })).toBe("Checkmate — White wins");
    expect(describeOutcome({ kind: "insufficientMaterial" })).toBe("Insufficient material — draw");
    expect(resultOf(null)).toBe("*");
    expect(resultOf({ kind: "checkmate", winner: "white" })).toBe("1-0");
  });

  it("reports no check in a quiet position", () => {
    expect(checkedColor(currentPosition(newGame()))).toBe(false);
  });
});

describe("positions from FEN", () => {
  it("rejects malformed and impossible positions", () => {
    expect(() => newGame("not a fen")).toThrow(InvalidPositionError);
    expect(() => newGame("8/8/8/8/8/8/8/KK5k w - - 0 1")).toThrow(InvalidPositionError);
  });

  it("normalizes the stored start FEN", () => {
    expect(newGame(`  ${INITIAL_FEN}  `).startFen).toBe(INITIAL_FEN);
  });
});

describe("move rows", () => {
  it("pairs moves under their move number", () => {
    const rows = moveRows(play(["e2e4", "e7e5", "g1f3"]));
    expect(rows).toEqual([
      { number: 1, white: { san: "e4", ply: 0 }, black: { san: "e5", ply: 1 } },
      { number: 2, white: { san: "Nf3", ply: 2 }, black: null },
    ]);
  });

  it("starts with an empty white cell when Black moves first", () => {
    const g = play(["e7e5", "g1f3"], newGame("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"));
    expect(moveRows(g)).toEqual([
      { number: 1, white: null, black: { san: "e5", ply: 0 } },
      { number: 2, white: { san: "Nf3", ply: 1 }, black: null },
    ]);
  });

  it("is empty for a new game", () => {
    expect(moveRows(newGame())).toEqual([]);
  });
});

describe("UCI input", () => {
  it.each(["", "e2", "e2e9", "e7e8x", "E2E4", "e2e4 "])("rejects %j", (uci) => {
    expect(playUci(newGame(), uci)).toBeNull();
  });
});

describe("random legal games (property test)", () => {
  it("every move gets valid SAN, and replaying the UCI moves reproduces the game", () => {
    fc.assert(
      fc.property(fc.array(fc.nat(), { minLength: 1, maxLength: 120 }), (choices) => {
        let game = newGame();
        for (const choice of choices) {
          const pos = currentPosition(game);
          const moves = [...pos.allDests()].flatMap(([from, dests]) =>
            [...dests].map((to) => ({ from: makeSquare(from), to: makeSquare(to) })),
          );
          if (moves.length === 0) break;
          const pick = moves[choice % moves.length] as { from: SquareName; to: SquareName };
          const promotion = needsPromotion(pos, pick.from, pick.to)
            ? PROMOTION_ROLES[choice % PROMOTION_ROLES.length]
            : undefined;

          const next = playMove(game, pick.from, pick.to, promotion);
          expect(next, `${pick.from}${pick.to} at ${currentFen(game)}`).not.toBeNull();
          const played = (next as Game).moves.at(-1);

          // SAN must parse back to a legal move in the position before it.
          const parsed = parseSan(currentPosition(game), played?.san ?? "");
          expect(parsed, `SAN ${played?.san} at ${currentFen(game)}`).toBeDefined();
          game = next as Game;
        }

        const replayed = play(game.moves.map((m) => m.uci));
        expect(currentFen(replayed)).toBe(currentFen(game));
        expect(makeFen(currentPosition(game).toSetup())).toBe(currentFen(game));
      }),
      { numRuns: 300 },
    );
  });
});

describe("draws by rule, resignation and take-back", () => {
  it("draws by threefold repetition (knights out and back twice)", () => {
    const shuffle = ["g1f3", "g8f6", "f3g1", "f6g8"];
    const twice = play([...shuffle, ...shuffle.slice(0, 3)]);
    expect(outcomeOf(twice)).toBeNull(); // the start position has occurred twice so far
    const thrice = play([...shuffle, ...shuffle]);
    expect(outcomeOf(thrice)).toEqual({ kind: "threefoldRepetition" });
    expect(describeOutcome({ kind: "threefoldRepetition" })).toBe("Threefold repetition — draw");
    expect(resultOf(outcomeOf(thrice))).toBe("1/2-1/2");
    expect(playUci(thrice, "e2e4")).toBeNull(); // no moves after the game ended
  });

  it("does not count positions that differ only in castling rights", () => {
    // Rooks out and back: the board looks like the start again, but castling
    // rights are gone, so it is a different position under the rules.
    const start = newGame("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
    const lap = ["h1g1", "h8g8", "g1h1", "g8h8"];
    // The start board appears three times (start, after lap 1, after lap 2),
    // but only twice without castling rights: no draw.
    expect(outcomeOf(play([...lap, ...lap], start))).toBeNull();
    // Rooks on g1/g8 with White to move (no K/k rights) occurs after half-moves 2, 6 and 10: draw.
    expect(outcomeOf(play([...lap, ...lap, "h1g1", "h8g8"], start))).toEqual({ kind: "threefoldRepetition" });
  });

  it("draws by the 50-move rule after 100 quiet half-moves", () => {
    const fen = (halfmoves: number) => `8/8/8/4k3/8/8/8/R3K3 w - - ${halfmoves} 80`;
    expect(outcomeOf(newGame(fen(99)))).toBeNull();
    expect(outcomeOf(play(["a1a2"], newGame(fen(99))))).toEqual({ kind: "fiftyMoveRule" });
    expect(describeOutcome({ kind: "fiftyMoveRule" })).toBe("50-move rule — draw");
  });

  it('under the "explore" rules a dead position (FIDE 5.2.2) does not end play; checkmate and stalemate still do', () => {
    // White: Ke3, Ng1; Black: Ke6: no mate by any series of legal moves.
    const dead = newGame("8/8/4k3/8/8/4K3/8/6N1 w - - 0 1");
    expect(outcomeOf(dead)).toEqual({ kind: "insufficientMaterial" });
    expect(outcomeOf(dead, "record")).toEqual({ kind: "insufficientMaterial" });
    expect(outcomeOf(dead, "explore")).toBeNull();
    expect(playMove(dead, "g1", "f3", undefined, "record")).toBeNull();
    const after = playMove(dead, "g1", "f3", undefined, "explore");
    expect(after?.moves.map((m) => m.san)).toEqual(["Nf3"]);
    expect(legalDests(currentPosition(dead)).size).toBe(0);
    expect(exploreDests(currentPosition(dead)).get("g1")).toEqual(["e2", "f3", "h3"]);
    // Stalemate (5.2.1) and checkmate (5.1.1) end it under every rule.
    const stalemate = newGame("4k3/4P3/4K3/8/8/8/8/8 b - - 0 1");
    expect(outcomeOf(stalemate, "explore")).toEqual({ kind: "stalemate" });
    expect(exploreDests(currentPosition(stalemate)).size).toBe(0);
    const mated = play(["a1a8"], newGame("4k3/8/4K3/8/8/8/8/R7 w - - 0 1"));
    expect(outcomeOf(mated, "explore")).toEqual({ kind: "checkmate", winner: "white" });
    // Repetition never ends it, as with "record".
    const lap = ["e3d3", "e6d6", "d3e3", "d6e6"];
    let g = dead;
    for (const uci of [...lap, ...lap]) g = playUci(g, uci, "explore") ?? g;
    expect(g.moves).toHaveLength(8);
    expect(outcomeOf(g, "explore")).toBeNull();
  });

  it("checkmate on the 100th half-move is still checkmate", () => {
    const g = play(["a1a8"], newGame("4k3/8/4K3/8/8/8/8/R7 w - - 99 80"));
    expect(outcomeOf(g)).toEqual({ kind: "checkmate", winner: "white" });
  });

  it("resignation ends the game for the other side", () => {
    const g = resign(play(["e2e4"]), "black");
    expect(outcomeOf(g)).toEqual({ kind: "resignation", winner: "white" });
    expect(resultOf(outcomeOf(g))).toBe("1-0");
    expect(describeOutcome({ kind: "resignation", winner: "white" })).toBe("Black resigned — White wins");
    expect(playUci(g, "e7e5")).toBeNull();
    expect(resign(g, "white")).toBe(g); // already over
  });

  it("take-back removes moves and any resignation", () => {
    const g = resign(play(["e2e4", "e7e5", "g1f3"]), "black");
    const back = takeBack(g, 2);
    expect(back.moves.map((m) => m.san)).toEqual(["e4"]);
    expect(back.resigned).toBeUndefined();
    expect(takeBack(g, 99).moves).toEqual([]);
    expect(takeBack(g, -1).moves).toHaveLength(3);
  });
});

describe("time-outs (FIDE 6.9) and agreed draws", () => {
  /** The side to move in `fen` runs out of time. */
  const outOfTime = (fen: string) => outcomeOf(flag(newGame(fen)));

  it("a player whose time runs out loses when the opponent can still checkmate", () => {
    // Black's lone king runs out against king and queen.
    expect(outOfTime("4k3/8/8/8/8/8/8/3QK3 b - - 0 1")).toEqual({ kind: "timeout", winner: "white" });
    // A pawn can still become a queen.
    expect(outOfTime("4k3/8/8/8/8/8/4P3/4K3 b - - 0 1")).toEqual({ kind: "timeout", winner: "white" });
    // Two knights cannot force mate, but a mate is possible: not a draw.
    expect(outOfTime("4k3/8/8/8/8/8/8/1N2KN2 b - - 0 1")).toEqual({ kind: "timeout", winner: "white" });
    // A knight against a rook: the rook can block its own king's square (Kh8 Rg8, Kh6 Nf7#).
    expect(outOfTime("4k3/8/8/2n5/8/8/8/R3K3 w - - 0 1")).toEqual({ kind: "timeout", winner: "black" });
    // Bishops on opposite colours: a mate is possible (Kh1 Bh2 against Kf2 Be4#).
    expect(outOfTime("4k3/8/8/8/3b4/8/8/4KB2 w - - 0 1")).toEqual({ kind: "timeout", winner: "black" });
  });

  it("is a draw when the opponent cannot checkmate by any series of legal moves", () => {
    // King and queen run out of time against a lone king.
    expect(outOfTime("4k3/8/8/8/8/8/8/3QK3 w - - 0 1")).toEqual({ kind: "timeoutDraw", flagged: "white" });
    // King and pawn against a lone king.
    expect(outOfTime("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1")).toEqual({ kind: "timeoutDraw", flagged: "white" });
    // A lone knight against queens only: the queen could always take the checking knight
    // (chessops' rule, as lichess applies it).
    expect(outOfTime("4k3/8/8/2q5/8/8/8/1N2K3 b - - 0 1")).toEqual({ kind: "timeoutDraw", flagged: "black" });
  });

  it("a dead position is already a draw: a clock running out no longer matters", () => {
    const dead = newGame("4k3/8/8/8/8/8/8/1N2K3 b - - 0 1"); // king and knight against a king
    expect(outcomeOf(dead)).toEqual({ kind: "insufficientMaterial" });
    expect(flag(dead)).toBe(dead);
  });

  it("ends the game: no more moves, the result and the words", () => {
    const lost = flag(play(["e2e4"])); // Black's time ran out after 1.e4
    expect(lost.flagged).toBe("black");
    expect(playUci(lost, "e7e5")).toBeNull();
    const outcome = outcomeOf(lost);
    if (!outcome) throw new Error("the game should be over");
    expect(resultOf(outcome)).toBe("1-0");
    expect(winnerOf(outcome)).toBe("white");
    expect(describeOutcome(outcome)).toBe("Black ran out of time — White wins");
    expect(outcomeReason(outcome)).toBe("Black ran out of time");
    expect(flag(lost)).toBe(lost); // already over

    const drawn: GameOutcome = { kind: "timeoutDraw", flagged: "white" };
    expect(resultOf(drawn)).toBe("1/2-1/2");
    expect(winnerOf(drawn)).toBeNull();
    expect(describeOutcome(drawn)).toBe("White ran out of time, but Black cannot checkmate — draw");
    expect(outcomeReason(drawn)).toBe("White out of time; Black cannot checkmate");
  });

  it("an agreed draw ends the game as a draw", () => {
    const g = agreeDraw(play(["e2e4", "e7e5"]));
    expect(outcomeOf(g)).toEqual({ kind: "drawAgreed" });
    expect(resultOf(outcomeOf(g))).toBe("1/2-1/2");
    expect(describeOutcome({ kind: "drawAgreed" })).toBe("Draw agreed");
    expect(outcomeReason({ kind: "drawAgreed" })).toBe("Draw agreed");
    expect(playUci(g, "g1f3")).toBeNull();
    expect(agreeDraw(g)).toBe(g);
    const mated = play(["f2f3", "e7e5", "g2g4", "d8h4"]); // fool's mate
    expect(agreeDraw(mated)).toBe(mated);
  });

  it("take-back removes a time-out or an agreed draw", () => {
    const g = play(["e2e4", "e7e5"]);
    expect(takeBack(flag(g), 1).flagged).toBeUndefined();
    expect(takeBack(agreeDraw(g), 1).drawAgreed).toBeUndefined();
  });
});

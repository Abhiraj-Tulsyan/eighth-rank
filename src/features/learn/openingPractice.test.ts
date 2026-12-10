import { describe, expect, it } from "vitest";
import type { SquareName } from "@/features/game/game";
import { gameFromPgn } from "@/features/game/pgn";
import {
  canPractise,
  expectedMove,
  playBookMove,
  practiceGame,
  practiceTurn,
  startPractice,
  tryMove,
} from "./openingPractice";

/** The Ruy Lopez, C60 in lichess's list. */
const ruyLopez = gameFromPgn("1. e4 e5 2. Nf3 Nc6 3. Bb5");
const sans = (p: ReturnType<typeof startPractice>) => practiceGame(p).moves.map((m) => m.san);

describe("practising an opening as White", () => {
  it("you play White's book moves and the book answers for Black, until the line is complete", () => {
    let p = startPractice(ruyLopez, "white");
    expect(practiceTurn(p)).toBe("learner");
    expect(expectedMove(p)?.san).toBe("e4");

    p = tryMove(p, "e2", "e4");
    expect(sans(p)).toEqual(["e4"]);
    expect(practiceTurn(p)).toBe("book");
    expect(expectedMove(p)).toBeNull();
    p = playBookMove(p);
    expect(sans(p)).toEqual(["e4", "e5"]);

    p = playBookMove(tryMove(p, "g1", "f3"));
    p = tryMove(p, "f1", "b5");
    expect(sans(p)).toEqual(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
    expect(practiceTurn(p)).toBe("complete");
  });

  it("a legal move that is not the book move is not played, and is marked wrong until the right one", () => {
    let p = startPractice(ruyLopez, "white");
    p = tryMove(p, "d2", "d4");
    expect(p).toMatchObject({ played: 0, wrong: true });
    expect(practiceTurn(p)).toBe("learner");
    expect(expectedMove(p)).toMatchObject({ san: "e4", from: "e2", to: "e4" });
    p = tryMove(p, "e2", "e4");
    expect(p).toMatchObject({ played: 1, wrong: false });
  });

  it("an illegal move, or a move out of turn, changes nothing", () => {
    const p = startPractice(ruyLopez, "white");
    expect(tryMove(p, "e2", "e5")).toBe(p);
    const waiting = tryMove(p, "e2", "e4");
    expect(tryMove(waiting, "e7", "e5")).toBe(waiting);
    // The book only moves on its own turn.
    expect(playBookMove(p)).toBe(p);
  });
});

describe("practising an opening as Black", () => {
  it("the book opens for White, and the last move can be the book's", () => {
    let p = startPractice(ruyLopez, "black");
    expect(practiceTurn(p)).toBe("book");
    p = playBookMove(p);
    p = tryMove(p, "e7", "e5");
    p = playBookMove(p);
    p = tryMove(p, "b8", "c6");
    expect(practiceTurn(p)).toBe("book");
    p = playBookMove(p);
    expect(sans(p)).toEqual(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
    expect(practiceTurn(p)).toBe("complete");
  });

  it("a line ending in checkmate is complete with the mating move (Fool's Mate)", () => {
    let p = startPractice(gameFromPgn("1. f3 e5 2. g4 Qh4#"), "black");
    p = playBookMove(p);
    p = playBookMove(tryMove(p, "e7", "e5"));
    p = tryMove(p, "d8", "h4");
    expect(sans(p)).toEqual(["f3", "e5", "g4", "Qh4#"]);
    expect(practiceTurn(p)).toBe("complete");
  });
});

describe("special moves", () => {
  it("castling counts whether the king is dropped on its square or on the rook", () => {
    // Ruy Lopez: Morphy Defense, C78 in lichess's list.
    const line = gameFromPgn("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O");
    let p = startPractice(line, "white");
    for (const [from, to] of [
      ["e2", "e4"],
      ["g1", "f3"],
      ["f1", "b5"],
      ["b5", "a4"],
    ] as const) {
      p = playBookMove(tryMove(p, from, to));
    }
    expect(tryMove(p, "e1", "g1").played).toBe(9);
    expect(tryMove(p, "e1", "h1").played).toBe(9);
    expect(tryMove(p, "e1", "f1").wrong).toBe(true);
  });

  it("a promotion must be to the book's piece (the Lasker Trap's knight)", () => {
    // Albin Countergambit, Lasker Trap: Black underpromotes to a knight, with check.
    const line = gameFromPgn(
      "1. d4 d5 2. c4 e5 3. dxe5 d4 4. e3 Bb4+ 5. Bd2 dxe3 6. Bxb4 exf2+ 7. Ke2 fxg1=N+",
    );
    let p = startPractice(line, "black");
    const black: [SquareName, SquareName][] = [
      ["d7", "d5"],
      ["e7", "e5"],
      ["d5", "d4"],
      ["f8", "b4"],
      ["d4", "e3"],
      ["e3", "f2"],
    ];
    for (const [from, to] of black) {
      p = tryMove(playBookMove(p), from, to);
    }
    p = playBookMove(p);
    expect(expectedMove(p)?.san).toBe("fxg1=N+");
    expect(tryMove(p, "f2", "g1", "queen").wrong).toBe(true);
    expect(tryMove(p, "f2", "g1").played).toBe(p.played); // a promotion needs a piece
    const done = tryMove(p, "f2", "g1", "knight");
    expect(practiceTurn(done)).toBe("complete");
  });
});

describe("which side can be practised", () => {
  it("a one-move line has nothing for Black to find", () => {
    const amar = gameFromPgn("1. Nh3");
    expect(canPractise(amar, "white")).toBe(true);
    expect(canPractise(amar, "black")).toBe(false);
    expect(canPractise(ruyLopez, "black")).toBe(true);
  });

  it("follows the side to move of a line that starts with Black", () => {
    const line = gameFromPgn('[FEN "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"]\n\n1... c5');
    expect(canPractise(line, "white")).toBe(false);
    const p = startPractice(line, "black");
    expect(practiceTurn(p)).toBe("learner");
    expect(practiceTurn(tryMove(p, "c7", "c5"))).toBe("complete");
  });
});

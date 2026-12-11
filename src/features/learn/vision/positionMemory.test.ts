/**
 * Remember a position: the positions it shows and the scoring of a
 * placement. Legality is checked again here with chessops' own setup
 * validation and an independent count of the pieces; positions from real
 * games are replayed with chessops' PGN reader, not the app's.
 */
import { Chess } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { parsePgn, startingPosition } from "chessops/pgn";
import { parseSan } from "chessops/san";
import { emptySetup } from "chessops/setup";
import { makeSquare } from "chessops/util";
import { beforeAll, describe, expect, it } from "vitest";
import type { SquareName } from "@/features/game/game";
import { loadChampionships, type Match } from "../championships";
import {
  boardOf,
  codeOf,
  FIRST_GAME_PLY,
  gamePosition,
  LAST_GAME_PLY,
  moveLabel,
  type Placement,
  pieceCount,
  pieceName,
  placementFen,
  placementFromFen,
  placementSentence,
  positionOf,
  randomPosition,
  scoreLine,
  scorePlacement,
} from "./positionMemory";
import { Rng } from "./random";

/** Counts each letter on the board, read square by square from the placement. */
function letters(placement: Placement): Record<string, number> {
  const count: Record<string, number> = {};
  for (const code of Object.values(placement)) count[code as string] = (count[code as string] ?? 0) + 1;
  return count;
}

/** FIDE Laws 2.1: a1 is dark; a square is dark when file + rank is even. */
const dark = (sq: string) => (sq.charCodeAt(0) - 96 + Number(sq[1])) % 2 === 0;

describe("random positions", () => {
  for (const count of [5, 8, 12]) {
    it(`have ${count} pieces and are legal chess positions, over 400 seeds`, () => {
      for (let seed = 1; seed <= 400; seed++) {
        const { placement, turn } = randomPosition(new Rng(seed * 7919 + count), count);
        expect(pieceCount(placement)).toBe(count);
        const n = letters(placement);
        // Exactly one king each.
        expect(n.K).toBe(1);
        expect(n.k).toBe(1);
        // No pawn on the first or last rank (FIDE Laws 3.7).
        for (const [sq, code] of Object.entries(placement)) {
          if (code === "P" || code === "p") expect(["1", "8"]).not.toContain(sq[1]);
        }
        // No promoted pieces: at most one queen, two rooks, bishops and knights, eight pawns a side.
        for (const [code, most] of Object.entries({ Q: 1, R: 2, B: 2, N: 2, P: 8 })) {
          expect(n[code] ?? 0).toBeLessThanOrEqual(most);
          expect(n[code.toLowerCase()] ?? 0).toBeLessThanOrEqual(most);
        }
        // A side's two bishops are on squares of different colours, as they start.
        for (const b of ["B", "b"]) {
          const squares = Object.entries(placement)
            .filter(([, c]) => c === b)
            .map(([sq]) => sq);
          if (squares.length === 2) expect(dark(squares[0] as string)).not.toBe(dark(squares[1] as string));
        }
        // chessops' setup validation: one king each, no back-rank pawns, the side not to move not in check.
        const setup = emptySetup();
        setup.board = boardOf(placement);
        setup.turn = turn;
        const pos = Chess.fromSetup(setup);
        expect(pos.isOk, `seed ${seed}: ${placementFen(placement)}`).toBe(true);
        // And the side to move is not in check either: a calm position.
        expect(pos.unwrap().isCheck()).toBe(false);
      }
    });
  }

  it("are the same for the same seed, and differ between seeds", () => {
    expect(randomPosition(new Rng(42), 8)).toEqual(randomPosition(new Rng(42), 8));
    expect(placementFen(randomPosition(new Rng(42), 8).placement)).not.toBe(
      placementFen(randomPosition(new Rng(43), 8).placement),
    );
  });

  it("spread both colours' pieces evenly: 12 pieces give each side six", () => {
    for (let seed = 1; seed <= 50; seed++) {
      const n = Object.values(randomPosition(new Rng(seed), 12).placement);
      expect(n.filter((c) => c === (c as string).toUpperCase())).toHaveLength(6);
    }
  });
});

describe("the legality check", () => {
  it("refuses two kings of one colour, pawns on a back rank, and the side not to move in check", () => {
    // A legal position: kings far apart, White to move.
    expect(positionOf({ e1: "K", e8: "k", d4: "N" }, "white")).not.toBeNull();
    expect(positionOf({ e1: "K", e8: "k", a1: "K" }, "white")).toBeNull(); // two white kings
    expect(positionOf({ e1: "K", d4: "N" }, "white")).toBeNull(); // no black king
    expect(positionOf({ e1: "K", e8: "k", a8: "P" }, "white")).toBeNull(); // a pawn on the last rank
    expect(positionOf({ e1: "K", e8: "k", a1: "p" }, "white")).toBeNull(); // a pawn on the first rank
    // The rook on e5 checks the black king on e8 along the file: legal only with Black to move.
    expect(positionOf({ e1: "K", e8: "k", e5: "R" }, "black")).not.toBeNull();
    expect(positionOf({ e1: "K", e8: "k", e5: "R" }, "white")).toBeNull();
  });
});

describe("positions from real games", () => {
  let matches: Match[];
  beforeAll(async () => {
    matches = await loadChampionships();
  });

  it("are the position in that game after a move numbered 10 to 40, replayed with chessops", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const position = gamePosition(new Rng(seed), matches);
      const source = position.source as string;
      // "Lasker – Steinitz, 1894, after 23. Nf3" (White's move) or "after 23... Nf6" (Black's).
      const m = source.match(/^(.+) – (.+), (\d{4}), after (\d+)(\.|\.\.\.) (\S+)$/);
      expect(m, source).not.toBeNull();
      const [, white, black, year, number, dots, san] = m as RegExpMatchArray;
      expect(Number(number)).toBeGreaterThanOrEqual(10);
      expect(Number(number)).toBeLessThanOrEqual(40);
      const ply = 2 * Number(number) - (dots === "." ? 1 : 0);
      // Find the game: that year's match, those players, a game whose move at that ply is that one.
      const candidates = matches
        .filter((x) => x.year === Number(year))
        .flatMap((x) => x.games)
        .filter((g) => g.white.startsWith(white as string) && g.black.startsWith(black as string));
      const replayed = candidates.flatMap((g) => {
        const game = parsePgn(g.pgn)[0];
        if (!game) return [];
        const pos = startingPosition(game.headers).unwrap();
        let i = 0;
        let sanAt = "";
        for (const node of game.moves.mainline()) {
          i += 1;
          const move = parseSan(pos, node.san);
          if (!move) return [];
          pos.play(move);
          if (i === ply) {
            sanAt = node.san;
            break;
          }
        }
        return i === ply && sanAt === san ? [placementFen(placementFromFen(makeBoard(pos)))] : [];
      });
      expect(replayed, source).toContain(placementFen(position.placement));
      // The side to move is the other side.
      expect(position.turn).toBe(dots === "." ? "black" : "white");
    }
  });

  it("come from plies 19 to 80 (after White's 10th move to after Black's 40th)", () => {
    expect(FIRST_GAME_PLY).toBe(19);
    expect(LAST_GAME_PLY).toBe(80);
    expect(moveLabel(19, "Nf3")).toBe("10. Nf3");
    expect(moveLabel(80, "Kg7")).toBe("40... Kg7");
  });
});

/** The board part of a chessops position, written square by square. */
function makeBoard(pos: Chess): string {
  const rows: string[] = [];
  for (let rank = 7; rank >= 0; rank--) {
    let row = "";
    let empty = 0;
    for (let file = 0; file < 8; file++) {
      const piece = pos.board.get(rank * 8 + file);
      if (!piece) {
        empty += 1;
        continue;
      }
      if (empty) row += String(empty);
      empty = 0;
      row += codeOf(piece.color, piece.role);
    }
    rows.push(row + (empty ? String(empty) : ""));
  }
  return rows.join("/");
}

describe("placements", () => {
  it("read and write FEN board parts", () => {
    const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";
    const placement = placementFromFen(`${start} w KQkq - 0 1`);
    expect(pieceCount(placement)).toBe(32);
    expect(placement.e1).toBe("K");
    expect(placement.d8).toBe("q");
    expect(placement.e4).toBeUndefined();
    expect(placementFen(placement)).toBe(start);
    expect(parseFen(start).isOk).toBe(true);
    expect(makeSquare(4)).toBe("e1");
  });

  it("name pieces by colour and type", () => {
    expect(pieceName("N")).toBe("white knight");
    expect(pieceName("q")).toBe("black queen");
    expect(codeOf("black", "pawn")).toBe("p");
    expect(codeOf("white", "king")).toBe("K");
  });
});

describe("scoring a placement", () => {
  // The position: kings on e1 and e8, a white knight on d4, a black pawn on a7.
  const position: Placement = { e1: "K", e8: "k", d4: "N", a7: "p" };

  it("right: exactly the piece (colour and type); wrong: another piece; missing: nothing; extra: wrong", () => {
    // The kings right, a bishop where the knight is, nothing on a7, a white pawn on h5 (empty in the position).
    const placed: Placement = { e1: "K", e8: "k", d4: "B", h5: "P" };
    const score = scorePlacement(position, placed);
    expect(score.squares).toEqual([
      { square: "e1", expected: "K", placed: "K", result: "right" },
      { square: "d4", expected: "N", placed: "B", result: "wrong" },
      { square: "h5", expected: null, placed: "P", result: "wrong" },
      { square: "a7", expected: "p", placed: null, result: "missing" },
      { square: "e8", expected: "k", placed: "k", result: "right" },
    ]);
    expect(score).toMatchObject({ total: 4, right: 2, wrong: 2, missing: 1, extra: 1, perfect: false });
    expect(scoreLine(score)).toBe("2 of 4 placed right");
    expect(placementSentence(score)).toBe(
      "d4: a white bishop instead of a white knight; h5: a white pawn on an empty square; a7: a black pawn is missing.",
    );
  });

  it("the right type in the wrong colour is wrong", () => {
    const score = scorePlacement(position, { e1: "K", e8: "k", d4: "n", a7: "p" });
    expect(score.squares.find((s) => s.square === "d4")?.result).toBe("wrong");
    expect(score).toMatchObject({ right: 3, wrong: 1, missing: 0, extra: 0, perfect: false });
  });

  it("every piece right and nothing extra is perfect", () => {
    const score = scorePlacement(position, { ...position });
    expect(score).toMatchObject({ total: 4, right: 4, wrong: 0, missing: 0, perfect: true });
    expect(placementSentence(score)).toBe("Every piece is in its place.");
  });

  it("an extra piece spoils a position whose pieces are all right", () => {
    const score = scorePlacement(position, { ...position, b2: "r" });
    expect(score).toMatchObject({ right: 4, wrong: 1, extra: 1, perfect: false });
    expect(scoreLine(score)).toBe("4 of 4 placed right");
  });

  it("nothing placed: every piece missing", () => {
    const score = scorePlacement(position, {});
    expect(score).toMatchObject({ right: 0, missing: 4, wrong: 0, perfect: false });
  });

  it("says 9 of 12 when three of twelve are not right, and lists at most six squares", () => {
    const twelve = randomPosition(new Rng(7), 12).placement;
    const squares = Object.keys(twelve) as SquareName[];
    const placed: Partial<Record<SquareName, Placement[SquareName]>> = { ...twelve };
    for (const sq of squares.slice(0, 3)) delete placed[sq];
    const score = scorePlacement(twelve, placed as Placement);
    expect(scoreLine(score)).toBe("9 of 12 placed right");

    const none = scorePlacement(twelve, {});
    expect(placementSentence(none).split("; ")).toHaveLength(7); // six squares, then "and 6 more"
    expect(placementSentence(none)).toMatch(/; and 6 more\.$/);
  });
});

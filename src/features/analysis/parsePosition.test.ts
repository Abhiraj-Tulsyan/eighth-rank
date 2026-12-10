import { describe, expect, it } from "vitest";
import { INITIAL_FEN } from "@/features/game/game";
import { parsePosition } from "./parsePosition";
import { movesTo, node, ROOT } from "./tree";

/** The main line of a loaded tree, as UCI moves. */
const mainLine = (text: string) => {
  const tree = parsePosition(text);
  let id = ROOT;
  while (node(tree, id).children[0] !== undefined) id = node(tree, id).children[0] as string;
  return { tree, moves: movesTo(tree, id) };
};

describe("parsePosition (the Load box)", () => {
  it("reads a FEN with Black to move", () => {
    const fen = "4k3/8/8/8/8/8/4P3/4K3 b - - 0 1";
    const { tree, moves } = mainLine(fen);
    expect(node(tree, ROOT).fen).toBe(fen);
    expect(moves).toEqual([]);
  });

  it("reads a PGN's main line, skipping comments, side lines, move numbers, marks and the result", () => {
    const pgn = `[Event "Test"]
[Site "?"]

1. e4 {best by test} e5 (1... c5 2. Nf3) 2.Nf3 $1 Nc6!? 3... ; a note
1-0`;
    // "3..." is only a move number; the moves are the four real ones.
    expect(mainLine(pgn).moves).toEqual(["e2e4", "e7e5", "g1f3", "b8c6"]);
  });

  it("reads a PGN that starts from a FEN", () => {
    const pgn = `[SetUp "1"]
[FEN "4k3/8/8/8/8/8/4P3/4K3 b - - 0 1"]

1... Kd8 2. e4`;
    const { tree, moves } = mainLine(pgn);
    expect(node(tree, ROOT).fen).toBe("4k3/8/8/8/8/8/4P3/4K3 b - - 0 1");
    expect(moves).toEqual(["e8d8", "e2e4"]);
  });

  it("reads castling written with zeros or letters", () => {
    const pgn = "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. 0-0 Nf6";
    expect(mainLine(pgn).moves.at(-2)).toBe("e1g1");
  });

  it("an empty box asks for a position", () => {
    expect(() => parsePosition("   ")).toThrow("Paste a FEN or a PGN first.");
  });

  it("text that is not chess is an error, not an empty board", () => {
    expect(() => parsePosition("not a position")).toThrow("That is neither a FEN nor a PGN.");
    expect(() => parsePosition("hello world")).toThrow("That is neither a FEN nor a PGN.");
  });

  it("a word that is not a move is an error, not a shorter game", () => {
    // h9 is not a square, so the PGN reader would skip it without a word.
    expect(() => parsePosition("1. e4 e5 2. Qh9")).toThrow(
      'That PGN could not be read: "Qh9" is not a move.',
    );
    expect(() => parsePosition("1. e4 e5 2. Nf3 banana")).toThrow('"banana" is not a move');
  });

  it("an illegal move is an error (FIDE Laws, Article 3)", () => {
    expect(() => parsePosition("1. e4 e4")).toThrow(/That PGN could not be read: illegal move "e4"/);
    expect(() => parsePosition("1. e4 e5 2. Ke2 Ke7 3. Kf4")).toThrow(/illegal move "Kf4"/); // a king moves one square
  });

  it("an impossible FEN is an error", () => {
    // No kings: not a legal position.
    expect(() => parsePosition("8/8/8/8/8/8/8/8 w - - 0 1")).toThrow(/That FEN is not a valid position/);
  });

  it("the start position loads as itself", () => {
    expect(node(parsePosition(INITIAL_FEN), ROOT).fen).toBe(INITIAL_FEN);
  });

  /*
   * Import format, from the PGN standard (S. J. Edwards, 1994):
   * https://www.saremba.de/chessgml/standards/pgn/pgn-complete.htm
   */
  describe("PGN import format", () => {
    it("German, lowercase and figurine letters are not moves (only PNBRQK, §8.2.3.2), never another game", () => {
      // chessops would read "Sf3" as the pawn move f3 and load a different, legal game.
      expect(() => parsePosition("1. e4 e5 2. Sf3 Sc6 3. Lc4 Lc5")).toThrow('"Sf3" is not a move');
      expect(() => parsePosition("1. e4 e5 2. nf3")).toThrow('"nf3" is not a move');
      expect(() => parsePosition("1. e4 e5 2. ♘f3")).toThrow('"♘f3" is not a move');
    });

    it("a pawn capture must name its file (§8.2.3.3)", () => {
      expect(() => parsePosition("1. e4 d5 2. xd5")).toThrow('"xd5" is not a move');
    });

    it("a line starting with % is ignored (§6)", () => {
      expect(mainLine('%comment line\n[Event "x"]\n\n1. e4 e5\n% another\n2. Nf3 *').moves).toEqual([
        "e2e4",
        "e7e5",
        "g1f3",
      ]);
    });

    it("move numbers may have no period, or spaces before it (§8.2.2.1)", () => {
      expect(mainLine("1 e4 e5 2 Nf3 Nc6").moves).toEqual(["e2e4", "e7e5", "g1f3", "b8c6"]);
      expect(mainLine("1 . e4 e5").moves).toEqual(["e2e4", "e7e5"]);
    });

    it("a file of several games loads the first one (§8: a PGN file is a sequence of games)", () => {
      const two = '[Event "A"]\n\n1. e4 e5 *\n\n[Event "B"]\n\n1. d4 d5 *';
      expect(mainLine(two).moves).toEqual(["e2e4", "e7e5"]);
    });

    it('accepts the optional "e.p." after an en passant capture (§8.2.3.3)', () => {
      expect(mainLine("1. e4 a6 2. e5 d5 3. exd6 e.p. Qxd6").moves).toEqual([
        "e2e4",
        "a7a6",
        "e4e5",
        "d7d5",
        "e5d6",
        "d8d6",
      ]);
    });

    it("reads files with a byte-order mark, Windows line endings and blank lines inside the moves", () => {
      // A BOM in ChessBase files (python-chess #1077); a header with digits and letters (#1115).
      const pgn = '\uFEFF[Event "T"]\r\n[White "Patricia 3.1_dev_ca7ef0a3"]\r\n\r\n1. d4 Nf6\r\n\r\n2. c4 *';
      expect(mainLine(pgn).moves).toEqual(["d2d4", "g8f6", "c2c4"]);
      expect(mainLine("1. e4 {line one\n\nline two} e5 *").moves).toEqual(["e2e4", "e7e5"]);
    });

    it("a null move in a side line is skipped, but in the main line it is an error", () => {
      expect(mainLine("1. d4 d5 2. c4 e6 (2... Z0 3. cxd5) 3. Nc3 *").moves).toEqual([
        "d2d4",
        "d7d5",
        "c2c4",
        "e7e6",
        "b1c3",
      ]);
      expect(() => parsePosition("1. d4 d5 2. --")).toThrow('"--" is not a move');
    });

    it("games of other variants are refused; a FEN without SetUp still loads", () => {
      expect(() => parsePosition('[Variant "Three-check"]\n\n1. e4 e5 *')).toThrow(
        "Three-check games are not supported",
      );
      expect(() => parsePosition('[Variant "Chess960"]\n\n1. e4 e5 *')).toThrow(
        "Chess960 games are not supported",
      );
      const fromPosition = '[Variant "From Position"]\n[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]\n\n1. e4 *';
      expect(mainLine(fromPosition).moves).toEqual(["e2e4"]);
    });

    it("the many spellings of the same move are accepted (§8.2.3, python-chess #931)", () => {
      expect(mainLine("1. Ng1f3 Ng8f6").moves).toEqual(["g1f3", "g8f6"]); // over-disambiguated
      expect(
        mainLine(
          "1. e4 d5 2. exd5 Qxd5 3. Nc3 Qa5 4. d4 c6 5. Nf3 Bg4 6. Bf4 e6 7. h3 Bxf3 8. Qxf3 Bb4 9. Be2 Nd7 10. a3 0-0-0",
        ).moves.at(-1),
      ).toBe("e8c8");
      expect(mainLine("1. f3 e5 2. g4 Qh4").moves.at(-1)).toBe("d8h4"); // mate without "#"
    });
  });
});

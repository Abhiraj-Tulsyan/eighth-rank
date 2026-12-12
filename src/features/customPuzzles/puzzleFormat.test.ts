/**
 * The stored and portable forms of a puzzle you made: checked by the rules
 * on the way in and out, and PGN both ways (PGN standard: S. J. Edwards,
 * 1994, §8 export format, §9.7 SetUp and FEN tags).
 */
import { describe, expect, it } from "vitest";
import { madePuzzle, SAMPLE_MADE_PUZZLES, SCHOLAR_FEN } from "@/test/madePuzzleFixtures";
import {
  type PortablePuzzle,
  PUZZLE_FORMAT,
  PuzzlePgnError,
  pgnToInput,
  puzzleFromPgn,
  puzzleProblem,
  puzzleToPgn,
  SOLUTION_VERSION,
  storedProblem,
  storedToPgn,
  toInput,
  toPortable,
} from "./puzzleFormat";

const BACK_RANK: PortablePuzzle = {
  name: "Back rank",
  note: null,
  fen: "3r2k1/5ppp/8/8/8/4R3/5PPP/6K1 b - - 0 30",
  line: ["d8d1", "e3e1", "d1e1"],
};

describe("a puzzle is checked by the rules", () => {
  it("every sample puzzle is a legal position with a legal solution ending with the solver's move", () => {
    for (const p of SAMPLE_MADE_PUZZLES) expect(storedProblem(p), p.name).toBeNull();
  });

  it("refuses an illegal position, an illegal move, and a line that does not end with the solver's move", () => {
    // FIDE 3.9.2: the side not to move is never in check.
    expect(puzzleProblem("4k3/4R3/8/8/8/8/8/4K3 w - - 0 1", ["e1e2"])).toBe(
      "Black's king is in check, but it is White's turn: the side not to play is never in check. Change the side to play, or move a piece.",
    );
    expect(puzzleProblem("not a fen", ["e2e4"])).toBe("Its position is not a legal one.");
    // A rook cannot jump over the pawn in front of it (FIDE 3.3).
    expect(puzzleProblem(SCHOLAR_FEN, ["a1a8"])).toBe("Move 1 of the solution is not legal there.");
    expect(puzzleProblem(BACK_RANK.fen, ["d8d1", "g1f1", "d1f1"])).toBe(
      "Move 2 of the solution is not legal there.",
    );
    expect(puzzleProblem(SCHOLAR_FEN, [])).toBe(
      "Play the solution on the board, starting with White's move.",
    );
    expect(puzzleProblem(BACK_RANK.fen, ["d8d1", "e3e1"])).toBe(
      "End the solution with Black's move: play Black's next move, or take back White's last one.",
    );
    expect(puzzleProblem(BACK_RANK.fen, BACK_RANK.line)).toBeNull();
  });

  it("refuses a stored puzzle this version cannot use: one made by a newer version, or damaged", () => {
    expect(storedProblem(madePuzzle({ problem: "It is damaged: move 1 is not legal there." }))).toBe(
      "It is damaged: move 1 is not legal there.",
    );
    const newer = "It was made with a newer version of 8th Rank.";
    expect(storedProblem(madePuzzle({ format: PUZZLE_FORMAT + 1 }))).toBe(newer);
    expect(storedProblem(madePuzzle({ solution: { v: SOLUTION_VERSION + 1, line: ["h5f7"] } }))).toBe(newer);
    expect(storedProblem(madePuzzle({ solution: { v: 1, line: ["h5h8"] } }))).toBe(
      "It is damaged: Move 1 of the solution is not legal there.",
    );
  });
});

describe("stored and portable", () => {
  it("a stored puzzle travels as its name, note, position and line; it is stored in this version's formats", () => {
    const stored = madePuzzle();
    const portable = toPortable(stored);
    expect(portable).toEqual({ name: stored.name, note: stored.note, fen: SCHOLAR_FEN, line: ["h5f7"] });
    expect(toInput({ ...portable, name: "  Mate  ", note: "   " })).toEqual({
      name: "Mate",
      note: null,
      fen: SCHOLAR_FEN,
      solution: { v: 1, line: ["h5f7"] },
    });
  });
});

describe("PGN", () => {
  it("writes the Seven Tag Roster with the name as the Event, SetUp and FEN, the note, and the moves", () => {
    expect(puzzleToPgn(toPortable(madePuzzle()))).toBe(
      [
        '[Event "Mate on f7"]',
        '[Site "8th Rank"]',
        '[Date "????.??.??"]',
        '[Round "-"]',
        '[White "?"]',
        '[Black "?"]',
        '[Result "*"]',
        '[SetUp "1"]',
        `[FEN "${SCHOLAR_FEN}"]`,
        "",
        "{ Scholar's mate: the queen and the bishop aim at f7. } 4. Qxf7# *",
        "",
      ].join("\n"),
    );
    // Black to move first: the move number is written "30...", as PGN does (§8.2.2.2).
    expect(puzzleToPgn(BACK_RANK)).toContain(
      '[FEN "3r2k1/5ppp/8/8/8/4R3/5PPP/6K1 b - - 0 30"]\n\n30... Rd1+ 31. Re1 Rxe1# *',
    );
  });

  it("reads back exactly what it wrote", () => {
    const odd = { ...BACK_RANK, name: 'Quotes " and a \\ backslash, 名前 ♞', note: "Two lines:\nthe second" };
    for (const p of [toPortable(madePuzzle()), BACK_RANK, odd])
      expect(puzzleFromPgn(puzzleToPgn(p))).toEqual(p);
    // A "}" ends a PGN comment, so it cannot be in one: it is left out of the note.
    expect(puzzleFromPgn(puzzleToPgn({ ...BACK_RANK, note: "a } b" })).note).toBe("a  b");
  });

  it("reads a puzzle written by other programs: tags in any order, castling written with letters, no note", () => {
    const pgn = [
      '[FEN "r3k2r/pppq1ppp/2n2n2/3pp3/3PP3/2N2N2/PPPQ1PPP/R3K2R w KQkq - 0 8"]',
      '[SetUp "1"]',
      '[Event "Castle, then take"]',
      "",
      "8. O-O O-O-O 9. dxe5 *",
    ].join("\n");
    expect(puzzleFromPgn(pgn)).toEqual({
      name: "Castle, then take",
      note: null,
      fen: "r3k2r/pppq1ppp/2n2n2/3pp3/3PP3/2N2N2/PPPQ1PPP/R3K2R w KQkq - 0 8",
      line: ["e1g1", "e8c8", "d4e5"],
    });
    // No FEN tag: the starting position (§9.7.1); no name: none.
    expect(puzzleFromPgn('[Event "?"]\n\n1. e4 *')).toEqual({
      name: "",
      note: null,
      fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      line: ["e2e4"],
    });
  });

  it("goes from a stored puzzle to PGN and back to what is stored", () => {
    const stored = madePuzzle();
    expect(pgnToInput(storedToPgn(stored))).toEqual({
      name: stored.name,
      note: stored.note,
      fen: stored.fen,
      solution: stored.solution,
    });
    // A PGN without a name keeps none: the person names it before it is saved.
    expect(pgnToInput("1. e4 *").name).toBe("");
  });

  it("says in plain words why a PGN is not a puzzle", () => {
    const fail = (pgn: string) => {
      try {
        puzzleFromPgn(pgn);
      } catch (err) {
        expect(err).toBeInstanceOf(PuzzlePgnError);
        return (err as Error).message;
      }
      throw new Error("no error");
    };
    expect(fail("")).toBe("There is no game in that PGN.");
    expect(fail('[Variant "Crazyhouse"]\n\n1. e4 *')).toBe("Crazyhouse puzzles are not supported.");
    expect(fail('[SetUp "1"]\n[FEN "4k3/4R3/8/8/8/8/8/4K3 w - - 0 1"]\n\n1. Kd2 *')).toBe(
      "Its FEN is not a legal position.",
    );
    expect(fail("1. e4 e5 2. Ke3 *")).toBe("Move 3 of the solution (Ke3) is not legal there.");
    expect(fail("1. e4 e5 *")).toBe(
      "End the solution with White's move: play White's next move, or take back Black's last one.",
    );
    expect(fail('[Event "x"]\n\n*')).toBe("Play the solution on the board, starting with White's move.");
  });
});

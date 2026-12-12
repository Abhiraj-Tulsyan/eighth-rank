/**
 * The stored and portable forms of a puzzle you made: checked by the rules
 * on the way in and out, and PGN both ways (PGN standard: S. J. Edwards,
 * 1994, §8 export format, §9.7 SetUp and FEN tags).
 */
import { describe, expect, it } from "vitest";
import {
  HAND_EDITED_MADE_PUZZLE,
  madePuzzle,
  SAMPLE_MADE_PUZZLES,
  SCHOLAR_FEN,
} from "@/test/madePuzzleFixtures";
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
import { MAX_SOLUTION_PLIES } from "./solution";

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

  // The cases the Rust check (with its own chess library) refused before the rules were left to
  // chessops alone, and the ones that came with them; each with the FIDE Law it follows.
  it("keeps legal puzzles: a mate, castling both ways (3.8.2), a promotion (3.7.5), en passant (3.7.3.1)", () => {
    const legal: [string, string[]][] = [
      [SCHOLAR_FEN, ["h5f7"]],
      ["r3k2r/pppq1ppp/2n2n2/3pp3/3PP3/2N2N2/PPPQ1PPP/R3K2R w KQkq - 0 8", ["e1g1", "e8c8", "d4e5"]],
      ["8/4P1k1/8/8/8/8/6K1/8 w - - 0 60", ["e7e8q", "g7f6", "e8e5"]],
      // Black's pawn just went d7-d5 beside White's on e5; Black's f-pawn just went f2-f4 beside e4.
      ["4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2", ["e5d6"]],
      ["4k3/8/8/8/4pP2/8/8/4K3 b - f3 0 2", ["e4f3"]],
      // A FEN names the square after every two-square move, a capture or not (PGN standard 16.1.3.4).
      ["4k3/8/8/3p4/8/8/8/4K3 w - d6 0 2", ["e1e2"]],
      // In check from the pawn that just moved two squares, or from the bishop its move uncovered.
      ["4k3/8/8/3pP3/4K3/8/8/8 w - d6 0 2", ["e5d6"]],
      ["2b1k3/8/8/3pP3/6K1/8/8/8 w - d6 0 2", ["g4g3"]],
    ];
    for (const [fen, line] of legal) expect(puzzleProblem(fen, line), `${fen} ${line}`).toBeNull();
  });

  it("refuses a position against the rules, in plain words", () => {
    const refused: [string, string][] = [
      // 2.2: each side has one king.
      ["8/8/8/8/8/8/8/4K3 w - - 0 1", "Put a black king on the board."],
      ["4k3/8/8/8/8/8/8/3KK3 w - - 0 1", "White has 2 kings: each side has exactly one."],
      // 3.7.5: a pawn on the last rank is promoted at once.
      [
        "3Pk3/8/8/8/8/8/8/4K3 w - - 0 1",
        "Pawns never stand on the first or the last rank: move the pawn on d8.",
      ],
      // 5.2.2: no series of moves can end in checkmate (a dead position).
      [
        "4k3/8/8/8/8/8/8/4K3 w - - 0 1",
        "Neither side has the pieces to checkmate: the game would already be a draw. Add some pieces.",
      ],
    ];
    for (const [fen, why] of refused) expect(puzzleProblem(fen, ["e1e2"]), fen).toBe(why);
  });

  it("refuses castling where the king and the rook are not on their first squares (FIDE 3.8.2.1)", () => {
    const refused: [string, string][] = [
      // No rook on a1.
      [
        "4k3/8/8/8/8/8/8/4K2R w Q - 0 1",
        "Its FEN lets White castle queen side, but the king and the rook are not on e1 and a1.",
      ],
      // The king has left e1.
      [
        "4k3/8/8/8/8/8/8/R2K4 w Q - 0 1",
        "Its FEN lets White castle queen side, but the king and the rook are not on e1 and a1.",
      ],
      [
        "r3k3/8/8/8/8/8/8/4K3 b k - 0 1",
        "Its FEN lets Black castle king side, but the king and the rook are not on e8 and h8.",
      ],
      // K names the rook on g1 here (the outermost one), as in Chess960: not standard chess.
      [
        "4k3/8/8/8/8/8/8/4K1R1 w K - 0 1",
        "Its FEN lets White castle with the rook on g1, but a king castles only from e1, with a rook from a corner.",
      ],
    ];
    for (const [fen, why] of refused) expect(puzzleProblem(fen, ["e1e2"]), fen).toBe(why);
    expect(puzzleProblem("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", ["e1g1"])).toBeNull();
  });

  it("refuses en passant except right after the opponent's pawn moved two squares past it (FIDE 3.7.3.1)", () => {
    const noPawn = (square: string) =>
      `Its FEN allows en passant on ${square}, but no Black pawn has just moved two squares past it.`;
    // No pawn on d5; the wrong rank; the square it left (d7) or crossed (d6) is taken.
    expect(puzzleProblem("4k3/8/8/4P3/8/8/8/4K3 w - d6 0 2", ["e5e6"])).toBe(noPawn("d6"));
    expect(puzzleProblem("4k3/8/8/3pP3/8/8/8/4K3 w - d3 0 2", ["e5e6"])).toBe(noPawn("d3"));
    expect(puzzleProblem("4k3/3p4/8/3pP3/8/8/8/4K3 w - d6 0 2", ["e5e6"])).toBe(noPawn("d6"));
    expect(puzzleProblem("4k3/8/3n4/3pP3/8/8/8/4K3 w - d6 0 2", ["e5e6"])).toBe(noPawn("d6"));
    // 3.9.2: the rook on a1 gave check before d7-d5 (White's king was in check on Black's turn),
    // and a pawn moving two squares cannot give check together with a rook.
    const impossible =
      "En passant on d6 means Black's last move was a pawn from d7 to d5, which could not have given the check White's king is in.";
    expect(puzzleProblem("4k3/8/8/3pP3/8/8/8/r3K3 w - d6 0 2", ["e1e2"])).toBe(impossible);
    expect(puzzleProblem("4k3/8/8/3pP3/4K3/8/8/4r3 w - d6 0 2", ["e4f3"])).toBe(impossible);
  });

  it("refuses an illegal move in the solution, and a line too long or not ending with the solver's move", () => {
    // 3.3: the rook on h1 cannot pass the pawn on h2.
    expect(puzzleProblem("4k3/8/8/8/8/8/7P/4K2R w K - 0 1", ["h1h8"])).toBe(
      "Move 1 of the solution is not legal there.",
    );
    // A reply must be legal too: after 4.Qxf7# the game is over (5.1.1).
    expect(puzzleProblem(SCHOLAR_FEN, ["h5f7", "e8e7", "c4d5"])).toBe(
      "Move 2 of the solution is not legal there.",
    );
    expect(puzzleProblem(SCHOLAR_FEN, ["Qxf7#"])).toBe("Move 1 of the solution is not legal there.");
    expect(puzzleProblem(SCHOLAR_FEN, ["c4f7", "e8f7"])).toBe(
      "End the solution with White's move: play White's next move, or take back Black's last one.",
    );
    // At most 30 moves of the solver's and the 29 replies between them.
    const shuffle = ["g1f3", "g8f6", "f3g1", "f6g8"];
    const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const long = Array.from({ length: MAX_SOLUTION_PLIES + 2 }, (_, i) => shuffle[i % 4] as string);
    expect(puzzleProblem(start, long)).toBe(`A solution has at most ${MAX_SOLUTION_PLIES} moves.`);
    // 59 moves, each position seen at most four times: four rounds of three knight trips and a
    // pawn step each (a pawn move never comes back), then one more knight trip.
    const pawns = [
      ["a2a3", "a7a6"],
      ["b2b3", "b7b6"],
      ["c2c3", "c7c6"],
      ["d2d3", "d7d6"],
    ];
    const longest = [
      ...pawns.flatMap((step) => [...shuffle, ...shuffle, ...shuffle, ...step]),
      ...shuffle.slice(0, 3),
    ];
    expect(longest).toHaveLength(MAX_SOLUTION_PLIES);
    expect(puzzleProblem(start, longest)).toBeNull();
    // 9.6.1: the fifth time the same position comes, after move 16, the game is drawn: no move 17.
    expect(puzzleProblem(start, long.slice(0, 17))).toBe("Move 17 of the solution is not legal there.");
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
    // Rust reads a row edited by hand without a problem when its shape is right: the rules find it.
    expect(HAND_EDITED_MADE_PUZZLE.problem).toBeNull();
    expect(storedProblem(HAND_EDITED_MADE_PUZZLE)).toBe(
      "It is damaged: Its FEN allows en passant on d6, but no Black pawn has just moved two squares past it.",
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

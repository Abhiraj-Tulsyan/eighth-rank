/**
 * Puzzles you made, for tests (the browser build's `?madepuzzles=sample` and
 * `?madepuzzles=damaged`, and the unit tests): the samples are legal positions
 * and solutions, checked by the rules in puzzleFormat.test.ts; the one edited
 * by hand is not.
 */
import type { CustomPuzzle_Serialize as CustomPuzzle } from "@/lib/bindings";

/** 1.e4 e5 2.Bc4 Nc6 3.Qh5 Nf6: White's queen and bishop aim at f7, and 4.Qxf7 is mate. */
export const SCHOLAR_FEN = "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4";
/** Black to play: 1…Rd1+ 2.Re1 (forced: the king is boxed in by its own pawns) Rxe1#. */
export const BACK_RANK_FEN = "3r2k1/5ppp/8/8/8/4R3/5PPP/6K1 b - - 0 30";

export function madePuzzle(overrides: Partial<CustomPuzzle> = {}): CustomPuzzle {
  return {
    id: "01938a6b-0000-7000-8000-0000000000f1",
    format: 1,
    name: "Mate on f7",
    note: "Scholar's mate: the queen and the bishop aim at f7.",
    fen: SCHOLAR_FEN,
    side: "white",
    solution: { v: 1, line: ["h5f7"] },
    createdAt: Date.UTC(2026, 11, 10, 12),
    updatedAt: Date.UTC(2026, 11, 10, 12),
    problem: null,
    ...overrides,
  };
}

/** Two puzzles, newest first: Black's back-rank mate in two, then the Scholar's mate. */
export const SAMPLE_MADE_PUZZLES: readonly CustomPuzzle[] = [
  madePuzzle({
    id: "01938a6b-0000-7000-8000-0000000000f2",
    name: "Back rank",
    note: null,
    fen: BACK_RANK_FEN,
    side: "black",
    solution: { v: 1, line: ["d8d1", "e3e1", "d1e1"] },
    createdAt: Date.UTC(2026, 11, 11, 12),
    updatedAt: Date.UTC(2026, 11, 11, 12),
  }),
  madePuzzle(),
];

/**
 * A puzzle whose row was edited by hand: well formed, so Rust reads it without
 * a problem (it checks the shape only), but its FEN allows en passant on d6
 * with no Black pawn on d5, which the rules forbid (FIDE 3.7.3.1): the app's
 * check by the rules finds it, lists it and offers only to delete it.
 */
export const HAND_EDITED_MADE_PUZZLE: CustomPuzzle = madePuzzle({
  id: "01938a6b-0000-7000-8000-0000000000f3",
  name: "Edited by hand",
  note: null,
  fen: "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq d6 4 4",
  createdAt: Date.UTC(2026, 11, 12, 12),
  updatedAt: Date.UTC(2026, 11, 12, 12),
});

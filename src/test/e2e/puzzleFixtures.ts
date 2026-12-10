/**
 * Puzzles for tests: real lichess puzzles (CC0, https://database.lichess.org/#puzzles)
 * and one made-up back-rank mate with two mating moves.
 */
import type { Puzzle } from "@/lib/bindings";

/** Lichess 00008: after 24...Bxg3?? White wins with 25.Rxe7! (rating 1866). */
export const LICHESS_00008: Puzzle = {
  id: "00008",
  fen: "r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2R1/PqP2bPP/7K b - - 0 24",
  moves: ["f2g3", "e6e7", "b2b1", "b3c1", "b1c1", "h6c1"],
  rating: 1866,
  themes: ["crushing", "hangingPiece", "long", "middlegame"],
};

/** Back-rank mate in one (Rb8#; Rc8# mates too). */
export const TWO_MATES: Puzzle = {
  id: "twoMates",
  fen: "6k1/p4ppp/8/8/8/8/5PPP/1RR3K1 b - - 0 1",
  moves: ["a7a6", "b1b8"],
  rating: 1100,
  themes: ["mateIn1", "backRankMate", "endgame", "oneMove"],
};

export const TEST_PUZZLES: readonly Puzzle[] = [TWO_MATES, { ...LICHESS_00008, rating: 1250 }];

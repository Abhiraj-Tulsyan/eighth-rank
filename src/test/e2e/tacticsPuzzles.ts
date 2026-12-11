/**
 * Real lichess puzzles (CC0, https://database.lichess.org/#puzzles), exactly
 * as in the bundled set (src-tauri/resources/puzzles.tsv.gz): the first round
 * of three Tactics and mates topics, the 10 easiest by rating, then id.
 * topicsData.test.ts checks them against the bundled set. Expected solutions
 * in tests are lichess's published ones.
 */
import type { Puzzle, PuzzleRound, RoundFilter } from "@/lib/bindings";

/** Mate in 1 (mateIn1, rated up to 999): round 0 of 23,088 matching puzzles. */
export const MATE_IN_1_ROUND: readonly Puzzle[] = [
  {
    id: "kumbG",
    fen: "6R1/pp6/8/b7/3B4/1P1K1b2/P4k2/4r3 b - - 1 44",
    moves: ["f2f1", "g8g1"],
    rating: 445,
    themes: ["endgame", "mate", "mateIn1", "oneMove", "operaMate"],
  },
  {
    id: "IcXi9",
    fen: "4rrk1/p2q1ppp/b1np4/4p1N1/2PpQ3/1P1P3P/PB3PP1/R3R1K1 b - - 5 18",
    moves: ["a6b7", "e4h7"],
    rating: 477,
    themes: ["kingsideAttack", "mate", "mateIn1", "middlegame", "oneMove"],
  },
  {
    id: "u9XnM",
    fen: "r1b3k1/ppqnb1p1/4B3/3pp3/5r2/PP5R/1BP3PP/RN1Q2K1 b - - 0 17",
    moves: ["g8f8", "h3h8"],
    rating: 480,
    themes: ["mate", "mateIn1", "middlegame", "oneMove", "pillsburysMate"],
  },
  {
    id: "l5ZKO",
    fen: "r2q2k1/3nb1p1/1n2p2r/p2p3N/1p1P1PQ1/1P2P3/P2B2PP/R4RK1 b - - 4 21",
    moves: ["d7f6", "g4g7"],
    rating: 509,
    themes: ["kingsideAttack", "mate", "mateIn1", "middlegame", "oneMove"],
  },
  {
    id: "cXtjj",
    fen: "r4rk1/pbpnb1pp/1p1p1n2/4ppq1/1PPP3N/P2BP2P/1B1N1PP1/R2Q1RK1 w - - 2 14",
    moves: ["h4f5", "g5g2"],
    rating: 516,
    themes: ["kingsideAttack", "mate", "mateIn1", "middlegame", "oneMove"],
  },
  {
    id: "KAKpW",
    fen: "2r1b1k1/p5p1/1p1nP2p/1P1P2q1/8/3BP3/5QPP/5R1K b - - 2 31",
    moves: ["c8c3", "f2f8"],
    rating: 518,
    themes: ["mate", "mateIn1", "middlegame", "oneMove"],
  },
  {
    id: "iO4XP",
    fen: "4Q1k1/2q2ppb/pbN2n1p/8/2P5/1P5P/P2N1PP1/4R1K1 b - - 2 25",
    moves: ["f6e8", "e1e8"],
    rating: 524,
    themes: ["backRankMate", "mate", "mateIn1", "middlegame", "oneMove"],
  },
  {
    id: "coPpg",
    fen: "2b2rk1/1p2nppp/1qn1p3/1N1pP3/2rP2P1/P2Q1N2/2B2P1P/R3K2R b KQ - 8 18",
    moves: ["b6b5", "d3h7"],
    rating: 525,
    themes: ["kingsideAttack", "mate", "mateIn1", "middlegame", "oneMove"],
  },
  {
    id: "kHUal",
    fen: "6rk/6q1/3pNQ2/3r4/1p2R2P/5P2/PPP5/1K6 w - - 1 41",
    moves: ["e6g7", "d5d1"],
    rating: 529,
    themes: ["backRankMate", "endgame", "master", "mate", "mateIn1", "oneMove"],
  },
  {
    id: "lqelN",
    fen: "r1b3kr/p2pppNp/2p3pB/7q/4P1n1/2N5/PPPQ1PPP/R4RK1 w - - 4 14",
    moves: ["h6e3", "h5h2"],
    rating: 529,
    themes: ["kingsideAttack", "mate", "mateIn1", "middlegame", "oneMove"],
  },
];

/** Forks (fork without mate, rated up to 999): round 0 of 8,910 matching puzzles. */
export const FORKS_ROUND: readonly Puzzle[] = [
  {
    id: "Xe4hs",
    fen: "8/4k3/p1Rp4/1p1P4/5P2/7P/P1p3K1/3n4 w - - 4 47",
    moves: ["c6c2", "d1e3", "g2f2", "e3c2"],
    rating: 559,
    themes: ["crushing", "endgame", "fork", "short"],
  },
  {
    id: "rRaSa",
    fen: "4r3/1pp1r1pk/p3qn1p/8/PP6/5NRP/5PP1/2QR2K1 w - - 8 29",
    moves: ["d1e1", "e6e1", "f3e1", "e7e1", "c1e1", "e8e1"],
    rating: 566,
    themes: ["advantage", "fork", "long", "middlegame"],
  },
  {
    id: "JR5q8",
    fen: "4b3/1N3p2/4p1p1/k2p2P1/pp1P1P2/P2K4/1P6/8 b - - 1 52",
    moves: ["a5b5", "b7d6", "b5c6", "d6e8"],
    rating: 574,
    themes: ["crushing", "endgame", "fork", "short"],
  },
  {
    id: "TJDPL",
    fen: "8/8/8/4k1pp/5p2/7K/6B1/8 w - - 2 51",
    moves: ["g2f3", "g5g4", "h3g2", "g4f3"],
    rating: 580,
    themes: ["bishopEndgame", "crushing", "endgame", "fork", "short"],
  },
  {
    id: "JoRt7",
    fen: "6k1/p1R3p1/7p/1P1Pb3/5p2/7P/6P1/6K1 w - - 0 36",
    moves: ["c7a7", "e5d4", "g1f1", "d4a7"],
    rating: 583,
    themes: ["crushing", "endgame", "fork", "short"],
  },
  {
    id: "qFmWu",
    fen: "8/4r2k/6Np/6pP/8/6P1/5PK1/8 b - - 2 43",
    moves: ["e7e6", "g6f8", "h7g7", "f8e6"],
    rating: 583,
    themes: ["crushing", "endgame", "fork", "short"],
  },
  {
    id: "ylH86",
    fen: "8/5p2/p1R2pkp/8/3n1P2/1P4P1/7P/6K1 w - - 5 41",
    moves: ["c6c3", "d4e2", "g1f2", "e2c3"],
    rating: 589,
    themes: ["crushing", "endgame", "fork", "master", "short"],
  },
  {
    id: "Mij4X",
    fen: "2r5/6pk/2N5/3Pp2p/1p6/8/PP1K2PP/8 b - - 2 35",
    moves: ["h7g8", "c6e7", "g8f7", "e7c8"],
    rating: 591,
    themes: ["crushing", "endgame", "fork", "short"],
  },
  {
    id: "Yh8iL",
    fen: "1B4k1/p4bpp/5p2/3p4/8/2n1PP2/P5PP/3R2K1 w - - 0 27",
    moves: ["d1c1", "c3e2", "g1f2", "e2c1"],
    rating: 599,
    themes: ["advantage", "endgame", "fork", "short"],
  },
  {
    id: "vKKNv",
    fen: "8/2pN1kpp/p3p3/2P5/8/7P/P3bKP1/8 b - - 2 31",
    moves: ["e2c4", "d7e5", "f7f6", "e5c4"],
    rating: 599,
    themes: ["crushing", "endgame", "fork", "short"],
  },
];

/** Back-rank mate (backRankMate, rated up to 1399): round 0 of 3,253 matching puzzles. */
export const BACK_RANK_ROUND: readonly Puzzle[] = [
  {
    id: "J02G9",
    fen: "3R4/r5pk/2p1P2p/1pN5/1P6/8/6PP/7K w - - 1 35",
    moves: ["d8d7", "a7a1", "d7d1", "a1d1"],
    rating: 497,
    themes: ["backRankMate", "endgame", "mate", "mateIn2", "short"],
  },
  {
    id: "oMBSk",
    fen: "r2r1k2/pb4bQ/1p2p3/2p1N2R/3q4/3B4/PPP2PP1/1K1R4 w - - 0 24",
    moves: ["d3e2", "d4d1", "e2d1", "d8d1"],
    rating: 518,
    themes: ["backRankMate", "mate", "mateIn2", "middlegame", "short"],
  },
  {
    id: "iO4XP",
    fen: "4Q1k1/2q2ppb/pbN2n1p/8/2P5/1P5P/P2N1PP1/4R1K1 b - - 2 25",
    moves: ["f6e8", "e1e8"],
    rating: 524,
    themes: ["backRankMate", "mate", "mateIn1", "middlegame", "oneMove"],
  },
  {
    id: "kHUal",
    fen: "6rk/6q1/3pNQ2/3r4/1p2R2P/5P2/PPP5/1K6 w - - 1 41",
    moves: ["e6g7", "d5d1"],
    rating: 529,
    themes: ["backRankMate", "endgame", "master", "mate", "mateIn1", "oneMove"],
  },
  {
    id: "3f5xy",
    fen: "1r4k1/R2p1ppp/3Pp3/3b4/8/8/4BPPP/6K1 b - - 2 28",
    moves: ["b8b7", "a7a8", "b7b8", "a8b8"],
    rating: 536,
    themes: ["backRankMate", "endgame", "mate", "mateIn2", "short"],
  },
  {
    id: "ZdNEo",
    fen: "1r4k1/2n2ppp/p1NRb3/8/P1N5/1Bn4P/5PP1/6K1 b - - 7 25",
    moves: ["b8b3", "d6d8", "c7e8", "d8e8"],
    rating: 537,
    themes: ["backRankMate", "mate", "mateIn2", "middlegame", "short"],
  },
  {
    id: "HSeYB",
    fen: "2b2rk1/2p2qpp/1p1P4/4Q3/p1P5/4B3/P2b2PP/4R2K w - - 0 31",
    moves: ["e3d2", "f7f1", "e1f1", "f8f1"],
    rating: 540,
    themes: ["backRankMate", "endgame", "mate", "mateIn2", "sacrifice", "short"],
  },
  {
    id: "TOdao",
    fen: "4nrk1/1p1nr1pp/pq1b4/6B1/R1B5/1P3Q1P/1PP3P1/5R1K b - - 10 24",
    moves: ["g8h8", "f3f8", "d7f8", "f1f8"],
    rating: 540,
    themes: ["backRankMate", "mate", "mateIn2", "middlegame", "short"],
  },
  {
    id: "Zsv6P",
    fen: "4rrk1/p4ppp/3Q4/3P4/1p2R3/4R3/PP4PP/3q3K w - - 0 27",
    moves: ["e3e1", "d1e1", "e4e1", "e8e1"],
    rating: 540,
    themes: ["backRankMate", "endgame", "mate", "mateIn2", "short", "xRayAttack"],
  },
  {
    id: "KeEgv",
    fen: "B2krQ2/3p2pp/p7/1p2q3/8/8/PP3PPP/R5K1 w - - 2 24",
    moves: ["f8f3", "e5e1", "a1e1", "e8e1"],
    rating: 551,
    themes: ["backRankMate", "endgame", "mate", "mateIn2", "sacrifice", "short"],
  },
];

/** Every puzzle above, once. */
export const TACTICS_TEST_PUZZLES: readonly Puzzle[] = [
  ...new Map([...MATE_IN_1_ROUND, ...FORKS_ROUND, ...BACK_RANK_ROUND].map((p) => [p.id, p])).values(),
];

/**
 * `puzzles_round` over `puzzles`, as the Rust store does it (tested there):
 * the matching puzzles easiest first (rating, then id), cut into full rounds,
 * the round asked for counted from the first again after the last.
 */
export function roundFrom(puzzles: readonly Puzzle[], filter: RoundFilter): PuzzleRound {
  const matching = puzzles
    .filter(
      (p) =>
        p.rating <= filter.maxRating &&
        filter.themes.every((t) => p.themes.includes(t)) &&
        !filter.without.some((t) => p.themes.includes(t)),
    )
    .sort((a, b) => a.rating - b.rating || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (matching.length === 0) return { puzzles: [], rounds: 0 };
  const rounds = Math.max(1, Math.floor(matching.length / filter.size));
  const offset = (filter.round % rounds) * filter.size;
  return { puzzles: matching.slice(offset, offset + filter.size), rounds };
}

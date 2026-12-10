/**
 * Real cases for the sound matching: what speech models wrote when the owner
 * said a move into the live comparison page (2026-12-10), and positions in
 * which those moves are legal. The sounds of every phrase are in
 * sounds.json, made by the app's own eSpeak NG (see soundMatch.test.ts).
 */

/** Positions, chosen so the move the owner said is legal. */
export const SOUND_POSITIONS = {
  /** Rooks on a1 and h1, open h-file: both Rh8 and Rh2 are legal ("etched" fits both). */
  rookH8: "4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1",
  /** A rook on h5 above its own pawn: Rh8, Rh7, Rh6 and the fifth rank, but not h2. */
  rookH5: "4k3/8/8/7R/7P/8/8/4K3 w - - 0 1",
  /** A rook on d1 with the first rank open: Ra1, Rb1, Rc1… */
  rookA1: "4k3/8/8/8/8/8/7K/3R4 w - - 0 1",
  /** After 1.d4 d5 2.Nf3 Nf6: Nbd2 and Nfd2 both legal, so "knight b d2" must keep its file. */
  knightBd2: "rnbqkb1r/ppp1pppp/5n2/3p4/3P4/5N2/PPP1PPPP/RNBQKB1R w KQkq - 2 3",
  /** The start: e4, c3, d6-like pawn moves, knight moves. */
  start: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  /** After 1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5: the queen can reach e2 but not e7. */
  italian: "r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4",
  /** A queen on e1 with the e-file open, the black king on d8: Qe7+ is legal. */
  queenE7: "3k4/8/8/8/8/8/8/4QK2 w - - 0 1",
  /**
   * The owner's game, 2026-12-11: 1.f3 e5 2.e4 d5 3.Nc3 dxe4. They said
   * "knight takes e five"; the knight on c3 can take on e4, not e5.
   */
  ownerNxe4: "rnbqkbnr/ppp2ppp/8/4p3/4p3/2N2P2/PPPP2PP/R1BQKBNR w KQkq - 0 4",
} as const;

/** The owner's game above, move by move, to check its position. */
export const OWNER_NXE4_MOVES = ["f3", "e5", "e4", "d5", "Nc3", "dxe4"];

/** Exactly what the models wrote (punctuation included). */
export const HEARD = [
  "Rook etched.",
  "Look a chair!",
  "Night be did two.",
  "Knight BD2.",
  "Night V D 2.",
  "C three.",
  "Sity.",
  "See you today.",
  "Excellent.",
  "Victory.",
  "Queen Elizabeth.",
  "Ping e7.",
  "Paul to GF.",
  "Font to G font.",
  "Group A one.",
  "Rook h 9", // an impossible square: must never be "corrected" to a legal move
  "Rook h8", // said in a position where the rook cannot go to h8
  "Knight takes e five.", // 2026-12-11, in a game: heard right, but the move is not legal
  "Knight takes e.", // the same cut short: e4 (legal) and e5 (not) fit it alike
];

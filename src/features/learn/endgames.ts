/**
 * Standard endgame positions to play out against the computer. The positions
 * and the side the learner plays are those of the lichess Practice chapters
 * (lichess.org/practice) they come from; the goals are judged by the rules
 * (see endgameSession.ts).
 */
import type { Color } from "@/features/game/game";

export type EndgameGoal =
  /** Give checkmate. */
  | { kind: "mate" }
  /** Win: give checkmate, or leave the other side only its king against your queen or rook. */
  | { kind: "win" }
  /** Promote a pawn to a piece the other side cannot win back. */
  | { kind: "promotion" }
  /** Do not lose for this many of your moves (or reach a draw by the rules). */
  | { kind: "draw"; moves: number };

export interface EndgamePosition {
  id: string;
  name: string;
  fen: string;
  /** The side the learner plays; the computer plays the other side. */
  learner: Color;
  goal: EndgameGoal;
  /** Where the position comes from. */
  source: string;
}

const mate: EndgameGoal = { kind: "mate" };
const win: EndgameGoal = { kind: "win" };
const promotion: EndgameGoal = { kind: "promotion" };
const draw = (moves: number): EndgameGoal => ({ kind: "draw", moves });

export const ENDGAMES: readonly EndgamePosition[] = [
  {
    id: "queen-mate",
    name: "Queen checkmate",
    fen: "8/8/3k4/8/8/4K3/8/4Q3 w - - 0 1",
    learner: "white",
    goal: mate,
    source: "lichess Practice: Piece Checkmates I, Queen mate",
  },
  {
    id: "rook-mate",
    name: "Rook checkmate",
    fen: "8/8/3k4/8/8/4K3/8/4R3 w - - 0 1",
    learner: "white",
    goal: mate,
    source: "lichess Practice: Piece Checkmates I, Rook mate",
  },
  {
    id: "two-bishops-mate",
    name: "Two bishops checkmate",
    fen: "8/8/3k4/8/8/2BBK3/8/8 w - - 0 1",
    learner: "white",
    goal: mate,
    source: "lichess Practice: Piece Checkmates II, Two bishop mate",
  },
  {
    id: "bishop-knight-mate",
    name: "Bishop and knight checkmate",
    fen: "4k3/8/8/8/8/8/8/4KBN1 w - - 0 1",
    learner: "white",
    goal: mate,
    source: "lichess Practice: Checkmating with a Knight and Bishop, Checkmate the Engine",
  },
  {
    id: "key-squares",
    name: "Key squares",
    fen: "8/8/k7/4K3/2P5/8/8/8 w - - 0 1",
    learner: "white",
    goal: promotion,
    source: "lichess Practice: Key Squares, Pawn on the 4th rank",
  },
  {
    id: "opposition-win",
    name: "Opposition (win)",
    fen: "8/2k5/8/8/2PK4/8/8/8 w - - 0 1",
    learner: "white",
    goal: promotion,
    source: "lichess Practice: Opposition, Direct Opposition #1",
  },
  {
    id: "opposition-draw",
    name: "Opposition (hold the draw)",
    fen: "8/8/8/4p3/4k3/8/8/4K3 w - - 0 1",
    learner: "white",
    goal: draw(20),
    source: "lichess Practice: Opposition, Direct Opposition #2 (draw in 20)",
  },
  {
    id: "reti",
    name: "Réti study",
    fen: "7K/8/k1P5/7p/8/8/8/8 w - - 0 1",
    learner: "white",
    goal: draw(20),
    source: "Richard Réti, 1921",
  },
  {
    id: "queen-vs-pawn-win",
    name: "Queen vs pawn on the 7th (win)",
    fen: "7K/8/1Q6/8/8/8/3kp3/8 w - - 0 1",
    learner: "white",
    goal: win,
    source: "lichess Practice: Queen vs 7th-Rank Pawn, Not a Bishop or Rook pawn = Win",
  },
  {
    // White moves first, but the learner defends with Black: the computer starts.
    id: "queen-vs-c-pawn-draw",
    name: "Queen vs c-pawn (draw)",
    fen: "7K/8/4Q3/8/8/8/2p5/1k6 w - - 0 1",
    learner: "black",
    goal: draw(20),
    source:
      "lichess Practice: Queen vs 7th-Rank Pawn, Exercise: Bishop pawn, no King assistance (draw in 20)",
  },
  {
    id: "lucena",
    name: "Lucena position",
    fen: "6K1/4k1P1/8/8/8/7r/8/5R2 w - - 0 1",
    learner: "white",
    goal: promotion,
    source: "lichess Practice: Basic Rook Endgames, Lucena - The Bridge",
  },
  {
    id: "philidor",
    name: "Philidor position",
    fen: "1r2k3/R7/8/4PK2/8/8/8/8 b - - 0 1",
    learner: "black",
    goal: draw(20),
    source: "lichess Practice: Basic Rook Endgames, Philidor Position",
  },
  {
    id: "vancura",
    name: "Vancura position",
    fen: "R7/6k1/P4r2/3K4/8/8/8/8 b - - 0 1",
    learner: "black",
    goal: draw(20),
    source: "lichess Practice: Intermediate Rook Endings, Vancura Position",
  },
  {
    id: "saavedra",
    name: "Saavedra position",
    fen: "8/8/1KP5/3r4/8/8/8/k7 w - - 0 1",
    learner: "white",
    goal: win,
    source: "lichess Practice: Intermediate Rook Endings, A study by Saavedra",
  },
];

export function endgameById(id: string): EndgamePosition | undefined {
  return ENDGAMES.find((e) => e.id === id);
}

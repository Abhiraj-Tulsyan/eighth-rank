/**
 * Theoretical draws: endings where the side behind holds with correct
 * defence. Each lesson explains the idea in plain words on a position, asks
 * a question or two ("Can White win this?"), has the learner find the move
 * that holds, and ends with a position to hold against the computer.
 *
 * Moves are judged by Stockfish's evaluation (verdict.ts: at most 1.5 pawns
 * for the side trying to win, and no forced mate, is still a draw), and
 * every result claimed here is checked with the real Stockfish at the
 * lessons' depth in realEngineDraws.test.ts: each question's answer, each
 * hold step's set of holding moves (exactly the moves Stockfish judges to
 * hold), each position shown as a draw, and each line a text quotes. The
 * ideas follow the standard endgame books, named per lesson by topic
 * (chapters are not given: they differ between editions):
 *   FCE = Müller and Lamprecht, Fundamental Chess Endings (2001);
 *   DEM = Dvoretsky, Dvoretsky's Endgame Manual (5th ed., 2020);
 *   100E = de la Villa, 100 Endgames You Must Know (2008);
 *   FIDE = the FIDE Laws of Chess (2023), by article.
 *
 * The learner always defends (plays the side to move in hold and practice
 * steps); the questions ask about the side named.
 */
import type { Color } from "@/features/game/game";

/** A line quoted in a text, checked with Stockfish: after `moves` (UCI), `side` has `result`. */
export interface Line {
  moves: string[];
  side: Color;
  result: "win" | "draw";
}

interface StepBase {
  /** Stable within its lesson: progress is kept by it. */
  id: string;
  fen: string;
  text: string;
  /** Lines the texts quote (checked in the tests). */
  lines?: Line[];
}

/** A position and its idea; the learner reads it and goes on. */
export interface ReadStep extends StepBase {
  kind: "read";
}

/** "Can White win this?": yes (`wins`) or no, it is a draw. */
export interface QuestionStep extends StepBase {
  kind: "question";
  side: Color;
  wins: boolean;
  /** Shown after any answer. */
  reason: string;
}

/** Find a move that holds the draw: `holds` is every move Stockfish judges to hold (UCI, sorted), `best` the one the hint shows. */
export interface HoldStep extends StepBase {
  kind: "hold";
  holds: string[];
  best: string;
  /** Said once a holding move is played. */
  done: string;
}

/** Hold the draw against the computer for `moves` of your moves, or until the game is drawn. */
export interface PracticeStep extends StepBase {
  kind: "practice";
  moves: number;
}

export type DrawStep = ReadStep | QuestionStep | HoldStep | PracticeStep;

export interface DrawLesson {
  /** Stable: progress is kept by it. */
  id: string;
  title: string;
  /** One line in the list of lessons. */
  summary: string;
  /** Where the theory is from (see the key above). */
  source: string;
  steps: DrawStep[];
}

const PRACTICE_MOVES = 10;

export const DRAW_LESSONS: readonly DrawLesson[] = [
  {
    // FIDE 5.2.2 (a dead position); FCE, minor pieces without pawns: two
    // knights cannot force mate, but a mate exists, so the game goes on.
    id: "not-enough",
    title: "Not enough to mate",
    summary: "Bare kings, a lone bishop or knight, and two knights",
    source: "FIDE 5.2.2; FCE, minor pieces against a bare king",
    steps: [
      {
        id: "kings",
        kind: "read",
        fen: "8/8/3k4/8/8/4K3/8/8 w - - 0 1",
        text:
          "With only the two kings left, neither side can ever give mate. No series of legal moves can " +
          "lead to checkmate, so the game is drawn at once: a dead position (FIDE Laws 5.2.2).",
      },
      {
        id: "bishop",
        kind: "question",
        fen: "8/8/4k3/8/8/4K3/8/2B5 w - - 0 1",
        text: "White has a king and a bishop, Black only a king. Can White win?",
        side: "white",
        wins: false,
        reason:
          "No. A king and a bishop cannot mate a lone king in any position, so this is a dead position " +
          "too: the game is drawn at once.",
      },
      {
        id: "knight",
        kind: "question",
        fen: "8/8/4k3/8/8/4K3/8/6N1 w - - 0 1",
        text: "A king and a knight against a king. Can White win?",
        side: "white",
        wins: false,
        reason: "No. A knight cannot mate a lone king either: a dead position, drawn at once.",
      },
      {
        id: "two-bishops",
        kind: "question",
        fen: "8/8/4k3/8/8/4K3/8/2B2B2 w - - 0 1",
        text: "Two bishops, one on light squares and one on dark squares. Can White win?",
        side: "white",
        wins: true,
        reason:
          "Yes. Two bishops and the king drive the lone king into a corner and mate it, whatever Black does.",
      },
      {
        id: "two-knights",
        kind: "question",
        fen: "8/8/8/4k3/8/8/8/1N2K1N1 w - - 0 1",
        text: "Two knights against a bare king. Can White win?",
        side: "white",
        wins: false,
        reason:
          "No. Two knights can mate a king only if it walks into the mate itself; with careful defence it " +
          "is a draw. Since a mate is possible, the game goes on until a draw by repetition or the " +
          "50-move rule.",
      },
      {
        id: "knights-corner",
        kind: "hold",
        fen: "8/5K1k/8/4N1N1/8/8/8/8 b - - 0 1",
        text: "Black to move. With two knights a mate is possible, so do not walk into one. Where does your king go?",
        holds: ["h7h6"],
        best: "h7h6",
        done: "Kh6 keeps out of the corner. Kh8 would lose at once: Ng6 is mate.",
        lines: [{ moves: ["h7h8", "e5g6"], side: "white", result: "win" }],
      },
      {
        id: "practice",
        kind: "practice",
        fen: "8/5K1k/8/4N1N1/8/8/8/8 b - - 0 1",
        text: "Now against the computer. Keep your king away from mating nets near the corners.",
        moves: PRACTICE_MOVES,
      },
    ],
  },
  {
    // DEM, pawn endings (key squares, the opposition); FCE, king and pawn against king; 100E: the
    // opposition, king and pawn against king.
    id: "king-pawn",
    title: "King and pawn against king",
    summary: "The king in front of the pawn, and the opposition",
    source: "DEM, pawn endings: the opposition; FCE, king and pawn against king",
    steps: [
      {
        id: "in-front",
        kind: "read",
        fen: "8/8/4k3/8/4P3/4K3/8/8 w - - 0 1",
        text:
          "Black's king stands right in front of the pawn: the best place for the defender. From there it " +
          "blocks the pawn's road to the queening square, and White's king cannot get in front of it. " +
          "Here it is a draw.",
      },
      {
        id: "opposition-white",
        kind: "question",
        fen: "8/4k3/8/4K3/4P3/8/8/8 w - - 0 1",
        text:
          "The kings face each other with one square between them. The side that does not have to move " +
          "has the opposition. White to move: can White win?",
        side: "white",
        wins: false,
        reason:
          "No. Black has the opposition: if White's king steps left, Black's follows (1.Kd5 Kd7), if it " +
          "steps right, likewise (1.Kf5 Kf7), and it never gets in front of the pawn.",
        lines: [
          { moves: ["e5d5", "e7d7"], side: "white", result: "draw" },
          { moves: ["e5f5", "e7f7"], side: "white", result: "draw" },
        ],
      },
      {
        id: "opposition-black",
        kind: "question",
        fen: "8/4k3/8/4K3/4P3/8/8/8 b - - 0 1",
        text: "The same position, but Black to move. Can White win?",
        side: "white",
        wins: true,
        reason:
          "Yes. Black has to give way, and White's king goes in front of the pawn: 1...Kd7 2.Kf6, or " +
          "1...Kf7 2.Kd6. Who is to move decides it.",
        lines: [
          { moves: ["e7d7", "e5f6"], side: "white", result: "win" },
          { moves: ["e7f7", "e5d6"], side: "white", result: "win" },
        ],
      },
      {
        id: "take-opposition",
        kind: "hold",
        fen: "8/4k3/8/3K4/4P3/8/8/8 b - - 0 1",
        text: "White's king has gone to d5. Black to move: keep it out.",
        holds: ["e7d7"],
        best: "e7d7",
        done: "Kd7 faces White's king with one square between: Black keeps the opposition.",
      },
      {
        id: "sixth-rank",
        kind: "hold",
        fen: "4k3/8/3KP3/8/8/8/8/8 b - - 0 1",
        text: "The pawn has reached the sixth rank. Black to move: which way does the king go?",
        holds: ["e8d8"],
        best: "e8d8",
        done:
          "Kd8 takes the opposition. After 2.e7+ Ke8 3.Ke6 Black has no move and is not in check: " +
          "stalemate. Kf8 would lose to 2.Kd7, guarding the queening square.",
        lines: [
          { moves: ["e8d8", "e6e7", "d8e8", "d6e6"], side: "white", result: "draw" },
          { moves: ["e8f8", "d6d7"], side: "white", result: "win" },
        ],
      },
      {
        id: "practice",
        kind: "practice",
        fen: "8/8/4k3/8/3KP3/8/8/8 b - - 0 1",
        text: "Now against the computer. Black to move: take the opposition whenever White's king comes forward.",
        moves: PRACTICE_MOVES,
      },
    ],
  },
  {
    // FCE, the rook pawn; 100E: the rook pawn.
    id: "rook-pawn",
    title: "The rook pawn",
    summary: "A king in the corner cannot be driven out",
    source: "FCE and 100E, the rook pawn",
    steps: [
      {
        id: "corner",
        kind: "read",
        fen: "k7/8/1K6/P7/8/8/8/8 w - - 0 1",
        text:
          "A pawn on the a- or h-file is a rook pawn. Once the defending king reaches the corner in front " +
          "of it, it cannot be driven out: there is no room beyond the edge of the board to go round it, " +
          "and the pawn's last step gives stalemate. A draw.",
      },
      {
        id: "stalemate",
        kind: "question",
        fen: "k7/8/PK6/8/8/8/8/8 w - - 0 1",
        text: "White to move. Can White win?",
        side: "white",
        wins: false,
        reason:
          "No. 1.a7 leaves Black's king without a move, and it is not in check: stalemate. Any other move " +
          "leaves the king in its corner, where it holds.",
        lines: [{ moves: ["a6a7"], side: "white", result: "draw" }],
      },
      {
        id: "to-the-corner",
        kind: "hold",
        fen: "8/3k4/1K6/P7/8/8/8/8 b - - 0 1",
        text: "Black to move. White's king guards b7 and c7. How does your king reach the corner?",
        holds: ["d7c8"],
        best: "d7c8",
        done:
          "Kc8, then Kb8: the corner is reached in time. Kd8 would be too slow: 2.Kb7 shuts the king " +
          "out, and the pawn walks through.",
        lines: [{ moves: ["d7d8", "b6b7"], side: "white", result: "win" }],
      },
      {
        id: "practice",
        kind: "practice",
        fen: "8/3k4/1K6/P7/8/8/8/8 b - - 0 1",
        text: "Now against the computer. Black to move: get to the corner, and stay there.",
        moves: PRACTICE_MOVES,
      },
    ],
  },
  {
    // FCE, bishop and the wrong rook pawn; 100E: the wrong bishop.
    id: "wrong-bishop",
    title: "The wrong bishop",
    summary: "A rook pawn and a bishop that cannot reach the corner",
    source: "FCE and 100E, the wrong bishop",
    steps: [
      {
        id: "wrong",
        kind: "read",
        fen: "7k/8/5K2/7P/8/8/2B5/8 w - - 0 1",
        text:
          "White has a rook pawn and a bishop. The pawn would queen on h8, a dark square, but this bishop " +
          "moves on light squares: it can never drive Black's king out of the corner. It is the wrong " +
          "bishop, and the game is a draw.",
      },
      {
        id: "right-bishop",
        kind: "question",
        fen: "7k/8/5K2/7P/8/8/8/4B3 w - - 0 1",
        text: "The same, but now the bishop moves on dark squares, the colour of h8. Can White win?",
        side: "white",
        wins: true,
        reason:
          "Yes. A bishop of the queening square's colour can take that square from the king, so the king " +
          "is driven out and the pawn queens.",
      },
      {
        id: "into-the-corner",
        kind: "hold",
        fen: "8/5k2/7P/8/8/3B4/5K2/8 b - - 0 1",
        text: "Black to move. The corner is the only safe place: head straight for it.",
        holds: ["f7g8"],
        best: "f7g8",
        done:
          "Kg8, and Kh8 next: nothing will drive your king out of the corner. Kf8 would lose to Bh7, " +
          "which takes g8 away for good.",
        lines: [{ moves: ["f7f8", "d3h7"], side: "white", result: "win" }],
      },
      {
        id: "race",
        kind: "hold",
        fen: "8/4k3/7P/8/4K3/3B4/8/8 b - - 0 1",
        text: "Black to move. Race to the corner: which square first?",
        holds: ["e7f7"],
        best: "e7f7",
        done: "Kf7, heading for g8: the only move that gets there in time.",
      },
      {
        id: "practice",
        kind: "practice",
        fen: "8/4k3/7P/8/4K3/3B4/8/8 b - - 0 1",
        text: "Now against the computer. Black to move: get into the corner and stay there.",
        moves: PRACTICE_MOVES,
      },
    ],
  },
  {
    // FCE, rook against bishop: the defending king belongs in the
    // corner not of its bishop's colour; in the other corner it loses.
    id: "rook-bishop",
    title: "Rook against bishop",
    summary: "The right corner: the one your bishop cannot reach",
    source: "FCE, rook against bishop",
    steps: [
      {
        id: "right-corner",
        kind: "read",
        fen: "7k/8/6K1/8/2b5/8/8/5R2 w - - 0 1",
        text:
          "A rook against a bishop is usually a draw. The defending king is safest in a corner of the " +
          "other colour from its bishop: here the dark corner h8, for a light-squared bishop. A check on " +
          "the back rank is met by the bishop stepping in between on g8, a light square.",
      },
      {
        id: "wrong-corner",
        kind: "question",
        fen: "k7/8/1K6/8/2b5/8/8/7R b - - 0 1",
        text: "Now the king is in the light corner, a8, the colour of its own bishop. Black to move. Can White win?",
        side: "white",
        wins: true,
        reason:
          "Yes. A check on the back rank cannot be blocked on b8, a dark square the bishop never reaches: " +
          "this is the wrong corner, and Black loses whatever it plays.",
      },
      {
        id: "dark-corner",
        kind: "question",
        fen: "7k/8/6K1/8/2b5/8/8/5R2 b - - 0 1",
        text: "Back in the dark corner, Black to move. Can White win?",
        side: "white",
        wins: false,
        reason: "No. The bishop stays ready to block on g8, and the king is safe in its corner.",
      },
      {
        id: "bishop-ready",
        kind: "hold",
        fen: "7k/8/6K1/8/2b5/8/8/3R4 b - - 0 1",
        text:
          "White threatens Rd8+. Black to move: keep your bishop on the diagonal to g8, where neither the " +
          "rook nor the king can take it.",
        holds: ["c4a2", "c4b3", "c4e6"],
        best: "c4e6",
        done: "Right: from there the bishop can always step in on g8 when the rook checks.",
      },
      {
        id: "practice",
        kind: "practice",
        fen: "7k/8/6K1/8/2b5/8/8/3R4 b - - 0 1",
        text: "Now against the computer. Keep your king in the dark corner and your bishop ready for g8.",
        moves: PRACTICE_MOVES,
      },
    ],
  },
  {
    // FCE, rook against knight: a draw while knight and king stay
    // together; a knight cut off from its king is lost.
    id: "rook-knight",
    title: "Rook against knight",
    summary: "Keep the knight close to its king",
    source: "FCE, rook against knight",
    steps: [
      {
        id: "together",
        kind: "read",
        fen: "8/8/3k4/8/8/8/1n2K3/7R w - - 0 1",
        text:
          "A rook against a knight is usually a draw too, as long as the knight stays close to its king. " +
          "A knight far from its king can be cut off and won.",
      },
      {
        id: "far-knight",
        kind: "question",
        fen: "8/8/6k1/8/8/8/1K6/n2R4 b - - 0 1",
        text: "Black's knight is stuck in the corner, far from its king. Black to move. Can White win?",
        side: "white",
        wins: true,
        reason:
          "Yes. The knight's only squares, b3 and c2, are both guarded by White's king, and Black's king " +
          "is too far away to help: the knight is lost, and then the game.",
      },
      {
        id: "back-to-king",
        kind: "hold",
        fen: "8/8/3k4/8/8/8/1n2K3/7R b - - 0 1",
        text: "Black to move. The knight on b2 has drifted away from its king. Bring them closer together.",
        holds: ["b2a4", "b2c4", "d6c5", "d6c6", "d6d5", "d6e5", "d6e6"],
        best: "b2c4",
        done:
          "Right: knight and king together hold the draw. Nd1 or Nd3 would step next to White's king, " +
          "which takes the knight.",
        lines: [
          { moves: ["b2d1", "e2d1"], side: "white", result: "win" },
          { moves: ["b2d3", "e2d3"], side: "white", result: "win" },
        ],
      },
      {
        id: "practice",
        kind: "practice",
        fen: "8/8/3k4/8/8/8/1n2K3/7R b - - 0 1",
        text: "Now against the computer. Keep the knight near your king, and your king out of the corners.",
        moves: PRACTICE_MOVES,
      },
    ],
  },
  {
    // FCE, queen against pawn on the seventh rank; 100E: queen against
    // a bishop pawn and a rook pawn.
    id: "queen-pawn",
    title: "Queen against a pawn on the seventh",
    summary: "The bishop pawn and the rook pawn: stalemate saves",
    source: "FCE and 100E, queen against pawn",
    steps: [
      {
        id: "bishop-pawn",
        kind: "read",
        fen: "7K/8/8/8/8/8/1kp5/3Q4 w - - 0 1",
        text:
          "A queen usually beats a pawn: she checks until the king has to stand in front of its own pawn, " +
          "and each time that happens her king comes a step closer. Against a bishop pawn (c- or f-file) " +
          "or a rook pawn (a- or h-file) that fails when the queen's king is far away: the defending king " +
          "hides in the corner, and taking the pawn would be stalemate.",
      },
      {
        id: "centre-pawn",
        kind: "question",
        fen: "7K/8/8/8/8/8/3pk3/7Q w - - 0 1",
        text: "A d-pawn on the seventh, White's king just as far away. Can White win?",
        side: "white",
        wins: true,
        reason:
          "Yes. Against a centre or knight pawn there is no stalemate trick: the queen forces the king in " +
          "front of its pawn again and again, and White's king walks up.",
      },
      {
        id: "rook-pawn",
        kind: "question",
        fen: "7K/8/8/8/8/8/pk6/3Q4 w - - 0 1",
        text: "An a-pawn on the seventh. Can White win?",
        side: "white",
        wins: false,
        reason:
          "No. Driven in front of its pawn to a1, Black's king has no room: White must give it a move " +
          "back or it is stalemate, so White's king never gets the time to come closer.",
      },
      {
        id: "stalemate-corner",
        kind: "hold",
        fen: "8/8/8/1K6/1Q6/8/1kp5/8 b - - 0 1",
        text: "The queen checks the king next to its c-pawn. Black to move: where does the king go?",
        holds: ["b2a1", "b2a2"],
        best: "b2a1",
        done:
          "Right: towards the corner. From a1, if the queen ever takes the pawn on c2, Black has no move: " +
          "stalemate. Kc1 would stand in front of the pawn and give White's king the time to come closer.",
        lines: [{ moves: ["b2c1", "b5c4"], side: "white", result: "win" }],
      },
      {
        id: "practice",
        kind: "practice",
        fen: "8/8/8/1K6/1Q6/8/1kp5/8 b - - 0 1",
        text: "Now against the computer. Stay near the corner and your pawn, and let the stalemate save you.",
        moves: PRACTICE_MOVES,
      },
    ],
  },
  {
    // Philidor, L'analyze des échecs (1777); FCE; DEM, rook endings:
    // the Philidor position (the rook on the third rank, then checks from behind).
    id: "philidor",
    title: "The Philidor position",
    summary: "Rook and pawn against rook: the third-rank defence",
    source: "Philidor (1777); FCE and DEM, rook endings",
    steps: [
      {
        id: "third-rank",
        kind: "read",
        fen: "4k3/R7/1r6/4PK2/8/8/8/8 w - - 0 1",
        text:
          "Rook and pawn against rook. Philidor's method: the defending king stands in front of the pawn, " +
          "and the rook holds the sixth rank (Black's third), so White's king cannot step forward.",
      },
      {
        id: "to-the-third-rank",
        kind: "hold",
        fen: "1r2k3/R7/8/4PK2/8/8/8/8 b - - 0 1",
        text: "Black to move. Put the rook where it stops White's king coming forward.",
        holds: ["b8b1", "b8b2", "b8b3", "b8b4", "b8b6"],
        best: "b8b6",
        done:
          "Rb6 is Philidor's move: the rook on the sixth rank keeps White's king out. Here the rook far " +
          "down the b-file (Rb1 to Rb4) holds too.",
      },
      {
        id: "from-behind",
        kind: "hold",
        fen: "4k3/R7/1r2P3/5K2/8/8/8/8 b - - 0 1",
        text:
          "White has pushed the pawn to the sixth rank, so it no longer shields its king from behind. " +
          "Black to move.",
        holds: ["b6b1", "b6b2", "b6b3", "b6b4"],
        best: "b6b1",
        done:
          "Right: the rook drops back and checks the king from behind. With the pawn on e6 the king has " +
          "nowhere to hide from the checks: a draw.",
      },
      {
        id: "too-late",
        kind: "question",
        fen: "1r1k4/7R/3PK3/8/8/8/8/8 b - - 0 1",
        text:
          "Here Black waited on the back rank, and White's king and pawn reached the sixth rank. Black to " +
          "move. Can White win?",
        side: "white",
        wins: true,
        reason:
          "Yes. With White's king on the sixth rank beside its pawn and Black's rook passive, it is lost. " +
          "Philidor's rook on the sixth rank is there to stop exactly this.",
      },
      {
        id: "practice",
        kind: "practice",
        fen: "1r2k3/R7/8/4PK2/8/8/8/8 b - - 0 1",
        text: "Now against the computer: the sixth rank first, and checks from behind once the pawn moves up.",
        moves: PRACTICE_MOVES,
      },
    ],
  },
  {
    // FCE, bishops of opposite colours; DEM, bishop endings.
    id: "opposite-bishops",
    title: "Opposite-coloured bishops",
    summary: "One extra pawn is almost never enough",
    source: "FCE and DEM, opposite-coloured bishops",
    steps: [
      {
        id: "blockade",
        kind: "read",
        fen: "8/8/3k4/8/3KP3/5B2/8/2b5 w - - 0 1",
        text:
          "Bishops of opposite colours: White's runs on light squares, Black's on dark ones. One extra " +
          "pawn is almost never enough. The defender blocks the pawn on a square the other bishop can " +
          "never attack, or gives the bishop for the pawn.",
      },
      {
        id: "pawn-up",
        kind: "question",
        fen: "8/8/3k4/8/3KP3/5B2/8/2b5 b - - 0 1",
        text: "White is a pawn up. Black to move. Can White win?",
        side: "white",
        wins: false,
        reason:
          "No. Black's king guards e5, the square in front of the pawn, and e5 is dark: White's bishop " +
          "can never attack it.",
      },
      {
        id: "guard-e7",
        kind: "hold",
        fen: "8/2b5/4P3/3K4/8/8/B7/k7 b - - 0 1",
        text:
          "Black's king is far away, so the bishop must stop the pawn alone. The pawn wants e7, a dark " +
          "square. Black to move.",
        holds: ["c7d8"],
        best: "c7d8",
        done: "Bd8 keeps e7 under the bishop's eye. Bd6 would watch e7 too, but the king takes it.",
        lines: [{ moves: ["c7d6", "d5d6"], side: "white", result: "win" }],
      },
      {
        id: "practice",
        kind: "practice",
        fen: "8/2b5/4P3/3K4/8/8/B7/k7 b - - 0 1",
        text: "Now against the computer. Keep the dark square in front of the pawn under control.",
        moves: PRACTICE_MOVES,
      },
    ],
  },
  {
    // FIDE 5.2.1 (stalemate); FCE, rook endings: the desperado rook and
    // perpetual check.
    id: "tricks",
    title: "Stalemate and perpetual check",
    summary: "Last-ditch defences that save a lost-looking game",
    source: "FIDE 5.2.1; FCE, rook endings",
    steps: [
      {
        id: "stalemate",
        kind: "question",
        fen: "4k3/4P3/4K3/8/8/8/8/8 b - - 0 1",
        text: "Black to move. Can White win?",
        side: "white",
        wins: false,
        reason:
          "No. Black has no legal move and is not in check: stalemate, and the game is drawn at once " +
          "(FIDE Laws 5.2.1).",
      },
      {
        id: "desperado",
        kind: "hold",
        fen: "7k/5K2/6P1/8/8/8/R7/4r3 b - - 0 1",
        text:
          "Black's king has no move. That can be a resource: if your last other piece is taken and your " +
          "king still has no move, it is stalemate. Black to move.",
        holds: ["e1f1"],
        best: "e1f1",
        done:
          "Rf1+! The rook gives check, and keeps giving check: perpetual check. Here it is the only move " +
          "that holds; every other move loses.",
      },
      {
        id: "practice",
        kind: "practice",
        fen: "7k/5K2/6P1/8/8/8/R7/4r3 b - - 0 1",
        text: "Now against the computer. Keep checking: perpetual check is a draw.",
        moves: PRACTICE_MOVES,
      },
    ],
  },
];

export function drawLessonById(id: string): DrawLesson | undefined {
  return DRAW_LESSONS.find((l) => l.id === id);
}

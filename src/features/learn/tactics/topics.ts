/**
 * Learn → Tactics and mates: the beginner puzzle path (one tactic per step)
 * and the checkmate patterns. Each topic explains its idea in plain words,
 * shows it in an example position (written here, and checked with chessops
 * in topics.test.ts: legal, the moves legal, the mates really mate, the
 * tactic really there), then gives puzzles of that kind from the bundled
 * lichess set (CC0), easiest first.
 *
 * Which puzzles: lichess theme names (https://lichess.org/training/themes).
 * The tactics leave out puzzles that end in mate, so each step is about the
 * tactic itself (winning material); the mates take every puzzle of their
 * theme. Ratings: the path takes the app's Beginner level (up to 999); the
 * patterns go up to 1399 (Beginner and Easy), as some have only a few dozen
 * beginner puzzles. Every topic has enough for many rounds (topicsData.test.ts
 * counts them in the bundled set).
 *
 * Ids are stored in the progress setting: never change or reuse one.
 */

export interface Example {
  /** The position before the first move of `line`. */
  fen: string;
  /** The moves that show the idea (UCI), starting with the side to move. */
  line: readonly string[];
  /** What happens in the example, in words. */
  caption: string;
  /** The board shows the end of the line first (a mate pattern), or its start (a tactic to find). */
  show: "start" | "end";
}

export interface PuzzleChoice {
  /** Every one of these lichess themes. */
  themes: readonly string[];
  /** None of these. */
  without: readonly string[];
  /** The highest lichess rating taken. */
  maxRating: number;
}

export interface Topic {
  id: string;
  title: string;
  /** One line, under the title in the list. */
  summary: string;
  /** The idea in plain words. */
  explanation: string;
  /** Checkmate patterns: how to see it coming. */
  recognise?: string;
  example: Example;
  puzzles: PuzzleChoice;
}

export type Part = "path" | "patterns";

/** The path's highest rating: the app's Beginner level. */
export const PATH_MAX_RATING = 999;
/** The patterns' highest rating: Beginner and Easy. */
export const PATTERNS_MAX_RATING = 1399;

const tactic = (theme: string): PuzzleChoice => ({
  themes: [theme],
  without: ["mate"],
  maxRating: PATH_MAX_RATING,
});
const mates = (theme: string, maxRating: number): PuzzleChoice => ({
  themes: [theme],
  without: [],
  maxRating,
});

/** The beginner puzzle path, in the suggested order. */
export const PATH: readonly Topic[] = [
  {
    id: "mate-in-1",
    title: "Mate in 1",
    summary: "Find the move that ends the game.",
    explanation:
      "Checkmate wins the game: the king is attacked and has no way out. It cannot step to a safe square, " +
      "nothing can block the attack, and the attacker cannot be taken. In these puzzles one move mates. " +
      "Look at every check you have before anything else.",
    example: {
      fen: "7k/8/6K1/8/8/8/8/1R6 w - - 0 1",
      line: ["b1b8"],
      caption:
        "Rb8 gives check along the eighth rank. The king cannot go to g8 (the rook covers it), " +
        "nor to g7 or h7 (White's king covers them): checkmate.",
      show: "start",
    },
    puzzles: mates("mateIn1", PATH_MAX_RATING),
  },
  {
    id: "hanging-pieces",
    title: "Hanging pieces",
    summary: "Take what is left undefended.",
    explanation:
      "A piece is hanging when it is attacked and nothing defends it: you can take it, and nobody can take " +
      "back. Before every move, look for your opponent's undefended pieces, and for one of yours that can " +
      "take them.",
    example: {
      fen: "rnbqkb1r/pppppppp/8/8/4P1n1/2N5/PPPP1PPP/R1BQKBNR w KQkq - 2 3",
      line: ["d1g4"],
      caption:
        "Black's knight on g4 has no defender: the bishop on c8 is blocked by its own pawn. " +
        "3. Qxg4 wins it for nothing.",
      show: "start",
    },
    puzzles: tactic("hangingPiece"),
  },
  {
    id: "forks",
    title: "Forks",
    summary: "One piece attacks two at once.",
    explanation:
      "A fork is one piece attacking two at the same time. Your opponent can save only one of them. " +
      "Knights are very good at forks, and a fork with check is the strongest: the king must move first.",
    example: {
      fen: "r3k3/1p3ppp/8/1N6/8/8/PP3PPP/6K1 w - - 0 1",
      line: ["b5c7", "e8d7", "c7a8"],
      caption:
        "Nc7+ attacks the king and the rook on a8 together. The king must move, and the knight takes the rook.",
      show: "start",
    },
    puzzles: tactic("fork"),
  },
  {
    id: "pins",
    title: "Pins",
    summary: "A piece that cannot move away.",
    explanation:
      "A pin holds a piece in place: if it moved, a more valuable piece behind it would be taken. When the " +
      "piece behind is the king, the pinned piece may not leave the line at all. Attack a pinned piece " +
      "again: it cannot run away.",
    example: {
      fen: "6k1/pp4pp/8/3q4/8/1P6/P4PPP/5BK1 w - - 0 1",
      line: ["f1c4"],
      caption:
        "Bc4 pins the queen to its king: the queen may only move along the line from c4 to g8, " +
        "so it is lost for the bishop.",
      show: "start",
    },
    puzzles: tactic("pin"),
  },
  {
    id: "skewers",
    title: "Skewers",
    summary: "Attack through one piece to the one behind.",
    explanation:
      "A skewer is a pin the other way round: the more valuable piece stands in front. When it moves out of " +
      "the way, the piece behind it is taken. A check along a line, with something behind the king, is " +
      "the usual skewer.",
    example: {
      fen: "8/8/8/q2k4/8/8/5PP1/6KR w - - 0 1",
      line: ["h1h5", "d5c4", "h5a5"],
      caption:
        "Rh5+ checks the king along the fifth rank. When the king steps away, the rook takes the queen behind it.",
      show: "start",
    },
    puzzles: tactic("skewer"),
  },
  {
    id: "discovered-attacks",
    title: "Discovered attacks",
    summary: "Move one piece to unleash another.",
    explanation:
      "In a discovered attack one piece moves out of the way and opens a line for another piece behind it: " +
      "two attacks at once. It is strongest when the piece that moves gives check, because the other " +
      "attack then has to wait.",
    example: {
      fen: "3k4/p1p3q1/8/8/3N4/8/1B3PPP/6K1 w - - 0 1",
      line: ["d4c6", "d8d7", "b2g7"],
      caption:
        "The knight leaves d4 with check (Nc6+), and the bishop on b2 now attacks the queen on g7. " +
        "After the king moves, Bxg7 wins the queen.",
      show: "start",
    },
    puzzles: tactic("discoveredAttack"),
  },
  {
    id: "mate-in-2",
    title: "Mate in 2",
    summary: "A first move that leaves no defence, then mate.",
    explanation:
      "Now two moves: a first move that leaves no defence, then the mate. Try checks and captures first. " +
      "Often the first move is a sacrifice that pulls a defender away or drives the king into the net.",
    example: {
      fen: "2r3k1/pp3ppp/8/8/8/8/3Q1PPP/3R2K1 w - - 0 1",
      line: ["d2d8", "c8d8", "d1d8"],
      caption: "Qd8+! The rook must take the queen (Rxd8), and then Rxd8 is mate on the back rank.",
      show: "start",
    },
    puzzles: mates("mateIn2", PATH_MAX_RATING),
  },
];

/** The checkmate patterns, in the suggested order. */
export const PATTERNS: readonly Topic[] = [
  {
    id: "back-rank",
    title: "Back-rank mate",
    summary: "A rook or queen on the king's first rank.",
    explanation:
      "A rook or queen checks the king along its own back rank, and the king's own pawns in front of it " +
      "block every way out.",
    recognise: "Watch for it when no pawn in front of the king has moved and nothing guards its back rank.",
    example: {
      fen: "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1",
      line: ["e1e8"],
      caption: "Re8#: the pawns on f7, g7 and h7 keep their own king in.",
      show: "end",
    },
    puzzles: mates("backRankMate", PATTERNS_MAX_RATING),
  },
  {
    id: "smothered",
    title: "Smothered mate",
    summary: "A knight mates a king boxed in by its own pieces.",
    explanation:
      "A knight checks a king that is surrounded by its own pieces, so it has no square to go to. Only a " +
      "knight can do this: its check cannot be blocked.",
    recognise:
      "Watch for it when the king sits in a corner behind its own rook and pawns: a knight check on the " +
      "square in front of them may be the end.",
    example: {
      fen: "6rk/6pp/8/6N1/8/8/5PPP/6K1 w - - 0 1",
      line: ["g5f7"],
      caption: "Nf7#: the rook on g8 and the pawns on g7 and h7 smother their own king.",
      show: "end",
    },
    puzzles: mates("smotheredMate", PATTERNS_MAX_RATING),
  },
  {
    id: "anastasia",
    title: "Anastasia's mate",
    summary: "A knight and a rook trap the king on the edge.",
    explanation:
      "A knight and a rook (or queen) trap the king on the edge of the board: the knight guards the squares " +
      "beside the king, the king's own pawn blocks one more, and the rook checks along the edge.",
    recognise:
      "Watch for it when a king on the edge has its own pawn beside it and your knight already guards the " +
      "squares next to it: a rook or queen on that edge file mates.",
    example: {
      fen: "5r2/4Nppk/8/8/8/3R4/5PPP/6K1 w - - 0 1",
      line: ["d3h3"],
      caption:
        "Rh3#: the knight on e7 covers g8 and g6, the pawn on g7 blocks its own king, and the rook checks " +
        "down the h-file.",
      show: "end",
    },
    puzzles: mates("anastasiaMate", PATTERNS_MAX_RATING),
  },
  {
    id: "arabian",
    title: "Arabian mate",
    summary: "A rook and a knight in the corner.",
    explanation:
      "A rook and a knight mate a king in the corner: the rook checks from the square next to the king, and " +
      "the knight guards the rook and the last free square.",
    recognise:
      "Watch for it when the king is in a corner and your knight guards the square next to it, like a knight " +
      "on f6 against a king on h8: a rook on that square mates.",
    example: {
      fen: "7k/pp1R4/5N2/8/8/8/5PPP/6K1 w - - 0 1",
      line: ["d7h7"],
      caption: "Rh7#: the knight on f6 protects the rook and covers g8; the rook covers g7.",
      show: "end",
    },
    puzzles: mates("arabianMate", PATTERNS_MAX_RATING),
  },
  {
    id: "hook",
    title: "Hook mate",
    summary: "A rook, a knight and a pawn in a chain.",
    explanation:
      "A rook, a knight and a pawn work as a chain: the pawn guards the knight, the knight guards the rook, " +
      "and the rook checks the king from the square next to it. The king's own pawn blocks its last way out.",
    recognise:
      "Watch for it when your knight, guarded by a pawn, stands close to the king: look for a square next to " +
      "the king that the knight guards, for your rook.",
    example: {
      fen: "1R6/4kp2/5N2/4P3/8/8/6PP/6K1 w - - 0 1",
      line: ["b8e8"],
      caption:
        "Re8#: the pawn on e5 guards the knight, the knight on f6 guards the rook, and the pawn on f7 blocks " +
        "its own king.",
      show: "end",
    },
    puzzles: mates("hookMate", PATTERNS_MAX_RATING),
  },
  {
    id: "opera",
    title: "Opera mate",
    summary: "A rook on the back rank, guarded by a bishop.",
    explanation:
      "A rook checks the king on its back rank, guarded from afar by a bishop, and the king's own pieces " +
      "block the rest. It is named after Morphy's famous game at the Paris opera in 1858, which ended this way.",
    recognise:
      "Watch for it when your bishop already guards a square on the king's back rank: a rook landing there may mate.",
    example: {
      fen: "1n2kb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2KR4 w k - 0 17",
      line: ["d1d8"],
      caption:
        "17. Rd8#, the end of Morphy's Opera game: the bishop on g5 guards d8 and e7, and the pawn on f7 and " +
        "the bishop on f8 block their own king.",
      show: "end",
    },
    puzzles: mates("operaMate", PATTERNS_MAX_RATING),
  },
  {
    id: "boden",
    title: "Boden's mate",
    summary: "Two bishops on crossing diagonals.",
    explanation:
      "Two bishops on crossing diagonals mate a king that its own pieces have boxed in. It often happens " +
      "after castling on the queen's side, once the pawn in front of the king has gone.",
    recognise:
      "Watch for it when the king has castled queenside with its own rook and knight beside it: a bishop " +
      "check on a6 (a3 against White), with your other bishop covering b8 and c7, mates.",
    example: {
      fen: "2kr4/p2n1ppp/2p5/8/5B2/8/5PPP/5BK1 w - - 0 1",
      line: ["f1a6"],
      caption:
        "Ba6#: the bishop on a6 checks through b7, the bishop on f4 covers b8 and c7, and the rook on d8 and " +
        "the knight on d7 block their own king.",
      show: "end",
    },
    puzzles: mates("bodenMate", PATTERNS_MAX_RATING),
  },
  {
    id: "double-bishop",
    title: "Double bishop mate",
    summary: "Two bishops side by side.",
    explanation:
      "Two bishops on neighbouring diagonals: one checks the king, the other covers the squares beside it, " +
      "and the king's own pawn blocks the last one.",
    recognise:
      "Watch for it when the king is in a corner with a pawn beside it and one of your bishops already aims " +
      "at the square next to it: the other bishop checks along the long diagonal.",
    example: {
      fen: "r6k/pp5p/8/8/2B5/4B3/PP3PPP/6K1 w - - 0 1",
      line: ["e3d4"],
      caption:
        "Bd4#: the bishop on d4 checks along the long diagonal and covers g7, the bishop on c4 covers g8, and " +
        "the pawn on h7 blocks its own king.",
      show: "end",
    },
    puzzles: mates("doubleBishopMate", PATTERNS_MAX_RATING),
  },
  {
    id: "dovetail",
    title: "Dovetail mate",
    summary: "The queen checks next to the king, on a diagonal.",
    explanation:
      "The queen checks from a square diagonally next to the king, guarded so that it cannot be taken. The " +
      "two squares behind the king that the queen does not reach are blocked by the king's own pieces.",
    recognise:
      "Watch for it when the king has its own pieces behind it: a guarded queen diagonally next to it may mate.",
    example: {
      fen: "4r3/pp1pk2p/8/4P3/8/5Q2/PP4PP/6K1 w - - 0 1",
      line: ["f3f6"],
      caption:
        "Qf6#: the pawn on e5 guards the queen, which covers every square around the king except d7 and e8, " +
        "where its own pawn and rook stand.",
      show: "end",
    },
    puzzles: mates("dovetailMate", PATTERNS_MAX_RATING),
  },
  {
    id: "swallows-tail",
    title: "Swallow's tail mate",
    summary: "The queen checks next to the king, in front of it.",
    explanation:
      "The queen checks from the square straight in front of the king, guarded by another piece. The two " +
      "squares diagonally behind the king are blocked by its own pieces, like the two points of a swallow's tail.",
    recognise:
      "Watch for it when the king has its own pieces on the two squares diagonally behind it: a guarded queen " +
      "right in front of it may mate.",
    example: {
      fen: "3r1b2/pp2k1pp/8/3P4/8/7Q/PP3PPP/6K1 w - - 0 1",
      line: ["h3e6"],
      caption:
        "Qe6#: the pawn on d5 guards the queen, and the rook on d8 and the bishop on f8 block their own king.",
      show: "end",
    },
    puzzles: mates("swallowstailMate", PATTERNS_MAX_RATING),
  },
];

export const TOPICS: Record<Part, readonly Topic[]> = { path: PATH, patterns: PATTERNS };

export function topicById(id: string): { topic: Topic; part: Part } | undefined {
  for (const part of ["path", "patterns"] as const) {
    const topic = TOPICS[part].find((t) => t.id === id);
    if (topic) return { topic, part };
  }
  return undefined;
}

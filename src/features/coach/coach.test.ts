/**
 * The coach's sentences. For each sentence: positions where it must be said
 * (the expected words follow from the rules of chess: which piece is attacked,
 * defended or pinned, which move mates) and positions where it must not.
 * The engine's numbers and lines are given by hand here; the real engine is
 * used in coachRealEngine.test.ts. Every case is also played with the colours
 * swapped (the mirrored position), which must give the mirrored sentence.
 */

import type { NormalMove } from "chessops/types";
import { parseUci } from "chessops/util";
import { describe, expect, it } from "vitest";
import type { Score } from "@/engine/uciInfo";
import type { AfterMove, PositionEval } from "@/features/analysis/moveQuality";
import { positionFromFen } from "@/features/game/game";
import { forcedMate, mirrorFen, mirrorText, mirrorUci, unnumbered } from "@/test/chessMirror";
import { type CoachKey, explainMove, lineGain, renderCoach, standingChange } from "./coach";

interface Case {
  name: string;
  fen: string;
  played: string;
  /** The engine's best move before the move, and its line (default: just the move). */
  best: string;
  bestLine?: string[];
  /** The opponent's best line after the move. */
  reply?: string[];
  /** Before: the mover's view. Default 0. */
  before?: Score;
  /** After: the opponent's view (or how the game ended). Default +3 for the opponent. */
  after?: Score | "checkmate" | "draw";
  /** Expected (positives only). */
  key?: CoachKey;
  text?: string;
}

const cp = (value: number): Score => ({ kind: "cp", value });
const mate = (value: number): Score => ({ kind: "mate", value });

function input(c: Case) {
  const pos = positionFromFen(c.fen);
  const before: PositionEval = {
    score: c.before ?? cp(0),
    turn: pos.turn,
    depth: 20,
    best: c.best,
    line: c.bestLine ?? [c.best],
  };
  const afterScore = c.after ?? cp(300);
  const after: AfterMove =
    typeof afterScore === "string"
      ? afterScore
      : {
          score: afterScore,
          turn: pos.turn === "white" ? "black" : "white",
          depth: 20,
          best: c.reply?.[0] ?? "",
          line: c.reply ?? [],
        };
  return { fenBefore: c.fen, played: c.played, before, after };
}

const explain = (c: Case) => explainMove(input(c));

function mirrored(c: Case): Case {
  return {
    ...c,
    name: `${c.name} (colours swapped)`,
    fen: mirrorFen(c.fen),
    played: mirrorUci(c.played),
    best: mirrorUci(c.best),
    bestLine: c.bestLine?.map(mirrorUci),
    reply: c.reply?.map(mirrorUci),
    text: c.text && mirrorText(c.text),
  };
}

/** Each positive case must give its sentence, in both colours. */
function says(cases: Case[]) {
  it.each(cases)("$name", (c) => {
    const result = explain(c);
    expect(result?.key).toBe(c.key);
    expect(result?.text).toBe(c.text);
  });
  it.each(cases.map(mirrored))("$name", (c) => {
    const result = explain(c);
    expect(result?.key).toBe(c.key);
    expect(unnumbered(result?.text ?? "")).toBe(unnumbered(c.text ?? ""));
  });
}

/** No negative case may give any of `keys`, in either colour. */
function neverSays(keys: CoachKey[], cases: Case[]) {
  it.each(cases.flatMap((c) => [c, mirrored(c)]))("$name", (c) => {
    const result = explain(c);
    expect(keys).not.toContain(result?.key);
  });
}

describe("1. the move allows checkmate", () => {
  says([
    {
      name: "Fool's mate: 2.g4 allows Qh4#",
      fen: "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2",
      played: "g2g4",
      best: "e2e4",
      reply: ["d8h4"],
      after: mate(1),
      key: "allowsMate",
      text: "After g4, Black can checkmate with Qh4#.",
    },
    {
      name: "Scholar's mate: 3...Nf6 allows Qxf7#",
      fen: "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3",
      played: "g8f6",
      best: "g7g6",
      reply: ["h5f7"],
      after: mate(1),
      key: "allowsMate",
      text: "After Nf6, White can checkmate with Qxf7#.",
    },
    {
      name: "the knight guarding a1 leaves, and the back rank falls",
      fen: "r5k1/5ppp/8/8/8/8/2N2PPP/6K1 w - - 0 1",
      played: "c2d4",
      best: "h2h3",
      reply: ["a8a1"],
      after: mate(1),
      key: "allowsMate",
      text: "After Nd4, Black can checkmate with Ra1#.",
    },
    {
      name: "a3 allows Qg1+ Rxg1 Nf2# (mate in 2, none in 1)",
      fen: "6k1/5ppp/8/2q5/8/7n/P5PP/5R1K w - - 0 1",
      played: "a2a3",
      best: "g2h3",
      reply: ["c5g1", "f1g1", "h3f2"],
      before: cp(300),
      after: mate(2),
      key: "allowsForcedMate",
      text: "After a3, Black can force mate in 2.",
    },
  ]);

  it("the mates claimed above are real: mate in 2 after a3, and no mate in 1", () => {
    const after = positionFromFen("6k1/5ppp/8/2q5/8/P6n/6PP/5R1K b - - 0 1");
    expect(forcedMate(after, 1)).toBe(false);
    expect(forcedMate(after, 2)).toBe(true);
  });

  neverSays(
    ["allowsMate", "allowsForcedMate"],
    [
      {
        name: "making room for the king (h3) stops the back-rank mate",
        fen: "r5k1/5ppp/8/8/8/8/5PPP/6K1 w - - 0 1",
        played: "h2h3",
        best: "g1f1",
        reply: ["a8a1", "g1h2"],
      },
      {
        name: "a mate that the pinned rook cannot give does not count (Ra8 pins Rd8)",
        fen: "3r3k/6pp/8/8/8/8/5PPP/R5K1 w - - 0 1",
        played: "a1a8",
        best: "h2h3",
        reply: ["d8a8"],
      },
      {
        name: "already being mated: the move did not allow it",
        fen: "6k1/5ppp/8/2q5/8/7n/P5PP/5R1K w - - 0 1",
        played: "a2a3",
        best: "g2h3",
        before: mate(-3),
        after: mate(2),
        reply: ["c5g1"],
      },
      {
        name: "a quiet opening move",
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        played: "a2a3",
        best: "e2e4",
        before: cp(30),
        after: cp(20),
        reply: ["e7e5"],
      },
    ],
  );
});

describe("2. a mate was missed", () => {
  says([
    {
      name: "Ra8# on the back rank, Ra7 played",
      fen: "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1",
      played: "a1a7",
      best: "a1a8",
      before: mate(1),
      after: cp(-500),
      reply: ["h7h6"],
      key: "missedMateInOne",
      text: "You had checkmate in one: Ra8#.",
    },
    {
      name: "after 1.f3 e5 2.g4 Black had Qh4#",
      fen: "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2",
      played: "d7d6",
      best: "d8h4",
      before: mate(1),
      after: cp(100),
      reply: ["e2e4"],
      key: "missedMateInOne",
      text: "You had checkmate in one: Qh4#.",
    },
    {
      name: "Qxf7# was there, d3 played",
      fen: "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4",
      played: "d2d3",
      best: "h5f7",
      before: mate(1),
      after: cp(200),
      reply: ["f6h5"],
      key: "missedMateInOne",
      text: "You had checkmate in one: Qxf7#.",
    },
    {
      name: "Qg1+ Rxg1 Nf2# was there, Qc2 played",
      fen: "6k1/5ppp/8/2q5/8/7n/P5PP/5R1K b - - 0 1",
      played: "c5c2",
      best: "c5g1",
      bestLine: ["c5g1", "f1g1", "h3f2"],
      before: mate(2),
      after: cp(300),
      reply: ["g2h3"],
      key: "missedMate",
      text: "You had mate in 2 starting with Qg1+.",
    },
  ]);

  it("the mate in 2 above is real, and there was no mate in 1", () => {
    const pos = positionFromFen("6k1/5ppp/8/2q5/8/7n/P5PP/5R1K b - - 0 1");
    expect(forcedMate(pos, 1)).toBe(false);
    expect(forcedMate(pos, 2)).toBe(true);
  });

  it("says nothing about a move that mates", () => {
    const c: Case = {
      name: "Ra8#",
      fen: "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1",
      played: "a1a8",
      best: "a1a7",
      after: "checkmate",
    };
    expect(explain(c)).toBeNull();
    expect(explain(mirrored(c))).toBeNull();
  });

  neverSays(
    ["missedMateInOne", "missedMate"],
    [
      {
        name: "the rook that would mate (Rb8#) is pinned by the bishop on a1",
        fen: "7k/6pp/8/8/8/2K5/1R6/b7 w - - 0 1",
        played: "c3d3",
        best: "c3d4",
        reply: ["h8g8"],
      },
      {
        name: "another move that keeps the mate (Ra2 then Rb1#) loses nothing",
        fen: "k7/8/8/8/1r6/r7/8/7K b - - 0 1",
        played: "a3a2",
        best: "b4b2",
        before: mate(2),
        after: mate(-1),
        reply: ["h1g1"],
      },
      {
        name: "no mate anywhere",
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        played: "a2a3",
        best: "e2e4",
        before: cp(30),
        after: cp(20),
        reply: ["e7e5"],
      },
    ],
  );
});

describe("3. the reply threatens mate", () => {
  says([
    {
      name: "Nd2 lets Qc6 threaten Qxg2# and the rook on c1",
      fen: "4q1k1/1b3ppp/8/8/8/5N2/5PPP/2R3K1 w - - 0 1",
      played: "f3d2",
      best: "h2h3",
      reply: ["e8c6", "d2f3", "c6c1", "f3e1"],
      after: cp(500),
      key: "allowsMateThreat",
      text: "After Nd2, Black can play Qc6, threatening checkmate with Qxg2#.",
    },
    {
      name: "a3 lets Qxd4 threaten Qxd1# (the rook cannot take back: Re1#)",
      fen: "4r1k1/5ppp/8/8/3B3q/8/P4PPP/3R2K1 w - - 0 1",
      played: "a2a3",
      best: "h2h3",
      reply: ["h4d4", "h2h3", "d4d1", "g1h2"],
      after: cp(800),
      key: "allowsMateThreat",
      text: "After a3, Black can play Qxd4, threatening checkmate with Qxd1#.",
    },
    {
      name: "a3 lets Qxd4 threaten Qxd1# (the queen cannot take back: Re1#)",
      fen: "4r1k1/5ppp/1q6/8/3N4/8/P4PPP/3Q2K1 w - - 0 1",
      played: "a2a3",
      best: "h2h3",
      reply: ["b6d4", "h2h3", "d4d1", "g1h2"],
      after: cp(1200),
      key: "allowsMateThreat",
      text: "After a3, Black can play Qxd4, threatening checkmate with Qxd1#.",
    },
  ]);

  neverSays(
    ["allowsMateThreat"],
    [
      {
        name: "the threat is parried and nothing is won",
        fen: "4q1k1/1b3ppp/8/8/8/5N2/5PPP/2R3K1 w - - 0 1",
        played: "f3d2",
        best: "h2h3",
        reply: ["e8c6", "d2f3"],
      },
      {
        name: "a reply that simply wins a piece is not called a mate threat",
        fen: "4q1k1/1b3ppp/2N5/8/8/5N2/5PPP/R5K1 w - - 0 1",
        played: "f3d2",
        best: "c6e7",
        reply: ["e8c6", "d2f3", "c6f3", "g2f3"],
      },
      {
        name: "the queen simply taken",
        fen: "r5k1/8/8/8/3Q4/8/8/7K w - - 0 1",
        played: "d4a7",
        best: "d4a1",
        reply: ["a8a7"],
      },
    ],
  );
});

describe("4. a piece can be taken for free", () => {
  says([
    {
      name: "Qa7 puts the queen where the rook takes it",
      fen: "r5k1/8/8/8/3Q4/8/8/7K w - - 0 1",
      played: "d4a7",
      best: "d4a1",
      reply: ["a8a7"],
      before: cp(400),
      after: cp(500),
      key: "hangs",
      text: "Your queen on a7 can be taken for free. Rxa7 wins it.",
    },
    {
      name: "the knight takes a pawn, and another pawn is still there to take",
      fen: "6k1/8/8/4p3/2N3p1/7P/3K4/8 w - - 0 1",
      played: "c4e5",
      best: "h3g4",
      reply: ["g4h3"],
      before: cp(200),
      after: cp(0),
      key: "hangs",
      text: "Your pawn on h3 can be taken for free. gxh3 wins it.",
    },
    {
      name: "Qxe5+ takes a pawn the knight defends",
      fen: "r1bqkbnr/pppp1ppp/2n5/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR w KQkq - 2 3",
      played: "h5e5",
      best: "f1c4",
      reply: ["c6e5"],
      after: cp(800),
      key: "hangs",
      text: "Your queen on e5 can be taken for free. Nxe5 wins it.",
    },
    {
      name: "out of check, the king stops guarding the knight (no 'before' to compare: no pass in check)",
      fen: "4r1k1/8/8/1b6/8/3N4/4K3/8 w - - 0 1",
      played: "e2f3",
      best: "e2d2",
      reply: ["b5d3"],
      key: "hangs",
      text: "Your knight on d3 can be taken for free. Bxd3 wins it.",
    },
    {
      name: "two pieces left hanging: the one the reply takes is named",
      fen: "r5k1/8/8/8/1b1Q4/2N5/8/7K w - - 0 1",
      played: "d4a7",
      best: "d4d8",
      reply: ["a8a7"],
      before: cp(800),
      after: cp(1000),
      key: "hangs",
      text: "Your queen on a7 can be taken for free. Rxa7 wins it.",
    },
    {
      name: "the knight attacked by a pawn stays where it is",
      fen: "rnbqkb1r/pppppppp/5n2/4P3/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2",
      played: "h7h6",
      best: "f6d5",
      reply: ["e5f6", "e7f6"],
      after: cp(200),
      key: "hangs",
      text: "Your knight on f6 can be taken for free. exf6 wins it.",
    },
  ]);

  neverSays(
    ["hangs", "leftUnprotected", "exposed"],
    [
      {
        name: "a piece the exchange says is free, when taking it loses to Re8# (the engine's line does not take)",
        fen: "2bq2k1/5ppp/8/8/8/8/5PPP/2B1R1K1 w - - 0 1",
        played: "c1g5",
        best: "h2h3",
        reply: ["d8d7"],
        after: cp(-50),
      },
      {
        name: "defended through the capturing rook (an x-ray): Rxe6 Rxe6",
        fen: "4k3/8/8/2N5/8/4r3/8/4RK2 w - - 0 1",
        played: "c5e6",
        best: "e1e3",
        reply: ["e8d7"],
      },
      {
        name: "the only attacker is a pawn pinned to its king",
        fen: "8/8/k2p3R/8/2N5/8/8/6K1 w - - 0 1",
        played: "c4e5",
        best: "h6d6",
        reply: ["a6b7"],
      },
      {
        name: "next to the king, but defended: the king may not take it",
        fen: "8/4k3/8/1N6/8/8/8/3R2K1 w - - 0 1",
        played: "b5d6",
        best: "d1d7",
        reply: ["e7e6"],
      },
      {
        name: "a pawn hangs too, but what goes is the queen that took a knight",
        fen: "1qb2rk1/r1p3p1/p2p3p/3Ppp2/2P2n2/P3NQ1P/1PB2PPK/R4R2 w - - 2 22",
        played: "f3f4",
        best: "b2b4",
        reply: ["e5f4", "e3d1", "f4f3", "g2f3", "g7g5", "h2g1"],
        after: cp(793),
      },
      {
        name: "a swap of queens: Qxf7 took one, and Rxf7 takes one back",
        fen: "2kr4/ppp2Q2/3p4/3P4/4P1b1/1B6/PPP2q2/2K2R2 b - - 1 26",
        played: "f2f7",
        best: "f2e3",
        reply: ["f1f7"],
      },
      {
        name: "a knight that took a rook",
        fen: "r3bNk1/p5pq/2p1p2p/1p1nPp2/2pP1R2/2P2RQP/P1P2PP1/6K1 b - - 0 23",
        played: "d5f4",
        best: "h7g6",
        reply: ["g3f4"],
      },
      {
        name: "a pawn that took a pawn in passing",
        fen: "4k3/2p5/8/3pP3/8/8/8/4K3 w - d6 0 2",
        played: "e5d6",
        best: "e1e2",
        reply: ["c7d6"],
      },
    ],
  );
});

describe("5. the move left a piece unprotected", () => {
  says([
    {
      name: "the rook stops defending the knight on d4",
      fen: "6k1/5ppp/1b6/8/3N4/8/6PP/3R2K1 w - - 0 1",
      played: "d1a1",
      best: "g1f1",
      reply: ["b6d4"],
      key: "leftUnprotected",
      text: "This move left your knight on d4 unprotected. Bxd4+ wins it.",
    },
    {
      name: "the pawn stops defending the knight on d4",
      fen: "6k1/5ppp/1b6/8/3N4/2P5/6PP/6K1 w - - 0 1",
      played: "c3c4",
      best: "g1f1",
      reply: ["b6d4"],
      key: "leftUnprotected",
      text: "This move left your knight on d4 unprotected. Bxd4+ wins it.",
    },
    {
      name: "the pawn opens the bishop's diagonal to the rook on b2",
      fen: "6k1/5pbp/6p1/8/3P4/8/1R3PPP/6K1 w - - 0 1",
      played: "d4d5",
      best: "b2d2",
      reply: ["g7b2"],
      after: cp(500),
      key: "exposed",
      text: "This move exposed your rook on b2: it can now be taken for free. Bxb2 wins it.",
    },
  ]);

  neverSays(
    ["leftUnprotected", "exposed"],
    [
      {
        name: "another defender (the pawn on e3) still covers d4",
        fen: "6k1/5ppp/1b6/8/3N4/4P3/6PP/3R2K1 w - - 0 1",
        played: "d1a1",
        best: "g1f1",
        reply: ["g8f8"],
      },
      {
        name: "the opened diagonal reaches a bishop the king defends: Bxb2+ Kxb2",
        fen: "6k1/5pbp/6p1/8/3P4/8/1B3PPP/2K5 w - - 0 1",
        played: "d4d5",
        best: "b2c3",
        reply: ["g7b2", "c1b2"],
      },
      {
        name: "already attacked before the move: that piece just hangs",
        fen: "rnbqkb1r/pppppppp/5n2/4P3/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2",
        played: "h7h6",
        best: "f6d5",
        reply: ["e5f6", "e7f6"],
      },
      {
        name: "the engine's line does not take it",
        fen: "6k1/5ppp/1b6/8/3N4/8/6PP/3R2K1 w - - 0 1",
        played: "d1a1",
        best: "g1f1",
        reply: ["g8f8"],
      },
    ],
  );
});

describe("6. an opponent's piece was free", () => {
  says([
    {
      name: "the knight on e5 had no defender",
      fen: "4k3/8/8/4n3/8/8/8/4R1K1 w - - 0 1",
      played: "g1g2",
      best: "e1e5",
      before: cp(500),
      after: cp(0),
      reply: ["e5c4"],
      key: "freePiece",
      text: "Black's knight on e5 was free: Rxe5+ takes it.",
    },
    {
      name: "en passant takes a pawn nothing can win back",
      fen: "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1",
      played: "e1e2",
      best: "e5d6",
      before: cp(300),
      after: cp(0),
      reply: ["e8d7"],
      key: "freePiece",
      text: "Black's pawn on d5 was free: exd6 takes it.",
    },
    {
      name: "the queen on h4 could be taken by the knight",
      fen: "rnb1kbnr/pppp1ppp/8/4p3/4P2q/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
      played: "d2d3",
      best: "f3h4",
      before: cp(900),
      after: cp(0),
      reply: ["h4f2"],
      key: "freePiece",
      text: "Black's queen on h4 was free: Nxh4 takes it.",
    },
    {
      name: "its only defender is pinned to the king",
      fen: "8/8/k2p3R/4n3/8/8/8/4R1K1 w - - 0 1",
      played: "g1g2",
      best: "e1e5",
      before: cp(800),
      after: cp(-500),
      reply: ["e5c4"],
      key: "freePiece",
      text: "Black's knight on e5 was free: Rxe5 takes it.",
    },
    {
      name: "the king next to it may not take back on a square the bishop covers",
      fen: "8/8/3k4/4n3/8/8/1B6/4R1K1 w - - 0 1",
      played: "g1g2",
      best: "e1e5",
      before: cp(800),
      after: cp(-500),
      reply: ["e5c4"],
      key: "freePiece",
      text: "Black's knight on e5 was free: Rxe5 takes it.",
    },
  ]);

  neverSays(
    ["freePiece"],
    [
      {
        name: "the best move was castling: the king goes onto its own rook in the notation, nothing is taken",
        fen: "r1bqk2r/ppppnppp/2n5/2b1p3/2B1P3/P1N2N2/1PPP1PPP/R1BQK2R b KQkq - 4 5",
        played: "a7a6",
        best: "e8g8",
        reply: ["f3g5"],
      },
      {
        name: "castling on the queen's side, written as king takes rook",
        fen: "rn1qk1nr/pp2b1pp/2p2p2/3p1b2/2B1p2B/2N5/PPP1QPPP/R3K1NR w KQkq - 0 9",
        played: "a1d1",
        best: "e1a1",
        reply: ["b8d7"],
      },
      {
        name: "defended: Bxe5 dxe5",
        fen: "4k3/8/3p4/4n3/8/2B5/8/6K1 w - - 0 1",
        played: "g1g2",
        best: "c3e5",
        reply: ["e5c4"],
      },
      {
        name: "the king takes back (nothing covers e5)",
        fen: "8/8/3k4/4n3/8/8/8/4R1K1 w - - 0 1",
        played: "g1g2",
        best: "e1e5",
        reply: ["e5c4"],
      },
      {
        name: "taken all the same, with the other piece",
        fen: "4k3/8/8/4n3/8/2B5/8/4R1K1 w - - 0 1",
        played: "c3e5",
        best: "e1e5",
        before: cp(800),
        after: cp(-700),
        reply: ["e8d7"],
      },
      {
        name: "the best move takes nothing",
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        played: "a2a3",
        best: "e2e4",
        before: cp(30),
        after: cp(20),
        reply: ["e7e5"],
      },
    ],
  );
});

describe("7. the reply makes a winning pattern", () => {
  says([
    {
      name: "Ke8 walks into Nc7+, a fork of the king and the rook",
      fen: "r7/5k2/8/1N6/8/8/8/4K3 b - - 0 1",
      played: "f7e8",
      best: "f7e7",
      reply: ["b5c7", "e8d7", "c7a8", "d7c8"],
      after: cp(500),
      key: "fork",
      text: "Nc7+ attacks your king and rook on a8 at once (a fork).",
    },
    {
      name: "out of check into a fork: Ke8 walks into Nc7+ (no 'before' to compare: no pass in check)",
      fen: "r7/5k2/8/1N6/8/8/8/4KR2 b - - 0 1",
      played: "f7e8",
      best: "f7g7",
      reply: ["b5c7", "e8d7", "c7a8", "d7c8"],
      after: cp(800),
      key: "fork",
      text: "Nc7+ attacks your king and rook on a8 at once (a fork).",
    },
    {
      name: "Nf6 lets e5 fork both knights",
      fen: "4k1n1/8/3n4/8/4P3/8/8/4K3 b - - 0 1",
      played: "g8f6",
      best: "e8e7",
      reply: ["e4e5", "f6d5", "e5d6", "e8d7"],
      key: "fork",
      text: "e5 attacks your knight on d6 and knight on f6 at once (a fork).",
    },
    {
      name: "Kd4 lines the king up with the rook: Bb2+ skewers them",
      fen: "8/6r1/8/8/2k5/8/8/2B4K b - - 0 1",
      played: "c4d4",
      best: "c4b4",
      reply: ["c1b2", "d4d3", "b2g7", "d3e4"],
      after: cp(500),
      key: "skewer",
      text: "Bb2+ attacks your king and wins your rook on g7 behind it (a skewer).",
    },
    {
      name: "Kb4 steps in front of the rook: Ra4+ skewers them along the rank",
      fen: "8/8/8/8/7r/1Pk5/8/R5K1 b - - 0 1",
      played: "c3b4",
      best: "c3d4",
      reply: ["a1a4", "b4c5", "a4h4", "c5d5"],
      after: cp(500),
      key: "skewer",
      text: "Ra4+ attacks your king and wins your rook on h4 behind it (a skewer).",
    },
    {
      name: "Qe5 steps onto the long diagonal in front of the rook: Bb2 skewers queen and rook",
      fen: "k6r/4q3/8/8/8/8/2K5/2B5 b - - 0 1",
      played: "e7e5",
      best: "e7e2",
      reply: ["c1b2", "e5g5", "b2h8", "a8b7"],
      after: cp(500),
      key: "skewer",
      text: "Bb2 attacks your queen on e5 and wins your rook on h8 behind it (a skewer).",
    },
    {
      name: "Qd7 steps onto the rook's file: Ne6+ uncovers it",
      fen: "8/1q4k1/8/8/3N4/8/8/3R2K1 b - - 0 1",
      played: "b7d7",
      best: "b7b6",
      reply: ["d4e6", "g7f6", "d1d7", "f6e6"],
      after: cp(600),
      key: "discovered",
      text: "Ne6+ uncovers an attack on your queen on d7 (a discovered attack).",
    },
    {
      name: "Qg7 steps onto the bishop's diagonal: Nc6+ uncovers it",
      fen: "1k4q1/8/8/8/3N4/8/1B6/2K5 b - - 0 1",
      played: "g8g7",
      best: "g8g4",
      reply: ["d4c6", "b8c7", "b2g7", "c7c6"],
      after: cp(600),
      key: "discovered",
      text: "Nc6+ uncovers an attack on your queen on g7 (a discovered attack).",
    },
    {
      name: "Ke8 lets Nc5+ uncover a check from the rook and hit the queen",
      fen: "5k2/3q4/8/8/4N3/8/8/4R1K1 b - - 0 1",
      played: "f8e8",
      best: "f8g8",
      reply: ["e4c5", "e8f8", "c5d7", "f8e7"],
      after: cp(900),
      key: "discoveredCheck",
      text: "Nc5+ uncovers a check from the rook on e1 and attacks your queen on d7 (a discovered attack).",
    },
    {
      name: "Ke8 lets Bb5 pin the queen (taking the bishop loses the queen to axb5)",
      fen: "5k2/3q4/8/8/P7/8/8/4KB2 b - - 0 1",
      played: "f8e8",
      best: "f8g7",
      reply: ["f1b5", "d7b5", "a4b5", "e8d7"],
      after: cp(600),
      key: "pin",
      text: "Bb5 pins your queen on d7 to your king.",
    },
    {
      name: "Ke8 lets Re1 pin the queen (taking the rook loses the queen to Kxe1)",
      fen: "3k4/8/4q3/8/8/8/8/R4K2 b - - 0 1",
      played: "d8e8",
      best: "d8c7",
      reply: ["a1e1", "e6e1", "f1e1", "e8d7"],
      after: cp(400),
      key: "pin",
      text: "Re1 pins your queen on e6 to your king.",
    },
    {
      name: "Ke8 lets Bb5 pin the knight the rook on c1 attacks",
      fen: "5k2/p7/2n5/8/8/8/8/2R1KB2 b - - 0 1",
      played: "f8e8",
      best: "f8e7",
      reply: ["f1b5", "a7a5", "c1c6", "e8d7"],
      key: "pin",
      text: "Bb5 pins your knight on c6 to your king.",
    },
    {
      name: "the king leaves the knight on h8, and Ra8 traps it",
      fen: "7n/6k1/4P3/7P/8/8/8/R5K1 b - - 0 1",
      played: "g7f6",
      best: "g7h7",
      reply: ["a1a8", "h8f7", "e6f7", "f6f7"],
      key: "trapped",
      text: "Ra8 traps your knight on h8.",
    },
    {
      name: "the king leaves the knight on a8, and Rh8 traps it",
      fen: "n7/1k6/3P4/P7/8/8/8/6KR b - - 0 1",
      played: "b7c6",
      best: "b7c8",
      reply: ["h1h8", "a8b6", "a5b6", "c6b6"],
      key: "trapped",
      text: "Rh8 traps your knight on a8.",
    },
  ]);

  neverSays(
    ["fork", "skewer", "discovered", "discoveredCheck", "pin", "trapped"],
    [
      {
        name: "the engine's reply is not the fork",
        fen: "4k1n1/8/3n4/8/4P3/8/8/4K3 b - - 0 1",
        played: "g8f6",
        best: "e8e7",
        reply: ["e1d2", "e8e7"],
      },
      {
        name: "a knight attacking two pawns is no fork",
        fen: "4k3/p1p5/8/8/3N4/8/8/4K3 b - - 0 1",
        played: "e8d8",
        best: "c7c6",
        reply: ["d4b5", "d8d7", "b5a7", "d7c7"],
      },
      {
        name: "a harmless pin wins nothing",
        fen: "5k2/8/2n5/8/8/8/8/4KB2 b - - 0 1",
        played: "f8e8",
        best: "f8g7",
        reply: ["f1b5", "e8d7"],
      },
      {
        name: "a pawn behind the king is not worth a skewer",
        fen: "8/6p1/8/8/2k5/8/8/2B4K b - - 0 1",
        played: "c4d4",
        best: "c4b4",
        reply: ["c1b2", "d4d3", "b2g7", "d3e4"],
      },
    ],
  );
});

describe("8. a threat was already there", () => {
  says([
    {
      name: "Nc7+ was threatened before h6",
      fen: "r3k3/7p/8/1N6/8/8/8/4K3 b - - 0 1",
      played: "h7h6",
      best: "a8a7",
      reply: ["b5c7", "e8d7", "c7a8", "d7c8"],
      after: cp(500),
      key: "missedThreat",
      text: "You missed the threat Nc7+: it attacks your king and rook on a8 at once.",
    },
    {
      name: "Nc6 was threatened before Kb8, and comes with check",
      fen: "k6q/8/8/8/3N4/8/1B6/2K5 b - - 0 1",
      played: "a8b8",
      best: "h8h7",
      reply: ["d4c6", "b8c7", "b2h8", "c7c6"],
      after: cp(600),
      key: "missedThreat",
      text: "You missed the threat Nc6+: it uncovers an attack on your queen on h8.",
    },
    {
      name: "Bb2+ (a skewer) was threatened before h6",
      fen: "8/6rp/8/8/3k4/8/8/2B4K b - - 0 1",
      played: "h7h6",
      best: "d4e4",
      reply: ["c1b2", "d4d3", "b2g7", "d3e4"],
      after: cp(500),
      key: "missedThreat",
      text: "You missed the threat Bb2+: it attacks your king and wins your rook on g7 behind it.",
    },
    {
      name: "Bb5 (a pin of the queen) was threatened before h6",
      fen: "4k3/3q3p/8/8/P7/8/8/4KB2 b - - 0 1",
      played: "h7h6",
      best: "e8f7",
      reply: ["f1b5", "d7b5", "a4b5", "e8d7"],
      after: cp(600),
      key: "missedThreat",
      text: "You missed the threat Bb5: it pins your queen on d7 to your king.",
    },
    {
      name: "Rb8 (trapping the knight) was threatened before h6",
      fen: "n7/7p/2kP4/P7/8/8/8/1R4K1 b - - 0 1",
      played: "h7h6",
      best: "c6b7",
      reply: ["b1b8", "a8b6", "a5b6", "c6b6"],
      key: "missedThreat",
      text: "You missed the threat Rb8: it traps your knight on a8.",
    },
    {
      name: "Nc5+ (a discovered check hitting the queen) was threatened before h6",
      fen: "4k3/3q3p/8/8/4N3/8/8/4R1K1 b - - 0 1",
      played: "h7h6",
      best: "e8f8",
      reply: ["e4c5", "e8f8", "c5d7", "f8e7"],
      after: cp(900),
      key: "missedThreat",
      text: "You missed the threat Nc5+: it uncovers a check from the rook on e1 and attacks your queen on d7.",
    },
    {
      name: "e5 was threatened before h6",
      fen: "4k3/7p/3n1n2/8/4P3/8/8/4K3 b - - 0 1",
      played: "h7h6",
      best: "e8e7",
      reply: ["e4e5", "f6d5", "e5d6", "e8d7"],
      key: "missedThreat",
      text: "You missed the threat e5: it attacks your knight on d6 and knight on f6 at once.",
    },
  ]);

  neverSays(
    ["missedThreat"],
    [
      {
        name: "the threat was parried (the rook left a8)",
        fen: "r3k3/7p/8/1N6/8/8/8/4K3 b - - 0 1",
        played: "a8a7",
        best: "e8f7",
        reply: ["b5c7", "e8d7"],
      },
      {
        name: "a new fork is not a missed threat",
        fen: "r7/5k2/8/1N6/8/8/8/4K3 b - - 0 1",
        played: "f7e8",
        best: "f7e7",
        reply: ["b5c7", "e8d7", "c7a8", "d7c8"],
      },
      {
        name: "the threat was there, but the engine's line does not use it",
        fen: "r3k3/7p/8/1N6/8/8/8/4K3 b - - 0 1",
        played: "h7h6",
        best: "a8a7",
        reply: ["e1d2", "e8e7"],
      },
    ],
  );
});

describe("9. the back rank", () => {
  says([
    {
      name: "Bxd4: Rxd4 would allow Re1#",
      fen: "4r1k1/5ppp/1b6/8/3N4/8/P4PPP/3R2K1 w - - 0 1",
      played: "a2a3",
      best: "h2h3",
      reply: ["b6d4", "h2h3", "d4b6", "d1d7"],
      key: "backRank",
      text: "Your king has no escape square; a check on rank 1 would be mate.",
    },
    {
      name: "Nxd3: Rxd3 would allow Re1#",
      fen: "4r1k1/5ppp/8/2n5/8/3B4/P4PPP/3R2K1 w - - 0 1",
      played: "a2a3",
      best: "h2h3",
      reply: ["c5d3", "h2h3", "d3b2", "d1d7"],
      key: "backRank",
      text: "Your king has no escape square; a check on rank 1 would be mate.",
    },
    {
      name: "Nxd3 with the king in the corner: Rxd3 would allow Re1#",
      fen: "4r2k/6pp/8/2n5/8/3B4/P5PP/3R3K w - - 0 1",
      played: "a2a3",
      best: "h2h3",
      reply: ["c5d3", "h2h3", "d3b2", "d1d7"],
      key: "backRank",
      text: "Your king has no escape square; a check on rank 1 would be mate.",
    },
  ]);

  neverSays(
    ["backRank"],
    [
      {
        name: "with room for the king (h3), taking back is safe (even when the line does not)",
        fen: "4r1k1/5ppp/1b6/8/3N4/7P/P4PP1/3R2K1 w - - 0 1",
        played: "a2a3",
        best: "d4f5",
        reply: ["b6d4", "g2g3", "d4b6", "d1d7"],
      },
      {
        name: "a second defender (the pawn on e3) takes back instead",
        fen: "4r1k1/5ppp/1b6/8/3N4/4P3/P4PPP/3R2K1 w - - 0 1",
        played: "a2a3",
        best: "h2h3",
        reply: ["b6d4", "e3d4"],
      },
      {
        name: "the reply takes nothing",
        fen: "4r1k1/5ppp/1b6/8/3N4/8/P4PPP/3R2K1 w - - 0 1",
        played: "a2a3",
        best: "h2h3",
        reply: ["g8f8", "h2h3"],
      },
    ],
  );
});

describe("11. a winning pattern was missed", () => {
  says([
    {
      name: "Nc7+ would have forked king and rook",
      fen: "r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1",
      played: "e1e2",
      best: "b5c7",
      bestLine: ["b5c7", "e8d7", "c7a8", "d7c8"],
      before: cp(500),
      after: cp(0),
      reply: ["e8d7"],
      key: "missedTactic",
      text: "Nc7+ would have attacked Black's king and rook on a8 at once (a fork).",
    },
    {
      name: "Bb2+ would have skewered king and rook",
      fen: "8/6r1/8/8/3k4/8/8/2B4K w - - 0 1",
      played: "h1h2",
      best: "c1b2",
      bestLine: ["c1b2", "d4d3", "b2g7", "d3e4"],
      before: cp(500),
      after: cp(0),
      reply: ["d4e4"],
      key: "missedTactic",
      text: "Bb2+ would have won Black's rook on g7 behind the king (a skewer).",
    },
    {
      name: "Nc6+ would have uncovered the bishop's attack on the queen",
      fen: "1k6/6q1/8/8/3N4/8/1B6/2K5 w - - 0 1",
      played: "c1d2",
      best: "d4c6",
      bestLine: ["d4c6", "b8c7", "b2g7", "c7c6"],
      before: cp(600),
      after: cp(0),
      reply: ["g7g8"],
      key: "missedTactic",
      text: "Nc6+ would have uncovered an attack on Black's queen on g7 (a discovered attack).",
    },
    {
      name: "Nc5+ would have uncovered the rook's check and hit the queen",
      fen: "4k3/3q4/8/8/4N3/8/8/4R1K1 w - - 0 1",
      played: "g1h1",
      best: "e4c5",
      bestLine: ["e4c5", "e8f8", "c5d7", "f8e7"],
      before: cp(900),
      after: cp(0),
      reply: ["d7d5"],
      key: "missedTactic",
      text: "Nc5+ would have uncovered a check from your rook on e1 and attacked Black's queen on d7 (a discovered attack).",
    },
    {
      name: "Rb8 would have trapped the knight",
      fen: "n7/7p/2kP4/P7/8/8/8/1R4K1 w - - 0 1",
      played: "g1h1",
      best: "b1b8",
      bestLine: ["b1b8", "a8b6", "a5b6", "c6b6"],
      before: cp(300),
      after: cp(0),
      reply: ["c6c5"],
      key: "missedTactic",
      text: "Rb8 would have trapped Black's knight on a8.",
    },
    {
      name: "Bb5 would have pinned the queen",
      fen: "4k3/3q4/8/8/P7/8/8/4KB2 w - - 0 1",
      played: "e1e2",
      best: "f1b5",
      bestLine: ["f1b5", "d7b5", "a4b5", "e8d7"],
      before: cp(600),
      after: cp(0),
      reply: ["d7d6"],
      key: "missedTactic",
      text: "Bb5 would have pinned Black's queen on d7 to the king.",
    },
  ]);

  neverSays(
    ["missedTactic"],
    [
      {
        name: "the fork's line wins nothing",
        fen: "r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1",
        played: "e1e2",
        best: "b5c7",
        bestLine: ["b5c7", "e8d7"],
        reply: ["e8d7"],
      },
      {
        name: "the best move is a quiet one",
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        played: "a2a3",
        best: "e2e4",
        before: cp(30),
        after: cp(20),
        reply: ["e7e5"],
      },
      {
        name: "the fork was played",
        fen: "r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1",
        played: "b5c7",
        best: "b5c7",
        bestLine: ["b5c7", "e8d7", "c7a8", "d7c8"],
        reply: ["e8d7"],
      },
    ],
  );
});

describe("2b. stalemate", () => {
  says([
    {
      name: "the queen takes the last square away: the king is not in check and cannot move",
      fen: "7k/8/8/8/8/6Q1/8/K7 w - - 0 1",
      played: "g3g6",
      best: "g3g5",
      before: cp(900),
      after: "draw",
      key: "stalemate",
      text: "Qg6 is stalemate: Black has no legal move, so the game is a draw.",
    },
  ]);
});

const NO_LATER: CoachKey[] = ["losesLater", "missedWin"];
/** 1.e4 f6 2.d4 e5 3.dxe5, Black to move: taking back loses the rook to Qh5+ (Black's queen gets the pawn on e4). */
const DAMIANO = "rnbqkbnr/pppp2pp/5p2/4P3/4P3/8/PPP2PPP/RNBQKBNR b KQkq - 0 3";
const ROOK_FALLS = ["d1h5", "g7g6", "h5e5", "d8e7", "e5h8", "e7e4", "e1d1"];
/** White's knight takes on e5; when the pawn takes back, the bishop on e2 takes the knight that just went to h5. */
const PAWN_FALLS = {
  fen: "rnbqk2r/ppp1bpp1/3p1n1p/4p3/4P3/3P1N1P/PPPQBPP1/RNB1K2R b KQkq - 3 8",
  played: "f6h5",
  best: "e8g8",
  reply: ["f3e5", "d6e5", "e2h5"],
  before: cp(0),
};
/** The pawn on a5 runs, and White's king cannot catch it whatever White does. */
const PAWN_RUNS = "6k1/4Kp1p/4p1p1/p7/1r6/6PP/8/8 w - - 2 34";

describe("10. material goes a few moves later", () => {
  says([
    {
      name: "3...fxe5: a check, then a check that also attacks the rook",
      fen: DAMIANO,
      played: "f6e5",
      best: "b8c6",
      bestLine: ["b8c6", "e5f6", "g8f6"],
      reply: ROOK_FALLS,
      key: "losesLater",
      text: "White can now win your rook on h8 for a pawn: 4. Qh5+ g6 5. Qxe5+ Qe7 6. Qxh8 Qxe4+.",
    },
    {
      name: "the bishop is caught by the pawns, for a pawn (moves after the last capture are left out)",
      fen: "rnbq1b1r/pppp1kpp/8/8/4np2/5N2/PPPP2PP/RNBQ1RK1 b - - 1 6",
      played: "f8c5",
      best: "d7d5",
      reply: ["d2d4", "c5b6", "c2c4", "h8f8", "c4c5", "f7g8", "c5b6", "a7b6"],
      key: "losesLater",
      text: "White can now win a bishop for a pawn: 7. d4 Bb6 8. c4 Rf8 9. c5 Kg8 10. cxb6 axb6.",
    },
    {
      name: "at once: the queen takes a knight, and the bishop on f3 takes the queen",
      fen: "8/p1k1q3/2np4/1Q6/8/5bP1/PP1BN2P/2R1KBR1 w - - 3 33",
      played: "b5c6",
      best: "b5a5",
      bestLine: ["b5a5", "c7b8"],
      reply: ["f3c6"],
      after: cp(900),
      key: "losesLater",
      text: "Black can now win your queen on c6 for a knight: 33... Bxc6.",
    },
    {
      name: "a pawn hangs as well: the queen is what matters",
      fen: "1qb2rk1/r1p3p1/p2p3p/3Ppp2/2P2n2/P3NQ1P/1PB2PPK/R4R2 w - - 2 22",
      played: "f3f4",
      best: "b2b4",
      reply: ["e5f4", "e3d1", "f4f3", "g2f3", "g7g5", "h2g1"],
      after: cp(793),
      key: "losesLater",
      text: "Black can now win your queen on f4 for a knight: 22... exf4.",
    },
    {
      name: "the queen goes for a bishop: more than the pawn that was free",
      fen: "rnbqk2r/p1p1bppp/3pQ3/1p2p1N1/4P1P1/7P/PPPP1P2/RNB2RK1 w kq - 0 12",
      played: "e6c8",
      best: "e6f7",
      bestLine: ["e6f7", "e8d7", "d2d4", "e5d4", "e4e5", "h8f8", "f7g7", "d7c6"],
      reply: ["d8c8", "g5f7", "e8f7", "b1c3", "b8a6", "g1g2", "h7h5", "c3d1"],
      before: cp(185),
      after: cp(916),
      key: "losesLater",
      text: "Black can now win your queen on c8 for a bishop: 12... Qxc8.",
    },
    {
      name: "the queen goes for a rook, and the best line never comes to rest",
      fen: "r1b2r1k/p1p2pp1/7p/2p1q3/5Pn1/B1P5/P1PN2PP/R2QR1K1 b - - 2 18",
      played: "e5e1",
      best: "e5f4",
      bestLine: ["e5f4", "d2f3", "c8b7", "d1d2", "f4d6", "a1d1", "f8d8", "d2d6"],
      reply: ["d1e1", "c8b7", "e1h4", "f8d8", "d2f3", "g4e3", "a3c5", "b7f3"],
      before: cp(138),
      after: cp(607),
      key: "losesLater",
      text: "White can now win your queen on e1 for a rook: 19. Qxe1.",
    },
    {
      name: "the bishop is taken after a check: more than the pawn that was free",
      fen: "rn1qkbnr/pp1bp1pp/2p2p2/3P2B1/8/2N1p3/PPP2PPP/R2QKBNR w KQkq - 0 8",
      played: "f1b5",
      best: "g5e3",
      bestLine: ["g5e3", "e7e5", "d5e6", "d7e6", "d1e2", "b8d7", "e1c1", "f8b4"],
      reply: ["e3f2", "e1f2", "c6b5", "g5f4", "b5b4", "c3e4", "d7f5", "d1e2"],
      before: cp(184),
      after: cp(757),
      key: "losesLater",
      text: "Black can now win your bishop on b5: 8... exf2+ 9. Kxf2 cxb5.",
    },
    {
      name: "the queen is taken after a check: more than the pawn that was free",
      fen: "rnb1k2r/1p1p1p1p/p1N4n/2b5/4P1q1/PN1PBPPP/1PP5/R2QK2R b KQkq - 0 14",
      played: "e8g8",
      best: "g4g3",
      bestLine: ["g4g3", "e1f1", "c5e3", "d1e2", "d7c6", "e2e3", "h8g8", "f1e2"],
      reply: ["c6e7", "g8h8", "f3g4", "h6g8", "e7f5", "c5e3", "f5h4", "h8g7"],
      before: cp(794),
      after: cp(976),
      key: "losesLater",
      text: "White can now win your queen on g4 for a bishop: 15. Ne7+ Kh8 16. fxg4 Ng8 17. Nf5 Bxe3.",
    },
    {
      name: "the queen goes for a rook: more than the bishop that was there to take",
      fen: "r1b1kbnr/ppp1pp1p/2n5/8/3q2BN/2P3P1/P2B1P1P/1R1Q1RK1 b kq - 0 15",
      played: "d4b6",
      best: "d4g4",
      bestLine: ["d4g4", "d1g4", "c8g4", "b1b7", "e7e5", "b7c7"],
      reply: ["g4c8", "a8c8", "b1b6", "a7b6", "c3c4", "c8d8"],
      before: cp(895),
      after: cp(454),
      key: "losesLater",
      text: "White can now win your queen on b6 for a rook: 16. Bxc8 Rxc8 17. Rxb6 axb6.",
    },
    {
      name: "both bishops for a rook",
      fen: "r4rk1/2N1ppbp/p2p1np1/2pb4/8/3BP3/1B3PPP/R1R3K1 b - - 1 21",
      played: "a8b8",
      best: "a8a7",
      bestLine: ["a8a7", "b2f6", "a7c7", "f6g7", "g8g7", "h2h3", "d5e6", "d3a6"],
      reply: ["b2f6", "g7f6", "c7d5", "f6a1", "d5e7", "g8g7", "c1a1", "b8b3"],
      key: "losesLater",
      text: "White can now win both of your bishops for a rook: 22. Bxf6 Bxf6 23. Nxd5 Bxa1 24. Nxe7+ Kg7 25. Rxa1.",
    },
    {
      name: "a pawn runs to the last rank",
      fen: PAWN_RUNS,
      played: "e7f6",
      best: "e7d6",
      reply: ["a5a4", "f6e7", "a4a3", "e7d6", "a3a2", "d6d7", "a2a1q"],
      before: cp(-1083),
      after: cp(1568),
      key: "losesLater",
      text: "Black can now get a new queen: 34... a4 35. Ke7 a3 36. Kd6 a2 37. Kd7 a1=Q.",
    },
    {
      name: "two pawns",
      fen: "rn2kbnB/p4p2/2p1p1p1/3pN2p/1pPP4/8/PP2BPPP/RN1QK2R b KQq - 0 11",
      played: "c6c5",
      best: "g8e7",
      reply: ["c4d5", "f8d6", "e2b5", "e8e7", "d4c5", "d6e5", "h8e5"],
      before: cp(-1267),
      after: cp(1681),
      key: "losesLater",
      text: "White can now win two of your pawns: 12. cxd5 Bd6 13. Bb5+ Ke7 14. dxc5 Bxe5 15. Bxe5.",
    },
    {
      ...PAWN_FALLS,
      name: "one pawn, soon, after a mistake of about a pawn",
      after: cp(120),
      key: "losesLater",
      text: "White can now win your pawn on e5: 9. Nxe5 dxe5 10. Bxh5.",
    },
  ]);

  neverSays(NO_LATER, [
    {
      name: "the line stops before the rook is taken: nothing is claimed",
      fen: DAMIANO,
      played: "f6e5",
      best: "b8c6",
      reply: ROOK_FALLS.slice(0, 4),
    },
    {
      name: "the best line loses as much",
      fen: PAWN_RUNS,
      played: "e7f6",
      best: "e7d6",
      bestLine: ["e7d6", "a5a4", "d6d7", "a4a3", "d7d6", "a3a2", "d6d7", "a2a1q"],
      reply: ["a5a4", "f6e7", "a4a3", "e7d6", "a3a2", "d6d7", "a2a1q"],
    },
    {
      name: "the game was lost already, and the score fell by two pawns: the line is not to be trusted",
      fen: PAWN_RUNS,
      played: "e7f6",
      best: "e7d6",
      reply: ["a5a4", "f6e7", "a4a3", "e7d6", "a3a2", "d6d7", "a2a1q"],
      before: cp(-1083),
      after: cp(1283),
    },
    {
      name: "no better line is known: it may lose the pawn as well",
      ...PAWN_FALLS,
      best: "a1a1",
      after: cp(120),
    },
    {
      name: "White gets a new queen and loses the old one: nobody can say Black gets one",
      fen: "7r/P3b1k1/8/8/8/6K1/8/3Q4 w - - 0 1",
      played: "g3g4",
      best: "g3g2",
      bestLine: ["g3g2", "g7f7"],
      reply: ["h8d8", "a7a8q", "d8d1"],
      before: cp(250),
      after: cp(-50),
    },
    {
      name: "the opponent gets a queen after the better move too: both sides race",
      fen: "8/P7/1K6/p1Pp2P1/8/8/3p2k1/8 b - - 0 40",
      played: "g2h1",
      best: "d2d1q",
      bestLine: ["d2d1q", "a7a8q", "d1b3", "b6c6", "d5d4", "c6c7", "g2g1", "a8e4"],
      reply: ["a7a8q", "d2d1q", "g5g6", "d1b1", "b6a7", "b1g6", "a8d5", "h1g1"],
      before: cp(-157),
      after: cp(527),
    },
    {
      name: "White wins the knight on h5, but by the score Black is no worse off than its pieces are now",
      fen: "r4rk1/pp3pb1/2np2p1/2p1p1qn/2P5/BPN1P1PQ/P2P1P2/R3K2R b KQ - 1 16",
      played: "e5e4",
      best: "f7f5",
      bestLine: ["f7f5", "e1c1", "e5e4", "c3d5", "c6e5", "d5f4", "e5d3", "f4d3"],
      reply: ["g3g4", "g7c3", "d2c3", "g8g7", "g4h5", "f8h8", "e1c1", "h8h5"],
      before: cp(591),
      after: cp(-330),
    },
    { ...PAWN_FALLS, name: "one pawn does not explain a blunder of four pawns", after: cp(400) },
    { ...PAWN_FALLS, name: "the score hardly fell: the line is not to be trusted", after: cp(60) },
    {
      ...PAWN_FALLS,
      name: "a pawn that is safe for three moves more",
      reply: ["a2a3", "a7a6", ...PAWN_FALLS.reply],
      after: cp(120),
    },
    {
      name: "a pawn that had moved on before it was taken (it is not where the reader looks for it)",
      fen: "4k3/4p3/8/8/8/8/7P/4R1K1 b - - 0 1",
      played: "e8d8",
      best: "e8f7",
      reply: ["h2h3", "e7e5", "e1e5"],
      after: cp(120),
    },
    {
      name: "a fair trade: a bishop for a knight",
      fen: "r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4",
      played: "b5c6",
      best: "b5a4",
      reply: ["d7c6", "d2d3", "f8d6"],
    },
  ]);
});

describe("12. the best move would have won material", () => {
  says([
    {
      name: "a free bishop was not the only way: the reply to Rc5 shows the rook on e8 falls",
      fen: "4r3/2pk1ppp/3b4/3p4/8/2Q5/3N3P/1RR3K1 w - - 2 24",
      played: "b1b7",
      best: "c3c6",
      bestLine: ["c3c6", "d7e7", "c1e1", "e7f6", "c6e8"],
      reply: ["d6e5"],
      before: cp(1254),
      after: cp(-936),
      key: "missedWin",
      text: "You could have won Black's rook on e8: 24. Qc6+ Ke7 25. Re1+ Kf6 26. Qxe8.",
    },
    {
      name: "the move loses a knight for a pawn, but it missed much more",
      fen: "r4r1k/3n1p2/p1pbp2p/3p4/1q1P3N/2NQP2P/1PP2P2/2KR2R1 w - - 0 20",
      played: "f2f4",
      best: "h4g6",
      bestLine: ["h4g6", "h8g7", "g6e5", "g7h8", "e5d7", "f8g8", "g1g8", "a8g8"],
      reply: ["d7f6", "h4g6", "f7g6", "g1g6", "a8a7", "g6h6", "a7h7", "h6h7"],
      before: cp(731),
      after: cp(32),
      key: "missedWin",
      text: "You could have won Black's knight on d7: 20. Ng6+ Kg7 21. Ne5+ Kh8 22. Nxd7.",
    },
    {
      name: "a rook for a bishop",
      fen: "r4rk1/ppp2pp1/2n2n1p/8/1bP1q1P1/1P2B2P/PQ2BP2/3RR1K1 b - - 1 20",
      played: "h6h5",
      best: "b4e1",
      bestLine: ["b4e1", "d1e1"],
      reply: ["g4g5"],
      before: cp(788),
      after: cp(-200),
      key: "missedWin",
      text: "You could have won a rook for a bishop: 20... Bxe1 21. Rxe1.",
    },
    {
      name: "a new queen",
      fen: "8/3P1k1p/6p1/5p2/8/6P1/5P1P/3K4 w - - 0 1",
      played: "d1d2",
      best: "d7d8q",
      bestLine: ["d7d8q", "f7g7"],
      reply: ["f7e7", "d2e3", "h7h6", "e3d4", "e7d7"],
      before: cp(910),
      after: cp(199),
      key: "missedWin",
      text: "You could have got a new queen: 1. d8=Q.",
    },
  ]);

  neverSays(NO_LATER, [
    {
      name: "the new queen is taken at once: it was only a pawn",
      fen: "2r5/3P4/4K3/8/8/8/k7/8 w - - 0 1",
      played: "e6e5",
      best: "d7d8q",
      bestLine: ["d7d8q", "c8d8"],
      reply: ["c8d8"],
    },
    {
      name: "the move played wins as much: either rook can be taken, and the knight is taken back",
      fen: "4k3/8/p5p1/1r3r2/3N4/8/8/4K3 w - - 0 1",
      played: "d4b5",
      best: "d4f5",
      bestLine: ["d4f5", "g6f5", "e1e2"],
      reply: ["a6b5", "e1e2"],
      before: cp(200),
      after: cp(0),
    },
    {
      name: "2...exd4 wins no pawn: White can take it back (and the engine's line gives it up)",
      fen: "rnbqkbnr/pp1ppppp/8/2p5/3PP3/8/PPP2PPP/RNBQKBNR b KQkq - 0 2",
      played: "b7b6",
      best: "c5d4",
      bestLine: ["c5d4", "g1f3", "b8c6", "f3d4", "g7g6", "b1c3", "f8g7", "c1e3"],
      reply: ["d4d5", "d7d6", "f2f4", "g8f6", "b1c3", "e7e6", "d5e6", "f7e6"],
      before: cp(-18),
      after: cp(134),
    },
    {
      name: "a pawn White can take back at once, though the engine's line plays another move first",
      fen: "rnbqkbnr/pppp1ppp/8/4p3/3PP3/8/PPP2PPP/RNBQKBNR b KQkq - 0 2",
      played: "f7f6",
      best: "e5d4",
      bestLine: ["e5d4", "g1f3", "f8b4", "c2c3", "d4c3", "b1c3", "b4c3", "b2c3"],
      reply: ["d4e5", "b8c6", "g1f3", "f6e5", "f1c4", "g8f6", "f3g5", "d7d5"],
      before: cp(4),
      after: cp(183),
    },
    {
      name: "the Queen's Gambit: Black takes a pawn on c4, and by the score has won nothing",
      fen: "rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq - 0 2",
      played: "c8g4",
      best: "e7e6",
      bestLine: ["e7e6", "b1c3", "g8f6", "c1g5", "d5c4", "e2e4", "h7h6", "g5h4"],
      reply: ["c4d5", "g8f6", "f2f3", "g4c8", "e2e4", "c7c6", "d5c6", "b8c6"],
      before: cp(-20),
      after: cp(207),
    },
    {
      name: "White wins the queen after Black got a new one: nobody can say White gets one",
      fen: "3q2k1/8/8/8/8/6K1/p7/3R4 w - - 0 1",
      played: "g3f3",
      best: "g3g4",
      bestLine: ["g3g4", "a2a1q", "d1d8", "g8f7"],
      reply: ["g8g7"],
      before: cp(150),
      after: cp(0),
    },
    {
      name: "a pawn race: both sides get a queen, whatever White plays",
      fen: "5k2/K1P5/8/4p1P1/2P5/7p/2p5/8 w - - 0 40",
      played: "g5g6",
      best: "c7c8q",
      bestLine: ["c7c8q", "f8e7", "c8c5", "e7e6", "c5d5", "e6f5", "d5d2", "c2c1r"],
      reply: ["c2c1q", "c7c8q", "f8g7", "c8d7", "g7g6", "d7e6", "g6g5", "e6e5"],
      before: cp(851),
      after: cp(2),
    },
  ]);
});

const ITALIAN = "r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4";

describe("13. the right to castle is gone", () => {
  says([
    {
      name: "Ke2 when castling was possible",
      fen: ITALIAN,
      played: "e1e2",
      best: "e1g1",
      reply: ["g8f6"],
      key: "noCastling",
      text: "After Ke2 you can no longer castle. O-O was better.",
    },
  ]);
  neverSays(
    ["noCastling"],
    [
      { name: "castling itself", fen: ITALIAN, played: "e1g1", best: "c2c3", reply: ["g8f6"] },
      {
        name: "one side is still open",
        fen: "r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1",
        played: "h1g1",
        best: "e2e4",
        reply: ["e7e5"],
      },
      {
        name: "the best move gives it up too",
        fen: "4k3/8/8/8/8/8/PPP5/R3K3 w Q - 0 1",
        played: "e1f2",
        best: "e1d2",
        reply: ["e8d7"],
      },
    ],
  );
});

describe("14. the better move, in words", () => {
  says([
    {
      name: "a3 instead of e4 (winning chances on lichess's curve: +0.30 is 53%, -0.20 is 48%)",
      fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      played: "a2a3",
      best: "e2e4",
      before: cp(30),
      after: cp(20),
      reply: ["e7e5"],
      key: "better",
      text: "e4 was better. The game is still about equal.",
    },
    {
      name: "castling",
      fen: ITALIAN,
      played: "a2a3",
      best: "e1g1",
      before: cp(100),
      after: cp(0),
      reply: ["g8f6"],
      key: "better",
      text: "O-O was better: it brings your king to safety. You were a little better, and now it is about equal.",
    },
    {
      name: "a knight that was still at home",
      fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
      played: "h2h4",
      best: "b1c3",
      before: cp(0),
      after: cp(100),
      reply: ["g8f6"],
      key: "better",
      text: "Nc3 was better: it brings your knight into the game. The game was about equal, and now you are a little worse.",
    },
    {
      name: "a pawn that attacks a piece",
      fen: "rnbqkb1r/pppppppp/5n2/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 1 2",
      played: "h2h4",
      best: "e4e5",
      before: cp(250),
      after: cp(250),
      reply: ["e7e5"],
      key: "better",
      text: "e5 was better: it attacks the knight on f6. You were clearly better, and now you are clearly worse.",
    },
    {
      name: "both moves bring the bishop out: that is no reason",
      fen: "r1bqk2r/pppp1ppp/5n2/2b1n3/2P1P3/2N5/PP3PPP/R1BQKBNR w KQkq - 1 6",
      played: "c1g5",
      best: "f1e2",
      before: cp(0),
      after: cp(200),
      reply: ["h7h6"],
      key: "better",
      text: "Be2 was better. The game was about equal, and now you are clearly worse.",
    },
    {
      name: "both moves castle",
      fen: "r3k2r/2b1n3/2pq3p/p2p1pp1/P2P1P2/3BP1BP/5QP1/R1R3K1 b kq - 1 26",
      played: "e8c8",
      best: "e8g8",
      before: cp(0),
      after: cp(100),
      reply: ["a1b1"],
      key: "better",
      text: "O-O was better. The game was about equal, and now you are a little worse.",
    },
    {
      name: "both queen moves attack the knight on e5",
      fen: "r1bqkb1r/pp1p1ppp/5n2/n2PN3/8/5Q2/PPP2PPP/RNB1KB1R b KQkq - 0 7",
      played: "d8c7",
      best: "d8e7",
      before: cp(0),
      after: cp(100),
      reply: ["f1b5"],
      key: "better",
      text: "Qe7 was better. The game was about equal, and now you are a little worse.",
    },
    {
      name: "a swap of queens",
      fen: "3qk3/8/8/8/8/8/8/3QK3 w - - 0 1",
      played: "e1e2",
      best: "d1d8",
      bestLine: ["d1d8", "e8d8"],
      before: cp(0),
      after: cp(500),
      reply: ["d8a5"],
      key: "better",
      text: "Qxd8+ was better: it swaps queens. The game was about equal, and now you are losing.",
    },
    {
      name: "far ahead, the chances stay at 100%",
      fen: "4k3/8/8/8/8/8/8/QQ2K3 w - - 0 1",
      played: "e1e2",
      best: "a1a8",
      before: cp(2000),
      after: cp(-1500),
      reply: ["e8e7"],
      key: "betterEval",
      text: "Qa8+ was better, but you are still winning.",
    },
    {
      name: "a mate made longer: mate in 2 became mate in 5 (counted from before the move)",
      fen: "k7/8/8/8/1r6/r7/8/7K b - - 0 1",
      played: "a3a6",
      best: "b4b2",
      bestLine: ["b4b2", "h1g1", "a3a1"],
      before: mate(2),
      after: mate(-4),
      reply: ["h1g1"],
      key: "betterEval",
      text: "Rb2 was better, but you are still winning.",
    },
  ]);

  it.each([
    {
      name: "g5 attacks nothing: the pawn is pinned to its king",
      fen: "r3nrk1/p2b2pq/2p1p2p/1p2Pp2/2pP1R1N/2P2RQ1/P1P2PPP/6K1 b - - 1 20",
      played: "e8c7",
      best: "g7g5",
      before: cp(819),
      after: cp(-649),
      reply: ["h4g6"],
      text: "g5 was better. You are still winning, but by less.",
    },
    {
      name: "the king may not take a knight that is defended",
      fen: "r2kr3/p2b3p/2p5/8/3Nn1p1/7n/PPP2P1P/4RQK1 w - - 8 24",
      played: "g1h1",
      best: "g1g2",
      before: cp(-273),
      after: cp(424),
      reply: ["a8c8", "h1g2"],
      text: "Kg2 was better. You were clearly worse, and now you are losing.",
    },
    {
      name: "a check that attacks a bishop as well",
      fen: "r7/p3k2p/2b5/2p5/6p1/6Qn/PPP4P/5K2 w - - 1 31",
      played: "g3g4",
      best: "g3c7",
      before: cp(88),
      after: cp(3),
      reply: ["a8f8", "f1e1", "h3f4"],
      text: "Qc7+ was better: it attacks the bishop on c6. You were a little better, and now it is about equal.",
    },
    {
      name: "bishop takes bishop, and White cannot take back: no swap",
      fen: "3r1rk1/pp3ppp/1q2pb2/8/P1BB4/1P4QP/5PP1/3R1RK1 b - - 0 18",
      played: "d8d4",
      best: "f6d4",
      before: cp(128),
      after: cp(-37),
      reply: ["d1d4", "f6d4", "f1d1"],
      text: "Bxd4 was better. You were a little better, and now it is about equal.",
    },
    {
      name: "a bishop for a knight is no swap of two equal pieces",
      fen: "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 2 4",
      played: "h2h4",
      best: "b5c6",
      after: cp(80),
      reply: ["g8f6"],
      text: "Bxc6 was better. The game was about equal, and now you are a little worse.",
    },
    {
      name: "a pawn for a pawn is not worth a word",
      fen: "rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
      played: "h2h4",
      best: "e4d5",
      after: cp(80),
      reply: ["e7e6"],
      text: "exd5 was better. The game was about equal, and now you are a little worse.",
    },
    {
      name: "a rook that faces a defended knight wins nothing",
      fen: "6k1/8/3p4/4n3/8/8/3K4/R7 w - - 0 1",
      played: "d2c2",
      best: "a1e1",
      after: cp(80),
      reply: ["g8f7"],
      text: "Re1 was better. The game was about equal, and now you are a little worse.",
    },
    {
      name: "a knight that nothing defends",
      fen: "6k1/8/8/4n3/8/8/3K4/R7 w - - 0 1",
      played: "d2c2",
      best: "a1e1",
      after: cp(80),
      reply: ["g8f7"],
      text: "Re1 was better: it attacks the knight on e5. The game was about equal, and now you are a little worse.",
    },
    {
      name: "a rook that leaves the first rank and faces a pawn: neither is worth a word",
      fen: "6k1/8/8/4p3/8/8/3K4/R7 w - - 0 1",
      played: "d2c2",
      best: "a1a5",
      after: cp(80),
      reply: ["g8f7"],
      text: "Ra5 was better. The game was about equal, and now you are a little worse.",
    },
    {
      name: "a knight that is in the game already",
      fen: "6k1/5ppp/8/8/8/1N6/3K1PPP/8 w - - 0 1",
      played: "d2c2",
      best: "b3a5",
      after: cp(80),
      reply: ["g8f8"],
      text: "Na5 was better. The game was about equal, and now you are a little worse.",
    },
    {
      name: "a queen and a rook: the queen is named",
      fen: "6k1/8/r3q3/8/4N3/8/3K1PPP/8 w - - 0 1",
      played: "d2c2",
      best: "e4c5",
      after: cp(80),
      reply: ["g8f7"],
      text: "Nc5 was better: it attacks the queen on e6. The game was about equal, and now you are a little worse.",
    },
    {
      name: "the bishop attacked that rook before it moved",
      fen: "6k1/5r2/8/8/8/1B6/3K1PPP/8 w - - 0 1",
      played: "d2c2",
      best: "b3c4",
      after: cp(80),
      reply: ["g8f8"],
      text: "Bc4 was better. The game was about equal, and now you are a little worse.",
    },
  ])("says only what the better move really does: $name", (c) => {
    expect(explain(c)?.text).toBe(c.text);
    expect(explain(mirrored(c))?.text).toBe(mirrorText(c.text));
  });

  it("does not say that a piece attacks something when it can simply be taken there", () => {
    const result = explain({
      name: "Ng5 would attack nothing for long: the pawn on h6 takes it",
      fen: "4k3/5r2/7p/8/8/5N2/8/4K3 w - - 0 1",
      played: "e1e2",
      best: "f3g5",
      before: cp(100),
      after: cp(0),
      reply: ["f7f3"],
    });
    expect(result?.text).not.toContain("attacks");
  });

  it.each([
    [90, 85, "You are still winning, but by less."],
    [90, 70, "You are still clearly better, but no longer winning."],
    [80, 57, "You are still a little better, but no longer winning."],
    [70, 60, "You are still a little better, but less than before."],
    [77, 66, "You are still clearly better, but less than before."],
    [60, 50, "You were a little better, and now it is about equal."],
    [50, 10, "The game was about equal, and now you are losing."],
    [43, 37, "You were already a little worse, and now it is harder."],
    [30, 25, "You were already clearly worse, and now it is harder."],
    [4, 1, "You were already losing, and now it is harder."],
    // One point on each side of every border.
    [90, 78, "You are still winning, but by less."],
    [78, 77, "You are still clearly better, but no longer winning."],
    [77, 65, "You are still clearly better, but less than before."],
    [65, 64, "You are still a little better, but less than before."],
    [64, 55, "You are still a little better, but less than before."],
    [55, 54, "You were a little better, and now it is about equal."],
    [54, 46, "The game is still about equal."],
    [46, 45, "The game was about equal, and now you are a little worse."],
    [45, 36, "You were already a little worse, and now it is harder."],
    [36, 35, "You were a little worse, and now you are clearly worse."],
    [35, 23, "You were already clearly worse, and now it is harder."],
    [23, 22, "You were clearly worse, and now you are losing."],
  ])("from %i to %i: %s", (from, to, text) => {
    expect(standingChange(from, to)).toBe(text);
  });

  neverSays(
    ["better", "betterEval"],
    [
      {
        name: "nothing changed",
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        played: "d2d4",
        best: "e2e4",
        before: cp(30),
        after: cp(-30),
        reply: ["d7d5"],
      },
      {
        name: "the same mate by another way (Ra2, then Rb1#)",
        fen: "k7/8/8/8/1r6/r7/8/7K b - - 0 1",
        played: "a3a2",
        best: "b4b2",
        before: mate(2),
        after: mate(-1),
        reply: ["h1g1"],
      },
      {
        name: "the engine's best move is not legal here",
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        played: "a2a3",
        best: "e2e5",
        before: cp(30),
        after: cp(20),
        reply: ["e7e5"],
      },
    ],
  );
});

describe("the coach's answer", () => {
  const qa7: Case = {
    name: "Qa7",
    fen: "r5k1/8/8/8/3Q4/8/8/7K w - - 0 1",
    played: "d4a7",
    best: "d4a1",
    reply: ["a8a7"],
  };

  it("is nothing for the engine's own move, an illegal move or a broken position", () => {
    expect(explain({ ...qa7, played: "d4a1" })).toBeNull();
    expect(explain({ ...qa7, played: "d4e6" })).toBeNull();
    expect(explain({ ...qa7, played: "zz" })).toBeNull();
    expect(explainMove({ ...input(qa7), fenBefore: "not a position" })).toBeNull();
  });

  it("can be stored as key and params and said again", () => {
    const result = explain(qa7);
    expect(result).toEqual({
      key: "hangs",
      params: { piece: "queen", square: "a7" },
      text: "Your queen on a7 can be taken for free. Rxa7 wins it.",
      support: { key: "takesIt", params: { capture: "Rxa7" }, text: "Rxa7 wins it." },
    });
    if (!result?.support) throw new Error("expected a supporting sentence");
    expect(
      `${renderCoach(result.key, result.params)} ${renderCoach(result.support.key, result.support.params)}`,
    ).toBe(result.text);
  });

  it("explains a move after which the game was drawn, from the chances lost", () => {
    // Stalemate: Qc7 leaves the black king no move. Qb6 (or nearly anything) wins.
    const result = explain({
      name: "stalemate",
      fen: "k7/8/1K6/8/8/8/8/2Q5 w - - 0 1",
      played: "c1c7",
      best: "c1c8",
      before: mate(1),
      after: "draw",
    });
    expect(result?.key).toBe("missedMateInOne");
    expect(result?.text).toBe("You had checkmate in one: Qc8#.");
  });

  it("finds a mate in one by the rules even when the engine's line starts elsewhere", () => {
    const result = explain({
      name: "Ra8#",
      fen: "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1",
      played: "a1a7",
      best: "g1f1",
      reply: ["h7h6"],
    });
    expect(result?.text).toBe("You had checkmate in one: Ra8#.");
  });

  it("uses the engine's best reply when no line is known, and copes without a best move", () => {
    const { before, after } = input(qa7);
    if (typeof after === "string") throw new Error("expected an evaluation");
    const withoutLine = explainMove({ ...input(qa7), after: { ...after, line: undefined } });
    expect(withoutLine?.key).toBe("hangs");
    const noBest = explainMove({ ...input(qa7), before: { ...before, best: "", line: undefined } });
    expect(noBest?.key).toBe("hangs");
  });

  it("counts a game drawn after the move as even chances", () => {
    // (The engine has nothing to say about a finished game; the outcome is given instead.)
    const result = explain({
      name: "drawn",
      fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      played: "a2a3",
      best: "e2e4",
      before: cp(300),
      after: "draw",
    });
    expect(result?.text).toBe("e4 was better. You were clearly better, and now it is a draw.");
  });

  it("accepts castling written as the king's move or as king-takes-rook", () => {
    const fen = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";
    const a = explain({
      name: "O-O",
      fen,
      played: "e1g1",
      best: "a1a8",
      reply: ["e8d7"],
      before: cp(500),
      after: cp(0),
    });
    const b = explain({
      name: "O-O",
      fen,
      played: "e1h1",
      best: "a1a8",
      reply: ["e8d7"],
      before: cp(500),
      after: cp(0),
    });
    expect(a?.text).toBe(b?.text);
    expect(a?.key).toBe("freePiece");
  });
});

describe("saying a stored explanation again", () => {
  const pieces = { aPiece: "queen", aSquare: "d7", bPiece: "king", bSquare: "e8" };
  it.each([
    [
      "discoveredCheck",
      { reply: "Nc5+", slider: "rook", sliderSquare: "e1" },
      "Nc5+ uncovers a check from the rook on e1 (a discovered attack).",
    ],
    [
      "discoveredCheck",
      { reply: "Nc5+", slider: "rook", sliderSquare: "e1", ...pieces },
      "Nc5+ uncovers a check from the rook on e1 and attacks your queen on d7 (a discovered attack).",
    ],
    [
      "missedThreat",
      { reply: "Nc5+", motif: "discoveredCheck", slider: "rook", sliderSquare: "e1" },
      "You missed the threat Nc5+: it uncovers a check from the rook on e1.",
    ],
    [
      "missedThreat",
      { reply: "Nc6", motif: "discovered", ...pieces },
      "You missed the threat Nc6: it uncovers an attack on your queen on d7.",
    ],
    [
      "missedThreat",
      { reply: "Qe5", motif: "something new" },
      "You missed the threat Qe5: it wins material.",
    ],
    [
      "missedTactic",
      { best: "Nc5+", opponent: "Black", motif: "discoveredCheck", slider: "rook", sliderSquare: "e1" },
      "Nc5+ would have uncovered a check from your rook on e1 (a discovered attack).",
    ],
    [
      "missedTactic",
      { best: "Bb5", opponent: "Black", motif: "skewer", ...pieces },
      "Bb5 would have won Black's king behind the queen on d7 (a skewer).",
    ],
    [
      "missedTactic",
      { best: "Qe5", opponent: "Black", motif: "something new" },
      "Qe5 would have won material.",
    ],
    ["hangs", { piece: "knight", square: "f6" }, "Your knight on f6 can be taken for free."],
    ["takesIt", { capture: "exf6" }, "exf6 wins it."],
    // Saved by 0.9.9 and before: the same params, now in words.
    [
      "better",
      { best: "Nf3", from: 60, to: 40 },
      "Nf3 was better. You were a little better, and now you are a little worse.",
    ],
    ["betterEval", { best: "Nf3", from: "+13.0", to: "+10.0" }, "Nf3 was better, but you are still winning."],
    ["betterEval", { best: "Nf3", from: "#-6", to: "#-3" }, "Nf3 was better, but you were already losing."],
    [
      "losesLater",
      {
        opponent: "Black",
        lost: "queen on d1, rook, pawn",
        won: "bishop, pawn, pawn",
        line: "9... Bg4 10. h3 Bxd1",
      },
      "Black can now win your queen on d1 and a rook for a bishop and two pawns: 9... Bg4 10. h3 Bxd1.",
    ],
    [
      "missedWin",
      { opponent: "Black", won: "queen, knight on c6", line: "9. Bb5 Qd7 10. Bxc6" },
      "You could have won Black's queen and knight on c6: 9. Bb5 Qd7 10. Bxc6.",
    ],
  ] as const)("%s", (key, params, text) => {
    expect(renderCoach(key, params)).toBe(text);
  });
});

describe("material won along a line", () => {
  const pos = () => positionFromFen("r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1");
  const line = (...ucis: string[]) => {
    const at = pos();
    return ucis.map((uci) => {
      const move = parseUci(uci) as NormalMove;
      at.play(move);
      return move;
    });
  };

  it("counts after each reply (every second move), and at the end of a short line", () => {
    expect(lineGain(pos(), [], "white")).toBe(0);
    expect(lineGain(pos(), line("b5c7"), "white")).toBe(0);
    expect(lineGain(pos(), line("b5c7", "e8d7", "c7a8"), "white")).toBe(5);
    expect(lineGain(pos(), line("b5c7", "e8d7", "c7a8", "d7c8"), "white")).toBe(5);
    // For Black the best point of that line is before the rook falls.
    expect(lineGain(pos(), line("b5c7", "e8d7", "c7a8", "d7c8"), "black")).toBe(0);
  });

  it("looks no further than four moves", () => {
    expect(lineGain(pos(), line("e1d1", "e8d8", "d1e1", "d8e8", "b5c7"), "white")).toBe(0);
  });
});

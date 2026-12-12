/**
 * Perft: counts every legal move sequence to a given depth and compares the
 * total with published reference numbers. One wrong move anywhere (castling,
 * en passant, promotion, pins, checks) changes the count.
 *
 * Moves are generated through the same code the board uses: chessground's
 * destinations (chessops/compat, the function `legalDests` wraps), our
 * promotion check and our castling notation (`standardUci`). So these tests
 * check our layer on top of chessops, not only chessops itself.
 *
 * Reference numbers (facts, quoted with their sources):
 * - CPW: Chess Programming Wiki, https://www.chessprogramming.org/Perft_Results (CC BY-SA 3.0)
 * - Sedlak: Martin Sedlak's suite, https://talkchess.com/viewtopic.php?p=508921#p508921
 *   (also https://gist.github.com/peterellisjones/8c46c28141c162d1d8a0f0badbc9cff9)
 * - tricky: chessops src/chess.test.ts (GPL-3.0-or-later); the position with the most legal
 *   moves (218) is not in it, so its counts come from Stockfish 19's `go perft` (the engine
 *   the app ships; 218, 99 and 19073 at depths 1 to 3).
 *
 * The deep suite (about 14 million positions) runs with PERFT_DEEP=1.
 */
import { type Chess, type NormalMove, parseSquare, parseUci } from "chessops";
import { normalizeMove } from "chessops/chess";
import { chessgroundDests } from "chessops/compat";
import { describe, expect, it } from "vitest";
import { needsPromotion, newGame, playUci, positionFromFen, type SquareName, standardUci } from "./game";

/** Every legal move in `pos`, as the board offers them, in UCI (castling as e1g1, promotions expanded). */
function boardMoves(pos: Chess): string[] {
  const moves = new Set<string>();
  for (const [from, tos] of chessgroundDests(pos)) {
    for (const to of tos) {
      if (needsPromotion(pos, from as SquareName, to as SquareName)) {
        for (const role of "qrbn") moves.add(`${from}${to}${role}`);
      } else {
        const f = parseSquare(from);
        const t = parseSquare(to);
        if (f === undefined || t === undefined) throw new Error(`bad square ${from}${to}`);
        moves.add(standardUci(pos, normalizeMove(pos, { from: f, to: t }) as NormalMove));
      }
    }
  }
  return [...moves];
}

function perft(pos: Chess, depth: number): number {
  const moves = boardMoves(pos);
  if (depth === 1) return moves.length;
  let nodes = 0;
  for (const uci of moves) {
    const child = pos.clone();
    const move = parseUci(uci);
    if (!move) throw new Error(`bad move ${uci}`);
    child.play(normalizeMove(child, move));
    nodes += perft(child, depth - 1);
  }
  return nodes;
}

type Case = [name: string, fen: string, counts: number[]];

// counts[i] is perft(i + 1). Only the depths listed here are checked.
const QUICK: Case[] = [
  [
    "CPW initial position",
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    [20, 400, 8902, 197281],
  ],
  ["CPW Kiwipete", "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", [48, 2039, 97862]],
  ["CPW position 3", "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", [14, 191, 2812, 43238]],
  ["CPW position 4", "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", [6, 264, 9467]],
  [
    "CPW position 4 mirrored",
    "r2q1rk1/pP1p2pp/Q4n2/bbp1p3/Np6/1B3NBn/pPPP1PPP/R3K2R b KQ - 0 1",
    [6, 264, 9467],
  ],
  ["CPW position 5", "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", [44, 1486, 62379]],
  [
    "CPW position 6",
    "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10",
    [46, 2079, 89890],
  ],
  ["tricky: en passant evades check", "8/8/8/5k2/3p4/8/4P3/4K3 w - - 0 1", [6, 54, 343, 2810]],
  ["tricky: prison (one legal move)", "2b5/kpPp4/1p1P4/1P6/6p1/4p1P1/4PpPK/5B2 w - - 0 1", [1, 1]],
  ["tricky: king walk", "8/8/8/B2p3Q/2qPp1P1/b7/2P2PkP/4K2R b K - 0 1", [26, 611, 14583]],
  ["tricky: en passant on the king's line", "8/8/8/1k6/3Pp3/8/8/4KQ2 b - d3 0 1", [6, 121, 711]],
  ["tricky: pinned en passant", "1b1k4/8/8/1rPpK3/8/8/8/8 w - d6 0 1", [5, 100, 555]],
  [
    "tricky: en passant with an unrelated check",
    "rnbqk1nr/bb3p1p/1q2r3/2pPp3/3P4/7P/1PP1NpPP/R1BQKBNR w KQkq c6 0 1",
    [2, 92, 2528],
  ],
  [
    "tricky: asymmetrical castling, king on h",
    "r2r3k/p7/3p4/8/8/P6P/8/R3K2R b KQq - 0 1",
    [14, 206, 3672, 64639],
  ],
  ["tricky: the most legal moves", "R6R/3Q4/1Q4Q1/4Q3/2Q4Q/Q4Q2/pp1Q4/kBNN1KB1 w - - 0 1", [218, 99, 19073]],
  ["tricky: check along the first rank", "4k3/5p2/5p1p/8/rbR5/1N6/5PPP/5K2 b - - 1 29", [22, 580, 12309]],
  ["PEJ: depth 1", "r6r/1b2k1bq/8/8/7B/8/8/R3K2R b KQ - 3 2", [8]],
  ["PEJ: depth 1, en passant", "8/8/8/2k5/2pP4/8/B7/4K3 b - d3 0 3", [8]],
  ["PEJ: depth 1, knight out", "r1bqkbnr/pppppppp/n7/8/8/P7/1PPPPPPP/RNBQKBNR w KQkq - 2 2", [19]],
  ["PEJ: depth 1, in check", "r3k2r/p1pp1pb1/bn2Qnp1/2qPN3/1p2P3/2N5/PPPBBPPP/R3K2R b KQkq - 3 2", [5]],
  ["PEJ: depth 1, castled", "2kr3r/p1ppqpb1/bn2Qnp1/3PN3/1p2P3/2N5/PPPBBPPP/R3K2R b KQ - 3 2", [44]],
  ["PEJ: depth 1, promotion square", "rnb2k1r/pp1Pbppp/2p5/q7/2B5/8/PPPQNnPP/RNB1K2R w KQ - 3 9", [39]],
  ["PEJ: depth 1, pawn ending", "2r5/3pk3/8/2P5/8/2K5/8/8 w - - 5 4", [9]],
];

// Sedlak's suite: each FEN with one reference count at one depth.
const DEEP: [name: string, fen: string, depth: number, nodes: number][] = [
  ["avoid illegal en passant", "3k4/3p4/8/K1P4r/8/8/8/8 b - - 0 1", 6, 1134888],
  ["avoid illegal en passant 2", "8/8/4k3/8/2p5/8/B2P2K1/8 w - - 0 1", 6, 1015133],
  ["en passant capture checks the opponent", "8/8/1k6/2b5/2pP4/8/5K2/8 b - d3 0 1", 6, 1440467],
  ["short castling gives check", "5k2/8/8/8/8/8/8/4K2R w K - 0 1", 6, 661072],
  ["long castling gives check", "3k4/8/8/8/8/8/8/R3K3 w Q - 0 1", 6, 803711],
  ["castling, and losing the right", "r3k2r/1b4bq/8/8/8/8/7B/R3K2R w KQkq - 0 1", 4, 1274206],
  ["castling prevented", "r3k2r/8/3Q4/8/8/5q2/8/R3K2R b KQkq - 0 1", 4, 1720476],
  ["promote out of check", "2K2r2/4P3/8/8/8/8/8/3k4 w - - 0 1", 6, 3821001],
  ["discovered check", "8/8/1P2K3/8/2n5/1q6/8/5k2 b - - 0 1", 5, 1004658],
  ["promote to give check", "4k3/1P6/8/8/8/8/K7/8 w - - 0 1", 6, 217342],
  ["under-promote to check", "8/P1k5/K7/8/8/8/8/8 w - - 0 1", 6, 92683],
  ["self stalemate", "K1k5/8/P7/8/8/8/8/8 w - - 0 1", 6, 2217],
  ["stalemate and checkmate", "8/k1P5/8/1K6/8/8/8/8 w - - 0 1", 7, 567584],
  ["double check", "8/8/2k5/5q2/5n2/8/5K2/8 b - - 0 1", 4, 23527],
  [
    "castling impossible: rook captured and replaced (Annuss)",
    "1k6/1b6/8/8/7R/8/8/4K2R b K - 0 1",
    5,
    1063513,
  ],
  ["castling impossible: rook replaced (Annuss)", "1k6/8/8/8/R7/1n6/8/R3K3 b Q - 0 1", 5, 346695],
];

describe("perft through the board's move layer", () => {
  it.each(QUICK)("%s", (_, fen, counts) => {
    const pos = positionFromFen(fen);
    counts.forEach((expected, i) => {
      expect(perft(pos, i + 1), `depth ${i + 1}`).toBe(expected);
    });
  });

  it.each(QUICK)("every first move the board offers is accepted by the game: %s", (_, fen, counts) => {
    const game = newGame(fen);
    const moves = boardMoves(positionFromFen(fen));
    expect(moves).toHaveLength(counts[0] as number);
    for (const uci of moves) expect(playUci(game, uci), uci).not.toBeNull();
  });
});

describe.runIf(process.env.PERFT_DEEP)("deep perft (PERFT_DEEP=1)", () => {
  it.each(DEEP)("%s", (_, fen, depth, nodes) => {
    expect(perft(positionFromFen(fen), depth)).toBe(nodes);
  });
});

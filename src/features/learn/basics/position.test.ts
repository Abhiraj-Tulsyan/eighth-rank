/**
 * The lesson boards and the explanations of illegal moves. Which moves are
 * legal comes from chessops (and the FIDE Laws named in each test); what is
 * tested here is that each illegal move is put down to the rule that forbids
 * it, with the piece that causes it.
 */

import { Chess } from "chessops/chess";
import { makeFen, parseFen } from "chessops/fen";
import type { NormalMove } from "chessops/types";
import { makeSquare, parseSquare } from "chessops/util";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { SquareName } from "@/features/game/game";
import {
  afterMove,
  attackersOf,
  isGamePosition,
  isPinned,
  isPromotion,
  LessonFenError,
  lessonPosition,
  moveFor,
  pseudoDests,
  sanOf,
  squareColour,
  uciOf,
  whyIllegal,
} from "./position";

const sq = (name: string) => parseSquare(name) as number;
const move = (from: string, to: string): NormalMove => ({ from: sq(from), to: sq(to) });

/** whyIllegal for from→to in `fen`, checking first that chessops calls the move illegal. */
function why(fen: string, from: string, to: string) {
  const pos = lessonPosition(fen);
  const m = moveFor(pos, from as SquareName, to as SquareName);
  expect(pos.isLegal(m), `${from}${to} must be illegal in ${fen}`).toBe(false);
  return whyIllegal(pos, m);
}

describe("lesson boards", () => {
  it("a board with both kings is a chessops game position", () => {
    const pos = lessonPosition("4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1");
    expect(isGamePosition(pos)).toBe(true);
    expect(pos.castles.castlingRights.size()).toBe(2);
  });

  it("a practice board has no king, or only the learner's; it moves by chessops's rules", () => {
    const rook = lessonPosition("8/8/8/8/P7/8/8/R7 w - - 0 1");
    expect(isGamePosition(rook)).toBe(false);
    // 3.3, 3.5: up to the pawn and along the rank.
    expect([...rook.dests(sq("a1"))].map(makeSquare).sort()).toEqual(
      ["a2", "a3", "b1", "c1", "d1", "e1", "f1", "g1", "h1"].sort(),
    );
    const king = lessonPosition("8/8/8/2b5/8/8/4K3/8 w - - 0 1");
    // 3.9.2: the king may not step onto the bishop's diagonal (e3, f2, d1? no: d3 is free).
    expect(king.dests(sq("e2")).has(sq("e3"))).toBe(false);
    expect(king.dests(sq("e2")).has(sq("f2"))).toBe(false);
    expect(king.dests(sq("e2")).has(sq("d3"))).toBe(true);
  });

  it("after a move on a practice board it is the learner's turn again (the other side does not play)", () => {
    const pos = lessonPosition("8/8/8/8/8/8/8/R7 w - - 0 1");
    const next = afterMove(pos, move("a1", "a5"));
    expect(next.turn).toBe("white");
    expect(makeFen(next.toSetup()).split(" ")[0]).toBe("8/8/8/R7/8/8/8/8");
    // In a game position the turn passes as usual.
    const game = lessonPosition("4k3/8/8/8/8/8/8/R3K3 w - - 0 1");
    expect(afterMove(game, move("a1", "a5")).turn).toBe("black");
  });

  it("refuses bad positions: not a FEN, the other side's king alone, two kings of one side, a pawn on a back rank", () => {
    expect(() => lessonPosition("not a fen")).toThrow(LessonFenError);
    expect(() => lessonPosition("4k3/8/8/8/8/8/8/R7 w - - 0 1")).toThrow(/only have the learner's king/);
    expect(() => lessonPosition("8/8/8/8/8/8/8/K6K w - - 0 1")).toThrow(/only have the learner's king/);
    expect(() => lessonPosition("P7/8/8/8/8/8/8/8 w - - 0 1")).toThrow(/back rank/);
    // Both kings, but Black in check with White to move (FIDE 3.10.3: cannot arise).
    expect(() => lessonPosition("4k3/8/8/8/8/8/8/4R1K1 w - - 0 1")).toThrow(/impossible/);
  });

  it("2.1: h1 and a8 are light, a1 and h8 dark", () => {
    expect(["h1", "a8", "a1", "h8"].map((s) => squareColour(sq(s)))).toEqual([
      "light",
      "light",
      "dark",
      "dark",
    ]);
  });

  it("castling is written as the king's two-square move; SAN and promotions as usual", () => {
    const pos = lessonPosition("4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1");
    const castle = moveFor(pos, "e1", "g1");
    expect(castle).toEqual(move("e1", "h1")); // chessops: the king onto its rook
    expect(uciOf(pos, castle)).toBe("e1g1");
    expect(sanOf(pos, castle)).toBe("O-O");
    const promo = lessonPosition("8/4P3/8/8/8/k7/8/7K w - - 0 1");
    expect(isPromotion(promo, "e7", "e8")).toBe(true);
    expect(isPromotion(promo, "h1", "h2")).toBe(false);
    expect(isPromotion(promo, "e7", "e6")).toBe(false);
    expect(isPromotion(promo, "z9" as SquareName, "e8")).toBe(false);
    expect(uciOf(promo, moveFor(promo, "e7", "e8", "knight"))).toBe("e7e8n");
  });

  it("3.1.2, 3.9.1: attackers count even when pinned", () => {
    const pos = lessonPosition("4k3/8/4n3/8/8/2K5/4R3/8 w - - 0 1");
    expect(attackersOf(pos, sq("d4"), "black").map(makeSquare)).toEqual(["e6"]);
    expect(isPinned(pos, sq("e6"))).toBe(true);
    expect(isPinned(pos, sq("e2"))).toBe(false);
    expect(isPinned(pos, sq("a1"))).toBe(false); // an empty square
  });
});

describe("why a move is not allowed", () => {
  it("3.3, 3.5: a rook moves along its file or rank, and cannot jump", () => {
    const fen = "8/8/8/8/P7/8/8/R7 w - - 0 1";
    expect(why(fen, "a1", "b2").text).toMatch(/only along its file or its rank.*\(3\.3\)/);
    const jump = why(fen, "a1", "a7");
    expect(jump.text).toMatch(/cannot jump over pieces: the pawn on a4 is in the way \(3\.5\)/);
    expect(jump.cause).toEqual(["a4"]);
  });

  it("3.2: a bishop stays on its colour, and cannot jump", () => {
    const fen = "8/8/8/8/8/8/3P4/2B5 w - - 0 1";
    expect(why(fen, "c1", "c4").text).toMatch(/stays on dark squares, and c4 is light \(3\.2\)/);
    expect(why(fen, "c1", "c3").text).toMatch(/only along diagonals \(3\.2\)/);
    expect(why(fen, "c1", "e3").cause).toEqual(["d2"]);
  });

  it("3.4, 3.6, 3.8.1: the queen's lines, the knight's L, the king's one square", () => {
    expect(why("8/8/8/8/3Q4/8/8/8 w - - 0 1", "d4", "e6").text).toMatch(/never in an L.*\(3\.4\)/);
    expect(why("8/8/8/8/3Q4/2P5/8/8 w - - 0 1", "d4", "b2").cause).toEqual(["c3"]);
    expect(why("8/8/8/8/3N4/8/8/8 w - - 0 1", "d4", "d6").text).toMatch(/in an L.*\(3\.6\)/);
    expect(why("8/8/8/8/3K4/8/8/8 w - - 0 1", "d4", "d6").text).toMatch(
      /one square in any direction \(3\.8\.1\)/,
    );
  });

  it("3.7.1–3.7.3: the pawn's moves", () => {
    expect(why("8/8/8/8/4P3/8/8/8 w - - 0 1", "e4", "e3").text).toMatch(
      /only ever moves forward.*\(3\.7\.1\)/,
    );
    expect(why("8/8/8/8/4P3/8/8/8 w - - 0 1", "e4", "f4").text).toMatch(/never back or sideways/);
    const blocked = why("8/8/8/4n3/4P3/8/8/8 w - - 0 1", "e4", "e5");
    expect(blocked.text).toMatch(/cannot capture straight ahead: the knight on e5 blocks it/);
    expect(blocked.cause).toEqual(["e5"]);
    expect(why("8/8/8/8/8/4P3/8/8 w - - 0 1", "e3", "e5").text).toMatch(
      /Only on its first move.*\(3\.7\.2\)/,
    );
    const two = why("8/8/8/8/8/4p3/4P3/8 w - - 0 1", "e2", "e4");
    expect(two.text).toMatch(
      /both squares in front must be empty, and the pawn on e3 is in the way \(3\.7\.2\)/,
    );
    expect(two.cause).toEqual(["e3"]);
    expect(why("8/8/8/8/8/8/4P3/8 w - - 0 1", "e2", "f3").text).toMatch(
      /diagonally only to capture.*\(3\.7\.3\)/,
    );
    expect(why("8/8/8/8/8/8/4P3/8 w - - 0 1", "e2", "g4").text).toMatch(/one square straight forward/);
    expect(why("8/8/8/8/8/8/4P3/8 w - - 0 1", "e2", "e6").text).toMatch(/one square straight forward/);
    // 3.7.3.2: en passant missed.
    const late = why("4k3/8/8/3pP3/8/8/8/4K3 w - - 0 1", "e5", "d6");
    expect(late.text).toMatch(/only allowed on the very next move.*\(3\.7\.3\.1, 3\.7\.3\.2\)/);
    expect(late.cause).toEqual(["d5"]);
    // Black's pawns go the other way.
    expect(why("8/4p3/8/8/8/8/8/8 b - - 0 1", "e7", "e8").text).toMatch(/only ever moves forward/);
  });

  it("3.1: a piece may not move onto its own piece", () => {
    const pos = lessonPosition("8/8/8/8/8/8/P7/R7 w - - 0 1");
    expect(whyIllegal(pos, move("a1", "a2")).text).toMatch(/its own colour \(3\.1\)/);
  });

  it("only one's own pieces move", () => {
    const pos = lessonPosition("8/8/8/8/8/8/p7/R7 w - - 0 1");
    expect(whyIllegal(pos, move("a2", "a1")).text).toBe("Move one of your own pieces.");
    expect(whyIllegal(pos, move("c3", "c4")).text).toBe("Move one of your own pieces.");
  });

  it("3.9.2: the king may not move into check; a pinned attacker still counts (3.9.1)", () => {
    const pinned = why("4k3/8/4n3/8/8/2K5/4R3/8 w - - 0 1", "c3", "d4");
    expect(pinned.text).toMatch(/The king cannot go to d4: the knight on e6 attacks it/);
    expect(pinned.text).toMatch(/pinned to its own king, but it still gives check.*\(3\.9\.1\)/);
    expect(pinned.cause).toEqual(["e6"]);
    expect(pinned.arrows).toEqual([["e6", "d4"]]);
    const plain = why("4k3/8/8/2b5/8/8/4K3/8 w - - 0 1", "e2", "e3");
    expect(plain.text).toMatch(
      /the bishop on c5 attacks it, and a king may never move into check \(3\.9\.2\)\.$/,
    );
    const kings = why("8/7p/4k3/8/4K3/8/P7/8 w - - 0 1", "e4", "e5");
    expect(kings.text).toMatch(/next to the other king.*\(3\.8\.1, 3\.9\.2\)/);
  });

  it("3.9.2: a move that leaves the king in check, a double check, a pinned piece", () => {
    const check = why("k3r3/8/8/8/8/8/8/1R2K3 w - - 0 1", "b1", "b7");
    expect(check.text).toMatch(
      /in check from the rook on e8, and this move leaves it in check: a move must end the check \(3\.9\.2\)/,
    );
    expect(check.cause).toEqual(["e8"]);
    const double = why("4r2k/8/8/8/1b3B2/8/8/4K3 w - - 0 1", "f4", "d2");
    expect(double.text).toMatch(/Two pieces give check at once, so only a king move can help/);
    expect([...double.cause].sort()).toEqual(["b4", "e8"]);
    const pin = why("4r2k/8/8/b7/8/8/3B4/4K3 w - - 0 1", "d2", "e3");
    expect(pin.text).toMatch(
      /The bishop on d2 is pinned: moving it would expose your king on e1 to the bishop on a5/,
    );
    expect(pin.cause).toEqual(["a5"]);
    // Along the pin line it is not the pin but the rook's check that forbids it.
    expect(why("4r2k/8/8/b7/8/8/3B4/4K3 w - - 0 1", "d2", "c3").text).toMatch(/in check from the rook on e8/);
    // Pinned with no check at all.
    expect(why("4r2k/8/8/8/8/8/4B3/4K3 w - - 0 1", "e2", "d3").text).toMatch(/is pinned.*to the rook on e8/);
  });

  it("3.8.2.1, 3.8.2.2: why castling is not allowed", () => {
    const noRights = why("4k3/8/8/8/8/8/8/R3K2R w - - 0 1", "e1", "g1");
    expect(noRights.text).toMatch(
      /no longer allowed: the king or that rook has already moved.*\(3\.8\.2\.1\)/,
    );
    const inCheck = why("4k3/8/8/4r3/8/8/8/R3K2R w KQ - 0 1", "e1", "g1");
    expect(inCheck.text).toMatch(/may not castle while your king is in check \(3\.8\.2\.2\): the rook on e5/);
    expect(inCheck.cause).toEqual(["e5"]);
    const between = why("4k3/8/8/8/8/8/8/RN2K1NR w KQ - 0 1", "e1", "g1");
    expect(between.text).toMatch(/The knight on g1 stands between the king and the rook/);
    expect(why("4k3/8/8/8/8/8/8/RN2K1NR w KQ - 0 1", "e1", "c1").cause).toEqual(["b1"]);
    const through = why("4kr2/8/8/8/8/8/8/R3K2R w KQ - 0 1", "e1", "g1");
    expect(through.text).toMatch(/would pass over f1, which the rook on f8 attacks/);
    expect(through.arrows).toEqual([["f8", "f1"]]);
    const into = why("4k1r1/8/8/8/8/8/8/R3K2R w KQ - 0 1", "e1", "g1");
    expect(into.text).toMatch(/would land on g1, which the rook on g8 attacks/);
    // Moving the king onto its own rook counts as castling too (as chessground lets you).
    const onto = whyIllegal(lessonPosition("4k3/8/8/4r3/8/8/8/R3K2R w KQ - 0 1"), move("e1", "h1"));
    expect(onto.text).toMatch(/while your king is in check/);
  });

  it("a king two squares away from its starting square is just a king move (3.8.1)", () => {
    expect(why("4k3/8/8/8/4K3/8/8/7R w - - 0 1", "e4", "g4").text).toMatch(/one square in any direction/);
  });
});

describe("pseudoDests agrees with chessops", () => {
  /** A random legal position: both kings and up to eight other pieces. */
  const positions = fc
    .tuple(
      fc.uniqueArray(fc.integer({ min: 0, max: 63 }), { minLength: 2, maxLength: 10 }),
      fc.array(fc.constantFrom("P", "N", "B", "R", "Q", "p", "n", "b", "r", "q"), {
        minLength: 8,
        maxLength: 8,
      }),
      fc.boolean(),
      fc.integer({ min: 0, max: 7 }),
    )
    .map(([squares, kinds, white, ep]) => {
      const board = new Array<string>(64).fill("");
      squares.forEach((s, i) => {
        board[s] = i === 0 ? "K" : i === 1 ? "k" : (kinds[i - 2] as string);
      });
      const rows: string[] = [];
      for (let r = 7; r >= 0; r--) {
        let row = "";
        let empty = 0;
        for (let f = 0; f < 8; f++) {
          const p = board[r * 8 + f];
          if (p) {
            row += (empty || "") + p;
            empty = 0;
          } else empty++;
        }
        rows.push(row + (empty || ""));
      }
      const epSquare = white ? `${"abcdefgh"[ep]}6` : `${"abcdefgh"[ep]}3`;
      return `${rows.join("/")} ${white ? "w" : "b"} - ${epSquare} 0 1`;
    })
    .filter((fen) => {
      const setup = parseFen(fen);
      return setup.isOk && Chess.fromSetup(setup.value).isOk;
    });

  it("without check or pin, a piece goes exactly where chessops lets it (300 random positions)", () => {
    fc.assert(
      fc.property(positions, (fen) => {
        const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
        const ctx = pos.ctx();
        if (ctx.checkers.nonEmpty()) return;
        for (const from of pos.board[pos.turn]) {
          if (pos.board.get(from)?.role === "king" || ctx.blockers.has(from)) continue;
          expect([...pseudoDests(pos, from)].sort(), `${fen} ${makeSquare(from)}`).toEqual(
            [...pos.dests(from, ctx)].sort(),
          );
        }
      }),
      { numRuns: 300, seed: 20261211 },
    );
  });

  it("every move chessops refuses gets a reason, and never the fallback when the rule is known", () => {
    fc.assert(
      fc.property(positions, fc.integer({ min: 0, max: 63 }), (fen, to) => {
        const pos = lessonPosition(fen);
        for (const from of pos.board[pos.turn]) {
          const m = { from, to };
          if (from === to || pos.isLegal(m)) continue;
          const reason = whyIllegal(pos, m);
          expect(reason.text.length).toBeGreaterThan(0);
          expect(reason.text, `${fen} ${makeSquare(from)}${makeSquare(to)}`).toMatch(/\(\d|own pieces/);
        }
      }),
      { numRuns: 200, seed: 11122026 },
    );
  });
});

/**
 * Threats: what a side could do if it were its move. Expected values follow
 * from the rules: which moves mate (FIDE Laws 5.1.1), and which captures win
 * material when both sides take back for as long as it pays.
 */
import { makeSquare, makeUci } from "chessops/util";
import { describe, expect, it } from "vitest";
import { positionFromFen } from "@/features/game/game";
import { findThreats, legalMoves, matesInOne, withTurn } from "./threats";

const threatsOf = (fen: string, side: "white" | "black") =>
  findThreats(positionFromFen(fen), side).map((t) =>
    t.kind === "mate"
      ? `mate ${t.uci}`
      : `capture ${t.uci} wins ${t.exchange.gain} on ${makeSquare(t.target)}`,
  );

describe("threats", () => {
  it("a back-rank mate is threatened, asked with a pass when it is the other side's move", () => {
    // White to move; Black threatens Ra1#.
    expect(threatsOf("r5k1/5ppp/8/8/8/8/5PPP/6K1 w - - 0 1", "black")).toEqual(["mate a8a1"]);
  });

  it("nothing is threatened once the king has room (h3)", () => {
    expect(threatsOf("r5k1/5ppp/8/8/8/8/5PP1/6K1 w - - 0 1", "black")).toEqual([]);
  });

  it("a winning capture is a threat; a capture that loses material is not", () => {
    // Black to move: White threatens Rxe5 (the knight is undefended).
    expect(threatsOf("4k3/8/8/4n3/8/8/8/4R1K1 b - - 0 1", "white")).toEqual(["capture e1e5 wins 3 on e5"]);
    // Defended by the d6 pawn: Rxe5 dxe5 loses the exchange.
    expect(threatsOf("4k3/8/3p4/4n3/8/8/8/4R1K1 b - - 0 1", "white")).toEqual([]);
  });

  it("is never asked while the other side is in check (it cannot pass)", () => {
    // White is in check from the rook on a1: Black's 'threats' cannot be asked with a pass.
    const fen = "6k1/5ppp/8/8/8/8/5PPP/r5K1 w - - 0 1";
    expect(withTurn(positionFromFen(fen), "black")).toBeNull();
    expect(threatsOf(fen, "black")).toEqual([]);
    // White's own threats are asked in the position as it is (White to move, out of check first).
    expect(threatsOf(fen, "white")).toEqual([]);
  });

  it("mates come first, then captures by what they win", () => {
    // Black to move would mate with Ra1#; it could also win the knight on e4 (Rxe4) for free.
    // (The rook on a8 also sees nothing else: a2-a7 are empty.)
    const fen = "r3r1k1/5ppp/8/8/4N3/8/5PPP/6K1 w - - 0 1";
    expect(threatsOf(fen, "black")).toEqual(["mate a8a1", "capture e8e4 wins 3 on e4"]);
  });

  it("an en passant capture and a promotion capture are threats", () => {
    // White to move after ...d5: exd6 e.p. wins the pawn.
    expect(threatsOf("4k3/8/8/3pP3/8/8/8/4K3 b - d6 0 1", "white")).toEqual([]);
    expect(threatsOf("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", "white")).toEqual(["capture e5d6 wins 1 on d5"]);
    // bxa8=Q wins the rook and makes a queen.
    expect(threatsOf("r3k3/1P6/8/8/8/8/8/4K3 b - - 0 1", "white")).toEqual(["capture b7a8q wins 13 on a8"]);
  });
});

describe("legal moves and mates in one", () => {
  it("lists every legal move, promotions once per piece", () => {
    // The start position has 20 moves; a pawn on the 7th with a free square promotes 4 ways (+ king moves).
    expect(
      legalMoves(positionFromFen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1")),
    ).toHaveLength(20);
    const promo = legalMoves(positionFromFen("4k3/1P6/8/8/8/8/8/4K3 w - - 0 1")).filter((m) => m.promotion);
    expect(promo.map((m) => m.promotion)).toEqual(["queen", "rook", "bishop", "knight"]);
  });

  it("finds Scholar's mate and nothing in the start position", () => {
    const scholar = positionFromFen("r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4");
    expect(matesInOne(scholar).map(makeUci)).toEqual(["h5f7"]);
    expect(matesInOne(positionFromFen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"))).toEqual(
      [],
    );
  });

  it("a mate by a pinned piece is not a mate", () => {
    // Rb8 would mate, but the rook on b2 is pinned by the bishop on a1.
    expect(matesInOne(positionFromFen("7k/6pp/8/8/8/2K5/1R6/b7 w - - 0 1"))).toEqual([]);
  });
});

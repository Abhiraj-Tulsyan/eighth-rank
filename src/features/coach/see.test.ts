/**
 * Static exchange, checked by hand: each expected value is the material the
 * exchange wins when both sides take back for as long as it pays (pawn 1,
 * knight and bishop 3, rook 5, queen 9), with only the legal captures of the
 * position counted (FIDE Laws 3.9: no move may leave one's own king in check).
 */
import { parseSquare } from "chessops/util";
import { describe, expect, it } from "vitest";
import { positionFromFen } from "@/features/game/game";
import { capturesOn, enPrise, materialBalance, nullMove, seeCapture, seeSquare } from "./see";

const sq = (name: string) => parseSquare(name) as number;
const exchangeOn = (fen: string, square: string) => seeSquare(positionFromFen(fen), sq(square));

describe("the exchange on a square", () => {
  it("an undefended knight is won outright, and nothing can take back", () => {
    // White Re1 attacks the knight on e5; nothing of Black's reaches e5.
    expect(exchangeOn("4k3/8/8/4n3/8/8/8/4R1K1 w - - 0 1", "e5")).toMatchObject({
      gain: 3,
      recapturable: false,
    });
  });

  it("taking a knight defended by a pawn with a rook loses two points (the first capture is forced)", () => {
    // Rxe5 dxe5: +3 -5.
    expect(exchangeOn("4k3/8/3p4/4n3/8/8/8/4R1K1 w - - 0 1", "e5")).toMatchObject({
      gain: -2,
      recapturable: true,
    });
  });

  it("a defender pinned to its king cannot take back, so the knight is free", () => {
    // The pawn on d6 stands between the king on a6 and the rook on h6: dxe5 would expose the king.
    expect(exchangeOn("8/8/k2p3R/4n3/8/8/8/4R1K1 w - - 0 1", "e5")).toMatchObject({
      gain: 3,
      recapturable: false,
    });
  });

  it("a king cannot take back onto a square the other side still defends", () => {
    // Rxe5: Kxe5 is illegal (the bishop on b2 sees e5), so the pawn is won.
    expect(exchangeOn("8/8/3k4/4p3/8/8/1B6/4R1K1 w - - 0 1", "e5")?.gain).toBe(1);
    // Without the bishop, Kxe5 takes the rook back: +1 -5.
    expect(exchangeOn("8/8/3k4/4p3/8/8/8/4R1K1 w - - 0 1", "e5")?.gain).toBe(-4);
  });

  it("a king may not take a defended piece at all", () => {
    // White king d3; the pawn on d4 is defended by the pawn on e5.
    expect(exchangeOn("4k3/8/8/4p3/3p4/3K4/8/8 w - - 0 1", "d4")).toBeNull();
    // Undefended, the king takes it.
    expect(exchangeOn("4k3/8/8/8/3p4/3K4/8/8 w - - 0 1", "d4")?.gain).toBe(1);
  });

  it("a piece that looks undefended can be defended through the capturing piece (an x-ray)", () => {
    // Black Re3 takes the knight on e6, and the rook on e1, no longer blocked, takes back: +3 -5.
    expect(exchangeOn("4k3/8/4N3/8/8/4r3/8/4R1K1 b - - 0 1", "e6")?.gain).toBe(-2);
  });

  it("a battery counts every piece in the line, front first", () => {
    // White Qd2 with Rd1 behind it; Black's pawn on d5 is defended by Qd7 with Rd8 behind it.
    // Qxd5 Qxd5 Rxd5 Rxd5: +1 -9 +9 -5 = -4 (each recapture pays for the side making it).
    expect(exchangeOn("3rk3/3q4/8/3p4/8/8/3Q4/3RK3 w - - 0 1", "d5")?.gain).toBe(-4);
  });
});

describe("en passant and promotion inside an exchange", () => {
  it("a pawn that just moved two squares can be taken en passant", () => {
    expect(exchangeOn("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", "d5")).toMatchObject({
      gain: 1,
      recapturable: false,
    });
  });

  it("after en passant the exchange goes on on the square the pawn landed on", () => {
    // exd6 Rxd6: +1 -1.
    expect(exchangeOn("3rk3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", "d5")?.gain).toBe(0);
    // With a white rook on d1 (blocked by the d5 pawn until en passant removes it): exd6 Rxd6?
    // Rxd6 would lose the rook, so Black stops: +1.
    expect(exchangeOn("3rk3/8/8/3pP3/8/8/8/3RK3 w - d6 0 1", "d5")?.gain).toBe(1);
  });

  it("en passant that would leave the king in check is not a capture", () => {
    // bxc6 e.p. would open the fifth rank between the king on a5 and the rook on h5.
    expect(exchangeOn("8/8/8/KPp4r/8/8/8/4k3 w - c6 0 1", "c5")).toBeNull();
  });

  it("without the en passant right the pawn cannot be taken", () => {
    expect(exchangeOn("4k3/8/8/3pP3/8/8/8/4K3 w - - 0 1", "d5")).toBeNull();
  });

  it("a capture that promotes wins the piece and the promotion", () => {
    // bxa8=Q: the rook (5) and a pawn becoming a queen (+8).
    expect(exchangeOn("r3k3/1P6/8/8/8/8/8/4K3 w - - 0 1", "a8")).toMatchObject({
      gain: 13,
      recapturable: false,
    });
    // With the knight on b6 taking back: +13 -9 (or =N: +7 -3, or =R: +9 -5): 4 in every case.
    expect(exchangeOn("r3k3/1P6/1n6/8/8/8/8/4K3 w - - 0 1", "a8")?.gain).toBe(4);
  });

  it("lists one capture for each piece a capturing pawn can become", () => {
    const pos = positionFromFen("r3k3/1P6/8/8/8/8/8/4K3 w - - 0 1");
    expect(capturesOn(pos, sq("a8")).map((m) => m.promotion)).toEqual(["queen", "rook", "bishop", "knight"]);
  });

  it("seeCapture values one capture: a queen taking a pawn defended by a pawn loses 8", () => {
    const pos = positionFromFen("4k3/8/3p4/4p3/8/8/8/4QK2 w - - 0 1");
    expect(seeCapture(pos, { from: sq("e1"), to: sq("e5") })).toBe(-8);
  });
});

describe("nothing to take", () => {
  it("an empty square, an own piece or the king are never captures", () => {
    const pos = positionFromFen("4k3/8/8/4n3/8/8/8/4R1K1 w - - 0 1");
    expect(capturesOn(pos, sq("e4"))).toEqual([]);
    expect(capturesOn(pos, sq("e1"))).toEqual([]);
    expect(capturesOn(pos, sq("e8"))).toEqual([]);
  });
});

describe("pieces that can be won", () => {
  it("finds the pieces the other side wins material by taking, asked with a pass when it is their turn", () => {
    // Black to move: the knight on e5 hangs to the rook; the pawn on a7 is far away.
    const pos = positionFromFen("4k3/p7/8/4n3/8/8/8/4R1K1 b - - 0 1");
    expect(enPrise(pos, "black").map((p) => p.square)).toEqual([sq("e5")]);
    // White's pieces: the rook on e1 cannot be taken.
    expect(enPrise(pos, "white")).toEqual([]);
  });

  it("asks nothing while the side to move is in check (it cannot pass)", () => {
    const pos = positionFromFen("4k3/8/8/4n3/8/8/8/4R1K1 b - - 0 1");
    const check = positionFromFen("4k3/8/8/8/8/8/8/4R1K1 b - - 0 1");
    expect(nullMove(check)).toBeNull();
    expect(enPrise(check, "black")).toEqual([]);
    expect(nullMove(pos)?.turn).toBe("white");
  });

  it("a pass clears the en passant right", () => {
    const pos = positionFromFen("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1");
    expect(nullMove(pos)?.epSquare).toBeUndefined();
  });

  it("counts material from either side", () => {
    const pos = positionFromFen("r3k3/1P6/8/8/8/8/8/4K3 w - - 0 1");
    expect(materialBalance(pos, "white")).toBe(-4);
    expect(materialBalance(pos, "black")).toBe(4);
  });
});

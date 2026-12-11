/**
 * Tactical patterns on composed positions (each checked legal by chessops when
 * parsed). What makes each one a fork, pin, skewer, discovered attack or
 * trapped piece is the board itself: which pieces the moved piece attacks,
 * what stands behind them, what each piece is worth.
 */
import { parseUci } from "chessops/util";
import { describe, expect, it } from "vitest";
import { positionFromFen } from "@/features/game/game";
import {
  absolutePins,
  findDiscovered,
  findDoubleCheck,
  findFork,
  findPin,
  findSkewer,
  findTrapped,
  isBackRankMate,
  isTrapped,
  motifsOf,
  recapturesAllowingBackRankMate,
} from "./motifs";

const move = (uci: string) => parseUci(uci) as { from: number; to: number };
const sq = (name: string) => (parseUci(`${name}${name}`) as { from: number }).from;
const on = (fen: string) => positionFromFen(fen);

describe("fork", () => {
  it("a knight checking the king and attacking a rook", () => {
    expect(findFork(on("r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1"), move("b5c7"))).toEqual({
      kind: "fork",
      forker: sq("c7"),
      targets: [sq("e8"), sq("a8")],
    });
  });

  it("a pawn attacking two knights (each worth more than the pawn)", () => {
    expect(findFork(on("4k3/8/3n1n2/8/4P3/8/8/4K3 w - - 0 1"), move("e4e5"))?.kind).toBe("fork");
  });

  it("a queen checking the king and attacking an undefended bishop", () => {
    expect(findFork(on("4k3/8/8/8/b7/8/8/4K2Q w - - 0 1"), move("h1e4"))?.kind).toBe("fork");
  });

  it("not: two pawns are not worth a fork", () => {
    expect(findFork(on("4k3/p1p5/8/8/3N4/8/8/4K3 w - - 0 1"), move("d4b5"))).toBeNull();
  });

  it("not: two defended pieces worth no more than the forker", () => {
    // Nd4 hits the bishop on c6 and the knight on e6, both defended by the d7 pawn.
    expect(findFork(on("4k3/3p4/2b1n3/8/8/1N6/8/4K3 w - - 0 1"), move("b3d4"))).toBeNull();
  });

  it("not: the forking queen can simply be taken (Rxh5)", () => {
    expect(findFork(on("4k3/8/8/r7/8/8/8/4K2Q w - - 0 1"), move("h1h5"))).toBeNull();
  });

  it("not: castling forks nothing", () => {
    expect(findFork(on("4k3/8/8/8/8/8/8/4K2R w K - 0 1"), move("e1h1"))).toBeNull();
  });
});

describe("pin", () => {
  it("a knight pinned to its king and attacked by a rook", () => {
    expect(findPin(on("4k3/8/2n5/8/8/8/8/2R1KB2 w - - 0 1"), move("f1b5"))).toEqual({
      kind: "pin",
      pinner: sq("b5"),
      pinned: sq("c6"),
    });
  });

  it("a queen pinned by a defended bishop (taking it loses the queen)", () => {
    expect(findPin(on("4k3/3q4/8/8/P7/8/8/4KB2 w - - 0 1"), move("f1b5"))?.kind).toBe("pin");
  });

  it("a pinned knight that may no longer take the bishop it attacks", () => {
    expect(findPin(on("4k3/8/8/4n3/8/3B4/8/R6K w - - 0 1"), move("a1e1"))?.kind).toBe("pin");
  });

  it("not: a pin that costs nothing (nothing else attacks the knight)", () => {
    expect(findPin(on("4k3/8/2n5/8/8/8/8/4KB2 w - - 0 1"), move("f1b5"))).toBeNull();
  });

  it("not: the queen takes the undefended bishop that pins it", () => {
    expect(findPin(on("4k3/3q4/8/8/8/8/8/4KB2 w - - 0 1"), move("f1b5"))).toBeNull();
  });

  it("not: a pin that was already there", () => {
    expect(findPin(on("4k3/8/8/4n3/8/3B4/8/4R2K w - - 0 1"), move("h1g1"))).toBeNull();
  });

  it("lists pinned pieces with their pinners, and only one's own pieces", () => {
    const pos = on("4k3/8/8/4n3/8/3B4/8/4R2K w - - 0 1");
    expect(absolutePins(pos, "black")).toEqual([{ pinned: sq("e5"), pinner: sq("e1") }]);
    expect(absolutePins(pos, "white")).toEqual([]);
  });
});

describe("skewer", () => {
  it("a bishop checks the king, with the rook behind it", () => {
    expect(findSkewer(on("8/6r1/8/8/3k4/8/8/2B4K w - - 0 1"), move("c1b2"))).toEqual({
      kind: "skewer",
      attacker: sq("b2"),
      front: sq("d4"),
      behind: sq("g7"),
    });
  });

  it("a rook attacks the queen, with a rook behind it (the knight on f2 guards the attacker)", () => {
    // Qxd1+ Nxd1: the king alone could not take back, since the rook on d8 would see d1.
    expect(findSkewer(on("3r3k/8/8/3q4/8/8/5N2/R3K3 w - - 0 1"), move("a1d1"))?.kind).toBe("skewer");
    expect(findSkewer(on("3r3k/8/8/3q4/8/8/4K3/R7 w - - 0 1"), move("a1d1"))).toBeNull();
  });

  it("not: the attacker hangs to the queen (Qxd1+)", () => {
    expect(findSkewer(on("3r3k/8/8/3q4/8/8/8/R6K w - - 0 1"), move("a1d1"))).toBeNull();
  });

  it("not: only a pawn behind", () => {
    expect(findSkewer(on("8/6p1/8/8/3k4/8/8/2B4K w - - 0 1"), move("c1b2"))).toBeNull();
  });

  it("not: the piece in front is worth less (that is a pin, not a skewer)", () => {
    expect(findSkewer(on("k7/6q1/8/8/3n4/8/8/2B4K w - - 0 1"), move("c1b2"))).toBeNull();
  });

  it("not: a knight never skewers", () => {
    expect(findSkewer(on("r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1"), move("b5c7"))).toBeNull();
  });
});

describe("discovered attack", () => {
  it("the knight leaves the rook's file: a discovered check", () => {
    expect(findDiscovered(on("4k3/8/8/8/4N3/8/8/4R1K1 w - - 0 1"), move("e4c5"))).toEqual({
      kind: "discovered",
      slider: sq("e1"),
      target: sq("e8"),
      check: true,
      moved: sq("c5"),
    });
  });

  it("the knight leaves the bishop's diagonal: the queen is attacked", () => {
    expect(findDiscovered(on("k7/6q1/8/8/3N4/8/1B6/7K w - - 0 1"), move("d4b5"))).toMatchObject({
      kind: "discovered",
      target: sq("g7"),
      check: false,
    });
  });

  it("not: the target is a defended knight, worth less than the queen behind", () => {
    expect(findDiscovered(on("7k/6n1/8/8/3N4/8/1Q6/6K1 w - - 0 1"), move("d4b5"))).toBeNull();
  });

  it("not: the piece moves along the line and still blocks it", () => {
    expect(findDiscovered(on("4q2k/8/8/8/4R3/8/8/4Q1K1 w - - 0 1"), move("e4e5"))).toBeNull();
  });

  it("a double check: the knight checks too", () => {
    expect(findDoubleCheck(on("4k3/8/8/8/4N3/8/8/4R1K1 w - - 0 1"), move("e4f6"))?.kind).toBe("doubleCheck");
    expect(findDoubleCheck(on("4k3/8/8/8/4N3/8/8/4R1K1 w - - 0 1"), move("e4c5"))).toBeNull();
  });
});

describe("trapped piece", () => {
  it("a knight in the corner with both squares covered by pawns", () => {
    expect(isTrapped(on("n6R/8/3Pk3/P7/8/8/8/6K1 b - - 0 1"), sq("a8"))).toBe(true);
    expect(findTrapped(on("n7/8/3Pk3/P7/8/8/8/6KR w - - 0 1"), move("h1h8"))).toEqual({
      kind: "trapped",
      square: sq("a8"),
    });
  });

  it("not: the knight can take a bishop of the same value", () => {
    expect(isTrapped(on("n6R/8/1B1Pk3/P7/8/8/8/6K1 b - - 0 1"), sq("a8"))).toBe(false);
  });

  it("not: the king defends the knight (Rxa8 Kxa8)", () => {
    expect(isTrapped(on("n6R/1k6/3P4/P7/8/8/8/6K1 b - - 0 1"), sq("a8"))).toBe(false);
  });

  it("not asked while a side is in check (no pass is possible)", () => {
    // Black in check (Re1 on the e-file): the knight's attackers cannot be asked with a pass.
    expect(isTrapped(on("n6R/8/3Pk3/P7/8/8/8/4R1K1 b - - 0 1"), sq("a8"))).toBe(false);
    // White in check (Rg2), asked about Black's knight: Black cannot be given the move.
    expect(isTrapped(on("n6R/8/3P4/P7/8/8/6r1/k5K1 w - - 0 1"), sq("a8"))).toBe(false);
  });

  it("not: castling traps nothing", () => {
    expect(findTrapped(on("4k3/8/8/8/8/8/8/4K2R w K - 0 1"), move("e1h1"))).toBeNull();
  });

  it("not: pawns and kings are never 'trapped'", () => {
    expect(isTrapped(on("n6R/8/3Pk3/P7/8/8/8/6K1 b - - 0 1"), sq("d6"))).toBe(false);
    expect(isTrapped(on("n6R/8/3Pk3/P7/8/8/8/6K1 b - - 0 1"), sq("e6"))).toBe(false);
  });
});

describe("back rank", () => {
  it("a rook mating along the first rank, the king boxed in by its pawns", () => {
    expect(isBackRankMate(on("6k1/5ppp/8/8/8/8/5PPP/r5K1 w - - 0 1"))).toBe(true);
  });

  it("not: mate, but not on the back rank (Qxf7#)", () => {
    expect(isBackRankMate(on("r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4"))).toBe(
      false,
    );
  });

  it("not: check with room to escape", () => {
    expect(isBackRankMate(on("6k1/5ppp/8/8/8/7P/5PP1/r5K1 w - - 0 1"))).toBe(false);
  });

  it("names the recaptures the back rank forbids", () => {
    // After ...Bxd4, Rxd4 would allow Re1#.
    const pos = on("4r1k1/5ppp/8/8/3b4/8/P4PPP/3R2K1 w - - 0 1");
    expect(recapturesAllowingBackRankMate(pos, sq("d4"))).toEqual([{ from: sq("d1"), to: sq("d4") }]);
    // With room for the king (h3), taking back is safe.
    const luft = on("4r1k1/5ppp/8/8/3b4/7P/P4PP1/3R2K1 w - - 0 1");
    expect(recapturesAllowingBackRankMate(luft, sq("d4"))).toEqual([]);
  });
});

describe("every pattern of a move", () => {
  it("a double check is listed as the discovered check it always is", () => {
    expect(motifsOf(on("4k3/8/8/8/4N3/8/8/4R1K1 w - - 0 1"), move("e4f6")).map((m) => m.kind)).toEqual([
      "discovered",
    ]);
  });

  it("a quiet move makes none", () => {
    expect(motifsOf(on("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"), move("e2e4"))).toEqual(
      [],
    );
  });
});

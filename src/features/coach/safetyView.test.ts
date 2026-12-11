/**
 * The safety view on known positions: which of your pieces are marked (the
 * opponent wins material by taking them, legal captures only), and which
 * arrows show the opponent's threats.
 */
import { describe, expect, it } from "vitest";
import { mirrorFen } from "@/test/chessMirror";
import { freeMark, safetyView } from "./safetyView";

describe("the safety view", () => {
  it("marks the queen the rook can take, with an arrow from the rook", () => {
    // After Qa7?? (Black to move): Rxa7 wins the queen.
    expect(safetyView("r5k1/Q7/8/8/8/8/8/7K b - - 0 1", "white")).toEqual({
      free: ["a7"],
      threats: [{ from: "a8", to: "a7", kind: "capture" }],
    });
  });

  it("asks with a pass when it is your move: the back-rank mate as an arrow, nothing marked", () => {
    expect(safetyView("r5k1/5ppp/8/8/8/8/5PPP/6K1 w - - 0 1", "white")).toEqual({
      free: [],
      threats: [{ from: "a8", to: "a1", kind: "mate" }],
    });
  });

  it("shows nothing while you are in check (you cannot pass)", () => {
    expect(safetyView("6k1/5ppp/8/8/8/8/5PP1/r5K1 w - - 0 1", "white")).toEqual({ free: [], threats: [] });
  });

  it("draws a capture that also mates once, as the mate", () => {
    // Rxa1# takes the rook and mates.
    expect(safetyView("r5k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", "white")).toEqual({
      free: ["a1"],
      threats: [{ from: "a8", to: "a1", kind: "mate" }],
    });
  });

  it("draws one arrow for a promotion that mates as a queen or as a rook", () => {
    expect(safetyView("6k1/8/8/8/8/8/1p4PP/7K w - - 0 1", "white")).toEqual({
      free: [],
      threats: [{ from: "b2", to: "b1", kind: "mate" }],
    });
  });

  it("does not mark a piece only a pinned pawn attacks", () => {
    expect(safetyView("8/8/k2p3R/4N3/8/8/8/6K1 w - - 0 1", "white")).toEqual({ free: [], threats: [] });
  });

  it("does not mark a piece defended through the attacking rook (an x-ray)", () => {
    expect(safetyView("4k3/8/4N3/8/8/4r3/8/4RK2 w - - 0 1", "white").free).toEqual([]);
  });

  it("marks a piece defended only by a king that may not take back", () => {
    // Black: the pawn on e5, defended by the king on d6; White's Re1 and Bb2 both attack it,
    // so Kxe5 is never legal. The arrow shows the first of the equally good captures.
    expect(safetyView("8/8/3k4/4p3/8/8/1B6/4R1K1 b - - 0 1", "black")).toEqual({
      free: ["e5"],
      threats: [{ from: "e1", to: "e5", kind: "capture" }],
    });
  });

  it("marks a pawn that can be taken en passant, the arrow pointing at the pawn", () => {
    expect(safetyView("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", "black")).toEqual({
      free: ["d5"],
      threats: [{ from: "e5", to: "d5", kind: "capture" }],
    });
  });

  it("marks a rook a pawn can take while promoting", () => {
    expect(safetyView("r3k3/1P6/8/8/8/8/8/4K3 b - - 0 1", "black")).toEqual({
      free: ["a8"],
      threats: [{ from: "b7", to: "a8", kind: "capture" }],
    });
  });

  it("shows both a mate and a winning capture", () => {
    expect(safetyView("r3r1k1/5ppp/8/8/4N3/8/5PPP/6K1 w - - 0 1", "white")).toEqual({
      free: ["e4"],
      threats: [
        { from: "a8", to: "a1", kind: "mate" },
        { from: "e8", to: "e4", kind: "capture" },
      ],
    });
  });

  it("is the same for Black in the mirrored position", () => {
    expect(safetyView(mirrorFen("r5k1/Q7/8/8/8/8/8/7K b - - 0 1"), "black")).toEqual({
      free: ["a2"],
      threats: [{ from: "a1", to: "a2", kind: "capture" }],
    });
  });

  it("shows nothing once the game is over, or for a broken position", () => {
    expect(safetyView("R5k1/5ppp/8/8/8/8/8/6K1 b - - 0 1", "black")).toEqual({ free: [], threats: [] });
    expect(safetyView("not a position", "white")).toEqual({ free: [], threats: [] });
  });

  it("nothing for a safe start position", () => {
    expect(safetyView("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "white")).toEqual({
      free: [],
      threats: [],
    });
  });
});

describe("the mark", () => {
  it("is a ring drawn over the piece, named for tests and tools", () => {
    const mark = freeMark("e4");
    expect(mark.square).toBe("e4");
    expect(mark.above).toBe(true);
    expect(mark.svg).toContain('data-safety="free"');
    expect(mark.svg).toContain('data-square="e4"');
  });
});

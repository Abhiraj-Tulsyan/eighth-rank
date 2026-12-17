// A session's free board (owner, 2026-12-15): any piece to any square, no rules.
import { describe, expect, it } from "vitest";
import { placementFen } from "@/features/learn/vision/positionMemory";
import { afterChange, freeMove, placePicked, START_PLACEMENT } from "./freeBoard";

const fen = placementFen;

describe("the free board", () => {
  it("moves any piece anywhere, the same side twice in a row, taking whatever stood there", () => {
    let board = freeMove(START_PLACEMENT, "e2", "e4");
    board = freeMove(board, "e4", "e5"); // White again: no turns
    board = freeMove(board, "d1", "d8"); // through pieces, onto Black's queen
    expect(fen(board)).toBe("rnbQkbnr/pppppppp/8/4P3/8/8/PPPP1PPP/RNB1KBNR");
    // An empty square, or a piece onto its own square: nothing changes.
    expect(freeMove(board, "e3", "e6")).toBe(board);
    expect(freeMove(board, "e5", "e5")).toBe(board);
  });

  it("follows no rule: a king moved two squares leaves its rook, a pawn's diagonal step takes nothing beside it", () => {
    // The drawn board takes a pawn en passant by itself (and would castle, were autoCastle on): what it
    // reports after a move is set aside; the free board makes the move on the board as it was.
    const before = { placement: { e1: "K", h1: "R", e5: "P", d5: "p" } as const, lastMove: null };
    const castled = { e1: undefined, f1: "R", g1: "K" } as const; // what the drawn board reported
    const king = afterChange(before, { ...castled, e5: "P", d5: "p" }, ["e1", "g1"]);
    expect(king.placement).toEqual({ g1: "K", h1: "R", e5: "P", d5: "p" });
    expect(king.lastMove).toEqual(["e1", "g1"]);
    const pawn = afterChange(before, { e1: "K", h1: "R", d6: "P" }, ["e5", "d6"]);
    expect(pawn.placement).toEqual({ e1: "K", h1: "R", d6: "P", d5: "p" });
  });

  it("a piece dropped on shows its square; a piece taken off shows none", () => {
    const before = { placement: START_PLACEMENT, lastMove: ["e2", "e4"] as const };
    const dropped = afterChange(before, { ...START_PLACEMENT, d4: "Q" }, ["d4"]);
    expect(dropped).toEqual({ placement: { ...START_PLACEMENT, d4: "Q" }, lastMove: ["d4"] });
    const { a1: _gone, ...rest } = START_PLACEMENT;
    expect(afterChange(before, rest, null)).toEqual({ placement: rest, lastMove: null });
  });

  it("a picked piece clicked on a square stands there; clicked there again, it comes off", () => {
    const on = placePicked({}, "c3", "N");
    expect(on).toEqual({ placement: { c3: "N" }, lastMove: ["c3"] });
    expect(placePicked(on.placement, "c3", "N")).toEqual({ placement: {}, lastMove: null });
    // Another piece there is replaced.
    expect(placePicked({ c3: "b" }, "c3", "N").placement).toEqual({ c3: "N" });
  });
});

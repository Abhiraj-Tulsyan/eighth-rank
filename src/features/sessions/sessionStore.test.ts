// The teacher's side of a session on this computer (sessionStore.ts): the free board's changes and Undo.

import { makeSquare } from "chessops/util";
import { describe, expect, it } from "vitest";
import { currentFen } from "@/features/game/game";
import { placementFen } from "@/features/learn/vision/positionMemory";
import { boardOfFen } from "@/features/online/board";
import { START_PLACEMENT } from "./freeBoard";
import { useSessionStore } from "./sessionStore";

const store = useSessionStore.getState;
const fen = () => placementFen(store().board.placement);
const START = placementFen(START_PLACEMENT);

describe("a session's free board", () => {
  it("keeps the first 12 drawings, then frees a place when one is erased", () => {
    store().start();
    const circles = Array.from({ length: 12 }, (_, i) => ({ orig: makeSquare(i), brush: "green" }));
    const arrow = { orig: "a1", dest: "a2", brush: "red" } as const;
    store().setShapes(circles);
    store().setShapes([...circles, arrow]);
    expect(store().shapes).toEqual(circles);
    store().setShapes(circles.slice(1));
    store().setShapes([...store().shapes, arrow]);
    expect(store().shapes).toEqual([...circles.slice(1), arrow]);
  });

  it("starts on the usual position; Undo and Redo walk back and forth; a new change drops what was undone", () => {
    store().start();
    expect(fen()).toBe(START);
    store().change({}, ["e2", "e4"]);
    store().change({}, ["e4", "e5"]);
    const twice = fen();
    store().undo();
    expect(fen()).toBe("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR");
    expect(store().board.lastMove).toEqual(["e2", "e4"]);
    store().redo();
    expect(fen()).toBe(twice);
    store().undo();
    expect(fen()).toBe("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR");
    store().undo();
    expect(fen()).toBe(START);
    store().change({}, ["d2", "d4"]);
    expect(store().future).toEqual([]);
    store().redo(); // nothing to redo
    expect(fen()).toBe("rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR");
  });

  it("Clear board and Start position are changes Undo takes back; one that changes nothing is not kept", () => {
    store().start();
    store().clear();
    expect(store().board.placement).toEqual({});
    store().clear();
    expect(store().past).toHaveLength(1);
    store().startPosition();
    store().undo();
    expect(store().board.placement).toEqual({});
    store().undo();
    expect(fen()).toBe(START);
  });

  it("arrows go with any change of the board, as the drawn board drops them (else they came back later); Flip keeps them", () => {
    const arrow = [{ orig: "e2", dest: "e4", brush: "green" }] as const;
    store().start();
    for (const change of [
      () => store().change({}, ["e2", "e4"]),
      () => store().undo(),
      () => store().redo(),
      () => store().clear(),
      () => store().startPosition(),
    ]) {
      store().setShapes([...arrow]);
      change();
      expect(store().shapes).toEqual([]);
    }
    store().setShapes([...arrow]);
    store().flip();
    expect(store().shapes).toEqual(arrow);
  });

  it("places one piece per selection, even when the click removes a matching piece", () => {
    store().start();
    store().clear();
    store().pick("q");
    store().place("d5");
    expect(store().picked).toBeNull();
    store().place("c5");
    expect(store().board.placement).toEqual({ d5: "q" });
    store().pick("q");
    store().place("d5");
    expect(store().picked).toBeNull();
    expect(store().board.placement).toEqual({});
  });

  it("Flip turns the board and End session forgets the board and history", () => {
    store().start();
    store().clear();
    store().pick("q");
    store().place("d5");
    expect(store().board).toEqual({ placement: { d5: "q" }, lastMove: ["d5"] });
    store().flip();
    expect(store().orientation).toBe("black");
    store().end();
    expect(store().started).toBe(false);
    expect(fen()).toBe(START);
    expect(store().past).toEqual([]);
  });
});

describe("a session's Proper mode", () => {
  const play = (...moves: string[]) => {
    for (const uci of moves) expect(store().playProper(uci), uci).toBe(true);
  };
  const last = () => store().proper.game.moves.at(-1);
  function begin() {
    store().start();
    store().setTab("proper");
    store().assign("white", 1);
    store().assign("black", 2);
  }
  const request = (uci: string) => ({
    uci,
    revision: store().control.revision,
    fingerprint: boardOfFen(currentFen(store().proper.game)),
  });
  it("ignores delayed moves after the teacher moves, even after returning to the same position", () => {
    begin();
    const late = request("e2e4");
    play("d2d4");
    expect(store().studentMove(1, late)).toBe(false);
    expect(last()?.san).toBe("d4");
    store().selectProper("");
    expect(request("e2e4").fingerprint).toBe(late.fingerprint);
    expect(store().studentMove(1, late)).toBe(false);
    expect(last()).toBeUndefined();
    expect(store().studentMove(1, request("e2e4"))).toBe(true);
  });
  it("rejects a duplicate after the same turn and position recur, then accepts a fresh move", () => {
    begin();
    const move = request("g1f3");
    expect(store().studentMove(1, move)).toBe(true);
    expect(store().studentMove(1, move)).toBe(false);
    play("g8f6", "f3g1", "f6g8");
    expect(request("g1f3").fingerprint).toBe(move.fingerprint);
    expect(store().studentMove(1, move)).toBe(false);
    expect(store().proper.game.moves).toHaveLength(4);
    expect(store().studentMove(1, request("g1f3"))).toBe(true);
  });
  it("checks the seat, side, permission changes, fingerprint and rules before advancing the teacher's game", () => {
    begin();
    const move = request("e2e4");
    for (const id of [0, 2, 3]) expect(store().studentMove(id, move)).toBe(false);
    expect(store().studentMove(1, { ...move, fingerprint: "0000000000000000" })).toBe(false);
    expect(store().studentMove(1, request("e2e5"))).toBe(false);
    expect(store().studentMove(1, request("e7e5"))).toBe(false);
    store().assign("white", 2);
    expect(store().studentMove(1, request("e2e4"))).toBe(false);
    store().assign("white", 1);
    expect(store().studentMove(1, move)).toBe(false);
    expect(store().studentMove(1, request("e2e4"))).toBe(true);
    expect(store().studentMove(1, request("e7e5"))).toBe(false);
    expect(store().studentMove(2, request("e7e5"))).toBe(true);
    const next = request("d2d4");
    store().resetProper();
    expect(store().control).toMatchObject({ white: 0, black: 0 });
    store().assign("white", 1);
    expect(store().studentMove(1, next)).toBe(false);
    expect(store().studentMove(1, move)).toBe(false);
    store().end();
    expect(store().control).toMatchObject({ white: 0, black: 0 });
  });
  it("a still valid move survives Free demonstrations, drawings and orientation changes", () => {
    begin();
    const move = request("e2e4");
    store().assign("black", 0);
    store().assign("black", 2);
    store().setShapes([{ orig: "d3" }]);
    store().flip();
    store().setTab("free");
    store().clear();
    store().setShapes([{ orig: "b2" }]);
    expect(store().studentMove(1, move)).toBe(true);
    expect(store().studentMove(2, request("e7e5"))).toBe(true);
    expect(store().tab).toBe("free");
    expect(store().board.placement).toEqual({});
    expect(store().shapes).toEqual([{ orig: "b2" }]);
    store().setTab("proper");
    expect(store().orientation).toBe("black");
    expect(store().shapes).toEqual([]);
    expect(last()?.san).toBe("e5");
  });
  it("one student can play both colours, including promotion, but cannot play after mate", () => {
    begin();
    store().assign("black", 1);
    play("a2a4", "h7h5", "a4a5", "h5h4", "a5a6", "h4h3", "a6b7", "h3g2");
    expect(store().studentMove(1, request("b7a8"))).toBe(false);
    expect(store().studentMove(1, request("b7a8n"))).toBe(true);
    store().selectProper("");
    for (const m of ["f2f3", "e7e5", "g2g4", "d8h4"]) expect(store().studentMove(1, request(m))).toBe(true);
    expect(store().studentMove(1, request("e2e4"))).toBe(false);
    expect(store().proper.outcome?.kind).toBe("checkmate");
  });

  it("enforces turns, legal destinations, check and checkmate", () => {
    store().start();
    expect(store().playProper("e2e4")).toBe(false);
    store().setTab("proper");
    expect(store().playProper("e2e5")).toBe(false);
    play("f2f3");
    expect(store().playProper("d2d4")).toBe(false);
    play("e7e5", "g2g4", "d8h4");
    expect(last()?.san).toBe("Qh4#");
    expect(store().proper.outcome).toEqual({ kind: "checkmate", winner: "black" });
    expect(store().playProper("e2e4")).toBe(false);
    store().selectProper("f2f3 e7e5 g2g4");
    expect(store().proper.outcome).toBeNull();
    play("d8h4");
    expect(store().proper.outcome?.kind).toBe("checkmate");
  });

  it("replaces the old continuation only on a different legal move, including student moves", () => {
    begin();
    play("e2e4", "e7e5", "g1f3", "b8c6", "f1b5");
    const third = "e2e4 e7e5 g1f3";
    const fifth = `${third} b8c6 f1b5`;
    store().selectProper(third);
    expect(store().playProper("b8b6")).toBe(false);
    expect(store().studentMove(1, request("g8f6"))).toBe(false);
    play("b8c6");
    store().selectProper(fifth);
    expect(last()?.san).toBe("Bb5");
    store().selectProper(third);
    expect(store().studentMove(2, request("g8f6"))).toBe(true);
    expect(store().proper.tree.nodes[third]?.children).toEqual([`${third} g8f6`]);
    expect(store().proper.tree.nodes[fifth]).toBeUndefined();
    store().selectProper("");
    play("d2d4");
    expect(Object.keys(store().proper.tree.nodes)).toEqual(["", "d2d4"]);
  });

  it("keeps one Proper line independent of the Free board", () => {
    store().start();
    store().clear();
    store().flip();
    store().setShapes([{ orig: "a1", brush: "red" }]);
    store().setTab("proper");
    expect(store().orientation).toBe("white");
    expect(store().shapes).toEqual([]);
    play("e2e4", "e7e5", "g1f3");
    store().selectProper("e2e4");
    play("c7c5");
    expect(store().proper.tree.nodes.e2e4?.children).toEqual(["e2e4 c7c5"]);
    store().setShapes([{ orig: "b5", brush: "blue" }]);
    store().setTab("free");
    expect(fen()).toBe("8/8/8/8/8/8/8/8");
    expect(store().orientation).toBe("black");
    expect(store().shapes).toEqual([{ orig: "a1", brush: "red" }]);
    store().undo();
    store().setTab("proper");
    expect(last()?.san).toBe("c5");
    expect(store().shapes).toEqual([{ orig: "b5", brush: "blue" }]);
    store().selectProper("e2e4 e7e5 g1f3");
    expect(last()?.san).toBe("c5");
    store().selectProper("e2e4");
    expect(last()?.san).toBe("e4");
    expect(store().shapes).toEqual([]);
    store().resetProper();
    expect(store().proper.game.moves).toEqual([]);
    expect(fen()).toBe(START);
    play("d2d4");
    store().end();
    store().start();
    expect(store().proper.game.moves).toEqual([]);
    expect(store().tab).toBe("free");
  });

  it("handles en passant, castling and underpromotion using the game rules", () => {
    store().start();
    store().setTab("proper");
    play("e2e4", "a7a6", "e4e5", "d7d5");
    expect(last()?.fenAfter).toContain(" w KQkq d6 ");
    play("e5d6");
    expect(last()?.san).toBe("exd6");
    expect(last()?.fenAfter.split(" ")[0]).toBe("rnbqkbnr/1pp1pppp/p2P4/8/8/8/PPPP1PPP/RNBQKBNR");
    store().resetProper();
    play("e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "g8f6", "e1g1");
    expect(last()?.san).toBe("O-O");
    expect(last()?.fenAfter).toContain(" b kq - ");
    store().resetProper();
    play("a2a4", "h7h5", "a4a5", "h5h4", "a5a6", "h4h3", "a6b7", "h3g2");
    expect(store().playProper("b7a8")).toBe(false);
    play("b7a8n");
    expect(last()?.san).toBe("bxa8=N");
  });

  it("automatic repetition draws count only the selected line", () => {
    store().start();
    store().setTab("proper");
    const repeat = ["g1f3", "g8f6", "f3g1", "f6g8"];
    for (let n = 0; n < 3; n++) play(...repeat);
    expect(store().proper.outcome).toBeNull();
    play(...repeat);
    expect(store().proper.outcome?.kind).toBe("fivefoldRepetition");
    expect(store().playProper("e2e4")).toBe(false);
    store().selectProper(repeat.join(" "));
    play("e2e4");
    expect(store().proper.outcome).toBeNull();
  });
});

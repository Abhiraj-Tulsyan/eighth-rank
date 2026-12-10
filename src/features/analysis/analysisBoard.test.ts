import { beforeEach, describe, expect, it } from "vitest";
import { INITIAL_FEN } from "@/features/game/game";
import { useAnalysisBoard } from "./analysisBoard";
import { newTree, node, playLine, ROOT } from "./tree";

const board = () => useAnalysisBoard.getState();
const moves = (ucis: string[]) => {
  for (const uci of ucis) expect(board().play(uci)).toBe(true);
};

beforeEach(() => board().load(newTree()));

describe("analysis board", () => {
  it("lets both sides move, and refuses illegal moves", () => {
    moves(["e2e4", "e7e5"]);
    expect(board().current).toBe("e2e4 e7e5");
    expect(board().play("e1e3")).toBe(false); // a king moves one square (FIDE Article 3.8)
    expect(board().current).toBe("e2e4 e7e5");
  });

  it("a different move from an earlier position becomes a side line", () => {
    moves(["e2e4", "e7e5", "g1f3"]);
    board().select("e2e4");
    moves(["c7c5"]);
    expect(node(board().tree, "e2e4").children).toEqual(["e2e4 e7e5", "e2e4 c7c5"]);
    expect(board().current).toBe("e2e4 c7c5");
  });

  it("an engine line is added from the current position and its first move is shown", () => {
    moves(["e2e4"]);
    board().playLine(["e7e5", "g1f3", "b8c6"]);
    expect(board().current).toBe("e2e4 e7e5");
    board().toEnd();
    expect(board().current).toBe("e2e4 e7e5 g1f3 b8c6");
    board().playLine([]); // nothing to add: nothing changes
    expect(board().current).toBe("e2e4 e7e5 g1f3 b8c6");
  });

  it("steps back, forward, to the start and to the end", () => {
    moves(["d2d4", "d7d5", "c2c4"]);
    board().back();
    expect(board().current).toBe("d2d4 d7d5");
    board().forward();
    expect(board().current).toBe("d2d4 d7d5 c2c4");
    board().forward(); // already at the end
    expect(board().current).toBe("d2d4 d7d5 c2c4");
    board().toStart();
    expect(board().current).toBe(ROOT);
    board().back(); // already at the start
    expect(board().current).toBe(ROOT);
    board().toEnd();
    expect(board().current).toBe("d2d4 d7d5 c2c4");
  });

  it("selecting a move that is not there is ignored", () => {
    moves(["e2e4"]);
    board().select("a2a4");
    expect(board().current).toBe("e2e4");
  });

  it("flips the board", () => {
    expect(board().orientation).toBe("white");
    board().flip();
    expect(board().orientation).toBe("black");
    board().flip();
    expect(board().orientation).toBe("white");
  });

  it("promotes a side line to the main line", () => {
    moves(["e2e4", "e7e5"]);
    board().select("e2e4");
    moves(["c7c5"]);
    board().promote();
    expect(node(board().tree, "e2e4").children).toEqual(["e2e4 c7c5", "e2e4 e7e5"]);
  });

  it("deletes a move and what follows, and goes back one move", () => {
    moves(["e2e4", "e7e5", "g1f3"]);
    board().select("e2e4 e7e5");
    board().removeHere();
    expect(board().current).toBe("e2e4");
    expect(board().tree.nodes["e2e4 e7e5"]).toBeUndefined();
    expect(board().tree.nodes["e2e4 e7e5 g1f3"]).toBeUndefined();
    board().toStart();
    board().removeHere(); // the start position cannot be deleted
    expect(board().tree.nodes[ROOT]).toBeDefined();
  });

  it("loads a tree, its orientation and position; an unknown position falls back to the start", () => {
    const { tree } = playLine(newTree(), ROOT, ["e2e4", "e7e5"]);
    board().load(tree, "black", "e2e4");
    expect(board()).toMatchObject({ current: "e2e4", orientation: "black" });
    board().load(tree, "white", "h2h4");
    expect(board().current).toBe(ROOT);
    expect(node(board().tree, ROOT).fen).toBe(INITIAL_FEN);
  });
});

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { legalUciMoves } from "@/engine/testing/fakeEngine";
import { currentFen, newGame, playUci, positionFromFen } from "@/features/game/game";
import {
  continuation,
  type MoveTree,
  mainLineGame,
  movesTo,
  newTree,
  node,
  pathTo,
  play,
  playLine,
  promote,
  ROOT,
  remove,
  treeFromGame,
} from "./tree";

const sans = (tree: MoveTree, ids: string[]) => ids.map((id) => node(tree, id).move?.san);

describe("the move tree", () => {
  it("starts with just the start position", () => {
    const tree = newTree();
    expect(node(tree, ROOT).children).toEqual([]);
    expect(node(tree, ROOT).fen).toBe(newGame().startFen);
    expect(() => node(tree, "e2e4")).toThrow("no such position");
  });

  it("plays moves into a main line", () => {
    const { tree, ids } = playLine(newTree(), ROOT, ["e2e4", "e7e5", "g1f3"]);
    expect(sans(tree, ids)).toEqual(["e4", "e5", "Nf3"]);
    expect(continuation(tree, ROOT)).toEqual(ids);
    expect(movesTo(tree, ids[2] as string)).toEqual(["e2e4", "e7e5", "g1f3"]);
  });

  it("reuses a move that is already there, and adds a new one as a side line", () => {
    const main = playLine(newTree(), ROOT, ["e2e4", "e7e5", "g1f3"]);
    const e4 = main.ids[0] as string;
    const again = play(main.tree, e4, "e7e5");
    expect(again?.tree).toBe(main.tree); // nothing changed
    expect(again?.id).toBe(main.ids[1]);
    const side = play(main.tree, e4, "c7c5");
    if (!side) throw new Error("c5 must be legal");
    expect(node(side.tree, e4).children).toEqual([main.ids[1], side.id]); // the main line stays first
    expect(continuation(side.tree, ROOT)).toEqual(main.ids);
  });

  it("refuses illegal moves and stops a line at the first one", () => {
    expect(play(newTree(), ROOT, "e2e5")).toBeNull();
    const { ids } = playLine(newTree(), ROOT, ["e2e4", "e2e4", "g1f3"]);
    expect(ids).toHaveLength(1);
  });

  it("writes castling the standard way whatever form it came in", () => {
    const tree = newTree("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
    const kingTwo = play(tree, ROOT, "e1g1");
    const kingToRook = play(tree, ROOT, "e1h1");
    expect(kingTwo?.id).toBe("e1g1");
    expect(kingToRook?.id).toBe("e1g1"); // the same move, the same node
    expect(node(kingTwo?.tree as MoveTree, "e1g1").move?.san).toBe("O-O");
  });

  it("promotes a side line to the main line", () => {
    let { tree } = playLine(newTree(), ROOT, ["e2e4", "e7e5", "g1f3"]);
    const side = playLine(tree, "e2e4", ["c7c5", "g1f3"]);
    tree = promote(side.tree, side.ids[1] as string);
    expect(sans(tree, continuation(tree, ROOT))).toEqual(["e4", "c5", "Nf3"]);
    expect(node(tree, "e2e4").children).toHaveLength(2); // nothing lost
  });

  it("removes a position and everything after it, but never the start", () => {
    const { tree } = playLine(newTree(), ROOT, ["e2e4", "e7e5", "g1f3"]);
    const cut = remove(tree, "e2e4 e7e5");
    expect(Object.keys(cut.nodes).sort()).toEqual(["", "e2e4"]);
    expect(node(cut, "e2e4").children).toEqual([]);
    expect(remove(tree, ROOT)).toBe(tree);
  });

  it("turns a game into a tree and back", () => {
    let g = newGame();
    for (const u of ["d2d4", "g8f6", "c2c4", "e7e6"]) g = playUci(g, u) ?? g;
    const tree = treeFromGame(g);
    expect(currentFen(mainLineGame(tree))).toBe(currentFen(g));
    expect(mainLineGame(tree).moves.map((m) => m.san)).toEqual(["d4", "Nf6", "c4", "e6"]);
  });

  it("stays consistent under any sequence of moves, branches, promotions and removals (property test)", () => {
    const action = fc.record({
      kind: fc.constantFrom("play", "play", "play", "branch", "promote", "remove"),
      pick: fc.nat(),
    });
    fc.assert(
      fc.property(fc.array(action, { maxLength: 60 }), (actions) => {
        let tree = newTree();
        let at = ROOT;
        for (const { kind, pick } of actions) {
          const ids = Object.keys(tree.nodes);
          if (kind === "branch") at = ids[pick % ids.length] as string;
          else if (kind === "promote") tree = promote(tree, ids[pick % ids.length] as string);
          else if (kind === "remove") {
            tree = remove(tree, ids[pick % ids.length] as string);
            if (!tree.nodes[at]) at = ROOT;
          } else {
            const legal = legalUciMoves(positionFromFen(node(tree, at).fen));
            if (legal.length === 0) continue;
            const next = play(tree, at, legal[pick % legal.length] as string);
            if (next) ({ tree, id: at } = next);
          }
        }
        for (const n of Object.values(tree.nodes)) {
          // Every node can be reached by replaying its moves from the start.
          const replayed = movesTo(tree, n.id).reduce(
            (g, u) => playUci(g, u) ?? g,
            newGame(node(tree, ROOT).fen),
          );
          expect(currentFen(replayed)).toBe(n.fen);
          expect(movesTo(tree, n.id).join(" ")).toBe(n.id); // the id is the path of moves
          expect(pathTo(tree, n.id).at(-1) ?? ROOT).toBe(n.id);
          for (const c of n.children) expect(node(tree, c).parent).toBe(n.id);
          expect(new Set(n.children).size).toBe(n.children.length); // no duplicates
        }
      }),
      { numRuns: 150 },
    );
  });

  it("moves can be played past 50 moves without a capture: that draw is only a claim (FIDE 9.3)", () => {
    const tree = newTree("4k3/8/4K3/8/8/8/8/R7 w - - 100 80");
    const next = play(tree, ROOT, "a1a8");
    expect(next?.tree.nodes[next.id]?.move?.san).toBe("Ra8#");
  });
});

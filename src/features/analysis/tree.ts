/**
 * A tree of moves for the analysis board: from every position the first
 * continuation is the main line, the others are side lines (variations).
 * Pure functions on plain data; a node's id is the path of UCI moves that
 * reaches it, so the same moves always lead to the same node.
 */
import { type Game, newGame, type PlayedMove, playUci } from "@/features/game/game";

export const ROOT = "";

export interface TreeNode {
  id: string;
  parent: string | null;
  /** Continuations in order: the first is the main line. */
  children: string[];
  /** The move that led here (null for the start position). */
  move: PlayedMove | null;
  /** The position at this node. */
  fen: string;
}

export interface MoveTree {
  nodes: Readonly<Record<string, TreeNode>>;
}

const childId = (parent: string, uci: string) => (parent === ROOT ? uci : `${parent} ${uci}`);

export function newTree(fen?: string): MoveTree {
  const start = newGame(fen).startFen;
  return { nodes: { [ROOT]: { id: ROOT, parent: null, children: [], move: null, fen: start } } };
}

export function node(tree: MoveTree, id: string): TreeNode {
  const found = tree.nodes[id];
  if (!found) throw new Error(`no such position in the tree: "${id}"`);
  return found;
}

/**
 * Plays `uci` from node `at`. An existing continuation with that move is reused;
 * otherwise a new one is added (after the existing ones, so the main line stays).
 * Returns null if the move is illegal there.
 */
export function play(tree: MoveTree, at: string, uci: string): { tree: MoveTree; id: string } | null {
  const from = node(tree, at);
  const played = playUci(newGame(from.fen), uci, "fide")?.moves[0];
  if (!played) return null;
  const id = childId(at, played.uci);
  if (tree.nodes[id]) return { tree, id };
  const added: TreeNode = { id, parent: at, children: [], move: played, fen: played.fenAfter };
  return {
    tree: { nodes: { ...tree.nodes, [at]: { ...from, children: [...from.children, id] }, [id]: added } },
    id,
  };
}

/** Plays moves one after another from `at`, stopping at the first illegal one. Returns the ids added or reused. */
export function playLine(
  tree: MoveTree,
  at: string,
  ucis: readonly string[],
): { tree: MoveTree; ids: string[] } {
  let current = tree;
  let position = at;
  const ids: string[] = [];
  for (const uci of ucis) {
    const next = play(current, position, uci);
    if (!next) break;
    current = next.tree;
    position = next.id;
    ids.push(next.id);
  }
  return { tree: current, ids };
}

/** Node ids from the start to `id`, without the root. */
export function pathTo(tree: MoveTree, id: string): string[] {
  const path: string[] = [];
  for (let n: TreeNode | undefined = node(tree, id); n && n.parent !== null; n = tree.nodes[n.parent]) {
    path.unshift(n.id);
  }
  return path;
}

/** The game along the selected variation, including only moves up to this node. */
export function gameAt(tree: MoveTree, id: string): Game {
  return {
    startFen: node(tree, ROOT).fen,
    moves: pathTo(tree, id).flatMap((step) => node(tree, step).move ?? []),
  };
}

/** The moves (UCI) from the start to `id`: what the engine needs. */
export function movesTo(tree: MoveTree, id: string): string[] {
  return pathTo(tree, id).map((p) => node(tree, p).move?.uci ?? "");
}

/** The positions after `id` along main-line continuations (first children), to the end. */
export function continuation(tree: MoveTree, id: string): string[] {
  const ids: string[] = [];
  for (let n = node(tree, id); n.children[0] !== undefined; n = node(tree, n.children[0]))
    ids.push(n.children[0]);
  return ids;
}

/** Makes the side line containing `id` the main line at the point where it branches off. */
export function promote(tree: MoveTree, id: string): MoveTree {
  const nodes = { ...tree.nodes };
  let child = node(tree, id);
  while (child.parent !== null) {
    const parent = node(tree, child.parent);
    if (parent.children[0] !== child.id) {
      nodes[parent.id] = {
        ...parent,
        children: [child.id, ...parent.children.filter((c) => c !== child.id)],
      };
      break;
    }
    child = parent;
  }
  return { nodes };
}

/** Removes `id` and everything after it. The start position cannot be removed. */
export function remove(tree: MoveTree, id: string): MoveTree {
  const target = node(tree, id);
  if (target.parent === null) return tree;
  const nodes = { ...tree.nodes };
  const drop = (n: string) => {
    for (const c of node(tree, n).children) drop(c);
    delete nodes[n];
  };
  drop(id);
  const parent = node(tree, target.parent);
  nodes[parent.id] = { ...parent, children: parent.children.filter((c) => c !== id) };
  return { nodes };
}

/** A game as a tree: its moves become the main line. */
export function treeFromGame(game: Game): MoveTree {
  return playLine(
    newTree(game.startFen),
    ROOT,
    game.moves.map((m) => m.uci),
  ).tree;
}

/** The main line from the start, as a game (for saving or PGN). */
export function mainLineGame(tree: MoveTree): Game {
  const start = node(tree, ROOT).fen;
  return continuation(tree, ROOT).reduce<Game>((g, id) => {
    const uci = node(tree, id).move?.uci;
    return (uci && playUci(g, uci, "fide")) || g;
  }, newGame(start));
}

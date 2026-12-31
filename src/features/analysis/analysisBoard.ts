/**
 * The analysis board: a move tree, the position being looked at, and which
 * way the board faces. Kept while the app runs, so leaving the page and coming
 * back keeps the exploration.
 */
import { create } from "zustand";
import type { Color } from "@/features/game/game";
import { continuation, type MoveTree, newTree, node, play, playLine, promote, ROOT, remove } from "./tree";

interface AnalysisBoardState {
  tree: MoveTree;
  /** The node shown on the board. */
  current: string;
  orientation: Color;
  /** The moves as a game was opened here (openInAnalysis.ts): the same as `tree` until they are changed. */
  opened: MoveTree | null;
  /** Plays a move from the current position (a new side line if it is new). False if illegal. */
  play(uci: string): boolean;
  /** Adds a whole line (an engine line) from the current position and shows its first move. */
  playLine(ucis: readonly string[]): void;
  select(id: string): void;
  back(): void;
  forward(): void;
  toStart(): void;
  toEnd(): void;
  flip(): void;
  /** Makes the side line through the current position the main line. */
  promote(): void;
  /** Deletes the current position and everything after it, and goes back one move. */
  removeHere(): void;
  /** Starts over with `tree` (a loaded game or position). */
  load(tree: MoveTree, orientation?: Color, current?: string): void;
}

export const useAnalysisBoard = create<AnalysisBoardState>()((set, get) => ({
  tree: newTree(),
  current: ROOT,
  orientation: "white",
  opened: null,

  play(uci) {
    const { tree, current } = get();
    const next = play(tree, current, uci);
    if (!next) return false;
    set({ tree: next.tree, current: next.id });
    return true;
  },

  playLine(ucis) {
    const { tree, current } = get();
    const { tree: next, ids } = playLine(tree, current, ucis);
    if (ids[0] !== undefined) set({ tree: next, current: ids[0] });
  },

  select(id) {
    if (get().tree.nodes[id]) set({ current: id });
  },

  back() {
    const parent = node(get().tree, get().current).parent;
    if (parent !== null) set({ current: parent });
  },

  forward() {
    const next = node(get().tree, get().current).children[0];
    if (next !== undefined) set({ current: next });
  },

  toStart() {
    set({ current: ROOT });
  },

  toEnd() {
    const rest = continuation(get().tree, get().current);
    const last = rest.at(-1);
    if (last !== undefined) set({ current: last });
  },

  flip() {
    set((s) => ({ orientation: s.orientation === "white" ? "black" : "white" }));
  },

  promote() {
    set((s) => ({ tree: promote(s.tree, s.current) }));
  },

  removeHere() {
    const { tree, current } = get();
    const parent = node(tree, current).parent;
    if (parent === null) return;
    set({ tree: remove(tree, current), current: parent });
  },

  load(tree, orientation = "white", current = ROOT) {
    set({ tree, current: tree.nodes[current] ? current : ROOT, orientation });
  },
}));

/** The teacher owns both boards and checks student moves against the Proper game. */
import type { DrawShape } from "@lichess-org/chessground/draw";
import { create } from "zustand";
import type { Score } from "@/engine/uciInfo";
import type { MoveQuality, PositionEval } from "@/features/analysis/moveQuality";
import { gameAt, type MoveTree, newTree, node, play, ROOT, remove } from "@/features/analysis/tree";
import {
  type Color,
  currentFen,
  currentPosition,
  outcomeOf,
  type PlayedMove,
  type SquareName,
} from "@/features/game/game";
import { type PieceCode, type Placement, placementFen } from "@/features/learn/vision/positionMemory";
import { boardOfFen } from "@/features/online/board";
import type { SessionControl, SessionMove, SessionPosition } from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";
import { afterChange, type FreeBoard, placePicked, START_PLACEMENT } from "./freeBoard";

/** At most this many students in one session (owner, 2026-12-15). */
export const MAX_STUDENTS = 10;
/** Circles and arrows share one limit, also checked before sending or applying a packet. */
export const MAX_ANNOTATIONS = 12;
/** Undo goes back this many changes at most. */
const UNDO_STEPS = 200;

export type SessionTab = "free" | "proper";

/** A student keeps their colours between turns, even while watching Free mode. */
export function assignedColours(me: number | null, control: SessionControl | null | undefined) {
  if (!me || !control) return null;
  if (control.white === me) return control.black === me ? "both colours" : "White";
  return control.black === me ? "Black" : null;
}

function properLine(tree: MoveTree, current: string) {
  const game = gameAt(tree, current);
  return {
    tree,
    current,
    game,
    outcome: outcomeOf(game, "fide"),
    score: null as Score | null,
    quality: null as MoveQuality | null,
  };
}

interface SessionState {
  /** The board has been initialized for a session. */
  started: boolean;
  /** The displayed tab. Students can look back without moving the teacher. */
  tab: SessionTab;
  /** Set only on a student's device, even while viewing the other tab. */
  teacherTab: SessionTab | null;
  /** Only the teacher keeps a move tree. Students follow the selected position. */
  proper: ReturnType<typeof properLine>;
  /** Finished engine results for this teacher's move tree only. */
  properEvals: Record<string, PositionEval>;
  studentProper: SessionPosition | null;
  studentMoves: string[];
  /** A student's local display until the teacher sends a new turn. */
  pendingMove: PlayedMove | null;
  shareEval: boolean;
  shareMarks: boolean;
  showTopMoves: boolean;
  inactive: Pick<SessionState, "shapes" | "orientation" | "annotationOverflow">;
  control: SessionControl;
  assign(side: Color, id: number): void;
  studentMove(id: number, proposal: SessionMove): boolean;
  playProper(uci: string): boolean;
  selectProper(id: string): void;
  resetProper(): void;
  board: FreeBoard;
  /** Earlier boards, newest last (Undo), and boards undone, next first (Redo). */
  past: FreeBoard[];
  future: FreeBoard[];
  orientation: Color;
  /** The piece to place with the next click, then normal moves resume. */
  picked: PieceCode | null;
  /**
   * The arrows and circles on the board (drawn with the right button). A change
   * of the board takes them away, as the drawn board does (chessground drops
   * them with a new position); Flip keeps them.
   */
  shapes: DrawShape[];
  annotationOverflow: boolean;
  start(): void;
  end(): void;
  setTab(tab: SessionTab): void;
  change(reported: Placement, moved: readonly SquareName[] | null): void;
  place(square: SquareName): void;
  pick(code: PieceCode | null): void;
  startPosition(): void;
  clear(): void;
  flip(): void;
  undo(): void;
  redo(): void;
  setShapes(shapes: DrawShape[]): void;
}

const unmarked = () => ({ shapes: [] as DrawShape[], annotationOverflow: false });

/** Swap the two views on a manual tab change or when following the teacher. */
export function switchTab(state: SessionState, tab: SessionTab) {
  if (tab === state.tab) return {};
  const { inactive, orientation, shapes, annotationOverflow } = state;
  return { tab, ...inactive, inactive: { orientation, shapes, annotationOverflow } };
}

const fresh = () => ({
  started: false,
  tab: "free" as SessionTab,
  proper: properLine(newTree(), ROOT),
  teacherTab: null,
  studentProper: null,
  studentMoves: [],
  pendingMove: null,
  control: { white: 0, black: 0, revision: 0 },
  properEvals: {},
  shareEval: false,
  shareMarks: false,
  showTopMoves: false,
  inactive: { orientation: "white" as Color, ...unmarked() },
  board: { placement: START_PLACEMENT, lastMove: null },
  past: [] as FreeBoard[],
  future: [] as FreeBoard[],
  orientation: "white" as Color,
  picked: null,
  ...unmarked(),
});

const same = (a: FreeBoard, b: FreeBoard) =>
  placementFen(a.placement) === placementFen(b.placement) &&
  (a.lastMove ?? []).join() === (b.lastMove ?? []).join();

export const useSessionStore = create<SessionState>()((set, get) => {
  /** A change of the board: the board before it is kept for Undo, and what was undone is gone. */
  const commit = (next: FreeBoard) => {
    const { board, past } = get();
    if (same(next, board)) return;
    set({ board: next, past: [...past, board].slice(-UNDO_STEPS), future: [], ...unmarked(), picked: null });
  };
  // The same position can return after Back or a repetition. Each visit
  // gets its own revision, independent of drawings, engine results and time.
  const advance = (uci: string) => {
    const { proper, control, tab, inactive } = get();
    if (proper.outcome) return false;
    const next = play(proper.tree, proper.current, uci);
    if (!next) return false;
    // Sessions keeps one line. Replaying the same move preserves Forward.
    const old = node(proper.tree, proper.current).children[0];
    const tree = old && old !== next.id ? remove(next.tree, old) : next.tree;
    set({
      proper: properLine(tree, next.id),
      control: { ...control, revision: control.revision + 1 },
      ...(tab === "proper" ? unmarked() : { inactive: { ...inactive, ...unmarked() } }),
    });
    return true;
  };
  return {
    ...fresh(),
    start: () => set({ ...fresh(), started: true }),
    end: () => set(fresh()),
    setTab: (tab) => set(switchTab(get(), tab)),
    assign: (side, id) => {
      const { started, teacherTab, control, proper } = get();
      if (!started || teacherTab || control[side] === id) return;
      // Changing Black's seat while White thinks cannot invalidate White's move.
      const revision = control.revision + Number(currentPosition(proper.game).turn === side);
      set({ control: { ...control, [side]: id, revision } });
    },
    studentMove: (id, proposal) => {
      const { started, teacherTab, proper, control } = get();
      if (
        !started ||
        teacherTab ||
        id <= 0 ||
        control[currentPosition(proper.game).turn] !== id ||
        proposal.revision !== control.revision ||
        proposal.fingerprint !== boardOfFen(currentFen(proper.game))
      )
        return false;
      return advance(proposal.uci);
    },
    playProper: (uci) => {
      const { started, tab, teacherTab } = get();
      return started && tab === "proper" && !teacherTab && advance(uci);
    },
    selectProper: (id) => {
      const { proper, tab, teacherTab, control } = get();
      if (tab !== "proper" || teacherTab || proper.current === id || !proper.tree.nodes[id]) return;
      set({
        proper: properLine(proper.tree, id),
        control: { ...control, revision: control.revision + 1 },
        ...unmarked(),
      });
    },
    resetProper: () => {
      const { tab, teacherTab, control } = get();
      if (tab === "proper" && !teacherTab)
        set({
          proper: properLine(newTree(), ROOT),
          properEvals: {},
          control: { white: 0, black: 0, revision: control.revision + 1 },
          ...unmarked(),
        });
    },
    change: (reported, moved) => commit(afterChange(get().board, reported, moved)),
    place: (square) => {
      const code = get().picked;
      if (code) commit(placePicked(get().board.placement, square, code));
    },
    pick: (code) => set({ picked: code }),
    startPosition: () => commit({ placement: START_PLACEMENT, lastMove: null }),
    clear: () => commit({ placement: {}, lastMove: null }),
    flip: () => set({ orientation: get().orientation === "white" ? "black" : "white" }),
    undo: () => {
      const { past, board, future } = get();
      const previous = past.at(-1);
      if (previous)
        set({ board: previous, past: past.slice(0, -1), future: [board, ...future], ...unmarked() });
    },
    redo: () => {
      const { past, board, future } = get();
      const [next, ...rest] = future;
      if (next) set({ board: next, past: [...past, board], future: rest, ...unmarked() });
    },
    // Chessground mutates its array when a drawing is added. Return a fresh
    // copy so the editor also drops an extra drawing at the limit.
    setShapes: (shapes) => {
      const annotationOverflow = shapes.length > MAX_ANNOTATIONS;
      set({ shapes: annotationOverflow ? [...get().shapes] : [...shapes], annotationOverflow });
    },
  };
});

onTestReset(() => useSessionStore.setState(fresh()));

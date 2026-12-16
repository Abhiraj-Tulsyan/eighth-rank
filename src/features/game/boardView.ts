/**
 * What the board shows: the live game, an earlier position of it, or an
 * engine line branching off the current position. Viewing never changes the
 * game: moves can only be made on the live position.
 */
import { parseUci } from "chessops";
import { normalizeMove } from "chessops/chess";
import { makeFen } from "chessops/fen";
import { makeSanAndPlay } from "chessops/san";
import { create } from "zustand";
import { currentFen, type Game, positionFromFen, type SquareName } from "./game";

/** An engine line being looked at, branching off `baseFen`. */
export interface LinePreview {
  baseFen: string;
  /** The line in UCI, and the same moves in SAN. */
  moves: string[];
  sans: string[];
  /** Moves of the line shown: 1 = after its first move … moves.length = its end. */
  step: number;
  /** Which engine line it was (1 = best). */
  multipv: number;
}

interface BoardViewState {
  /** Number of the game's moves shown; null = the live position. */
  ply: number | null;
  line: LinePreview | null;
  showPly(ply: number | null): void;
  openLine(baseFen: string, uciMoves: readonly string[], multipv: number): void;
  closeLine(): void;
  reset(): void;
}

export const useBoardView = create<BoardViewState>()((set) => ({
  ply: null,
  line: null,
  showPly(ply) {
    set({ ply, line: null });
  },
  openLine(baseFen, uciMoves, multipv) {
    const { moves, sans } = playableLine(baseFen, uciMoves);
    if (moves.length === 0) return;
    set({ line: { baseFen, moves, sans, step: 1, multipv } });
  },
  closeLine() {
    set({ line: null });
  },
  reset() {
    set({ ply: null, line: null });
  },
}));

/** The legal prefix of a line, in UCI and SAN. */
export function playableLine(
  baseFen: string,
  uciMoves: readonly string[],
): { moves: string[]; sans: string[]; fen: string } {
  const pos = positionFromFen(baseFen);
  const moves: string[] = [];
  const sans: string[] = [];
  for (const uci of uciMoves) {
    const parsed = parseUci(uci);
    if (!parsed) break;
    const move = normalizeMove(pos, parsed);
    if (!pos.isLegal(move)) break;
    moves.push(uci);
    sans.push(makeSanAndPlay(pos, move));
  }
  return { moves, sans, fen: makeFen(pos.toSetup()) };
}

export interface ShownPosition {
  fen: string;
  lastMove: [SquareName, SquareName] | undefined;
  /** True when this is the live game position (the only one you can move in). */
  live: boolean;
  /** The game ply shown (moves played up to here). */
  ply: number;
}

/** The position the board shows for `game` and the current view. */
export function shownPosition(game: Game, view: Pick<BoardViewState, "ply" | "line">): ShownPosition {
  const total = game.moves.length;
  if (view.line) {
    const pos = positionFromFen(view.line.baseFen);
    let lastMove: ShownPosition["lastMove"];
    for (const uci of view.line.moves.slice(0, view.line.step)) {
      const parsed = parseUci(uci);
      if (!parsed) break;
      pos.play(normalizeMove(pos, parsed));
      lastMove = [uci.slice(0, 2) as SquareName, uci.slice(2, 4) as SquareName];
    }
    return { fen: makeFen(pos.toSetup()), lastMove, live: false, ply: total };
  }
  const ply = view.ply === null ? total : Math.max(0, Math.min(total, view.ply));
  const move = game.moves[ply - 1];
  return {
    fen: ply === total ? currentFen(game) : (move?.fenAfter ?? game.startFen),
    lastMove: move ? [move.from, move.to] : undefined,
    live: ply === total,
    ply,
  };
}

export type Step = "first" | "back" | "forward" | "last";

const STEP_KEYS: Record<string, Step> = {
  ArrowLeft: "back",
  ArrowRight: "forward",
  Home: "first",
  End: "last",
};

/** Whether a key press belongs to something else than the board: a text box, a slider, an open window, menu or list. */
export function keyIsForOthers(e: KeyboardEvent): boolean {
  const target = e.target instanceof Element ? e.target : null;
  return (
    target?.closest("input, textarea, [role=slider], [role=dialog], [role=menu], [role=listbox]") != null
  );
}

/** The step Left, Right, Home or End asks for (as the buttons under the board); null for any other key. */
export function stepOfKey(key: string): Step | null {
  return STEP_KEYS[key] ?? null;
}

/** Moves the view one step (or to an end), through the engine line when one is open. */
export function stepView(game: Game, step: Step): void {
  const { ply, line } = useBoardView.getState();
  if (line) {
    const target = { first: 1, back: line.step - 1, forward: line.step + 1, last: line.moves.length }[step];
    if (target < 1) {
      useBoardView.getState().closeLine();
      return;
    }
    useBoardView.setState({ line: { ...line, step: Math.min(line.moves.length, target) } });
    return;
  }
  const total = game.moves.length;
  const current = ply ?? total;
  const target = { first: 0, back: current - 1, forward: current + 1, last: total }[step];
  const clamped = Math.max(0, Math.min(total, target));
  useBoardView.getState().showPly(clamped === total ? null : clamped);
}

/** Whether each step button can do anything right now. */
export function stepsAvailable(
  game: Game,
  view: Pick<BoardViewState, "ply" | "line">,
): Record<Step, boolean> {
  if (view.line) {
    return {
      first: view.line.step > 1,
      back: true,
      forward: view.line.step < view.line.moves.length,
      last: view.line.step < view.line.moves.length,
    };
  }
  const total = game.moves.length;
  const current = view.ply ?? total;
  return { first: current > 0, back: current > 0, forward: current < total, last: current < total };
}

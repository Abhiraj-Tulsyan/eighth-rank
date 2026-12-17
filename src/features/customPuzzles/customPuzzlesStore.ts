/**
 * Puzzles → Made by you: the puzzles you made, the one on the board (shown
 * from the list, or open to solve), and the editor's draft (kept while the
 * app runs, so leaving the tab and coming back finds it as it was).
 *
 * Making a puzzle has two steps: set up the position (editor.ts), then play
 * the solution on it (solution.ts) and give it a name. Saving sends it to
 * the database (db/custom_puzzles.rs).
 */
import { create, type StateCreator } from "zustand";
import { useAnalysisBoard } from "@/features/analysis/analysisBoard";
import { node } from "@/features/analysis/tree";
import type { Color, SquareName } from "@/features/game/game";
import { positionFromFen } from "@/features/game/game";
import { type CustomPuzzle_Serialize as CustomPuzzle, commands } from "@/lib/bindings";
import {
  type CastlingRight,
  cleared,
  clickWithPiece,
  type EditorSetup,
  EMPTY_SETUP,
  editorFen,
  type PieceCode,
  type Placement,
  readyFen,
  setupFromFen,
  startingSetup,
  withCastling,
  withEpSquare,
  withPlacement,
  withTurn,
} from "./editor";
import { puzzleProblem, toInput } from "./puzzleFormat";
import { addMove, takeBack } from "./solution";

export type { CustomPuzzle };

/** A name is 1 to 60 characters; a note at most 200 (as the database keeps them). */
export const MAX_NAME = 60;
export const MAX_NOTE = 200;

export type Stage = "position" | "solution";

/** Made by you shows the list of your puzzles, or one of them to solve. */
export type View = "list" | "solve";

const SETUP_UNDO_LIMIT = 200;

/** The help shown while the solution is played: the engine runs only while one is on. */
export interface Help {
  evalBar: boolean;
  lines: boolean;
  marks: boolean;
}

export interface Draft {
  /** The puzzle being changed; null for a new one. */
  id: string | null;
  stage: Stage;
  setup: EditorSetup;
  past: Pick<Draft, "setup" | "orientation" | "solution" | "solutionCleared" | "fen">[];
  /** The palette's piece that clicks put on squares (null: pieces are dragged). */
  picked: PieceCode | null;
  orientation: Color;
  /** The position the solution was played on (null: none yet). */
  fen: string | null;
  /** UCI moves from `fen`: the solver's, the reply, … */
  solution: string[];
  name: string;
  note: string;
  /** Something was changed since it was opened (asks before it is left). */
  changed: boolean;
  /** Said once on the position step: the position changed, so the solution was cleared. */
  solutionCleared: boolean;
  saving: boolean;
  error: string | null;
}

interface CustomPuzzlesState {
  /** Newest first; null until loaded. */
  puzzles: CustomPuzzle[] | null;
  loadError: string | null;
  /** The puzzle on the board: the newest, until another is opened. */
  trying: string | null;
  /** The list, or the puzzle on the board to solve. */
  view: View;
  /** Said once after a save, over the puzzle just saved. */
  saved: string | null;
  /** The editor, while it is open. */
  draft: Draft | null;
  help: Help;
  load(): Promise<void>;
  /** Opens the editor on an empty board. */
  startNew(): void;
  /** Opens the editor on a puzzle you made, at its solution. */
  edit(puzzle: CustomPuzzle): void;
  /** Leaves the editor without saving. */
  close(): void;
  /** Opens a puzzle to solve. */
  open(id: string): void;
  /** Back to the list (the puzzle stays on the board). */
  showList(): void;
  // The position.
  pick(code: PieceCode | null): void;
  place(square: SquareName): void;
  setPlacement(placement: Placement): void;
  undoSetup(): void;
  clear(): void;
  startFrom(from: "start" | "analysis"): void;
  /** Loads a FEN; returns why not, in plain words, or null when it was loaded. */
  loadFen(text: string): string | null;
  setTurn(turn: Color): void;
  setCastling(right: CastlingRight, allowed: boolean): void;
  setEpSquare(square: SquareName | null): void;
  flip(): void;
  /** On to the solution (only for a legal position). A changed position clears the solution. */
  toSolution(): void;
  toPosition(): void;
  // The solution.
  play(uci: string): boolean;
  takeBack(): void;
  restart(): void;
  setName(name: string): void;
  setNote(note: string): void;
  setHelp(help: Partial<Help>): void;
  /** Saves the draft; afterwards the puzzle is open to solve. False if it was not saved. */
  save(): Promise<boolean>;
  remove(id: string): Promise<boolean>;
}

function message(err: unknown): string {
  if (typeof err === "object" && err !== null && "message" in err) return String(err.message);
  return String(err);
}

function newDraft(setup: EditorSetup): Draft {
  return {
    id: null,
    stage: "position",
    setup,
    past: [],
    picked: null,
    orientation: setup.turn,
    fen: null,
    solution: [],
    name: "",
    note: "",
    changed: false,
    solutionCleared: false,
    saving: false,
    error: null,
  };
}

/** Why the draft cannot be saved yet, in plain words; null when it can. */
export function saveProblem(draft: Draft): string | null {
  if (!draft.fen) return "Set up the position first.";
  const problem = puzzleProblem(draft.fen, draft.solution);
  if (problem) return problem;
  const name = draft.name.trim();
  if (!name) return "Give the puzzle a name.";
  if ([...name].length > MAX_NAME) return `A name is at most ${MAX_NAME} characters.`;
  if ([...draft.note.trim()].length > MAX_NOTE) return `A note is at most ${MAX_NOTE} characters.`;
  return null;
}

const editorState: StateCreator<CustomPuzzlesState> = (set, get) => {
  /** Changes the open draft (nothing when the editor is closed). */
  const update = (change: (d: Draft) => Partial<Draft>, changed = true) =>
    set((s) =>
      s.draft ? { draft: { ...s.draft, ...change(s.draft), ...(changed ? { changed } : {}) } } : {},
    );
  /** Changes the position; a solution played on another position no longer fits it, so it goes. */
  const setSetup = (change: (setup: EditorSetup) => EditorSetup) => {
    const d = get().draft;
    if (d?.stage !== "position") return;
    const setup = change(d.setup);
    const next = editorFen(setup);
    if (next === editorFen(d.setup)) return;
    // A position edit can invalidate a whole solution. Undo restores it too,
    // without reverting a name or note entered on the next step.
    const previous = {
      setup: d.setup,
      orientation: d.orientation,
      fen: d.fen,
      solution: d.solution,
      solutionCleared: d.solutionCleared,
    };
    const stale = d.fen !== null && d.solution.length > 0 && next !== d.fen;
    update(() => ({
      setup,
      past: [...d.past.slice(1 - SETUP_UNDO_LIMIT), previous],
      error: null,
      ...(stale ? { solution: [], solutionCleared: true } : {}),
    }));
  };

  return {
    puzzles: null,
    loadError: null,
    trying: null,
    view: "list",
    saved: null,
    draft: null,
    help: { evalBar: true, lines: true, marks: true },

    async load() {
      try {
        const puzzles = await commands.customPuzzlesList();
        set((s) => {
          // The puzzle tried stays on the board; otherwise the newest one is, in the list.
          const kept = puzzles.some((p) => p.id === s.trying);
          return {
            puzzles,
            loadError: null,
            trying: kept ? s.trying : (puzzles[0]?.id ?? null),
            view: kept ? s.view : "list",
          };
        });
      } catch (err) {
        set({ puzzles: [], loadError: `Your puzzles could not be loaded: ${message(err)}` });
      }
    },

    startNew() {
      set({ draft: newDraft(EMPTY_SETUP), saved: null });
    },

    edit(puzzle) {
      const setup = setupFromFen(puzzle.fen);
      set({
        saved: null,
        draft: {
          ...newDraft(setup),
          id: puzzle.id,
          stage: "solution",
          orientation: positionFromFen(puzzle.fen).turn,
          fen: puzzle.fen,
          solution: [...puzzle.solution.line],
          name: puzzle.name,
          note: puzzle.note ?? "",
        },
      });
    },

    close() {
      set({ draft: null });
    },

    open(id) {
      set({ trying: id, view: "solve", saved: null });
    },

    showList() {
      set({ view: "list", saved: null });
    },

    pick(code) {
      update((d) => ({ picked: d.picked === code ? null : code }), false);
    },

    place(square) {
      const picked = get().draft?.picked;
      if (!picked) return;
      setSetup((setup) => withPlacement(setup, clickWithPiece(setup.placement, square, picked)));
    },

    setPlacement(placement) {
      setSetup((setup) => withPlacement(setup, placement));
    },

    undoSetup() {
      const draft = get().draft;
      const previous = draft?.past.at(-1);
      if (draft?.stage !== "position" || !previous) return;
      update(() => ({ ...previous, past: draft.past.slice(0, -1), error: null }));
    },

    clear() {
      setSetup(cleared);
    },

    startFrom(from) {
      if (from === "start") {
        setSetup(() => startingSetup());
        return;
      }
      const { tree, current } = useAnalysisBoard.getState();
      setSetup(() => setupFromFen(node(tree, current).fen));
      update(() => ({ orientation: useAnalysisBoard.getState().orientation }));
    },

    loadFen(text) {
      try {
        const setup = setupFromFen(text);
        setSetup(() => setup);
        update(() => ({ orientation: setup.turn }));
        return null;
      } catch (err) {
        return message(err);
      }
    },

    setTurn(turn) {
      setSetup((setup) => withTurn(setup, turn));
    },

    setCastling(right, allowed) {
      setSetup((setup) => withCastling(setup, right, allowed));
    },

    setEpSquare(square) {
      setSetup((setup) => withEpSquare(setup, square));
    },

    flip() {
      update((d) => ({ orientation: d.orientation === "white" ? "black" : "white" }), false);
    },

    toSolution() {
      const draft = get().draft;
      if (!draft) return;
      const fen = readyFen(draft.setup);
      if (!fen) return;
      const same = draft.fen === fen;
      update(
        () => ({
          stage: "solution",
          picked: null,
          fen,
          solution: same ? draft.solution : [],
          solutionCleared: false,
          orientation: positionFromFen(fen).turn,
        }),
        draft.changed,
      );
    },

    toPosition() {
      const draft = get().draft;
      if (!draft) return;
      update(() => ({ stage: "position", error: null, solutionCleared: false }), draft.changed);
    },

    play(uci) {
      const draft = get().draft;
      if (!draft?.fen) return false;
      const moves = addMove(draft.fen, draft.solution, uci);
      if (!moves) return false;
      update(() => ({ solution: moves, error: null }));
      return true;
    },

    takeBack() {
      update((d) => ({ solution: takeBack(d.solution), error: null }));
    },

    restart() {
      update(() => ({ solution: [], error: null }));
    },

    setName(name) {
      update(() => ({ name, error: null }));
    },

    setNote(note) {
      update(() => ({ note, error: null }));
    },

    setHelp(help) {
      set((s) => ({ help: { ...s.help, ...help } }));
    },

    async save() {
      const draft = get().draft;
      if (!draft || draft.saving) return false;
      const problem = saveProblem(draft);
      if (problem) {
        update(() => ({ error: problem }), draft.changed);
        return false;
      }
      update(() => ({ saving: true, error: null }), draft.changed);
      const input = toInput({
        name: draft.name,
        note: draft.note,
        fen: draft.fen as string,
        line: draft.solution,
      });
      try {
        const saved = draft.id
          ? await commands.customPuzzlesUpdate(draft.id, input)
          : await commands.customPuzzlesCreate(input);
        set({ draft: null, trying: saved.id, view: "solve", saved: saved.id });
        await get().load();
        return true;
      } catch (err) {
        update(
          () => ({ saving: false, error: `The puzzle could not be saved: ${message(err)}` }),
          draft.changed,
        );
        return false;
      }
    },

    async remove(id) {
      try {
        await commands.customPuzzlesDelete(id);
        set((s) => (s.trying === id ? { trying: null, view: "list", saved: null } : { saved: null }));
        await get().load();
        return true;
      } catch (err) {
        set({ loadError: `The puzzle could not be deleted: ${message(err)}` });
        return false;
      }
    },
  };
};

export const useCustomPuzzlesStore = create(editorState);
// A lesson draft must never replace unfinished work in Made by you.
export const useRoundEditor = create(editorState);

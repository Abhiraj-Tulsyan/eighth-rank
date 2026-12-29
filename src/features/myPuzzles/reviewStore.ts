/**
 * The review of the game just played against the computer: started from the
 * game-over card (or by itself at the end of a game, if the setting says so),
 * shown in a window over the board, and closed with it. Its engine runs only
 * while the review is open.
 */
import type { Color } from "chessops";
import { create } from "zustand";
import type { Game } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { commands, type SaveReport } from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";
import { type Analyser, createAnalyser } from "./analyser";
import { localDay } from "./days";
import { useMyPuzzlesStore } from "./myPuzzlesStore";
import { type Moment, type PuzzleSource, type ReviewProgress, reviewGame, toNewPuzzle } from "./review";

export type ReviewPhase = "closed" | "analysing" | "ready" | "saving" | "saved" | "error";

interface ReviewState {
  phase: ReviewPhase;
  /** The game being reviewed (null when closed), and the side you played. */
  game: Game | null;
  you: Color;
  progress: ReviewProgress | null;
  moments: Moment[];
  /** Plies of the moments ticked to become puzzles. */
  chosen: number[];
  error: string | null;
  saved: SaveReport | null;
  open(game: Game, you: Color, source: PuzzleSource): void;
  close(): void;
  toggle(ply: number): void;
  save(): Promise<void>;
}

/** The running review's engine and its generation (a closed or newer review ignores older results). */
let running: { analyser: Analyser | null; generation: number; source: PuzzleSource | null; engine: string } =
  {
    analyser: null,
    generation: 0,
    source: null,
    engine: "",
  };
onTestReset(() => {
  void running.analyser?.close();
  running = { analyser: null, generation: 0, source: null, engine: "" };
});

function message(err: unknown): string {
  if (typeof err === "object" && err !== null && "message" in err) return String(err.message);
  return String(err);
}

function stopEngine(): void {
  const analyser = running.analyser;
  running.analyser = null;
  void analyser?.close().catch(() => undefined);
}

export const useReviewStore = create<ReviewState>()((set, get) => ({
  phase: "closed",
  game: null,
  you: "white",
  progress: null,
  moments: [],
  chosen: [],
  error: null,
  saved: null,

  open(game, you, source) {
    if (get().game === game && get().phase !== "closed" && get().phase !== "error") return; // already open
    stopEngine();
    const generation = running.generation + 1;
    const analyser = createAnalyser();
    running = { analyser, generation, source, engine: "" };
    set({ phase: "analysing", game, you, progress: null, moments: [], chosen: [], error: null, saved: null });
    const current = () => running.generation === generation;
    reviewGame(game, you, analyser, {
      onProgress: (progress) => {
        if (current()) set({ progress });
      },
    })
      .then((moments) => {
        if (!current()) return;
        running.engine = analyser.name ?? "Stockfish";
        set({
          phase: "ready",
          moments,
          // Every moment that makes a puzzle starts ticked.
          chosen: moments.filter((m) => m.puzzle).map((m) => m.ply),
        });
      })
      .catch((err: unknown) => {
        if (current()) set({ phase: "error", error: `The review could not finish: ${message(err)}` });
      })
      .finally(() => {
        if (current()) stopEngine();
      });
  },

  close() {
    running.generation += 1;
    stopEngine();
    set({ phase: "closed", game: null, progress: null, moments: [], chosen: [], error: null, saved: null });
  },

  toggle(ply) {
    set((s) => ({ chosen: s.chosen.includes(ply) ? s.chosen.filter((p) => p !== ply) : [...s.chosen, ply] }));
  },

  async save() {
    const { moments, chosen, phase, game } = get();
    if (phase !== "ready" || !running.source) return;
    // A game that ended with its first save (gone on with after its end) had no id when the review opened.
    const played = useGameStore.getState();
    const source = {
      ...running.source,
      gameId: running.source.gameId ?? (played.game === game ? played.savedId : null),
    };
    const puzzles = moments
      .filter((m) => chosen.includes(m.ply))
      .map((m) => toNewPuzzle(m, source, running.engine))
      .filter((p) => p !== null);
    if (puzzles.length === 0) return;
    const generation = running.generation;
    set({ phase: "saving", error: null });
    try {
      const saved = await commands.myPuzzlesSave(puzzles, localDay());
      if (running.generation !== generation) return;
      set({ phase: "saved", saved });
      void useMyPuzzlesStore.getState().refresh();
    } catch (err) {
      if (running.generation === generation) {
        set({ phase: "ready", error: `The puzzles could not be saved: ${message(err)}` });
      }
    }
  },
}));

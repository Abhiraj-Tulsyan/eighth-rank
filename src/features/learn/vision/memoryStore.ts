/**
 * The two Board vision drills played from memory with sessions of their own:
 * "Remember a position" and "Moves in your head". The rules live in the pure
 * modules (memorySession.ts, movesSession.ts); this holds the session on
 * screen, loads the games or openings it needs, and saves it when it ends.
 * The drill page open, the side and the coordinates are the Board vision
 * store's (visionStore.ts), so progress loads and shows as for every drill.
 */
import { create } from "zustand";
import { errorMessage } from "@/engine/engineService";
import type { SquareName } from "@/features/game/game";
import { commands } from "@/lib/bindings";
import { loadChampionships } from "../championships";
import { loadOpenings } from "../openings";
import {
  type BoardShows,
  checkPlacement,
  clickSquare,
  DEFAULT_MEMORY_SETTINGS,
  hideNow,
  type MemorySession,
  type MemorySettings,
  memoryToSaved,
  nextPosition,
  selectPiece,
  showOnBoard,
  startMemorySession,
  stopMemory,
  tickMemory,
} from "./memorySession";
import {
  answerMoves,
  type MovesSession,
  movesToSaved,
  nextMoves,
  resumeLevel,
  startMovesSession,
  stopMoves,
} from "./movesSession";
import type { PieceCode } from "./positionMemory";
import { randomSeed } from "./random";
import { type SaveState, useVisionStore } from "./visionStore";

interface MemoryState {
  memorySettings: MemorySettings;
  /** "Remember a position" being played. */
  position: MemorySession | null;
  /** "Moves in your head" being played. */
  moves: MovesSession | null;
  /** The games or openings are loading for a session about to start. */
  starting: boolean;
  startError: string | null;
  save: SaveState;
  /** The level the last "Moves in your head" session of this run reached (saving can lag or fail). */
  lastLevel: number | null;
}

interface StartOptions {
  seed?: number;
  now?: number;
}

interface MemoryActions {
  setMemorySettings(settings: Partial<MemorySettings>): void;
  startPosition(options?: StartOptions): Promise<void>;
  /** The countdown: hides the position once its time is up. */
  tick(now?: number): void;
  hide(now?: number): void;
  select(code: PieceCode | null): void;
  clickSquare(square: SquareName): void;
  check(now?: number): void;
  show(shows: BoardShows): void;
  nextPosition(now?: number): void;
  startMoves(options?: StartOptions): Promise<void>;
  answer(given: string, now?: number): void;
  nextQuestion(now?: number): void;
  /** Stops the session on screen: to its results, or back to the drill page when nothing was answered. */
  stop(now?: number): void;
  /** Back to the drill page. */
  close(): void;
  saveSession(): Promise<void>;
}

export const MEMORY_START: MemoryState = {
  memorySettings: { ...DEFAULT_MEMORY_SETTINGS },
  position: null,
  moves: null,
  starting: false,
  startError: null,
  save: { status: "idle" },
  lastLevel: null,
};

const vision = () => useVisionStore.getState();

export const useMemoryStore = create<MemoryState & MemoryActions>()((set, get) => {
  const updatePosition = (change: (s: MemorySession) => MemorySession) => {
    const before = get().position;
    if (!before) return;
    const after = change(before);
    if (after === before) return;
    set({ position: after });
    if (after.status === "done" && before.status !== "done") void get().saveSession();
  };

  const updateMoves = (change: (s: MovesSession) => MovesSession) => {
    const before = get().moves;
    if (!before) return;
    const after = change(before);
    if (after === before) return;
    set({ moves: after });
    if (after.status === "done" && before.status !== "done") {
      set({ lastLevel: after.level });
      void get().saveSession();
    }
  };

  return {
    ...MEMORY_START,

    setMemorySettings(settings) {
      set({ memorySettings: { ...get().memorySettings, ...settings } });
    },

    async startPosition(options = {}) {
      if (get().starting) return;
      const settings = get().memorySettings;
      set({ starting: true, startError: null });
      try {
        const matches = settings.pieces === "games" ? await loadChampionships() : undefined;
        set({
          position: startMemorySession({
            settings,
            vision: vision().settings,
            matches,
            seed: options.seed ?? randomSeed(),
            now: options.now ?? Date.now(),
          }),
          moves: null,
          save: { status: "idle" },
        });
      } catch (err) {
        set({ startError: errorMessage(err) });
      } finally {
        set({ starting: false });
      }
    },

    tick(now = Date.now()) {
      updatePosition((s) => tickMemory(s, now));
    },

    hide(now = Date.now()) {
      updatePosition((s) => hideNow(s, now));
    },

    select(code) {
      updatePosition((s) => selectPiece(s, code));
    },

    clickSquare(square) {
      updatePosition((s) => clickSquare(s, square));
    },

    check(now = Date.now()) {
      updatePosition((s) => checkPlacement(s, now));
    },

    show(shows) {
      updatePosition((s) => showOnBoard(s, shows));
    },

    nextPosition(now = Date.now()) {
      updatePosition((s) => nextPosition(s, now));
    },

    async startMoves(options = {}) {
      if (get().starting) return;
      set({ starting: true, startError: null });
      try {
        const openings = await loadOpenings();
        const level = get().lastLevel ?? resumeLevel(vision().progress["moves-in-head"]?.answers ?? []);
        set({
          moves: startMovesSession({
            vision: vision().settings,
            level,
            openings,
            seed: options.seed ?? randomSeed(),
            now: options.now ?? Date.now(),
          }),
          position: null,
          save: { status: "idle" },
        });
      } catch (err) {
        set({ startError: errorMessage(err) });
      } finally {
        set({ starting: false });
      }
    },

    answer(given, now = Date.now()) {
      updateMoves((s) => answerMoves(s, given, now));
    },

    nextQuestion(now = Date.now()) {
      const openings = loadOpenings.current();
      if (openings) updateMoves((s) => nextMoves(s, openings, now));
    },

    stop(now = Date.now()) {
      const { position, moves } = get();
      if (position) {
        if (!position.rounds.some((r) => r.score)) get().close();
        else updatePosition((s) => stopMemory(s, now));
      } else if (moves) {
        if (moves.answers.length === 0) get().close();
        else updateMoves((s) => stopMoves(s, now));
      }
    },

    close() {
      set({ position: null, moves: null, save: { status: "idle" } });
    },

    async saveSession() {
      const { position, moves } = get();
      const session = position ?? moves;
      const input = position ? memoryToSaved(position) : moves ? movesToSaved(moves) : null;
      if (!session || !input) {
        set({ save: { status: "idle" } });
        return;
      }
      const current = () => (get().position ?? get().moves) === session;
      set({ save: { status: "saving" } });
      try {
        await commands.visionSaveSession(input);
      } catch (err) {
        if (current()) set({ save: { status: "error", message: errorMessage(err) } });
        return;
      }
      if (current()) set({ save: { status: "saved" } });
      await Promise.all([vision().loadProgress(session.drill), vision().loadOverview()]);
    },
  };
});

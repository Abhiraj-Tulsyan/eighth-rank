/**
 * What Learn → Board vision shows: the drill page open, its settings, the
 * session being played, and the progress loaded from the database. The rules
 * live in the pure modules (visionSession.ts, drills.ts, selection.ts); this
 * holds the state, saves finished sessions and reloads progress.
 */
import { create } from "zustand";
import { errorMessage } from "@/engine/engineService";
import type { Color, SquareName } from "@/features/game/game";
import { commands, type VisionProgress_Serialize, type VisionSessionSummary_Serialize } from "@/lib/bindings";
import { DRILL_GROUPS, type DrillId, type PieceChoice } from "./drills";
import { type HeatKind, historyFor } from "./progress";
import { randomSeed } from "./random";
import type { PastAnswer } from "./selection";
import {
  answer,
  DEFAULT_VISION_SETTINGS,
  huntDone,
  huntTry,
  lengthFor,
  next,
  startVisionSession,
  stop,
  timeUp,
  togglePick,
  toSaved,
  type VisionSession,
  type VisionSettings,
} from "./visionSession";

export type SaveState =
  | { status: "idle" }
  | { status: "saving" }
  | { status: "saved" }
  | { status: "error"; message: string };

interface VisionState {
  /** The drill page open (a group of DRILL_GROUPS); null: the list of drills. */
  group: string | null;
  /** The mode chosen in each drill with several (by group). */
  modes: Record<string, DrillId>;
  /** The piece chosen in each piece drill (by group). */
  pieces: Record<string, PieceChoice>;
  settings: VisionSettings;
  session: VisionSession | null;
  /** Saving the session that just ended. */
  save: SaveState;
  /** Progress per drill, once loaded. */
  progress: Partial<Record<DrillId, VisionProgress_Serialize>>;
  progressError: string | null;
  /** The latest session of each drill, for the list. */
  overview: VisionSessionSummary_Serialize[];
  /** Progress shown for this side (the heat map's board is seen from it). */
  statsSide: Color;
  heat: HeatKind;
  /**
   * The last session that ended, until its answers are in the loaded progress
   * (saving and reloading take a moment, and saving can fail): the next
   * session must still know what it asked.
   */
  lastEnded: { drill: DrillId; answers: (PastAnswer & { side: Color })[]; savedId: string | null } | null;
}

interface VisionActions {
  openGroup(group: string | null): void;
  setMode(drill: DrillId): void;
  setPieces(group: string, pieces: PieceChoice): void;
  setSettings(settings: Partial<VisionSettings>): void;
  /** Starts a session of the open drill (seed and time for tests). */
  start(options?: { seed?: number; now?: number }): void;
  /** The answer to the question on screen: a square, a choice's value, or (reach) the squares picked. */
  answer(given: string | readonly SquareName[], now?: number): void;
  /** Every square it reaches: a square clicked on or off. */
  pick(square: SquareName): void;
  /** Every square it reaches: the squares picked are the answer. */
  check(now?: number): void;
  /** Checks and captures: a move tried on the board (it always goes back). */
  huntTry(from: SquareName, to: SquareName): void;
  /** Checks and captures: Done with the checks, or with the captures (the answer). */
  huntDone(now?: number): void;
  next(now?: number): void;
  /** A sprint's clock: ends the session when its time is up. */
  tick(now?: number): void;
  stop(now?: number): void;
  /** Back to the drill page from the results. */
  closeSession(): void;
  saveSession(): Promise<void>;
  loadProgress(drill: DrillId): Promise<void>;
  loadOverview(): Promise<void>;
}

export const VISION_START: VisionState = {
  group: null,
  modes: {},
  pieces: {},
  settings: { ...DEFAULT_VISION_SETTINGS },
  session: null,
  save: { status: "idle" },
  progress: {},
  progressError: null,
  overview: [],
  statsSide: "white",
  heat: "accuracy",
  lastEnded: null,
};

/** The drill played on a group's page: the mode chosen, else its first. */
export function drillOf(group: string, modes: Record<string, DrillId>): DrillId {
  const g = DRILL_GROUPS.find((x) => x.id === group);
  const chosen = modes[group];
  return chosen && g?.modes.some((m) => m.drill === chosen) ? chosen : (g?.modes[0]?.drill ?? "find-square");
}

export const useVisionStore = create<VisionState & VisionActions>()((set, get) => {
  /** Replaces the session; one that has just ended is saved. */
  const update = (change: (s: VisionSession) => VisionSession) => {
    const before = get().session;
    if (!before) return;
    const after = change(before);
    if (after === before) return;
    set({ session: after });
    if (after.status === "done" && before.status !== "done") {
      set({
        lastEnded: {
          drill: after.drill,
          answers: after.answers.map((a) => ({
            side: a.side,
            target: a.target,
            correct: a.correct,
            ms: a.ms,
            review: a.review,
          })),
          savedId: null,
        },
      });
      void get().saveSession();
    }
  };

  return {
    ...VISION_START,

    openGroup(group) {
      set({ group, session: null });
      if (group) void get().loadProgress(drillOf(group, get().modes));
      else void get().loadOverview();
    },

    setMode(drill) {
      const group = DRILL_GROUPS.find((g) => g.modes.some((m) => m.drill === drill));
      if (!group) return;
      set({ modes: { ...get().modes, [group.id]: drill } });
      void get().loadProgress(drill);
    },

    setPieces(group, pieces) {
      set({ pieces: { ...get().pieces, [group]: pieces } });
    },

    setSettings(settings) {
      const merged = { ...get().settings, ...settings };
      set({
        settings: merged,
        // Progress follows the side chosen.
        statsSide: merged.side === "random" ? get().statsSide : merged.side,
      });
    },

    start(options = {}) {
      const { group, modes, pieces, settings, progress, lastEnded } = get();
      if (!group) return;
      const drill = drillOf(group, modes);
      const answers = progress[drill]?.answers ?? [];
      const history = { white: historyFor(answers, "white"), black: historyFor(answers, "black") };
      const loaded = lastEnded?.savedId && answers.some((a) => a.sessionId === lastEnded.savedId);
      if (lastEnded && lastEnded.drill === drill && !loaded) {
        for (const { side, ...answer } of lastEnded.answers) history[side] = [...history[side], answer];
      }
      set({
        session: startVisionSession({
          drill,
          pieces: pieces[group] ?? "all",
          settings: { ...settings, length: lengthFor(drill, settings.length) },
          history,
          seed: options.seed ?? randomSeed(),
          now: options.now ?? Date.now(),
        }),
        save: { status: "idle" },
      });
    },

    answer(given, now = Date.now()) {
      update((s) => answer(s, given, now));
    },

    pick(square) {
      update((s) => togglePick(s, square));
    },

    check(now = Date.now()) {
      update((s) => (s.question.kind === "reach" ? answer(s, s.picked, now) : s));
    },

    huntTry(from, to) {
      update((s) => huntTry(s, from, to));
    },

    huntDone(now = Date.now()) {
      update((s) => huntDone(s, now));
    },

    next(now = Date.now()) {
      update((s) => next(s, now));
    },

    tick(now = Date.now()) {
      update((s) => timeUp(s, now));
    },

    stop(now = Date.now()) {
      // Nothing answered yet: nothing to show or save, back to the drill page.
      if (get().session?.answers.length === 0) get().closeSession();
      else update((s) => stop(s, now));
    },

    closeSession() {
      // Progress follows a fixed side; after a Random session it stays where it was.
      const side = get().session?.settings.side;
      set({ session: null, statsSide: side === "white" || side === "black" ? side : get().statsSide });
    },

    async saveSession() {
      const { session } = get();
      const input = session && toSaved(session);
      if (!session || !input) {
        set({ save: { status: "idle" } });
        return;
      }
      set({ save: { status: "saving" } });
      let saved: VisionSessionSummary_Serialize;
      try {
        saved = await commands.visionSaveSession(input);
      } catch (err) {
        if (get().session === session) set({ save: { status: "error", message: errorMessage(err) } });
        return;
      }
      const { lastEnded } = get();
      if (lastEnded && get().session === session) set({ lastEnded: { ...lastEnded, savedId: saved.id } });
      if (get().session === session) set({ save: { status: "saved" } });
      await Promise.all([get().loadProgress(session.drill), get().loadOverview()]);
    },

    async loadProgress(drill) {
      try {
        const progress = await commands.visionProgress(drill);
        set({ progress: { ...get().progress, [drill]: progress }, progressError: null });
      } catch (err) {
        set({ progressError: errorMessage(err) });
      }
    },

    async loadOverview() {
      try {
        set({ overview: await commands.visionOverview() });
      } catch {
        // The list shows no scores; the drill pages report errors.
      }
    },
  };
});

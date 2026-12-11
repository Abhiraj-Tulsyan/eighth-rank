/**
 * What the Basics tab shows: the lesson open, its step and that step's state.
 * The rules live in the step engine (steps.ts); progress is kept in the
 * settings (`learn.basics`, see progress.ts) and saved as each step is done.
 */
import { create } from "zustand";
import type { Role, SquareName } from "@/features/game/game";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { type Lesson, lessonById } from "./lessons";
import { firstOpenStep, withStepDone } from "./progress";
import {
  choose,
  HINT_AFTER_MISSES,
  type Hint,
  hintFor,
  playMove,
  playReply,
  type StepState,
  startStep,
  tap,
} from "./steps";

interface BasicsState {
  /** The lesson open (an id in LESSONS); null: the list of lessons. */
  lesson: string | null;
  /** The step shown (index in the lesson). */
  index: number;
  step: StepState | null;
  /** The hint shown on the board, once asked for. */
  hint: Hint | null;
  /** Past the last step: the lesson's end. */
  ended: boolean;
  /** Bumped when the board must be redrawn from the state (a move put back). */
  sync: number;
  /** Saving progress failed: why. */
  saveError: string | null;
}

interface BasicsActions {
  /** Opens a lesson at its first step not done yet (null: back to the list). */
  openLesson(id: string | null): void;
  goToStep(index: number): void;
  move(from: SquareName, to: SquareName, promotion?: Role): void;
  /** A move started on the board but not made (the promotion choice cancelled). */
  cancelMove(): void;
  tap(square: SquareName): void;
  choose(value: string): void;
  /** Plays the opponent's reply that is due. */
  reply(): void;
  showHint(): void;
  restartStep(): void;
  /** On to the next step, or past the last one to the lesson's end. */
  next(): void;
}

export const BASICS_START: BasicsState = {
  lesson: null,
  index: 0,
  step: null,
  hint: null,
  ended: false,
  sync: 0,
  saveError: null,
};

export const useBasicsStore = create<BasicsState & BasicsActions>()((set, get) => {
  const current = (): { lesson: Lesson; index: number; state: StepState } | null => {
    const { lesson, index, step } = get();
    const l = lesson === null ? undefined : lessonById(lesson);
    return l && step ? { lesson: l, index, state: step } : null;
  };

  /** Saves the step as done in the progress setting. */
  const record = async (lesson: Lesson, stepId: string) => {
    const settings = useSettingsStore.getState();
    const before = settings.settings.basicsProgress;
    const after = withStepDone(before, lesson, stepId);
    if (after === before) return;
    const saved = await settings.update("basicsProgress", after);
    set({ saveError: saved ? null : (useSettingsStore.getState().saveError ?? "unknown error") });
  };

  /** Replaces the step's state; a step just done is saved, a move put back redraws the board. */
  const update = (change: (s: StepState) => StepState) => {
    const c = current();
    if (!c) return;
    const after = change(c.state);
    if (after === c.state) {
      set({ sync: get().sync + 1 });
      return;
    }
    const moved = after.fen !== c.state.fen || after.found.length !== c.state.found.length;
    set({
      step: after,
      hint: moved ? null : get().hint,
      sync: after.fen === c.state.fen ? get().sync + 1 : get().sync,
    });
    const step = c.lesson.steps[c.index];
    if (step && after.status === "done" && c.state.status !== "done") void record(c.lesson, step.id);
  };

  const show = (lesson: Lesson, index: number) => {
    const step = lesson.steps[index];
    if (!step) return;
    set({ lesson: lesson.id, index, step: startStep(step), hint: null, ended: false, sync: get().sync + 1 });
  };

  return {
    ...BASICS_START,

    openLesson(id) {
      const lesson = id === null ? undefined : lessonById(id);
      if (!lesson) {
        set({ lesson: null, step: null, hint: null, ended: false });
        return;
      }
      show(lesson, firstOpenStep(useSettingsStore.getState().settings.basicsProgress, lesson));
    },

    goToStep(index) {
      const id = get().lesson;
      const lesson = id === null ? undefined : lessonById(id);
      if (lesson) show(lesson, index);
    },

    move(from, to, promotion) {
      const c = current();
      if (!c) return;
      const step = c.lesson.steps[c.index];
      if (step) update((s) => playMove(step, s, from, to, promotion));
    },

    cancelMove() {
      set({ sync: get().sync + 1 });
    },

    tap(square) {
      const c = current();
      const step = c?.lesson.steps[c.index];
      if (step) update((s) => tap(step, s, square));
    },

    choose(value) {
      const c = current();
      const step = c?.lesson.steps[c.index];
      if (step) update((s) => choose(step, s, value));
    },

    reply() {
      const c = current();
      const step = c?.lesson.steps[c.index];
      if (step) update(playReply);
    },

    showHint() {
      const c = current();
      const step = c?.lesson.steps[c.index];
      if (!c || !step || c.state.misses < HINT_AFTER_MISSES) return;
      set({ hint: hintFor(step, c.state) });
    },

    restartStep() {
      const c = current();
      if (c) show(c.lesson, c.index);
    },

    next() {
      const c = current();
      if (!c) return;
      if (c.index + 1 < c.lesson.steps.length) show(c.lesson, c.index + 1);
      else set({ ended: true, hint: null });
    },
  };
});

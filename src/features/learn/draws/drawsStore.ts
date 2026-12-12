/**
 * What the Theoretical draws page shows: the lesson open, its step and that
 * step's state. Hold and question steps run on the Basics step engine
 * (basics/steps.ts); the moves a hold step accepts are those Stockfish judges
 * to hold at the lessons' depth (checked by realEngineDraws.test.ts), and
 * Stockfish's evaluation, best reply and preferred move come from the
 * evaluator the page gives the store (its own engine process). The practice
 * rules are in practice.ts; trying moves on a question step, in tryMoves.ts.
 * Progress is kept in the settings (`learn.draws`), saved as each step is done.
 */
import { create } from "zustand";
import { errorMessage } from "@/engine/engineService";
import { newGame, playMove as playGameMove, type Role, type SquareName } from "@/features/game/game";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { firstOpenStep, withStepDone } from "../basics/progress";
import {
  type ChoiceStep,
  choose,
  HINT_AFTER_MISSES,
  type Hint,
  hintFor,
  type PlayStep,
  playMove,
  type StepState,
  startStep,
} from "../basics/steps";
import { type MoveReview, reviewMove } from "./explain";
import { type DrawLesson, type DrawStep, drawLessonById, type HoldStep, type QuestionStep } from "./lessons";
import {
  judgedPositions,
  type PracticeSession,
  playLearnerMove,
  startPractice,
  takeBackLoss,
  withEvaluation,
  withPreferred,
} from "./practice";
import {
  backToPosition,
  nextToEvaluate,
  startTry,
  type TrySession,
  tryMove,
  withEvaluation as withTryEvaluation,
} from "./tryMoves";
import type { Evaluation } from "./verdict";

/** Evaluates positions with Stockfish (the page's engine; tests give a fake). */
export interface Evaluator {
  /** The position after `moves` from `startFen`, searched to the lessons' depth. */
  evaluate(startFen: string, moves: readonly string[]): Promise<Evaluation>;
}

/** A hold step as the Basics step engine plays it: any move Stockfish judges to hold reaches the goal. */
export function holdAsPlayStep(step: HoldStep): PlayStep {
  return {
    id: step.id,
    kind: "play",
    fen: step.fen,
    text: step.text,
    goal: { type: "moves", moves: step.holds },
    solution: [step.best],
    done: step.done,
    miss: "This loses.",
  };
}

export const YES = "yes";
export const NO = "no";

/** A question as a Basics choice: "Yes: White wins" or "No: it is a draw". */
export function questionAsChoiceStep(step: QuestionStep): ChoiceStep {
  const side = step.side === "white" ? "White" : "Black";
  return {
    id: step.id,
    kind: "choice",
    fen: step.fen,
    text: step.text,
    choices: [
      { value: YES, label: `Yes: ${side} wins` },
      { value: NO, label: "No: it is a draw" },
    ],
    answer: step.wins ? YES : NO,
    reason: step.reason,
  };
}

/** The Basics step for a hold or question step (read and practice steps have none). */
export function engineStep(step: DrawStep): PlayStep | ChoiceStep | null {
  if (step.kind === "hold") return holdAsPlayStep(step);
  if (step.kind === "question") return questionAsChoiceStep(step);
  return null;
}

interface DrawsState {
  /** The lesson open (an id in DRAW_LESSONS); null: the list. */
  lesson: string | null;
  index: number;
  /** Hold and question steps: the step engine's state. */
  step: StepState | null;
  /** Hold steps: Stockfish's review of the last move played, once it has answered. */
  review: MoveReview | null;
  /** Practice steps: the game against the computer. */
  practice: PracticeSession | null;
  /** Question steps: the moves tried on the free board, and their marks. */
  trial: TrySession | null;
  /**
   * Set while Stockfish is asked about the tried moves, one position at a
   * time (a token owned by that run; a reset ends the run's right to change
   * anything).
   */
  marking: object | null;
  /** Stockfish could not be asked: why. */
  engineError: string | null;
  /** The page's Stockfish (null while no lesson is on screen). */
  evaluator: Evaluator | null;
  hint: Hint | null;
  /** Past the last step: the lesson's end. */
  ended: boolean;
  /** Bumped when the board must be redrawn from the state (a move put back). */
  sync: number;
  saveError: string | null;
}

interface DrawsActions {
  /** Opens a lesson at its first step not done yet (null: back to the list). */
  openLesson(id: string | null): void;
  goToStep(index: number): void;
  /** The learner's move on the board: a hold step, the practice, or a move tried on a question step. */
  move(from: SquareName, to: SquareName, promotion?: Role): void;
  /** Question steps: the board back to the lesson's position (the moves tried are dropped). */
  backToPosition(): void;
  /** A move started on the board but not made (the promotion choice cancelled). */
  cancelMove(): void;
  choose(value: string): void;
  showHint(): void;
  restartStep(): void;
  /** On to the next step, or past the last one to the lesson's end. */
  next(): void;
  /** Practice: back to before the losing move. */
  takeBack(): void;
  /** The Stockfish the page started (null when it closes). */
  setEvaluator(evaluator: Evaluator | null): void;
}

export const DRAWS_START: DrawsState = {
  lesson: null,
  index: 0,
  step: null,
  review: null,
  practice: null,
  trial: null,
  marking: null,
  engineError: null,
  evaluator: null,
  hint: null,
  ended: false,
  sync: 0,
  saveError: null,
};

const NO_EVALUATOR = "the engine is not running";

export const useDrawsStore = create<DrawsState & DrawsActions>()((set, get) => {
  const current = (): { lesson: DrawLesson; index: number; step: DrawStep } | null => {
    const { lesson, index } = get();
    const l = lesson === null ? undefined : drawLessonById(lesson);
    const step = l?.steps[index];
    return l && step ? { lesson: l, index, step } : null;
  };

  /** Saves the step as done in the progress setting. */
  const record = async (lesson: DrawLesson, stepId: string) => {
    const settings = useSettingsStore.getState();
    const before = settings.settings.drawsProgress;
    const after = withStepDone(before, lesson, stepId);
    if (after === before) return;
    const saved = await settings.update("drawsProgress", after);
    set({ saveError: saved ? null : (useSettingsStore.getState().saveError ?? "unknown error") });
  };

  /** Asks the page's Stockfish; rejects when there is none. */
  const evaluate = (startFen: string, moves: readonly string[]): Promise<Evaluation> => {
    const evaluator = get().evaluator;
    return evaluator ? evaluator.evaluate(startFen, moves) : Promise.reject(new Error(NO_EVALUATOR));
  };

  /** Replaces the practice; a held game is saved as the step done. */
  const updatePractice = (next: PracticeSession) => {
    const c = current();
    set({ practice: next, sync: get().sync + 1 });
    if (next.status === "held" && c?.step.kind === "practice") void record(c.lesson, c.step.id);
  };

  /** Asks Stockfish about the learner's practice move, then about the position before it if it lost. */
  const judgePractice = async (session: PracticeSession) => {
    const where = judgedPositions(session);
    const uci = session.judging;
    if (!where || uci === null) return;
    const still = () => get().practice?.game === session.game;
    try {
      const after = await evaluate(where.before, [uci]);
      if (!still()) return;
      const judged = withEvaluation(session, uci, after);
      updatePractice(judged);
      set({ engineError: null });
      if (judged.status !== "lost" || judged.last?.holds !== false) return;
      const before = await evaluate(where.before, []);
      const now = get().practice;
      if (now?.game === judged.game) set({ practice: withPreferred(now, before) });
    } catch (err) {
      if (still() || get().practice?.status === "lost") set({ engineError: errorMessage(err) });
    }
  };

  /**
   * Asks Stockfish about each position the tried moves reached, in the order
   * played, until every move can be marked. One run at a time, so each
   * search starts fresh and alone (the same position always gets the same
   * mark); a move tried meanwhile is picked up by the same run.
   */
  const markTrial = async () => {
    if (get().marking) return;
    const run = {};
    set({ marking: run });
    try {
      for (;;) {
        const trial = get().trial;
        const next = trial && nextToEvaluate(trial);
        if (!trial || !next) return;
        const e = await evaluate(trial.game.startFen, next.moves);
        if (get().marking !== run) return; // the store was reset
        const now = get().trial;
        // Back to the position keeps the start; another step has another one.
        if (now?.game.startFen === trial.game.startFen) {
          set({ trial: withTryEvaluation(now, next.key, e), engineError: null });
        }
      }
    } catch (err) {
      if (get().marking === run && get().trial) set({ engineError: errorMessage(err) });
    } finally {
      if (get().marking === run) set({ marking: null });
    }
  };

  /** Asks Stockfish about a hold step's move: the evaluation after it, and its preferred move if it lost. */
  const reviewHold = async (state: StepState, fen: string, uci: string, held: boolean) => {
    try {
      const after = await evaluate(fen, [uci]);
      const before = held ? null : await evaluate(fen, []);
      if (get().step !== state) return;
      set({ review: reviewMove(fen, uci, held, after, before), engineError: null });
    } catch (err) {
      if (get().step === state) set({ engineError: errorMessage(err) });
    }
  };

  const show = (lesson: DrawLesson, index: number) => {
    const step = lesson.steps[index];
    if (!step) return;
    const asEngine = engineStep(step);
    set({
      lesson: lesson.id,
      index,
      step: asEngine ? startStep(asEngine) : null,
      practice: step.kind === "practice" ? startPractice(step) : null,
      trial: step.kind === "question" ? startTry(step.fen) : null,
      review: null,
      engineError: null,
      hint: null,
      ended: false,
      sync: get().sync + 1,
    });
    // Reading a position is all a read step asks.
    if (step.kind === "read") void record(lesson, step.id);
  };

  return {
    ...DRAWS_START,

    openLesson(id) {
      const lesson = id === null ? undefined : drawLessonById(id);
      if (!lesson) {
        set({
          lesson: null,
          step: null,
          practice: null,
          trial: null,
          review: null,
          hint: null,
          ended: false,
        });
        return;
      }
      show(lesson, firstOpenStep(useSettingsStore.getState().settings.drawsProgress, lesson));
    },

    goToStep(index) {
      const id = get().lesson;
      const lesson = id === null ? undefined : drawLessonById(id);
      if (lesson) show(lesson, index);
    },

    move(from, to, promotion) {
      const c = current();
      if (!c) return;
      if (c.step.kind === "practice") {
        const session = get().practice;
        const next = session && playLearnerMove(session, from, to, promotion);
        if (!next) {
          set({ sync: get().sync + 1 });
          return;
        }
        updatePractice(next);
        void judgePractice(next);
        return;
      }
      if (c.step.kind === "question") {
        const trial = get().trial;
        const next = trial && tryMove(trial, from, to, promotion);
        if (!next) {
          set({ sync: get().sync + 1 });
          return;
        }
        set({ trial: next });
        void markTrial();
        return;
      }
      const state = get().step;
      if (c.step.kind !== "hold" || !state) return;
      const after = playMove(holdAsPlayStep(c.step), state, from, to, promotion);
      if (after === state) {
        set({ sync: get().sync + 1 });
        return;
      }
      set({
        step: after,
        review: null,
        hint: after.status === "done" ? null : get().hint,
        sync: get().sync + (after.fen === state.fen ? 1 : 0),
      });
      if (after.status === "done") void record(c.lesson, c.step.id);
      const kind = after.feedback?.kind;
      if (kind === "done" || kind === "wrong") {
        // The move as the game rules play it: its UCI, for Stockfish.
        const played = playGameMove(newGame(state.fen), from, to, promotion, "record")?.moves[0];
        if (played) void reviewHold(after, state.fen, played.uci, kind === "done");
      }
    },

    cancelMove() {
      set({ sync: get().sync + 1 });
    },

    choose(value) {
      const c = current();
      const state = get().step;
      if (c?.step.kind !== "question" || !state) return;
      const after = choose(questionAsChoiceStep(c.step), state, value);
      if (after === state) return;
      // The explanation is about the lesson's position (and quotes lines from it): the board goes back there.
      const trial = get().trial;
      set({ step: after, trial: trial && backToPosition(trial) });
      if (after.status === "done") void record(c.lesson, c.step.id);
    },

    backToPosition() {
      const trial = get().trial;
      if (trial) set({ trial: backToPosition(trial) });
    },

    showHint() {
      const c = current();
      const state = get().step;
      if (c?.step.kind !== "hold" || !state || state.misses < HINT_AFTER_MISSES) return;
      set({ hint: hintFor(holdAsPlayStep(c.step), state) });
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

    takeBack() {
      const session = get().practice;
      if (!session) return;
      const next = takeBackLoss(session);
      if (next !== session) updatePractice(next);
    },

    setEvaluator(evaluator) {
      set({ evaluator });
    },
  };
});

/** For tests: back to the first visit. */
export function resetDrawsStore(): void {
  useDrawsStore.setState({ ...DRAWS_START });
}

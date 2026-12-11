/**
 * Progress through the Basics lessons, kept in one setting (`learn.basics`)
 * as a small JSON object, so no database change is needed:
 *
 *   { "done": ["board", "rook"], "steps": { "bishop": ["first", "never"] } }
 *
 * `done` lists the lessons finished; `steps` the steps done in lessons not
 * finished yet. Ids are the lessons' and steps' own (lessons.ts), so editing
 * a lesson never moves progress onto another step. Ids this version does not
 * know (from a newer version) are kept.
 *
 * Learn → Theoretical draws keeps its progress the same way (`learn.draws`).
 */

/** What progress needs of a lesson: its id and its steps' ids. */
export interface Lesson {
  id: string;
  steps: readonly { id: string }[];
}

export interface BasicsProgress {
  done: string[];
  steps: Record<string, string[]>;
}

export const NO_PROGRESS: BasicsProgress = Object.freeze({ done: [], steps: {} }) as BasicsProgress;

const ID = /^[a-z0-9-]{1,40}$/;
/** Far more than there are lessons or steps: a guard against a broken value, not a limit. */
const MAX_IDS = 500;

function ids(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_IDS) return undefined;
  if (!value.every((v) => typeof v === "string" && ID.test(v))) return undefined;
  return [...new Set(value as string[])];
}

/** The stored value, or undefined when it is not readable (the setting then falls back to no progress). */
export function parseProgress(value: unknown): BasicsProgress | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const done = ids(v.done);
  if (!done) return undefined;
  if (typeof v.steps !== "object" || v.steps === null || Array.isArray(v.steps)) return undefined;
  const entries = Object.entries(v.steps as Record<string, unknown>);
  if (entries.length > MAX_IDS) return undefined;
  const steps: Record<string, string[]> = {};
  for (const [lesson, list] of entries) {
    const stepIds = ids(list);
    if (!ID.test(lesson) || !stepIds) return undefined;
    steps[lesson] = stepIds;
  }
  return { done, steps };
}

export function isFinished(progress: BasicsProgress, lessonId: string): boolean {
  return progress.done.includes(lessonId);
}

/** The steps of `lesson` done so far (every step once the lesson is finished). */
export function stepsDone(progress: BasicsProgress, lesson: Lesson): Set<string> {
  if (isFinished(progress, lesson.id)) return new Set(lesson.steps.map((s) => s.id));
  const known = new Set(lesson.steps.map((s) => s.id));
  return new Set((progress.steps[lesson.id] ?? []).filter((id) => known.has(id)));
}

/**
 * Progress with one more step done. When that finishes the lesson (every
 * step done, in any order), the lesson moves to `done`.
 */
export function withStepDone(progress: BasicsProgress, lesson: Lesson, stepId: string): BasicsProgress {
  if (isFinished(progress, lesson.id)) return progress;
  const before = progress.steps[lesson.id] ?? [];
  if (before.includes(stepId)) return progress;
  const after = [...before, stepId];
  const steps = { ...progress.steps };
  if (lesson.steps.every((s) => after.includes(s.id))) {
    delete steps[lesson.id];
    return { done: [...progress.done, lesson.id], steps };
  }
  steps[lesson.id] = after;
  return { done: progress.done, steps };
}

/** The suggested next lesson: the first one, in order, not finished yet (null when all are). */
export function suggestedLesson<L extends Lesson>(progress: BasicsProgress, lessons: readonly L[]): L | null {
  return lessons.find((l) => !isFinished(progress, l.id)) ?? null;
}

/** Where a lesson opens: its first step not done yet, or the beginning once it is finished. */
export function firstOpenStep(progress: BasicsProgress, lesson: Lesson): number {
  if (isFinished(progress, lesson.id)) return 0;
  const done = stepsDone(progress, lesson);
  const index = lesson.steps.findIndex((s) => !done.has(s.id));
  return Math.max(0, index);
}

import { Alert, Button, Group, ScrollArea, Text } from "@mantine/core";
import {
  IconAlertTriangle,
  IconArrowBack,
  IconArrowRight,
  IconBulb,
  IconCheck,
  IconCircleCheck,
  IconCircleX,
  IconRotate,
  IconX,
} from "@tabler/icons-react";
import { type CSSProperties, useContext, useEffect, useRef, useState } from "react";
import { Board } from "@/features/board/Board";
import { PromotionDialog } from "@/features/board/PromotionDialog";
import type { Color, SquareName } from "@/features/game/game";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { playSound } from "@/features/sound/player";
import { soundForMove } from "@/features/sound/sounds";
import learn from "../LearnPage.module.css";
import {
  FlipButton,
  LearnShell,
  PanelHeader,
  RestartStep,
  TouchLessons,
  useAnswerInView,
  useBoardSide,
} from "../LearnShell";
import vision from "../vision/BoardVision.module.css";
import classes from "./Basics.module.css";
import { useBasicsStore } from "./basicsStore";
import { LESSONS, type Lesson } from "./lessons";
import { isFinished, stepsDone, suggestedLesson } from "./progress";
import { stepBoard } from "./stepBoard";
import {
  type ChoiceStep,
  HINT_AFTER_MISSES,
  hintFor,
  isMultiMove,
  learnerOf,
  needsPromotionChoice,
  orientationOf,
  type Step,
  type StepState,
} from "./steps";

/** The opponent's scripted reply comes after this pause, so the learner sees it played. */
export const REPLY_DELAY_MS = 600;

const basics = useBasicsStore.getState;
const sideName = (side: Color) => (side === "white" ? "White" : "Black");

/** "Seen from White": the side at the bottom, in its colour (as Board vision shows it). */
function SideTag({ side }: { side: Color }) {
  return (
    <span className={vision.sideTag} data-side={side} data-testid="basics-side-tag">
      Seen from {sideName(side)}
    </span>
  );
}

function LessonList() {
  const progress = useSettingsStore((s) => s.settings.basicsProgress);
  const next = suggestedLesson(progress, LESSONS);
  const finished = LESSONS.filter((l) => isFinished(progress, l.id)).length;
  return (
    <LearnShell>
      <ScrollArea className={vision.scroll} type="auto">
        <Text data-lesson-intro="" size="sm" c="dimmed" px="sm" pt="sm">
          The rules of chess in short lessons. You make every move on the board and are told at once whether
          it is right, and why. Start anywhere; the suggested next lesson is marked.
        </Text>
        <Text size="sm" c="dimmed" px="sm" pt={6}>
          Numbers such as (3.3) are rules in the official FIDE Laws of Chess.
        </Text>
        <Text size="sm" px="sm" pt={6} data-testid="basics-overall">
          {finished === LESSONS.length
            ? `All ${LESSONS.length} lessons finished.`
            : `${finished} of ${LESSONS.length} lessons finished.`}
        </Text>
        <ol className={learn.list} aria-label="Basics lessons">
          {LESSONS.map((l, i) => {
            const done = isFinished(progress, l.id);
            const steps = stepsDone(progress, l).size;
            const suggested = next?.id === l.id;
            return (
              <li key={l.id}>
                <button
                  type="button"
                  className={`${learn.row} ${classes.lessonRow}`}
                  aria-label={l.title}
                  data-finished={done ? "" : undefined}
                  data-suggested={suggested ? "" : undefined}
                  aria-describedby={`basics-lesson-${l.id}`}
                  onClick={() => basics().openLesson(l.id)}
                >
                  <span className={classes.number} aria-hidden>
                    {done ? <IconCheck size={16} stroke={3} /> : i + 1}
                  </span>
                  <span className={learn.rowText}>
                    {l.title}
                    <span className={classes.summary} id={`basics-lesson-${l.id}`}>
                      {l.summary}
                      {done ? " · finished" : ""}
                    </span>
                  </span>
                  {suggested && <span className={classes.nextBadge}>Next</span>}
                  {!done && steps > 0 && (
                    <span className={learn.count} title="Steps done">
                      {steps}/{l.steps.length}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      </ScrollArea>
    </LearnShell>
  );
}

/** The step's board: moves, taps, and the marks that explain. */
function LessonBoard({ step, state, side }: { step: Step; state: StepState; side: Color }) {
  const hint = useBasicsStore((s) => s.hint);
  const sync = useBasicsStore((s) => s.sync);
  const [pending, setPending] = useState<{ from: SquareName; to: SquareName } | null>(null);
  const view = stepBoard(step, state, hint);
  const onMove = (from: SquareName, to: SquareName) => {
    if (needsPromotionChoice(step, state, from, to)) setPending({ from, to });
    else basics().move(from, to);
  };
  return (
    <div className={vision.board}>
      <Board
        fen={view.fen}
        orientation={side}
        turnColor={view.turn}
        dests={view.dests}
        lastMove={view.lastMove}
        check={view.check}
        coordinates
        interactive={view.interactive && !pending}
        showDests={false}
        syncToken={sync}
        onMove={onMove}
        onSquare={(square) => step.kind === "tap" && basics().tap(square)}
        squareSvgs={view.marks}
        arrows={view.arrows}
        marked={view.marked}
        footer={
          <div className={vision.sideStrip} data-side={side} data-testid="basics-side-strip" aria-hidden />
        }
      />
      <PromotionDialog
        opened={pending !== null}
        color={learnerOf(step)}
        onChoose={(role) => {
          if (pending) basics().move(pending.from, pending.to, role);
          setPending(null);
        }}
        onCancel={() => {
          setPending(null);
          basics().cancelMove();
        }}
      />
    </div>
  );
}

/** Step buttons: done ones ticked, the current one marked; any step can be opened. */
function StepDots({ lesson, index }: { lesson: Lesson; index: number }) {
  const progress = useSettingsStore((s) => s.settings.basicsProgress);
  const done = stepsDone(progress, lesson);
  return (
    <ol className={classes.dots} aria-label="Steps">
      {lesson.steps.map((s, i) => (
        <li key={s.id}>
          <button
            type="button"
            className={classes.dot}
            data-done={done.has(s.id) ? "" : undefined}
            aria-current={i === index ? "step" : undefined}
            aria-label={`Step ${i + 1}${done.has(s.id) ? ", done" : ""}`}
            onClick={() => basics().goToStep(i)}
          >
            {done.has(s.id) && i !== index ? <IconCheck size={14} stroke={3} aria-hidden /> : i + 1}
          </button>
        </li>
      ))}
    </ol>
  );
}

/** Choice buttons, each with its number key (as in Board vision). */
function Choices({ step, state }: { step: ChoiceStep; state: StepState }) {
  return (
    <div
      className={vision.choices}
      // Fewer per row when the words are long or the text is large ("Threefold repetition").
      style={
        {
          "--choices": step.choices.length,
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 9em), 1fr))",
        } as CSSProperties
      }
    >
      {step.choices.map((c, i) => {
        const result =
          state.status === "done" && c.value === step.answer
            ? "right"
            : state.wrong === c.value
              ? "wrong"
              : undefined;
        return (
          <Button
            key={c.value}
            className={`${vision.choice} ${classes.choice}`}
            variant={result === "right" ? "light" : "default"}
            color={result === "right" ? "teal" : result === "wrong" ? "red" : undefined}
            data-result={result}
            aria-keyshortcuts={String(i + 1)}
            data-basics-choice
            onClick={() => basics().choose(c.value)}
          >
            {result && (
              <span className={vision.resultIcon} data-result={result}>
                {result === "right" ? <IconCheck size={16} stroke={3} /> : <IconX size={16} stroke={3} />}
              </span>
            )}
            {c.label}
            <span className={vision.key} aria-hidden>
              {i + 1}
            </span>
          </Button>
        );
      })}
    </div>
  );
}

const VERDICT: Record<string, string> = {
  done: "Done",
  wrong: "Not quite",
  illegal: "Not allowed",
};

function Feedback({ state, restart }: { state: StepState; restart?: boolean }) {
  const f = state.feedback;
  return (
    <div role="status" aria-live="polite" data-reason="">
      {f && (
        <div
          className={vision.feedback}
          data-testid="basics-feedback"
          data-kind={f.kind}
          data-correct={String(f.kind === "done")}
        >
          <div className={vision.verdict}>
            {f.kind === "done" ? (
              <IconCircleCheck size={22} color="var(--mantine-color-teal-7)" aria-hidden />
            ) : f.kind === "illegal" ? (
              <IconAlertTriangle size={22} color="var(--mantine-color-red-7)" aria-hidden />
            ) : (
              <IconCircleX size={22} color="var(--mantine-color-red-7)" aria-hidden />
            )}
            <span>{VERDICT[f.kind]}</span>
            {restart && <RestartStep onClick={() => basics().restartStep()} />}
          </div>
          <Text size="sm" data-testid="basics-explanation">
            {f.text}
          </Text>
        </div>
      )}
    </div>
  );
}

/** How far a multi-move or tap step has got. */
function Progress({ step, state }: { step: Step; state: StepState }) {
  let text: string | null = null;
  if (step.kind === "play" && step.goal.type === "collect") {
    const left = step.goal.targets.length - state.found.length;
    text = `Stars left: ${left} · Moves: ${state.moves}`;
  } else if (step.kind === "play" && isMultiMove(step.goal)) {
    text = `Moves: ${state.moves}`;
  } else if (step.kind === "tap" && (step.need ?? step.targets.length) > 1) {
    text = `Found: ${state.found.length} of ${step.need ?? step.targets.length}`;
  }
  if (step.kind === "play" && state.status === "waiting") text = "The opponent is answering…";
  return text ? (
    <Text size="sm" c="dimmed" data-testid="basics-progress">
      {text}
    </Text>
  ) : null;
}

function StepPanel({
  lesson,
  index,
  step,
  state,
  side,
}: {
  lesson: Lesson;
  index: number;
  step: Step;
  state: StepState;
  side: Color;
}) {
  const touch = useContext(TouchLessons);
  const hint = useBasicsStore((s) => s.hint);
  const saveError = useBasicsStore((s) => s.saveError);
  const done = state.status === "done";
  const last = index === lesson.steps.length - 1;
  const canHint = !done && state.misses >= HINT_AFTER_MISSES && !hint && hintFor(step, state) !== null;
  const canRestart =
    step.kind !== "choice" && (state.moves > 0 || state.found.length > 0 || state.misses > 0);
  const retry = touch && canRestart && !!state.feedback && !done;
  const panel = useAnswerInView(state.feedback && `${state.status} ${state.misses}`);
  if (touch && done)
    return (
      <ScrollArea className={vision.scroll} type="auto">
        <div className={vision.section}>
          <Group gap="xs" wrap="nowrap" grow>
            <Button
              variant="default"
              aria-label="Start the step again"
              leftSection={<IconRotate size={16} />}
              onClick={() => basics().restartStep()}
            >
              Restart
            </Button>
            <Button aria-keyshortcuts="Enter" onClick={() => basics().next()}>
              {last ? "Finish the lesson" : "Next step"}
            </Button>
          </Group>
          <div role="status" data-testid="basics-feedback" data-correct="true">
            {state.feedback?.text && (
              <Text size="sm" data-testid="basics-explanation">
                {state.feedback.text}
              </Text>
            )}
          </div>
          {saveError && (
            <Alert color="red" data-testid="basics-save-error">
              Your progress could not be saved. {saveError}
            </Alert>
          )}
        </div>
      </ScrollArea>
    );
  return (
    <ScrollArea key={retry ? state.misses : 0} className={vision.scroll} type="auto" viewportRef={panel}>
      <div className={vision.section}>
        {retry && <Feedback state={state} restart />}
        {!touch && (
          <Group gap="xs" justify="space-between" wrap="nowrap">
            <SideTag side={side} />
            {step.kind === "play" && (
              <Text size="sm" c="dimmed" data-testid="basics-you-play">
                You play {sideName(learnerOf(step))}
              </Text>
            )}
          </Group>
        )}
        <Text className={classes.text} data-testid="basics-text">
          {step.text}
        </Text>
        <Progress step={step} state={state} />
        {step.kind === "choice" && <Choices step={step} state={state} />}
        {!retry && <Feedback state={state} />}
        {saveError && (
          <Alert color="red" variant="light" py="xs" data-testid="basics-save-error">
            Your progress could not be saved: {saveError}
          </Alert>
        )}
        <Group gap="xs" data-go-on={done ? "" : undefined}>
          {canHint && (
            <Button variant="light" leftSection={<IconBulb size={16} />} onClick={() => basics().showHint()}>
              Show a hint
            </Button>
          )}
          {canRestart && !retry && (
            <Button
              variant="default"
              leftSection={<IconRotate size={16} />}
              onClick={() => basics().restartStep()}
            >
              Start the step again
            </Button>
          )}
          {done && (
            <Button
              rightSection={<IconArrowRight size={16} />}
              aria-keyshortcuts="Enter"
              onClick={() => basics().next()}
            >
              {last ? "Finish the lesson" : "Next step"}
            </Button>
          )}
        </Group>
      </div>
    </ScrollArea>
  );
}

function LessonEnd({ lesson }: { lesson: Lesson }) {
  const progress = useSettingsStore((s) => s.settings.basicsProgress);
  const finished = isFinished(progress, lesson.id);
  const done = stepsDone(progress, lesson);
  const missing = lesson.steps.map((s, i) => ({ s, i })).filter(({ s }) => !done.has(s.id));
  const position = LESSONS.findIndex((l) => l.id === lesson.id);
  const following =
    LESSONS.slice(position + 1).find((l) => !isFinished(progress, l.id)) ??
    suggestedLesson(progress, LESSONS);
  return (
    <ScrollArea className={vision.scroll} type="auto">
      <div className={vision.section} data-testid="basics-end">
        <Text fw={700} size="lg">
          {finished ? "Lesson finished" : "End of the lesson"}
        </Text>
        <Text size="sm">
          {finished
            ? `${lesson.title}: ${lesson.summary.charAt(0).toLowerCase()}${lesson.summary.slice(1)} (FIDE Laws ${lesson.articles}).`
            : `Still to do: ${missing.map(({ i }) => `step ${i + 1}`).join(", ")}.`}
        </Text>
        {!finished && (
          <Group gap="xs">
            {missing.map(({ i }) => (
              <Button key={i} variant="default" size="xs" onClick={() => basics().goToStep(i)}>
                Step {i + 1}
              </Button>
            ))}
          </Group>
        )}
        <Group gap="xs">
          {following && following.id !== lesson.id && (
            <Button
              rightSection={<IconArrowRight size={16} />}
              onClick={() => basics().openLesson(following.id)}
            >
              Next lesson: {following.title}
            </Button>
          )}
          <Button
            variant="default"
            leftSection={<IconArrowBack size={16} />}
            onClick={() => basics().openLesson(null)}
          >
            All lessons
          </Button>
        </Group>
      </div>
    </ScrollArea>
  );
}

/**
 * Keys: 1–3 answer a question; Enter goes on once a step is done (on a focused
 * button other than an answer, Enter presses that button). Typing in a field
 * is left alone.
 */
function useBasicsKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || target?.closest("input, textarea, [role=dialog]")) return;
      const { lesson, index, step, ended } = basics();
      const s = lesson ? LESSONS.find((l) => l.id === lesson)?.steps[index] : undefined;
      if (!s || !step || ended) return;
      const onButton = target?.closest("button:not([data-basics-choice])");
      if (step.status === "done" && e.key === "Enter" && !onButton) {
        e.preventDefault();
        basics().next();
        return;
      }
      if (s.kind === "choice" && step.status === "playing") {
        const choice = s.choices[Number(e.key) - 1];
        if (choice) {
          e.preventDefault();
          basics().choose(choice.value);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** A move's sound when one is played, the wrong-move sound when one is put back. */
function useStepSounds(state: StepState | null) {
  const enabled = useSettingsStore((s) => s.settings.soundEnabled);
  const volume = useSettingsStore((s) => s.settings.soundVolume);
  const previous = useRef(state);
  useEffect(() => {
    const before = previous.current;
    previous.current = state;
    if (!enabled || !state || !before || state === before) return;
    if (state.misses > before.misses && before.fen === state.fen) void playSound("wrongMove", volume);
    else if (state.lastSan && state.fen !== before.fen && state.lastMove !== before.lastMove) {
      void playSound(soundForMove(state.lastSan), volume);
    }
  }, [state, enabled, volume]);
}

/** The opponent's reply, after a short pause. */
function useReply(state: StepState | null) {
  // The position waiting for its reply: a new one restarts the pause.
  const waitingAt = state?.status === "waiting" ? state.fen : null;
  useEffect(() => {
    if (waitingAt === null) return;
    const timer = setTimeout(() => basics().reply(), REPLY_DELAY_MS);
    return () => clearTimeout(timer);
  }, [waitingAt]);
}

function LessonPlay({ lesson }: { lesson: Lesson }) {
  const touch = useContext(TouchLessons);
  const index = useBasicsStore((s) => s.index);
  const state = useBasicsStore((s) => s.step);
  const ended = useBasicsStore((s) => s.ended);
  useBasicsKeys();
  useStepSounds(state);
  useReply(state);
  const step = lesson.steps[index];
  const { side, flip } = useBoardSide(step ? orientationOf(step) : "white", step?.id ?? "");
  if (!step || !state) return null;
  const flipButton = <FlipButton onFlip={flip} disabled={step.fixedSide} />;
  const number = LESSONS.findIndex((l) => l.id === lesson.id) + 1;
  return (
    <LearnShell
      board={<LessonBoard step={step} state={state} side={side} />}
      controls={!touch && flipButton}
      heading={
        <>
          <PanelHeader
            title={
              <span data-testid="basics-lesson">
                {number}. {lesson.title}
              </span>
            }
            backLabel="Back to the lessons"
            onBack={() => basics().openLesson(null)}
            right={
              <>
                {!ended && (
                  <span className={vision.counter} data-testid="basics-counter">
                    {touch && state.status === "done" && (
                      <IconCircleCheck
                        size={20}
                        color="var(--mantine-color-teal-7)"
                        aria-label="Step complete"
                        style={{ verticalAlign: "middle", marginRight: 4 }}
                      />
                    )}
                    Step {index + 1} / {lesson.steps.length}
                  </span>
                )}
                {touch && flipButton}
              </>
            }
          />
          <StepDots lesson={lesson} index={ended ? -1 : index} />
        </>
      }
    >
      {ended ? (
        <LessonEnd lesson={lesson} />
      ) : (
        <StepPanel
          key={`${lesson.id}-${index}`}
          lesson={lesson}
          index={index}
          step={step}
          state={state}
          side={side}
        />
      )}
    </LearnShell>
  );
}

/** Learn the basics: the rules of chess in short lessons, each step done on the board. */
export function BasicsSection() {
  const id = useBasicsStore((s) => s.lesson);
  const lesson = id ? LESSONS.find((l) => l.id === id) : undefined;
  if (lesson) return <LessonPlay key={lesson.id} lesson={lesson} />;
  return <LessonList />;
}

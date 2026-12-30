import { Alert, Button, Group, Loader, ScrollArea, Text } from "@mantine/core";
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
import { type CSSProperties, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { useAppStore } from "@/app/appStore";
import { createTransport } from "@/engine/engineStore";
import { QUALITY_LABEL } from "@/features/analysis/moveQuality";
import { Board, type BoardArrow, type BoardBadge } from "@/features/board/Board";
import { PromotionDialog } from "@/features/board/PromotionDialog";
import {
  type Color,
  checkedColor,
  currentFen,
  currentPosition,
  describeOutcome,
  exploreDests,
  gameOutcome,
  legalDests,
  needsPromotion,
  outcomeReason,
  positionFromFen,
  type SquareName,
} from "@/features/game/game";
import { MoveList } from "@/features/game/MoveList";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
import basicsCss from "../basics/Basics.module.css";
import { isFinished, stepsDone, suggestedLesson } from "../basics/progress";
import { stepBoard } from "../basics/stepBoard";
import { type ChoiceStep, HINT_AFTER_MISSES, hintFor, type StepState } from "../basics/steps";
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
import { bundledEngine, LearnEngine, usePauseWhenHidden } from "../learnEngine";
import vision from "../vision/BoardVision.module.css";
import css from "./Draws.module.css";
import { type Evaluator, engineStep, holdAsPlayStep, useDrawsStore } from "./drawsStore";
import { sideName } from "./explain";
import { DRAW_LESSONS, type DrawLesson, type DrawStep, type PracticeStep } from "./lessons";
import { learnerMoves, learnerToMove, type PracticeSession } from "./practice";
import { marksOf, nextToEvaluate, type TrySession, tryKind } from "./tryMoves";
import { DRAWS_DEPTH } from "./verdict";

const draws = useDrawsStore.getState;

function LessonList() {
  const progress = useSettingsStore((s) => s.settings.drawsProgress);
  const next = suggestedLesson(progress, DRAW_LESSONS);
  const finished = DRAW_LESSONS.filter((l) => isFinished(progress, l.id)).length;
  return (
    <LearnShell>
      <ScrollArea className={vision.scroll} type="auto">
        <Text data-lesson-intro="" size="sm" c="dimmed" px="sm" pt="sm">
          Theoretical draws: endings where the side behind saves the game with exact defence. Each lesson
          shows the idea, asks a question or two, then you hold the draw yourself. Every move is judged by
          Stockfish's evaluation, as the eval bar shows it: up to 1.5 pawns either way is still a draw.
        </Text>
        <Text size="sm" px="sm" pt={6} data-testid="draws-overall">
          {finished === DRAW_LESSONS.length
            ? `All ${DRAW_LESSONS.length} lessons finished.`
            : `${finished} of ${DRAW_LESSONS.length} lessons finished.`}
        </Text>
        <ol className={learn.list} aria-label="Theoretical draws lessons">
          {DRAW_LESSONS.map((l, i) => {
            const done = isFinished(progress, l.id);
            const steps = stepsDone(progress, l).size;
            const suggested = next?.id === l.id;
            return (
              <li key={l.id}>
                <button
                  type="button"
                  className={`${learn.row} ${basicsCss.lessonRow}`}
                  aria-label={l.title}
                  data-finished={done ? "" : undefined}
                  data-suggested={suggested ? "" : undefined}
                  aria-describedby={`draws-lesson-${l.id}`}
                  onClick={() => draws().openLesson(l.id)}
                >
                  <span className={basicsCss.number} aria-hidden>
                    {done ? <IconCheck size={16} stroke={3} /> : i + 1}
                  </span>
                  <span className={learn.rowText}>
                    {l.title}
                    <span className={basicsCss.summary} id={`draws-lesson-${l.id}`}>
                      {l.summary}
                      {done ? " · finished" : ""}
                    </span>
                  </span>
                  {suggested && <span className={basicsCss.nextBadge}>Next</span>}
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

/** Read, question and hold steps: the Basics board, with the refutation of a losing move drawn on it. */
function StepBoard({ step, state, side }: { step: DrawStep; state: StepState | null; side: Color }) {
  const hint = useDrawsStore((s) => s.hint);
  const sync = useDrawsStore((s) => s.sync);
  const review = useDrawsStore((s) => s.review);
  const asEngine = engineStep(step) ?? readAsChoice(step);
  const view = stepBoard(asEngine, state ?? readState(step), hint);
  const arrows: BoardArrow[] = [...view.arrows];
  // A losing move was put back: Stockfish's best reply to it is drawn on the board.
  if (review && !review.holds && review.reply) arrows.push(arrowOf(review.reply));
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
        interactive={view.interactive}
        showDests={false}
        syncToken={sync}
        onMove={(from, to) => draws().move(from, to)}
        squareSvgs={view.marks}
        arrows={arrows}
        marked={view.marked}
        footer={<div className={vision.sideStrip} data-side={side} aria-hidden />}
      />
    </div>
  );
}

/** Stockfish's best reply to a losing move, drawn in red. */
function arrowOf(uci: string): BoardArrow {
  return { from: uci.slice(0, 2) as SquareName, to: uci.slice(2, 4) as SquareName, brush: "red" };
}

/** A read step shown on the board as a question nobody answers: no moves, no marks. */
function readAsChoice(step: DrawStep): ChoiceStep {
  return { id: step.id, kind: "choice", fen: step.fen, text: step.text, choices: [], answer: "", reason: "" };
}

function readState(step: DrawStep): StepState {
  return {
    status: "done",
    fen: step.fen,
    moves: 0,
    line: 0,
    found: [],
    misses: 0,
    lastMove: null,
    lastSan: null,
    wrong: null,
    reply: null,
    feedback: null,
  };
}

/** Step buttons: done ones ticked, the current one marked; any step can be opened. */
function StepDots({ lesson, index }: { lesson: DrawLesson; index: number }) {
  const progress = useSettingsStore((s) => s.settings.drawsProgress);
  const done = stepsDone(progress, lesson);
  return (
    <ol className={basicsCss.dots} aria-label="Steps">
      {lesson.steps.map((s, i) => (
        <li key={s.id}>
          <button
            type="button"
            className={basicsCss.dot}
            data-done={done.has(s.id) ? "" : undefined}
            aria-current={i === index ? "step" : undefined}
            aria-label={`Step ${i + 1}${done.has(s.id) ? ", done" : ""}`}
            onClick={() => draws().goToStep(i)}
          >
            {done.has(s.id) && i !== index ? <IconCheck size={14} stroke={3} aria-hidden /> : i + 1}
          </button>
        </li>
      ))}
    </ol>
  );
}

/** The two answers to "Can White win?", with their number keys. */
function Choices({ step, state }: { step: ChoiceStep; state: StepState }) {
  return (
    <div
      className={vision.choices}
      style={
        {
          "--choices": step.choices.length,
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 10em), 1fr))",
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
            className={`${vision.choice} ${basicsCss.choice}`}
            variant={result === "right" ? "light" : "default"}
            color={result === "right" ? "teal" : result === "wrong" ? "red" : undefined}
            data-result={result}
            aria-keyshortcuts={String(i + 1)}
            data-draws-choice
            onClick={() => draws().choose(c.value)}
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

/** A verdict card: the headline (with an icon, not colour alone) and the reason. */
function Verdict({
  kind,
  title,
  restart,
  children,
}: {
  restart?: boolean;
  kind: "holds" | "loses" | "illegal" | "right" | "wrong";
  title: string;
  children?: ReactNode;
}) {
  const good = kind === "holds" || kind === "right";
  return (
    <div className={vision.feedback} data-testid="draws-verdict" data-kind={kind} data-correct={String(good)}>
      <div className={vision.verdict}>
        {good ? (
          <IconCircleCheck size={22} color="var(--mantine-color-teal-7)" aria-hidden />
        ) : kind === "illegal" ? (
          <IconAlertTriangle size={22} color="var(--mantine-color-red-7)" aria-hidden />
        ) : (
          <IconCircleX size={22} color="var(--mantine-color-red-7)" aria-hidden />
        )}
        <span>{title}</span>
        {restart && <RestartStep onClick={() => draws().restartStep()} />}
      </div>
      {children}
    </div>
  );
}

function EngineError() {
  const error = useDrawsStore((s) => s.engineError);
  return error ? (
    <Alert color="red" variant="light" py="xs" data-testid="draws-engine-error">
      Stockfish could not judge the move: {error}
    </Alert>
  ) : null;
}

function SaveError() {
  const error = useDrawsStore((s) => s.saveError);
  return error ? (
    <Alert color="red" variant="light" py="xs" data-testid="draws-save-error">
      Your progress could not be saved: {error}
    </Alert>
  ) : null;
}

function HoldPanel({
  step,
  state,
  restart,
}: {
  step: DrawStep & { kind: "hold" };
  state: StepState;
  restart?: boolean;
}) {
  const review = useDrawsStore((s) => s.review);
  const hint = useDrawsStore((s) => s.hint);
  const f = state.feedback;
  const asPlay = holdAsPlayStep(step);
  const canHint =
    state.status !== "done" && state.misses >= HINT_AFTER_MISSES && !hint && hintFor(asPlay, state) !== null;
  return (
    <>
      <div role="status" aria-live="polite" data-reason="">
        {f?.kind === "done" && (
          <Verdict kind="holds" title={review?.title ?? "Stockfish: still a draw"}>
            <Text size="sm" data-testid="draws-explanation">
              {step.done}
            </Text>
          </Verdict>
        )}
        {f?.kind === "wrong" && (
          <Verdict restart={restart} kind="loses" title={review?.title ?? "Stockfish: this loses"}>
            <Text size="sm" data-testid="draws-explanation">
              {review
                ? `${review.reason} ${state.misses >= HINT_AFTER_MISSES ? review.preferredText : "Try another move."}`.trim()
                : "Stockfish is looking at the move…"}
            </Text>
          </Verdict>
        )}
        {f?.kind === "illegal" && (
          <Verdict restart={restart} kind="illegal" title="Not allowed">
            <Text size="sm" data-testid="draws-explanation">
              {f.text}
            </Text>
          </Verdict>
        )}
      </div>
      <Group gap="xs">
        {canHint && (
          <Button variant="light" leftSection={<IconBulb size={16} />} onClick={() => draws().showHint()}>
            Show a hint
          </Button>
        )}
      </Group>
    </>
  );
}

function QuestionPanel({ step, state }: { step: DrawStep & { kind: "question" }; state: StepState }) {
  const asChoice = engineStep(step) as ChoiceStep;
  const f = state.feedback;
  return (
    <>
      <Choices step={asChoice} state={state} />
      <div role="status" aria-live="polite" data-reason="">
        {f && (
          <Verdict
            kind={f.kind === "done" ? "right" : "wrong"}
            title={f.kind === "done" ? "Right" : "Not quite"}
          >
            <Text size="sm" data-testid="draws-explanation">
              {f.text}
            </Text>
          </Verdict>
        )}
      </div>
    </>
  );
}

const learnerOf = (fen: string): Color => positionFromFen(fen).turn;

/** Stockfish's verdict on the learner's last move in the practice. */
function PracticeVerdict({ session }: { session: PracticeSession }) {
  const last = session.last;
  if (!last) return null;
  const san = session.game.moves.findLast((m) => m.uci === last.move)?.san ?? last.move;
  return (
    <Verdict kind={last.holds ? "holds" : "loses"} title={last.title}>
      <Text size="sm" data-testid="draws-explanation">
        {last.holds ? `${san} keeps the draw.` : `${last.reason} ${last.preferredText}`.trim()}
      </Text>
    </Verdict>
  );
}

/**
 * The page's own Stockfish while a lesson is open (not the Play page's: its
 * strength settings must not change), given to the store to judge moves.
 */
function useLessonEngine() {
  const page = useRef<LearnEngine | null>(null);
  useEffect(() => {
    const engine = new LearnEngine({
      engine: () => bundledEngine(useAppStore.getState().engines),
      createTransport,
    });
    page.current = engine;
    const evaluator: Evaluator = {
      async evaluate(startFen, moves) {
        const result = await engine.evaluate({ startFen, moves, depth: DRAWS_DEPTH });
        // The side to move after `moves`.
        const first = positionFromFen(startFen).turn;
        const turn: Color = moves.length % 2 === 0 ? first : first === "white" ? "black" : "white";
        return { ...result, turn };
      },
    };
    draws().setEvaluator(evaluator);
    return () => {
      page.current = null;
      if (draws().evaluator === evaluator) draws().setEvaluator(null);
      void engine.close();
    };
  }, []);
  usePauseWhenHidden(page);
}

function PracticeBoard({ session, side }: { session: PracticeSession; side: Color }) {
  const coordinates = useSettingsStore((s) => s.settings.boardCoordinates);
  const sync = useDrawsStore((s) => s.sync);
  const [promotion, setPromotion] = useState<{ from: SquareName; to: SquareName } | null>(null);
  const fen = currentFen(session.game);
  const pos = positionFromFen(fen);
  const last = session.game.moves.at(-1);
  const yours = learnerToMove(session);
  const review = session.last;
  const arrows: BoardArrow[] = [];
  if (review && !review.holds && review.reply && session.status === "lost")
    arrows.push(arrowOf(review.reply));
  return (
    <div className={vision.board}>
      <Board
        fen={fen}
        orientation={side}
        turnColor={pos.turn}
        dests={yours ? legalDests(pos) : new Map()}
        lastMove={last ? [last.from, last.to] : undefined}
        check={checkedColor(pos)}
        coordinates={coordinates}
        interactive={yours && !promotion}
        syncToken={sync}
        arrows={arrows}
        onMove={(from, to) => {
          if (needsPromotion(pos, from, to)) setPromotion({ from, to });
          else draws().move(from, to);
        }}
        footer={<div className={vision.sideStrip} data-side={side} aria-hidden />}
      />
      <PromotionDialog
        opened={promotion !== null}
        color={session.learner}
        onChoose={(role) => {
          if (promotion) draws().move(promotion.from, promotion.to, role);
          setPromotion(null);
        }}
        onCancel={() => {
          setPromotion(null);
          draws().cancelMove();
        }}
      />
    </div>
  );
}

/**
 * A question step's board while the question is open (and after): free for
 * both sides in turn, the last move's mark on its square, as in games.
 */
function TryBoard({ trial, side }: { trial: TrySession; side: Color }) {
  const sync = useDrawsStore((s) => s.sync);
  const [promotion, setPromotion] = useState<{ from: SquareName; to: SquareName } | null>(null);
  const fen = currentFen(trial.game);
  const pos = positionFromFen(fen);
  const last = trial.game.moves.at(-1);
  const mark = marksOf(trial).at(-1);
  const badges: BoardBadge[] =
    last && mark
      ? [{ square: last.to, text: QUALITY_LABEL[mark].symbol, color: QUALITY_LABEL[mark].color, name: mark }]
      : [];
  return (
    <div className={vision.board}>
      <Board
        fen={fen}
        orientation={side}
        turnColor={pos.turn}
        dests={exploreDests(pos)}
        lastMove={last ? [last.from, last.to] : undefined}
        check={checkedColor(pos)}
        coordinates
        interactive={!promotion}
        syncToken={sync}
        badges={badges}
        onMove={(from, to) => {
          if (needsPromotion(pos, from, to)) setPromotion({ from, to });
          else draws().move(from, to);
        }}
        footer={<div className={vision.sideStrip} data-side={side} aria-hidden />}
      />
      <PromotionDialog
        opened={promotion !== null}
        color={pos.turn}
        onChoose={(role) => {
          if (promotion) draws().move(promotion.from, promotion.to, role);
          setPromotion(null);
        }}
        onCancel={() => {
          setPromotion(null);
          draws().cancelMove();
        }}
      />
    </div>
  );
}

/**
 * The moves tried on a question step, each with its mark; never Stockfish's
 * evaluation (a 0.0 would give the answer away). Back to the position resets
 * the board.
 */
function TryMoves({ trial }: { trial: TrySession }) {
  const engineError = useDrawsStore((s) => s.engineError);
  useMoveSounds(trial.game);
  const kind = tryKind(trial.game.startFen);
  const marks = marksOf(trial);
  const tried = trial.game.moves.length > 0;
  const last = trial.game.moves.at(-1);
  const lastMark = marks.at(-1);
  const marking = nextToEvaluate(trial) !== null && !engineError;
  const over = gameOutcome(currentPosition(trial.game));
  if (kind === "none") {
    const turn = positionFromFen(trial.game.startFen).turn;
    return (
      <div className={css.try} data-testid="draws-try">
        <Text size="sm" fw={600}>
          Try moves
        </Text>
        <Text size="sm" c="dimmed" data-testid="draws-try-none">
          {turn === "white" ? "White" : "Black"} has no legal move here, so there is nothing to try.
        </Text>
      </div>
    );
  }
  return (
    <div className={css.try} data-testid="draws-try">
      <Group gap="xs" justify="space-between">
        <Text size="sm" fw={600}>
          Try moves
        </Text>
        <Button
          size="xs"
          variant="default"
          leftSection={<IconArrowBack size={16} />}
          disabled={!tried}
          onClick={() => draws().backToPosition()}
        >
          Back to the position
        </Button>
      </Group>
      <Text size="sm" c="dimmed">
        Test your idea: move pieces for either side. Stockfish marks each move, without a score, so the answer
        stays yours to find.
      </Text>
      {tried && (
        <div className={css.tryMoves}>
          <MoveList game={trial.game} qualities={marks} words={false} />
        </div>
      )}
      <div role="status" aria-live="polite" data-testid="draws-try-status">
        {marking ? (
          <Group gap="xs" wrap="nowrap">
            <Loader size="xs" />
            <Text size="sm" c="dimmed">
              Stockfish is marking the move…
            </Text>
          </Group>
        ) : (
          last &&
          lastMark && (
            <Text size="sm" data-testid="draws-try-mark" data-quality={lastMark}>
              {last.san}: {QUALITY_LABEL[lastMark].name}
            </Text>
          )
        )}
        {over?.kind === "insufficientMaterial"
          ? tried && (
              <Text size="sm" fw={600} data-testid="draws-try-dead">
                Dead position: whatever either side plays, nobody can ever checkmate. It stays a draw, so no
                move is better than another.
              </Text>
            )
          : over && (
              <Text size="sm" fw={600} data-testid="draws-try-over">
                {describeOutcome(over)}
              </Text>
            )}
      </div>
    </div>
  );
}

function PracticePanel({
  step,
  session,
  last,
}: {
  step: PracticeStep;
  session: PracticeSession;
  last: boolean;
}) {
  const engineError = useDrawsStore((s) => s.engineError);
  useMoveSounds(session.game);
  const played = learnerMoves(session);
  return (
    <>
      <Text
        size="sm"
        data-testid="draws-practice-count"
        data-your-move={learnerToMove(session) ? "" : undefined}
      >
        {session.status === "held"
          ? `Held for ${played} ${played === 1 ? "move" : "moves"}.`
          : `Your moves: ${played} of ${step.moves}`}
      </Text>
      <div role="status" aria-live="polite" data-reason="">
        <PracticeVerdict session={session} />
      </div>
      {session.status === "held" && (
        <Alert
          color="teal"
          variant="light"
          py="xs"
          data-testid="draws-practice-result"
          data-status="held"
          data-reason=""
        >
          <Text size="sm" fw={600}>
            Draw held
            {session.outcome
              ? ` · ${outcomeReason(session.outcome)}`
              : ` · ${step.moves} moves without a losing one`}
          </Text>
        </Alert>
      )}
      {session.status === "lost" && session.last?.holds !== false && (
        <Alert
          color="red"
          variant="light"
          py="xs"
          data-testid="draws-practice-result"
          data-status="lost"
          data-reason=""
        >
          <Text size="sm" fw={600}>
            Lost{session.outcome ? ` · ${outcomeReason(session.outcome)}` : ""}
          </Text>
        </Alert>
      )}
      {session.judging !== null && !engineError && (
        <Group gap="xs">
          <Loader size="xs" />
          <Text size="sm" c="dimmed">
            Stockfish is judging your move…
          </Text>
        </Group>
      )}
      <MoveList game={session.game} />
      <Group gap="xs" data-go-on={session.status === "playing" ? undefined : ""}>
        {session.status === "lost" && session.last?.holds === false && (
          <Button leftSection={<IconArrowBack size={16} />} onClick={() => draws().takeBack()}>
            Take back
          </Button>
        )}
        <Button
          variant="default"
          leftSection={<IconRotate size={16} />}
          onClick={() => draws().restartStep()}
        >
          Start again
        </Button>
        {session.status === "held" && (
          <Button rightSection={<IconArrowRight size={16} />} onClick={() => draws().next()}>
            {last ? "Finish the lesson" : "Next step"}
          </Button>
        )}
      </Group>
    </>
  );
}

function StepPanel({ lesson, index, step }: { lesson: DrawLesson; index: number; step: DrawStep }) {
  const state = useDrawsStore((s) => s.step);
  const practice = useDrawsStore((s) => s.practice);
  const trial = useDrawsStore((s) => s.trial);
  const review = useDrawsStore((s) => s.review);
  const last = index === lesson.steps.length - 1;
  const done = step.kind === "read" || state?.status === "done";
  const side = learnerOf(step.fen);
  const touch = useContext(TouchLessons);
  const canRestart = step.kind === "hold" && !!state && state.misses > 0 && state.status !== "done";
  const retry = touch && canRestart && !!state.feedback;
  const reason = state?.feedback
    ? `${state.status} ${state.misses} ${review?.title}`
    : practice && (practice.last || practice.status !== "playing")
      ? `${practice.game.moves.length} ${practice.last?.preferredText}`
      : null;
  const panel = useAnswerInView(reason);
  const hold = step.kind === "hold" && state && <HoldPanel step={step} state={state} restart={retry} />;
  return (
    <ScrollArea key={retry ? state.misses : 0} className={vision.scroll} type="auto" viewportRef={panel}>
      <div className={vision.section} data-draw-step={step.kind}>
        {retry && hold}
        <Group gap="xs" justify="space-between" wrap="nowrap">
          <span className={vision.sideTag} data-side={side} data-testid="draws-side-tag">
            {sideName(side)} to move
          </span>
          {(step.kind === "hold" || step.kind === "practice") && (
            <Text size="sm" c="dimmed" data-testid="draws-you-play">
              You play {sideName(side)}
            </Text>
          )}
        </Group>
        <Text className={basicsCss.text} data-testid="draws-text">
          {step.text}
        </Text>
        {step.kind === "question" && state && <QuestionPanel step={step} state={state} />}
        {!retry && hold}
        {step.kind === "practice" && practice && <PracticePanel step={step} session={practice} last={last} />}
        <EngineError />
        <SaveError />
        {step.kind !== "practice" && (
          <Group gap="xs" data-draw-actions="" data-go-on={state?.status === "done" ? "" : undefined}>
            {canRestart && !retry && (
              <Button
                variant="default"
                leftSection={<IconRotate size={16} />}
                onClick={() => draws().restartStep()}
              >
                Start the step again
              </Button>
            )}
            {done && (
              <Button
                rightSection={<IconArrowRight size={16} />}
                aria-keyshortcuts="Enter"
                onClick={() => draws().next()}
              >
                {last ? "Finish the lesson" : "Next step"}
              </Button>
            )}
          </Group>
        )}
        {step.kind === "question" && trial && <TryMoves trial={trial} />}
      </div>
    </ScrollArea>
  );
}

function LessonEnd({ lesson }: { lesson: DrawLesson }) {
  const progress = useSettingsStore((s) => s.settings.drawsProgress);
  const finished = isFinished(progress, lesson.id);
  const done = stepsDone(progress, lesson);
  const missing = lesson.steps.map((s, i) => ({ s, i })).filter(({ s }) => !done.has(s.id));
  const position = DRAW_LESSONS.findIndex((l) => l.id === lesson.id);
  const following =
    DRAW_LESSONS.slice(position + 1).find((l) => !isFinished(progress, l.id)) ??
    suggestedLesson(progress, DRAW_LESSONS);
  return (
    <ScrollArea className={vision.scroll} type="auto">
      <div className={vision.section} data-testid="draws-end">
        <Text fw={700} size="lg">
          {finished ? "Lesson finished" : "End of the lesson"}
        </Text>
        <Text size="sm">
          {finished
            ? `${lesson.title}: ${lesson.summary.charAt(0).toLowerCase()}${lesson.summary.slice(1)}. Theory: ${lesson.source}.`
            : `Still to do: ${missing.map(({ i }) => `step ${i + 1}`).join(", ")}.`}
        </Text>
        {!finished && (
          <Group gap="xs">
            {missing.map(({ i }) => (
              <Button key={i} variant="default" size="xs" onClick={() => draws().goToStep(i)}>
                Step {i + 1}
              </Button>
            ))}
          </Group>
        )}
        <Group gap="xs">
          {following && following.id !== lesson.id && (
            <Button
              rightSection={<IconArrowRight size={16} />}
              onClick={() => draws().openLesson(following.id)}
            >
              Next lesson: {following.title}
            </Button>
          )}
          <Button
            variant="default"
            leftSection={<IconArrowBack size={16} />}
            onClick={() => draws().openLesson(null)}
          >
            All lessons
          </Button>
        </Group>
      </div>
    </ScrollArea>
  );
}

/** Keys: 1–2 answer a question; Enter goes on once a step is done. Typing in a field is left alone. */
function useDrawsKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || target?.closest("input, textarea, [role=dialog]")) return;
      const { lesson, index, step, practice, ended } = draws();
      const s = lesson ? DRAW_LESSONS.find((l) => l.id === lesson)?.steps[index] : undefined;
      if (!s || ended) return;
      const onButton = target?.closest("button:not([data-draws-choice])");
      const isDone =
        s.kind === "read" ||
        step?.status === "done" ||
        (s.kind === "practice" && practice?.status === "held");
      if (isDone && e.key === "Enter" && !onButton) {
        e.preventDefault();
        draws().next();
        return;
      }
      if (s.kind === "question" && step?.status === "playing") {
        const value = { "1": "yes", "2": "no" }[e.key];
        if (value) {
          e.preventDefault();
          draws().choose(value);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

function LessonPlay({ lesson }: { lesson: DrawLesson }) {
  const touch = useContext(TouchLessons);
  const index = useDrawsStore((s) => s.index);
  const state = useDrawsStore((s) => s.step);
  const practice = useDrawsStore((s) => s.practice);
  const trial = useDrawsStore((s) => s.trial);
  const ended = useDrawsStore((s) => s.ended);
  useDrawsKeys();
  useLessonEngine();
  const step = lesson.steps[index];
  // The learner always plays the side to move.
  const { side, flip } = useBoardSide(step ? learnerOf(step.fen) : "white", step?.id ?? "");
  if (!step) return null;
  const flipButton = <FlipButton onFlip={flip} />;
  const number = DRAW_LESSONS.findIndex((l) => l.id === lesson.id) + 1;
  const board =
    step.kind === "practice" && practice ? (
      <PracticeBoard session={practice} side={side} />
    ) : step.kind === "question" && trial && tryKind(step.fen) !== "none" ? (
      <TryBoard trial={trial} side={side} />
    ) : (
      <StepBoard step={step} state={state} side={side} />
    );
  return (
    <LearnShell
      board={board}
      controls={!touch && flipButton}
      heading={
        <>
          <PanelHeader
            title={
              <span data-testid="draws-lesson">
                {number}. {lesson.title}
              </span>
            }
            backLabel="Back to the lessons"
            onBack={() => draws().openLesson(null)}
            right={
              <>
                {!ended && (
                  <span className={vision.counter} data-testid="draws-counter">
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
        <StepPanel key={`${lesson.id}-${index}`} lesson={lesson} index={index} step={step} />
      )}
    </LearnShell>
  );
}

/** Learn → Theoretical draws: endings that are drawn with exact defence, each move judged by Stockfish. */
export function DrawsSection() {
  const id = useDrawsStore((s) => s.lesson);
  const lesson = id ? DRAW_LESSONS.find((l) => l.id === id) : undefined;
  if (lesson) return <LessonPlay key={lesson.id} lesson={lesson} />;
  return <LessonList />;
}

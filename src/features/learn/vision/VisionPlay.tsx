import { Alert, Button, Group, ScrollArea, Text } from "@mantine/core";
import { IconCheck, IconCircleCheck, IconCircleX, IconPlayerPlay, IconX } from "@tabler/icons-react";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useState } from "react";
import { Board } from "@/features/board/Board";
import type { Color, SquareName } from "@/features/game/game";
import { LearnShell, PanelHeader } from "../LearnShell";
import classes from "./BoardVision.module.css";
import {
  answerOf,
  choiceForKey,
  goesOnByItself,
  hasChoices,
  itemName,
  keyOf,
  modeOf,
  moveSan,
  moveWords,
  type Question,
} from "./drills";
import { PIECE_NAME } from "./geometry";
import { boardView } from "./marks";
import { percent, seconds } from "./progress";
import { ALL_SQUARES } from "./squares";
import { isOver, plannedQuestions, score, type VisionSession } from "./visionSession";
import { useVisionStore } from "./visionStore";

/** After a right answer in a quick drill, the next question comes after this pause… */
export const NEXT_AFTER_RIGHT_MS = 700;
/** …shorter in a sprint, where the clock is running. */
export const NEXT_AFTER_RIGHT_SPRINT_MS = 300;

const vision = useVisionStore.getState;

const sideName = (side: Color) => (side === "white" ? "White" : "Black");

/**
 * "Seen from White" or "Seen from Black", large on the board in that
 * side's colour, when a session starts and whenever the side changes. It
 * never blocks the board (clicks go through) and goes after `SIDE_FLASH_MS`;
 * with reduced motion it is shown and hidden without fading.
 */
function SideFlash({ session }: { session: VisionSession }) {
  const { flash, shownAt, askedAt, side, status } = session;
  const [until, setUntil] = useState<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new question (shownAt) starts its own flash
  useEffect(() => {
    const left = askedAt - Date.now();
    if (!flash || left <= 0) {
      setUntil(null);
      return;
    }
    setUntil(askedAt);
    const timer = setTimeout(() => setUntil(null), left);
    return () => clearTimeout(timer);
  }, [flash, shownAt, askedAt]);
  if (until === null || status !== "asking") return null;
  return (
    <div
      className={classes.flash}
      data-side={side}
      data-testid="vision-side-flash"
      role="status"
      style={{ animationDuration: `${Math.max(0, until - shownAt)}ms` }}
    >
      Seen from {sideName(side)}
    </div>
  );
}

/** The question's side in its colour: "Seen from White" (a white pill) or "Seen from Black" (a black pill). */
function SideTag({ side }: { side: Color }) {
  return (
    <span className={classes.sideTag} data-side={side} data-testid="vision-side-tag">
      Seen from {sideName(side)}
    </span>
  );
}

/** The board for the question on screen: click a square, play a move, or just look. */
function VisionBoard({ session }: { session: VisionSession }) {
  const view = boardView(session);
  const q = session.question;
  const asking = session.status === "asking";
  const coordinates =
    session.settings.coordinates === "squares" ? "squares" : session.settings.coordinates === "edges";
  // The piece may be dropped anywhere (no dots give its moves away); a square it cannot reach is a wrong answer.
  const dests = useMemo(
    () =>
      q.kind === "move"
        ? new Map([[q.from, ALL_SQUARES.filter((sq) => sq !== q.from)]])
        : new Map<SquareName, SquareName[]>(),
    [q],
  );
  const onSquare = (square: SquareName) => {
    const s = vision().session;
    if (!s) return;
    if (s.question.kind === "find") {
      if (s.status === "asking") vision().answer(square);
      // After a miss, clicking the right square goes on.
      else if (s.status === "answered" && square === s.question.square) vision().next();
    } else if (s.question.kind === "reach") {
      vision().pick(square);
    }
  };
  return (
    <div className={classes.board}>
      <Board
        fen={view.fen}
        orientation={session.side}
        turnColor={session.side}
        dests={dests}
        lastMove={undefined}
        check={false}
        coordinates={coordinates}
        interactive={asking && q.kind === "move"}
        showDests={false}
        syncToken={session.answers.length}
        onMove={(_, to) => vision().answer(to)}
        onSquare={onSquare}
        squareSvgs={view.marks}
        arrows={view.arrows}
        overlay={
          <div className={classes.overlayStack}>
            {view.covered && (
              <div className={classes.cover} data-testid="vision-cover">
                <Text fw={600}>Answer from memory</Text>
                <Text size="sm">
                  {q.kind === "distance"
                    ? "The board shows the piece and a shortest route once you have answered."
                    : "The board shows the square once you have answered."}
                </Text>
              </div>
            )}
            <SideFlash session={session} />
          </div>
        }
        footer={
          session.status === "done" ? undefined : (
            <div
              className={classes.sideStrip}
              data-side={session.side}
              data-testid="vision-side-strip"
              aria-hidden
            />
          )
        }
      />
    </div>
  );
}

/** The question in big letters, in a pill of the side's colour, with the side named; then in words. */
function Prompt({ q, side }: { q: Question; side: Color }) {
  let big: ReactNode;
  let words: string;
  switch (q.kind) {
    case "find":
      big = q.square;
      words = "Click this square on the board.";
      break;
    case "name":
      big = "?";
      words = "Which square is marked?";
      break;
    case "color":
      big = q.square;
      words = "Light or dark?";
      break;
    case "move":
      big = moveSan(q.piece, q.to);
      words = `${moveWords(q.piece, q.to)}: play it on the board.`;
      break;
    case "reach":
      big = `${PIECE_NAME[q.piece]} on ${q.from}`;
      words = "Click every square it can move to, then Check.";
      break;
    case "same-diagonal":
      big = `${q.a} · ${q.b}`;
      words = `Are ${q.a} and ${q.b} on the same diagonal?`;
      break;
    case "pick-diagonal":
      big = q.anchor;
      words = `Which of these shares a diagonal with ${q.anchor}?`;
      break;
    case "name-diagonal":
      big = "?";
      words = "Which diagonal is marked? Name it by its end squares.";
      break;
    case "distance":
      big = `${PIECE_NAME[q.piece]} ${q.from} → ${q.to}`;
      words = `Fewest moves for a ${q.piece} from ${q.from} to ${q.to}?`;
      break;
  }
  return (
    <div className={classes.prompt}>
      <SideTag side={side} />
      <div className={classes.promptPill} data-side={side}>
        <span className={classes.promptBig} data-testid="vision-prompt">
          {big}
        </span>
      </div>
      <div className={classes.promptWords} data-testid="vision-words">
        {words}
      </div>
    </div>
  );
}

/** Choice buttons, each with its key: 1–3, L and D, Y and N, or the number itself. */
function Choices({ session }: { session: VisionSession }) {
  const q = session.question;
  if (!hasChoices(q)) return null;
  const answered = session.status === "answered";
  const right = answerOf(q);
  const given = session.answers.at(-1)?.given;
  return (
    <div className={classes.choices} style={{ "--choices": q.choices.length } as CSSProperties}>
      {q.choices.map((c) => {
        const result = !answered
          ? undefined
          : c.value === right
            ? "right"
            : c.value === given
              ? "wrong"
              : undefined;
        return (
          <Button
            key={c.value}
            className={classes.choice}
            variant={result === "right" ? "light" : "default"}
            color={result === "right" ? "teal" : result === "wrong" ? "red" : undefined}
            data-result={result}
            aria-keyshortcuts={keyOf(q.choices, c).toUpperCase()}
            onClick={() => vision().answer(c.value)}
          >
            {/* In the top-left corner, so the label keeps the button's whole width. */}
            {result && (
              <span className={classes.resultIcon} data-result={result}>
                {result === "right" ? <IconCheck size={16} stroke={3} /> : <IconX size={16} stroke={3} />}
              </span>
            )}
            {c.label}
            {keyOf(q.choices, c) !== c.label.toLowerCase() && (
              <span className={classes.key} aria-hidden>
                {keyOf(q.choices, c).toUpperCase()}
              </span>
            )}
          </Button>
        );
      })}
    </div>
  );
}

function Feedback({ session }: { session: VisionSession }) {
  const v = session.verdict;
  const last = session.answers.at(-1);
  return (
    <div role="status" aria-live="polite">
      {v && last && (
        <div className={classes.feedback} data-testid="vision-feedback" data-correct={String(v.correct)}>
          <div className={classes.verdict}>
            {v.correct ? (
              <IconCircleCheck size={22} color="var(--mantine-color-teal-7)" aria-hidden />
            ) : (
              <IconCircleX size={22} color="var(--mantine-color-red-7)" aria-hidden />
            )}
            <span>{v.correct ? "Right" : "Wrong"}</span>
            <span className={classes.counter}>{seconds(last.ms)}</span>
          </div>
          {!v.correct && session.question.kind !== "reach" && (
            <Text size="sm">
              The answer: <b>{v.answer}</b>
            </Text>
          )}
          {v.sentence && (
            <Text size="sm" data-testid="vision-sentence">
              {v.sentence}
            </Text>
          )}
        </div>
      )}
    </div>
  );
}

/** Keys: 1–3 and the letters on the buttons answer; Enter (or Space) checks or goes on. */
function useVisionKeys(session: VisionSession) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || target?.closest("input, textarea, [role=dialog]")) return;
      const s = vision().session;
      if (!s || s.status === "done") return;
      const q = s.question;
      if (s.status === "answered" && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        vision().next();
        return;
      }
      if (s.status !== "asking") return;
      if (q.kind === "reach" && e.key === "Enter") {
        e.preventDefault();
        vision().check();
        return;
      }
      if (!hasChoices(q)) return;
      const choice = choiceForKey(q.choices, e.key);
      if (choice) {
        e.preventDefault();
        vision().answer(choice.value);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // A right answer in a quick drill goes on by itself after a moment.
  const goOn = session.status === "answered" && session.verdict?.correct && goesOnByItself(session.drill);
  const pause = session.endsAt === null ? NEXT_AFTER_RIGHT_MS : NEXT_AFTER_RIGHT_SPRINT_MS;
  useEffect(() => {
    if (!goOn) return;
    const timer = setTimeout(() => vision().next(), pause);
    return () => clearTimeout(timer);
  }, [goOn, pause]);
}

/** A sprint's time left, in whole seconds; it ends the session when the time is up. */
function useSprintClock(session: VisionSession): number | null {
  const [now, setNow] = useState(() => Date.now());
  const endsAt = session.status === "done" ? null : session.endsAt;
  useEffect(() => {
    if (endsAt === null) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      vision().tick();
    }, 200);
    return () => clearInterval(timer);
  }, [endsAt]);
  return endsAt === null ? null : Math.max(0, Math.ceil((endsAt - now) / 1000));
}

function QuestionPanel({ session }: { session: VisionSession }) {
  const q = session.question;
  const answered = session.status === "answered";
  const sc = score(session);
  const last = answered && isOver(session, Date.now());
  return (
    <>
      <Prompt q={q} side={session.side} />
      <ScrollArea className={classes.scroll} type="auto">
        <div className={classes.section}>
          <Choices session={session} />
          {q.kind === "find" && !answered && (
            <Text size="sm" c="dimmed">
              Click the square on the board.
            </Text>
          )}
          {q.kind === "move" && !answered && (
            <Text size="sm" c="dimmed">
              Move the {q.piece} by clicking or dragging it.
            </Text>
          )}
          {q.kind === "reach" && !answered && (
            <Button variant="default" onClick={() => vision().check()} aria-keyshortcuts="Enter">
              Check ({session.picked.length} {session.picked.length === 1 ? "square" : "squares"})
            </Button>
          )}
          <Feedback session={session} />
          {answered && (
            <Button onClick={() => vision().next()} aria-keyshortcuts="Enter" rightSection={<Kbd />}>
              {last ? "See the results" : "Next"}
            </Button>
          )}
          <Text size="sm" c="dimmed" data-testid="vision-score">
            {sc.answered === 0
              ? "Score: right at the first try."
              : `${sc.correct} of ${sc.answered} right at the first try`}
          </Text>
        </div>
      </ScrollArea>
    </>
  );
}

function Kbd() {
  return (
    <span className={classes.key} aria-hidden>
      Enter
    </span>
  );
}

function Results({ session }: { session: VisionSession }) {
  const sc = score(session);
  const save = useVisionStore((s) => s.save);
  return (
    <ScrollArea className={classes.scroll} type="auto">
      <div className={classes.section} data-testid="vision-results">
        <Text fw={700}>{session.stopped ? "Stopped early" : "Session finished"}</Text>
        <Group grow align="flex-start">
          <div>
            <div className={classes.stat} data-testid="vision-result-score">
              {sc.correct} / {sc.answered}
            </div>
            <Text size="xs" c="dimmed">
              right at the first try ({percent(sc.accuracy)})
            </Text>
          </div>
          <div>
            <div className={classes.stat} data-testid="vision-result-time">
              {seconds(sc.medianMs)}
            </div>
            <Text size="xs" c="dimmed">
              median time to answer
            </Text>
          </div>
        </Group>
        {session.endsAt !== null && (
          <Text size="sm">{`${sc.answered} answered in ${(session.endsAt - session.startedAt) / 1000} seconds.`}</Text>
        )}
        <Text size="sm" data-testid="vision-missed">
          {sc.missed.length === 0
            ? "Nothing missed."
            : `Missed: ${sc.missed.map(itemName).join(", ")}. Squares you miss tend to come up earlier next time.`}
        </Text>
        {save.status === "saving" && (
          <Text size="sm" c="dimmed">
            Saving…
          </Text>
        )}
        {save.status === "saved" && (
          <Text size="sm" c="dimmed" data-testid="vision-saved">
            Saved to your progress.
          </Text>
        )}
        {save.status === "error" && (
          <Alert color="red" variant="light" py="xs" title="Not saved">
            <Text size="sm">{save.message}</Text>
            <Button size="compact-sm" variant="default" mt="xs" onClick={() => void vision().saveSession()}>
              Try again
            </Button>
          </Alert>
        )}
        <Group grow>
          <Button leftSection={<IconPlayerPlay size={16} />} onClick={() => vision().start()}>
            Again
          </Button>
          <Button variant="default" onClick={() => vision().closeSession()}>
            Done
          </Button>
        </Group>
      </div>
    </ScrollArea>
  );
}

/** A Board vision session: the question, the board, and the results at the end. */
export function VisionPlay({ session, tabs }: { session: VisionSession; tabs: ReactNode }) {
  useVisionKeys(session);
  const left = useSprintClock(session);
  const done = session.status === "done";
  const planned = plannedQuestions(session.settings);
  const number = Math.min(
    session.answers.length + (session.status === "asking" ? 1 : 0),
    planned ?? Infinity,
  );
  const counter = done
    ? null
    : left !== null
      ? `0:${String(left).padStart(2, "0")}`
      : `${Math.max(1, number)} / ${planned}`;
  return (
    <LearnShell tabs={tabs} board={<VisionBoard session={session} />}>
      <PanelHeader
        title={<span data-testid="vision-drill">{modeOf(session.drill).label}</span>}
        backLabel={done ? "Back to the drill" : "Stop the session"}
        onBack={() => (done ? vision().closeSession() : vision().stop())}
        right={
          counter && (
            <span className={classes.counter} data-testid="vision-counter">
              {counter}
            </span>
          )
        }
      />
      {done ? <Results session={session} /> : <QuestionPanel session={session} />}
    </LearnShell>
  );
}

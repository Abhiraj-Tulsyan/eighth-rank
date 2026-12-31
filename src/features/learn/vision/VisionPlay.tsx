import { Alert, Button, Group, ScrollArea, Text } from "@mantine/core";
import { IconCheck, IconCircleCheck, IconCircleX, IconPlayerPlay, IconX } from "@tabler/icons-react";
import { type CSSProperties, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { Board } from "@/features/board/Board";
import type { Color, SquareName } from "@/features/game/game";
import { LearnShell, PanelHeader, TouchLessons, useAnswerInView } from "../LearnShell";
import classes from "./BoardVision.module.css";
import { HuntPanel, HuntResultLists, huntPrompt, huntVerdict } from "./ChecksCapturesPanel";
import { anywhereDests, type HuntPhase, missedMoves } from "./checksCaptures";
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
export function SideTag({ side }: { side: Color }) {
  return (
    <span className={classes.sideTag} data-side={side} data-testid="vision-side-tag">
      Seen from {sideName(side)}
    </span>
  );
}

/** The board for the question on screen: click a square, play a move, or just look. */
function VisionBoard({ session }: { session: VisionSession }) {
  const touch = useContext(TouchLessons);
  const view = boardView(session);
  const q = session.question;
  const asking = session.status === "asking";
  const coordinates =
    session.settings.coordinates === "squares" ? "squares" : session.settings.coordinates === "edges";
  // The piece may be dropped anywhere (no dots give its moves away); a square it cannot reach is a wrong answer.
  // Checks and captures: any piece of the side to move, anywhere but on its own pieces.
  const dests = useMemo(
    () =>
      q.kind === "move"
        ? new Map([[q.from, ALL_SQUARES.filter((sq) => sq !== q.from)]])
        : q.kind === "checks-captures"
          ? anywhereDests(q.position.fen)
          : new Map<SquareName, SquareName[]>(),
    [q],
  );
  const hunting = q.kind === "checks-captures";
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
    <div
      className={classes.board}
      // The position asked (lichess puzzle id and FEN), for tools and tests.
      data-position={hunting ? q.position.id : undefined}
      data-fen={hunting ? q.position.fen : undefined}
    >
      <Board
        fen={view.fen}
        orientation={session.side}
        turnColor={hunting ? q.position.side : session.side}
        dests={dests}
        lastMove={view.lastMove}
        check={false}
        coordinates={coordinates}
        interactive={asking && (q.kind === "move" || hunting)}
        showDests={false}
        // Every try goes back, so each one redraws the position.
        syncToken={session.answers.length * 1000 + (session.hunt?.tries.length ?? 0)}
        onMove={(from, to) => (hunting ? vision().huntTry(from, to) : vision().answer(to))}
        onSquare={onSquare}
        squareSvgs={view.marks}
        arrows={view.arrows}
        overlay={
          <div className={classes.overlayStack}>
            {view.covered && (
              <div className={classes.cover} data-testid="vision-cover">
                <Text fw={600}>Answer from memory</Text>
                {!touch && (
                  <Text size="sm">
                    {q.kind === "distance"
                      ? "The board shows the piece and a shortest route once you have answered."
                      : "The board shows the square once you have answered."}
                  </Text>
                )}
              </div>
            )}
            {(!touch || !view.covered) && <SideFlash session={session} />}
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
function Prompt({ q, side, phase }: { q: Question; side: Color; phase?: HuntPhase | "result" }) {
  const touch = useContext(TouchLessons);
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
      words = touch ? moveWords(q.piece, q.to) : `${moveWords(q.piece, q.to)}: play it on the board.`;
      break;
    case "reach":
      big = `${PIECE_NAME[q.piece]} on ${q.from}`;
      words = touch ? "Tap every square it can reach." : "Click every square it can move to, then Check.";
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
    case "checks-captures":
      ({ big, words } = huntPrompt(q, phase ?? "checks"));
      if (touch && phase !== "result")
        words = `${q.position.side === "white" ? "White" : "Black"} to move · Step ${phase === "captures" ? 2 : 1} of 2`;
      break;
  }
  return (
    <div className={classes.prompt}>
      {(!touch || q.kind !== "color") && <SideTag side={side} />}
      {(!touch || big !== "?") && (
        <div className={classes.promptPill} data-side={side}>
          <span className={classes.promptBig} data-testid="vision-prompt">
            {big}
          </span>
        </div>
      )}
      {(!touch || !["find", "name", "color", "same-diagonal", "name-diagonal"].includes(q.kind)) && (
        <div className={classes.promptWords} data-testid="vision-words">
          {words}
        </div>
      )}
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
    <div role="status" aria-live="polite" data-reason="">
      {v && last && (
        <div className={classes.feedback} data-testid="vision-feedback" data-correct={String(v.correct)}>
          <div className={classes.verdict}>
            {v.correct ? (
              <IconCircleCheck size={22} color="var(--mantine-color-teal-7)" aria-hidden />
            ) : (
              <IconCircleX size={22} color="var(--mantine-color-red-7)" aria-hidden />
            )}
            <span>
              {session.question.kind === "checks-captures"
                ? huntVerdict(session)
                : v.correct
                  ? "Right"
                  : "Wrong"}
            </span>
            <span className={classes.counter}>{seconds(last.ms)}</span>
          </div>
          {!v.correct && session.question.kind !== "reach" && session.question.kind !== "checks-captures" && (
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
      if (q.kind === "checks-captures" && e.key === "Enter") {
        e.preventDefault(); // not also a click on the focused Done button
        vision().huntDone();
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
  const touch = useContext(TouchLessons);
  const q = session.question;
  const answered = session.status === "answered";
  const sc = score(session);
  const last = answered && isOver(session, Date.now());
  // A right answer that goes on by itself has its tick on the button: nothing to read, nothing moves.
  const goesOn = answered && session.verdict?.correct && goesOnByItself(session.drill);
  const tries = session.hunt?.tries.length;
  const panel = useAnswerInView(
    answered && !goesOn ? String(session.answers.length) : tries ? `try ${tries}` : null,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new question starts at the top
  useEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [q]);
  return (
    <ScrollArea className={classes.scroll} type="auto" viewportRef={panel}>
      <div className={classes.section}>
        <Choices session={session} />
        {!touch && q.kind === "find" && !answered && (
          <Text size="sm" c="dimmed">
            Click the square on the board.
          </Text>
        )}
        {!touch && q.kind === "move" && !answered && (
          <Text size="sm" c="dimmed">
            Move the {q.piece} by clicking or dragging it.
          </Text>
        )}
        {q.kind === "reach" && !answered && (
          <Button variant="default" onClick={() => vision().check()} aria-keyshortcuts="Enter">
            Check ({session.picked.length} {session.picked.length === 1 ? "square" : "squares"})
          </Button>
        )}
        {q.kind === "checks-captures" && !answered && <HuntPanel session={session} touch={touch} />}
        <Feedback session={session} />
        {q.kind === "checks-captures" && answered && <HuntResultLists session={session} />}
        {answered && (
          <Button
            data-go-on={goesOn ? undefined : ""}
            onClick={() => vision().next()}
            aria-keyshortcuts="Enter"
            rightSection={<Kbd />}
          >
            {last ? "See the results" : "Next"}
          </Button>
        )}
        {(!touch || sc.answered > 0) && (
          <Text size="sm" c="dimmed" data-testid="vision-score">
            {q.kind === "checks-captures"
              ? sc.answered === 0
                ? "Score: positions with everything found and no wrong try."
                : `${sc.correct} of ${sc.answered} positions with everything found and no wrong try`
              : sc.answered === 0
                ? "Score: right at the first try."
                : `${sc.correct} of ${sc.answered} right at the first try`}
          </Text>
        )}
      </div>
    </ScrollArea>
  );
}

export function Kbd() {
  return (
    <span className={classes.key} aria-hidden>
      Enter
    </span>
  );
}

function Results({ session }: { session: VisionSession }) {
  const sc = score(session);
  const save = useVisionStore((s) => s.save);
  const hunting = session.drill === "checks-captures";
  const missed = hunting ? missedMoves(session.answers) : sc.missed.map(itemName);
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
              {hunting ? "positions with everything found" : "right at the first try"} ({percent(sc.accuracy)}
              )
            </Text>
          </div>
          <div>
            <div className={classes.stat} data-testid="vision-result-time">
              {seconds(sc.medianMs)}
            </div>
            <Text size="xs" c="dimmed">
              {hunting ? "median time per position" : "median time to answer"}
            </Text>
          </div>
        </Group>
        {session.endsAt !== null && (
          <Text size="sm">{`${sc.answered} answered in ${(session.endsAt - session.startedAt) / 1000} seconds.`}</Text>
        )}
        <Text size="sm" data-testid="vision-missed">
          {missed.length === 0
            ? "Nothing missed."
            : hunting
              ? `You missed ${missed.join(", ")}.`
              : `Missed: ${missed.join(", ")}. Squares you miss tend to come up earlier next time.`}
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
export function VisionPlay({ session }: { session: VisionSession }) {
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
    <LearnShell
      board={<VisionBoard session={session} />}
      heading={
        <>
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
          {!done && (
            <Prompt
              q={session.question}
              side={session.side}
              phase={session.status === "answered" ? "result" : session.hunt?.phase}
            />
          )}
        </>
      }
    >
      {done ? <Results session={session} /> : <QuestionPanel session={session} />}
    </LearnShell>
  );
}

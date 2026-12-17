/**
 * A "Moves in your head" session: the moves in notation and in words with
 * the board covered, one question with three choices, then the board
 * revealed with the position they lead to; ten questions, then the results.
 */
import { Alert, Button, Group, ScrollArea, Text } from "@mantine/core";
import { IconCheck, IconCircleCheck, IconCircleX, IconPlayerPlay, IconX } from "@tabler/icons-react";
import { type CSSProperties, useContext, useEffect, useMemo, useRef } from "react";
import { Board } from "@/features/board/Board";
import type { SquareName } from "@/features/game/game";
import { LearnShell, PanelHeader, TouchLessons } from "../LearnShell";
import classes from "./BoardVision.module.css";
import { choiceForKey, keyOf } from "./drills";
import own from "./MemoryDrills.module.css";
import { EMPTY_FEN } from "./marks";
import { useMemoryStore } from "./memoryStore";
import { type Line, movesAnswer, movesBoard, questionWords } from "./movesInHead";
import { MOVES_QUESTIONS, type MovesSession, movesScore } from "./movesSession";
import { percent, seconds } from "./progress";
import { Kbd, SideTag } from "./VisionPlay";

const memory = useMemoryStore.getState;
const NO_DESTS = new Map<SquareName, SquareName[]>();

function MovesBoard({ session }: { session: MovesSession }) {
  const touch = useContext(TouchLessons);
  const q = session.question;
  const asking = session.status === "asking";
  const given = session.answers.at(-1)?.given ?? "";
  const view = useMemo(() => (asking ? null : movesBoard(q, given)), [asking, q, given]);
  const coordinates =
    session.vision.coordinates === "squares" ? "squares" : session.vision.coordinates === "edges";
  return (
    <div className={classes.board}>
      <Board
        fen={view?.fen ?? EMPTY_FEN}
        orientation={session.side}
        turnColor={session.side}
        dests={NO_DESTS}
        lastMove={view?.lastMove}
        check={false}
        coordinates={coordinates}
        interactive={false}
        syncToken={session.answers.length}
        onMove={() => undefined}
        squareSvgs={view?.marks}
        arrows={view?.arrows}
        overlay={
          asking && (
            <div className={classes.overlayStack}>
              <div className={classes.cover} data-testid="vision-cover">
                {touch ? (
                  <Moves line={q.line} />
                ) : (
                  <>
                    <Text fw={600}>Answer from memory</Text>
                    <Text size="sm">
                      The moves start from the starting position. The board shows where they lead once you
                      have answered.
                    </Text>
                  </>
                )}
              </div>
            </div>
          )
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

/** The moves, one row per move number, each move in notation with its words under it. */
function Moves({ line }: { line: Line }) {
  const rows: Line["moves"][] = [];
  for (const m of line.moves) {
    if (m.color === "white" || rows.length === 0) rows.push([m]);
    else rows.at(-1)?.push(m);
  }
  return (
    <ol className={own.moves} aria-label="The moves" data-testid="moves-line">
      {rows.map((row) => (
        <li key={row[0]?.ply}>
          <span className={own.moveNumber}>{Math.ceil((row[0]?.ply ?? 1) / 2)}.</span>
          {row.map((m) => (
            <span key={m.ply} className={own.move} data-ply={m.ply}>
              <span className={own.san}>{m.san}</span>
              <span className={own.moveWords}>{m.words}</span>
            </span>
          ))}
        </li>
      ))}
    </ol>
  );
}

/** The three choices; the number keys 1–3 pick them. */
function Choices({ session }: { session: MovesSession }) {
  const q = session.question;
  const answered = session.status === "answered";
  const right = movesAnswer(q);
  const given = session.answers.at(-1)?.given;
  const rows = q.kind !== "moves";
  return (
    <div
      className={rows ? own.choiceRows : classes.choices}
      style={rows ? undefined : ({ "--choices": q.choices.length } as CSSProperties)}
    >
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
            className={rows ? own.choiceRow : classes.choice}
            variant={result === "right" ? "light" : "default"}
            color={result === "right" ? "teal" : result === "wrong" ? "red" : undefined}
            data-result={result}
            aria-keyshortcuts={keyOf(q.choices, c)}
            onClick={() => memory().answer(c.value)}
          >
            {result && (
              <span className={rows ? own.rowIcon : classes.resultIcon}>
                {result === "right" ? <IconCheck size={16} stroke={3} /> : <IconX size={16} stroke={3} />}
              </span>
            )}
            {c.label}
            <span className={rows ? own.rowKey : classes.key} aria-hidden>
              {keyOf(q.choices, c)}
            </span>
          </Button>
        );
      })}
    </div>
  );
}

function Feedback({ session }: { session: MovesSession }) {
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
          {!v.correct && (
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

/** 1–3 answer; Enter (or Space) goes on. */
function useMovesKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        target?.closest('input:not([type="radio"]), textarea, [role=dialog]')
      )
        return;
      const s = memory().moves;
      if (!s || s.status === "done") return;
      if (s.status === "answered" && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        memory().nextQuestion();
        return;
      }
      if (s.status !== "asking") return;
      const choice = choiceForKey(s.question.choices, e.key);
      if (choice) {
        e.preventDefault();
        memory().answer(choice.value);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

function QuestionPanel({ session }: { session: MovesSession }) {
  const touch = useContext(TouchLessons);
  const q = session.question;
  const answered = session.status === "answered";
  const sc = movesScore(session);
  const last = answered && session.answers.length >= MOVES_QUESTIONS;
  const plies = q.line.moves.length;
  // In a small window the verdict and Next are below the choices: brought into view once answered.
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (answered) next.current?.scrollIntoView?.({ block: "nearest" });
  }, [answered]);
  return (
    <ScrollArea className={classes.scroll} type="auto">
      {!touch && (
        <div className={classes.prompt}>
          <SideTag side={session.side} />
          <Text size="sm" c="dimmed">
            {`From the starting position, ${plies} moves (each side's move counts as one):`}
          </Text>
          <Moves line={q.line} />
        </div>
      )}
      <div className={classes.section}>
        {!touch && (
          <div className={classes.prompt}>
            <div className={classes.promptPill} data-side={session.side}>
              <span className={classes.promptBig} data-testid="vision-prompt">
                {q.target}
              </span>
            </div>
            <div className={own.question} data-testid="vision-words">
              {questionWords(q)}
            </div>
          </div>
        )}
        <Choices session={session} />
        <Feedback session={session} />
        {answered && (
          <Button
            ref={next}
            onClick={() => memory().nextQuestion()}
            aria-keyshortcuts="Enter"
            rightSection={<Kbd />}
          >
            {last ? "See the results" : "Next"}
          </Button>
        )}
        {(!touch || sc.answered > 0) && (
          <Text size="sm" c="dimmed" data-testid="vision-score">
            {sc.answered === 0
              ? "Score: right at the first try."
              : `${sc.correct} of ${sc.answered} right at the first try`}
          </Text>
        )}
      </div>
    </ScrollArea>
  );
}

function Results({ session }: { session: MovesSession }) {
  const sc = movesScore(session);
  const save = useMemoryStore((s) => s.save);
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
            <div className={classes.stat} data-testid="moves-result-level">
              {session.level}
            </div>
            <Text size="xs" c="dimmed">
              your level now: moves before each question
            </Text>
          </div>
        </Group>
        <Text size="sm">{`Median time to answer: ${seconds(sc.medianMs)}. Highest level asked: ${sc.highest}.`}</Text>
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
            <Button size="compact-sm" variant="default" mt="xs" onClick={() => void memory().saveSession()}>
              Try again
            </Button>
          </Alert>
        )}
        <Group grow>
          <Button leftSection={<IconPlayerPlay size={16} />} onClick={() => void memory().startMoves()}>
            Again
          </Button>
          <Button variant="default" onClick={() => memory().close()}>
            Done
          </Button>
        </Group>
      </div>
    </ScrollArea>
  );
}

/** A "Moves in your head" session. */
export function MovesInHeadPlay({ session }: { session: MovesSession }) {
  useMovesKeys();
  const touch = useContext(TouchLessons);
  const done = session.status === "done";
  const number = Math.min(session.answers.length + (session.status === "asking" ? 1 : 0), MOVES_QUESTIONS);
  return (
    <LearnShell
      board={<MovesBoard session={session} />}
      heading={
        <PanelHeader
          title={<span data-testid="vision-drill">Moves in your head</span>}
          backLabel={done ? "Back to the drill" : "Stop the session"}
          onBack={() => (done ? memory().close() : memory().stop())}
          right={
            !done && (
              <span className={classes.counter}>
                <span
                  data-testid="moves-level"
                  title="Moves played before the question (each side's move counts as one)"
                >
                  Level {session.status === "asking" ? session.question.line.moves.length : session.level}
                </span>
                {" · "}
                <span data-testid="vision-counter">
                  {Math.max(1, number)} / {MOVES_QUESTIONS}
                </span>
              </span>
            )
          }
        />
      }
      controls={
        touch &&
        !done && (
          <Text data-testid="vision-words" size="sm" fw={600} px="sm" ta="center">
            {questionWords(session.question)}
          </Text>
        )
      }
    >
      {done ? <Results session={session} /> : <QuestionPanel key={touch ? number : 0} session={session} />}
    </LearnShell>
  );
}

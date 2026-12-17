/**
 * A "Remember a position" session: the position with its countdown, then the
 * palette to put the pieces back, then every square marked, five times; then
 * the results.
 */
import { Alert, Button, Group, Progress, ScrollArea, Text } from "@mantine/core";
import { IconCheck, IconCircleCheck, IconCircleX, IconPlayerPlay } from "@tabler/icons-react";
import { type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { Board, type SquareSvg } from "@/features/board/Board";
import type { SquareName } from "@/features/game/game";
import { LearnShell, PanelHeader, TouchLessons } from "../LearnShell";
import classes from "./BoardVision.module.css";
import { Segmented } from "./BoardVisionSection";
import own from "./MemoryDrills.module.css";
import { mark } from "./marks";
import {
  type BoardShows,
  currentRound,
  type MemoryRound,
  type MemorySession,
  memoryScore,
  POSITIONS_PER_SESSION,
  roundMs,
} from "./memorySession";
import { useMemoryStore } from "./memoryStore";
import {
  PIECE_CODES,
  type PieceCode,
  pieceCount,
  pieceName,
  pieceOf,
  placementFen,
  placementSentence,
  scoreLine,
} from "./positionMemory";
import { percent, seconds } from "./progress";
import { Kbd, SideTag } from "./VisionPlay";

const memory = useMemoryStore.getState;
const NO_DESTS = new Map<SquareName, SquareName[]>();
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What the board shows: the position, the pieces put back, or after Check either one with every square marked. */
function boardOf(session: MemorySession): { fen: string; marks: SquareSvg[] } {
  const done = session.status === "done";
  // At the end: the last position checked, marked.
  const r = done
    ? ([...session.rounds].reverse().find((x) => x.score) ?? currentRound(session))
    : currentRound(session);
  // A tick: right; a cross: wrong or extra; a dashed outline: missing.
  const marks = r.score
    ? r.score.squares.map((s) => mark(s.square, s.result === "missing" ? "missed" : s.result))
    : [];
  if (session.status === "showing") return { fen: placementFen(r.position.placement), marks };
  if (session.status === "placing") return { fen: placementFen(r.placed), marks };
  const shows: BoardShows = done ? "position" : session.shows;
  return { fen: placementFen(shows === "position" ? r.position.placement : r.placed), marks };
}

function MemoryBoard({ session }: { session: MemorySession }) {
  const { fen, marks } = useMemo(() => boardOf(session), [session]);
  const r = currentRound(session);
  const coordinates =
    session.vision.coordinates === "squares" ? "squares" : session.vision.coordinates === "edges";
  return (
    <div className={classes.board}>
      <Board
        fen={fen}
        orientation={r.side}
        turnColor={r.side}
        dests={NO_DESTS}
        lastMove={undefined}
        check={false}
        coordinates={coordinates}
        interactive={false}
        syncToken={session.rounds.length}
        onMove={() => undefined}
        onSquare={(square) => memory().clickSquare(square)}
        squareSvgs={marks}
        footer={
          session.status === "done" ? undefined : (
            <div
              className={classes.sideStrip}
              data-side={r.side}
              data-testid="vision-side-strip"
              aria-hidden
            />
          )
        }
      />
    </div>
  );
}

/** The time left to look, in tenths of a second; it hides the position when the time is up. */
function useCountdown(session: MemorySession): number {
  const showing = session.status === "showing";
  const { hideAt } = currentRound(session);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!showing) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      setNow(Date.now());
      memory().tick();
    }, 100);
    return () => clearInterval(timer);
  }, [showing]);
  return Math.max(0, hideAt - now);
}

/** Enter hides the position, checks, and goes on; K Q R B N P pick a piece (with Shift White's, without Black's). */
function useMemoryKeys() {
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
      const s = memory().position;
      if (!s || s.status === "done") return;
      if (e.key === "Enter") {
        e.preventDefault();
        if (s.status === "showing") memory().hide();
        else if (s.status === "placing") memory().check();
        else memory().nextPosition();
        return;
      }
      const code = PIECE_CODES.find((c) => c === e.key);
      if (code && s.status === "placing") {
        e.preventDefault();
        memory().select(code);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** The board's own drawing of a piece (chessground draws a <piece> inside a .cg-wrap); also the puzzle editor's palette. */
export function PieceIcon({ code }: { code: PieceCode }) {
  const { color, role } = pieceOf(code);
  return (
    <span
      className={`cg-wrap ${own.pieceIcon}`}
      aria-hidden
      // A <piece> element, as chessground draws one (React would warn about the unknown tag).
      // biome-ignore lint/security/noDangerouslySetInnerHtml: a fixed tag with two known class names
      dangerouslySetInnerHTML={{ __html: `<piece class="${color} ${role}"></piece>` }}
    />
  );
}

function Palette({ selected }: { selected: PieceCode | null }) {
  return (
    <fieldset className={own.paletteGroup} aria-label="Pieces to place">
      <div className={own.palette}>
        {PIECE_CODES.map((code) => (
          <Button
            key={code}
            variant={selected === code ? "light" : "default"}
            className={own.paletteButton}
            aria-label={capital(pieceName(code))}
            aria-pressed={selected === code}
            aria-keyshortcuts={code === code.toUpperCase() ? `Shift+${code}` : code.toUpperCase()}
            data-piece={code}
            onClick={() => memory().select(code)}
          >
            {selected === code && (
              <span className={own.selectedMark}>
                <IconCheck size={14} stroke={3} />
              </span>
            )}
            <PieceIcon code={code} />
            <span className={own.paletteKey} aria-hidden>
              {code}
            </span>
          </Button>
        ))}
      </div>
    </fieldset>
  );
}

function Prompt({ side, big, words }: { side: MemoryRound["side"]; big: ReactNode; words: string }) {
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

function Showing({ session, left }: { session: MemorySession; left: number }) {
  const touch = useContext(TouchLessons);
  const r = currentRound(session);
  const total = Number(session.settings.seconds) * 1000;
  const whole = Math.ceil(left / 1000);
  return (
    <>
      {!touch && (
        <Prompt
          side={r.side}
          big={`0:${String(whole).padStart(2, "0")}`}
          words="Remember where every piece stands."
        />
      )}
      <ScrollArea className={classes.scroll} type="auto">
        <div className={classes.section}>
          <Progress
            className={own.countdownBar}
            value={(left / total) * 100}
            radius="xs"
            size="sm"
            transitionDuration={0}
            aria-label="Time left to look"
            data-testid="memory-countdown"
            data-seconds={whole}
          />
          {!touch && (
            <Text size="sm" c="dimmed">
              {`The position is hidden after ${session.settings.seconds} seconds; then put the pieces back.`}
            </Text>
          )}
          <Button
            variant="default"
            onClick={() => memory().hide()}
            aria-keyshortcuts="Enter"
            rightSection={<Kbd />}
          >
            Hide it now
          </Button>
        </div>
      </ScrollArea>
    </>
  );
}

function Placing({ session }: { session: MemorySession }) {
  const r = currentRound(session);
  const touch = useContext(TouchLessons);
  if (touch) return <Palette selected={session.selected} />;
  const placed = pieceCount(r.placed);
  const total = pieceCount(r.position.placement);
  return (
    <>
      <Prompt
        side={r.side}
        big={`${placed} / ${total}`}
        words="pieces placed: pick a piece, then click its squares."
      />
      <ScrollArea className={classes.scroll} type="auto">
        <div className={classes.section}>
          <Palette selected={session.selected} />
          <Text size="sm" c="dimmed">
            Click a placed piece to take it off. Keys: K, Q, R, B, N and P with Shift for White, without for
            Black.
          </Text>
          <Button onClick={() => memory().check()} aria-keyshortcuts="Enter" rightSection={<Kbd />}>
            Check
          </Button>
        </div>
      </ScrollArea>
    </>
  );
}

function Checked({ session }: { session: MemorySession }) {
  const touch = useContext(TouchLessons);
  const r = currentRound(session);
  const score = r.score;
  if (!score) return null;
  const last = session.rounds.length >= POSITIONS_PER_SESSION;
  return (
    <>
      <div
        className={classes.prompt}
        style={touch ? { flexDirection: "row", justifyContent: "space-between", paddingBlock: 4 } : undefined}
      >
        <SideTag side={r.side} />
        {touch && (
          <Button variant="subtle" onClick={() => memory().nextPosition()}>
            {last ? "See the results" : "Next position"}
          </Button>
        )}
      </div>
      <ScrollArea className={classes.scroll} type="auto">
        <div className={classes.section}>
          <div role="status" aria-live="polite">
            <div
              className={classes.feedback}
              data-testid="vision-feedback"
              data-correct={String(score.perfect)}
            >
              <div className={classes.verdict}>
                {score.perfect ? (
                  <IconCircleCheck size={22} color="var(--mantine-color-teal-7)" aria-hidden />
                ) : (
                  <IconCircleX size={22} color="var(--mantine-color-red-7)" aria-hidden />
                )}
                <span data-testid="memory-score">{scoreLine(score)}</span>
                <span className={classes.counter}>{seconds(roundMs(r))}</span>
              </div>
              <Text size="sm" data-testid="vision-sentence">
                {placementSentence(score)}
              </Text>
              {r.position.source && (
                <Text size="sm" c="dimmed" data-testid="memory-source">
                  {`From ${r.position.source}.`}
                </Text>
              )}
            </div>
          </div>
          <Segmented
            label="The board shows"
            value={session.shows}
            data={[
              { value: "position" as const, label: "The position" },
              { value: "placed" as const, label: "Your pieces" },
            ]}
            onChange={(shows) => memory().show(shows)}
          />
          <Text size="xs" c="dimmed">
            A tick: in its place. A cross: a wrong piece, or one on an empty square. A dashed square: a piece
            missing.
          </Text>
          {!touch && (
            <Button onClick={() => memory().nextPosition()} aria-keyshortcuts="Enter" rightSection={<Kbd />}>
              {last ? "See the results" : "Next position"}
            </Button>
          )}
        </div>
      </ScrollArea>
    </>
  );
}

function Results({ session }: { session: MemorySession }) {
  const sc = memoryScore(session);
  const save = useMemoryStore((s) => s.save);
  return (
    <ScrollArea className={classes.scroll} type="auto">
      <div className={classes.section} data-testid="vision-results">
        <Text fw={700}>{session.stopped ? "Stopped early" : "Session finished"}</Text>
        <Group grow align="flex-start">
          <div>
            <div className={classes.stat} data-testid="vision-result-score">
              {sc.right} / {sc.total}
            </div>
            <Text size="xs" c="dimmed">
              pieces placed right ({percent(sc.accuracy)})
            </Text>
          </div>
          <div>
            <div className={classes.stat} data-testid="memory-result-perfect">
              {sc.perfect} / {sc.positions}
            </div>
            <Text size="xs" c="dimmed">
              positions with every piece right
            </Text>
          </div>
        </Group>
        <Text size="sm">{`Median time to put the pieces back: ${seconds(sc.medianMs)}.`}</Text>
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
          <Button leftSection={<IconPlayerPlay size={16} />} onClick={() => void memory().startPosition()}>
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

/** A "Remember a position" session. */
export function PositionMemoryPlay({ session }: { session: MemorySession }) {
  useMemoryKeys();
  const done = session.status === "done";
  const left = useCountdown(session);
  const touch = useContext(TouchLessons);
  const round = currentRound(session);
  return (
    <LearnShell
      board={<MemoryBoard session={session} />}
      heading={
        <PanelHeader
          title={<span data-testid="vision-drill">Remember a position</span>}
          backLabel={done ? "Back to the drill" : "Stop the session"}
          onBack={() => (done ? memory().close() : memory().stop())}
          right={
            !done && (
              <span className={classes.counter} data-testid="vision-counter">
                {session.rounds.length} / {POSITIONS_PER_SESSION}
              </span>
            )
          }
        />
      }
      controls={
        touch &&
        (session.status === "showing" ? (
          <Prompt
            side={round.side}
            big={`0:${String(Math.ceil(left / 1000)).padStart(2, "0")}`}
            words="Remember the position"
          />
        ) : session.status === "placing" ? (
          <Group justify="space-between" px="sm" wrap="nowrap">
            <div>
              <Text size="sm" fw={600} data-testid="vision-prompt">
                {pieceCount(round.placed)} / {pieceCount(round.position.placement)} placed
              </Text>
              <Text size="xs" c="dimmed">
                Tap a piece, then its square
              </Text>
            </div>
            <Button onClick={() => memory().check()}>Check</Button>
          </Group>
        ) : null)
      }
    >
      {session.status === "showing" && <Showing session={session} left={left} />}
      {session.status === "placing" && <Placing session={session} />}
      {session.status === "checked" && <Checked session={session} />}
      {done && <Results session={session} />}
    </LearnShell>
  );
}

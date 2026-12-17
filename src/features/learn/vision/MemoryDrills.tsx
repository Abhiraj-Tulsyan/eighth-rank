/**
 * The drill pages of "Remember a position" and "Moves in your head" (their
 * settings and progress), and which of page or session is on screen.
 */
import { Alert, Button, ScrollArea, Text } from "@mantine/core";
import { IconPlayerPlay } from "@tabler/icons-react";
import { type ReactNode, useContext } from "react";
import type { VisionSessionSummary_Serialize } from "@/lib/bindings";
import { LearnShell, PanelHeader, TouchLessons } from "../LearnShell";
import classes from "./BoardVision.module.css";
import { Segmented, StillBoard } from "./BoardVisionSection";
import { type DrillGroup, modeOf } from "./drills";
import { MovesInHeadPlay } from "./MovesInHeadPlay";
import { type MemoryPieces, memoryVariantLabel, type ShowSeconds } from "./memorySession";
import { useMemoryStore } from "./memoryStore";
import { resumeLevel } from "./movesSession";
import { PositionMemoryPlay } from "./PositionMemoryPlay";
import { percent } from "./progress";
import type { CoordinatesSetting, SideSetting } from "./visionSession";
import { useVisionStore } from "./visionStore";

const SECONDS: { value: ShowSeconds; label: string }[] = [
  { value: "5", label: "5 s" },
  { value: "10", label: "10 s" },
  { value: "20", label: "20 s" },
  { value: "30", label: "30 s" },
];

const PIECES: { value: MemoryPieces; label: string }[] = [
  { value: "5", label: "5 pieces" },
  { value: "8", label: "8 pieces" },
  { value: "12", label: "12 pieces" },
  { value: "games", label: "From real games" },
];

const SIDES: { value: SideSetting; label: string }[] = [
  { value: "white", label: "White" },
  { value: "black", label: "Black" },
  { value: "random", label: "Random" },
];

const COORDINATES: { value: CoordinatesSetting; label: string }[] = [
  { value: "edges", label: "On the edges" },
  { value: "squares", label: "On every square" },
  { value: "hidden", label: "Hidden" },
];

const SIDE_LABEL: Record<string, string> = { white: "White", black: "Black", random: "Random" };

const DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** "Board seen from" and "Coordinates": shared with the other drills. */
function BoardSettings() {
  const settings = useVisionStore((s) => s.settings);
  const store = useVisionStore.getState;
  return (
    <>
      <Segmented
        label="Board seen from"
        value={settings.side}
        data={SIDES}
        onChange={(side) => store().setSettings({ side })}
      />
      <Segmented
        label="Coordinates"
        value={settings.coordinates}
        data={COORDINATES}
        onChange={(coordinates) => store().setSettings({ coordinates })}
      />
    </>
  );
}

function StartButton({ onStart }: { onStart(): void }) {
  const starting = useMemoryStore((s) => s.starting);
  const error = useMemoryStore((s) => s.startError);
  return (
    <>
      <Button size="md" leftSection={<IconPlayerPlay size={18} />} loading={starting} onClick={onStart}>
        Start
      </Button>
      {error && (
        <Alert color="red" variant="light" py="xs" title="Could not start">
          <Text size="sm">{error}</Text>
        </Alert>
      )}
    </>
  );
}

/** The drill's last sessions, newest first: when, the side, what was set, and the score. */
function Progress({
  sessions,
  summary,
  describe,
}: {
  sessions: VisionSessionSummary_Serialize[];
  summary: ReactNode;
  describe(s: VisionSessionSummary_Serialize): string;
}) {
  const progressError = useVisionStore((s) => s.progressError);
  return (
    <section className={classes.section} aria-label="Progress">
      <Text fw={600}>Progress</Text>
      {progressError && (
        <Alert color="red" variant="light" py="xs">
          Your progress could not be loaded: {progressError}
        </Alert>
      )}
      <Text size="sm" data-testid="vision-summary">
        {summary}
      </Text>
      {sessions.length > 0 && (
        <div>
          <span className={classes.fieldLabel}>Last sessions</span>
          <ul className={classes.sessions} aria-label="Last sessions">
            {sessions.slice(0, 10).map((s) => (
              <li key={s.id}>
                <span className={classes.sessionDate}>
                  {DATE.format(new Date(s.endedAt))} · {SIDE_LABEL[s.side] ?? s.side} · {describe(s)}
                  {s.completed ? "" : ", stopped"}
                </span>
                <span>
                  {s.correct}/{s.answers}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function DrillPage({
  group,
  children,
  progress,
}: {
  group: DrillGroup;
  children: ReactNode;
  progress: ReactNode;
}) {
  const touch = useContext(TouchLessons);
  const side = useVisionStore((s) => s.settings.side);
  return (
    <LearnShell preview board={<StillBoard orientation={side === "black" ? "black" : "white"} coordinates />}>
      <PanelHeader
        title={<span data-testid="vision-drill">{group.title}</span>}
        backLabel="Back to the drills"
        onBack={() => useVisionStore.getState().openGroup(null)}
      />
      <ScrollArea className={classes.scroll} type="auto">
        <div className={classes.section}>
          <Text size="sm" data-testid="vision-how">
            {touch
              ? group.id === "remember-position"
                ? "Memorise the position, then put the pieces back."
                : "Follow the moves in your head, then answer a question."
              : modeOf(group.modes[0]?.drill ?? "remember-position").how}
          </Text>
          {children}
        </div>
        {progress}
      </ScrollArea>
    </LearnShell>
  );
}

function PositionMemoryPage({ group }: { group: DrillGroup }) {
  const settings = useMemoryStore((s) => s.memorySettings);
  const progress = useVisionStore((s) => s.progress["remember-position"]);
  const store = useMemoryStore.getState;
  const sessions = progress?.sessions ?? [];
  const right = sessions.reduce((n, s) => n + s.correct, 0);
  const judged = sessions.reduce((n, s) => n + s.answers, 0);
  return (
    <DrillPage
      group={group}
      progress={
        <Progress
          sessions={sessions}
          describe={(s) => memoryVariantLabel(s.variant)}
          summary={
            sessions.length === 0
              ? "Do a session to see your progress here."
              : `Your last ${sessions.length} ${sessions.length === 1 ? "session" : "sessions"}: ` +
                `${percent(judged === 0 ? null : right / judged)} of the squares right ` +
                "(a piece in its place; a piece put on an empty square counts as a miss)."
          }
        />
      }
    >
      <Segmented
        label="Shown for"
        value={settings.seconds}
        data={SECONDS}
        onChange={(seconds) => store().setMemorySettings({ seconds })}
      />
      <Segmented
        wrap
        label="Pieces"
        value={settings.pieces}
        data={PIECES}
        onChange={(pieces) => store().setMemorySettings({ pieces })}
      />
      <BoardSettings />
      <StartButton onStart={() => void store().startPosition()} />
    </DrillPage>
  );
}

function MovesInHeadPage({ group }: { group: DrillGroup }) {
  const progress = useVisionStore((s) => s.progress["moves-in-head"]);
  const lastLevel = useMemoryStore((s) => s.lastLevel);
  const sessions = progress?.sessions ?? [];
  const level = lastLevel ?? resumeLevel(progress?.answers ?? []);
  const right = sessions.reduce((n, s) => n + s.correct, 0);
  const answered = sessions.reduce((n, s) => n + s.answers, 0);
  return (
    <DrillPage
      group={group}
      progress={
        <Progress
          sessions={sessions}
          describe={(s) => `${s.plannedQuestions} questions`}
          summary={
            sessions.length === 0
              ? "Do a session to see your progress here."
              : `Your last ${sessions.length} ${sessions.length === 1 ? "session" : "sessions"}: ` +
                `${percent(answered === 0 ? null : right / answered)} right first time.`
          }
        />
      }
    >
      <Text size="sm" data-testid="moves-start-level">
        {`You start at level ${level}: ${level} moves before each question.`}
      </Text>
      <BoardSettings />
      <StartButton onStart={() => void useMemoryStore.getState().startMoves()} />
    </DrillPage>
  );
}

/** "Remember a position" or "Moves in your head": the drill page, or the session being played. */
export function OwnSessionDrill({ group }: { group: DrillGroup }) {
  const position = useMemoryStore((s) => s.position);
  const moves = useMemoryStore((s) => s.moves);
  if (group.id === "remember-position") {
    return position ? <PositionMemoryPlay session={position} /> : <PositionMemoryPage group={group} />;
  }
  return moves ? <MovesInHeadPlay session={moves} /> : <MovesInHeadPage group={group} />;
}

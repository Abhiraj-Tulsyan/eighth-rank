import { Alert, Button, ScrollArea, SegmentedControl, Text } from "@mantine/core";
import {
  IconAbc,
  IconArrowUpRight,
  IconBrain,
  IconChessKing,
  IconChessKnight,
  IconContrast,
  IconFocus2,
  IconLayoutGrid,
  IconPlayerPlay,
  IconRoute,
} from "@tabler/icons-react";
import { type ReactNode, useContext, useEffect, useId, useMemo } from "react";
import { Board } from "@/features/board/Board";
import type { Color, SquareName } from "@/features/game/game";
import type { VisionSessionSummary_Serialize } from "@/lib/bindings";
import learn from "../LearnPage.module.css";
import { LearnShell, PanelHeader, TouchLessons } from "../LearnShell";
import classes from "./BoardVision.module.css";
import {
  DRILL_GROUPS,
  type DrillGroup,
  type DrillId,
  modeOf,
  OWN_SESSION_DRILLS,
  type PieceChoice,
} from "./drills";
import { OwnSessionDrill } from "./MemoryDrills";
import { EMPTY_FEN, heatMark } from "./marks";
import {
  HEAT_LEGEND,
  HEAT_STEPS,
  type HeatKind,
  percent,
  seconds,
  squareStats,
  summarise,
  weakestSquares,
} from "./progress";
import { VisionPlay } from "./VisionPlay";
import {
  type CoordinatesSetting,
  type LengthSetting,
  lengthFor,
  lengthsOf,
  type SideSetting,
} from "./visionSession";
import { drillOf, useVisionStore } from "./visionStore";

const NO_DESTS = new Map<SquareName, SquareName[]>();

/** A board with nothing on it but marks; nobody can move on it. */
export function StillBoard({
  orientation,
  coordinates,
  squareSvgs,
}: {
  orientation: Color;
  coordinates: boolean | "squares";
  squareSvgs?: Parameters<typeof Board>[0]["squareSvgs"];
}) {
  return (
    <div className={classes.board}>
      <Board
        fen={EMPTY_FEN}
        orientation={orientation}
        turnColor="white"
        dests={NO_DESTS}
        lastMove={undefined}
        check={false}
        coordinates={coordinates}
        interactive={false}
        syncToken={0}
        onMove={() => undefined}
        squareSvgs={squareSvgs}
      />
    </div>
  );
}

/** A label above a control, and the control named by it. */
function Field({ label, children }: { label: string; children: (labelId: string) => ReactNode }) {
  const id = useId();
  return (
    <div>
      <span id={id} className={classes.fieldLabel}>
        {label}
      </span>
      {children(id)}
    </div>
  );
}

export function Segmented<T extends string>({
  label,
  value,
  data,
  onChange,
  wrap = false,
}: {
  label: string;
  value: T;
  data: { value: T; label: string }[];
  onChange(value: T): void;
  /** Many options (the six pieces): a second row when the panel is narrow or the text large. */
  wrap?: boolean;
}) {
  return (
    <Field label={label}>
      {(id) => (
        <SegmentedControl
          aria-labelledby={id}
          fullWidth
          size="xs"
          classNames={{
            label: classes.segment,
            root: wrap ? classes.segmentedWrap : undefined,
            control: wrap ? classes.segmentedWrapControl : undefined,
          }}
          value={value}
          data={data}
          onChange={(v) => onChange(v as T)}
        />
      )}
    </Field>
  );
}

/** "8/10" for the last session of a drill group, if any. */
function latestScore(group: DrillGroup, overview: VisionSessionSummary_Serialize[]): string | null {
  const drills = new Set<string>(group.modes.map((m) => m.drill));
  const latest = overview.filter((s) => drills.has(s.drill)).sort((a, b) => b.endedAt - a.endedAt)[0];
  return latest ? `${latest.correct}/${latest.answers}` : null;
}

const drillIcons: Record<string, typeof IconPlayerPlay> = {
  "find-square": IconFocus2,
  "name-square": IconAbc,
  "light-dark": IconContrast,
  "piece-moves": IconChessKnight,
  diagonals: IconArrowUpRight,
  distance: IconRoute,
  "checks-captures": IconChessKing,
  "remember-position": IconLayoutGrid,
  "moves-in-head": IconBrain,
};
function DrillList() {
  const touch = useContext(TouchLessons);
  const overview = useVisionStore((s) => s.overview);
  useEffect(() => {
    void useVisionStore.getState().loadOverview();
  }, []);
  return (
    <LearnShell preview board={<StillBoard orientation="white" coordinates />}>
      <ScrollArea className={classes.scroll} type="auto">
        <Text data-lesson-intro="" size="sm" c="dimmed" px="sm" pt="sm">
          Short drills for seeing the board in your head, on the way to blindfold play.
        </Text>
        <ul className={learn.list} aria-label="Board vision drills">
          {DRILL_GROUPS.map((g) => {
            const score = latestScore(g, overview);
            const Icon = drillIcons[g.id] ?? IconFocus2;
            return (
              <li key={g.id}>
                <button
                  type="button"
                  className={`${learn.row} ${classes.drillRow}`}
                  aria-label={g.title}
                  onClick={() => useVisionStore.getState().openGroup(g.id)}
                >
                  {touch && (
                    <span aria-hidden>
                      <Icon size={24} />
                    </span>
                  )}
                  <span className={learn.rowText}>
                    {g.title}
                    {!touch && <span className={classes.drillSummary}>{g.summary}</span>}
                  </span>
                  {score && (
                    <span className={learn.count} title="Your last session: right first time">
                      {score}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </ScrollArea>
    </LearnShell>
  );
}

const PIECES: { value: PieceChoice; label: string }[] = [
  { value: "all", label: "Any" },
  { value: "knight", label: "Knight" },
  { value: "bishop", label: "Bishop" },
  { value: "rook", label: "Rook" },
  { value: "queen", label: "Queen" },
  { value: "king", label: "King" },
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

const LENGTHS: Record<LengthSetting, string> = {
  "5": "5 questions",
  "10": "10 questions",
  "20": "20 questions",
  sprint: "30 s sprint",
};

/** A drill's lengths as offered: a position drill counts positions. */
function lengthChoices(drill: DrillId): { value: LengthSetting; label: string }[] {
  return lengthsOf(drill).map((value) => ({
    value,
    label: drill === "checks-captures" ? `${value} positions` : LENGTHS[value],
  }));
}

/** A session's side setting, as listed. */
const SIDE_LABEL: Record<string, string> = { white: "White", black: "Black", random: "Random" };

const DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

function sessionLine(s: VisionSessionSummary_Serialize): string {
  const unit = s.drill === "checks-captures" ? "positions" : "questions";
  const kind = s.sprintSeconds ? `${s.sprintSeconds} s sprint` : `${s.plannedQuestions} ${unit}`;
  return `${kind}${s.completed ? "" : ", stopped"}`;
}

/** The legend under the heat map: what each shade means. */
function HeatLegend({ kind }: { kind: HeatKind }) {
  return (
    <div className={classes.legend} data-testid="heat-legend">
      <span>{kind === "accuracy" ? "Right first time:" : "Median time:"}</span>
      {HEAT_LEGEND[kind].map((text, i) => (
        <span key={text} className={classes.legendItem}>
          <span className={classes.swatch} style={{ background: HEAT_STEPS[i] }} />
          {text}
        </span>
      ))}
      <span className={classes.legendItem}>No shade: not asked yet</span>
    </div>
  );
}

function DrillPage({ group }: { group: DrillGroup }) {
  const touch = useContext(TouchLessons);
  const modes = useVisionStore((s) => s.modes);
  const pieces = useVisionStore((s) => s.pieces[group.id] ?? "all");
  const settings = useVisionStore((s) => s.settings);
  const progressError = useVisionStore((s) => s.progressError);
  const statsSide = useVisionStore((s) => s.statsSide);
  const heat = useVisionStore((s) => s.heat);
  const drill: DrillId = drillOf(group.id, modes);
  const progress = useVisionStore((s) => s.progress[drill]);
  const store = useVisionStore.getState;

  const answers = useMemo(
    () => (progress?.answers ?? []).filter((a) => a.side === statsSide),
    [progress, statsSide],
  );
  const summary = useMemo(() => summarise(answers), [answers]);
  const stats = useMemo(() => squareStats(answers), [answers]);
  const marks = useMemo(
    () => [...stats].map(([sq, st]) => heatMark(sq, heat, st, summary.medianMs ?? 1)),
    [stats, heat, summary.medianMs],
  );
  const weakest = weakestSquares(stats, 5);
  const sessions = progress?.sessions ?? [];
  const side = statsSide === "white" ? "White" : "Black";
  // Checks and captures asks about positions, not squares: no heat map.
  const squares = drill !== "checks-captures";
  const answerWord = squares ? "answer" : "position";

  return (
    <LearnShell
      preview={!(squares && summary.answers > 0)}
      board={<StillBoard orientation={statsSide} coordinates squareSvgs={marks} />}
      controls={squares && summary.answers > 0 ? <HeatLegend kind={heat} /> : undefined}
      heading={
        <PanelHeader
          title={<span data-testid="vision-drill">{group.title}</span>}
          backLabel="Back to the drills"
          onBack={() => store().openGroup(null)}
        />
      }
    >
      <ScrollArea className={classes.scroll} type="auto">
        <div className={classes.section}>
          {!touch && (
            <Text size="sm" data-testid="vision-how">
              {modeOf(drill).how}
            </Text>
          )}
          {group.modes.length > 1 && (
            <Segmented
              label="Mode"
              value={drill}
              data={group.modes.map((m) => ({ value: m.drill, label: m.label }))}
              onChange={(d) => store().setMode(d)}
            />
          )}
          {group.pieces && (
            <Segmented
              wrap
              label="Piece"
              value={pieces}
              data={PIECES}
              onChange={(p) => store().setPieces(group.id, p)}
            />
          )}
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
          <Segmented
            label="Length"
            value={lengthFor(drill, settings.length)}
            data={lengthChoices(drill)}
            onChange={(length) => store().setSettings({ length })}
          />
          <Button size="md" leftSection={<IconPlayerPlay size={18} />} onClick={() => store().start()}>
            Start
          </Button>
        </div>

        {(!touch || sessions.length > 0 || progressError) && (
          <section className={classes.section} aria-label="Progress">
            <Text fw={600}>Progress</Text>
            {progressError && (
              <Alert color="red" variant="light" py="xs">
                Your progress could not be loaded: {progressError}
              </Alert>
            )}
            <Segmented
              label="Show progress"
              value={statsSide}
              data={[
                { value: "white" as const, label: "As White" },
                { value: "black" as const, label: "As Black" },
              ]}
              onChange={(s) => useVisionStore.setState({ statsSide: s })}
            />
            {summary.answers === 0 ? (
              // Nothing to show from this side yet: no heat map switch, no legend.
              <Text size="sm" c="dimmed" data-testid="vision-summary">
                Do a session from this side to see your progress here.
              </Text>
            ) : (
              <>
                <Text size="sm" data-testid="vision-summary">
                  {`Your last ${summary.answers} ${answerWord}${summary.answers === 1 ? "" : "s"} as ${side}: ` +
                    `${percent(summary.accuracy)} right first time, median time ${seconds(summary.medianMs)}.`}
                </Text>
                {squares && (
                  <Segmented
                    label="Heat map on the board"
                    value={heat}
                    data={[
                      { value: "accuracy" as const, label: "Accuracy" },
                      { value: "speed" as const, label: "Speed" },
                    ]}
                    onChange={(h) => useVisionStore.setState({ heat: h })}
                  />
                )}
              </>
            )}
            {weakest.length > 0 && (
              <Text size="sm" data-testid="vision-weakest">
                Weakest squares:{" "}
                {weakest.map((sq) => `${sq} (${percent(stats.get(sq)?.accuracy ?? null)})`).join(", ")}
              </Text>
            )}
            {sessions.length > 0 && (
              <div>
                <span className={classes.fieldLabel}>Last sessions</span>
                <ul className={classes.sessions} aria-label="Last sessions">
                  {sessions.slice(0, 10).map((s) => (
                    <li key={s.id}>
                      <span className={classes.sessionDate}>
                        {DATE.format(new Date(s.endedAt))} · {SIDE_LABEL[s.side] ?? s.side} · {sessionLine(s)}
                      </span>
                      <span>
                        {s.correct}/{s.answers}
                      </span>
                      <span>{seconds(s.medianMs ?? null)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}
      </ScrollArea>
    </LearnShell>
  );
}

/** Board vision: drills for seeing the board, with progress saved per drill and side. */
export function BoardVisionSection() {
  const groupId = useVisionStore((s) => s.group);
  const session = useVisionStore((s) => s.session);
  const group = DRILL_GROUPS.find((g) => g.id === groupId);
  if (session) return <VisionPlay session={session} />;
  if (group && OWN_SESSION_DRILLS.includes(drillOf(group.id, {}))) return <OwnSessionDrill group={group} />;
  if (group) return <DrillPage key={group.id} group={group} />;
  return <DrillList />;
}

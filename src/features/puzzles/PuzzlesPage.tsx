import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Group,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Text,
} from "@mantine/core";
import {
  IconArrowRight,
  IconBulb,
  IconChartLine,
  IconEye,
  IconPlayerTrackNext,
  IconRepeat,
} from "@tabler/icons-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useOpenInAnalysis } from "@/features/analysis/openInAnalysis";
import { hintButtonLabel } from "@/features/game/hint";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { commands, type LevelStats, type ThemeCount } from "@/lib/bindings";
import { LEVELS, type LevelName, PHASES, type PuzzleChoice, themeLabel } from "./levels";
import { PuzzleBoard, PuzzleFeedback, PuzzleSteps, usePuzzlePlay } from "./PuzzlePlayer";
import classes from "./PuzzlesPage.module.css";

export { lastMoveBy, REPLY_DELAY_MS } from "./PuzzlePlayer";

const randomSeed = () => Math.floor(Math.random() * 2 ** 32);

export function PuzzlesPage(props: { seed?: () => number; tabs?: ReactNode; phone?: boolean }) {
  const openInAnalysis = useOpenInAnalysis();
  return <PuzzlePractice {...props} openInAnalysis={openInAnalysis} />;
}

/** The same puzzle player on desktop and phone. */
export function PuzzlePractice({
  phone = false,
  seed = randomSeed,
  tabs,
  openInAnalysis,
}: {
  phone?: boolean;
  seed?: () => number;
  tabs?: ReactNode;
  openInAnalysis?: ReturnType<typeof useOpenInAnalysis>;
}) {
  const saved = useSettingsStore((s) => s.settings.puzzleChoice);
  /** Chosen on this page: it stays here even if it could not be saved. */
  const [chosen, setChosen] = useState<PuzzleChoice | null>(null);
  const { level, phase, theme } = chosen ?? saved;
  const choose = (change: Partial<PuzzleChoice>) => {
    const choice = { level, phase, theme, ...change };
    setChosen(choice);
    void useSettingsStore.getState().update("puzzleChoice", choice);
  };
  const play = usePuzzlePlay();
  const { session, finished, yourTurn } = play;
  const [loading, setLoading] = useState(true);
  const [empty, setEmpty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [themes, setThemes] = useState<ThemeCount[]>([]);
  const [stats, setStats] = useState<LevelStats[] | null>(null);
  /** The finished puzzle was marked to come back later. */
  const [forgotten, setForgotten] = useState(false);
  const recorded = useRef<string | null>(null);

  const range = LEVELS.find((l) => l.name === level) ?? LEVELS[1];

  const refreshStats = useCallback(() => {
    commands
      .puzzlesStats(LEVELS.map((l) => ({ min: l.min, max: l.max })))
      .then(setStats)
      .catch(() => setStats(null));
  }, []);

  const { pause, start } = play;
  const next = useCallback(async () => {
    pause();
    setLoading(true);
    setError(null);
    setForgotten(false);
    try {
      const filter = {
        minRating: range?.min ?? 0,
        maxRating: range?.max ?? 9999,
        themes: [phase, theme].filter((t): t is string => t !== null),
        seed: seed(),
      };
      const puzzle = await commands.puzzlesNext(filter);
      setEmpty(puzzle === null);
      start(puzzle);
      recorded.current = null;
    } catch (err) {
      setError(`Could not load a puzzle: ${(err as Error).message ?? String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [range?.min, range?.max, phase, theme, seed, pause, start]);

  // A new puzzle whenever the level or filters change (and at the start).
  useEffect(() => {
    void next();
  }, [next]);

  // Nothing matches the choice of last time (its theme may be gone): any puzzle of its level.
  useEffect(() => {
    if (empty && !chosen && (saved.phase || saved.theme))
      setChosen({ level: saved.level, phase: null, theme: null });
  }, [empty, chosen, saved]);

  useEffect(() => {
    commands
      .puzzlesThemes()
      .then(setThemes)
      .catch(() => setThemes([]));
    refreshStats();
  }, [refreshStats]);

  // Record a finished puzzle once (solved = without a wrong move or the solution).
  useEffect(() => {
    if (!session || session.status === "playing" || recorded.current === session.puzzle.id) return;
    recorded.current = session.puzzle.id;
    commands
      .puzzlesRecord(session.puzzle.id, session.status === "solved")
      .then(refreshStats)
      .catch(() => undefined);
  }, [session, refreshStats]);

  const levelStats = stats?.[LEVELS.findIndex((l) => l.name === level)];
  const themeOptions = themes
    .filter((t) => !(PHASES as readonly string[]).includes(t.theme))
    .map((t) => ({ value: t.theme, label: `${themeLabel(t.theme)} (${t.count.toLocaleString()})` }));

  const filters = (
    <>
      {" "}
      <SegmentedControl
        fullWidth
        size="xs"
        aria-label="Level"
        value={level}
        onChange={(v) => choose({ level: v as LevelName })}
        data={LEVELS.map((l) => ({ value: l.name, label: l.label }))}
      />
      <Group grow gap="xs">
        <Select
          size="xs"
          aria-label="Phase"
          placeholder="Any phase"
          clearable
          value={phase}
          onChange={(phase) => choose({ phase })}
          data={PHASES.map((p) => ({ value: p, label: themeLabel(p) }))}
        />
        <Select
          size="xs"
          aria-label="Theme"
          placeholder="Any theme"
          clearable
          searchable
          value={theme}
          onChange={(theme) => choose({ theme })}
          data={themeOptions}
          nothingFoundMessage="No theme"
        />
      </Group>
    </>
  );
  return (
    <div className={classes.page} data-board-page="puzzles">
      {phone && (
        <div data-board-top="">
          <Group component="header" justify="space-between" wrap="nowrap" gap="xs">
            <h2>Puzzles</h2>
            {levelStats && (
              <Text size="sm" fw={600} c="teal.9" data-testid="puzzle-stats">
                {levelStats.solved.toLocaleString()} / {levelStats.total.toLocaleString()} solved
              </Text>
            )}
          </Group>
          {filters}
        </div>
      )}
      <div className={classes.boardArea} data-board-area="">
        <div className={classes.boardFrame}>
          <PuzzleBoard play={play} />
        </div>
      </div>

      <Paper className={classes.panel} data-board-panel="" withBorder radius={0}>
        {tabs}
        <Stack gap={phone ? undefined : "sm"} p={phone ? undefined : "sm"}>
          {!phone && filters}
          {error && (
            <Alert color="red" variant="light" py="xs">
              {error}
            </Alert>
          )}
          {loading && !session && (
            <Text size="sm" c="dimmed">
              Preparing puzzles…
            </Text>
          )}
          {empty && !loading && (
            <Text size="sm" c="dimmed" data-testid="puzzle-feedback">
              No puzzle matches these choices.
            </Text>
          )}
          {session && (
            <>
              <PuzzleFeedback play={play} compact={phone} />
              {finished && (
                <PuzzleSteps phone={phone} game={session.game} ply={play.ply} onPly={play.showPly} />
              )}
              {(!phone || finished) && (
                <Group gap="xs" data-puzzle-info="">
                  {finished && (
                    <Badge variant="light" data-testid="puzzle-rating">
                      Rating {session.puzzle.rating}
                    </Badge>
                  )}
                  {!phone && (
                    <Text size="xs" c="dimmed">
                      Puzzle {session.puzzle.id}
                    </Text>
                  )}
                </Group>
              )}
              <Group
                gap={phone ? undefined : "xs"}
                data-puzzle-actions=""
                data-solving={!finished || undefined}
              >
                {!finished && (
                  <>
                    <Button
                      size="xs"
                      variant="light"
                      leftSection={<IconBulb size={14} />}
                      disabled={!yourTurn || play.hintStep === 2}
                      onClick={play.showHint}
                    >
                      {hintButtonLabel(play.hintStep)}
                    </Button>
                    <Button
                      size="xs"
                      variant="default"
                      leftSection={<IconEye size={14} />}
                      onClick={play.revealSolution}
                    >
                      Solution
                    </Button>
                  </>
                )}
                {phone && !finished ? (
                  <ActionIcon variant="subtle" aria-label="Skip puzzle" onClick={() => void next()}>
                    <IconArrowRight size={22} />
                  </ActionIcon>
                ) : (
                  <Button
                    size="xs"
                    variant={finished ? "filled" : "subtle"}
                    leftSection={<IconPlayerTrackNext size={14} />}
                    onClick={() => void next()}
                  >
                    {finished ? "Next puzzle" : "Skip"}
                  </Button>
                )}
                {finished && openInAnalysis && (
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<IconChartLine size={14} />}
                    onClick={() => openInAnalysis(session.game, session.game.moves.length, session.you)}
                  >
                    Analyse
                  </Button>
                )}
                {finished && (
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<IconRepeat size={14} />}
                    disabled={forgotten}
                    onClick={async () => {
                      await commands.puzzlesForget(session.puzzle.id).catch(() => undefined);
                      setForgotten(true);
                      refreshStats();
                    }}
                  >
                    {forgotten ? "It will come back later" : "Solve again later"}
                  </Button>
                )}
              </Group>
            </>
          )}
          {!phone && levelStats && (
            <Text size="xs" c="dimmed" data-testid="puzzle-stats">
              Solved {levelStats.solved.toLocaleString()} of {levelStats.total.toLocaleString()}{" "}
              {range?.label.toLowerCase()} puzzles
            </Text>
          )}
        </Stack>
      </Paper>
    </div>
  );
}

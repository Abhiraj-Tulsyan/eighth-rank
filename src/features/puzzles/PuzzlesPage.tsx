import { Alert, Badge, Button, Group, Paper, SegmentedControl, Select, Stack, Text } from "@mantine/core";
import { IconBulb, IconChartLine, IconEye, IconPlayerTrackNext, IconRepeat } from "@tabler/icons-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useOpenInAnalysis } from "@/features/analysis/openInAnalysis";
import { hintButtonLabel } from "@/features/game/hint";
import { commands, type LevelStats, type ThemeCount } from "@/lib/bindings";
import { LEVELS, type LevelName, PHASES, themeLabel } from "./levels";
import { PuzzleBoard, PuzzleFeedback, PuzzleSteps, usePuzzlePlay } from "./PuzzlePlayer";
import classes from "./PuzzlesPage.module.css";

export { lastMoveBy, REPLY_DELAY_MS } from "./PuzzlePlayer";

const randomSeed = () => Math.floor(Math.random() * 2 ** 32);

export function PuzzlesPage({ seed = randomSeed, tabs }: { seed?: () => number; tabs?: ReactNode }) {
  const [level, setLevel] = useState<LevelName>("easy");
  const [phase, setPhase] = useState<string | null>(null);
  const [theme, setTheme] = useState<string | null>(null);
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
  // Once a puzzle is over (solved, or the solution shown): its moves on the analysis board.
  const openInAnalysis = useOpenInAnalysis();

  return (
    <div className={classes.page}>
      <div className={classes.boardArea}>
        <div className={classes.boardFrame}>
          <PuzzleBoard play={play} />
        </div>
      </div>

      <Paper className={classes.panel} withBorder radius={0}>
        {tabs}
        <Stack gap="sm" p="sm">
          <SegmentedControl
            fullWidth
            size="xs"
            aria-label="Level"
            value={level}
            onChange={(v) => setLevel(v as LevelName)}
            data={LEVELS.map((l) => ({ value: l.name, label: l.label }))}
          />
          <Group grow gap="xs">
            <Select
              size="xs"
              aria-label="Phase"
              placeholder="Any phase"
              clearable
              value={phase}
              onChange={setPhase}
              data={PHASES.map((p) => ({ value: p, label: themeLabel(p) }))}
            />
            <Select
              size="xs"
              aria-label="Theme"
              placeholder="Any theme"
              clearable
              searchable
              value={theme}
              onChange={setTheme}
              data={themeOptions}
              nothingFoundMessage="No theme"
            />
          </Group>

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
              <PuzzleFeedback play={play} />
              {finished && <PuzzleSteps game={session.game} ply={play.ply} onPly={play.showPly} />}
              <Group gap="xs">
                {finished && (
                  <Badge variant="light" data-testid="puzzle-rating">
                    Rating {session.puzzle.rating}
                  </Badge>
                )}
                <Text size="xs" c="dimmed">
                  Puzzle {session.puzzle.id}
                </Text>
              </Group>
              <Group gap="xs">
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
                      Show solution
                    </Button>
                  </>
                )}
                <Button
                  size="xs"
                  variant={finished ? "filled" : "subtle"}
                  leftSection={<IconPlayerTrackNext size={14} />}
                  onClick={() => void next()}
                >
                  {finished ? "Next puzzle" : "Skip"}
                </Button>
                {finished && (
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
          {levelStats && (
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

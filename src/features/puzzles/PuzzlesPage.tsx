import { Alert, Badge, Button, Group, Paper, SegmentedControl, Select, Stack, Text } from "@mantine/core";
import { IconBulb, IconChartLine, IconEye, IconPlayerTrackNext, IconRepeat } from "@tabler/icons-react";
import { parseSquare } from "chessops/util";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOpenInAnalysis } from "@/features/analysis/openInAnalysis";
import { Board, type BoardArrow } from "@/features/board/Board";
import {
  checkedColor,
  currentFen,
  legalDests,
  newGame,
  positionFromFen,
  type SquareName,
} from "@/features/game/game";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { playSound } from "@/features/sound/player";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
import { commands, type LevelStats, type ThemeCount } from "@/lib/bindings";
import { LEVELS, type LevelName, PHASES, themeLabel } from "./levels";
import classes from "./PuzzlesPage.module.css";
import {
  expectedMove,
  hintSquare,
  isYourTurn,
  type PuzzleSession,
  playReply,
  playYourMove,
  showSolution,
  startPuzzle,
} from "./puzzleSession";
import { type WrongMove, wrongMoveMarks } from "./wrongMove";

/** The opponent's reply waits this long after your correct move. */
export const REPLY_DELAY_MS = 500;

type Feedback = "your-turn" | "correct" | "wrong" | "solved" | "failed" | "solution";

const FEEDBACK_TEXT: Record<Feedback, (color: string) => string> = {
  "your-turn": (c) => `Your turn: find the best move for ${c}.`,
  correct: () => "Correct! Keep going.",
  wrong: () => "That's not the move. Try again.",
  solved: () => "Solved!",
  failed: () => "Done, but with a mistake: it does not count as solved.",
  solution: () => "Here is the solution.",
};

const FEEDBACK_COLOR: Record<Feedback, string> = {
  "your-turn": "dimmed",
  correct: "teal",
  wrong: "orange",
  solved: "teal",
  failed: "orange",
  solution: "dimmed",
};

const randomSeed = () => Math.floor(Math.random() * 2 ** 32);

export function PuzzlesPage({ seed = randomSeed, tabs }: { seed?: () => number; tabs?: ReactNode }) {
  const settings = useSettingsStore((s) => s.settings);
  const [level, setLevel] = useState<LevelName>("easy");
  const [phase, setPhase] = useState<string | null>(null);
  const [theme, setTheme] = useState<string | null>(null);
  const [session, setSession] = useState<PuzzleSession | null>(null);
  const [feedback, setFeedback] = useState<Feedback>("your-turn");
  const [hint, setHint] = useState(false);
  const [loading, setLoading] = useState(true);
  const [empty, setEmpty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [themes, setThemes] = useState<ThemeCount[]>([]);
  const [stats, setStats] = useState<LevelStats[] | null>(null);
  const [sync, setSync] = useState(0);
  const [wrongMove, setWrongMove] = useState<WrongMove | null>(null);
  /** The finished puzzle was marked to come back later. */
  const [forgotten, setForgotten] = useState(false);
  const recorded = useRef<string | null>(null);
  const reply = useRef<ReturnType<typeof setTimeout> | null>(null);

  const range = LEVELS.find((l) => l.name === level) ?? LEVELS[1];

  const refreshStats = useCallback(() => {
    commands
      .puzzlesStats(LEVELS.map((l) => ({ min: l.min, max: l.max })))
      .then(setStats)
      .catch(() => setStats(null));
  }, []);

  const next = useCallback(async () => {
    if (reply.current) clearTimeout(reply.current);
    setLoading(true);
    setError(null);
    setHint(false);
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
      setSession(puzzle ? startPuzzle(puzzle) : null);
      setFeedback("your-turn");
      recorded.current = null;
    } catch (err) {
      setError(`Could not load a puzzle: ${(err as Error).message ?? String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [range?.min, range?.max, phase, theme, seed]);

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
    return () => {
      if (reply.current) clearTimeout(reply.current);
    };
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

  useMoveSounds(session?.game ?? START);

  const fen = currentFen(session?.game ?? START);
  const pos = useMemo(() => positionFromFen(fen), [fen]);
  const yourTurn = !!session && session.status === "playing" && isYourTurn(session);
  const last = session?.game.moves.at(-1);

  // The moment a wrong move belongs to: it is shown until the puzzle moves on.
  const moment = session ? `${session.puzzle.id}:${session.game.moves.length}:${session.status}` : "";

  const onMove = (from: SquareName, to: SquareName) => {
    if (!session || !yourTurn) return;
    const uci = moveFor(session, from, to);
    const { session: after, result } = playYourMove(session, uci);
    setHint(false);
    setWrongMove(null);
    if (result === "wrong" || result === "illegal") {
      setSession(after);
      setFeedback(result === "wrong" ? "wrong" : feedback);
      if (result === "wrong")
        setWrongMove({ uci, at: `${after.puzzle.id}:${after.game.moves.length}:${after.status}` });
      // Not the solution: the wrong-move sound (the piece goes back, so no move sound plays).
      if (result === "wrong" && settings.soundEnabled) void playSound("wrongMove", settings.soundVolume);
      setSync((n) => n + 1); // put the piece back
      return;
    }
    setSession(after);
    if (result === "solved") {
      setFeedback(after.status === "solved" ? "solved" : "failed");
      return;
    }
    setFeedback("correct");
    reply.current = setTimeout(() => {
      setSession((s) => (s ? playReply(s) : s));
      setFeedback("your-turn");
    }, REPLY_DELAY_MS);
  };

  const color = session?.you === "black" ? "Black" : "White";
  // The opponent's last move: an arrow on the board while it is your turn, and in words.
  const theirs = session ? lastMoveBy(session, session.you === "white" ? "black" : "white") : null;
  const arrows = useMemo<BoardArrow[]>(
    () => (yourTurn && last ? [{ from: last.from, to: last.to, brush: "lastMove" }] : []),
    [yourTurn, last],
  );
  const levelStats = stats?.[LEVELS.findIndex((l) => l.name === level)];
  const themeOptions = themes
    .filter((t) => !(PHASES as readonly string[]).includes(t.theme))
    .map((t) => ({ value: t.theme, label: `${themeLabel(t.theme)} (${t.count.toLocaleString()})` }));
  const finished = session?.status === "solved" || session?.status === "failed";
  // Once a puzzle is over (solved, or the solution shown): its moves on the analysis board.
  const openInAnalysis = useOpenInAnalysis();

  return (
    <div className={classes.page}>
      <div className={classes.boardArea}>
        <div className={classes.boardFrame}>
          <Board
            fen={fen}
            orientation={session?.you ?? "white"}
            turnColor={pos.turn}
            dests={yourTurn ? legalDests(pos) : new Map()}
            lastMove={last ? [last.from, last.to] : undefined}
            check={checkedColor(pos)}
            coordinates={settings.boardCoordinates}
            interactive={yourTurn}
            syncToken={sync}
            onMove={onMove}
            marked={hint && session ? ([hintSquare(session)].filter(Boolean) as SquareName[]) : []}
            arrows={arrows}
            squareSvgs={wrongMoveMarks(wrongMove, moment)}
          />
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
              {theirs && (
                <Text size="lg" fw={700} data-testid="puzzle-last-move">
                  {theirs}
                </Text>
              )}
              <Text
                size="sm"
                fw={600}
                c={FEEDBACK_COLOR[feedback]}
                data-testid="puzzle-feedback"
                data-feedback={feedback}
              >
                {FEEDBACK_TEXT[feedback](color)}
              </Text>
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
                      disabled={!yourTurn}
                      onClick={() => setHint(true)}
                    >
                      Hint
                    </Button>
                    <Button
                      size="xs"
                      variant="default"
                      leftSection={<IconEye size={14} />}
                      onClick={() => {
                        if (reply.current) clearTimeout(reply.current);
                        setSession(showSolution(session));
                        setFeedback("solution");
                        setHint(false);
                      }}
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

/** "Black played 24… Bxg3": the last move `side` made in the puzzle, or null. */
export function lastMoveBy(session: PuzzleSession, side: "white" | "black"): string | null {
  const { moves, startFen } = session.game;
  const start = positionFromFen(startFen);
  for (let i = moves.length - 1; i >= 0; i--) {
    const mover = (i % 2 === 0) === (start.turn === "white") ? "white" : "black";
    if (mover !== side) continue;
    const number = start.fullmoves + Math.floor((i + (start.turn === "black" ? 1 : 0)) / 2);
    const move = moves[i];
    if (!move) return null;
    return `${side === "white" ? "White" : "Black"} played ${number}${side === "white" ? "." : "…"} ${move.san}`;
  }
  return null;
}

/** Shown while the first puzzle loads. */
const START = newGame();

/**
 * The move from→to as UCI. A promotion takes the solution's piece when the
 * squares match (so under-promotion puzzles work), otherwise a queen.
 */
function moveFor(session: PuzzleSession, from: SquareName, to: SquareName): string {
  const expected = expectedMove(session);
  if (expected?.startsWith(`${from}${to}`)) return expected;
  const piece = positionFromFen(currentFen(session.game)).board.get(parseSquare(from) ?? -1);
  return piece?.role === "pawn" && (to[1] === "8" || to[1] === "1") ? `${from}${to}q` : `${from}${to}`;
}

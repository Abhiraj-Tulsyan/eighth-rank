/**
 * Puzzles → Made by you: the puzzles you made, newest first, each to try on
 * the board (right or wrong per move, the replies played for you, the
 * solution on request), to change or to delete; and "Create a puzzle", which
 * opens the editor (PuzzleEditor.tsx).
 */
import { Alert, Badge, Button, Group, Paper, Stack, Text, Title } from "@mantine/core";
import {
  IconBulb,
  IconChartLine,
  IconEye,
  IconPencil,
  IconPlus,
  IconRepeat,
  IconTrash,
} from "@tabler/icons-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useOpenInAnalysis } from "@/features/analysis/openInAnalysis";
import { hintButtonLabel } from "@/features/game/hint";
import { longDate } from "@/features/myPuzzles/days";
import { PuzzleBoard, PuzzleFeedback, PuzzleSteps, usePuzzlePlay } from "@/features/puzzles/PuzzlePlayer";
import classes from "@/features/puzzles/PuzzlesPage.module.css";
import type { Puzzle } from "@/lib/bindings";
import own from "./CustomPuzzles.module.css";
import { type CustomPuzzle, useCustomPuzzlesStore } from "./customPuzzlesStore";
import { PuzzleEditor } from "./PuzzleEditor";
import { storedProblem } from "./puzzleFormat";

const store = useCustomPuzzlesStore.getState;

/** The puzzle as the puzzle player plays it (it opens with your move). */
function playable(p: CustomPuzzle): Puzzle {
  return { id: p.id, fen: p.fen, moves: [...p.solution.line], rating: 0, themes: [] };
}

/** "White to play · 2 moves": the side to solve and how many moves of theirs the solution has. */
export function puzzleSummary(p: CustomPuzzle): string {
  const yours = Math.ceil(p.solution.line.length / 2);
  return `${p.side === "white" ? "White" : "Black"} to play · ${yours} ${yours === 1 ? "move" : "moves"}`;
}

export function CustomPuzzlesSection({ tabs }: { tabs: ReactNode }) {
  const editing = useCustomPuzzlesStore((s) => s.draft !== null);
  return editing ? <PuzzleEditor tabs={tabs} /> : <MadePuzzles tabs={tabs} />;
}

function MadePuzzles({ tabs }: { tabs: ReactNode }) {
  const puzzles = useCustomPuzzlesStore((s) => s.puzzles);
  const loadError = useCustomPuzzlesStore((s) => s.loadError);
  const trying = useCustomPuzzlesStore((s) => s.trying);
  const saved = useCustomPuzzlesStore((s) => s.saved);
  const play = usePuzzlePlay();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const openInAnalysis = useOpenInAnalysis();

  useEffect(() => {
    void store().load();
  }, []);

  const current = puzzles?.find((p) => p.id === trying) ?? null;
  // Checked by the rules once per puzzle shown, not on every move.
  const problem = useMemo(() => (current ? storedProblem(current) : null), [current]);
  const { start } = play;
  // A new puzzle on the board whenever another one is chosen, or this one was changed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the puzzle's id and version decide
  useEffect(() => {
    start(current && !problem ? playable(current) : null, "yours");
    setConfirmDelete(false);
  }, [current?.id, current?.updatedAt, problem, start]);

  const { session, finished, yourTurn } = play;

  return (
    <div className={classes.page}>
      <div className={classes.boardArea}>
        <div className={classes.boardFrame}>
          <PuzzleBoard play={play} />
        </div>
      </div>

      <Paper className={`${classes.panel} ${own.panel}`} withBorder radius={0} data-testid="custom-puzzles">
        {tabs}
        <div className={own.content}>
          <Stack gap="sm" p="sm">
            {loadError && (
              <Alert color="red" variant="light" py="xs">
                {loadError}
              </Alert>
            )}
            <Button
              leftSection={<IconPlus size={16} />}
              onClick={() => store().startNew()}
              data-testid="create-puzzle"
            >
              Create a puzzle
            </Button>
            {puzzles === null && (
              <Text size="sm" c="dimmed">
                Loading your puzzles…
              </Text>
            )}
            {puzzles?.length === 0 && !loadError && (
              <Text size="sm" data-testid="custom-puzzles-empty">
                No puzzles made yet. Set up a position, play its solution and give it a name: it is kept here
                to solve again.
              </Text>
            )}

            {current && (
              <Stack gap={6} data-testid="custom-puzzle">
                <Group justify="space-between" wrap="nowrap" align="flex-start">
                  <Title order={4} className={own.name} data-testid="custom-puzzle-name">
                    {current.name}
                  </Title>
                  <Badge variant="light" color="gray" style={{ flexShrink: 0 }}>
                    {current.side === "white" ? "White to play" : "Black to play"}
                  </Badge>
                </Group>
                {saved === current.id && (
                  <Text size="sm" c="teal" fw={600} data-testid="custom-puzzle-saved">
                    Saved. Try it now.
                  </Text>
                )}
                {current.note && (
                  <Text size="sm" className={own.note} data-testid="custom-puzzle-note">
                    {current.note}
                  </Text>
                )}
                {problem ? (
                  <Alert color="orange" variant="light" py="xs" data-testid="custom-puzzle-problem">
                    This puzzle cannot be opened. {problem}
                  </Alert>
                ) : (
                  session && <PuzzleFeedback play={play} />
                )}
                {session && finished && (
                  <PuzzleSteps game={session.game} ply={play.ply} onPly={play.showPly} />
                )}
                <Group gap="xs">
                  {session && !finished && (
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
                  {session && finished && (
                    <>
                      <Button
                        size="xs"
                        leftSection={<IconRepeat size={14} />}
                        onClick={() => start(playable(current), "yours")}
                      >
                        Try again
                      </Button>
                      <Button
                        size="xs"
                        variant="default"
                        leftSection={<IconChartLine size={14} />}
                        onClick={() => openInAnalysis(session.game, session.game.moves.length, session.you)}
                      >
                        Analyse
                      </Button>
                    </>
                  )}
                </Group>
                <Group gap="xs">
                  {!problem && (
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      leftSection={<IconPencil size={12} />}
                      onClick={() => store().edit(current)}
                    >
                      Edit
                    </Button>
                  )}
                  {confirmDelete ? (
                    <>
                      <Text size="xs">Delete this puzzle for good?</Text>
                      <Button size="compact-xs" color="red" onClick={() => void store().remove(current.id)}>
                        Delete
                      </Button>
                      <Button size="compact-xs" variant="default" onClick={() => setConfirmDelete(false)}>
                        Keep it
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      color="gray"
                      leftSection={<IconTrash size={12} />}
                      onClick={() => setConfirmDelete(true)}
                    >
                      Delete
                    </Button>
                  )}
                </Group>
              </Stack>
            )}
          </Stack>

          {puzzles && puzzles.length > 0 && (
            <nav aria-label="Puzzles you made" className={own.list}>
              {puzzles.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={own.row}
                  data-current={trying === p.id || undefined}
                  data-testid="custom-puzzle-row"
                  onClick={() => store().tryPuzzle(p.id)}
                >
                  <div className={own.rowMain}>
                    <Text size="sm" fw={500} truncate>
                      {p.name}
                    </Text>
                    <Text size="xs" c="dimmed" truncate>
                      {puzzleSummary(p)}
                    </Text>
                  </div>
                  <Text size="xs" c="dimmed">
                    {longDate(p.createdAt)}
                  </Text>
                </button>
              ))}
            </nav>
          )}
        </div>
      </Paper>
    </div>
  );
}
